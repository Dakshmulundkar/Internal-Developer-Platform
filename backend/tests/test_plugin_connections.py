"""Offline checks for the integration catalog, verification and credential storage."""
import asyncio
import re
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException

from config import settings
from routers import plugins
from services.plugins import fields
from services.plugins.base import TestResult as Verification
from services.plugins.registry import get_adapter


def test_catalog_has_matching_guides_and_adapters():
    src = Path(__file__).resolve().parents[2] / "src"
    catalog = (src / "data/seedData.ts").read_text(encoding="utf-8").split("export const pluginDefinitions:")[1].split("];")[0]
    ids = set(re.findall(r"id: 'plugin-([a-z0-9-]+)'", catalog))
    guides = (src / "services/pluginSetup.ts").read_text(encoding="utf-8")
    keys = set(re.findall(r"^  '?([a-z0-9-]+)'?: \{", guides, flags=re.M))
    assert ids and ids == keys
    for plugin in ids:
        pid = f"plugin-{plugin}"
        assert pid in get_adapter(pid).plugin_ids


@pytest.mark.parametrize("key", sorted(fields.PRIVATE))
def test_sensitive_config_never_returned(monkeypatch, key):
    monkeypatch.setattr(settings, "FERNET_KEY", Fernet.generate_key().decode())
    legacy = {key: "private-value", "channel": "alerts"}
    protected = fields.protect(legacy)
    assert "private-value" not in str(protected)
    assert fields.reveal(protected) == legacy
    for config in [legacy, protected]:
        row = plugins._format_plugin_record({"plugin_id": "plugin-slack", "config_data": config})
        assert row["config_data"] == {"channel": "alerts"}
        assert key in row["configured_secrets"]


def test_invalid_credentials_do_not_overwrite_installation(monkeypatch):
    row = {"id": str(uuid4()), "plugin_id": "plugin-github"}
    monkeypatch.setattr(plugins, "_owned", lambda *args: row)
    monkeypatch.setattr(plugins, "execute_async", AsyncMock())
    monkeypatch.setattr(get_adapter(row["plugin_id"]), "test", AsyncMock(return_value=Verification(False, "Denied")))
    with pytest.raises(HTTPException, match="Denied"):
        asyncio.run(plugins.update_plugin(row["id"], plugins.PluginConfigUpdate(api_key="invalid"), SimpleNamespace(id="qa")))
    plugins.execute_async.assert_not_awaited()


def test_check_is_read_only_and_save_uses_real_columns(monkeypatch):
    monkeypatch.setattr(settings, "FERNET_KEY", Fernet.generate_key().decode())
    row = {"id": str(uuid4()), "plugin_id": "plugin-datadog"}
    monkeypatch.setattr(plugins, "_owned", lambda *args: row)
    monkeypatch.setattr(plugins, "execute_async", AsyncMock())
    monkeypatch.setattr(get_adapter(row["plugin_id"]), "test", AsyncMock(return_value=Verification(True, "Verified")))
    body = plugins.PluginTestRequest(id=row["id"], api_key="example-value", config_data={"app_key": "private-key"})
    assert asyncio.run(plugins.test_plugin_connection(body, SimpleNamespace(id="qa")))["success"]
    plugins.execute_async.assert_not_awaited()
    saved = plugins._credentials(plugins._context(row, body))
    assert "api_key_hint" not in saved and "private-key" not in str(saved)
    merged = plugins._context({**row, **saved}, plugins.PluginConfigUpdate(config_data={"app_key": ""}))
    assert merged.config["app_key"] == "private-key" and merged.token == "example-value"


def test_rejects_cross_provider_credential_reuse():
    with pytest.raises(HTTPException):
        plugins._context({"plugin_id": "plugin-github"}, plugins.PluginTestRequest(plugin_id="plugin-gitlab"))
