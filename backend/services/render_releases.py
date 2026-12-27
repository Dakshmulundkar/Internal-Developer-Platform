"""Read the selected owner's Render services and their actual production releases."""
import re
from urllib.parse import urlsplit

import httpx

from database import supabase, execute_async
from services.plugins.crypto import decrypt_key


API = "https://api.render.com/v1"


class RenderError(ValueError):
    pass


async def installation(project_id, user_id):
    res = await execute_async(supabase.table("plugin_installations").select("*")
                              .eq("installed_by", user_id).in_("plugin_id", ["plugin-render", "render"])
                              .eq("status", "connected"))
    for row in res.data or []:
        if project_id in (row.get("enabled_for_projects") or []):
            key = decrypt_key(row.get("api_key_encrypted"))
            if key and "••••" not in key:
                return key, row.get("project_selector") or ""
    raise RenderError("Connect Render in Integrations and enable it for this project.")


def repo_slug(value):
    return (value or "").strip().lower().removeprefix("https://github.com/").rstrip("/").removesuffix(".git")


def matches(service, project, selector):
    if project.get("render_service_ids") and service.get("id") not in project["render_service_ids"]:
        return False
    selected = {item.strip() for item in selector.split(",") if item.strip()}
    if selected and service.get("id") not in selected:
        return False
    repo = repo_slug(project.get("repo_name"))
    if "/" not in repo:
        repo = f"{project.get('repo_owner')}/{repo}".lower()
    return (project.get("provider") == "render" and bool(repo)
            and repo_slug(service.get("repo")) == repo
            and service.get("branch") == project.get("branch")
            and service.get("type") in ("static_site", "web_service")
            and bool(re.fullmatch(r"srv-[a-zA-Z0-9]+", service.get("id", ""))))


async def request(client, path, payload=None):
    try:
        response = (await client.get(path) if payload is None else await client.post(path, json=payload))
    except httpx.HTTPError as exc:
        raise RenderError("Render did not respond. Check its dashboard before retrying.") from exc
    if response.status_code >= 400:
        raise RenderError({
            400: "Render rejected the request. Check that the selected build is retained and eligible.",
            401: "Render rejected the API key. Reconnect Render in Integrations.",
            403: "The Render account needs permission to deploy this service.",
            404: "The Render service or deployment is no longer available.",
            409: "A deployment is already active. Wait until it finishes.",
            429: "Render rate limit reached. Wait a minute and retry.",
        }.get(response.status_code, f"Render returned HTTP {response.status_code}."))
    return response.json()


def client(key):
    return httpx.AsyncClient(base_url=API + "/", headers={"Authorization": f"Bearer {key}"}, timeout=20)


async def services(api, project, selector):
    cursor = ""
    while True:
        rows = await request(api, "services?limit=100" + ("&cursor=" + cursor if cursor else ""))
        for entry in rows:
            service = entry.get("service", entry)
            if matches(service, project, selector):
                yield service
        next_cursor = rows[-1].get("cursor") if len(rows) == 100 else None
        if not next_cursor or next_cursor == cursor:
            break
        cursor = next_cursor


def release(service, dep):
    commit = dep.get("commit") or {}
    state = dep.get("status")
    status = {"live": "ready", "deactivated": "ready", "canceled": "canceled",
              "build_failed": "failed", "update_failed": "failed", "pre_deploy_failed": "failed",
              "queued": "queued", "created": "queued"}.get(state, "building")
    url = (service.get("serviceDetails") or {}).get("url") or ""
    if not urlsplit(url).hostname or not url.startswith("https://"):
        url = ""
    label = "Web" if service.get("type") == "static_site" else "API"
    return {
        "provider": "render", "external_event_id": dep["id"],
        "version": f"{label} · {(commit.get('id') or dep['id'])[:7]}",
        "status": status, "branch": service.get("branch") or commit.get("branch", ""),
        "commit_hash": commit.get("id") or "", "commit_message": commit.get("message") or "",
        "created_at": dep.get("createdAt"), "url": url,
    }


async def candidates(project, user_id):
    key, selector = await installation(project["id"], user_id)
    options = []
    found = False
    async with client(key) as api:
        async for svc in services(api, project, selector):
            found = True
            sid = svc["id"]
            rows = await request(api, f"services/{sid}/deploys?limit=50")
            for item in rows:
                dep = item.get("deploy", item)
                if dep.get("status") != "deactivated" or not dep.get("id"):
                    continue
                row = release(svc, dep)
                options.append({
                    "id": f"render:{sid}:{dep['id']}", "service": svc["name"],
                    "version": row["version"], "createdAt": row["created_at"],
                    "commitHash": row["commit_hash"], "commitMessage": row["commit_message"],
                })
    if not found:
        raise RenderError("No Render service matched this repository, branch and service selection.")
    return options


async def resolve(project, user_id, target):
    if not re.fullmatch(r"render:srv-[a-zA-Z0-9]+:dep-[a-zA-Z0-9]+", target):
        raise RenderError("Select a previous Render release on the Rollback page.")
    _, sid, did = target.split(":")
    key, selector = await installation(project["id"], user_id)
    async with client(key) as api:
        svc = await request(api, f"services/{sid}")
        if svc.get("id") != sid or not matches(svc, project, selector):
            raise RenderError("That service does not match the linked Render project.")
        dep = await request(api, f"services/{sid}/deploys/{did}")
        if dep.get("id") != did or dep.get("status") != "deactivated":
            raise RenderError("Select a previously live deployment for this service.")
    rows = await execute_async(supabase.table("deployments").select("*").eq("project_id", project["id"])
                               .eq("provider", "render").eq("external_event_id", did).limit(1))
    if not rows.data:
        rows = await execute_async(supabase.table("deployments").insert(
            {**release(svc, dep), "project_id": project["id"]}))
    return rows.data[0], key, sid, svc["name"]
