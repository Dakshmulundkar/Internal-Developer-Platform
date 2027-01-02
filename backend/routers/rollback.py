"""Rollback router — trigger and status endpoints."""

import logging
import asyncio
from datetime import datetime, timezone
from services import render_releases
from services.rollback_service import provider_state

from rate_limit import rate_limit
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from fastapi.concurrency import run_in_threadpool

from database import supabase
from dependencies import get_current_user, get_user_project_ids
from models.rollback import RollbackRequest, RollbackResponse
from services.rollback_service import RollbackError, execute_rollback, poll_rollback_status

logger = logging.getLogger(__name__)
router = APIRouter()


_locks = [asyncio.Lock() for _ in range(64)]


def _project(project_id, uid):
    rows = supabase.table("projects").select("*").eq("id", project_id).limit(1).execute()
    if not rows.data:
        raise HTTPException(404, "Project unavailable.")
    project = rows.data[0]
    if project.get("archived_at"):
        raise HTTPException(409, "Restore the archived project first.")
    if str(project["owner_id"]) != uid:
        if project["provider"] == "render":
            raise HTTPException(403, "Only the project owner can restore Render services.")
        members = supabase.table("team_members").select("role").eq("user_id", uid).eq(
            "project_id", project_id).eq("status", "accepted").execute()
        if not any(m["role"] in ("admin", "developer") for m in members.data or []):
            raise HTTPException(403, "You do not have deployment access.")
    return project


@router.get("/render/{project_id}/targets")
async def render_targets(project_id: str, current_user=Depends(get_current_user)):
    uid = str(current_user.id)
    project = await run_in_threadpool(_project, project_id, uid)
    if project["provider"] != "render":
        raise HTTPException(400, "Choose a Render project.")
    try:
        return await render_releases.candidates(project, uid)
    except render_releases.RenderError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("", dependencies=[Depends(rate_limit(6))], status_code=status.HTTP_202_ACCEPTED)
async def start_rollback(
    body: RollbackRequest,
    background_tasks: BackgroundTasks,
    current_user=Depends(get_current_user),
):
    """Initiate a rollback and kick off background polling."""
    project_ids = await run_in_threadpool(get_user_project_ids, str(current_user.id))
    if body.project_id not in project_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied — you are not a member of this project",
        )

    try:
        await run_in_threadpool(_project, body.project_id, str(current_user.id))
        async with _locks[hash(body.project_id) % len(_locks)]:
            rollback_id = await execute_rollback(
                project_id=body.project_id, target_deployment_id=body.target_deployment_id,
                user_id=str(current_user.id),
            )
    except RollbackError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except Exception as exc:
        logger.error("execute_rollback error: %s", exc)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Rollback failed") from exc

    background_tasks.add_task(poll_rollback_status, rollback_id)
    return {"rollback_id": rollback_id, "status": "in_progress"}


@router.get("/{rollback_id}", response_model=RollbackResponse)
async def get_rollback(rollback_id: str, current_user=Depends(get_current_user)):
    """Fetch the current status of a rollback operation."""
    project_ids = await run_in_threadpool(get_user_project_ids, str(current_user.id))
    res = supabase.table("rollback_operations").select("*").eq("id", rollback_id).single().execute()
    if not res.data or res.data.get("project_id") not in project_ids:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Rollback not found")
    op = res.data
    # A web service may replace the worker that was polling its own release.
    if op["status"] == "in_progress" and any(isinstance(item, dict) and item.get("deploy") for item in op["audit_logs"] or []):
        try:
            state = await provider_state(op)
            if state in ("success", "failed"):
                logs = op["audit_logs"] + [{"step": f"Render reported {state}."}]
                updated = {"status": state, "completed_at": datetime.now(timezone.utc).isoformat(), "audit_logs": logs}
                supabase.table("rollback_operations").update(updated).eq("id", rollback_id).eq("status", "in_progress").execute()
                op.update(updated)
        except Exception:
            logger.warning("Waiting for Render confirmation")
    return RollbackResponse(
        rollback_id=op["id"],
        status=op.get("status", "in_progress"),
        audit_logs=op.get("audit_logs", []),
    )
