"""Optional service-only SQL reads. Preserve the original scoped routes on older schemas."""
import logging
from uuid import UUID

from database import get_supabase

logger = logging.getLogger(__name__)


def read_workspace(name: str, actor: str, *, version: int = 1, **params) -> dict | None:
    """Use the shared PostgREST pool. The pinned SDK sends RPC args in GET bodies."""
    try:
        UUID(actor)
        if "target" in params:
            UUID(params["target"])
    except (TypeError, ValueError, AttributeError):
        return None
    try:
        response = get_supabase().postgrest.session.get(
            f"/rpc/aether_{name}_v{version}", params={"actor": actor, **params}
        )
        response.raise_for_status()
        data = response.json()
        # A missing or inaccessible entity returns null. Reuse the original
        # authorization checks and HTTP errors in that case.
        if isinstance(data, dict) and (name == "dashboard" or isinstance(data.get("items"), list)):
            return data
    except Exception as exc:
        logger.warning("Optional %s read unavailable (%s)", name, type(exc).__name__)
    return None
