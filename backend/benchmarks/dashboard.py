"""Offline API benchmark. From backend/ run python -m benchmarks.dashboard."""

import asyncio
import logging
import statistics
import threading
import time
from types import SimpleNamespace
from unittest.mock import patch

import httpx

import database
import dependencies
from config import settings
from main import app
from services import vercel_service

PROJECT = "10000000-0000-4000-8000-000000000001"
DELAY = 0.010
DASHBOARD = [
    "/projects", "/incidents", "/notifications", "/deployments", "/monitoring/alerts",
    "/plugins", "/audit?limit=50", "/team", "/api/security/incidents",
]
SEARCH = "/search?q=example"
SYNC = f"/deployments/sync/{PROJECT}"


class Query:
    """One independent builder per request, like the synchronous SDK."""

    def __init__(self, db, table):
        self.db, self.table = db, table
        self.search = False
        self.payload = None

    def select(self, *args, **kwargs):
        return self

    eq = is_ = in_ = order = limit = range = select

    def text_search(self, *args):
        self.search = True
        return self

    def upsert(self, rows, on_conflict):
        assert on_conflict == "external_event_id"
        self.payload = rows if isinstance(rows, list) else [rows]
        return self

    def execute(self):
        self.db.wait()
        rows = []
        if self.payload is not None:
            self.db.written.extend(self.payload)
        elif self.search:
            rows = [{"id": self.table, "created_at": "2026-01-01"}]
        elif self.table == "projects":
            rows = [{"id": PROJECT, "owner_id": "u1", "name": "example", "provider": "vercel"}]
        elif self.table == "plugin_installations":
            rows = [{"id": "install", "plugin_id": "vercel", "installed_by": "u1"}]
        elif self.table == "deployments":
            rows = [{"id": str(i), "project_id": PROJECT} for i in range(50)]
        return SimpleNamespace(data=rows, count=len(rows))


class FakeDatabase:
    def __init__(self):
        self.calls = 0
        self.written = []
        self.lock = threading.Lock()
        self.auth = self

    def wait(self):
        with self.lock:
            self.calls += 1
        time.sleep(DELAY)

    def get_user(self, token):
        self.wait()
        return SimpleNamespace(user=SimpleNamespace(id="u1"))

    def table(self, name):
        return Query(self, name)


async def fake_fetch(*args):
    return [{"external_event_id": str(i), "provider": "vercel"} for i in range(50)]


async def benchmark(client, db, paths, cold=False):
    samples, calls = [], []
    for run in range(8):  # one warmup, then seven measured batches
        db.calls = 0
        db.written.clear()
        if cold:
            dependencies._identity_cache.clear()
            dependencies._project_ids_cache.clear()
        start = time.perf_counter()
        responses = await asyncio.gather(*(client.get(path) for path in paths))
        elapsed = (time.perf_counter() - start) * 1000
        for path, response in zip(paths, responses):
            response.raise_for_status()
            data = response.json()
            if path == SEARCH:
                assert data["total"] == 3
            elif path == SYNC:
                assert data["synced"] == len(db.written) == 50
            elif path == "/deployments":
                assert len(data) == 50
            elif path == "/projects":
                assert data[0]["id"] == PROJECT
        if run:
            samples.append(elapsed)
            calls.append(db.calls)
    print(f"{statistics.median(samples):8.1f} ms | {statistics.median(calls):3} calls | "
          f"range {min(samples):.1f}-{max(samples):.1f} ms")


async def main():
    logging.disable(logging.WARNING)
    db = FakeDatabase()
    with (
        patch.object(database, "_supabase_client", db),
        patch.object(settings, "VERCEL_API_TOKEN", "fixture"),
        patch.object(vercel_service, "fetch_deployments", fake_fetch),
    ):
        # ASGITransport skips lifespan, so no scheduled tasks run.
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://fixture",
            headers={"Authorization": "Bearer benchmark"},
        ) as client:
            for name, paths, cold in [
                ("Dashboard cold", DASHBOARD, True),
                ("Dashboard warm", DASHBOARD, False),
                ("Search", [SEARCH], False),
                ("10 searches", [SEARCH] * 10, False),
                ("Sync 50 rows", [SYNC], False),
            ]:
                print(f"{name:16}", end=" ", flush=True)
                await benchmark(client, db, paths, cold)


if __name__ == "__main__":
    asyncio.run(main())
