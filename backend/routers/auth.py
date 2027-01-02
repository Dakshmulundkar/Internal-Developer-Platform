"""Authentication router.

Endpoints:
    POST /auth/register          — create a new account via Supabase Auth
    POST /auth/login             — sign in and receive JWT tokens
    GET  /auth/github/oauth      — redirect to GitHub OAuth authorization page
    GET  /auth/github/callback   — handle GitHub OAuth callback, return JWT
    POST /auth/github            — sign in via GitHub Personal Access Token (legacy)
    POST /auth/logout            — invalidate the current session
    GET  /auth/me                — return the authenticated user's profile
"""

import asyncio
import hashlib
import logging
import urllib.parse

import httpx
from pydantic import BaseModel, Field
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, status
from fastapi.responses import RedirectResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from gotrue.errors import AuthApiError

from config import settings
from services.plugins.fields import encrypt
from database import get_auth_client, supabase
from dependencies import forget_session, get_current_user
from models.user import GithubLoginRequest, LoginRequest, RefreshRequest, RegisterRequest, UserResponse
from models.user import EmailRequest, EmailCode, PasswordReset
from rate_limit import rate_limit, check_limit

logger = logging.getLogger(__name__)

router = APIRouter()

_LOGIN_LIMIT = rate_limit(max_requests=20, window_seconds=60)
_SEND_LIMIT = rate_limit(5, group="email-send")
_VERIFY_LIMIT = rate_limit(8, group="email-verify")
_REGISTER_LIMIT = rate_limit(5, group="email-send")
_REFRESH_LIMIT = rate_limit(max_requests=120, window_seconds=60)
_GITHUB_LIMIT = rate_limit(max_requests=15, window_seconds=60)
# /github/oauth + /github/callback are unauthenticated and do heavy work
# (OAuth exchange, user creation, plugin install) — cap them too.
_GITHUB_OAUTH_LIMIT = rate_limit(max_requests=30, window_seconds=60)


def _no_cache_redirect(url: str) -> RedirectResponse:
    """Keep transient OAuth redirects out of browser and proxy caches."""
    return RedirectResponse(url=url, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


def _find_or_create_supabase_user(
    admin_client, email: str, derived_password: str, user_metadata: dict
) -> str:
    """Resolve a Supabase user id for ``email``, creating or re-keying as needed.

    Fast path: sign in with the deterministic server-derived password (one
    lightweight auth call). This is correct whenever the account was created by
    this flow, which is the overwhelmingly common case.

    Slow paths only run for brand-new accounts or accounts whose password was
    set outside this scheme (e.g. email/password registration):
      1. ``create_user`` — atomic; Supabase rejects duplicate emails.
      2. Duplicate-email blind spot (account exists but password isn't
         derivable): fall back to a single admin user listing to recover its
         id and re-key the password.

    This replaces the previous full ``admin.list_users()`` dump on every GitHub
    login, which was O(all users) and leaked every account's email into
    memory/server logs. The listing is now bounded to a rare edge case.

    Returns the user id on success; raises on failure.
    """
    try:
        session = get_auth_client().auth.sign_in_with_password(
            {"email": email, "password": derived_password}
        )
        if session.user is not None:
            admin_client.auth.admin.update_user_by_id(str(session.user.id), {
                "user_metadata": user_metadata,
                "password": derived_password,
            })
            return str(session.user.id)
    except Exception as exc:
        logger.debug("Sign-in fast path missed (%s)", type(exc).__name__)

    try:
        created = admin_client.auth.admin.create_user({
            "email": email,
            "password": derived_password,
            "email_confirm": True,
            "user_metadata": user_metadata,
        })
        return str(created.id)
    except Exception as exc:
        if "already" not in str(exc).lower():
            raise

    # Duplicate email → account exists with a non-derivable password.
    users = admin_client.auth.admin.list_users()
    existing_user = next((u for u in users if u.email == email), None)
    if existing_user is None:
        raise exc
    admin_client.auth.admin.update_user_by_id(str(existing_user.id), {
        "user_metadata": user_metadata,
        "password": derived_password,
    })
    return str(existing_user.id)


def _build_user_response(user) -> UserResponse:
    """Convert a Supabase user object into a serialisable UserResponse."""
    user_metadata: dict = getattr(user, "user_metadata", {}) or {}
    return UserResponse(
        id=str(user.id),
        email=user.email or "",
        name=user_metadata.get("name", ""),
        role=user_metadata.get("role", "member"),
    )


def _email_limit(body):
    check_limit("recipient", str(body.email).strip().casefold(), 6, 3600)


def _mail_error(exc: Exception):
    if isinstance(exc, AuthApiError) and exc.status == 429:
        raise HTTPException(429, "Too many requests. Wait before requesting a new code.") from exc
    raise HTTPException(503, "Email delivery is unavailable. Try again later.") from exc


@router.post("/resend-signup")
def resend_signup(body: EmailRequest, _: None = Depends(_SEND_LIMIT)):
    _email_limit(body)
    try:
        get_auth_client().auth.resend({"type": "signup", "email": body.email})
    except Exception as exc:
        _mail_error(exc)
    return {"success": True}


@router.post("/forgot-password")
def forgot_password(body: EmailRequest, _: None = Depends(_SEND_LIMIT)):
    _email_limit(body)
    try:
        get_auth_client().auth.reset_password_for_email(body.email)
    except AuthApiError as exc:
        if exc.code not in {"user_not_found", "email_not_confirmed"}:
            _mail_error(exc)
    except Exception as exc:
        _mail_error(exc)
    return {"success": True}


def _verify_code(client, body: EmailCode, purpose: str):
    check_limit("otp", str(body.email).casefold(), 8, 600)
    try:
        result = client.verify_otp({"type": purpose, "email": body.email, "token": body.code})
    except AuthApiError as exc:
        if exc.status == 429:
            raise HTTPException(429, "Too many attempts. Please wait and try again.") from exc
        raise HTTPException(400, "Invalid or expired code. Request a new one if needed.") from exc
    except Exception as exc:
        raise HTTPException(503, "Could not verify the code. Try again later.") from exc
    if not result.session or not result.user or (result.user.email or "").lower() != body.email.lower():
        raise HTTPException(400, "Could not verify this email address.")
    return result


@router.post("/verify-signup")
def verify_signup(body: EmailCode, _: None = Depends(_VERIFY_LIMIT)):
    result = _verify_code(get_auth_client().auth, body, "signup")
    return {"access_token": result.session.access_token, "refresh_token": result.session.refresh_token}


@router.post("/reset-password")
def reset_password(body: PasswordReset, _: None = Depends(_VERIFY_LIMIT)):
    # Only the request-scoped client holding the verified recovery session may update the password.
    client = get_auth_client().auth
    result = _verify_code(client, body, "recovery")
    token = result.session.access_token
    changed = False
    try:
        if (result.user.user_metadata or {}).get("provider") in {"github", "chatgpt"}:
            raise HTTPException(400, "Use your original sign-in provider for this account.")
        client.update_user({"password": body.password})
        changed = True
    except AuthApiError as exc:
        raise HTTPException(400, "Choose a different password and request a new code.") from exc
    finally:
        try:
            client.admin.sign_out(token, scope="global" if changed else "local")
        except Exception:
            logger.warning("Could not confirm recovery session sign-out")
        forget_session(token)
    return {"success": True}


@router.post("/register", status_code=status.HTTP_201_CREATED)
def register(body: RegisterRequest, _: None = Depends(_REGISTER_LIMIT)) -> dict:
    """Create a new user account.

    Returns the created user object and an access token.
    Supabase may require e-mail confirmation depending on project settings;
    the access_token will be None until the address is verified in that case.
    """
    _email_limit(body)
    try:
        response = get_auth_client().auth.sign_up(
            {
                "email": body.email,
                "password": body.password,
                "options": {
                    "data": {"name": body.name},
                },
            }
        )
    except Exception as exc:
        if isinstance(exc, AuthApiError) and (
            exc.code in {"user_already_exists", "email_exists"}
            or str(exc).lower().strip(".") == "user already registered"
        ):
            raise HTTPException(409, "An account with this email already exists. Please sign in.") from exc
        if isinstance(exc, AuthApiError) and (exc.status == 429 or exc.code == "email_address_not_authorized"):
            _mail_error(exc)
        logger.warning("Registration failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Registration failed. Please check your details and try again.",
        ) from exc

    if response.user is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Registration failed — no user returned by Supabase.",
        )

    return {
        "user": _build_user_response(response.user).model_dump(),
        "access_token": response.session.access_token if response.session else None,
        "refresh_token": response.session.refresh_token if response.session else None,
    }


@router.post("/login")
def login(body: LoginRequest, _: None = Depends(_LOGIN_LIMIT)) -> dict:
    """Sign in with email and password.

    Returns the user, access_token, and refresh_token on success.
    """
    try:
        response = get_auth_client().auth.sign_in_with_password(
            {"email": body.email, "password": body.password}
        )
    except Exception as exc:
        if isinstance(exc, AuthApiError) and exc.code == "email_not_confirmed":
            raise HTTPException(403, "Verify your email before signing in.") from exc
        logger.warning("Password login failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc

    if response.session is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication failed — no session returned.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return {
        "user": _build_user_response(response.user).model_dump(),
        "access_token": response.session.access_token,
        "refresh_token": response.session.refresh_token,
    }


@router.get("/github/oauth")
async def github_oauth_redirect(
    state: str | None = Query(None, pattern=r"^[a-f0-9]{64}$"),
    challenge: str | None = Query(None, pattern=r"^[A-Za-z0-9_-]{43}$"),
    _: None = Depends(_GITHUB_OAUTH_LIMIT),
) -> RedirectResponse:
    """Redirect the user to GitHub's OAuth authorization page.

    The frontend opens this URL (or redirects to it).
    GitHub will redirect back to /auth/github/callback with a code.
    """
    if not state or not challenge:
        # Tabs opened before the PKCE rollout need the current sign-in page.
        return _no_cache_redirect(
            f"{settings.APP_FRONTEND_URL}/?github_error=Please+select+GitHub+again+to+continue"
        )
    if not settings.GITHUB_CLIENT_ID:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="GITHUB_CLIENT_ID is not configured in backend/.env",
        )

    params = urllib.parse.urlencode({
        "client_id": settings.GITHUB_CLIENT_ID,
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "scope": "read:user user:email repo write:repo_hook",
        "redirect_uri": f"{settings.APP_BACKEND_URL}/auth/github/callback",
    })
    return _no_cache_redirect(url=f"https://github.com/login/oauth/authorize?{params}")


@router.get("/github/callback")
async def github_oauth_callback(code: str = "", state: str = "") -> RedirectResponse:
    """Forward only the short-lived GitHub code. The tab holds the PKCE verifier."""
    if not code or not state or len(code) > 256 or len(state) != 64:
        return _no_cache_redirect(f"{settings.APP_FRONTEND_URL}/?github_error=Authorization+cancelled")
    params = urllib.parse.urlencode({"code": code, "state": state})
    return _no_cache_redirect(f"{settings.APP_FRONTEND_URL}/#/auth/github/exchange?{params}")


class GithubExchange(BaseModel):
    code: str = Field(min_length=1, max_length=256)
    verifier: str = Field(pattern=r"^[a-f0-9]{64}$")


@router.post("/github/exchange")
async def github_exchange(
    body: GithubExchange,
    background_tasks: BackgroundTasks,
    _: None = Depends(_GITHUB_OAUTH_LIMIT),
) -> dict:
    if not settings.GITHUB_CLIENT_ID or not settings.GITHUB_CLIENT_SECRET:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="GitHub OAuth is not configured. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to backend/.env",
        )

    async with httpx.AsyncClient(timeout=15.0) as client:
        # Step 1: Exchange code for access token
        token_resp = await client.post(
            "https://github.com/login/oauth/access_token",
            headers={"Accept": "application/json"},
            data={
                "client_id": settings.GITHUB_CLIENT_ID,
                "client_secret": settings.GITHUB_CLIENT_SECRET,
                "code": body.code,
                "code_verifier": body.verifier,
                "redirect_uri": f"{settings.APP_BACKEND_URL}/auth/github/callback",
            },
        )
        token_data = token_resp.json()
        gh_access_token: str = token_data.get("access_token", "")
        if not gh_access_token:
            raise HTTPException(400, "GitHub authorization expired. Try again.")

        # Steps 2+3: Fetch profile AND emails in parallel (saves ~300ms)
        gh_headers = {
            "Authorization": f"Bearer {gh_access_token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        user_resp, emails_resp = await asyncio.gather(
            client.get("https://api.github.com/user", headers=gh_headers),
            client.get("https://api.github.com/user/emails", headers=gh_headers),
            return_exceptions=True,
        )
        gh_user = (
            user_resp.json()
            if not isinstance(user_resp, Exception) and user_resp.status_code == 200
            else {}
        )
        if not gh_user.get("login"):
            raise HTTPException(502, "Could not read the GitHub profile.")
        email = ""
        if isinstance(emails_resp, Exception) or emails_resp.status_code != 200:
            raise HTTPException(502, "Could not verify the GitHub email. Please retry.")
        for e in emails_resp.json():
            if e.get("primary") and e.get("verified"):
                email = e["email"]
                break

    github_username: str = gh_user.get("login", "")
    display_name: str = gh_user.get("name") or github_username or (email.split("@")[0] if email else "Developer")
    avatar_url: str = gh_user.get("avatar_url", "")

    if not email:
        email = f"{github_username}@users.noreply.github.com"

    # Step 4: Create or update Supabase user
    if not settings.SUPABASE_SERVICE_KEY:
        raise HTTPException(503, "GitHub sign-in is unavailable.")

    from supabase import create_client
    admin_client = create_client(settings.SUPABASE_URL, settings.SUPABASE_SERVICE_KEY)

    derived_password = hashlib.sha256(
        f"idp-gh-oauth-{gh_access_token[:20]}-{email}".encode()
    ).hexdigest()

    user_metadata = {
        "name": display_name,
        "user_name": github_username,
        "avatar_url": avatar_url,
        "provider": "github",
        "role": "admin",
    }

    try:
        user_id = _find_or_create_supabase_user(
            admin_client, email, derived_password, user_metadata
        )
    except Exception as exc:
        logger.error("Failed to create/resolve Supabase user: %s", type(exc).__name__)
        raise HTTPException(502, "GitHub sign-in failed.") from exc

    # Sign in to get a Supabase JWT
    try:
        session_resp = get_auth_client().auth.sign_in_with_password({
            "email": email,
            "password": derived_password,
        })
        jwt = session_resp.session.access_token if session_resp.session else ""
    except Exception as exc:
        logger.error("Supabase sign-in failed after GitHub OAuth: %s", type(exc).__name__)
        raise HTTPException(502, "GitHub sign-in failed.") from exc

    if not jwt:
        raise HTTPException(502, "GitHub sign-in failed.")
    # Auto-install GitHub plugin without blocking the login response.
    def _upsert_github_plugin(uid, token, username, av_url):
        try:
            existing_plugin = (
                supabase.table("plugin_installations")
                .select("id")
                .eq("installed_by", uid)
                .eq("plugin_id", "plugin-github")
                .execute()
            )
            plugin_data = {
                "plugin_id": "plugin-github",
                "plugin_name": "GitHub",
                "category": "source_control",
                "status": "connected",
                "api_key_encrypted": encrypt(token),
                "project_selector": username,
                "config_data": {"username": username, "avatar_url": av_url},
                "last_sync_at": "now()",
                "installed_by": uid,
                "enabled_for_projects": [],
            }
            if existing_plugin.data:
                supabase.table("plugin_installations").update(plugin_data).eq("id", existing_plugin.data[0]["id"]).execute()
            else:
                supabase.table("plugin_installations").insert(plugin_data).execute()
        except Exception as exc:
            logger.warning("GitHub plugin install failed (non-fatal): %s", type(exc).__name__)

    if user_id:
        background_tasks.add_task(_upsert_github_plugin, user_id, gh_access_token, github_username, avatar_url)

    return {"token": jwt, "name": display_name, "email": email,
            "avatar": avatar_url, "github": github_username}


@router.post("/github")
async def github_login(body: GithubLoginRequest, _: None = Depends(_GITHUB_LIMIT)) -> dict:
    """Sign in using a GitHub Personal Access Token (legacy — kept for compatibility).

    Flow:
    1. Validate the PAT by calling GitHub's /user API
    2. Extract the user's primary email from GitHub
    3. Create or look up the user in Supabase Auth (admin API)
    4. Return a Supabase session token

    Requires SUPABASE_SERVICE_KEY in backend/.env (admin privileges needed).
    """
    # Steps 1+2: Fetch /user and /user/emails in parallel (saves ~300ms)
    gh_headers = {
        "Authorization": f"Bearer {body.token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    async with httpx.AsyncClient(timeout=10.0) as client:
        user_resp, emails_resp = await asyncio.gather(
            client.get("https://api.github.com/user", headers=gh_headers),
            client.get("https://api.github.com/user/emails", headers=gh_headers),
            return_exceptions=True,
        )

    if isinstance(user_resp, Exception) or user_resp.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid GitHub token — could not verify with GitHub API.",
        )
    gh_user = user_resp.json()

    email: str = gh_user.get("email") or ""
    if not email and not isinstance(emails_resp, Exception) and emails_resp.status_code == 200:
        emails_data = emails_resp.json()
        for e in emails_data:
            if e.get("primary") and e.get("verified"):
                email = e["email"]
                break
        if not email and emails_data:
            email = emails_data[0]["email"]

    if not email:
        # Fallback: construct email from GitHub username — still creates a valid Supabase account
        _gh_login = gh_user.get("login", "unknown")
        email = f"{_gh_login}@users.noreply.github.com"
        logger.info("Using noreply email for GitHub user %s", _gh_login)

    github_username: str = gh_user.get("login", "")
    display_name: str = gh_user.get("name") or github_username or email.split("@")[0]
    avatar_url: str = gh_user.get("avatar_url", "")

    # Step 3: Create or retrieve Supabase user via admin API (needs service key)
    if not settings.SUPABASE_SERVICE_KEY:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="GitHub login requires SUPABASE_SERVICE_KEY in backend/.env.",
        )

    from supabase import create_client
    admin_client = create_client(settings.SUPABASE_URL, settings.SUPABASE_SERVICE_KEY)

    # Use a deterministic password derived from the PAT so we can sign in again
    # This is safe — it's never exposed to the user, only used server-side
    derived_password = hashlib.sha256(
        f"idp-gh-{body.token}-{email}".encode()
    ).hexdigest()

    user_metadata = {
        "name": display_name,
        "user_name": github_username,
        "avatar_url": avatar_url,
        "provider": "github",
        "role": "admin",
    }

    try:
        user_id = _find_or_create_supabase_user(
            admin_client, email, derived_password, user_metadata
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to create user account. Please try again.",
        ) from exc

    # Step 4: Sign in with password to get a real Supabase JWT session
    try:
        session_resp = get_auth_client().auth.sign_in_with_password({
            "email": email,
            "password": derived_password,
        })
        access_token = session_resp.session.access_token if session_resp.session else None
        user_id = str(session_resp.user.id) if session_resp.user else user_id
    except Exception as exc:
        logger.error("GitHub sign-in session failed: %s", exc)
        access_token = None

    return {
        "user": {
            "id": user_id,
            "email": email,
            "name": display_name,
            "role": "admin",
        },
        "access_token": access_token,
        "github_username": github_username,
        "avatar_url": avatar_url,
    }


@router.post("/github/setup")
async def github_setup(body: GithubLoginRequest, current_user=Depends(get_current_user)) -> dict:
    """After GitHub PAT login, auto-install GitHub integration and fetch repos.

    Call this right after /auth/github succeeds.
    Returns the list of GitHub repos so the frontend can create projects.
    """
    user_id = str(current_user.id)

    async with httpx.AsyncClient(timeout=15.0) as client:
        # Fetch user repos (up to 100, sorted by most recently pushed)
        repos_resp = await client.get(
            "https://api.github.com/user/repos",
            params={"sort": "pushed", "per_page": 100, "affiliation": "owner,collaborator"},
            headers={
                "Authorization": f"Bearer {body.token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        repos: list = []
        if repos_resp.status_code == 200:
            repos = repos_resp.json()

        # Fetch GitHub user info for display name / username
        user_resp = await client.get(
            "https://api.github.com/user",
            headers={
                "Authorization": f"Bearer {body.token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        gh_user = user_resp.json() if user_resp.status_code == 200 else {}

    github_username = gh_user.get("login", "")

    # Upsert GitHub plugin installation in Supabase
    # Store the PAT encrypted in api_key_encrypted so the integration works going forward
    try:
        existing = (
            supabase.table("plugin_installations")
            .select("id")
            .eq("installed_by", user_id)
            .eq("plugin_id", "plugin-github")
            .execute()
        )
        plugin_data = {
            "plugin_id": "plugin-github",
            "plugin_name": "GitHub",
            "category": "source_control",
            "status": "connected",
            "api_key_encrypted": encrypt(body.token),
            "project_selector": github_username,
            "config_data": {
                "username": github_username,
                "avatar_url": gh_user.get("avatar_url", ""),
            },
            "last_sync_at": "now()",
            "installed_by": user_id,
            "enabled_for_projects": [],
        }
        if existing.data:
            supabase.table("plugin_installations").update(plugin_data).eq("id", existing.data[0]["id"]).execute()
        else:
            supabase.table("plugin_installations").insert(plugin_data).execute()
    except Exception as exc:
        logger.warning("Could not upsert GitHub plugin installation: %s", exc)

    # Return repo list for frontend to create projects from
    repo_list = [
        {
            "id": r.get("id"),
            "name": r.get("name"),
            "full_name": r.get("full_name"),
            "owner": r.get("owner", {}).get("login", ""),
            "description": r.get("description") or "",
            "default_branch": r.get("default_branch", "main"),
            "private": r.get("private", False),
            "url": r.get("html_url"),
            "pushed_at": r.get("pushed_at"),
        }
        for r in repos
    ]

    return {
        "github_username": github_username,
        "repos": repo_list,
        "plugin_installed": True,
    }


@router.post("/refresh")
def refresh(body: RefreshRequest, _: None = Depends(_REFRESH_LIMIT), request: Request = None) -> dict:
    """Exchange a refresh token for a fresh access token.

    Access tokens expire (default 1 hour); the client keeps the refresh_token
    and calls this to silently rotate the session instead of forcing re-login.
    """
    try:
        token = getattr(request.state, "browser_refresh", body.refresh_token) if request else body.refresh_token
        response = get_auth_client().auth.refresh_session(token)
    except Exception as exc:
        logger.warning("Refresh failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc

    if response.session is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session refresh failed.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return {
        "user": _build_user_response(response.user).model_dump() if response.user else None,
        "access_token": response.session.access_token,
        "refresh_token": response.session.refresh_token,
    }


@router.post("/logout")
def logout(credentials: HTTPAuthorizationCredentials = Depends(HTTPBearer())) -> dict:
    """Revoke only the session identified by the caller's bearer token."""
    token = credentials.credentials
    try:
        get_auth_client().auth.admin.sign_out(token, scope="local")
    except AuthApiError as exc:
        if exc.status in (401, 403, 404):
            raise HTTPException(401, "Invalid or expired session.") from exc
        raise HTTPException(502, "Could not confirm sign-out. Please try again.") from exc
    except Exception as exc:
        raise HTTPException(502, "Could not confirm sign-out. Please try again.") from exc
    forget_session(token)
    return {"success": True}


@router.get("/me", response_model=UserResponse)
async def me(current_user=Depends(get_current_user)) -> UserResponse:
    """Return the authenticated user's profile.

    Requires a valid ``Authorization: Bearer <jwt>`` header.
    """
    return _build_user_response(current_user)
