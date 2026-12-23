"""Optional pagination for existing newest-first list endpoints."""

from typing import Annotated

from fastapi import Query

PageLimit = Annotated[int | None, Query(ge=1, le=1000)]
PageOffset = Annotated[int, Query(ge=0)]


def paginate(query, limit: int | None, offset: int):
    # Full lists and pages must agree when an index scan and a sort would
    # otherwise return events with identical timestamps in different orders.
    query = query.order("id")
    if limit is None and not offset:
        return query
    if limit is None:
        return query.offset(offset)
    return query.range(offset, offset + limit - 1)
