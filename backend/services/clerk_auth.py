"""Verify Clerk email sessions and bind them to isolated Supabase user IDs."""
import base64
from functools import lru_cache
import os
import re
import time
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, uuid5

from fastapi import HTTPException
from gotrue.errors import AuthApiError
import httpx
import jwt

from config import settings
from database import supabase


def publishable_key() -> str | None:
    key = settings.CLERK_PUBLISHABLE_KEY.strip()
    if not key or not settings.CLERK_SECRET_KEY:
        return None
    local = (not os.getenv("RENDER") and settings.ENVIRONMENT != "production"
             and urlsplit(settings.APP_FRONTEND_URL).hostname in {"localhost", "127.0.0.1", "::1"})
    if not local and (not settings.CLERK_EMAIL_ENABLED or not key.startswith("pk_live_")):
        return None
    if not ((key.startswith("pk_live_") and settings.CLERK_SECRET_KEY.startswith("sk_live_"))
            or (key.startswith("pk_test_") and settings.CLERK_SECRET_KEY.startswith("sk_test_"))):
        raise HTTPException(503, "Email sign-in is not configured correctly.")
    return key


def _issuer() -> str:
    key = publishable_key()
    if not key:
        raise HTTPException(503, "Clerk email sign-in is unavailable.")
    try:
        encoded = key.split("_", 2)[2]
        host = base64.b64decode(encoded + "==").decode("ascii").removesuffix("$")
        if not re.fullmatch(r"[a-zA-Z0-9.-]+", host):
            raise ValueError()
        return "https://" + host
    except ValueError as exc:
        raise HTTPException(503, "Invalid email provider configuration.") from exc


def is_clerk_token(token: str) -> bool:
    # This only selects a verifier. No unverified claims grant access.
    try:
        if not publishable_key():
            return False
        return jwt.decode(token, options={"verify_signature": False}).get("iss") == _issuer()
    except (jwt.PyJWTError, HTTPException):
        return False


@lru_cache(maxsize=2)
def _keys(issuer: str):
    return jwt.PyJWKClient(issuer + "/.well-known/jwks.json", timeout=5)


def _claims(token: str) -> dict:
    issuer = _issuer()
    try:
        key = _keys(issuer).get_signing_key_from_jwt(token)
        # Allow a small difference between provider and application clocks at
        # issuance. Keep expiry strict and independently check session status.
        data = jwt.decode(token, key.key, algorithms=["RS256"], issuer=issuer, leeway=30,
                          options={"require": ["exp", "iat", "nbf", "azp", "sid", "sub"]})
        if (data["exp"] <= time.time()
                or data["azp"] != settings.APP_FRONTEND_URL.rstrip("/")
                or data.get("sts") == "pending"
                or not re.fullmatch(r"sess_[a-zA-Z0-9]+", data["sid"])
                or not re.fullmatch(r"user_[a-zA-Z0-9]+", data["sub"])):
            raise ValueError()
        return data
    except (jwt.PyJWTError, ValueError, TypeError) as exc:
        raise HTTPException(401, "Invalid or expired email session.") from exc


def _request(method: str, path: str) -> dict:
    try:
        res = httpx.request(method, "https://api.clerk.com/v1/" + path,
                            headers={"Authorization": "Bearer " + settings.CLERK_SECRET_KEY},
                            timeout=8)
        if res.status_code == 404:
            raise HTTPException(401, "Email session not found.")
        return res.raise_for_status().json()
    except httpx.HTTPError as exc:
        raise HTTPException(503, "Email sign-in is temporarily unavailable.") from exc


def revoke(token: str) -> None:
    claims = _claims(token)
    _request("POST", f"sessions/{claims['sid']}/revoke")


def identity(token: str, *, provision: bool = False):
    claims = _claims(token)
    sub = claims["sub"]
    session = _request("GET", f"sessions/{claims['sid']}")
    if session.get("status") != "active" or session.get("user_id") != sub:
        raise HTTPException(401, "This email session is no longer active.")

    # Use the immutable issuer and subject, never email or client metadata, as
    # the identity. Existing accounts with matching addresses must sign in separately.
    binding = f"{claims['iss']}/{sub}"
    uid = str(uuid5(NAMESPACE_URL, binding))
    admin = supabase.auth.admin
    try:
        user = admin.get_user_by_id(uid).user
    except AuthApiError as exc:
        if exc.status != 404:
            raise HTTPException(503, "Could not load account.") from exc
        if not provision:
            raise HTTPException(401, "Please sign in again.") from exc
        user = _create_identity(admin, uid, binding, sub)
    if not user or str(user.id) != uid or (user.app_metadata or {}).get("clerk_identity") != binding:
        raise HTTPException(403, "This account is not linked to this sign-in.")
    return user


def _create_identity(admin, uid: str, binding: str, sub: str):
    profile = _request("GET", f"users/{sub}")
    email = next((item.get("email_address") for item in profile.get("email_addresses", [])
                  if item.get("id") == profile.get("primary_email_address_id")
                  and (item.get("verification") or {}).get("status") == "verified"), None)
    if not email or not profile.get("password_enabled") or profile.get("banned") or profile.get("locked"):
        raise HTTPException(403, "Verify your email and sign in with your password.")
    name = " ".join(filter(None, [profile.get("first_name"), profile.get("last_name")]))
    display = (profile.get("unsafe_metadata") or {}).get("name")
    if isinstance(display, str) and display.strip():
        name = display.strip()[:100]
    try:
        return admin.create_user({
            "id": uid, "email": email, "email_confirm": True,
            "user_metadata": {"name": name or email.split("@")[0]},
            "app_metadata": {"clerk_identity": binding},
        }).user
    except AuthApiError as exc:
        if exc.code in {"user_already_exists", "email_exists"} or exc.status == 422:
            raise HTTPException(409, "This email already has an account. Use your original sign-in method.") from exc
        raise HTTPException(503, "Could not finish email sign-in.") from exc
