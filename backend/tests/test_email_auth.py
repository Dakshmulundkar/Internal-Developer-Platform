"""Provider boundaries for password signup, Clerk identities and local sign-out."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from gotrue.errors import AuthApiError

import dependencies
from routers import auth
from services import clerk_auth as clerk


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setattr(clerk.settings, "CLERK_PUBLISHABLE_KEY", "")
    monkeypatch.setattr(clerk.settings, "CLERK_SECRET_KEY", "")
    monkeypatch.setattr(dependencies, "_logout_marker", tmp_path / "logout")
    monkeypatch.setattr(dependencies, "_identity_cache", {})
    fake = Mock()
    monkeypatch.setattr(auth, "get_auth_client", lambda: fake)
    monkeypatch.setattr(clerk, "supabase", fake)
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


def test_provider_configuration(monkeypatch):
    monkeypatch.delenv("RENDER", raising=False)
    monkeypatch.setattr(clerk.settings, "ENVIRONMENT", "development")
    assert auth.email_config() == {"clerk_publishable_key": None}
    monkeypatch.setattr(clerk.settings, "CLERK_PUBLISHABLE_KEY", "pk_test_local")
    monkeypatch.setattr(clerk.settings, "CLERK_SECRET_KEY", "sk_test_local")
    monkeypatch.setattr(clerk.settings, "APP_FRONTEND_URL", "https://aetheridp.onrender.com")
    assert not clerk.publishable_key()
    monkeypatch.setattr(clerk.settings, "CLERK_EMAIL_ENABLED", True)
    assert not clerk.publishable_key()
    monkeypatch.setattr(clerk.settings, "APP_FRONTEND_URL", "http://localhost:5173")
    assert auth.email_config() == {"clerk_publishable_key": "pk_test_local"}
    with pytest.raises(HTTPException) as exc:
        auth.register(None)
    assert exc.value.status_code == 409


def test_render_saved_keys_do_not_change_existing_login_or_logout(isolated, monkeypatch):
    import jwt
    monkeypatch.setenv("RENDER", "true")
    monkeypatch.setattr(clerk.settings, "CLERK_EMAIL_ENABLED", False)
    token = jwt.encode({"iss": "https://example.org/auth/v1"}, "fixture")
    for mode in ("test", "live"):
        monkeypatch.setattr(clerk.settings, "CLERK_PUBLISHABLE_KEY", f"pk_{mode}_fixture")
        monkeypatch.setattr(clerk.settings, "CLERK_SECRET_KEY", f"sk_{mode}_fixture")
        assert auth.email_config()["clerk_publishable_key"] is None
        assert not clerk.is_clerk_token(token)
        assert auth.logout(SimpleNamespace(credentials=token))["success"]
        isolated.admin.sign_out.assert_called_with(token, scope="local")
    monkeypatch.setattr(clerk.settings, "CLERK_EMAIL_ENABLED", True)
    assert clerk.publishable_key() == "pk_live_fixture"


def test_clerk_only_provisions_verified_email_on_explicit_login(isolated, monkeypatch):
    claims = {"iss": "https://example.org", "sid": "sess_1", "sub": "user_1"}
    monkeypatch.setattr(clerk, "_claims", lambda token: claims)
    session = {"user_id": "user_1", "status": "active"}
    profile = {"primary_email_address_id": "email_1", "password_enabled": True,
               "email_addresses": [{"id": "email_1", "email_address": "new@example.org",
                                    "verification": {"status": "unverified"}}]}
    monkeypatch.setattr(clerk, "_request", lambda method, path: session if path.startswith("sessions/") else profile)
    admin = isolated.admin
    admin.get_user_by_id.side_effect = AuthApiError("missing", 404, "user_not_found")
    admin.create_user.side_effect = lambda data: SimpleNamespace(user=SimpleNamespace(**data))
    with pytest.raises(HTTPException):
        clerk.identity("session")
    with pytest.raises(HTTPException):
        clerk.identity("session", provision=True)
    admin.create_user.assert_not_called()
    profile["email_addresses"][0]["verification"]["status"] = "verified"
    user = clerk.identity("session", provision=True)
    assert user.email == "new@example.org" and not hasattr(user, "password")
    admin.get_user_by_id.side_effect = None
    admin.get_user_by_id.return_value.user = user
    assert clerk.identity("session").id == user.id
    user.app_metadata.clear()
    with pytest.raises(HTTPException):
        clerk.identity("session", provision=True)
    admin.update_user_by_id.assert_not_called()
    session["status"] = "revoked"
    with pytest.raises(HTTPException) as exc:
        clerk.identity("session")
    assert exc.value.status_code == 401
