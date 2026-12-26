"""Pydantic models for deployment resources."""

import json
from typing import Optional

from pydantic import BaseModel, field_validator


class PipelineStage(BaseModel):
    name: str
    status: str
    durationMs: int = 0


class DeploymentResponse(BaseModel):
    id: str
    project_id: str
    version: Optional[str] = None
    status: Optional[str] = None
    commit_hash: Optional[str] = None
    commit_message: Optional[str] = None
    branch: Optional[str] = None
    author: Optional[str] = None
    provider: Optional[str] = None
    url: Optional[str] = None
    error_message: Optional[str] = None
    created_at: Optional[str] = None
    stages: list[PipelineStage] | None = None

    @field_validator("stages", mode="before")
    @classmethod
    def public_stages(cls, rows):
        # Older installations store JSON text. Never expose nested logs or provider payloads.
        if isinstance(rows, str):
            try:
                rows = json.loads(rows)
            except ValueError:
                return None
        if not isinstance(rows, list):
            return None
        stages = []
        for row in rows:
            if not isinstance(row, dict) or not isinstance(row.get("name"), str):
                continue
            try:
                duration = max(0, int(row.get("durationMs", row.get("duration_ms", 0))))
            except (ValueError, TypeError, OverflowError):
                duration = 0
            status = row.get("status")
            stages.append(PipelineStage(name=row["name"], durationMs=duration,
                                        status=status if isinstance(status, str) else "pending"))
        return stages
