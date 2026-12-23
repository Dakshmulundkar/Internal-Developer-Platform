"""Local-only "Sign in with ChatGPT" (OpenAI SIWC open-source flow).

Lets a developer use their own ChatGPT plan for AI requests while running
Aether IDP on their own machine.

Policy / design constraints (see https://developers.openai.com/siwc/):
- The authorization code flow only allows loopback redirect URIs
  (http://127.0.0.1:<port>/...), never a hosted HTTPS callback.
- Tokens are stored in a local credential file on this machine (0600 where the
  OS supports it), never in the database, browser storage, or logs.
- Everything here is gated by settings.CHATGPT_LOCAL_MODE; the router also
  refuses non-loopback requests. Hosted deployments must leave the flag off.

Inference uses the Responses API with the constraints of the SIWC preview:
`store: false`, `stream: true`, an array `input` without explicit `system`
messages (the system prompt goes in `instructions`), and none of the
unsupported request fields (temperature, max_output_tokens, ...).
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import html
import json
import logging
import os
import secrets
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode, urlsplit

import httpx
import jwt

from config import settings

logger = logging.getLogger(__name__)

AUTHORIZE_URL = "https://auth.openai.com/api/accounts/authorize"
TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token"
OIDC_DISCOVERY_URL = "https://auth.openai.com/.well-known/openid-configuration"
RESOURCE = "https://api.openai.com/v1"
RESPONSES_URL = "https://api.openai.com/v1/responses"
MODELS_URL = "https://api.openai.com/v1/models"
DYNAMIC_CLIENT_ID = "dynamic_agent_client"
AGENT_NAME = "Aether IDP"
REQUIRED_SCOPE = "chatgpt.tokens.use.direct"
SCOPES = (
    "openid profile email offline_access "
    f"resource.invoke {REQUIRED_SCOPE}"
)

_PENDING_TTL = 600.0
_DISCOVERY_TTL = 3600.0
_MODELS_TTL = 300.0
_REFRESH_MARGIN = 60.0

_token_lock = threading.RLock()
_pending_lock = threading.Lock()
_pending: dict[str, dict[str, Any]] = {}
_discovery_cache: dict[str, Any] = {}
_jwks_cache: dict[str, Any] = {}
_models_cache: dict[str, Any] = {}


class ChatGPTError(Exception):
    """Base error with a user-safe message."""


class ChatGPTAuthError(ChatGPTError):
    """Sign-in / token problem the user can fix from Settings."""


# â”€â”€ Credential storage (local only) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


def credential_dir() -> Path:
    override = (settings.CHATGPT_CREDENTIAL_DIR or "").strip()
    if override:
        return Path(override).expanduser()
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA") or str(Path.home())
        return Path(base) / "AetherIDP" / "chatgpt"
    base = os.environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
    return Path(base) / "aether-idp" / "chatgpt"


def _credential_path() -> Path:
    return credential_dir() / "credential.json"


def _host_path() -> Path:
    return credential_dir() / "host.json"


def _ensure_dir() -> Path:
    directory = credential_dir()
    directory.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(directory, 0o700)
    except OSError:
        pass
    return directory


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        with path.open("r", encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else None
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        logger.warning("Ignoring unreadable local ChatGPT file: %s", path.name)
        return None


def _write_json(path: Path, data: dict[str, Any]) -> None:
    _ensure_dir()
    tmp = path.with_name(f".{path.name}.{secrets.token_hex(4)}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2)
        os.replace(tmp, path)
    finally:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _load_credential() -> dict[str, Any] | None:
    data = _read_json(_credential_path())
    if not data:
        return None
    if not data.get("access_token") or not data.get("refresh_token") or not data.get("client_id"):
        return None
    return data


def _host_id() -> str:
    data = _read_json(_host_path()) or {}
    host = data.get("ext_agent_host_id")
    if isinstance(host, str) and host.startswith("urn:uuid:"):
        return host
    host = f"urn:uuid:{uuid.uuid4()}"
    try:
        _write_json(_host_path(), {"ext_agent_host_id": host})
    except OSError as exc:
        logger.warning("Could not persist ChatGPT host id: %s", exc)
    return host


def is_connected() -> bool:
    """True only when local mode is enabled and a usable credential exists."""
    if not settings.CHATGPT_LOCAL_MODE:
        return False
    return _load_credential() is not None


def _clear_credential() -> None:
    try:
        _credential_path().unlink()
    except FileNotFoundError:
        pass
    except OSError as exc:
        logger.warning("Could not remove local ChatGPT credential: %s", exc)
    _models_cache.clear()


# â”€â”€ OAuth: authorize â†’ callback â†’ token â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


def callback_url(base_url: str | None = None) -> str:
    """Return the loopback callback URL (never a hosted/remote origin)."""
    override = (settings.CHATGPT_CALLBACK_URL or "").strip()
    if override:
        parsed = urlsplit(override)
        if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
            raise ChatGPTError("CHATGPT_CALLBACK_URL must be a local http://127.0.0.1 URL")
        return override.replace("://localhost", "://127.0.0.1", 1)

    parsed = urlsplit(base_url or settings.APP_BACKEND_URL or "http://127.0.0.1:8001")
    port = parsed.port
    netloc = "127.0.0.1" + (f":{port}" if port else "")
    return f"http://{netloc}/auth/chatgpt/callback"


def _pkce_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _prune_pending(now: float) -> None:
    stale = [key for key, entry in _pending.items() if now - entry["created_at"] > _PENDING_TTL]
    for key in stale:
        _pending.pop(key, None)


def build_authorize_url(
    user_id: str, base_url: str | None = None, purpose: str = "connect"
) -> str:
    """Start a sign-in attempt and return the OpenAI authorize URL.

    ``purpose`` is either "connect" (Settings popup) or "login" (app sign-in
    from the login page). The callback uses it to decide whether to render the
    popup success page or complete an Aether session redirect.
    """
    redirect_uri = callback_url(base_url)
    cred = _load_credential()
    host_id = _host_id()

    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    challenge = _pkce_challenge(verifier)

    saved_client_id = str(cred.get("client_id")) if cred and cred.get("client_id") else ""
    client_id = saved_client_id or DYNAMIC_CLIENT_ID

    params: dict[str, str] = {
        "client_id": client_id,
        "response_type": "code",
        "redirect_uri": redirect_uri,
        "scope": SCOPES,
        "resource": RESOURCE,
        "state": state,
        "nonce": nonce,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "ext_agent_host_id": host_id,
    }
    if not saved_client_id:
        # Only initial dynamic registration carries the app name hint.
        params["agent_name_hint"] = AGENT_NAME
    if saved_client_id and cred:
        if cred.get("id_token"):
            params["id_token_hint"] = str(cred["id_token"])
        if cred.get("email"):
            params["login_hint"] = str(cred["email"])

    now = time.time()
    with _pending_lock:
        _prune_pending(now)
        _pending[state] = {
            "user_id": user_id,
            "purpose": purpose,
            "nonce": nonce,
            "verifier": verifier,
            "redirect_uri": redirect_uri,
            "client_id": saved_client_id,
            "host_id": host_id,
            "created_at": now,
        }

    return f"{AUTHORIZE_URL}?{urlencode(params)}"


def pending_purpose(state: str) -> str:
    """Return the purpose of an in-flight sign-in state without consuming it."""
    if not state:
        return ""
    with _pending_lock:
        entry = _pending.get(state)
        return str(entry.get("purpose") or "connect") if entry else ""


def derive_login_password(subject: str, email: str) -> str:
    """Derive a deterministic Supabase password for a ChatGPT login.

    The value is never exposed to the browser; it is derived from a
    server-only secret (Fernet key when present, otherwise the Supabase service
    key) and the verified OpenAI subject/email.
    """
    secret = (settings.FERNET_KEY or settings.SUPABASE_SERVICE_KEY or "").strip()
    if not secret:
        raise ChatGPTError("Server secret is not configured for ChatGPT login")
    message = f"idp-chatgpt-oauth:{subject}:{email}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def _discovery() -> dict[str, Any]:
    now = time.time()
    cached = _discovery_cache.get("data")
    if cached and now - _discovery_cache.get("at", 0) < _DISCOVERY_TTL:
        return cached
    resp = httpx.get(OIDC_DISCOVERY_URL, timeout=15.0)
    resp.raise_for_status()
    data = resp.json()
    if not isinstance(data, dict):
        raise ChatGPTAuthError("OpenAI returned an invalid OIDC configuration")
    _discovery_cache.update(data=data, at=now)
    return data


def _jwks(jwks_uri: str) -> list[dict[str, Any]]:
    now = time.time()
    cached = _jwks_cache.get(jwks_uri)
    if cached and now - cached.get("at", 0) < _DISCOVERY_TTL:
        return cached["keys"]
    resp = httpx.get(jwks_uri, timeout=15.0)
    resp.raise_for_status()
    payload = resp.json()
    keys = payload.get("keys") if isinstance(payload, dict) else None
    if not isinstance(keys, list):
        raise ChatGPTAuthError("OpenAI returned an invalid signing key set")
    _jwks_cache[jwks_uri] = {"keys": keys, "at": now}
    return keys


def _verify_id_token(id_token: str, client_id: str, nonce: str | None) -> dict[str, Any]:
    try:
        header = jwt.get_unverified_header(id_token)
        discovery = _discovery()
        jwks_uri = str(discovery.get("jwks_uri") or "")
        if not jwks_uri:
            raise ChatGPTAuthError("OpenAI OIDC configuration has no signing keys")
        keys = _jwks(jwks_uri)
        kid = header.get("kid")
        jwk = next((k for k in keys if isinstance(k, dict) and k.get("kid") == kid), None)
        if jwk is None and len(keys) == 1 and isinstance(keys[0], dict):
            jwk = keys[0]
        if jwk is None:
            raise ChatGPTAuthError("OpenAI signed the token with an unknown key")
        public_key = jwt.PyJWK(jwk, algorithm="RS256").key
        claims = jwt.decode(
            id_token,
            key=public_key,
            algorithms=["RS256"],
            audience=client_id,
            issuer=str(discovery.get("issuer") or "https://auth.openai.com"),
            # OpenAI sets iat/nbf from its own clock; PyJWT rejects a token whose
            # iat/nbf is even slightly ahead of local time without leeway.
            leeway=60,
            options={"require": ["exp", "iss", "aud", "sub"]},
        )
    except ChatGPTAuthError:
        raise
    except jwt.PyJWTError as exc:
        logger.warning(
            "ChatGPT identity token failed verification: %s: %s",
            type(exc).__name__,
            exc,
        )
        raise ChatGPTAuthError("ChatGPT identity token failed verification") from exc
    except Exception as exc:
        raise ChatGPTAuthError("Could not verify the ChatGPT identity token") from exc

    if nonce is not None:
        token_nonce = claims.get("nonce")
        if not isinstance(token_nonce, str) or not secrets.compare_digest(token_nonce, nonce):
            raise ChatGPTAuthError("ChatGPT identity token nonce did not match")
    return claims


def _scopes_granted(
    token_data: dict[str, Any], claims: dict[str, Any], extra_scope: str | None = None
) -> list[str]:
    values: list[str] = []
    sources = (
        token_data.get("scope"),
        token_data.get("scopes"),
        claims.get("scope"),
        claims.get("scp"),
        extra_scope,
    )
    for source in sources:
        if isinstance(source, str):
            values.extend(source.split())
        elif isinstance(source, list):
            values.extend(str(v) for v in source)
    return list(dict.fromkeys(v for v in values if v))


def _post_token(data: dict[str, str]) -> dict[str, Any]:
    try:
        resp = httpx.post(TOKEN_URL, data=data, timeout=20.0)
    except httpx.HTTPError as exc:
        raise ChatGPTAuthError("Could not reach OpenAI to finish sign-in") from exc
    if resp.status_code != 200:
        message = ""
        try:
            payload = resp.json()
            if isinstance(payload, dict):
                message = str(payload.get("error_description") or payload.get("error") or "")
        except ValueError:
            pass
        detail = f": {message[:200]}" if message else ""
        raise ChatGPTAuthError(f"OpenAI rejected the sign-in request ({resp.status_code}){detail}")
    payload = resp.json()
    if not isinstance(payload, dict):
        raise ChatGPTAuthError("OpenAI returned an invalid token response")
    return payload


def exchange_code(
    code: str,
    state: str,
    callback_client_id: str | None = None,
    error: str | None = None,
    error_description: str | None = None,
    callback_scope: str | None = None,
) -> dict[str, Any]:
    """Validate the callback and exchange the code; saves the local credential."""
    now = time.time()
    with _pending_lock:
        _prune_pending(now)
        pending = _pending.pop(state, None) if state else None
    if not pending:
        raise ChatGPTAuthError("Sign-in expired or the state did not match â€” start again from Settings")

    if error:
        detail = (error_description or error).strip()[:200]
        raise ChatGPTAuthError(f"ChatGPT sign-in was not completed: {detail}")
    code = (code or "").strip()
    if not code:
        raise ChatGPTAuthError("OpenAI did not return an authorization code")

    saved_client_id = str(pending.get("client_id") or "")
    returned_client_id = (callback_client_id or "").strip()
    if saved_client_id and returned_client_id and saved_client_id != returned_client_id:
        raise ChatGPTAuthError("OpenAI returned an unexpected client_id")
    client_id = saved_client_id or returned_client_id
    if not client_id:
        raise ChatGPTAuthError("OpenAI did not return the issued client_id")

    token_data = _post_token(
        {
            "grant_type": "authorization_code",
            "client_id": client_id,
            "code": code,
            "code_verifier": str(pending["verifier"]),
            "redirect_uri": str(pending["redirect_uri"]),
            "resource": RESOURCE,
        }
    )
    if not token_data.get("access_token") or not token_data.get("refresh_token"):
        raise ChatGPTAuthError("OpenAI did not return usable tokens")
    id_token = str(token_data.get("id_token") or "")
    if not id_token:
        raise ChatGPTAuthError("OpenAI did not return an identity token")

    claims = _verify_id_token(id_token, client_id, str(pending["nonce"]))
    scopes = _scopes_granted(token_data, claims, callback_scope)
    if REQUIRED_SCOPE not in scopes:
        raise ChatGPTAuthError(
            "This ChatGPT sign-in did not grant local app access "
            f"(missing {REQUIRED_SCOPE})"
        )

    existing = _load_credential() or {}
    if saved_client_id and existing.get("subject") and claims.get("sub") != existing["subject"]:
        raise ChatGPTAuthError(
            "Signed in with a different ChatGPT account than the connected one - "
            "start again from the connected account or disconnect first"
        )
    try:
        expires_in = int(token_data.get("expires_in") or 3600)
    except (TypeError, ValueError):
        expires_in = 3600
    credential: dict[str, Any] = {
        "client_id": client_id,
        "issuer": str(claims.get("iss") or "https://auth.openai.com"),
        "email": str(claims.get("email") or existing.get("email") or ""),
        "name": str(claims.get("name") or existing.get("name") or ""),
        "picture": str(claims.get("picture") or existing.get("picture") or ""),
        "subject": str(claims.get("sub") or ""),
        "ext_agent_host_id": str(pending.get("host_id") or _host_id()),
        "id_token": id_token,
        "access_token": str(token_data["access_token"]),
        "refresh_token": str(token_data["refresh_token"]),
        "token_type": str(token_data.get("token_type") or "Bearer"),
        "expires_in": expires_in,
        "scopes": scopes,
        "scope": " ".join(scopes),
        "expires_at": time.time() + max(expires_in, 60),
        "model": str(existing.get("model") or ""),
        "nonce": str(pending["nonce"]),
        "saved_at": datetime.now(timezone.utc).isoformat(),
    }
    _write_json(_credential_path(), credential)
    _models_cache.clear()
    # `flow` is returned transiently for the router; it is not persisted.
    return {**credential, "flow": str(pending.get("purpose") or "connect"),
            "verified_email": claims.get("email_verified") is True and bool(claims.get("email"))}


def _refresh_locked(force: bool) -> str:
    cred = _load_credential()
    if not cred:
        raise ChatGPTAuthError("Not connected to ChatGPT")
    now = time.time()
    if not force and float(cred.get("expires_at") or 0) > now + _REFRESH_MARGIN:
        return str(cred["access_token"])

    token_data = _post_token(
        {
            "grant_type": "refresh_token",
            "client_id": str(cred["client_id"]),
            "refresh_token": str(cred["refresh_token"]),
            "resource": RESOURCE,
        }
    )
    new_access = str(token_data.get("access_token") or "")
    if not new_access:
        raise ChatGPTAuthError("OpenAI did not return a refreshed access token")
    new_id_token = str(token_data.get("id_token") or "")
    claims: dict[str, Any] = {}
    if new_id_token:
        claims = _verify_id_token(new_id_token, str(cred["client_id"]), None)
        if cred.get("subject") and claims.get("sub") != cred["subject"]:
            raise ChatGPTAuthError(
                "Refreshed ChatGPT identity did not match the connected account"
            )
    granted = _scopes_granted(token_data, claims)
    if granted and REQUIRED_SCOPE not in granted:
        raise ChatGPTAuthError("The refreshed ChatGPT token no longer grants local app access")
    if not granted:
        granted = list(cred.get("scopes") or str(cred.get("scope") or "").split())
    if new_id_token:
        cred["id_token"] = new_id_token
        if claims.get("email"):
            cred["email"] = str(claims["email"])
    if granted:
        cred["scopes"] = granted
        cred["scope"] = " ".join(granted)

    try:
        expires_in = int(token_data.get("expires_in") or 3600)
    except (TypeError, ValueError):
        expires_in = 3600
    cred["access_token"] = new_access
    if token_data.get("refresh_token"):
        cred["refresh_token"] = str(token_data["refresh_token"])
    cred["token_type"] = str(token_data.get("token_type") or cred.get("token_type") or "Bearer")
    cred["expires_in"] = expires_in
    cred["expires_at"] = time.time() + max(expires_in, 60)
    _write_json(_credential_path(), cred)
    return new_access


def get_access_token(force: bool = False) -> str:
    with _token_lock:
        return _refresh_locked(force)


def disconnect() -> None:
    """Revoke the refresh token at OpenAI (best effort) and delete local tokens."""
    cred = _load_credential()
    if cred and cred.get("refresh_token"):
        try:
            discovery = _discovery()
            revoke_url = str(discovery.get("revocation_endpoint") or "")
            if revoke_url:
                httpx.post(
                    revoke_url,
                    data={
                        "token": str(cred["refresh_token"]),
                        "token_type_hint": "refresh_token",
                        "client_id": str(cred["client_id"]),
                    },
                    timeout=10.0,
                )
        except Exception as exc:  # revocation is best effort; local delete always happens
            logger.warning("ChatGPT token revocation skipped: %s", type(exc).__name__)
    _clear_credential()


def get_status() -> dict[str, Any]:
    cred = _load_credential()
    if not cred:
        return {"connected": False}
    return {
        "connected": True,
        "email": str(cred.get("email") or ""),
        "expires_at": datetime.fromtimestamp(
            float(cred.get("expires_at") or 0), tz=timezone.utc
        ).isoformat(),
        "model": str(cred.get("model") or ""),
    }


def callback_page(ok: bool, title: str, message: str) -> str:
    accent = "#34d399" if ok else "#fb7185"
    safe_title = html.escape(title)
    safe_message = html.escape(message)
    script = "<script>setTimeout(function(){window.close();}, 900);</script>" if ok else ""
    return (
        "<!doctype html><html><head><meta charset='utf-8'>"
        f"<title>{safe_title}</title><style>"
        "body{margin:0;background:#0b0b0e;color:#e4e4e7;font:14px/1.6 system-ui,sans-serif;"
        "display:flex;align-items:center;justify-content:center;min-height:100vh}"
        ".card{max-width:420px;padding:28px;border:1px solid rgba(255,255,255,.08);"
        "border-radius:14px;background:rgba(255,255,255,.03);text-align:center}"
        f"h1{{font-size:16px;margin:0 0 8px;color:{accent}}}"
        "p{margin:0;color:#a1a1aa;font-size:12.5px}"
        "</style></head><body><div class='card'>"
        f"<h1>{safe_title}</h1><p>{safe_message}</p></div>{script}</body></html>"
    )


# â”€â”€ Models â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


def _parse_models(payload: Any) -> list[dict[str, str]]:
    if not isinstance(payload, dict):
        return []
    items = payload.get("models")
    if not isinstance(items, list):
        items = payload.get("data") if isinstance(payload.get("data"), list) else []
    models: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        visibility = item.get("visibility")
        if visibility != "list":
            continue
        slug = str(item.get("slug") or item.get("id") or "").strip()
        if not slug or slug in seen:
            continue
        seen.add(slug)
        models.append(
            {"slug": slug, "display_name": str(item.get("display_name") or slug).strip()}
        )
    return models


def list_models(force: bool = False) -> list[dict[str, str]]:
    now = time.time()
    cached = _models_cache.get("data")
    if not force and cached and now - _models_cache.get("at", 0) < _MODELS_TTL:
        return cached
    token = get_access_token()
    resp = None
    for attempt in (0, 1):
        try:
            resp = httpx.get(
                MODELS_URL,
                headers={"Authorization": f"Bearer {token}"},
                timeout=20.0,
            )
        except httpx.HTTPError as exc:
            raise ChatGPTError("Could not reach ChatGPT to list models") from exc
        if resp.status_code == 401 and attempt == 0:
            token = get_access_token(force=True)
            continue
        break
    assert resp is not None
    if resp.status_code != 200:
        raise ChatGPTError(_error_detail(resp.status_code, resp.text))
    models = _parse_models(resp.json())
    _models_cache.update(data=models, at=time.time())
    return models


def _selected_model() -> str:
    cred = _load_credential()
    if not cred:
        raise ChatGPTAuthError("Not connected to ChatGPT")
    model = str(cred.get("model") or "").strip()
    if model:
        return model
    models = list_models()
    if not models:
        raise ChatGPTError("No ChatGPT models are available for this account")
    return models[0]["slug"]


def set_model(slug: str) -> str:
    slug = (slug or "").strip()
    if not slug:
        raise ValueError("model is required")
    models = list_models()
    if slug not in {m["slug"] for m in models}:
        raise ValueError("That model is not available for this ChatGPT account")
    with _token_lock:
        cred = _load_credential()
        if not cred:
            raise ChatGPTAuthError("Not connected to ChatGPT")
        cred["model"] = slug
        _write_json(_credential_path(), cred)
    return slug


# â”€â”€ Responses API inference (streaming SSE) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


def _error_detail(status_code: int, body: str) -> str:
    message = ""
    try:
        payload = json.loads(body)
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict):
                message = str(err.get("message") or "")
            elif isinstance(err, str):
                message = err
            if not message:
                message = str(payload.get("message") or "")
    except Exception:
        pass
    message = " ".join(message.split())[:300]
    if status_code == 429:
        base = "ChatGPT usage limit reached for this account â€” try again later or choose another model"
    elif status_code == 403:
        base = "ChatGPT refused this request â€” check your ChatGPT plan or workspace settings"
    elif status_code == 401:
        base = "ChatGPT authentication failed â€” reconnect in Settings â†’ AI"
    else:
        base = f"ChatGPT returned status {status_code}"
    return f"{base} ({message})" if message else base


def build_request_body(
    instructions: str, messages: list[dict[str, Any]], model: str
) -> dict[str, Any]:
    turns: list[dict[str, str]] = []
    for message in messages or []:
        if not isinstance(message, dict):
            continue
        role = message.get("role")
        if role not in ("user", "assistant"):
            continue  # explicit system messages are rejected in this preview
        content = str(message.get("content") or "").strip()
        if not content:
            continue
        turns.append({"role": role, "content": content})
    if not turns:
        raise ChatGPTError("No messages to send to ChatGPT")
    return {
        "model": model,
        "instructions": instructions or "You are a helpful assistant.",
        "input": turns,
        "store": False,
        "stream": True,
    }


def _handle_sse_data(data: str, chunks: list[str]) -> bool:
    try:
        event = json.loads(data)
    except ValueError:
        return False
    if not isinstance(event, dict):
        return False
    kind = event.get("type")
    if kind == "response.output_text.delta":
        delta = event.get("delta")
        if isinstance(delta, str):
            chunks.append(delta)
    elif kind == "response.completed":
        return True
    elif kind == "response.incomplete":
        details = (event.get("response") or {}).get("incomplete_details") or {}
        reason = details.get("reason") if isinstance(details, dict) else None
        raise ChatGPTError(f"ChatGPT response was incomplete ({reason or 'unknown reason'})")
    elif kind in ("response.failed", "error"):
        err = event.get("error") or (event.get("response") or {}).get("error") or {}
        if isinstance(err, dict):
            message = err.get("message") or event.get("message") or ""
        else:
            message = str(err or event.get("message") or "")
        raise ChatGPTError(f"ChatGPT response failed: {str(message)[:300]}")
    return False


def _finish_text(chunks: list[str], completed: bool) -> str:
    if not completed:
        raise ChatGPTError("ChatGPT response stream ended before completion")
    text = "".join(chunks).strip()
    if not text:
        raise ChatGPTError("ChatGPT returned an empty response")
    return text


def generate_text_sync(
    instructions: str, messages: list[dict[str, Any]], timeout: float = 60.0
) -> str:
    """Stream one Responses API call and return the final text (sync)."""
    if not is_connected():
        raise ChatGPTError("ChatGPT is not connected on this machine")
    token = get_access_token()
    model = _selected_model()
    body = build_request_body(instructions, messages, model)

    with httpx.Client(timeout=timeout) as client:
        for attempt in (0, 1):
            headers = {
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
                "Accept": "text/event-stream",
            }
            with client.stream("POST", RESPONSES_URL, headers=headers, json=body) as resp:
                if resp.status_code == 401 and attempt == 0:
                    token = get_access_token(force=True)
                    continue
                if resp.status_code != 200:
                    raw = resp.read().decode("utf-8", "replace")
                    raise ChatGPTError(_error_detail(resp.status_code, raw))
                chunks: list[str] = []
                completed = False
                for line in resp.iter_lines():
                    if isinstance(line, bytes):
                        line = line.decode("utf-8", "replace")
                    line = line.strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data or data == "[DONE]":
                        continue
                    if _handle_sse_data(data, chunks):
                        completed = True
                return _finish_text(chunks, completed)
    raise ChatGPTError("ChatGPT request did not complete")


async def generate_text_async(
    instructions: str, messages: list[dict[str, Any]], timeout: float = 60.0
) -> str:
    """Stream one Responses API call and return the final text (async)."""
    if not is_connected():
        raise ChatGPTError("ChatGPT is not connected on this machine")
    token, model = await asyncio.to_thread(lambda: (get_access_token(), _selected_model()))
    body = build_request_body(instructions, messages, model)

    async with httpx.AsyncClient(timeout=timeout) as client:
        for attempt in (0, 1):
            headers = {
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
                "Accept": "text/event-stream",
            }
            async with client.stream("POST", RESPONSES_URL, headers=headers, json=body) as resp:
                if resp.status_code == 401 and attempt == 0:
                    token = await asyncio.to_thread(get_access_token, True)
                    continue
                if resp.status_code != 200:
                    raw = (await resp.aread()).decode("utf-8", "replace")
                    raise ChatGPTError(_error_detail(resp.status_code, raw))
                chunks: list[str] = []
                completed = False
                async for line in resp.aiter_lines():
                    line = line.strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data or data == "[DONE]":
                        continue
                    if _handle_sse_data(data, chunks):
                        completed = True
                return _finish_text(chunks, completed)
    raise ChatGPTError("ChatGPT request did not complete")
