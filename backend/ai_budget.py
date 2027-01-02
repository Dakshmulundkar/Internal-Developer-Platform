"""Reserve a provider request before any paid network call, including retries."""
import logging
from contextlib import contextmanager
from contextvars import ContextVar
from fastapi import HTTPException
from config import settings
from database import supabase

_actor = ContextVar("ai_actor", default=None)
logger = logging.getLogger(__name__)


@contextmanager
def ai_actor(user_id):
    token = _actor.set(str(user_id))
    try:
        yield
    finally:
        _actor.reset(token)


def reserve(messages):
    if sum(len(m["content"].encode("utf-8")) for m in messages) > 48000:
        raise HTTPException(413, "AI input too large. Shorten your question, logs or file.")
    actor = _actor.get()
    if not actor:
        raise HTTPException(403, "AI requests require an authenticated user.")
    try:
        decision = supabase.rpc("reserve_aether_ai", {
            "p_actor": actor, "p_total": settings.AI_DAILY_LIMIT,
            "p_user": settings.AI_USER_DAILY_LIMIT, "p_burst": settings.AI_USER_MINUTE_LIMIT,
        }).execute().data
    except Exception as exc:
        logger.warning("AI allowance unavailable (%s)", type(exc).__name__)
        raise HTTPException(503, "AI usage check unavailable. Try later.") from exc
    if decision == "minute":
        raise HTTPException(429, "AI request limit reached. Try again in a minute.", headers={"Retry-After": "60"})
    if decision == "daily":
        raise HTTPException(429, "Daily AI limit reached. Resets at midnight UTC.")
    if decision != "ok":
        raise HTTPException(503, "AI usage check unavailable. Try later.")
