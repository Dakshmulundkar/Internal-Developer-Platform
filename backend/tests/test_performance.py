"""Concurrency and response contract checks with no network or provider login."""

import asyncio
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

import database
import dependencies
from benchmarks.dashboard import DASHBOARD, FakeDatabase, PROJECT, Query
from main import app
from routers import deployments
from services import scheduler_service as jobs
from services.scheduler_runtime import SchedulerRuntime


@pytest.fixture
def db(monkeypatch):
    fake = FakeDatabase()
    monkeypatch.setattr(database, "_supabase_client", fake)
    # Other tests patch the lazy proxy directly. Their teardown may have
    # restored a bound SDK method on it, shadowing the lazy lookup.
    monkeypatch.setitem(vars(database.supabase), "table", fake.table)
    monkeypatch.setitem(vars(database.supabase), "auth", fake.auth)
    monkeypatch.setattr(dependencies, "_identity_cache", {})
    monkeypatch.setattr(dependencies, "_project_ids_cache", {})
    return fake


def client():
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://fixture",
        headers={"Authorization": "Bearer fixture"},
    )


def test_concurrent_dashboard_shares_access_lookups(db):
    async def run():
        async with client() as api:
            responses = await asyncio.gather(*(api.get(path) for path in DASHBOARD))
            assert all(r.status_code == 200 for r in responses)
            assert len(responses[3].json()) == 50  # no implicit page limit
            assert db.calls == 12  # one identity, two access queries and nine lists
            assert (await api.get("/projects")).json()[0]["id"] == PROJECT
            assert db.calls == 13
            assert (await api.get("/projects", headers={"Authorization": "Bearer other"})).is_success
            assert db.calls == 15  # different token requires independent validation
    asyncio.run(run())


def test_dashboard_matches_scoped_read_routes(db):
    async def run():
        async with client() as api:
            result = await api.get("/api/dashboard")
            assert result.status_code == 200
            assert result.headers["cache-control"] == "private, no-store"
            assert db.calls == 11  # one identity, two access queries and eight lists
            paths = [path for path in DASHBOARD if path != "/plugins"]
            keys = ["projects", "incidents", "notifications", "deployments", "alerts", "audit", "team", "security"]
            expected = {key: (await api.get(path)).json() for key, path in zip(keys, paths)}
            assert result.json() == {**expected, "incident_history": {}, "deployment_feeds": {}}
            assert not db.written
            assert (await api.get("/api/dashboard", headers={"Authorization": ""})).status_code in (401, 403)
    asyncio.run(run())


def test_dashboard_isolates_failed_panel(db, monkeypatch):
    from routers import monitoring

    def unavailable(**kwargs):
        raise RuntimeError("private upstream details")

    monkeypatch.setattr(monitoring, "list_alerts", unavailable)

    async def run():
        async with client() as api:
            result = await api.get("/api/dashboard")
            assert result.json()["alerts"] is None
            assert result.json()["projects"][0]["id"] == PROJECT
            assert "private upstream" not in result.text
    asyncio.run(run())


def test_rejected_token_never_uses_cached_identity(db, monkeypatch):
    async def run():
        async with client() as api:
            assert (await api.get("/projects")).is_success
            monkeypatch.setattr(db, "get_user", lambda token: SimpleNamespace(user=None))
            bad = await api.get("/projects", headers={"Authorization": "Bearer invalid"})
            assert bad.status_code == 401
            assert bad.headers["www-authenticate"] == "Bearer"
    asyncio.run(run())


def test_access_reads_overlap_and_keep_owner_first(db, monkeypatch):
    barrier = threading.Barrier(2, timeout=3)

    def execute(self):
        barrier.wait()
        if self.table == "projects":
            return SimpleNamespace(data=[{"id": "owned"}])
        return SimpleNamespace(data=[{"project_id": "shared"}, {"project_id": "owned"}])

    monkeypatch.setattr(Query, "execute", execute)
    assert dependencies.get_user_project_ids("u1") == ["owned", "shared"]


def test_failed_membership_check_does_not_cache_partial_access(db, monkeypatch):
    original = Query.execute

    def execute(self):
        if self.table == "team_members":
            raise RuntimeError("unavailable")
        return original(self)

    monkeypatch.setattr(Query, "execute", execute)
    with pytest.raises(RuntimeError, match="unavailable"):
        dependencies.get_user_project_ids("u1")
    assert "u1" not in dependencies._project_ids_cache


@pytest.mark.parametrize("method,path,attempts", [
    ("GET", "/projects", 2), ("GET", "/rpc/fn", 1), ("POST", "/projects", 1),
    ("PATCH", "/projects", 1), ("DELETE", "/projects", 1),
])
def test_only_interrupted_table_gets_are_retried(method, path, attempts):
    send = Mock(side_effect=httpx.ReadError("peer disconnected"))
    with database._DataSession(base_url="https://fixture.invalid", transport=httpx.MockTransport(send)) as session:
        with pytest.raises(httpx.ReadError):
            session.request(method, path)
    assert send.call_count == attempts


def test_projection_fallback_only_when_missing_column():
    error = RuntimeError("column unavailable")
    error.code = "42703"
    fetch = Mock(side_effect=[error, "full row"])
    assert database.select_projected(fetch, "id,optional") == "full row"
    assert [call.args[0] for call in fetch.call_args_list] == ["id,optional", "*"]
    denied = Mock(side_effect=PermissionError())
    with pytest.raises(PermissionError):
        database.select_projected(denied, "id")
    denied.assert_called_once_with("id")


@pytest.mark.parametrize("row,expected", [
    (None, 404),
    ({"source": "manual", "project_id": PROJECT}, 400),
    ({"source": "security_triage", "project_id": "outside"}, 403),
    ({"source": "security_triage", "project_id": PROJECT, "title": "finding"}, 200),
])
def test_security_detail_uses_one_read_and_checks_access(monkeypatch, row, expected):
    from fastapi import HTTPException
    from routers import security

    table = Mock()
    execute = table.select.return_value.eq.return_value.single.return_value.execute
    execute.return_value = SimpleNamespace(data=row)
    monkeypatch.setattr(security, "supabase", SimpleNamespace(table=lambda name: table))
    monkeypatch.setattr(security, "get_user_project_ids", lambda uid: [PROJECT])
    try:
        result = security.get_incident_detail("i1", current_user=SimpleNamespace(id="u1"))
    except HTTPException as exc:
        assert exc.status_code == expected
    else:
        assert expected == 200 and result["title"] == "finding"
    execute.assert_called_once()


def test_worker_closes_pool_and_resets_singleton(monkeypatch):
    client = Mock()
    monkeypatch.setattr(database, "_supabase_client", client)
    database.close_supabase_pool()
    database.close_supabase_pool()
    client.postgrest.session.close.assert_called_once()
    assert database._supabase_client is None


def test_secondary_instance_skips_scheduler(monkeypatch):
    import main
    from services import scheduler_runtime

    scheduler = Mock()
    monkeypatch.setattr(main.settings, "AETHER_SCHEDULER_ENABLED", False)
    monkeypatch.setattr(scheduler_runtime, "SchedulerRuntime", scheduler)
    monkeypatch.setattr(database, "close_supabase_pool", Mock())

    async def run():
        async with main.lifespan(app):
            async with client() as api:
                assert (await api.get("/health")).status_code == 200

    asyncio.run(run())
    scheduler.assert_not_called()
    database.close_supabase_pool.assert_called_once()


def test_data_pool_built_once_with_sdk_headers(monkeypatch):
    monkeypatch.setattr(database, "_supabase_client", None)
    monkeypatch.setattr(database.settings, "SUPABASE_URL", "https://fixture.invalid")
    monkeypatch.setattr(database.settings, "SUPABASE_SERVICE_KEY", "fixture.service.key")
    monkeypatch.setattr(database.settings, "SUPABASE_KEY", "fixture.public.key")
    # The SDK must never allocate its default HTTP pool on this path.
    monkeypatch.setattr(database.SyncPostgrestClient, "create_session", Mock(side_effect=AssertionError))
    client = database.get_supabase()
    session = client.postgrest.session
    try:
        assert isinstance(session, database._DataSession)
        assert database.get_supabase().table("projects").session is session
        assert session.headers["apikey"] == "fixture.service.key"
        assert session.headers["authorization"] == "Bearer fixture.service.key"
        assert session.headers["accept-profile"] == "public"
        assert session.headers["content-profile"] == "public"
        assert session.build_request("GET", "/projects").url.path == "/rest/v1/projects"
        assert session.timeout.read == client.options.postgrest_client_timeout
    finally:
        database.close_supabase_pool()
        client.auth.close()
    assert session.is_closed


def test_search_shares_only_identical_inflight_reads(db, monkeypatch):
    from routers import search

    started = threading.Event()
    release = threading.Event()

    def read(kind, ids, tsq, q, limit):
        started.set()
        assert release.wait(5)
        return [{"id": q}]

    query = Mock(side_effect=read)
    monkeypatch.setattr(search, "_search_one", query)
    monkeypatch.setattr(search, "get_user_project_ids", lambda uid: [PROJECT])

    async def run():
        def request(uid="a", q="test", limit=2):
            return search.search(q, "project", None, limit, SimpleNamespace(id=uid))

        first = asyncio.create_task(request())
        assert await asyncio.to_thread(started.wait, 3)
        rest = asyncio.gather(request(), request("b"), request(q="other"), request(limit=1))
        for _ in range(100):
            if query.call_count == 4:
                break
            await asyncio.sleep(.01)
        first.cancel()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await first
        assert [r["total"] for r in await rest] == [1, 1, 1, 1]
        assert query.call_count == 4
        assert not search._inflight
        await request()
        assert query.call_count == 5

    asyncio.run(run())


@pytest.mark.parametrize("route", ["/deployments", "/notifications", "/incidents"])
def test_pagination_is_optional_and_validated(db, monkeypatch, route):
    pages = []
    orders = []

    def order(self, column, desc=False):
        orders.append((column, desc))
        return self

    def page(self, start, end):
        pages.append((start, end))
        return self

    monkeypatch.setattr(Query, "range", page)
    monkeypatch.setattr(Query, "order", order)
    async def run():
        async with client() as api:
            assert (await api.get(route)).is_success
            assert pages == []
            assert (await api.get(route + "?offset=10&limit=5")).is_success
            assert pages == [(10, 14)]
            assert orders == [("created_at", True), ("id", False)] * 2
            for params in ("limit=0", "limit=1001", "offset=-1"):
                assert (await api.get(route + "?" + params)).status_code == 422
    asyncio.run(run())


def test_search_runs_independent_queries_concurrently_and_preserves_order(db, monkeypatch):
    barrier = threading.Barrier(3, timeout=4)
    original = Query.execute

    def execute(self):
        if self.search:
            barrier.wait()
            return SimpleNamespace(data=[{"id": "shared"}, {"id": self.table}])
        return original(self)

    monkeypatch.setattr(Query, "execute", execute)
    async def run():
        async with client() as api:
            result = (await api.get("/search?q=example&limit=2")).json()
            assert result["total"] == 4
            assert result["results"] == [
                {"id": "shared", "type": "incident"}, {"id": "incidents", "type": "incident"}
            ]
    asyncio.run(run())


def test_search_fallback_stays_project_scoped(db, monkeypatch):
    scopes = []

    def scoped(self, column, ids):
        scopes.append((self.table, column, ids))
        return self

    monkeypatch.setattr(Query, "in_", scoped)
    monkeypatch.setattr(Query, "text_search", Mock(side_effect=RuntimeError("missing FTS")))
    monkeypatch.setattr(Query, "or_", Query.select, raising=False)
    async def run():
        async with client() as api:
            result = (await api.get("/search?q=example&type=project")).json()
            assert result["results"][0]["type"] == "project"
            assert scopes == [("projects", "id", [PROJECT])] * 2
    asyncio.run(run())


def test_deployment_writes_bounded_and_keep_order(db):
    rows = [{"external_event_id": str(i)} for i in range(205)]
    assert deployments._upsert_deployments(rows) == 205
    assert db.calls == 3
    assert db.written == rows
    duplicates = [rows[0], rows[0], rows[1]]
    assert deployments._upsert_deployments(duplicates) == 3
    assert db.calls == 6
    assert db.written[-3:] == duplicates


def test_failed_batch_keeps_individual_successes(db, monkeypatch):
    original = Query.execute

    def execute(self):
        if any(row["external_event_id"] == "bad" for row in self.payload):
            raise ValueError("invalid row")
        return original(self)

    monkeypatch.setattr(Query, "execute", execute)
    rows = [{"external_event_id": value} for value in ("a", "bad", "b")]
    assert deployments._upsert_deployments(rows) == 2
    assert db.written == [rows[0], rows[2]]


def test_deployment_payload_includes_stages_without_logs(db, monkeypatch):
    fields = []

    def select(self, columns, **kwargs):
        if self.table == "deployments":
            fields.append(columns)
        return self

    monkeypatch.setattr(Query, "select", select)
    result = deployments.list_deployments(current_user=SimpleNamespace(id="u1"))
    assert len(result) == 50
    assert fields == [",".join(deployments.DeploymentResponse.model_fields)]
    assert "logs" not in fields[0] and "stages" in fields[0]


def test_stage_summary_filters_private_fields_and_handles_legacy_json():
    def stages(value):
        return deployments.DeploymentResponse(id="d", project_id="p", stages=value).model_dump()["stages"]

    expected = [{"name": "Test", "status": "failed", "durationMs": 5}]
    assert stages([None, {"name": "Test", "status": "failed", "duration_ms": 5, "logs": "private"}]) == expected
    assert stages('[{"name":"Test","status":"failed","durationMs":5}]') == expected
    assert stages("not json") is None


def test_scheduler_skips_old_tick_after_cron_change(db, monkeypatch):
    stale = {"id": "t1", "cron_expression": "0 * * * *"}
    fresh = {**stale, "cron_expression": "30 * * * *"}
    monkeypatch.setattr(Query, "execute", lambda self: SimpleNamespace(data=[fresh]))
    monkeypatch.setattr(jobs, "_run_task", AsyncMock())
    monkeypatch.setattr(jobs, "schedule_task", Mock())
    asyncio.run(jobs._job_wrapper(stale))
    jobs.schedule_task.assert_called_once_with(fresh)
    jobs._run_task.assert_not_awaited()


def test_scheduler_startup_batches_existing_poll_lookups(db, monkeypatch):
    def execute(self):
        db.wait()
        key = "id" if self.table == "projects" else "project_id"
        return SimpleNamespace(data=[{key: str(i)} for i in range(100)])

    monkeypatch.setattr(Query, "execute", execute)
    assert jobs._ensure_all_repo_polls() == 0
    assert db.calls == 2


@pytest.mark.skipif(not jobs.APS_AVAILABLE, reason="optional scheduler not installed")
def test_scheduler_has_own_loop_and_picks_up_new_tasks(db, monkeypatch):
    monkeypatch.delenv("AETHER_SCHEDULER_LOCK", raising=False)
    monkeypatch.setattr(jobs, "_scheduler", None)
    started = threading.Event()
    original = jobs.start_scheduler

    def start():
        result = original()
        started.set()
        return result

    monkeypatch.setattr(jobs, "start_scheduler", start)
    runtime = SchedulerRuntime()
    runtime.start()
    try:
        assert started.wait(5)
        assert jobs.get_scheduler_status()["running"]
        task = {"id": "task-1", "cron_expression": "0 0 1 1 *"}
        monkeypatch.setattr(Query, "execute", lambda self: SimpleNamespace(data=[task.copy()]))
        jobs.refresh_schedules()
        assert jobs.get_scheduler_status()["jobs"] == 1
        task["cron_expression"] = "0 0 2 1 *"
        jobs.refresh_schedules()
        assert jobs._scheduler.get_job("sched-task-1").args[0] == task
    finally:
        runtime.stop()
    assert not jobs.get_scheduler_status()["running"]
