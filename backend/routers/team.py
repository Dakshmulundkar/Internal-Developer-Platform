"""Team management router — add/remove team members, list team, search users."""

import asyncio
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status

from routers import invite_links
from dependencies import invalidate_membership
from database import supabase
from dependencies import get_current_user, get_user_project_ids
from pydantic import BaseModel
from rate_limit import rate_limit

logger = logging.getLogger(__name__)
router = APIRouter()
router.include_router(invite_links.router)

_VALID_ROLES = {"viewer", "developer", "admin"}
_ADMIN_ROLES = {"admin", "owner"}

class TeamMemberUpdate(BaseModel):
    role: str = None


def _user_project_ids(user_id: str) -> list[str]:
    return get_user_project_ids(user_id)


def _caller_role(user_id: str, project_id: str) -> str | None:
    """Return the caller's highest role on the project (owner > admin > developer > viewer).

    Returns None (instead of raising) if the project is missing or unreadable,
    so callers can distinguish "not found" from "forbidden" cleanly.
    """
    try:
        owner = supabase.table("projects").select("owner_id").eq("id", project_id).single().execute()
        if owner.data and str(owner.data.get("owner_id")) == str(user_id):
            return "owner"
    except Exception as exc:
        logger.debug("[Team] owner lookup failed for project %s: %s", project_id, exc)
        return None
    res = (
        supabase.table("team_members")
        .select("role")
        .eq("project_id", project_id)
        .eq("user_id", user_id)
        .eq("status", "accepted")  # pending invites don't grant management rights
        .execute()
    )
    roles = [r.get("role") for r in (res.data or []) if r.get("role")]
    for role in ("admin", "developer", "viewer"):
        if role in roles:
            return role
    return None


def public_members(rows):
    return [{k: v for k, v in row.items() if k not in ("invite_token", "invite_expires_at")}
            for row in rows if row.get("status") != "declined"]


@router.get("")
def list_team_members(project_id: str = None, current_user=Depends(get_current_user)):
    """List team members for the user's projects."""
    user_id = str(current_user.id)
    project_ids = _user_project_ids(user_id)
    if not project_ids:
        return []

    query = supabase.table("team_members").select("*").in_("project_id", project_ids)
    if project_id:
        query = query.eq("project_id", project_id)
    res = query.execute()
    return public_members(res.data or [])


@router.post("/{member_id}/accept")
async def accept_team_invite(member_id: str, token: str = "", current_user=Depends(get_current_user),
                             x_invite_token: str = Header("")):
    """Accept a pending team invite.

    The invite token is validated against the stored token + expiry.
    The authenticated user must match the invited email.
    """
    user_id = str(current_user.id)
    user_email = getattr(current_user, "email", "")

    member = supabase.table("team_members").select("*").eq("id", member_id).execute()
    if not member.data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invite not found")

    row = member.data[0]

    token = token or x_invite_token
    # Validate token
    stored_token = row.get("invite_token")
    if not stored_token or stored_token != token:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid invite token")

    # Check expiry
    expires_at = row.get("invite_expires_at")
    if expires_at:
        try:
            exp = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
            if datetime.now(timezone.utc) > exp:
                raise HTTPException(status_code=status.HTTP_410_GONE, detail="Invite has expired")
        except ValueError:
            pass

    # Ensure the caller's email matches the invite (or user_id already matches)
    if row.get("status") != "invited" or (
        str(row["user_id"]) != user_id if row.get("user_id")
        else not user_email or (row.get("email") or "").lower() != user_email.lower()
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This invite was not sent to your account")

    # Accept: set status + bind user_id if not already set
    update_data: dict = {"status": "accepted", "invite_token": None}
    if not row.get("user_id"):
        update_data["user_id"] = user_id

    res = supabase.table("team_members").update(update_data).eq("id", member_id).eq("status", "invited").eq("invite_token", token).execute()
    if not res.data:
        raise HTTPException(410, "Invitation no longer available.")
    invalidate_membership(user_id)

    # Mark the notification as read
    try:
        supabase.table("notifications").update({"read": True}).eq("data->>team_member_id", member_id).execute()
    except Exception as notif_err:
        logger.info("[Team] notification mark-read skipped (non-fatal): %s", notif_err)

    # ── Live push: every connected teammate (incl. the owner) instantly sees
    #    the new accepted member and the acceptor's pending invite vanish. ──
    try:
        from services.websocket_service import broadcast_to_project
        row["status"] = "accepted"
        row["user_id"] = row.get("user_id") or user_id
        row["invite_token"] = None
        await broadcast_to_project(
            str(row.get("project_id") or ""),
            "team.members.changed",
            {"member": row, "action": "accepted", "actor_email": user_email},
        )
    except Exception as ws_err:
        logger.info("[Team] accept broadcast skipped (non-fatal): %s", ws_err)

    return res.data[0] if res.data else {"accepted": True}


@router.post("/{member_id}/decline")
async def decline_team_invite(member_id: str, token: str = "", current_user=Depends(get_current_user),
                              x_invite_token: str = Header("")):
    """Decline a pending team invite."""
    token = token or x_invite_token
    user_id = str(current_user.id)
    user_email = getattr(current_user, "email", "")

    member = supabase.table("team_members").select("*").eq("id", member_id).execute()
    if not member.data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invite not found")

    row = member.data[0]
    stored_token = row.get("invite_token")
    if not stored_token or stored_token != token:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid invite token")

    if row.get("status") != "invited" or (
        str(row["user_id"]) != user_id if row.get("user_id")
        else not user_email or (row.get("email") or "").lower() != user_email.lower()
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This invite was not sent to your account")

    res = supabase.table("team_members").update({"status": "declined", "invite_token": None}).eq("id", member_id).eq("status", "invited").eq("invite_token", token).execute()

    # Mark the notification as read
    try:
        supabase.table("notifications").update({"read": True}).eq("data->>team_member_id", member_id).execute()
    except Exception as notif_err:
        logger.info("[Team] notification mark-read skipped (non-fatal): %s", notif_err)

    # ── Live push: owner + teammates instantly see the invite disappear ──
    try:
        from services.websocket_service import broadcast_to_project
        row["status"] = "declined"
        row["invite_token"] = None
        await broadcast_to_project(
            str(row.get("project_id") or ""),
            "team.members.changed",
            {"member": row, "action": "declined", "actor_email": user_email},
        )
    except Exception as ws_err:
        logger.info("[Team] decline broadcast skipped (non-fatal): %s", ws_err)

    return {"declined": True, "id": member_id}


@router.get("/invites/pending")
async def get_pending_invites(current_user=Depends(get_current_user)):
    """Load invites sent to the verified email and the user ID concurrently."""
    from database import execute_async

    email = getattr(current_user, "email", "")

    async def lookup(column, value):
        if not value:
            return []
        response = await execute_async(
            supabase.table("team_members").select("*, projects(name)")
            .eq("status", "invited").eq(column, value)
        )
        return response.data or []

    by_email, by_uid = await asyncio.gather(
        lookup("email", email), lookup("user_id", str(current_user.id)),
        return_exceptions=True,
    )
    if isinstance(by_uid, Exception) and (not email or isinstance(by_email, Exception)):
        raise by_uid
    rows = [] if isinstance(by_email, Exception) else by_email
    if not isinstance(by_uid, Exception):
        seen = {row["id"] for row in rows}
        rows.extend(row for row in by_uid if row["id"] not in seen)

    # Flatten projects(name) join
    for row in rows:
        if isinstance(row.get("projects"), dict):
            row["project_name"] = row["projects"].get("name", row.get("project_id", ""))
        else:
            row["project_name"] = row.get("project_id", "")

    return rows


@router.patch("/{member_id}")
async def update_team_member_role(
    member_id: str,
    body: TeamMemberUpdate,
    current_user=Depends(get_current_user),
):
    """Update a team member's role."""
    user_id = str(current_user.id)
    member = supabase.table("team_members").select("*").eq("id", member_id).execute()
    if not member.data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Team member not found")

    project_id = member.data[0].get("project_id")
    caller_role = _caller_role(user_id, project_id)
    if caller_role not in _ADMIN_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only admins can manage team members")

    if body.role not in _VALID_ROLES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid role. Must be one of: {sorted(_VALID_ROLES)}",
        )
    if body.role == "admin" and caller_role != "owner":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the project owner can assign the admin role")

    # Never allow changing or stripping the project owner's own role
    owner_res = supabase.table("projects").select("owner_id").eq("id", project_id).single().execute()
    target_user_id = member.data[0].get("user_id")
    if member.data[0].get("role") == "admin" and caller_role != "owner":
        raise HTTPException(403, "Only the owner may manage administrators.")
    if owner_res.data and target_user_id and str(owner_res.data.get("owner_id")) == str(target_user_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="The project owner's role cannot be changed")

    res = supabase.table("team_members").update({"role": body.role}).eq("id", member_id).execute()
    await _changed(project_id, target_user_id)
    return next(iter(public_members(res.data or [])), {"success": True})


@router.delete("/{member_id}")
async def remove_team_member(member_id: str, current_user=Depends(get_current_user)):
    """Remove a team member from a project."""
    user_id = str(current_user.id)
    member = supabase.table("team_members").select("*").eq("id", member_id).execute()
    if not member.data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Team member not found")

    project_id = member.data[0].get("project_id")
    caller_role = _caller_role(user_id, project_id)
    if caller_role not in _ADMIN_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only admins can manage team members")

    # The project owner can never be removed via the team endpoint
    owner_res = supabase.table("projects").select("owner_id").eq("id", project_id).single().execute()
    target_user_id = member.data[0].get("user_id")
    if member.data[0].get("role") == "admin" and caller_role != "owner":
        raise HTTPException(403, "Only the owner may manage administrators.")
    if owner_res.data and target_user_id and str(owner_res.data.get("owner_id")) == str(target_user_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="The project owner cannot be removed")

    supabase.table("team_members").delete().eq("id", member_id).execute()
    await _changed(project_id, target_user_id)
    return {"deleted": True, "id": member_id}


async def _changed(project_id, target):
    from services.websocket_service import broadcast_to_project
    invalidate_membership(target)
    if target:
        from main import broadcast_to_user
        await broadcast_to_user(str(target), "team.members.changed", {})
    await broadcast_to_project(project_id, "team.members.changed", {})


@router.get("/search")
def search_users(
    q: str = Query("", min_length=1),
    _rate=Depends(rate_limit(30, 60)),
    current_user=Depends(get_current_user),
):
    """Autocomplete only accepted teammates in projects the caller can see."""
    projects = get_user_project_ids(str(current_user.id))
    if not projects:
        return []
    rows = (supabase.table("team_members").select("user_id,email,name,avatar_url")
            .eq("status", "accepted").in_("project_id", projects).execute().data)
    needle = q.strip().casefold()
    matches = {r["user_id"]: dict(id=r["user_id"], email=r["email"], name=r["name"],
                                 avatar_url=r.get("avatar_url") or "")
               for r in rows or [] if r.get("user_id") and needle in
               f"{r.get('name')} {r.get('email')}".casefold()}
    return list(matches.values())[:10]
