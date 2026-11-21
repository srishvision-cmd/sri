"""Forgot password by SMS OTP (Twilio Verify, REST) + mobile number capture for users who have none.
Admin can still reset any password without OTP (Users & Access → Reset password, existing temp-password flow)."""
import os
import re
from datetime import timedelta
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from lib.auth import current_user, hash_password
from lib.db import db
from models.common import now_utc
from models.user import User

router = APIRouter(prefix="/auth", tags=["auth-otp"])
VERIFY = "https://verify.twilio.com/v2/Services/{sid}/{path}"
GENERIC = "If the account exists and has a mobile number, an OTP has been sent"


class ForgotIn(BaseModel):
    username: str = Field(min_length=2, max_length=80)


class ForgotOut(BaseModel):
    sent: bool
    message: str
    mobile_hint: Optional[str] = None


class ResetIn(BaseModel):
    username: str = Field(min_length=2, max_length=80)
    code: str = Field(min_length=4, max_length=10)
    new_password: str = Field(min_length=8, max_length=128)


class MobileIn(BaseModel):
    mobile: str


def _e164(mobile: str) -> Optional[str]:
    d = re.sub(r"\D", "", mobile or "")
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    if len(d) == 11 and d.startswith("0"):
        d = d[1:]
    return f"+91{d}" if re.fullmatch(r"[6-9]\d{9}", d) else None


def _cfg() -> tuple[str, str, str]:
    sid, tok, svc = (os.environ.get(k, "").strip() for k in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_VERIFY_SERVICE"))
    if not (sid and tok and svc):
        raise HTTPException(status_code=503, detail="SMS OTP is not set up yet — please ask Admin to reset your password")
    return sid, tok, svc


async def _twilio(path: str, data: dict) -> dict:
    sid, tok, svc = _cfg()
    async with httpx.AsyncClient(timeout=20) as c:
        r = await c.post(VERIFY.format(sid=svc, path=path), data=data, auth=(sid, tok))
    if r.status_code >= 400:
        raise HTTPException(status_code=502, detail="Could not send / check the OTP right now — try again or ask Admin to reset your password")
    return r.json()


async def _find(username: str) -> Optional[dict]:
    u = username.strip()
    return await db.users.find_one({"$or": [{"username": u}, {"username": u.lower()}, {"email": u.lower()}], "active": {"$ne": False}}, {"_id": 0})


@router.post("/forgot/send", response_model=ForgotOut)
async def forgot_send(body: ForgotIn):
    _cfg()
    u = await _find(body.username)
    if not u:
        return ForgotOut(sent=False, message=GENERIC)
    to = _e164(u.get("mobile") or "")
    if not to:
        return ForgotOut(sent=False, message="No mobile number is saved on this account — please ask Admin to reset your password")
    since = (now_utc() - timedelta(minutes=15)).isoformat()
    if await db.otp_log.count_documents({"user_id": u["id"], "kind": "send", "at": {"$gte": since}}) >= 3:
        raise HTTPException(status_code=429, detail="Too many OTP requests — wait 15 minutes or ask Admin")
    await _twilio("Verifications", {"To": to, "Channel": "sms"})
    await db.otp_log.insert_one({"user_id": u["id"], "kind": "send", "at": now_utc().isoformat()})
    return ForgotOut(sent=True, message="OTP sent by SMS", mobile_hint=f"******{to[-4:]}")


@router.post("/forgot/reset")
async def forgot_reset(body: ResetIn):
    if not (re.search(r"[A-Za-z]", body.new_password) and re.search(r"\d", body.new_password)):
        raise HTTPException(status_code=400, detail="Password must contain at least one letter and one number")
    u = await _find(body.username)
    to = _e164((u or {}).get("mobile") or "")
    if not u or not to:
        raise HTTPException(status_code=400, detail="Invalid or expired OTP")
    since = (now_utc() - timedelta(minutes=15)).isoformat()
    if await db.otp_log.count_documents({"user_id": u["id"], "kind": "fail", "at": {"$gte": since}}) >= 5:
        raise HTTPException(status_code=429, detail="Too many wrong OTPs — request a new OTP later or ask Admin")
    res = await _twilio("VerificationCheck", {"To": to, "Code": body.code.strip()})
    if res.get("status") != "approved":
        await db.otp_log.insert_one({"user_id": u["id"], "kind": "fail", "at": now_utc().isoformat()})
        raise HTTPException(status_code=400, detail="Invalid or expired OTP")
    await db.users.update_one({"id": u["id"]}, {"$set": {"password_hash": hash_password(body.new_password), "must_change_password": False}, "$inc": {"session_epoch": 1}})
    await db.otp_log.insert_one({"user_id": u["id"], "kind": "reset", "at": now_utc().isoformat()})
    return {"ok": True, "message": "Password changed — sign in with the new password"}


@router.put("/me/mobile", response_model=User)
async def set_my_mobile(body: MobileIn, user: User = Depends(current_user)):
    """Users without a mobile number must add one (needed for the forgot-password OTP)."""
    to = _e164(body.mobile)
    if not to:
        raise HTTPException(status_code=400, detail="Enter a valid 10-digit Indian mobile number")
    if user.mobile and _e164(user.mobile):
        raise HTTPException(status_code=409, detail="Your mobile number is already saved — ask Admin to change it")
    await db.users.update_one({"id": user.id}, {"$set": {"mobile": to[3:]}})
    return User(**{**user.model_dump(), "mobile": to[3:]})
