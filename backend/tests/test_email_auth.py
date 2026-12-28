"""Provider boundaries for Supabase password signup and session-specific sign-out."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from gotrue.errors import AuthApiError

import dependencies
from routers import auth


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setattr(dependencies, "_logout_marker", tmp_path / "logout")
    monkeypatch.setattr(dependencies, "_identity_cache", {})
    fake = Mock()
    monkeypatch.setattr(auth, "get_auth_client", lambda: fake)
    return fake.auth


def test_signup_returns_one_session_and_duplicate_is_actionable(isolated):
    body = auth.RegisterRequest(name="Tester", email="signup@example.org", password="temporary")
    isolated.sign_up.return_value = SimpleNamespace(
        user=SimpleNamespace(id="user", email=body.email, user_metadata={"name": body.name}),
        session=SimpleNamespace(access_token="one", refresh_token="renew"))
    assert auth.register(body)["refresh_token"] == "renew"
    isolated.sign_up.return_value.session = None
    assert auth.register(body)["access_token"] is None
    isolated.sign_in_with_password.assert_not_called()
    isolated.sign_up.side_effect = AuthApiError("Duplicate", 422, "user_already_exists")
    with pytest.raises(HTTPException) as exc:
        auth.register(body)
    assert exc.value.status_code == 409 and "sign in" in exc.value.detail
    isolated.sign_up.side_effect = RuntimeError("private provider detail")
    with pytest.raises(HTTPException) as exc:
        auth.register(body)
    assert exc.value.status_code == 400 and "private" not in exc.value.detail


def test_logout_uses_caller_token_and_invalidates_cached_reads(isolated):
    dependencies._store_identity("current", object(), 0)
    assert dependencies._cached_identity("current")
    auth.logout(SimpleNamespace(credentials="current"))
    isolated.admin.sign_out.assert_called_once_with("current", scope="local")
    assert not dependencies._cached_identity("current")
    isolated.admin.sign_out.side_effect = RuntimeError()
    with pytest.raises(HTTPException) as exc:
        auth.logout(SimpleNamespace(credentials="current"))
    assert exc.value.status_code == 502
