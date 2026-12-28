import asyncio
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from models.project import ArchiveVersion, PermanentDelete
from routers import projects
from services import scheduler_service

STAMP = "2026-12-28T10:00:00.123456+00:00"


def test_archive_only_and_confirmed_purge(monkeypatch):
    actor = SimpleNamespace(id=uuid4(), email="owner@example.com")
    target = uuid4()
    calls = []

    async def execute(params):
        calls.append(params)
        return SimpleNamespace(data={"success": True})

    def rpc(name, args):
        assert name == "aether_project_lifecycle_v1"
        assert args["actor"] == str(actor.id) and args["target"] == str(target)
        return args

    monkeypatch.setattr(projects, "supabase", SimpleNamespace(rpc=rpc))
    monkeypatch.setattr(projects, "execute_async", execute)
    asyncio.run(projects.archive_project(target, actor))
    asyncio.run(projects.restore_project(target, ArchiveVersion(archived_at=STAMP), actor))
    asyncio.run(projects.purge_project(target, PermanentDelete(archived_at=STAMP, name="Exact"), actor))
    assert [r["operation"] for r in calls] == ["archive", "restore", "purge"]
    assert calls[0]["confirmation"] is calls[0]["expected_archive"] is None
    assert calls[2]["expected_archive"] == STAMP and calls[2]["confirmation"] == "Exact"


@pytest.mark.parametrize("fields", [
    {"name": "x"}, {"archived_at": STAMP}, {"name": "x", "archived_at": "yesterday"},
    {"name": "x", "archived_at": STAMP, "owner_id": "someone-else"},
])
def test_purge_rejects_missing_or_invalid_confirmation(fields):
    with pytest.raises(ValidationError):
        PermanentDelete(**fields)


@pytest.mark.parametrize("reason,status", [("changed", 409), ("missing", 404), ("confirmation", 400)])
def test_lifecycle_errors_are_not_success(monkeypatch, reason, status):
    async def execute(_):
        return SimpleNamespace(data={"error": reason})

    monkeypatch.setattr(projects, "supabase", SimpleNamespace(rpc=lambda *_: None))
    monkeypatch.setattr(projects, "execute_async", execute)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(projects.purge_project(uuid4(), PermanentDelete(archived_at=STAMP, name="A"),
                                           SimpleNamespace(id=uuid4())))
    assert exc.value.status_code == status


def test_history_checks_scope_before_read(monkeypatch):
    def denied(pid, user):
        raise HTTPException(404, "Project not found")

    monkeypatch.setattr(projects, "get_project", denied)
    with pytest.raises(HTTPException) as exc:
        projects.project_history(uuid4(), "incidents", 0, SimpleNamespace(id=uuid4()))
    assert exc.value.status_code == 404


def test_archived_project_skips_scheduled_jobs(monkeypatch):
    async def execute(_):
        return SimpleNamespace(data=[{"archived_at": STAMP}])

    query = SimpleNamespace()
    query.table = query.select = query.eq = query.limit = lambda *_: query
    monkeypatch.setattr(scheduler_service, "supabase", query)
    monkeypatch.setattr(scheduler_service, "execute_async", execute)
    result = asyncio.run(scheduler_service._run_task({"project_id": str(uuid4()), "task_type": "report"}))
    assert result["status"] == "skipped"


def test_new_firing_preserves_fixed_occurrence_and_links_new_alert(monkeypatch):
    from unittest.mock import AsyncMock, MagicMock
    from background import plugin_sync

    project = str(uuid4())
    plugin = dict(id="check", plugin_id="plugin-grafana", installed_by="owner",
                  enabled_for_projects=[project])
    alert = dict(title="Threshold", status="firing", source="grafana", severity="high")
    tables = {}
    for name, data in {
        "plugin_installations": [plugin], "projects": [{"id": project}],
        "monitoring_alerts": [dict(id="previous", status="resolved", incident_id="fixed")],
        "incidents": [],
    }.items():
        query = MagicMock()
        for method in ("select", "eq", "in_", "is_", "order", "limit", "update"):
            getattr(query, method).return_value = query
        query.execute.return_value.data = data
        tables[name] = query
    saved = dict(alert, id="new", project_id=project)
    alerts = tables["monitoring_alerts"]
    alerts.insert.return_value.execute.return_value.data = [saved]
    create = AsyncMock()
    monkeypatch.setattr(plugin_sync, "supabase", SimpleNamespace(table=tables.__getitem__))
    monkeypatch.setattr(plugin_sync, "decrypt_key", lambda _: "")
    monkeypatch.setattr(plugin_sync, "get_adapter", lambda _: SimpleNamespace(fetch=AsyncMock(return_value=[alert])))
    monkeypatch.setattr(plugin_sync, "create_from_alert", create)
    asyncio.run(plugin_sync.sync_all_plugins())
    alerts.update.assert_not_called()
    alerts.insert.assert_called_once()
    create.assert_awaited_once_with(saved)
