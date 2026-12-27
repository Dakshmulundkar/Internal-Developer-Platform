"""Offline registration contract. All provider traffic is intercepted."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from routers import registration as routes
from services.registration import Discovery, slug

REPO = "Dakshmulundkar/Internal-Developer-Platform"
BRANCH = "codex/render-singapore"
BODY = dict(repo=REPO, name="Aether IDP", branch=BRANCH, environment="production", provider="render")


@pytest.mark.parametrize("value", [REPO, "https://github.com/" + REPO + ".git", "git@github.com:" + REPO + ".git"])
def test_repository_formats(value):
    assert slug(value) == REPO


@pytest.mark.parametrize("value", ["", "https://external.invalid/" + REPO, "owner/..", REPO + "/tree/main"])
def test_bad_repository(value):
    assert slug(value) == ""


def test_client_cannot_supply_deployments_or_credentials():
    with pytest.raises(ValidationError):
        routes.Registration(**BODY, releases=[], api_key="forbidden")


@pytest.mark.parametrize("host", ["render", "netlify", "vercel"])
def test_provider_verification(host):
    def respond(request):
        assert request.method == "GET"
        assert request.headers["Authorization"] == "Bearer fixture"
        data = {
            "render": {"id": "srv-id", "type": "web_service", "repo": REPO, "branch": BRANCH},
            "netlify": {"id": "srv-id", "build_settings": {"repo_url": REPO, "repo_branch": BRANCH}},
            "vercel": {"id": "srv-id", "link": {"org": REPO.split("/")[0], "repo": REPO.split("/")[1],
                                                "productionBranch": BRANCH, "type": "github"}},
        }[host]
        created = "2026-01-01T00:00:00Z"
        if request.url.path.endswith(("/deploys", "/deployments")):
            data = {
                "render": [{"deploy": {"id": "dep-id", "status": "live", "createdAt": created}}],
                "netlify": [{"id": "dep-id", "state": "ready", "created_at": created, "branch": BRANCH}],
                "vercel": {"deployments": [{"uid": "dep-id", "readyState": "READY", "created": 1780000000000,
                                             "meta": {"githubCommitRef": BRANCH}}]},
            }[host]
        return httpx.Response(200, json=data)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            api = Discovery(client, {host: ("key", "fixture", "")})
            item, rows = await api.history(host, "srv-id", None, REPO, BRANCH)
            assert item["repo"] == REPO and len(rows) == 1
            assert rows[0]["status"] == "ready" and rows[0]["external_event_id"] == "dep-id"
            for repo, branch in [(REPO, "main"), ("unrelated/repo", BRANCH)]:
                with pytest.raises(HTTPException) as error:
                    await api.history(host, "srv-id", None, repo, branch)
                assert error.value.status_code == 409
    asyncio.run(run())


def test_provider_denial_is_safe():
    async def run():
        transport = httpx.MockTransport(lambda req: httpx.Response(403, text="private body"))
        async with httpx.AsyncClient(transport=transport) as client:
            api = Discovery(client, {"render": ("key", "fixture", "")})
            with pytest.raises(HTTPException) as error:
                await api.catalog("render")
            assert error.value.status_code == 403
            assert "private body" not in error.value.detail
            assert api.service("render", {"id": "srv-id", "type": "worker", "repo": REPO}) is None
    asyncio.run(run())


def test_duplicate_fails_before_import(monkeypatch):
    db = Mock()
    monkeypatch.setattr(routes, "supabase", db)
    monkeypatch.setattr(routes, "execute_async", AsyncMock(return_value=SimpleNamespace(data=[dict(
        name="Old", repo_name="https://github.com/" + REPO + ".git", branch=BRANCH, provider="render",
        environment="production")])))
    api = SimpleNamespace(connections={"render": ("key", "fixture", "")},
                          repository=AsyncMock(return_value={"slug": REPO}), history=AsyncMock())
    with pytest.raises(HTTPException) as error:
        asyncio.run(routes.verify(routes.Registration(**BODY, services=["srv-id"]), "owner", api))
    assert error.value.status_code == 409
    api.history.assert_not_awaited()
    db.rpc.assert_not_called()


def test_registration_rechecks_scope_and_passes_only_server_data(monkeypatch):
    db = Mock()
    monkeypatch.setattr(routes, "supabase", db)
    monkeypatch.setattr(routes, "ensure_repo_poll_task", Mock())
    monkeypatch.setattr(routes.audit_service, "log", AsyncMock())
    monkeypatch.setattr(routes, "execute_async", AsyncMock(side_effect=[
        SimpleNamespace(data=[]), SimpleNamespace(data=[]),
        SimpleNamespace(data=dict(id="p", owner_id="owner", name=BODY["name"], provider="render"))]))
    api = SimpleNamespace(connections={"render": ("installation", "fixture", "")},
        repository=AsyncMock(return_value={"slug": REPO,"access":"Read"}),
        history=AsyncMock(return_value=({"id":"srv-id"},[{"created_at":"2026-01-01","version":"v1","status":"ready"}])))
    body = routes.Registration(**BODY, services=["srv-id"])
    user = SimpleNamespace(id="owner")
    asyncio.run(routes.review(body,user,api))
    db.rpc.assert_not_called()
    result = asyncio.run(routes.register(body,user,api))
    assert result["imported"] == 1 and api.history.await_count == 2
    args = db.rpc.call_args.args[1]
    assert args["installation"] == "installation" and args["actor"] == "owner"
    assert args["details"]["render_service_ids"] == ["srv-id"]
    assert "fixture" not in str(args)
