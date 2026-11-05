"""Password hashing, JWT session cookie, and role dependencies."""

import hashlib
from contextvars import ContextVar
from typing import Optional
import hmac
import os
import secrets
import string
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import Depends, HTTPException, Request, Response

from lib.db import db
from models.user import User

COOKIE = "mis_session"
SECRET = os.environ["JWT_SECRET"]  # fail fast — never fall back to a public default
SESSION_MINUTES = 15  # idle timeout: every real request slides it; background polling does not
_ITER = 120_000


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _ITER)
    return f"{salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, dk_hex = stored.split("$")
    except (ValueError, AttributeError):
        return False
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt_hex), _ITER)
    return hmac.compare_digest(dk.hex(), dk_hex)


def generate_password(length: int = 10) -> str:
    alphabet = string.ascii_letters + string.digits
    core = "".join(secrets.choice(alphabet) for _ in range(length - 2))
    return core + secrets.choice("@#$%") + secrets.choice(string.digits)


def is_https(request: Request) -> bool:
    """Behind the ingress the app sees http — trust X-Forwarded-Proto so the cookie gets Secure on the real https site."""
    return (request.headers.get("x-forwarded-proto") or request.url.scheme).split(",")[0].strip() == "https"


def set_session(response: Response, user_id: str, secure: bool = False, ver: int = 0) -> None:
    """ver = the user's session_epoch — bumping it (logout / password change / admin reset) ends every existing session at once."""
    token = jwt.encode(
        {"sub": user_id, "ver": ver, "iat": datetime.now(timezone.utc), "exp": datetime.now(timezone.utc) + timedelta(minutes=SESSION_MINUTES)},
        SECRET,
        algorithm="HS256",
    )
    response.set_cookie(COOKIE, token, httponly=True, samesite="lax", secure=secure, max_age=SESSION_MINUTES * 60, path="/")


NO_RENEW_PATHS = ("/api/otp/messages", "/api/auth/me")  # polled automatically — must not keep an idle session alive


def renew_session(request: Request, response: Response) -> None:
    """Sliding idle timeout: re-issue the cookie (at most once a minute) on real user requests."""
    token = request.cookies.get(COOKIE)
    if not token or request.url.path.startswith(NO_RENEW_PATHS) or response.status_code >= 400 or "set-cookie" in response.headers:
        return
    try:
        payload = jwt.decode(token, SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        return
    if datetime.now(timezone.utc).timestamp() - float(payload.get("iat") or 0) > 60:
        set_session(response, payload["sub"], secure=is_https(request), ver=int(payload.get("ver") or 0))


def clear_session(response: Response, secure: bool = False) -> None:
    response.delete_cookie(COOKIE, path="/", secure=secure, httponly=True, samesite="lax")


# Role of the user behind the current request — Policy JSON responses redact broker data for agents.
VIEWER_ROLE: ContextVar[Optional[str]] = ContextVar("viewer_role", default=None)


async def current_user(request: Request) -> User:
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    try:
        payload = jwt.decode(token, SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Session expired")
    doc = await db.users.find_one({"id": payload.get("sub")}, {"_id": 0, "password_hash": 0})
    if not doc or not doc.get("active", True):
        raise HTTPException(status_code=401, detail="Account inactive")
    if int(doc.get("session_epoch") or 0) != int(payload.get("ver") or 0):
        raise HTTPException(status_code=401, detail="Session ended — please sign in again")
    user = User(**doc)
    if user.role == "accounts" and not _accounts_may(user, request.url.path):
        raise HTTPException(status_code=403, detail="Not permitted for your role")
    VIEWER_ROLE.set(user.role)
    return user


# Accounts users may reach ONLY these API areas (everything else → 403, whatever the endpoint's own role check says).
ACCOUNTS_OPEN = ("/api/auth/", "/api/cheques", "/api/agents", "/api/brokers", "/api/agent-groups", "/api/month-extension/banner")
ACCOUNTS_RIGHTS = {"partner_statements": ("can_partner_statements", "/api/partner-statements"), "offsets": ("can_partner_statements", "/api/commission-offsets"), "recon": ("can_premium_recon", "/api/recon/")}


def has_access(user: User, feature: str) -> bool:
    """Admin always; Accounts only with the right Admin gave them; every other role never."""
    return user.role == "admin" or (user.role == "accounts" and bool(getattr(user, ACCOUNTS_RIGHTS[feature][0])))


def _accounts_may(user: User, path: str) -> bool:
    if path.startswith(ACCOUNTS_OPEN):
        return True
    return any(path.startswith(prefix) and has_access(user, f) for f, (_, prefix) in ACCOUNTS_RIGHTS.items())


def require_access(feature: str):
    async def dep(user: User = Depends(current_user)) -> User:
        if not has_access(user, feature):
            raise HTTPException(status_code=403, detail="Not permitted for your role")
        return user

    return dep


def require_roles(*roles: str):
    async def dep(user: User = Depends(current_user)) -> User:
        if user.role not in roles:
            raise HTTPException(status_code=403, detail="Not permitted for your role")
        return user

    return dep
