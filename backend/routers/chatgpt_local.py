"""Local-only Sign in with ChatGPT routes.

Mounted at /auth/chatgpt. Every route is disabled unless
CHATGPT_LOCAL_MODE=true and the request arrives from loopback. The callback
itself is a plain browser navigation, so it cannot carry the app JWT; it is
protected by the single-use OAuth state stored server-side instead.
"""

import logging
import urllib.parse

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse, RedirectResponse
from pydantic import BaseModel

from config import settings
from database import get_auth_client
from dependencies import get_current_user
from rate_limit import rate_limit
from services import chatgpt_local

logger = logging.getLogger(__name__)

router = APIRouter()

_CHATGPT_OAUTH_LIMIT = rate_limit(max_requests=30, window_seconds=60)

# The callback is a standalone local page opened in a popup; allow its inline
# style/script even when the global production CSP is active.
_CALLBACK_HEADERS = {
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
}


def _no_cache_redirect(url: str) -> RedirectResponse:
    return RedirectResponse(url=url, headers={"Cache-Control": "no-store"})


def _error_redirect(message: str) -> RedirectResponse:
    return _no_cache_redirect(
        f"{settings.APP_FRONTEND_URL}/?chatgpt_error="
        f"{urllib.parse.quote(message[:200])}"
    )


def _require_local(request: Request) -> None:
    if not settings.CHATGPT_LOCAL_MODE:
        # 404 so a hosted deployment does not even advertise the feature.
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    host = (request.client.host if request.client else "") or ""
    if host not in ("127.0.0.1", "::1"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="ChatGPT local sign-in is only available from localhost",
        )


class ModelIn(BaseModel):
    model: str


@router.get("/availability")
async def availability(request: Request) -> dict:
    """Public, local-gated check used by the login page to show the button."""
    if not settings.CHATGPT_LOCAL_MODE:
        return {"available": False}
    host = (request.client.host if request.client else "") or ""
    return {"available": host in ("127.0.0.1", "::1")}


@router.get("/oauth")
async def oauth_login_start(
    request: Request,
    _: None = Depends(_CHATGPT_OAUTH_LIMIT),
) -> RedirectResponse:
    """Start the public (loopback-only) Sign in with ChatGPT login flow."""
    _require_local(request)
    try:
        url = await run_in_threadpool(
            chatgpt_local.build_authorize_url,
            "",
            str(request.base_url),
            "login",
        )
    except chatgpt_local.ChatGPTError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    return _no_cache_redirect(url)


@router.post("/start")
async def start(request: Request, current_user=Depends(get_current_user)):
    _require_local(request)
    try:
        url = await run_in_threadpool(
            chatgpt_local.build_authorize_url,
            str(getattr(current_user, "id", "")),
            str(request.base_url),
        )
    except chatgpt_local.ChatGPTError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    return {"authorize_url": url}


def _complete_login(credential: dict) -> RedirectResponse:
    """Create/resolve the Supabase user and redirect the app with a JWT."""
    email = str(credential.get("email") or "").strip()
    subject = str(credential.get("subject") or "").strip()
    if not email or not subject:
        return _error_redirect("ChatGPT did not return a verified email address")
    if not settings.SUPABASE_SERVICE_KEY:
        return _error_redirect("SUPABASE_SERVICE_KEY not configured")

    try:
        derived_password = chatgpt_local.derive_login_password(subject, email)
    except chatgpt_local.ChatGPTError as exc:
        return _error_redirect(str(exc))

    name = str(credential.get("name") or "").strip() or email.split("@")[0]
    picture = str(credential.get("picture") or "").strip()
    user_metadata = {
        "name": name,
        "avatar_url": picture,
        "provider": "chatgpt",
        "role": "admin",
    }

    try:
        from supabase import create_client
        from routers.auth import _find_or_create_supabase_user

        admin_client = create_client(settings.SUPABASE_URL, settings.SUPABASE_SERVICE_KEY)
        user_id = _find_or_create_supabase_user(
            admin_client, email, derived_password, user_metadata
        )
        session_resp = get_auth_client().auth.sign_in_with_password(
            {"email": email, "password": derived_password}
        )
        jwt_token = session_resp.session.access_token if session_resp.session else ""
        if not jwt_token:
            raise RuntimeError("Supabase returned no session")
    except Exception as exc:
        logger.error("ChatGPT login failed: %s", type(exc).__name__)
        return _error_redirect("ChatGPT sign-in failed")

    params = urllib.parse.urlencode({
        "token": jwt_token,
        "id": str(user_id),
        "name": name,
        "email": email,
        "avatar": picture,
    })
    return _no_cache_redirect(
        f"{settings.APP_FRONTEND_URL}/#/auth/chatgpt/success?{params}"
    )


@router.get("/callback", response_class=HTMLResponse)
async def callback(
    request: Request,
    code: str = "",
    state: str = "",
    client_id: str = "",
    scope: str = "",
    error: str = "",
    error_description: str = "",
):
    _require_local(request)
    flow = chatgpt_local.pending_purpose(state)
    try:
        credential = await run_in_threadpool(
            chatgpt_local.exchange_code,
            code,
            state,
            client_id,
            error,
            error_description,
            callback_scope=scope,
        )
    except chatgpt_local.ChatGPTError as exc:
        logger.info("ChatGPT local sign-in failed: %s", exc)
        if flow == "login":
            return _error_redirect(str(exc))
        return HTMLResponse(
            chatgpt_local.callback_page(False, "ChatGPT sign-in failed", str(exc)),
            status_code=status.HTTP_400_BAD_REQUEST,
            headers=_CALLBACK_HEADERS,
        )
    if credential.get("flow") == "login":
        return await run_in_threadpool(_complete_login, credential)
    email = credential.get("email") or "your ChatGPT account"
    return HTMLResponse(
        chatgpt_local.callback_page(
            True,
            "ChatGPT connected",
            f"Signed in as {email}. You can close this window and return to Aether IDP.",
        ),
        headers=_CALLBACK_HEADERS,
    )


@router.get("/status")
async def status_endpoint(request: Request, current_user=Depends(get_current_user)):
    _require_local(request)
    return chatgpt_local.get_status()


@router.get("/models")
async def models_endpoint(request: Request, current_user=Depends(get_current_user)):
    _require_local(request)
    try:
        models = await run_in_threadpool(chatgpt_local.list_models)
        selected = str((chatgpt_local.get_status() or {}).get("model") or "")
    except chatgpt_local.ChatGPTAuthError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc))
    except chatgpt_local.ChatGPTError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    return {"models": models, "selected": selected}


@router.put("/model")
async def set_model_endpoint(
    body: ModelIn, request: Request, current_user=Depends(get_current_user)
):
    _require_local(request)
    try:
        slug = await run_in_threadpool(chatgpt_local.set_model, body.model)
    except chatgpt_local.ChatGPTAuthError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc))
    except (chatgpt_local.ChatGPTError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    return {"model": slug}


@router.delete("")
async def disconnect_endpoint(request: Request, current_user=Depends(get_current_user)):
    _require_local(request)
    await run_in_threadpool(chatgpt_local.disconnect)
    return {"disconnected": True}
