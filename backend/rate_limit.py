"""Sliding request limits shared by worker processes on the same host."""
import hashlib
import logging
from pathlib import Path
import sqlite3
import tempfile
import time
from contextlib import closing

from fastapi import HTTPException, Request

logger = logging.getLogger(__name__)
_DB = Path(tempfile.gettempdir()) / "aether-request-limits.sqlite3"


def check_limit(scope: str, client: str, maximum: int, seconds: int = 60):
    key = hashlib.sha256(f"{scope}:{client}".encode()).hexdigest()
    try:
        with closing(sqlite3.connect(_DB, timeout=1)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS hits (k TEXT, expires REAL)")
            db.execute("CREATE INDEX IF NOT EXISTS expiry ON hits(expires)")
            db.execute("CREATE INDEX IF NOT EXISTS subject ON hits(k,expires)")
            db.execute("BEGIN IMMEDIATE")
            now = time.time()
            db.execute("DELETE FROM hits WHERE expires <= ?", (now,))
            count, first = db.execute(
                "SELECT count(*), min(expires) FROM hits WHERE k=?", (key,)
            ).fetchone()
            if count >= maximum:
                raise HTTPException(429, "Too many requests. Please try again later.",
                                    headers={"Retry-After": str(max(1, int(first-now)+1))})
            db.execute("INSERT INTO hits VALUES (?,?)", (key, now+seconds))
    except sqlite3.Error as exc:
        logger.warning("Request limiter unavailable (%s)", type(exc).__name__)
        raise HTTPException(503, "Request limits unavailable. Please retry shortly.") from exc


def rate_limit(max_requests: int, window_seconds: int = 60, *, group: str = ""):
    def _dependency(request: Request):
        route = request.scope.get("route")
        check_limit(group or getattr(route, "path", request.url.path),
                    request.client.host if request.client else "unknown",
                    max_requests, window_seconds)
    return _dependency
