"""Run only as a standalone process. Compare live GETs without starting jobs."""

import asyncio
import json
import logging
import statistics
import time
from types import SimpleNamespace
from unittest.mock import patch

import httpx

from benchmarks.dashboard import DASHBOARD
from config import settings
from database import close_supabase_pool, get_supabase
from dependencies import _project_ids_cache, get_current_user
from main import app

_TABLES = {
    "projects", "team_members", "deployments", "incidents", "notifications",
    "monitoring_alerts", "plugin_installations", "audit_logs", "incident_comments",
    "incident_timeline", "incident_feedback",
}


def run():
    host = httpx.URL(settings.SUPABASE_URL)
    if host.scheme != "https" or not host.host.endswith(".supabase.co"):
        raise ValueError("Expected a hosted Supabase project")
    paths = {"/rest/v1/" + table for table in _TABLES}
    statuses = []

    def guard(request):
        url = request.url
        if (request.method != "GET" or url.scheme != "https" or url.host != host.host
                or url.port != host.port or url.path not in paths):
            raise RuntimeError("Benchmark rejected an outbound request")

    db = get_supabase()
    session = db.postgrest.session
    session.event_hooks["request"].append(guard)
    session.event_hooks["response"].append(lambda response: statuses.append(response.status_code))
    try:
        project = (db.table("deployments").select("project_id").order("created_at", desc=True)
                   .limit(1).execute().data[0]["project_id"])
        owner = db.table("projects").select("owner_id").eq("id", project).execute().data[0]["owner_id"]
        # The normal plugin endpoint can initialize a new workspace. Skip those
        # workspaces and independently block mutation requests in the transport.
        if not db.table("plugin_installations").select("id").eq("installed_by", owner).limit(1).execute().data:
            raise ValueError("No installed plugins")
        incident = (db.table("incidents").select("id").eq("project_id", project)
                    .order("created_at", desc=True).limit(1).execute().data[0]["id"])

        async def identity():
            return SimpleNamespace(id=owner)

        # ASGITransport deliberately skips lifespan and scheduled tasks.
        with patch.dict(app.dependency_overrides, {get_current_user: identity}):
            return asyncio.run(_measure(incident, statuses))
    finally:
        close_supabase_pool()
        db.auth.close()


async def _measure(incident, statuses):
    cases = [
        ("dashboard", DASHBOARD, 11),
        ("deployments", ["/deployments"], 1),
        ("detail", ["/incidents/" + incident], 1),
    ]
    samples = {name: [] for name, _, _ in cases}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://benchmark.invalid") as api:
        for iteration in range(7):
            _project_ids_cache.clear()
            for name, paths, expected in cases:
                statuses.clear()
                start = time.perf_counter()
                responses = await asyncio.gather(*(api.get(path) for path in paths))
                ms = round((time.perf_counter() - start) * 1000, 2)
                if statuses != [200] * expected or any(r.status_code != 200 for r in responses):
                    raise RuntimeError("Incomplete read batch")
                if iteration:
                    samples[name].append(ms)
            await asyncio.sleep(0.25)
    return {k: {"ms": v, "median_ms": round(statistics.median(v), 2)} for k, v in samples.items()}


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    try:
        print("REGION_TIMINGS", json.dumps(run()), flush=True)
    except Exception as exc:
        # Avoid logging database URLs, IDs, credentials or returned rows.
        print("REGION_CHECK_FAILED", type(exc).__name__, flush=True)
        raise SystemExit(1)
