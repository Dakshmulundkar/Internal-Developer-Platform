"""Provider boundaries for Supabase password signup and session-specific sign-out."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic import ValidationError
from fastapi import HTTPException
from gotrue.errors import AuthApiError

import dependencies
from routers import auth


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setattr(dependencies, "_logout_marker", tmp_path / "logout")
    monkeypatch.setattr(dependencies, "_identity_cache", {})
    monkeypatch.setattr("rate_limit._DB", tmp_path / "limits.db")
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


def test_signup_and_recovery_are_distinct(isolated):
    email = "signup@example.org"
    isolated.verify_otp.return_value = SimpleNamespace(
        session=SimpleNamespace(access_token="verified", refresh_token="refresh"),
        user=SimpleNamespace(email=email, user_metadata={}))
    session = auth.verify_signup(auth.EmailCode(email=email, code="012345"))
    assert session == {"access_token": "verified", "refresh_token": "refresh"}
    isolated.verify_otp.assert_called_once_with({"type": "signup", "email": email, "token": "012345"})
    result = auth.reset_password(auth.PasswordReset(email=email, code="023456", password="new-pass"))
    assert result == {"success": True}
    isolated.verify_otp.assert_called_with({"type": "recovery", "email": email, "token": "023456"})
    isolated.update_user.assert_called_once_with({"password": "new-pass"})
    isolated.admin.sign_out.assert_called_once_with("verified", scope="global")


@pytest.mark.parametrize("code", ["12345", "1234567", "12345678", "12345a"])
@pytest.mark.parametrize("model", [auth.EmailCode, auth.PasswordReset])
def test_only_six_digits_allowed(model, code):
    with pytest.raises(ValidationError):
        model(email="signup@example.org", code=code, password="new-pass")


def test_invalid_code_never_changes_password(isolated):
    isolated.verify_otp.side_effect = AuthApiError("internal detail", 403, "otp_expired")
    with pytest.raises(HTTPException) as exc:
        auth.reset_password(auth.PasswordReset(email="signup@example.org", code="123456", password="new-pass"))
    assert exc.value.status_code == 400 and "internal detail" not in exc.value.detail
    isolated.update_user.assert_not_called()


def test_recovery_and_resend(isolated):
    body = auth.EmailRequest(email="signup@example.org")
    auth.resend_signup(body)
    isolated.resend.assert_called_once_with({"email": body.email, "type": "signup"})
    isolated.reset_password_for_email.side_effect = AuthApiError("missing", 404, "user_not_found")
    assert auth.forgot_password(body) == {"success": True}
    isolated.reset_password_for_email.side_effect = AuthApiError("throttled", 429, "over_email_send_rate_limit")
    with pytest.raises(HTTPException) as exc:
        auth.forgot_password(body)
    assert exc.value.status_code == 429
