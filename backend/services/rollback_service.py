"""Rollback execution and polling service."""

import asyncio
import logging
from datetime import datetime, timezone

import httpx

from config import settings
from services import render_releases as render
from database import supabase
from validators import is_valid_uuid

logger = logging.getLogger(__name__)


class RollbackError(ValueError):
    """Caller-facing rollback failure (mapped to HTTP 400 by the router)."""


_LEGACY_PROVIDER_IDS = {
    "vercel": ("plugin-vercel", "vercel"),
    "netlify": ("plugin-netlify", "netlify"),
}


def _resolve_provider_token(provider: str, user_id: str, project_id: str) -> str:
    """Return a usable (decrypted) provider token, or '' when none is stored."""
    from services.plugins import crypto

    ids = _LEGACY_PROVIDER_IDS.get(provider or "", ())
    token = ""
    if ids:
        try:
            pi_res = supabase.table("plugin_installations").select(
                "api_key_encrypted,enabled_for_projects").eq("installed_by", user_id).eq(
                    "status", "connected").in_("plugin_id", list(ids)).execute()
            for row in pi_res.data or []:
                if project_id in (row.get("enabled_for_projects") or []):
                    token = crypto.decrypt_key(row.get("api_key_encrypted")) or ""
                    break
        except Exception as exc:
            logger.debug("Provider token lookup failed: %s", exc)
    if not token or "••••" in token:
        return ""
    return token


async def execute_rollback(project_id: str, target_deployment_id: str, user_id: str) -> str:
    """Trigger a rollback via the provider API and insert a rollback_operations row.

    Handles both internal Supabase UUIDs and external deployment IDs (e.g. 'd_...').
    Returns the newly created rollback operation id.
    """
    if not is_valid_uuid(project_id):
        raise ValueError(f"Invalid project ID format: {project_id}")

    proj_res = supabase.table("projects").select("*").eq("id", project_id).single().execute()
    if not proj_res.data:
        raise ValueError(f"Project {project_id} not found")
    project = proj_res.data

    provider = project.get("provider") or ""
    if provider == "render":
        if project.get("owner_id") != user_id:
            raise RollbackError("Only the project owner can restore a Render service.")
        try:
            deployment, token, service_id, service_name = await render.resolve(project, user_id, target_deployment_id)
        except render.RenderError as exc:
            raise RollbackError(str(exc)) from exc
    else:
        token = _resolve_provider_token(provider, user_id, project_id)
        # Find or resolve deployment
        deployment = None
        if is_valid_uuid(target_deployment_id):
            dep_res = supabase.table("deployments").select("*").eq("id", target_deployment_id).execute()
            if dep_res.data:
                deployment = dep_res.data[0]

        if not deployment:
            # Check by external_event_id or version
            dep_res = supabase.table("deployments").select("*").eq("project_id", project_id).eq("external_event_id", target_deployment_id).execute()
            if dep_res.data:
                deployment = dep_res.data[0]
            else:
                dep_res = supabase.table("deployments").select("*").eq("project_id", project_id).eq("version", target_deployment_id).execute()
                if dep_res.data:
                    deployment = dep_res.data[0]

        # If deployment is not in DB yet (e.g. selected from Vercel list directly), create record
        if not deployment:
            new_dep = {
                "project_id": project_id,
                "external_event_id": target_deployment_id,
                "version": target_deployment_id,
                "status": "ready",
                "provider": project.get("provider", "vercel"),
                "url": f"https://{project.get('vercel_project_id')}.vercel.app" if project.get("vercel_project_id") else None,
            }
            dep_insert = supabase.table("deployments").insert(new_dep).execute()
            if dep_insert.data:
                deployment = dep_insert.data[0]
            else:
                raise ValueError(f"Could not resolve or record deployment {target_deployment_id}")

    # Tenant-isolation guard: the target deployment MUST belong to the project
    # the caller is operating on. A bare id / external_event_id / version lookup
    # above can match a row in a different tenant's project, so verify it here
    # before issuing any provider call or writing a rollback row.
    if str(deployment.get("project_id") or "") != project_id:
        raise ValueError(f"Deployment {target_deployment_id} does not belong to project {project_id}")

    real_deployment_uuid = deployment["id"]
    provider_deployment_id = deployment.get("external_event_id") or deployment.get("version") or target_deployment_id
    target_version = deployment.get("version") or provider_deployment_id

    if deployment.get("status") not in ("ready", "rolled_back"):
        raise RollbackError("Choose a successful deployment.")
    if deployment.get("provider") and deployment["provider"] != provider:
        raise RollbackError("The deployment provider does not match this project.")
    if provider == "render":
        target_version = f"{service_name} · {target_version}"
    if not token:
        raise RollbackError(
            f"No {provider or 'deployment provider'} API token configured. "
            "Connect it in Integrations, then retry the rollback."
        )

    # Idempotency: one active rollback per project at a time.
    try:
        active = supabase.table("rollback_operations").select("id").eq(
            "project_id", project_id).in_("status", ["queued", "in_progress"]).limit(1).execute()
        if active.data:
            raise RollbackError("A rollback for this project is already in progress.")
    except RollbackError:
        raise
    except Exception as exc:
        raise RollbackError("Could not check for another rollback. Retry shortly.") from exc

    now = datetime.now(timezone.utc).isoformat()
    logs = [{"step": f"Requested {target_version}", "timestamp": now}]
    # Reserve a durable operation before issuing a provider mutation.
    op_res = supabase.table("rollback_operations").insert({
        "project_id": project_id, "target_deployment_id": real_deployment_uuid,
        "target_version": target_version, "status": "in_progress",
        "initiated_by": user_id, "audit_logs": logs,
    }).execute()
    if not op_res.data:
        raise RollbackError("Could not record the rollback request.")
    op_id = op_res.data[0]["id"]
    try:
        if provider == "render":
            async with render.client(token) as client:
                result = await render.request(client, f"services/{service_id}/rollback",
                                              {"deployId": provider_deployment_id})
            new_id = result.get("deploy", result).get("id")
            if not new_id or new_id == provider_deployment_id:
                raise RollbackError("Render did not return a new deployment ID. Check Render before retrying.")
            logs.append({"step": f"Render accepted {service_name} ({new_id})", "service": service_id,
                         "deploy": new_id, "timestamp": datetime.now(timezone.utc).isoformat()})
        else:
            async with httpx.AsyncClient(timeout=30.0) as client:
                if provider == "vercel" and project.get("vercel_project_id"):
                    endpoint = f"https://api.vercel.com/v1/projects/{project['vercel_project_id']}/rollback/{provider_deployment_id}"
                elif provider == "netlify" and project.get("netlify_site_id"):
                    endpoint = f"https://api.netlify.com/api/v1/sites/{project['netlify_site_id']}/deploys/{provider_deployment_id}/restore"
                else:
                    raise RollbackError("Configure the provider deployment target first.")
                params = {"teamId": project["vercel_team_id"]} if provider == "vercel" and project.get("vercel_team_id") else {}
                response = await client.post(endpoint, params=params, headers={"Authorization": f"Bearer {token}"})
                if not response.is_success:
                    raise RollbackError(f"{provider} rejected the rollback (HTTP {response.status_code}).")
                logs.append({"step": "Provider accepted the request", "timestamp": now})
        supabase.table("rollback_operations").update({"audit_logs": logs}).eq("id", op_id).execute()
    except Exception as exc:
        message = str(exc) if isinstance(exc, (RollbackError, render.RenderError)) else "Provider response unavailable. Check its dashboard before retrying."
        logs.append({"step": message, "timestamp": datetime.now(timezone.utc).isoformat()})
        supabase.table("rollback_operations").update({"audit_logs": logs, "status": "failed",
            "completed_at": datetime.now(timezone.utc).isoformat()}).eq("id", op_id).execute()
        raise RollbackError(message) from exc

    # Log activity feed entry for rollback initiation
    try:
        supabase.table("entity_activities").insert({
            "entity_type": "rollback",
            "entity_id": op_res.data[0]["id"],
            "user_id": user_id,
            "user_name": "system",
            "action": "rollback_initiated",
            "description": f"Rollback to {target_version} initiated",
            "metadata": {"target_deployment_id": real_deployment_uuid},
        }).execute()
    except Exception:
        pass

    return op_res.data[0]["id"]


async def poll_rollback_status(rollback_id: str) -> None:
    """Background task: poll the provider API for real deployment status.

    Checks Vercel/Netlify API for the actual deployment state instead of
    hardcoding success. If the provider state can never be confirmed, the
    operation is marked failed — never assumed successful.
    """
    for attempt in range(120):
        await asyncio.sleep(5)
        try:
            op_res = supabase.table("rollback_operations").select("*").eq("id", rollback_id).single().execute()
            if not op_res.data:
                break
            op = op_res.data
            if op["status"] not in ("queued", "in_progress"):
                break
            logs = op.get("audit_logs") or []
            try:
                new_status = await provider_state(op)
            except Exception:
                new_status = "in_progress"
            if new_status == "in_progress" and attempt < 119:
                continue
            if new_status == "in_progress":
                new_status = "failed"
                step = "Could not confirm completion. Check the provider dashboard before retrying."
            else:
                step = "Provider confirmed the release is live." if new_status == "success" else "Provider reported a failed deployment."
            logs.append({"step": step, "timestamp": datetime.now(timezone.utc).isoformat()})

            update_data: dict = {"status": new_status, "audit_logs": logs}
            if new_status in ("success", "failed"):
                update_data["completed_at"] = datetime.now(timezone.utc).isoformat()

            supabase.table("rollback_operations").update(update_data).eq("id", rollback_id).execute()

            if new_status in ("success", "failed"):
                # Broadcast rollback completion via WebSocket
                try:
                    from main import broadcast_to_user
                    await broadcast_to_user(op.get("initiated_by", ""), "rollback.progress", {
                        "id": rollback_id,
                        "status": new_status,
                        "completed_at": update_data.get("completed_at"),
                    })
                except Exception:
                    pass

                # Log activity feed entry
                try:
                    supabase.table("entity_activities").insert({
                        "entity_type": "rollback",
                        "entity_id": rollback_id,
                        "user_id": str(op.get("initiated_by")) if op.get("initiated_by") else None,
                        "user_name": "system",
                        "action": "status_change",
                        "description": f"Rollback to {op.get('target_version', 'previous version')} → {new_status}",
                        "metadata": {"target_deployment_id": op.get("target_deployment_id")},
                    }).execute()
                except Exception:
                    pass

                # Send email notification on success (respects preferences)
                if new_status == "success":
                    try:
                        initiator = op.get("initiated_by")
                        if initiator:
                            prefs_res = supabase.table("notification_preferences").select("*").eq("user_id", str(initiator)).execute()
                            prefs = prefs_res.data[0] if prefs_res.data and prefs_res.data[0] else {}
                            if prefs.get("email_notifications", True) and prefs.get("rollback_completed", True):
                                user_res = supabase.table("auth.users").select("email").eq("id", str(initiator)).execute()
                                to_email = user_res.data[0]["email"] if user_res.data else None
                                proj_res = supabase.table("projects").select("name").eq("id", str(op.get("project_id"))).single().execute()
                                proj_name = proj_res.data.get("name", "project") if proj_res.data else "project"
                                if to_email:
                                    from services.email_service import send_rollback_completed
                                    await send_rollback_completed(to_email, proj_name, op.get("target_version", "previous version"))
                    except Exception as exc:
                        logger.debug("Rollback email notification skipped: %s", exc)
                break
        except Exception as exc:
            logger.error("poll_rollback_status error: %s", exc)
            break


async def provider_state(op):
    project = supabase.table("projects").select("*").eq("id", op["project_id"]).single().execute().data
    provider = project["provider"]
    if provider == "render":
        meta = next((entry for entry in op["audit_logs"] if entry.get("service") and entry.get("deploy")), None)
        if not meta:
            return "in_progress"
        key, _ = await render.installation(project["id"], op["initiated_by"])
        async with render.client(key) as client:
            data = await render.request(client, f"services/{meta['service']}/deploys/{meta['deploy']}")
        if data.get("id") == meta["deploy"]:
            if data.get("status") == "live":
                return "success"
            if data.get("status") in ("build_failed", "update_failed", "pre_deploy_failed", "canceled", "deactivated"):
                return "failed"
        return "in_progress"
    dep = supabase.table("deployments").select("*").eq("id", op["target_deployment_id"]).single().execute().data
    expected = dep.get("external_event_id") or dep.get("version")
    token = _resolve_provider_token(provider, op["initiated_by"], op["project_id"])
    if not token or not expected:
        return "in_progress"
    async with httpx.AsyncClient(timeout=12, headers={"Authorization": f"Bearer {token}"}) as client:
        if provider == "vercel":
            response = await client.get(f"https://api.vercel.com/v9/projects/{project['vercel_project_id']}",
                                        params={"teamId": project["vercel_team_id"]} if project.get("vercel_team_id") else {})
            active = ((response.raise_for_status().json().get("targets") or {}).get("production") or {})
        elif provider == "netlify":
            response = await client.get(f"https://api.netlify.com/api/v1/sites/{project['netlify_site_id']}")
            active = response.raise_for_status().json().get("published_deploy") or {}
        else:
            return "in_progress"
    return "success" if expected in (active.get("id"), active.get("uid")) else "in_progress"
