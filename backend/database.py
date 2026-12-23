"""Supabase client singleton — lazy initialization.

The client is created on first access to avoid blocking the asyncio event loop
during module import (which causes request timeouts on Windows with Python 3.14).
"""

from __future__ import annotations

from threading import Lock
from typing import Optional

import httpx
from fastapi.concurrency import run_in_threadpool
from postgrest import SyncPostgrestClient
from postgrest.utils import SyncClient
from supabase import Client

from config import settings

_supabase_client: Optional[Client] = None
_client_lock = Lock()


class _DataSession(SyncClient):
    def request(self, method, url, **kwargs):
        try:
            return super().request(method, url, **kwargs)
        except (httpx.ReadError, httpx.WriteError, httpx.RemoteProtocolError):
            # A peer can retire a pooled HTTP/2 connection during a request.
            # Replay only a plain PostgREST table GET, never mutations or RPCs.
            if method != "GET" or not isinstance(url, str) or not url.removeprefix("/").isidentifier():
                raise
            return super().request(method, url, **kwargs)


class _PooledPostgrest(SyncPostgrestClient):
    def create_session(self, base_url, headers, timeout, verify=True):
        return _DataSession(
            base_url=base_url,
            headers=headers,
            timeout=timeout,
            verify=verify,
            follow_redirects=True,
            http2=True,
            # Leave room for a delayed 30-second dashboard refresh.
            limits=httpx.Limits(
                max_connections=100, max_keepalive_connections=20,
                keepalive_expiry=45.0,
            ),
        )


class _DataClient(Client):
    # Supabase 2.5 constructs PostgREST lazily. Configure the session at
    # construction instead of allocating and closing a default pool first.
    @staticmethod
    def _init_postgrest_client(rest_url, headers, schema, timeout):
        return _PooledPostgrest(rest_url, headers=headers, schema=schema, timeout=timeout)


def get_supabase() -> Client:
    """Return the shared Supabase client, creating it on first call.

    This client is for DATA operations only and never receives a user session:
    sign-up/login are performed through get_auth_client() so the PostgREST
    requests stay service-role (RLS bypassed) instead of silently running as
    whichever user authenticated most recently.
    """
    global _supabase_client
    if _supabase_client is None:
        # FastAPI can start several sync handlers simultaneously on a cold worker.
        with _client_lock:
            if _supabase_client is None:
                client = _DataClient(
                    settings.SUPABASE_URL,
                    settings.SUPABASE_SERVICE_KEY or settings.SUPABASE_KEY,
                )
                # Initialize the pool before publishing to concurrent handlers.
                _ = client.postgrest
                _supabase_client = client
    return _supabase_client


def close_supabase_pool() -> None:
    """Release the worker's data connections once requests and jobs have stopped."""
    global _supabase_client
    with _client_lock:
        if _supabase_client is not None:
            _supabase_client.postgrest.session.close()
            _supabase_client = None


def select_projected(fetch, fields: str):
    """Retry a read with all columns only when an older schema lacks a field."""
    try:
        return fetch(fields)
    except Exception as exc:
        if getattr(exc, "code", None) != "42703":
            raise
        return fetch("*")


def get_auth_client() -> Client:
    """Return a FRESH Supabase client for authentication operations.

    A new client is created per call on purpose: auth.sign_up / sign_in store
    the resulting session inside the client instance. If we reused the shared
    data client for these, the leaked session would make every subsequent
    data request run under the last authenticated user's JWT, breaking the
    RLS-based ownership checks (e.g. create_project returning 401/403).
    """
    from supabase import create_client
    return create_client(
        settings.SUPABASE_URL,
        settings.SUPABASE_KEY,
    )


# Convenience proxy — allows `from database import supabase` to still work
# by accessing the client lazily through __getattr__ on a module-level object.
class _LazyClient:
    """Thin wrapper that forwards all attribute access to the real Supabase client."""

    def __getattr__(self, name: str):
        return getattr(get_supabase(), name)

    def __repr__(self) -> str:
        return repr(get_supabase())


supabase: Client = _LazyClient()  # type: ignore[assignment]


async def execute_async(query):
    """Run a synchronous PostgREST request in FastAPI's bounded worker pool."""
    return await run_in_threadpool(query.execute)
