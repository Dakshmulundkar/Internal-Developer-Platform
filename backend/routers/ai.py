"""AI analysis router."""

import logging

from fastapi.concurrency import run_in_threadpool
from rate_limit import rate_limit
from fastapi import APIRouter, Depends, HTTPException, status

from dependencies import require_project_write, get_current_user, get_user_project_ids
from models.ai import AnalysisResponse, AnalyzeRequest
from services import ai_service
from ai_budget import ai_actor
from database import execute_async, supabase
from workspace_reads import read_workspace

logger = logging.getLogger(__name__)
router = APIRouter()


async def _assert_incident_access(incident_id: str, user_id: str, *, write=False):
    """Raise 404 unless the incident belongs to a project the user is a member of."""
    if not incident_id:
        return
    res = await execute_async(supabase.table("incidents").select("project_id").eq("id", incident_id).single())
    if not res.data or res.data.get("project_id") not in await run_in_threadpool(get_user_project_ids, user_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
    if write:
        await run_in_threadpool(require_project_write, user_id, res.data["project_id"])


@router.post("/analyze", dependencies=[Depends(rate_limit(15))], response_model=AnalysisResponse)
async def analyze(body: AnalyzeRequest, current_user=Depends(get_current_user)):
    """Return AI analysis for an incident — uses cache when available.
    
    Cache is skipped when the request includes a user_question so that
    every distinct question gets a fresh LLM response instead of the
    cached generic incident diagnosis.
    """
    await _assert_incident_access(body.incident_id or "", str(current_user.id), write=True)
    has_user_question = bool(getattr(body, "user_question", None))

    # Only use cache for automated/generic diagnoses (no free-form question)
    if body.incident_id and not has_user_question:
        cached = await ai_service.get_cached(body.incident_id)
        if cached:
            return AnalysisResponse(
                explanation=cached.get("explanation", ""),
                confidence=cached.get("confidence", 0),
                causes=cached.get("causes", []),
                steps=cached.get("steps", []),
            )

    context = body.model_dump()
    history = await ai_service.get_history(body.incident_id or "") if has_user_question else []
    with ai_actor(current_user.id):
        result = await ai_service.analyze_incident(context, history=history)

    # Only cache generic (no user_question) analyses to avoid poisoning the
    # cache with question-specific answers
    if body.incident_id and not has_user_question:
        await ai_service.cache(body.incident_id, result)

    # Persist free-form turns so follow-ups resolve against the conversation.
    if body.incident_id and has_user_question:
        await ai_service.save_turn(body.incident_id, "user", str(getattr(body, "user_question", "")))
        await ai_service.save_turn(body.incident_id, "assistant", result.get("explanation", ""))

    return AnalysisResponse(**result)


@router.get("/analyze/{incident_id}", response_model=AnalysisResponse)
async def get_analysis(incident_id: str, current_user=Depends(get_current_user)):
    """Return cached analysis for an incident, or 404 if not yet analysed."""
    await _assert_incident_access(incident_id, str(current_user.id))
    cached = await ai_service.get_cached(incident_id)
    if not cached:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No analysis found for this incident")
    return AnalysisResponse(
        explanation=cached.get("explanation", ""),
        confidence=cached.get("confidence", 0),
        causes=cached.get("causes", []),
        steps=cached.get("steps", []),
    )


@router.get("/chat/{incident_id}", summary="Conversation history for an incident")
async def get_chat_history(incident_id: str, current_user=Depends(get_current_user)):
    """Return persisted chat turns (oldest first) so the UI can restore context."""
    history = await run_in_threadpool(read_workspace, "history", str(current_user.id), target=incident_id)
    if history is not None:
        return {"turns": ai_service.format_turns(history["items"], 50)}
    await _assert_incident_access(incident_id, str(current_user.id))
    return {"turns": await ai_service.get_history(incident_id, limit=50)}
