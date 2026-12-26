"""Fast reads must use the authenticated scope or defer to the scoped handlers."""
import time
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest

import dependencies
import workspace_reads
from services.ai_service import format_turns


@pytest.fixture
def session(monkeypatch):
    client = Mock()
    fake = SimpleNamespace(postgrest=SimpleNamespace(session=client))
    monkeypatch.setattr(workspace_reads, "get_supabase", lambda: fake)
    return client


def test_history_read_is_scoped_and_get_only(session):
    actor, target = str(uuid4()), str(uuid4())
    session.get.return_value = httpx.Response(
        200, json={"items": []}, request=httpx.Request("GET", "https://example.invalid")
    )
    assert workspace_reads.read_workspace("history", actor, target=target) == {"items": []}
    session.get.assert_called_once_with(
        "/rpc/aether_history_v1", params={"actor": actor, "target": target}
    )


@pytest.mark.parametrize("status,body", [(404, {}), (200, "null"), (200, {"items": None}), (403, {})])
def test_unavailable_or_unauthorized_read_defers_to_original_route(session, status, body):
    session.get.return_value = httpx.Response(
        status, json=body, request=httpx.Request("GET", "https://example.invalid")
    )
    assert workspace_reads.read_workspace("history", str(uuid4()), target=str(uuid4())) is None


def test_invalid_ids_never_reach_rpc(session):
    assert workspace_reads.read_workspace("dashboard", "unknown") is None
    assert workspace_reads.read_workspace("history", str(uuid4()), target="bad") is None
    session.get.assert_not_called()


def test_dashboard_uses_versioned_get_without_exposing_version_as_argument(session):
    actor = str(uuid4())
    session.get.return_value = httpx.Response(
        200, json={"incident_history": {}}, request=httpx.Request("GET", "https://example.invalid")
    )
    assert workspace_reads.read_workspace("dashboard", actor, version=2) == {"incident_history": {}}
    session.get.assert_called_once_with("/rpc/aether_dashboard_v2", params={"actor": actor})


def test_chat_filters_invalid_turns_and_keeps_recent_order():
    turns = [{"role": role, "content": role} for role in ("user", "assistant", "system", "user")]
    assert format_turns(turns, 2) == [turns[1], turns[3]]


def test_dashboard_never_overwrites_newer_or_complete_scope_with_partial_results(monkeypatch):
    monkeypatch.setattr(dependencies, "_project_ids_cache", {})
    started = time.monotonic()
    dependencies.remember_dashboard_projects("user", ["project"], started)
    dependencies.remember_dashboard_projects("user", ["old"], started - 1)
    dependencies.remember_dashboard_projects("user", ["limit"] * 1000, time.monotonic())
    assert dependencies.get_user_project_ids("user") == ["project"]
    dependencies.remember_dashboard_projects("other", ["old"], started - 60)
    assert "other" not in dependencies._project_ids_cache
