import re
import uuid
from datetime import timedelta
from typing import Optional

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from lib.auth import COOKIE, SECRET, clear_session, current_user, hash_password, is_https, require_roles, set_session, verify_password
from lib.db import db
from models.common import now_utc
from models.user import ChangePasswordIn, LoginActivityPage, LoginAttempt, LoginIn, User

router = APIRouter(prefix="/auth", tags=["auth"])

# Brute-force guard kept in the database (survives restarts / redeploys, shared by every worker):
# 10 failed attempts on one account, or 30 from one IP, within 15 minutes → locked for the rest of that window.
MAX_FAILS_USER, MAX_FAILS_IP, WINDOW = 10, 30, timedelta(minutes=15)


def client_ip(request: Request) -> str:
    return (request.headers.get("x-forwarded-for") or "").split(",")[0].strip() or (request.client.host if request.client else "")


async def _log_attempt(username: str, request: Request, ok: bool, reason: str, user: Optional[dict] = None) -> None:
    await db.login_attempts.insert_one(LoginAttempt(id=str(uuid.uuid4()), username=username, user_id=(user or {}).get("id"), full_name=(user or {}).get("full_name"),
                                                    role=(user or {}).get("role"), ok=ok, reason=reason, ip=client_ip(request),
                                                    user_agent=(request.headers.get("user-agent") or "")[:300], at=now_utc()).model_dump())


@router.post("/login", response_model=User)
async def login(body: LoginIn, response: Response, request: Request):
    uname, ip, since = body.username.strip().lower(), client_ip(request), now_utc() - WINDOW
    if await db.login_attempts.count_documents({"username": uname, "ok": False, "at": {"$gte": since}}) >= MAX_FAILS_USER \
            or (ip and await db.login_attempts.count_documents({"ip": ip, "ok": False, "at": {"$gte": since}}) >= MAX_FAILS_IP):
        await _log_attempt(uname, request, False, "locked")
        raise HTTPException(status_code=429, detail="Too many failed attempts — try again in 15 minutes")
    doc = await db.users.find_one({"username": uname}, {"_id": 0})
    if not doc or not verify_password(body.password, doc.get("password_hash", "")):
        await _log_attempt(uname, request, False, "wrong_password" if doc else "unknown_user", doc)
        raise HTTPException(status_code=401, detail="Invalid username or password")
    if not doc.get("active", True):
        await _log_attempt(uname, request, False, "deactivated", doc)
        raise HTTPException(status_code=403, detail="Account is deactivated. Contact your admin.")
    await _log_attempt(uname, request, True, "success", doc)
    set_session(response, doc["id"], secure=is_https(request), ver=int(doc.get("session_epoch") or 0))
    return User(**doc)


@router.post("/logout")
async def logout(request: Request, response: Response):
    """Ends the session immediately on every device (the old cookie stops working at once, not after 15 minutes)."""
    try:
        payload = jwt.decode(request.cookies.get(COOKIE) or "", SECRET, algorithms=["HS256"])
        ver = int(payload.get("ver") or 0)
        cur = {"$in": [0, None]} if ver == 0 else ver  # only a still-valid session can end the others (an old cookie cannot log anyone out)
        await db.users.update_one({"id": payload.get("sub"), "session_epoch": cur}, {"$inc": {"session_epoch": 1}})
    except jwt.PyJWTError:
        pass
    clear_session(response, secure=is_https(request))
    return {"ok": True}


@router.get("/activity", response_model=LoginActivityPage)
async def login_activity(user: Optional[str] = None, status: Optional[str] = None, page: int = 1, size: int = 50,
                         _: User = Depends(require_roles("admin"))):
    """Admin: recent sign-ins and failed attempts (time, IP, device)."""
    q: dict = {}
    if user:
        q["username"] = user.strip().lower()
    if status == "success":
        q["ok"] = True
    elif status == "failed":
        q["ok"] = False
    size, page = min(max(size, 10), 200), max(page, 1)
    total = await db.login_attempts.count_documents(q)
    docs = await db.login_attempts.find(q, {"_id": 0}).sort("at", -1).skip((page - 1) * size).limit(size).to_list(size)
    since = now_utc() - timedelta(hours=24)
    return LoginActivityPage(items=[LoginAttempt(**d) for d in docs], total=total, page=page, size=size,
                             failed_24h=await db.login_attempts.count_documents({**q, "ok": False, "at": {"$gte": since}}),
                             success_24h=await db.login_attempts.count_documents({**q, "ok": True, "at": {"$gte": since}}))


@router.post("/ping")
async def ping(_: User = Depends(current_user)):
    """Called by the browser while the user is active (mouse/keys) — the middleware slides the 15-minute session."""
    return {"ok": True}


@router.get("/me", response_model=User)
async def me(user: User = Depends(current_user)):
    return user


@router.post("/change-password", response_model=User)
async def change_password(body: ChangePasswordIn, request: Request, response: Response, user: User = Depends(current_user)):
    doc = await db.users.find_one({"id": user.id}, {"_id": 0, "password_hash": 1})
    if not doc or not verify_password(body.current_password, doc.get("password_hash", "")):
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    if body.new_password == body.current_password:
        raise HTTPException(status_code=400, detail="New password must be different from the current one")
    if not (re.search(r"[A-Za-z]", body.new_password) and re.search(r"\d", body.new_password)):
        raise HTTPException(status_code=400, detail="Password must contain at least one letter and one number")
    await db.users.update_one({"id": user.id}, {"$set": {"password_hash": hash_password(body.new_password), "must_change_password": False}, "$inc": {"session_epoch": 1}})
    fresh = await db.users.find_one({"id": user.id}, {"_id": 0, "session_epoch": 1})
    set_session(response, user.id, secure=is_https(request), ver=int((fresh or {}).get("session_epoch") or 0))  # this device stays signed in; every other session ends
    return User(**{**user.model_dump(), "must_change_password": False})
