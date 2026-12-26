"""Protect additional credentials in JSON settings. Read legacy values without rewriting them."""
from . import crypto

PRIVATE = frozenset({"app_key", "service_account_json", "kubeconfig", "webhook_url",
                     "ms_refresh_token", "refresh_token", "access_token", "client_secret"})
PREFIX = "enc:v1:"


def reveal(config):
    result = dict(config or {})
    for key in PRIVATE.intersection(result):
        value = result[key]
        if isinstance(value, str) and value.startswith(PREFIX):
            encrypted = value[len(PREFIX):]
            clear = crypto.decrypt_key(encrypted)
            result[key] = clear if clear != encrypted else ""
    return result


def protect(config):
    result = dict(config or {})
    for key in PRIVATE.intersection(result):
        if result[key]:
            result[key] = PREFIX + encrypt(str(result[key]))
    return result


def encrypt(value):
    if not crypto._fernet():
        raise ValueError("Configure FERNET_KEY on the API before storing plugin credentials.")
    return crypto.encrypt_key(value)


def public_fields(config):
    return {key: value for key, value in (config or {}).items() if key not in PRIVATE}
