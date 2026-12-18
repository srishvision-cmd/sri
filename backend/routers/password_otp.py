"""Forgot password by SMS OTP (Twilio Verify, REST) + mobile number capture for users who have none.
Admin can still reset any password without OTP (Users & Access → Reset password, existing temp-password flow)."""
import os
import re
from datetime import timedelta
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from lib.auth import current_user, hash_password
from lib.db import db
from models.common import now_utc
from models.user import User

router = APIRouter(prefix="/auth", tags=["auth-otp"])
VERIFY = "https://verify.twilio.com/v2/Services/{sid}/{path}"
GENERIC = ("If this account exists and has a verified mobile number, an OTP has been sent by SMS. "
           "No SMS within 2 minutes? Ask Admin to reset your password.")
IP_LIMIT, GLOBAL_LIMIT = 10, 60  # OTP requests per IP per 15 min · OTP SMS sent per hour (all users)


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
    code: Optional[str] = Field(None, max_length=10)  # OTP sent to this number (required when SMS OTP is set up)


class MobileOtpOut(BaseModel):
    otp_required: bool
    message: str


def _e164(mobile: str) -> Optional[str]:
    d = re.sub(r"\D", "", mobile or "")
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    if len(d) == 11 and d.startswith("0"):
        d = d[1:]
    return f"+91{d}" if re.fullmatch(r"[6-9]\d{9}", d) else None


def _sms_ready() -> bool:
    return all(os.environ.get(k, "").strip() for k in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_VERIFY_SERVICE"))


def _ip(request: Request) -> str:
    return (request.headers.get("x-forwarded-for") or "").split(",")[0].strip() or (request.client.host if request.client else "?")


async def _throttle(ip: str) -> None:
    """Same limits for every username, so a 429 reveals nothing about accounts."""
    now = now_utc()
    if await db.otp_log.count_documents({"kind": "attempt", "ip": ip, "at": {"$gte": (now - timedelta(minutes=15)).isoformat()}}) >= IP_LIMIT:
        raise HTTPException(status_code=429, detail="Too many OTP requests — wait 15 minutes or ask Admin")
    if await db.otp_log.count_documents({"kind": {"$in": ["send", "mobile_send"]}, "at": {"$gte": (now - timedelta(hours=1)).isoformat()}}) >= GLOBAL_LIMIT:
        raise HTTPException(status_code=429, detail="OTP service is busy — try again later or ask Admin")
    await db.otp_log.insert_one({"kind": "attempt", "ip": ip, "at": now.isoformat()})


def _reset_mobile(u: dict) -> Optional[str]:
    """Mobile usable for the reset OTP: Admin-set (no flag) or self-added and OTP-verified."""
    return _e164(u.get("mobile") or "") if u.get("mobile_verified") is not False else None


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
async def forgot_send(body: ForgotIn, request: Request):
    """One identical reply for every username (exists or not, mobile or not, throttled or not) — no account or number hints."""
    _cfg()
    await _throttle(_ip(request))
    u = await _find(body.username)
    to = _reset_mobile(u) if u else None
    if to:
        since = (now_utc() - timedelta(minutes=15)).isoformat()
        if await db.otp_log.count_documents({"user_id": u["id"], "kind": "send", "at": {"$gte": since}}) < 3:
            try:
                await _twilio("Verifications", {"To": to, "Channel": "sms"})
                await db.otp_log.insert_one({"user_id": u["id"], "kind": "send", "at": now_utc().isoformat()})
            except HTTPException:
                pass  # same reply either way
    return ForgotOut(sent=True, message=GENERIC)


@router.post("/forgot/reset")
async def forgot_reset(body: ResetIn):
    if not (re.search(r"[A-Za-z]", body.new_password) and re.search(r"\d", body.new_password)):
        raise HTTPException(status_code=400, detail="Password must contain at least one letter and one number")
    u = await _find(body.username)
    to = _reset_mobile(u) if u else None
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


@router.post("/me/mobile/send-otp", response_model=MobileOtpOut)
async def mobile_send_otp(body: MobileIn, request: Request, user: User = Depends(current_user)):
    """Step 1 of adding a mobile: SMS an OTP to the new number (proves the user holds it)."""
    to = _e164(body.mobile)
    if not to:
        raise HTTPException(status_code=400, detail="Enter a valid 10-digit Indian mobile number")
    if user.mobile and _e164(user.mobile):
        raise HTTPException(status_code=409, detail="Your mobile number is already saved — ask Admin to change it")
    if not _sms_ready():
        return MobileOtpOut(otp_required=False, message="SMS OTP is not set up yet — the number is saved unverified (Admin can confirm it)")
    await _throttle(_ip(request))
    since = (now_utc() - timedelta(minutes=15)).isoformat()
    if await db.otp_log.count_documents({"user_id": user.id, "kind": "mobile_send", "at": {"$gte": since}}) >= 3:
        raise HTTPException(status_code=429, detail="Too many OTP requests — wait 15 minutes")
    await _twilio("Verifications", {"To": to, "Channel": "sms"})
    await db.otp_log.insert_one({"user_id": user.id, "kind": "mobile_send", "at": now_utc().isoformat()})
    return MobileOtpOut(otp_required=True, message=f"OTP sent to {body.mobile.strip()}")


@router.put("/me/mobile", response_model=User)
async def set_my_mobile(body: MobileIn, user: User = Depends(current_user)):
    """Step 2: save the number once its OTP is approved. Without SMS set up it is saved unverified and is NOT used for password reset."""
    to = _e164(body.mobile)
    if not to:
        raise HTTPException(status_code=400, detail="Enter a valid 10-digit Indian mobile number")
    if user.mobile and _e164(user.mobile):
        raise HTTPException(status_code=409, detail="Your mobile number is already saved — ask Admin to change it")
    verified = False
    if _sms_ready():
        if not body.code:
            raise HTTPException(status_code=400, detail="Enter the OTP sent to this number")
        since = (now_utc() - timedelta(minutes=15)).isoformat()
        if await db.otp_log.count_documents({"user_id": user.id, "kind": "mobile_fail", "at": {"$gte": since}}) >= 5:
            raise HTTPException(status_code=429, detail="Too many wrong OTPs — try again in 15 minutes")
        res = await _twilio("VerificationCheck", {"To": to, "Code": body.code.strip()})
        if res.get("status") != "approved":
            await db.otp_log.insert_one({"user_id": user.id, "kind": "mobile_fail", "at": now_utc().isoformat()})
            raise HTTPException(status_code=400, detail="Invalid or expired OTP")
        verified = True
    await db.users.update_one({"id": user.id}, {"$set": {"mobile": to[3:], "mobile_verified": verified}})
    return User(**{**user.model_dump(), "mobile": to[3:]})
