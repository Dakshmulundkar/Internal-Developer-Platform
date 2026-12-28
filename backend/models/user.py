"""Pydantic models for authentication and user data."""

from pydantic import BaseModel, EmailStr, Field


class EmailRequest(BaseModel):
    email: EmailStr


class EmailCode(EmailRequest):
    code: str = Field(pattern=r"^[0-9]{6,10}$")


class PasswordReset(EmailCode):
    password: str = Field(min_length=6, max_length=128)


class RegisterRequest(BaseModel):
    """Request body for POST /auth/register."""

    email: EmailStr
    password: str
    name: str


class LoginRequest(BaseModel):
    """Request body for POST /auth/login."""

    email: EmailStr
    password: str


class RefreshRequest(BaseModel):
    """Request body for POST /auth/refresh."""

    refresh_token: str


class GithubLoginRequest(BaseModel):
    """Request body for POST /auth/github."""

    token: str  # GitHub Personal Access Token


class UserResponse(BaseModel):
    """Public user representation returned by auth endpoints."""

    id: str
    email: str
    name: str
    role: str = "member"
