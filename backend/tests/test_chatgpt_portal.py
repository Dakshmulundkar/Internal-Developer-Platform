from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient
from gotrue.errors import AuthApiError

import chatgpt_portal as portal


@pytest.fixture
def browser(monkeypatch, tmp_path):
    monkeypatch.setattr(portal.settings, "CHATGPT_LOCAL_MODE", True)
    monkeypatch.setattr(portal.settings, "CHATGPT_CALLBACK_URL", "")
    monkeypatch.setattr(portal.settings, "CHATGPT_CREDENTIAL_DIR", str(tmp_path))
    monkeypatch.setattr(portal.chatgpt, "_pending", {})
    portal.app.dependency_overrides[portal.local_only] = lambda: None
    try:
        with TestClient(portal.app, base_url=portal.LOOPBACK, follow_redirects=False) as client:
            yield client
    finally:
        portal.app.dependency_overrides.clear()


def start(browser):
    r = browser.get("/login?attempt=" + "a" * 64, headers={"referer": portal.PORTAL + "/"})
    assert r.status_code == 307
    url = urlsplit(r.headers["location"])
    query = parse_qs(url.query)
    assert url.hostname == "auth.openai.com"
    assert query["redirect_uri"] == [portal.LOOPBACK + portal.CALLBACK]
    assert query["code_challenge_method"] == ["S256"]
    return query["state"][0]


def test_reject_untrusted_start_and_callback(browser):
    assert browser.get("/login?attempt=" + "a" * 64).status_code == 403
    state = start(browser)
    browser.cookies.clear()
    assert browser.get(portal.CALLBACK, params={"state": state}).status_code == 400


def test_cancel_returns_to_fixed_portal_once(browser):
    state = start(browser)
    args = {"state": state, "error": "access_denied", "redirect": "https://example.org"}
    r = browser.get(portal.CALLBACK, params=args)
    assert r.headers["location"] == portal.PORTAL + "/#/auth/companion?attempt=" + "a" * 64 + "&error=cancelled"
    assert browser.get(portal.CALLBACK, params=args).status_code == 400


def test_companion_returns_only_application_session(browser, monkeypatch):
    state = start(browser)
    monkeypatch.setattr(portal.chatgpt, "exchange_code", lambda *args, **kwargs: {
        "flow": "portal:" + "a" * 64, "access_token": "provider", "refresh_token": "private",
        "email": "user@example.com", "subject": "verified-subject",
    })
    monkeypatch.setattr(portal.chatgpt, "derive_login_password", lambda *args: "fixture")
    auth = SimpleNamespace(sign_in_with_password=lambda creds: SimpleNamespace(
        session=SimpleNamespace(access_token="app-session")))
    monkeypatch.setattr(portal, "get_auth_client", lambda: SimpleNamespace(auth=auth))
    r = browser.get(portal.CALLBACK, params={"state": state, "code": "fixture"})
    assert r.headers["location"] == portal.PORTAL + "/#/auth/companion?attempt=" + "a" * 64 + "&token=app-session"
    assert r.headers["cache-control"] == "no-store"


def test_no_account_creation_without_verified_email(monkeypatch):
    def fail(creds):
        raise AuthApiError("Invalid credentials", 400, "invalid_credentials")
    monkeypatch.setattr(portal.chatgpt, "derive_login_password", lambda *args: "fixture")
    monkeypatch.setattr(portal, "get_auth_client", lambda: SimpleNamespace(
        auth=SimpleNamespace(sign_in_with_password=fail)))
    with pytest.raises(AuthApiError):
        portal._session({"email": "user@example.com", "subject": "subject"})
