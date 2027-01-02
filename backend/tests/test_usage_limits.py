import asyncio
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock, AsyncMock

import pytest
from fastapi import HTTPException

import rate_limit
import ai_budget
from services import ai_service


def test_concurrent_limit(tmp_path, monkeypatch):
    monkeypatch.setattr(rate_limit, "_DB", tmp_path / "limits.sqlite")
    def request(_):
        try:
            rate_limit.check_limit("verify", "person", 5)
            return True
        except HTTPException as exc:
            assert exc.status_code == 429 and int(exc.headers["Retry-After"]) > 0
            return False
    with ThreadPoolExecutor(8) as pool:
        assert sum(pool.map(request, range(30))) == 5
    rate_limit.check_limit("verify", "another", 5)


def test_window_expires(tmp_path, monkeypatch):
    monkeypatch.setattr(rate_limit, "_DB", tmp_path / "limits.sqlite")
    monkeypatch.setattr(rate_limit, "time", Mock(time=Mock(side_effect=[100, 101, 160])))
    rate_limit.check_limit("send", "subject", 1)
    with pytest.raises(HTTPException):
        rate_limit.check_limit("send", "subject", 1)
    rate_limit.check_limit("send", "subject", 1)


@pytest.mark.parametrize("status,expected", [("daily", 429), ("minute", 429), (None, 503)])
def test_budget_denied_never_contacts_provider(monkeypatch, status, expected):
    db = Mock()
    db.rpc.return_value.execute.return_value.data = status
    monkeypatch.setattr(ai_budget, "supabase", db)
    monkeypatch.setattr(ai_service.settings, "GROQ_API_KEY", "fake")
    monkeypatch.setattr(ai_service.settings, "OPENAI_API_KEY", "fake")
    monkeypatch.setattr(ai_service.chatgpt_local, "is_connected", lambda: False)
    client = AsyncMock()
    monkeypatch.setattr(ai_service.httpx, "AsyncClient", lambda **kw: client)
    with ai_budget.ai_actor("actor"), pytest.raises(HTTPException) as err:
        asyncio.run(ai_service.analyze_incident({"title": "test"}))
    assert err.value.status_code == expected
    assert db.rpc.call_args.args[1]["p_actor"] == "actor"
    client.__aenter__.return_value.post.assert_not_called()


def test_closed_on_outage_or_oversized_input(monkeypatch):
    db = Mock()
    db.rpc.side_effect = TimeoutError()
    monkeypatch.setattr(ai_budget, "supabase", db)
    with ai_budget.ai_actor("actor"):
        for text, expected in [("x"*48001, 413), ("test", 503)]:
            with pytest.raises(HTTPException) as err:
                ai_budget.reserve([{"content": text}])
            assert err.value.status_code == expected
    with pytest.raises(HTTPException) as err:
        ai_budget.reserve([])
    assert err.value.status_code == 403
