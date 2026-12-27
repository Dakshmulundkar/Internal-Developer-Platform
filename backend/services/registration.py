"""Read only the signed-in owner's integrations. Never accept provider URLs or tokens from the wizard."""
import asyncio
import re
from datetime import datetime, timezone
from urllib.parse import quote, urlsplit

import httpx
from fastapi import HTTPException

from database import execute_async, supabase
from services.plugins.crypto import decrypt_key
from services.render_releases import release

BASE = {
    "github": "https://api.github.com",
    "render": "https://api.render.com/v1",
    "netlify": "https://api.netlify.com/api/v1",
    "vercel": "https://api.vercel.com",
}
SLUG = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}")
IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{1,128}")


def slug(value):
    value = re.sub(r"^(?:https?://(?:www\.)?github\.com/|git@github\.com:|ssh://git@github\.com/)",
                   "", (value or "").strip(), flags=re.I).rstrip("/").removesuffix(".git")
    return value if SLUG.fullmatch(value) and value.split("/")[1] not in (".", "..") else ""


def url(value):
    if value and value.startswith("https://"):
        try:
            parsed = urlsplit(value)
            if parsed.hostname and not parsed.username and not parsed.password:
                return value.split("?")[0].split("#")[0]
        except ValueError:
            pass
    return ""


async def credentials(uid, *, project_id=None):
    rows = await execute_async(supabase.table("plugin_installations")
        .select("id,plugin_id,api_key_encrypted,project_selector,enabled_for_projects")
        .eq("installed_by", uid).eq("status", "connected")
        .in_("plugin_id", [key for p in BASE for key in (p, "plugin-" + p)]))
    result = {}
    for row in rows.data or []:
        if project_id and project_id not in (row.get("enabled_for_projects") or []):
            continue
        name = row["plugin_id"].removeprefix("plugin-")
        token = decrypt_key(row.get("api_key_encrypted"))
        if token and "••••" not in token:
            result[name] = (row["id"], token, row.get("project_selector") or "")
    return result


class Discovery:
    def __init__(self, client, connections):
        self.client = client
        self.connections = connections

    async def get(self, source, path, **params):
        token = self.connections.get(source, (None, "", ""))[1]
        if not token and source != "github":
            raise HTTPException(409, "Connect this provider in Integrations first.")
        try:
            res = await self.client.get(BASE[source] + path, params={k: v for k, v in params.items() if v},
                headers={"Authorization": "Bearer " + token} if token else {})
            if res.status_code == 404:
                raise HTTPException(404, "Repository, branch or service not found. Check the name and account access.")
            if res.status_code == 429 or (res.headers.get("x-ratelimit-remaining") == "0" and res.is_error):
                raise HTTPException(429, "Provider rate limit reached. Try again later.")
            if res.status_code in (401, 403):
                raise HTTPException(403, f"{source.title()} denied access. Check the token and permissions in Integrations.")
            res.raise_for_status()
            return res.json()
        except (httpx.HTTPError, ValueError):
            raise HTTPException(502, f"Could not read {source.title()} right now. Retry the connection.") from None

    async def repositories(self, page):
        if "github" not in self.connections:
            return []
        rows = await self.get("github", "/user/repos", sort="pushed", per_page=50, page=page)
        return [{"slug": row["full_name"], "private": bool(row.get("private")),
                 "description": row.get("description") or "", "branch": row.get("default_branch") or ""}
                for row in rows if not row.get("disabled")]

    async def repository(self, value, branch="", page=1):
        repo = slug(value)
        if not repo or branch in (".", "..") or any(c in branch for c in ("\n", "\r", "\0", "..")):
            raise HTTPException(422, "Enter owner/repository or a GitHub repository URL and a valid branch.")
        base = "/repos/" + repo
        info, refs = await asyncio.gather(
            self.get("github", base),
            self.get("github", base + "/branches/" + quote(branch, safe="")) if branch
            else self.get("github", base + "/branches", per_page=100, page=page))
        if (not refs and page == 1) or (branch and refs.get("name") != branch):
            raise HTTPException(422, "Choose an existing branch with at least one commit.")
        permissions = info.get("permissions") or {}
        return {"slug": info["full_name"], "description": info.get("description") or "",
                "more": not branch and len(refs) == 100,
                "default": info.get("default_branch") or "",
                "branches": [branch] if branch else [r["name"] for r in refs],
                "access": "Admin" if permissions.get("admin") else "Write" if permissions.get("push")
                else "Read" if info.get("private") or permissions else "Public read"}

    def service(self, host, raw, team=None):
        row = raw.get("service", raw)
        sid = row.get("id", "")
        if not IDENTIFIER.fullmatch(sid):
            return None
        if host == "render":
            selector = self.connections[host][2]
            if selector and sid not in {s.strip() for s in selector.split(",")}:
                return None
            kind = row.get("type")
            if kind not in ("static_site", "web_service"):
                return None
            repo, branch = row.get("repo"), row.get("branch")
            address = (row.get("serviceDetails") or {}).get("url")
        elif host == "netlify":
            build = row.get("build_settings") or {}
            repo = build.get("repo_url") or build.get("repo_path") or row.get("repo_url")
            branch, address = build.get("repo_branch"), row.get("ssl_url")
            kind = "site"
        else:
            link = row.get("link") or {}
            if link.get("type") != "github":
                return None
            repo = f"{link.get('org','')}/{link.get('repo','')}"
            branch, address, kind = link.get("productionBranch"), "", "project"
        if not slug(repo):
            return None
        return {"id": sid, "name": row.get("name") or sid, "repo": slug(repo),
                "branch": branch or "", "url": url(address), "kind": kind, "team": team}

    async def catalog(self, host, cursor="", team=None):
        if host == "render":
            raw = await self.get(host, "/services", limit=100, cursor=cursor)
            more = raw[-1].get("cursor") if len(raw) == 100 else None
        elif host == "netlify":
            page = int(cursor) if cursor.isdecimal() and len(cursor) < 6 else 1
            raw = await self.get(host, "/sites", page=page, per_page=100)
            more = str(page + 1) if len(raw) == 100 else None
        else:
            data = await self.get(host, "/v10/projects", teamId=team, limit=100, until=cursor)
            raw = data.get("projects", [])
            more = (data.get("pagination") or {}).get("next")
        return {"services": [s for r in raw if (s := self.service(host, r, team))],
                "next": str(more) if more else None}

    async def history(self, host, sid, team, repo, branch):
        if not IDENTIFIER.fullmatch(sid):
            raise HTTPException(422, "Invalid service ID.")
        path = {"render": "/services/", "netlify": "/sites/", "vercel": "/v9/projects/"}[host] + sid
        raw = await self.get(host, path, teamId=team if host == "vercel" else None)
        service = self.service(host, raw, team)
        if not service or service["id"] != sid or service["repo"].lower() != repo.lower():
            raise HTTPException(409, "The service is no longer accessible or belongs to another repository.")
        if service["branch"] and service["branch"] != branch:
            raise HTTPException(409, "The service tracks another branch. Refresh the service list.")
        if host == "render":
            data = await self.get(host, path + "/deploys", limit=20)
            rows = [release(raw.get("service", raw), d.get("deploy", d)) for d in data]
        elif host == "netlify":
            data = await self.get(host, path + "/deploys", per_page=20, branch=branch)
            rows = [deployment(host, d) for d in data]
        else:
            data = await self.get(host, "/v6/deployments", projectId=sid, teamId=team, limit=20, branch=branch)
            rows = [deployment(host, d) for d in data.get("deployments", [])]
        valid = []
        for row in rows:
            if not row.get("created_at") or not row.get("external_event_id"):
                continue
            if row.get("branch") and row["branch"] != branch:
                continue
            row["url"] = url(row.get("url"))
            valid.append(row)
        return service, valid[:20]


def deployment(host, row):
    meta = row.get("meta") or {}
    state = str(row.get("readyState") or row.get("state") or "").lower()
    status = {"ready": "ready", "error": "failed", "failed": "failed", "canceled": "canceled",
              "cancelled": "canceled", "building": "building", "processing": "building",
              "initializing": "building"}.get(state, "queued")
    created = row.get("created_at") or row.get("createdAt") or row.get("created")
    if isinstance(created, (int, float)):
        created = datetime.fromtimestamp(created / 1000, timezone.utc).isoformat()
    sha = meta.get("githubCommitSha") or row.get("commit_ref") or ""
    key = row.get("uid") or row.get("id") or ""
    address = row.get("deploy_ssl_url") or row.get("ssl_url") or row.get("url") or ""
    if host == "vercel" and address and "://" not in address:
        address = "https://" + address
    return {"provider": host, "external_event_id": key, "version": sha[:7] or key,
            "status": status, "created_at": created, "url": url(address), "commit_hash": sha,
            "commit_message": meta.get("githubCommitMessage") or row.get("title") or "",
            "branch": meta.get("githubCommitRef") or row.get("branch") or "",
            "author": meta.get("githubCommitAuthorName") or row.get("committer") or ""}
