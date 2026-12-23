"""One authenticated round trip for the dashboard's independent, read-only lists."""

import asyncio
import logging

from fastapi import APIRouter, Depends, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel

from dependencies import get_current_user
from models.deployment import DeploymentResponse
from models.incident import IncidentResponse
from models.notification import NotificationResponse
from models.project import ProjectResponse
from routers import audit, deployments, incidents, monitoring, notifications, projects, security, team

router = APIRouter()
logger = logging.getLogger(__name__)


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


@router.get("/dashboard", response_model=Dashboard)
async def dashboard(response: Response, current_user=Depends(get_current_user)):
    response.headers["Cache-Control"] = "private, no-store"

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
