"""Full-text search over accessible incidents, deployments and projects."""

import asyncio
import logging

from fastapi import APIRouter, Depends, Query
from fastapi.concurrency import run_in_threadpool

from database import supabase
from dependencies import get_current_user, get_user_project_ids

logger = logging.getLogger(__name__)
router = APIRouter()

# Order also decides which result wins if two entities share an ID.
_TARGETS = {
    "incident": ("incidents", "project_id", "id,title,description,status,severity,project_id,created_at", ("title", "description")),
    "deployment": ("deployments", "project_id", "id,version,status,commit_message,project_id,created_at", ("commit_message", "version")),
    "project": ("projects", "id", "id,name,description,status,created_at", ("name", "description")),
}

# Only overlapping calls on the same event loop can share work. Nothing is
# retained after completion, so a later request always sees a fresh DB read.
_inflight: dict[tuple, asyncio.Future] = {}


def _search_one(kind: str, ids: list[str], tsq: str, q: str, limit: int) -> list[dict]:
    table, scope, fields, fallback = _TARGETS[kind]

    def scoped_query():
        return supabase.table(table).select(fields).in_(scope, ids)

    try:
        return scoped_query().text_search("search_vector", tsq).limit(limit).execute().data or []
    except Exception as exc:
        logger.debug("%s full-text search failed: %s", kind, exc)
    try:
        filters = ",".join(f"{field}.ilike.%{q}%" for field in fallback)
        return scoped_query().or_(filters).limit(limit).execute().data or []
    except Exception as exc:
        logger.debug("%s fallback search failed: %s", kind, exc)
        return []


@router.get("")
async def search(
    q: str = Query(..., min_length=1),
    type: str = Query("all", description="Filter: all, incident, deployment, project"),
    project_id: str = Query(None),
    limit: int = Query(20, ge=1, le=100),
    current_user=Depends(get_current_user),
):
    """Full-text search across incidents, deployments, and projects."""
    tsq = " & ".join(f"{word}:*" for word in q.split())
    kinds = [kind for kind in _TARGETS if type in ("all", kind)]
    if not tsq or not kinds:
        return {"results": [], "total": 0}

    ids = await run_in_threadpool(get_user_project_ids, str(current_user.id))
    if not ids:
        return {"results": [], "total": 0}

    key = (asyncio.get_running_loop(), str(current_user.id), tuple(ids), type, project_id, q, limit)
    pending = _inflight.get(key)
    if pending is None or pending.done():
        pending = asyncio.gather(*(
            run_in_threadpool(_search_one, kind, ids, tsq, q, limit) for kind in kinds
        ))
        _inflight[key] = pending

        def discard(completed):
            if _inflight.get(key) is completed:
                del _inflight[key]

        pending.add_done_callback(discard)
    # A disconnected caller must not cancel the other callers' reads.
    groups = await asyncio.shield(pending)
    unique = {}
    for kind, rows in zip(kinds, groups):
        for row in rows:
            unique.setdefault(row["id"], {"type": kind, **row})

    results = sorted(unique.values(), key=lambda row: row.get("created_at") or "", reverse=True)
    return {"results": results[:limit], "total": len(results)}
