"""Read-only onboarding checks and an explicit, atomic registration step."""
import asyncio
from typing import Literal

import httpx
from rate_limit import rate_limit
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field
from postgrest.exceptions import APIError

from config import settings
from database import execute_async, supabase
from dependencies import get_current_user
from models.project import ProjectResponse
from services import audit_service
from services.registration import Discovery, credentials, slug
from services.scheduler_service import ensure_repo_poll_task

router = APIRouter(prefix="/registration")
Host = Literal["render", "vercel", "netlify"]


class Registration(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    repo: str = Field(min_length=3, max_length=300)
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=2000)
    branch: str = Field(min_length=1, max_length=255)
    environment: Literal["production", "staging", "preview"]
    provider: Host
    services: list[str] = Field(default_factory=list, max_length=10)
    team: str | None = Field(default=None, pattern=r"^team_[A-Za-z0-9_-]+$")


async def discovery(current_user=Depends(get_current_user)):
    keys = await credentials(str(current_user.id))
    async with httpx.AsyncClient(timeout=12, follow_redirects=False) as client:
        yield Discovery(client, keys)


@router.get("/options")
async def options(page: int = Query(1, ge=1, le=1000), api: Discovery = Depends(discovery)):
    result = {"connected": list(api.connections), "repos": [], "teams": []}

    async def load_repos():
        try:
            result["repos"] = await api.repositories(page)
        except HTTPException as exc:
            result["githubError"] = exc.detail

    async def load_teams():
        if "vercel" in api.connections and page == 1:
            try:
                response = await api.get("vercel", "/v2/teams", limit=100)
                result["teams"] = [{"id": t["id"], "name": t["name"]} for t in response.get("teams", [])]
            except HTTPException:
                pass  # A team-scoped token can still list its own projects.

    await asyncio.gather(load_repos(), load_teams())
    return result


@router.get("/repository")
async def repository(repo: str = Query(max_length=300), page: int = Query(1, ge=1, le=1000),
                     tracked: str = Query("", max_length=255),
                     api: Discovery = Depends(discovery)):
    info = await api.repository(repo, page=page)
    if tracked and tracked not in info["branches"]:
        if not info["more"]:
            raise HTTPException(409, "The hosting branch no longer exists in GitHub. Check the service settings.")
        verified = await api.repository(repo, branch=tracked)
        info["branches"].extend(verified["branches"])
    return info


@router.get("/services")
async def services(provider: Host, cursor: str = Query("", max_length=500),
                   team: str | None = Query(None, pattern=r"^team_[A-Za-z0-9_-]+$"),
                   api: Discovery = Depends(discovery)):
    return await api.catalog(provider, cursor, team if provider == "vercel" else None)


async def verify(body, uid, api):
    ids = body.services
    host = body.provider
    if len(ids) != len(set(ids)) or (host != "render" and len(ids) > 1):
        raise HTTPException(422, "Choose distinct services from the same hosting provider.")
    if ids and host not in api.connections:
        raise HTTPException(409, "Reconnect the hosting account in Integrations.")
    if host != "vercel" and body.team:
        raise HTTPException(422, "Only Vercel supports a team selector.")
    repo = await api.repository(body.repo, body.branch)
    owner, name = repo["slug"].split("/")
    existing = await execute_async(supabase.table("projects")
        .select("id,name,repo_owner,repo_name,branch,environment,provider,render_service_ids,vercel_project_id,netlify_site_id,archived_at")
        .eq("owner_id", uid))
    for row in existing.data or []:
        path = row.get("repo_name") or ""
        path = slug(path if "/" in path else f"{row.get('repo_owner')}/{path}")
        if ((row["name"].strip().casefold() == body.name.casefold())
                or (path.lower() == repo["slug"].lower() and row.get("branch") == body.branch
                    and row.get("environment") == body.environment and row.get("provider") == host)
                or set(ids).intersection(row.get("render_service_ids") or [])
                or row.get("vercel_project_id") in ids or row.get("netlify_site_id") in ids):
            if row.get("archived_at"):
                raise HTTPException(409, "This service is archived. Restore it under Projects → Archived.")
            raise HTTPException(409, "This name or service is already registered. Check Projects before retrying.")

    pairs = await asyncio.gather(*(api.history(host, sid, body.team, repo["slug"], body.branch) for sid in ids))
    releases = sorted((r for _, rows in pairs for r in rows), key=lambda r: r["created_at"], reverse=True)
    if ids and any(not rows for _, rows in pairs):
        raise HTTPException(409, "No recent deployments found for this branch. Check the service or register the repository only.")
    details = dict(name=body.name, description=body.description, repo_owner=owner, repo_name=name,
                   provider=host, environment=body.environment, branch=body.branch)
    if ids:
        if host == "render":
            details["render_service_ids"] = ids
        elif host == "netlify":
            details["netlify_site_id"] = ids[0]
        else:
            details.update(vercel_project_id=ids[0], vercel_team_id=body.team)
    hook = getattr(settings, host.upper() + "_WEBHOOK_SECRET", "") if host != "render" else ""
    preview = {"repository": repo["slug"], "access": repo["access"], "count": len(releases),
               "services": [{**s, "count": len(rows)} for s, rows in pairs],
               "latest": [{"version": d["version"], "status": d["status"], "date": d["created_at"]}
                          for d in releases[:3]],
               "webhook": f"/webhooks/{host}" if hook else None,
               "polling": settings.AETHER_SCHEDULER_ENABLED}
    return details, releases, preview


@router.post("/verify", dependencies=[Depends(rate_limit(12))])
async def review(body: Registration, current_user=Depends(get_current_user), api: Discovery = Depends(discovery)):
    return (await verify(body, str(current_user.id), api))[2]


@router.post("/register", dependencies=[Depends(rate_limit(8))], status_code=201)
async def register(body: Registration, current_user=Depends(get_current_user), api: Discovery = Depends(discovery)):
    uid = str(current_user.id)
    details, releases, _ = await verify(body, uid, api)
    try:
        res = await execute_async(supabase.rpc("aether_register_service_v1", {
            "actor": uid, "details": details, "releases": releases,
            "installation": api.connections[body.provider][0] if body.services else None,
        }))
    except APIError as exc:
        if exc.code == "23505":
            raise HTTPException(409, "This service or one of its deployments is already registered.") from None
        if "connection_changed" in str(exc):
            raise HTTPException(409, "Provider connection changed. Verify again.") from None
        raise HTTPException(503, "Registration failed. Refresh Projects before retrying.") from None
    project = ProjectResponse.model_validate(res.data)
    await audit_service.log(uid, getattr(current_user, "email", ""), "project.created",
                            f"Registered {project.name} with {len(releases)} deployments", project.id)
    await run_in_threadpool(ensure_repo_poll_task, res.data)
    return {"project": project, "imported": len(releases)}
