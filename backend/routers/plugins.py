"""Plugin installations router — list, upsert, delete, and test plugin configs."""

import logging
from urllib.parse import urlsplit
from config import settings
from fastapi.concurrency import run_in_threadpool
from services.plugins import fields
from typing import Any, Dict, List, Optional

from rate_limit import rate_limit
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from database import execute_async, supabase
from dependencies import get_current_user
from services.plugins import crypto
from services.plugins.base import PluginCtx
from services.plugins.registry import get_adapter, normalize_plugin_id, normalize_record
from validators import is_valid_uuid

logger = logging.getLogger(__name__)
router = APIRouter()


def _get_user_id(user: Any) -> str:
    """Safely extract user ID from Supabase User object or dict."""
    if hasattr(user, "id"):
        return str(user.id)
    if isinstance(user, dict):
        return str(user.get("id"))
    return str(user)


def _validate_enabled_projects(user_id: str, project_ids: List[str]) -> List[str]:
    """Restrict enabled_for_projects to projects the user can actually access."""
    if not project_ids:
        return []
    allowed = {p["id"] for p in supabase.table("projects").select("id")
               .eq("owner_id", user_id).in_("id", project_ids).execute().data or []}
    return [p for p in project_ids if p in allowed]


class PluginConfigUpdate(BaseModel):
    plugin_id: Optional[str] = None
    plugin_name: Optional[str] = None
    category: Optional[str] = None
    status: Optional[str] = None
    api_key: Optional[str] = None          # saved to api_key_encrypted
    api_key_hint: Optional[str] = None
    base_url: Optional[str] = None
    project_selector: Optional[str] = None
    config_data: Optional[Dict[str, Any]] = None
    enabled_for_projects: Optional[List[str]] = None
    webhook_url: Optional[str] = None


class PluginTestRequest(BaseModel):
    id: Optional[str] = None
    plugin_id: Optional[str] = None
    api_key: Optional[str] = None
    base_url: Optional[str] = None
    project_selector: Optional[str] = None
    config_data: Optional[Dict[str, Any]] = None


def _format_plugin_record(record: dict) -> dict:
    rec = normalize_record(record)
    value = crypto.decrypt_key(rec.pop("api_key_encrypted", None))
    rec["api_key_hint"] = ("••••" + value[-4:] if len(value) > 8 else "••••" if value else "")
    cfg = rec.get("config_data") or {}
    rec["configured_secrets"] = sorted(key for key in fields.PRIVATE if cfg.get(key))
    rec["config_data"] = fields.public_fields(cfg)
    if rec["plugin_id"] == "plugin-discord":
        if rec.get("base_url"):
            rec["configured_secrets"].append("webhook_url")
        rec["base_url"] = ""
    rec.pop("webhook_url", None)
    if rec["plugin_id"] in ("plugin-slack", "plugin-msteams"):
        prefix = "SLACK" if rec["plugin_id"] == "plugin-slack" else "MS"
        rec["oauth_available"] = all(getattr(settings, prefix + key, "") for key in ("_CLIENT_ID", "_CLIENT_SECRET"))
    if rec.get("status") == "connected" and not value and not rec["configured_secrets"] and rec["plugin_id"] != "plugin-prometheus":
        rec["status"] = "disconnected"
    return rec


@router.get("")
def list_plugins(current_user=Depends(get_current_user)):
    return _load_plugins(_get_user_id(current_user))


def _load_plugins(user_id):
    rows = supabase.table("plugin_installations").select("*").eq("installed_by", user_id).execute()
    return [_format_plugin_record(row) for row in rows.data or []]


def _owned(user_id, identifier):
    key = "id" if is_valid_uuid(identifier) else "plugin_id"
    rows = supabase.table("plugin_installations").select("*").eq(
        "installed_by", user_id).eq(key, identifier).limit(1).execute()
    if not rows.data:
        raise HTTPException(404, "Plugin installation not found.")
    return normalize_record(rows.data[0])


def _context(row, body):
    pid = normalize_plugin_id(row.get("plugin_id") or body.plugin_id)
    if not get_adapter(pid).plugin_ids or (body.plugin_id and normalize_plugin_id(body.plugin_id) != pid):
        raise HTTPException(400, "Choose a supported integration matching the installation.")
    cfg = fields.reveal(row.get("config_data"))
    if pid == "plugin-discord" and row.get("base_url"):
        cfg.setdefault("webhook_url", row["base_url"])
    for key, value in (body.config_data or {}).items():
        if key.startswith(("ms_", "slack_")) or key in {"access_token", "refresh_token", "client_secret"}:
            continue
        if key in fields.PRIVATE and not value:
            continue
        cfg[key] = value.strip() if isinstance(value, str) else value
    url = (body.base_url if body.base_url is not None else row.get("base_url") or "").strip().rstrip("/")
    if pid == "plugin-discord":
        if url:
            cfg["webhook_url"] = url
        url = ""
    if url:
        parsed = urlsplit(url)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise HTTPException(400, "Use a public HTTPS base URL without credentials or query parameters.")
    token = (body.api_key or "").strip()
    if not token or "••••" in token:
        if url and url != (row.get("base_url") or "").rstrip("/") and row.get("api_key_encrypted"):
            raise HTTPException(400, "Enter the token again when changing the server URL.")
        token = crypto.decrypt_key(row.get("api_key_encrypted"))
    selector = (body.project_selector if body.project_selector is not None else row.get("project_selector") or "").strip()
    return PluginCtx(plugin_id=pid, token=token, base_url=url, project_selector=selector,
                     config=cfg, installation_id=row.get("id"))


async def _verify(ctx):
    if not ctx.token and ctx.plugin_id not in {"plugin-gcp", "plugin-kubernetes", "plugin-discord", "plugin-prometheus"}:
        return False, "Enter a credential or connect with the provider first."
    try:
        if ctx.plugin_id in ("plugin-vercel", "plugin-netlify"):
            import httpx
            from services.registration import Discovery
            host = ctx.plugin_id.removeprefix("plugin-")
            async with httpx.AsyncClient(timeout=12) as client:
                discovery = Discovery(client, {host: ("", ctx.token, "")})
                result = await discovery.catalog(host)
            return True, f"Connected. Found {len(result['services'])} GitHub-linked services on the first page."
        result = await get_adapter(ctx.plugin_id).test(ctx)
        message = result.message
        if not result.success and ("https://" in message or "http://" in message or len(message) > 220):
            message = "Could not verify the connection. Check the server address, credentials and access permissions."
        for value in [ctx.token, *(ctx.config.get(key) for key in fields.PRIVATE)]:
            if value:
                message = message.replace(str(value), "[hidden]")
        return result.success, message
    except HTTPException as exc:
        return False, str(exc.detail)
    except Exception:
        return False, "Provider unavailable. Check the connection details and try again."


def _credentials(ctx):
    try:
        update = {"config_data": fields.protect(ctx.config), "base_url": ctx.base_url,
                  "project_selector": ctx.project_selector, "status": "connected"}
        if ctx.token:
            update["api_key_encrypted"] = fields.encrypt(ctx.token)
        return update
    except ValueError as exc:
        raise HTTPException(503, str(exc)) from exc


async def _save(row, body, user_id):
    ctx = _context(row, body)
    ok, message = await _verify(ctx)
    if not ok:
        raise HTTPException(400, message)
    update = _credentials(ctx)
    if body.enabled_for_projects is not None:
        ids = await run_in_threadpool(_validate_enabled_projects, user_id, body.enabled_for_projects)
        if set(ids) != set(body.enabled_for_projects):
            raise HTTPException(403, "Project access changed. Refresh your project selection.")
        if ids and ctx.plugin_id in ("plugin-vercel", "plugin-netlify"):
            from services.host_binding import verify_projects
            await verify_projects(ctx.plugin_id.removeprefix("plugin-"), ctx.token, user_id, ids)
        if ctx.plugin_id == "plugin-render" and ids:
            from services import render_releases as render
            selected = await execute_async(supabase.table("projects")
                .select("id,repo_owner,repo_name,branch,provider,render_service_ids")
                .eq("owner_id", user_id).eq("provider", "render").in_("id", ids))
            if {p["id"] for p in selected.data or []} != set(ids):
                raise HTTPException(403, "Select only Render projects that you own.")
            try:
                async with render.client(ctx.token) as client:
                    for project in selected.data:
                        matches = [svc async for svc in render.services(client, project, ctx.project_selector)]
                        if not matches:
                            raise HTTPException(400, "No service matched this repository and branch. Check your key and optional service IDs.")
            except render.RenderError as exc:
                raise HTTPException(400, str(exc)) from exc
        update["enabled_for_projects"] = ids
    return update


@router.patch("/{installation_id}", dependencies=[Depends(rate_limit(20))])
async def update_plugin(installation_id: str, body: PluginConfigUpdate, current_user=Depends(get_current_user)):
    user_id = _get_user_id(current_user)
    row = await run_in_threadpool(_owned, user_id, installation_id)
    if body.status == "disconnected":
        update = {"status": "disconnected"}
    else:
        update = await _save(row, body, user_id)
    res = await execute_async(supabase.table("plugin_installations").update(update)
                              .eq("id", row["id"]).eq("installed_by", user_id))
    if not res.data:
        raise HTTPException(409, "Installation changed. Refresh and try again.")
    return _format_plugin_record(res.data[0])


@router.post("", dependencies=[Depends(rate_limit(10))])
async def create_plugin(body: PluginConfigUpdate, current_user=Depends(get_current_user)):
    uid = _get_user_id(current_user)
    pid = normalize_plugin_id(body.plugin_id)
    if not get_adapter(pid).plugin_ids:
        raise HTTPException(400, "Unsupported integration.")
    existing = await run_in_threadpool(_load_plugins, uid)
    for row in existing:
        if row["plugin_id"] == pid:
            return row
    insert = {"installed_by": uid, "plugin_id": pid, "plugin_name": body.plugin_name or pid,
              "category": body.category or "deployment", "status": "disconnected"}
    if body.api_key or body.config_data or body.base_url:
        insert.update(await _save({}, body, uid))
    res = await execute_async(supabase.table("plugin_installations").insert(insert))
    if not res.data:
        raise HTTPException(500, "Could not install the integration.")
    return _format_plugin_record(res.data[0])


@router.post("/test", dependencies=[Depends(rate_limit(12))])
async def test_plugin_connection(body: PluginTestRequest, current_user=Depends(get_current_user)):
    uid = _get_user_id(current_user)
    row = await run_in_threadpool(_owned, uid, body.id) if body.id else {}
    ok, message = await _verify(_context(row, body))
    return {"success": ok, "message": message}


class NotifyRequest(BaseModel):
    title: str = "Test notification from Aether IDP"
    message: str = "If you received this, outbound delivery works."


@router.post("/{installation_id}/notify", dependencies=[Depends(rate_limit(10))], summary="Send a notification via a collaboration plugin")
async def notify_via_plugin(
    installation_id: str,
    body: NotifyRequest,
    current_user=Depends(get_current_user),
):
    """Manual send (and the UI's Send-test button). Only sending-capable plugins."""
    from services.notify_fanout import SEND_CAPABLE

    user_id = _get_user_id(current_user)
    query = supabase.table("plugin_installations").select("*")
    if is_valid_uuid(installation_id):
        query = query.eq("id", installation_id)
    else:
        query = query.eq("plugin_id", installation_id)
    existing = query.eq("installed_by", user_id).limit(1).execute()
    if not existing.data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plugin installation not found")
    rec = existing.data[0]
    pid = normalize_plugin_id(rec.get("plugin_id"))
    if pid not in SEND_CAPABLE:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail=f"{rec.get('plugin_name', 'Plugin')} does not support sending.")
    adapter = get_adapter(pid)
    ctx = PluginCtx(
        plugin_id=pid,
        token=crypto.decrypt_key(rec.get("api_key_encrypted")),
        base_url=rec.get("base_url") or "",
        project_selector=rec.get("project_selector") or "",
        config=fields.reveal(rec.get("config_data")),
        installation_id=rec.get("id"),
    )
    result = await adapter.send(ctx, body.title, body.message)
    return {"success": result.success, "message": result.message if result.success else "Delivery failed. Check destination and send permissions."}


@router.delete("/{installation_id}", summary="Remove a plugin installation")
async def delete_plugin(installation_id: str, current_user=Depends(get_current_user)):
    user_id = _get_user_id(current_user)
    try:
        query = supabase.table("plugin_installations").select("id, installed_by")
        if is_valid_uuid(installation_id):
            query = query.eq("id", installation_id)
        else:
            query = query.eq("plugin_id", installation_id)
        existing = query.eq("installed_by", user_id).limit(1).execute()
    except Exception:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")

    if not existing.data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Plugin installation not found")

    real_id = existing.data[0]["id"]
    supabase.table("plugin_installations").delete().eq("id", real_id).execute()
    return {"deleted": True}
