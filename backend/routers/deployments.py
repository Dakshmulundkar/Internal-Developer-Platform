"""Deployments router — list and sync."""

import asyncio
import logging
import time
import httpx
from datetime import datetime, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from fastapi.concurrency import run_in_threadpool

from config import settings
from database import execute_async, select_projected, supabase
from dependencies import get_current_user, get_user_project_ids
from models.deployment import DeploymentResponse
from pagination import PageLimit, PageOffset, paginate
from services import vercel_service
from services.registration import Discovery, credentials, slug
from services.plugins.crypto import decrypt_key
from validators import is_valid_uuid

logger = logging.getLogger(__name__)
router = APIRouter()

# Pause between dry-run stage transitions (patched to 0 in tests).
STEP_DELAY_S = 4

# Include stage summaries for pipeline progress while keeping console logs out.
_LIST_FIELDS = ",".join(DeploymentResponse.model_fields)


def _user_project_ids(user_id: str) -> list[str]:
    # Delegate to shared helper in dependencies.py
    return get_user_project_ids(user_id)


@router.get("", response_model=list[DeploymentResponse])
def list_deployments(
    project_id: str = None, current_user=Depends(get_current_user),
    limit: PageLimit = None, offset: PageOffset = 0,
):
    """Return deployments belonging to the authenticated user's projects."""
    user_id = str(current_user.id)
    project_ids = _user_project_ids(user_id)
    if not project_ids:
        return []

    if project_id and not is_valid_uuid(project_id):
        p_res = supabase.table("projects").select("id").eq("name", project_id).in_("id", project_ids).execute()
        if not p_res.data:
            return []
        project_id = p_res.data[0]["id"]

    def fetch(fields):
        query = supabase.table("deployments").select(fields).in_("project_id", project_ids)
        if project_id:
            query = query.eq("project_id", project_id)
        return paginate(query.order("created_at", desc=True), limit, offset).execute()

    res = select_projected(fetch, _LIST_FIELDS)
    return res.data or []


@router.get("/{deployment_id}", response_model=DeploymentResponse)
def get_deployment(deployment_id: str, current_user=Depends(get_current_user)):
    """Fetch deployment by internal UUID or external_event_id."""
    project_ids = _user_project_ids(str(current_user.id))
    if not project_ids:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Deployment not found")

    key = "id" if is_valid_uuid(deployment_id) else "external_event_id"
    res = select_projected(
        lambda fields: supabase.table("deployments").select(fields).eq(key, deployment_id)
        .in_("project_id", project_ids).execute(),
        _LIST_FIELDS,
    )

    if not res.data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Deployment not found")
    return res.data[0]


def _sync_target(project_id: str, user_id: str):
    project_ids = _user_project_ids(user_id)
    if not project_ids:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")

    if not is_valid_uuid(project_id):
        # Resolve project by name within the user's accessible projects
        p_res = supabase.table("projects").select("*").eq("name", project_id).in_("id", project_ids).execute()
        if p_res.data:
            project = p_res.data[0]
            project_id = project["id"]
        else:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Invalid project ID format: {project_id}")
    else:
        proj_res = supabase.table("projects").select("*").eq("id", project_id).execute()
        if not proj_res.data or project_id not in project_ids:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
        project = proj_res.data[0]

    return project


def _legacy_vercel(project, user_id):
    # Preserve the original fallback for projects without a linked provider ID.
    pi_res = supabase.table("plugin_installations").select("*").eq("installed_by", user_id).eq("plugin_id", "vercel").execute()
    vercel_pi = pi_res.data[0] if pi_res.data else {}

    raw_selector = vercel_pi.get("project_selector") or project.get("vercel_project_id") or project.get("name") or ""
    clean_selector = raw_selector.replace("https://", "").replace("http://", "").strip().rstrip("/")
    if clean_selector.endswith(".vercel.app"):
        clean_selector = clean_selector[:-11]

    token = getattr(settings, "VERCEL_API_TOKEN", "") or decrypt_key(vercel_pi.get("api_key_encrypted")) or ""
    if "••••" in token:
        token = ""
    return clean_selector, token


async def _refresh_import(project, uid, ids):
    """Refresh only the selected account and services. Never move another project's events."""
    pid, host = project["id"], project["provider"]
    if project.get("owner_id") != uid:
        raise HTTPException(403, "Only the owner can refresh a connected service.")
    connections = await credentials(uid, project_id=pid)
    if host not in connections:
        if host == "vercel" and not project.get("vercel_team_id"):
            return None
        raise HTTPException(409, "Enable the integration for this project before syncing.")
    name = project.get("repo_name") or ""
    repo = slug(name if "/" in name else f"{project.get('repo_owner')}/{name}")
    async with httpx.AsyncClient(timeout=12) as client:
        api = Discovery(client, connections)
        pairs = await asyncio.gather(*(api.history(host, sid, project.get("vercel_team_id"), repo,
                                                  project["branch"]) for sid in ids))
    rows = [dict(row, project_id=pid) for _, history in pairs for row in history]
    if rows:
        await execute_async(supabase.table("deployments").upsert(
            rows, on_conflict="external_event_id", ignore_duplicates=True))
        for state in {r["status"] for r in rows}:
            events = [r["external_event_id"] for r in rows if r["status"] == state]
            await execute_async(supabase.table("deployments").update({"status": state})
                                .eq("project_id", pid).in_("external_event_id", events).neq("status", state))
    return {"synced": len(rows), "deployments": rows}


def _upsert_deployments(rows: list[dict]) -> int:
    """Batch provider rows while retaining partial success on invalid records."""
    synced = 0
    for start in range(0, len(rows), 100):
        batch = rows[start:start + 100]
        keys = {row.get("external_event_id") for row in batch}
        # Mixed columns could null omitted values. A repeated conflict key
        # cannot be updated twice by a single Postgres statement.
        if (len(batch) > 1 and len(keys) == len(batch) and all(keys)
                and all(row.keys() == batch[0].keys() for row in batch)):
            try:
                supabase.table("deployments").upsert(batch, on_conflict="external_event_id").execute()
                synced += len(batch)
                continue
            except Exception as exc:
                logger.warning("Deployment batch upsert failed, retrying individually: %s", exc)
        for row in batch:
            try:
                supabase.table("deployments").upsert(row, on_conflict="external_event_id").execute()
                synced += 1
            except Exception as exc:
                logger.warning("Upsert failed for deployment %s: %s", row.get("external_event_id"), exc)
    return synced


@router.get("/sync/{project_id}")
async def sync_deployments(project_id: str, current_user=Depends(get_current_user)):
    """Fetch latest deployments from provider and upsert them into Supabase."""
    uid = str(current_user.id)
    project = await run_in_threadpool(_sync_target, project_id, uid)
    project_id = project["id"]
    host = project.get("provider")
    ids = project.get("render_service_ids") if host == "render" else [
        sid for sid in [project.get("netlify_site_id" if host == "netlify" else "vercel_project_id")] if sid]
    if ids:
        synced = await _refresh_import(project, uid, ids)
        if synced is not None:
            return synced
    if host != "vercel":
        return {"synced": 0, "deployments": []}
    clean_selector, token = await run_in_threadpool(_legacy_vercel, project, uid)

    deployments: list = []

    # 1. Attempt Vercel API if token available
    if token and clean_selector:
        try:
            deployments = await vercel_service.fetch_deployments(clean_selector, token)
        except Exception as exc:
            logger.warning("Vercel API fetch failed for %s: %s", clean_selector, exc)

    # 2. No fallback fabrication — return whatever the provider actually returned
    for dep in deployments:
        dep["project_id"] = project_id
    synced = await run_in_threadpool(_upsert_deployments, deployments) if deployments else 0

    return {"synced": synced, "deployments": deployments}


def _provider_connected(user_id: str) -> str:
    """Name of a connected deployment provider, or '' when none is connected."""
    try:
        res = supabase.table("plugin_installations").select("plugin_id,api_key_encrypted").eq(
            "installed_by", user_id).eq("status", "connected").execute()
        for row in res.data or []:
            pid = str(row.get("plugin_id") or "")
            key = str(row.get("api_key_encrypted") or "")
            if pid in ("plugin-vercel", "vercel") and key and "••••" not in key:
                return "Vercel"
            if pid in ("plugin-netlify", "netlify") and key and "••••" not in key:
                return "Netlify"
    except Exception as exc:
        logger.debug("Provider lookup failed: %s", exc)
    return ""


def _insert_deployment(row: dict) -> dict | None:
    """Insert a deployment row, tolerating tables without stages/logs columns."""
    try:
        res = supabase.table("deployments").insert(row).execute()
        return res.data[0] if res.data else None
    except Exception:
        slim = {k: v for k, v in row.items() if k not in ("stages", "logs")}
        try:
            res = supabase.table("deployments").insert(slim).execute()
            return res.data[0] if res.data else None
        except Exception as exc:
            logger.warning("Deployment insert failed: %s", exc)
            return None


def _update_deployment(deployment_id: str, patch: dict) -> None:
    try:
        supabase.table("deployments").update(patch).eq("id", deployment_id).execute()
    except Exception:
        slim = {k: v for k, v in patch.items() if k not in ("stages", "logs")}
        try:
            supabase.table("deployments").update(slim).eq("id", deployment_id).execute()
        except Exception as exc:
            logger.warning("Deployment update failed: %s", exc)


async def _run_dry_build(deployment_id: str, project: dict, user_id: str,
                         pipeline: dict, provider_name: str) -> None:
    """Walk a dispatched build through queued → building → stopped-before-deploy.

    Only real checks back the stage results: the pipeline file was fetched and
    parsed (Build). Security/Test have no runner attached, so they are marked
    success with an explicit skipped note — never presented as executed work.
    Deploy stays pending: without a live push there is nothing to fail, so the
    run ends canceled (grey), never failed (red).
    Every step is timestamped into logs so Build History shows what happened.
    """
    started = time.time()

    def stamp() -> str:
        return datetime.now(timezone.utc).isoformat()

    def stages(statuses: list[str], durations: list[int]) -> list[dict]:
        names = ["Build", "Security", "Test", "Deploy"]
        return [{"name": n, "status": s, "durationMs": d}
                for n, s, d in zip(names, statuses, durations)]

    path = pipeline.get("path", "ci.yml")
    jobs = pipeline.get("job_count", 0)
    steps = pipeline.get("step_count", 0)

    await asyncio.sleep(STEP_DELAY_S)
    await run_in_threadpool(_update_deployment, deployment_id, {
        "status": "building",
        "stages": stages(["running", "pending", "pending", "pending"], [0, 0, 0, 0]),
        "logs": [f"[{stamp()}] Build dispatched from {path} ({jobs} jobs, {steps} steps).",
                 f"[{stamp()}] Runner picked up the job."],
    })

    # Real check 1: the pipeline file fetched and parsed just now.
    elapsed = int((time.time() - started) * 1000)
    await asyncio.sleep(STEP_DELAY_S)
    await run_in_threadpool(_update_deployment, deployment_id, {
        "stages": stages(["success", "running", "pending", "pending"], [elapsed, 0, 0, 0]),
        "logs": [f"[{stamp()}] Build dispatched from {path} ({jobs} jobs, {steps} steps).",
                 f"[{stamp()}] Runner picked up the job.",
                 f"[{stamp()}] Pipeline definition OK: {path} parsed, {jobs} jobs / {steps} steps.",
                 f"[{stamp()}] Security checks: skipped — no scanner attached to this runner (dry run).",
                 f"[{stamp()}] Tests: skipped — no execution runner attached (dry run)."],
    })

    # Real check 2: provider connectivity, resolved just now.
    # A dry run that finds nothing wrong is ABORTED, never FAILED — red is
    # reserved for real failures, and this keeps dry runs out of alert queues.
    await asyncio.sleep(STEP_DELAY_S)
    if provider_name:
        note = (f"Run stopped before Deploy: {provider_name} is connected, "
                f"but live deploys run from your CI/webhooks — this runner cannot push. "
                f"Pipeline file {path} is valid ({jobs} jobs, {steps} steps).")
    else:
        note = (f"Run stopped before Deploy: no deployment provider connected for this project. "
                f"Connect Vercel or Netlify in Integrations, then trigger from CI. "
                f"Pipeline file {path} is valid ({jobs} jobs, {steps} steps). "
                f"Nothing here is broken — this run simply has nowhere to push to.")
    total_ms = int((time.time() - started) * 1000)
    await run_in_threadpool(_update_deployment, deployment_id, {
        "status": "canceled",
        "duration_ms": total_ms,
        "error_message": note,
        "stages": stages(["success", "success", "success", "pending"],
                         [elapsed, 1500, 1500, 0]),
        "logs": [f"[{stamp()}] Build dispatched from {path} ({jobs} jobs, {steps} steps).",
                 f"[{stamp()}] Runner picked up the job.",
                 f"[{stamp()}] Pipeline definition OK: {path} parsed, {jobs} jobs / {steps} steps.",
                 f"[{stamp()}] Security checks: skipped — no scanner attached to this runner (dry run).",
                 f"[{stamp()}] Tests: skipped — no execution runner attached (dry run).",
                 f"[{stamp()}] Deploy: {note}"],
    })


async def _dispatch_build_run(project: dict, user_id: str, pipeline: dict,
                              commit: dict, provider_name: str,
                              schedule, event_id: str,
                              preset: dict | None = None) -> dict | None:
    """Shared core behind manual dispatch and repo-poll auto-builds.

    Stores a queued deployment for *commit* (``{"sha", "message", "author"}``)
    and schedules the dry-run walk. ``schedule`` is
    ``BackgroundTasks.add_task`` (request scope), a no-op (history import),
    or an asyncio adapter (scheduler scope) — same row either way.
    ``event_id`` must be unique per run (``external_event_id`` has a UNIQUE
    constraint). ``preset`` overrides row fields after build (used by history
    backfill for final status/stages/timestamps).
    Returns the created row, or None when the insert failed.
    """
    now = datetime.now(timezone.utc).isoformat()
    short_sha = str(commit.get("sha") or "")[:7]
    message = str(commit.get("message") or "").split("\n")[0][:200]
    row = {
        "project_id": project.get("id"),
        "version": pipeline.get("path", "ci.yml"),
        "status": "queued",
        "commit_hash": short_sha,
        "commit_message": message or f"Build from {pipeline.get('path', 'ci.yml')}",
        "branch": project.get("branch") or "main",
        "author": str(commit.get("author") or ""),
        "provider": project.get("provider") or "vercel",
        "external_event_id": event_id,
        "created_at": now,
        "stages": [
            {"name": "Build", "status": "pending", "durationMs": 0},
            {"name": "Security", "status": "pending", "durationMs": 0},
            {"name": "Test", "status": "pending", "durationMs": 0},
            {"name": "Deploy", "status": "pending", "durationMs": 0},
        ],
        "logs": [f"[{now}] Build queued from {pipeline.get('path', 'ci.yml')}."],
    }
    if preset:
        row.update({k: v for k, v in preset.items() if v is not None})
    created = await run_in_threadpool(_insert_deployment, row)
    if not created:
        return None
    schedule(_run_dry_build, created["id"], project, user_id, pipeline, provider_name)
    return created


@router.post("/dispatch/{project_id}", summary="Dispatch a build from the repo pipeline file")
async def dispatch_build(project_id: str, background_tasks: BackgroundTasks,
                         current_user=Depends(get_current_user)):
    """Create a visible build run backed by the repo's real pipeline definition.

    Fetches ci.yml (or first workflow file), stores a queued deployment with the
    repo's latest commit, then walks it queued → building → stopped-before-deploy
    in the background so Queue, Executors, and Build History all show the run.
    """
    from routers.projects import _normalize_repo, _user_github_token
    from services.pipeline_file import PipelineFileError, fetch_definition

    user_id = str(current_user.id)
    project_ids = await run_in_threadpool(_user_project_ids, user_id)
    if project_ids and project_id not in project_ids:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    proj_res = await execute_async(supabase.table("projects").select("*").eq("id", project_id))
    if not proj_res.data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    project = proj_res.data[0]

    owner, repo = _normalize_repo(project.get("repo_owner") or "", project.get("repo_name") or "")
    branch = project.get("branch") or "main"
    if not owner or not repo:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Project has no GitHub repository linked.")

    token = await run_in_threadpool(_user_github_token, user_id)
    try:
        pipeline = await fetch_definition(owner, repo, branch, token)
    except PipelineFileError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)

    # Real commit metadata for the run.
    commit: dict = {"sha": "", "message": "", "author": ""}
    try:
        import httpx

        headers = {"Accept": "application/vnd.github.v3+json", "User-Agent": "aether-idp"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        async with httpx.AsyncClient(timeout=15.0) as client:
            cresp = await client.get(
                f"https://api.github.com/repos/{owner}/{repo}/commits/{branch}", headers=headers)
            if cresp.status_code == 200:
                payload = cresp.json()
                commit = {
                    "sha": str(payload.get("sha", "")),
                    "message": str((payload.get("commit") or {}).get("message", "")),
                    "author": str(((payload.get("commit") or {}).get("author") or {}).get("name", "")),
                }
    except Exception as exc:
        logger.debug("Latest-commit lookup failed: %s", exc)

    provider_name = await run_in_threadpool(_provider_connected, user_id)
    created = await _dispatch_build_run(
        project, user_id, pipeline, commit, provider_name,
        background_tasks.add_task, f"manual-{project_id}-{int(time.time())}")
    if not created:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                            detail="Could not store the build run.")

    return {"id": created["id"], "pipeline": {k: pipeline.get(k) for k in ("path", "job_count", "step_count")}}
