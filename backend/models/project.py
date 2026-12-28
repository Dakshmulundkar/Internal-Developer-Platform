"""Pydantic models for project resources."""

from typing import Any, Dict, Optional

from pydantic import BaseModel, ConfigDict, field_validator


class ProjectCreate(BaseModel):
    name: str
    description: Optional[str] = None
    repo_owner: Optional[str] = None
    repo_name: Optional[str] = None
    branch: str = "main"
    provider: str  # 'vercel' | 'netlify'
    vercel_project_id: Optional[str] = None
    netlify_site_id: Optional[str] = None
    # Microservice identification (security triage)
    service_name: Optional[str] = None
    service_repository_url: Optional[str] = None
    service_type: Optional[str] = None
    security_config: Optional[Dict[str, Any]] = None


class ProjectUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    repo_owner: Optional[str] = None
    repo_name: Optional[str] = None
    branch: Optional[str] = None
    provider: Optional[str] = None
    vercel_project_id: Optional[str] = None
    netlify_site_id: Optional[str] = None
    status: Optional[str] = None
    service_name: Optional[str] = None
    service_repository_url: Optional[str] = None
    service_type: Optional[str] = None
    security_config: Optional[Dict[str, Any]] = None


class ProjectResponse(BaseModel):
    archived_at: Optional[str] = None
    id: str
    name: str
    description: Optional[str] = None
    repo_owner: Optional[str] = None
    repo_name: Optional[str] = None
    branch: str = "main"
    provider: str
    environment: str = "production"
    render_service_ids: list[str] | None = None
    vercel_team_id: str | None = None
    status: str = "queued"
    owner_id: str
    vercel_project_id: Optional[str] = None
    netlify_site_id: Optional[str] = None
    service_name: Optional[str] = None
    service_repository_url: Optional[str] = None
    service_type: Optional[str] = None
    security_config: Optional[Dict[str, Any]] = None
    created_at: Optional[str] = None


class ArchiveVersion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    archived_at: str

    @field_validator("archived_at")
    @classmethod
    def check_timestamp(cls, value: str) -> str:
        from datetime import datetime
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            raise ValueError("Expected a timezone-aware archive timestamp")
        return parsed.isoformat()


class PermanentDelete(ArchiveVersion):
    name: str
