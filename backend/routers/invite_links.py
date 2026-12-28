"""Project-bound invitations. Only token digests are persisted."""
import hashlib
import secrets
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from database import execute_async, supabase
from dependencies import get_current_user, invalidate_membership, require_project_write
from rate_limit import rate_limit
from services.websocket_service import broadcast_to_project

router = APIRouter(prefix="/links")
FIELDS = "id,project_id,role,max_uses,uses,expires_at"


class Link(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: UUID
    role: Literal["viewer", "developer"] = "viewer"
    max_uses: Literal[1, 25] = 1


class Secret(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


@router.post("", dependencies=[Depends(rate_limit(20, 60))])
def create(body: Link, current_user=Depends(get_current_user)):
    uid, pid = str(current_user.id), str(body.project_id)
    require_project_write(uid, pid, admin=True)
    token = secrets.token_urlsafe(32)
    row = supabase.table("project_invite_links").insert({
        **body.model_dump(mode="json"), "created_by": uid, "token_hash": digest(token)
    }).execute().data[0]
    return {**{k: row[k] for k in FIELDS.split(",")}, "token": token}


@router.get("")
def active(project_id: UUID, current_user=Depends(get_current_user)):
    pid = str(project_id)
    require_project_write(str(current_user.id), pid, admin=True)
    rows = (supabase.table("project_invite_links").select(FIELDS).eq("project_id", pid)
            .eq("revoked", False).gt("expires_at", datetime.now(timezone.utc).isoformat())
            .order("expires_at", desc=True).execute().data)
    return [row for row in rows if row["uses"] < row["max_uses"]]


@router.delete("/{link_id}")
def revoke(link_id: UUID, project_id: UUID, current_user=Depends(get_current_user)):
    pid = str(project_id)
    require_project_write(str(current_user.id), pid, admin=True)
    supabase.table("project_invite_links").update({"revoked": True}).eq(
        "project_id", pid).eq("id", str(link_id)).execute()
    return {"revoked": True}


@router.post("/{action}", dependencies=[Depends(rate_limit(30, 60))])
async def use(action: Literal["preview", "join"], body: Secret, current_user=Depends(get_current_user)):
    uid = str(current_user.id)
    result = (await execute_async(supabase.rpc("aether_invite_v2", {
        "digest_key": digest(body.token), "actor": uid, "redeem": action == "join",
        "actor_email": current_user.email,
    }))).data
    if not result or result.get("error"):
        raise HTTPException(410, "This invitation is unavailable. Ask the project admin for a new link.")
    if action == "join":
        invalidate_membership(uid)
        await broadcast_to_project(result["project_id"], "team.members.changed", {"action": "joined"})
    return result
