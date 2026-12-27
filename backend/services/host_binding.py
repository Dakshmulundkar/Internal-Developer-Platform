"""Match the user's own Vercel or Netlify service to a registered repository."""
import httpx
from fastapi import HTTPException

from database import execute_async, supabase
from services.registration import Discovery, slug


async def match(api, host, project):
    name = project.get("repo_name") or ""
    repo = slug(name if "/" in name else f"{project['repo_owner']}/{name}")
    branch = project["branch"]
    team = project.get("vercel_team_id") if host == "vercel" else None
    field = "netlify_site_id" if host == "netlify" else "vercel_project_id"
    sid = project.get(field)
    if not repo:
        raise HTTPException(409, "Check the GitHub repository on this project.")
    if not sid:
        cursor = ""
        matches = set()
        for _ in range(10):
            page = await api.catalog(host, cursor, team)
            matches.update(row["id"] for row in page["services"]
                           if row["repo"].lower() == repo.lower() and row["branch"] == branch)
            cursor = page["next"]
            if not cursor:
                break
        if cursor or len(matches) != 1:
            raise HTTPException(409, f"Could not uniquely match {repo} on {branch}. Save without selecting it, then import the exact service in Projects.")
        sid = matches.pop()
    await api.history(host, sid, team, repo, branch)
    return field, sid


async def verify_projects(host, token, uid, ids):
    rows = (await execute_async(supabase.table("projects")
            .select("id,repo_owner,repo_name,branch,vercel_team_id,netlify_site_id,vercel_project_id")
            .eq("provider", host).eq("owner_id", uid).in_("id", ids))).data
    if {row["id"] for row in rows or []} != set(ids):
        raise HTTPException(403, "Select only your own projects on this provider.")
    async with httpx.AsyncClient(timeout=12) as client:
        api = Discovery(client, {host: ("", token, "")})
        for project in rows:
            await match(api, host, project)
