"""FastAPI dependency functions shared across routers."""

import logging
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Lock

import jwt
from fastapi.concurrency import run_in_threadpool
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from database import supabase
from services import clerk_auth

logger = logging.getLogger(__name__)

# Reusable bearer-token extractor
_bearer = HTTPBearer(auto_error=True)

# All workers on the Render instance share an invalidation timestamp. Never
# persist access tokens. An entry is usable only until the JWT expires and
# only if its verification started after the most recent sign-out.
_IDENTITY_CACHE_TTL = 30.0
_identity_cache: dict[str, tuple[float, object, int]] = {}
_logout_marker = Path(tempfile.gettempdir()) / "aether-auth-logout"


def _generation() -> int:
    try:
        return _logout_marker.stat().st_mtime_ns
    except FileNotFoundError:
        return 0


def forget_session(token: str) -> None:
    _identity_cache.pop(token, None)
    _logout_marker.touch()


def _cached_identity(token: str):
    entry = _identity_cache.get(token)
    if entry and entry[0] > time.time() and entry[2] == _generation():
        return entry[1]
    return None


def _store_identity(token: str, user, generation: int) -> None:
    expires = time.time() + _IDENTITY_CACHE_TTL
    try:
        # Provider already authenticated it. Only shorten the cache lifetime.
        claims = jwt.decode(token, options={"verify_signature": False})
        expires = min(expires, float(claims["exp"]))
    except (jwt.PyJWTError, KeyError, TypeError, ValueError):
        pass
    if len(_identity_cache) > 4096:
        _identity_cache.clear()
    _identity_cache[token] = (expires, user, generation)



# ── Short-TTL project-access cache ──────────────────────────────────────────
# get_user_project_ids() fires two Supabase queries on every protected request.
# Membership changes (invites, accepts, ownership transfer) are rare, so a 10s
# TTL is imperceptible to users while removing ~2 network round trips from each
# authorized request across all routers. Rejection eventually-correct: a revoked
# membership is re-checked once the entry ages out.
_PROJECT_IDS_CACHE_TTL = 10.0
_project_ids_cache: dict[str, tuple[float, list[str]]] = {}

# Bounded lock stripes prevent a burst of requests for one dashboard from
# repeating auth and membership lookups. Never hold a lock across an await.
_identity_locks = [Lock() for _ in range(128)]
_project_locks = [Lock() for _ in range(128)]
# Access checks can already run on a saturated FastAPI worker pool. Use a
# separate bounded executor for the second independent GET to avoid deadlock.
_membership_pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="membership")


def _load_identity(token: str):
    with _identity_locks[hash(token) % len(_identity_locks)]:
        user = _cached_identity(token)
        if user is None:
            generation = _generation()
            if clerk_auth.is_clerk_token(token):
                user = clerk_auth.identity(token)
            else:
                user = supabase.auth.get_user(token).user
            if user is not None:
                _store_identity(token, user, generation)
        return user


async def get_current_user(request: Request, credentials: HTTPAuthorizationCredentials = Depends(_bearer)):
    user = await _authenticated_identity(credentials)
    # Gate repository actions at the authentication boundary before a handler runs.
    route = request.scope.get("route")
    if request.method == "POST" and getattr(route, "path", "").startswith("/repo/autofix/"):
        data = await request.json()
        if not isinstance(data, dict) or not isinstance(data.get("project_id"), str):
            raise HTTPException(422, "A project ID is required.")
        await run_in_threadpool(require_project_write, str(user.id), data["project_id"])
    return user


async def _authenticated_identity(
    credentials: HTTPAuthorizationCredentials = Depends(_bearer),
):
    """Extract and validate the JWT from the Authorization header.

    Cached-for-30s per token for speed. Raises HTTP 401 if the token is
    missing, malformed, or rejected by Supabase.

    Returns the Supabase user object on success.
    """
    token = credentials.credentials

    cached = _cached_identity(token)
    if cached is not None:
        return cached

    try:
        user = await run_in_threadpool(_load_identity, token)
        if user is None:
            raise ValueError("No user returned")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc

    return user


_optional_bearer = HTTPBearer(auto_error=False)


async def get_optional_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_optional_bearer),
):
    """Optionally extract user if Bearer token is provided, otherwise return None.

    Uses the same 30s identity cache as get_current_user so optional-auth
    endpoints don't add a Supabase round trip on every call.
    """
    if not credentials or not credentials.credentials:
        return None
    token = credentials.credentials

    cached = _cached_identity(token)
    if cached is not None:
        return cached

    try:
        return await run_in_threadpool(_load_identity, token)
    except Exception:
        return None


def invalidate_membership(uid):
    if uid:
        with _project_locks[hash(uid) % len(_project_locks)]:
            _project_ids_cache.pop(uid, None)


def require_project_write(uid, pid, admin=False):
    """Always check the current project, never a global account role or cached read scope."""
    if not pid or not uid:
        raise HTTPException(403, "Project access required.")
    projects = supabase.table("projects").select("owner_id,archived_at").eq("id", pid).limit(1).execute().data
    if not projects:
        raise HTTPException(404, "Project not found.")
    if projects[0].get("archived_at"):
        raise HTTPException(409, "Restore the archived project first.")
    if str(projects[0]["owner_id"]) == str(uid):
        return "owner"
    members = (supabase.table("team_members").select("role").eq("user_id", uid)
               .eq("project_id", pid).eq("status", "accepted").limit(1).execute().data)
    role = members[0]["role"] if members else None
    if role != "admin" and (admin or role != "developer"):
        raise HTTPException(403, "Your project role does not allow this action.")
    return role


def get_user_project_ids(user_id: str) -> list[str]:
    """Return all project IDs accessible to user_id.

    A user can access a project when they own it OR when they are an ACCEPTED
    member of that project's team (RBAC). Invitees who haven't accepted yet
    don't get project access — data visibility starts on acceptance.

    Results are cached per user for _PROJECT_IDS_CACHE_TTL seconds to avoid
    two Supabase round trips on every authorized request.
    """
    with _project_locks[hash(user_id) % len(_project_locks)]:
        return _load_project_ids(user_id)


def remember_dashboard_projects(user_id: str, ids: list[str], started: float) -> None:
    """Reuse a complete scoped dashboard read within the existing access TTL."""
    if len(ids) >= 1000 or time.monotonic() - started >= _PROJECT_IDS_CACHE_TTL:
        return
    lock = _project_locks[hash(user_id) % len(_project_locks)]
    if not lock.acquire(blocking=False):
        return
    try:
        cached = _project_ids_cache.get(user_id)
        if (not cached or cached[0] < started) and len(_project_ids_cache) < 4096:
            _project_ids_cache[user_id] = (started, ids)
    finally:
        lock.release()


def _load_project_ids(user_id: str) -> list[str]:
    cached = _project_ids_cache.get(user_id)
    if cached and (time.monotonic() - cached[0]) < _PROJECT_IDS_CACHE_TTL:
        return cached[1]

    memberships = (
        supabase.table("team_members")
        .select("project_id")
        .eq("user_id", user_id)
        .eq("status", "accepted")
    )
    pending = _membership_pool.submit(memberships.execute)
    try:
        owner_res = supabase.table("projects").select("id").eq("owner_id", user_id).execute()
    except Exception:
        pending.cancel()
        raise
    member_res = pending.result()
    project_ids = [r["id"] for r in (owner_res.data or [])]
    project_ids += [r["project_id"] for r in (member_res.data or [])]
    project_ids = list(dict.fromkeys(project_ids))  # dedupe, preserve order

    if len(_project_ids_cache) > 4096:
        _project_ids_cache.clear()
    _project_ids_cache[user_id] = (time.monotonic(), project_ids)
    return project_ids
