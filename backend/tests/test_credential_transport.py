"""Regression tests use isolated provider responses and never contact live services."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from urllib.parse import parse_qs, urlsplit

from fastapi import BackgroundTasks

from routers import auth, sharing


def test_github_callback_only_forwards_temporary_code(monkeypatch):
    monkeypatch.setattr(auth.settings, "GITHUB_CLIENT_ID", "client")
    state = "a" * 64
    challenge = "b" * 43
    redirect = asyncio.run(auth.github_oauth_redirect(state, challenge))
    query = parse_qs(urlsplit(redirect.headers["location"]).query)
    assert query["state"] == [state]
    assert query["code_challenge_method"] == ["S256"]
    assert query["code_challenge"] == [challenge]
    callback = asyncio.run(auth.github_oauth_callback("temporary", state))
    target = urlsplit(callback.headers["location"])
    assert target.query == ""
    assert target.fragment == "/auth/github/exchange?code=temporary&state=" + state
    assert callback.headers["cache-control"] == "no-store"


def test_exchange_does_not_store_provider_secret_in_metadata(monkeypatch):
    import supabase
    monkeypatch.setattr(auth.settings, "GITHUB_CLIENT_ID", "client")
    monkeypatch.setattr(auth.settings, "GITHUB_CLIENT_SECRET", "secret")
    monkeypatch.setattr(auth.settings, "SUPABASE_SERVICE_KEY", "test-service")
    client = AsyncMock()
    client.__aenter__.return_value = client
    def reply(data):
        return SimpleNamespace(status_code=200, json=lambda: data)
    client.post.return_value = reply({"access_token": "provider-secret"})
    client.get.side_effect = [reply({"login": "tester"}), reply([
        {"primary": True, "verified": True, "email": "test@example.org"}])]
    monkeypatch.setattr(auth.httpx, "AsyncClient", lambda **kw: client)
    monkeypatch.setattr(supabase, "create_client", Mock())
    create_user = Mock(return_value="user")
    monkeypatch.setattr(auth, "_find_or_create_supabase_user", create_user)
    fake = Mock()
    fake.auth.sign_in_with_password.return_value.session.access_token = "session"
    monkeypatch.setattr(auth, "get_auth_client", lambda: fake)
    body = auth.GithubExchange(code="test-code", verifier="a"*64)
    data = asyncio.run(auth.github_exchange(body, BackgroundTasks()))
    assert client.post.call_args.kwargs["data"]["code_verifier"] == body.verifier
    assert data["token"] == "session"
    assert "provider-secret" not in str(data)
    assert "provider-secret" not in str(create_user.call_args.args[3])


def test_share_body_keeps_password_intact(monkeypatch):
    view = Mock()
    monkeypatch.setattr(sharing, "public_view", view)
    sharing.open_shared_entity("project", "p", sharing.ShareAccess(token="t", password="ü & ?"))
    view.assert_called_once_with("project", "p", "t", "ü & ?")
