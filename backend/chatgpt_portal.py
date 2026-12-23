"""Optional single-user loopback companion. Never mounted on the public API."""

import secrets
from urllib.parse import parse_qs, urlencode, urlsplit

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import RedirectResponse
from gotrue.errors import AuthApiError
from starlette.middleware.trustedhost import TrustedHostMiddleware

from config import settings
from database import get_auth_client
from rate_limit import rate_limit
from services import chatgpt_local as chatgpt

PORTAL = "https://aetheridp.onrender.com"
LOOPBACK = "http://127.0.0.1:8012"
CALLBACK = "/auth/chatgpt/callback"
COOKIE = "aether_portal_oauth"
HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"])


def local_only(request: Request):
    if not settings.CHATGPT_LOCAL_MODE or not request.client or request.client.host != "127.0.0.1":
        raise HTTPException(404)


@app.get("/ready", dependencies=[Depends(local_only)])
def ready():
    return {"ready": True}


@app.get("/login", dependencies=[Depends(local_only), Depends(rate_limit(15, 60))])
def login(request: Request, attempt: str):
    # Only the configured site may initiate a browser navigation to this companion.
    if request.headers.get("referer", "").rstrip("/") != PORTAL:
        raise HTTPException(403, "Start ChatGPT sign-in from the Aether portal.")
    if len(attempt) != 64 or any(c not in "0123456789abcdef" for c in attempt):
        raise HTTPException(400, "Invalid login attempt")
    if chatgpt.callback_url(LOOPBACK) != LOOPBACK + CALLBACK:
        raise HTTPException(400, "Remove CHATGPT_CALLBACK_URL to use the companion.")
    url = chatgpt.build_authorize_url("", LOOPBACK, "portal:" + attempt)
    state = parse_qs(urlsplit(url).query)["state"][0]
    response = RedirectResponse(url, headers=HEADERS)
    response.set_cookie(COOKIE, state, max_age=600, path=CALLBACK, httponly=True, samesite="lax")
    return response


def _session(credential: dict) -> str:
    # Use the same identity as local ChatGPT login. Never reset another login's
    # password or grant administrator permissions when an email already exists.
    email = str(credential.get("email") or "").strip()
    subject = str(credential.get("subject") or "").strip()
    if not email or not subject:
        raise ValueError("Missing account identity")
    creds = {"email": email, "password": chatgpt.derive_login_password(subject, email)}
    auth = get_auth_client().auth
    try:
        session = auth.sign_in_with_password(creds).session
    except AuthApiError as exc:
        if exc.code != "invalid_credentials" or not credential.get("verified_email"):
            raise
        from supabase import create_client

        admin = create_client(settings.SUPABASE_URL, settings.SUPABASE_SERVICE_KEY).auth.admin
        admin.create_user({**creds, "email_confirm": True, "user_metadata": {
            "name": credential.get("name") or email.split("@")[0],
            "provider": "chatgpt", "role": "member",
        }})
        session = auth.sign_in_with_password(creds).session
    if not session or not session.access_token:
        raise ValueError("Missing Aether session")
    return session.access_token


@app.get(CALLBACK, dependencies=[Depends(local_only)])
def callback(request: Request, state: str, code: str = "", client_id: str = "",
             scope: str = "", error: str = ""):
    purpose = chatgpt.pending_purpose(state)
    if not purpose.startswith("portal:") or not secrets.compare_digest(request.cookies.get(COOKIE, ""), state):
        raise HTTPException(400, "Expired sign-in. Please start again from Aether.")
    result = {"attempt": purpose.removeprefix("portal:")}
    try:
        credential = chatgpt.exchange_code(code, state, client_id, error, callback_scope=scope)
        if credential.get("flow") != purpose:
            raise ValueError("Unexpected login flow")
        result["token"] = _session(credential)
    except Exception:
        # Provider errors may include private information. Only return a fixed status.
        result["error"] = "cancelled" if error else "failed"
    # Only the Aether session goes back to the initiating tab. OpenAI tokens
    # and the Supabase service key never leave the local companion.
    response = RedirectResponse(PORTAL + "/#/auth/companion?" + urlencode(result), headers=HEADERS)
    response.delete_cookie(COOKIE, path=CALLBACK)
    return response
