"""One authenticated round trip for the dashboard's independent, read-only lists."""

import asyncio
import logging
import time

from fastapi import APIRouter, Depends, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel

from dependencies import get_current_user, remember_dashboard_projects
from workspace_reads import read_workspace
from models.deployment import DeploymentResponse
from models.incident import IncidentResponse
from models.notification import NotificationResponse
from models.project import ProjectResponse
from routers import audit, deployments, incidents, monitoring, notifications, projects, security, team

router = APIRouter()
logger = logging.getLogger(__name__)


class IncidentHistory(BaseModel):
    comments: list[dict]
    timeline: list[dict]
    feedback: list[dict]


class DeploymentFeed(BaseModel):
    comments: list[dict]
    activity: list[dict]


class Dashboard(BaseModel):
    # Keep the same field filtering as the standalone response models.
    projects: list[ProjectResponse] | None
    incidents: list[IncidentResponse] | None
    notifications: list[NotificationResponse] | None
    deployments: list[DeploymentResponse] | None
    alerts: list[dict] | None
    audit: list[dict] | None
    team: list[dict] | None
    security: dict | None
    incident_history: dict[str, IncidentHistory] = {}
    deployment_feeds: dict[str, DeploymentFeed] = {}


@router.get("/dashboard", response_model=Dashboard)
async def dashboard(response: Response, current_user=Depends(get_current_user)):
    response.headers["Cache-Control"] = "private, no-store"
    started = time.monotonic()
    batch = await run_in_threadpool(read_workspace, "dashboard", str(current_user.id), version=2)
    if not batch:
        batch = await run_in_threadpool(read_workspace, "dashboard", str(current_user.id))
    if batch:
        try:
            notifications.flatten_notifications(batch["notifications"])
            scope = batch["security"]
            scope["incidents"] = [security._format_incident(row) for row in scope["incidents"]]
            batch["team"] = team.public_members(batch.get("team") or [])
            result = Dashboard.model_validate(batch)
            if result.projects is not None:
                remember_dashboard_projects(str(current_user.id), [p.id for p in result.projects], started)
            return result
        except (KeyError, ValueError, TypeError, AttributeError):
            logger.warning("Invalid dashboard result, falling back to individual panels")

    async def read(fn, **params):
        try:
            return await run_in_threadpool(fn, current_user=current_user, **params)
        except Exception as exc:
            # A failed list must not hide the other panels or disclose upstream errors.
            logger.warning("Dashboard %s failed (%s)", fn.__name__, type(exc).__name__)
            return None

    # Reuse the scoped handlers. Pass FastAPI Query defaults explicitly because
    # these calls don't run through parameter injection. Plugins may seed on GET.
    reads = {
        "projects": read(projects.list_projects),
        "incidents": read(incidents.list_incidents),
        "notifications": read(notifications.list_notifications),
        "deployments": read(deployments.list_deployments),
        "alerts": read(monitoring.list_alerts),
        "audit": read(audit.list_audit_logs, limit=50, offset=0, project_id=None),
        "team": read(team.list_team_members),
        "security": read(security.get_security_incidents, project_id=None, service_id=None,
                         severity=None, status=None, limit=50, offset=0),
    }
    return dict(zip(reads, await asyncio.gather(*reads.values())))
