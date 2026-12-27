"""Monitoring router — alerts, plugin sync, and service probing."""

import asyncio
import logging
import secrets
from typing import Any, Dict, Optional

from fastapi.concurrency import run_in_threadpool
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from pydantic import BaseModel

from background.plugin_sync import sync_all_plugins
from config import settings
from database import execute_async, supabase
from dependencies import require_project_write, get_current_user, get_optional_user, get_user_project_ids
from services.incident_service import create_from_alert
from services.plugins import crypto
from services.plugins.registry import normalize_plugin_id
from services import sentry_service
from services.service_prober import probe_project, trigger_test_event
from validators import is_valid_uuid

logger = logging.getLogger(__name__)
router = APIRouter()


def _user_project_ids(user_id: str) -> list[str]:
    return get_user_project_ids(user_id)


class TriggerTestRequest(BaseModel):
    project_id: str
    test_type: str
    custom_url: Optional[str] = None


class EventIntakeRequest(BaseModel):
    project_id: Optional[str] = None
    source: str = "test_runner"
    title: str
    description: Optional[str] = None
    severity: str = "high"
    status: str = "firing"
    labels: Optional[Dict[str, Any]] = None
    value: Optional[str] = None
    threshold: Optional[str] = None


@router.get("/alerts")
def list_alerts(project_id: str = None, current_user=Depends(get_current_user)):
    """Return monitoring alerts for the authenticated user's projects."""
    project_ids = _user_project_ids(str(current_user.id))
    if not project_ids:
        return []

    query = supabase.table("monitoring_alerts").select("*").in_("project_id", project_ids)
    if project_id:
        if is_valid_uuid(project_id):
            if project_id not in project_ids:
                return []
            query = query.eq("project_id", project_id)
        else:
            p_res = supabase.table("projects").select("id").eq("name", project_id).in_("id", project_ids).execute()
            if p_res.data:
                query = query.eq("project_id", p_res.data[0]["id"])
            else:
                return []
    res = query.order("fired_at", desc=True).limit(100).execute()
    return res.data or []


def _resolve_project_param(project_id: str, project_ids: list[str]) -> str:
    """Resolve a project_id path/query value (UUID or name) within the caller's scope."""
    if is_valid_uuid(project_id):
        if project_id in project_ids:
            return project_id
    else:
        p_res = supabase.table("projects").select("id").eq("name", project_id).in_("id", project_ids).execute()
        if p_res.data:
            return p_res.data[0]["id"]
    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")


@router.post("/sync")
async def trigger_monitoring_sync(
    background_tasks: BackgroundTasks,
    current_user=Depends(get_current_user),
):
    """Trigger an immediate background synchronization across all active plugins."""
    background_tasks.add_task(sync_all_plugins, str(current_user.id))
    return {"status": "sync_triggered"}


@router.post("/probe/{project_id}")
async def handle_probe(
    project_id: str,
    custom_url: Optional[str] = None,
    current_user=Depends(get_current_user),
):
    """Probe the specified project endpoints and record alerts/incidents."""
    project_ids = await run_in_threadpool(_user_project_ids, str(current_user.id))
    resolved = await run_in_threadpool(_resolve_project_param, project_id, project_ids)
    await run_in_threadpool(require_project_write, str(current_user.id), resolved)

    try:
        results = await probe_project(project_id=resolved, custom_url=custom_url)
        return results
    except ValueError as val_err:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(val_err)) from val_err
    except Exception as exc:
        logger.error("Probe failed for project %s: %s", project_id, exc)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Probe execution failed") from exc


@router.post("/trigger-test")
async def handle_trigger_test(
    body: TriggerTestRequest,
    current_user=Depends(get_current_user),
):
    """Execute a simulated testing button action (500, slow request, storm, etc.)."""
    project_ids = await run_in_threadpool(_user_project_ids, str(current_user.id))
    resolved = await run_in_threadpool(_resolve_project_param, body.project_id, project_ids)
    await run_in_threadpool(require_project_write, str(current_user.id), resolved)

    try:
        outcome = await trigger_test_event(
            project_id=resolved,
            test_type=body.test_type,
            custom_url=body.custom_url,
        )
        return outcome
    except ValueError as val_err:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(val_err)) from val_err
    except Exception as exc:
        logger.error("Trigger test failed: %s", exc)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Test trigger failed") from exc


@router.post("/events")
def ingest_event(
    body: EventIntakeRequest,
    background_tasks: BackgroundTasks,
    request: Request,
    current_user=Depends(get_optional_user),
):
    """Direct event intake from external test runners, deployed sites, or client telemetry.

    Authenticated callers may create alerts in their own projects including the
    auto-incident flow.  Unauthenticated callers MUST supply:
      - an explicit, valid ``project_id`` (UUID), AND
      - an ``X-Event-Intake-Secret`` header matching ``settings.EVENT_INTAKE_TOKEN``.
    Without the shared secret anonymous callers are rejected (fail-closed).
    Unauthenticated events never trigger incidents, notifications, or emails.
    """
    assigned_project_id = None
    if current_user:
        project_ids = _user_project_ids(str(current_user.id))
        if body.project_id and body.project_id in project_ids:
            require_project_write(str(current_user.id), body.project_id)
            assigned_project_id = body.project_id
    else:
        # Unauthenticated: require BOTH a valid UUID project_id AND the shared
        # intake secret so random callers cannot inject cross-tenant alerts.
        intake_secret = request.headers.get("x-event-intake-secret", "")
        if (
            settings.EVENT_INTAKE_TOKEN
            and secrets.compare_digest(intake_secret, settings.EVENT_INTAKE_TOKEN)
            and body.project_id
            and is_valid_uuid(body.project_id)
        ):
            assigned_project_id = body.project_id

    if not assigned_project_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No project available for event assignment.")

    alert_row = {
        "source": body.source,
        "title": body.title,
        "description": body.description,
        "severity": body.severity,
        "status": body.status,
        "project_id": assigned_project_id,
        "labels": body.labels or {},
        "value": body.value,
        "threshold": body.threshold,
    }

    res = supabase.table("monitoring_alerts").insert(alert_row).execute()
    if not res.data:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to persist alert")

    created = res.data[0]
    # Unauthenticated events are ingest-only — no incident/email side effects.
    if body.status == "firing" and current_user is not None:
        background_tasks.add_task(create_from_alert, created)

    return {"status": "accepted", "alert": created}


@router.get("/sentry/issues", summary="Live Sentry issues for the Sentry tab")
async def list_sentry_issues(current_user=Depends(get_current_user)):
    """Fetch full issue rows from each connected Sentry installation.

    Per-installation failures are isolated — one bad token never blanks the tab.
    Returns [] when no Sentry plugin is connected (the tab's empty state covers it).
    """
    user_id = str(current_user.id)
    try:
        res = await execute_async(supabase.table("plugin_installations").select("*").eq(
            "installed_by", user_id).eq("status", "connected"))
        installations = res.data or []
    except Exception as exc:
        logger.warning("sentry issues: installations unreadable: %s", exc)
        return []

    async def fetch(org: str, project: str, token: str) -> list:
        try:
            rows = await sentry_service.fetch_issue_details(org, project, token)
            return [{**issue, "sentry_org": org} for issue in rows]
        except Exception as exc:
            logger.warning("sentry issues fetch failed for %s/%s: %s", org, project, exc)
            return []

    issues: list = []
    for inst in installations:
        if normalize_plugin_id(inst.get("plugin_id")) != "plugin-sentry":
            continue
        if (inst.get("status") or "") != "connected":
            continue
        token = crypto.decrypt_key(inst.get("api_key_encrypted"))
        if not token or "••••" in token:
            continue
        config = inst.get("config_data") or {}
        org = str(config.get("org") or "").strip()
        raw = config.get("projects") or config.get("project") or ""
        projects = [p.strip() for p in (raw if isinstance(raw, list) else str(raw).split(",")) if str(p).strip()]
        if not org or not projects:
            continue
        # Keep the provider fan-out bounded and preserve configured order.
        for start in range(0, len(projects), 4):
            groups = await asyncio.gather(*(
                fetch(org, project, token) for project in projects[start:start + 4]
            ))
            for group in groups:
                issues.extend(group)
    return issues
