import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

import dependencies
from routers import comments, invite_links, team
from services.host_binding import match


class Query:
    def __init__(self, rows):
        self.data = rows

    def select(self, *_):
        return self

    def eq(self, k, v):
        self.data = [row for row in self.data if row.get(k) == v]
        return self

    def limit(self, _):
        return self

    def execute(self):
        return self


@pytest.fixture
def scope(monkeypatch):
    db = {"projects": [{"id": p, "owner_id": "u" if p == "own" else "other"}
                       for p in ("own", "a", "b", "c", "d")],
          "team_members": [
              dict(user_id="u", project_id="a", role="viewer", status="accepted"),
              dict(user_id="u", project_id="b", role="developer", status="accepted"),
              dict(user_id="u", project_id="c", role="admin", status="invited"),
              dict(user_id="v", project_id="d", role="admin", status="accepted")]}
    monkeypatch.setattr(dependencies.supabase, "table", lambda table: Query(db[table]))
    monkeypatch.setattr(dependencies, "_project_ids_cache", {})
    return db


def test_scope_and_comment_permission(scope):
    assert set(dependencies.get_user_project_ids("u")) == {"own", "a", "b"}
    assert comments._table_for("project", "a", "u")[0] == "project_comments"
    with pytest.raises(HTTPException):
        comments._table_for("project", "c", "u")
    assert dependencies.require_project_write("u", "own", admin=True) == "owner"
    assert dependencies.require_project_write("u", "b") == "developer"
    for pid in ("a", "c", "d"):
        with pytest.raises(HTTPException):
            dependencies.require_project_write("u", pid)
    with pytest.raises(HTTPException):
        dependencies.require_project_write("u", "b", admin=True)
    scope["team_members"][1]["role"] = "viewer"
    with pytest.raises(HTTPException):
        dependencies.require_project_write("u", "b")
    scope["team_members"].clear()
    dependencies.invalidate_membership("u")
    assert dependencies.get_user_project_ids("u") == ["own"]


def test_link_restrictions():
    for options in ({"role": "admin"}, {"max_uses": 2}, {"created_by": "x"}):
        with pytest.raises(ValidationError):
            invite_links.Link(project_id="00000000-0000-0000-0000-000000000001", **options)
    assert not team.public_members([dict(invite_token="secret")])[0].get("invite_token")


def test_invite_identity_comes_from_authenticated_account(monkeypatch):
    token = "a" * 43
    with pytest.raises(ValidationError):
        invite_links.Secret(token=token, actor_email="another@example.com")

    user = SimpleNamespace(id="viewer", email="viewer@example.com")

    async def execute(request):
        assert request == ("aether_invite_v2", {
            "digest_key": invite_links.digest(token), "actor": user.id,
            "actor_email": user.email, "redeem": False,
        })
        return SimpleNamespace(data={"role": "viewer"})

    monkeypatch.setattr(invite_links, "supabase", SimpleNamespace(rpc=lambda name, data: (name, data)))
    monkeypatch.setattr(invite_links, "execute_async", execute)
    body = invite_links.Secret(token=token)
    assert asyncio.run(invite_links.use("preview", body, user)) == {"role": "viewer"}


@pytest.mark.parametrize("host", ["netlify", "vercel"])
def test_provider_matches_only_unique_repo_and_branch(host):
    project = dict(repo_owner="org", repo_name="repo", branch="release")
    services = [dict(id="a", repo="org/repo", branch="release"),
                dict(id="b", repo="org/repo", branch="main")]

    async def catalog(*args):
        return dict(services=services, next=None)

    async def history(provider, sid, team_id, repo, branch):
        assert (provider, sid, repo, branch) == (host, "a", "org/repo", "release")

    api = SimpleNamespace(catalog=catalog, history=history)
    assert asyncio.run(match(api, host, project))[1] == "a"
    services[1]["branch"] = "release"
    with pytest.raises(HTTPException):
        asyncio.run(match(api, host, project))
