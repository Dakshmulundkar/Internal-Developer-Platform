"""Browser-only cookie transport for Supabase sessions. API clients retain bearer auth."""
import json
import re
import secrets

import jwt
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.middleware.base import BaseHTTPMiddleware

from config import settings
from dependencies import get_current_user
from rate_limit import rate_limit

router = APIRouter()
ACCESS = "__Host-aether-access"
REFRESH = "__Host-aether-refresh"
PROBE = "__Host-aether-check"
LIFETIME = 30 * 86400
ISSUE = {"/auth/login", "/auth/register", "/auth/verify-signup", "/auth/github",
         "/auth/github/exchange", "/auth/refresh"}


def trusted(request):
    origin = request.headers.get("origin")
    return origin == settings.APP_FRONTEND_URL.rstrip("/").lower() or (
        settings.ENVIRONMENT != "production" and origin in {"http://localhost:5174", "http://localhost:5173"}
    )


def set_cookie(response, key, value, age):
    # Python 3.11's SimpleCookie doesn't support the Partitioned attribute yet.
    if not re.fullmatch(r"[a-zA-Z0-9._~-]*", value) or len(value) > 3900:
        raise ValueError("Invalid session cookie")
    response.headers.append("Set-Cookie",
        f"{key}={value}; Path=/; Max-Age={age}; Secure; HttpOnly; SameSite=None; Partitioned")


def credential(connection, name, marker):
    if not trusted(connection) or not re.fullmatch(r"[a-f0-9]{32}", marker):
        return ""
    nonce, _, value = connection.cookies.get(name, "").partition(".")
    return value if nonce.isascii() and value.isascii() and secrets.compare_digest(nonce, marker) else ""


def issue(data):
    token = data.pop("access_token", None) or data.pop("token", None)
    refresh = data.pop("refresh_token", None)
    if not token:
        return JSONResponse({**data, "access_token": None, "refresh_token": None})
    # Display hints only. All authentication still uses the validated Supabase token.
    claims = jwt.decode(token, options={"verify_signature": False})
    metadata = claims.get("user_metadata") or {}
    nonce = secrets.token_hex(16)
    data["browser_session"] = {
        "nonce": nonce, "renewable": bool(refresh),
        "profile": {"sub": claims["sub"], "exp": claims["exp"], "email": claims.get("email"),
                    "user_metadata": {k: metadata[k] for k in ("name", "full_name", "user_name",
                        "preferred_username", "avatar_url", "role") if isinstance(metadata.get(k), str)}}}
    response = JSONResponse(data)
    set_cookie(response, ACCESS, nonce + "." + token, LIFETIME)
    set_cookie(response, REFRESH, nonce + "." + refresh if refresh else "", LIFETIME if refresh else 0)
    return response


class LegacySession(BaseModel):
    refresh_token: str | None = Field(None, max_length=3000, pattern=r"^[a-zA-Z0-9._~-]+$")


@router.post("/session/migrate", dependencies=[Depends(rate_limit(30))])
def migrate(request: Request, body: LegacySession, user=Depends(get_current_user)):
    # Existing browser sessions move without a sign-in, refresh, or database write.
    if request.headers.get("x-aether-browser") != "1" or request.headers.get("x-aether-session"):
        return JSONResponse({"detail": "Expected a legacy browser session."}, 400)
    return issue({"access_token": request.headers["authorization"].split(" ", 1)[1],
                  "refresh_token": body.refresh_token})


class BrowserSessionMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        if request.headers.get("x-aether-browser") != "1":
            return await call_next(request)
        if not trusted(request):
            return JSONResponse({"detail": "Untrusted browser origin"}, 403)
        path = request.url.path
        if path == "/auth/session/probe" and request.method == "POST":
            response = JSONResponse({"supported": request.cookies.get(PROBE) == "1"})
            set_cookie(response, PROBE, "1", 300)
            return response
        marker = request.headers.get("x-aether-session", "")
        if marker:
            access = credential(request, ACCESS, marker)
            if not access:
                return JSONResponse({"detail": "Session expired."}, 401)
            request.scope["headers"] = [
                (k, v) for k, v in request.scope["headers"] if k != b"authorization"
            ] + [(b"authorization", b"Bearer " + access.encode("ascii"))]
        if path == "/auth/refresh":
            request.state.browser_refresh = credential(request, REFRESH, marker)
            if not request.state.browser_refresh:
                return JSONResponse({"detail": "Sign in again."}, 401)
        response = await call_next(request)
        if path == "/auth/logout" and response.status_code in (200, 401, 403):
            set_cookie(response, ACCESS, "", 0)
            set_cookie(response, REFRESH, "", 0)
        if request.method == "POST" and path in ISSUE and 200 <= response.status_code < 300:
            body = b"".join([part async for part in response.body_iterator])
            try:
                result = issue(json.loads(body))
            except (ValueError, TypeError, KeyError, jwt.PyJWTError):
                return JSONResponse({"detail": "Session could not be created."}, 502)
            result.status_code = response.status_code
            return result
        return response
