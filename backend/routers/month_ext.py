"""Month Extension: policies ISSUED in the accounting month (full month) and UPLOADED after month-end up to the admin deadline
can be approved into that month's MIS / commission cycle. Both checks must pass. Applies to every partner and back-office upload.
Approval only sets policies.mis_at / mis_month — created_at (upload time), fields.start_date (issue date), premium and commission stay untouched."""
import calendar
from datetime import date, datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

import hmac
import logging
import os

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request

from lib.auth import current_user, require_roles
from lib.db import db
from models.common import now_utc
from models.month_ext import (ManualMoveIn, MonthExtActionIn, MonthExtActionOut, MonthExtAudit, MonthExtBanner, MonthExtConfig, MonthExtConfigIn, MonthExtInfo,
                              MonthExtOverview, MonthExtRow, MonthExtStats)
from models.user import User

router = APIRouter(prefix="/month-extension", tags=["month-extension"])
admin_only = require_roles("admin")
IST = ZoneInfo("Asia/Kolkata")
KEY = "month_extension"
LIVE = {"is_deleted": {"$ne": True}, "status": {"$nin": ["duplicate", "failed"]}}


def month_bounds(m: str) -> tuple[date, date]:
    y, mo = int(m[:4]), int(m[5:7])
    return date(y, mo, 1), date(y, mo, calendar.monthrange(y, mo)[1])


def window(cfg: MonthExtConfig) -> tuple[datetime, datetime]:
    """Upload window: from 00:00 IST on the day after month-end until the deadline (inclusive, to the minute)."""
    _, last = month_bounds(cfg.accounting_month)
    start = datetime.combine(last + timedelta(days=1), datetime.min.time(), IST)
    end = datetime.fromisoformat(cfg.deadline).replace(tzinfo=IST) + timedelta(seconds=59)
    return start, end


def mis_instant(m: str) -> datetime:
    """Last second of the accounting month in IST — every month / period report (UTC or IST bounds) puts it in that month."""
    _, last = month_bounds(m)
    return datetime.combine(last, datetime.max.time().replace(microsecond=0), IST).astimezone(ZoneInfo("UTC"))


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=ZoneInfo("UTC"))


async def get_config() -> Optional[MonthExtConfig]:
    d = await db.app_settings.find_one({"key": KEY}, {"_id": 0})
    return MonthExtConfig(**d["value"]) if d and d.get("value") else None


def issue_of(fields: dict) -> tuple[Optional[str], Optional[str]]:
    """Policy issued date when the policy has one; otherwise the risk start date."""
    if fields.get("issue_date"):
        return fields["issue_date"], "Policy issued date"
    if fields.get("start_date"):
        return fields["start_date"], "Risk start date"
    return None, None


def classify(issue: Optional[str], m: str) -> str:
    if not issue:
        return "needs_verification"
    try:
        f, t = month_bounds(m)
        return "pending" if f <= date.fromisoformat(issue[:10]) <= t else "not_eligible"
    except ValueError:
        return "needs_verification"


async def evaluate(policy_id: str) -> None:
    """Called once the policy's fields are known (OCR done / manual edit). Idempotent; approved / rejected decisions are never touched."""
    cfg = await get_config()
    if not cfg or not cfg.active:
        return
    d = await db.policies.find_one({"id": policy_id, **LIVE}, {"_id": 0, "created_at": 1, "fields.start_date": 1, "fields.issue_date": 1, "month_ext": 1})
    if not d:
        return
    up = _aware(d["created_at"])
    start, end = window(cfg)
    old = d.get("month_ext") or {}
    if not (start <= up <= end) or (old.get("accounting_month") == cfg.accounting_month and old.get("status") in ("approved", "rejected")):
        return
    issue, src = issue_of(d.get("fields") or {})
    info = MonthExtInfo(accounting_month=cfg.accounting_month, issue_date=issue, issue_source=src, uploaded_at=up, original_month=up.astimezone(IST).strftime("%Y-%m"),
                        status=classify(issue, cfg.accounting_month), history=old.get("history") or [])
    await db.policies.update_one({"id": policy_id, "month_ext.status": {"$nin": ["approved", "rejected"]}}, {"$set": {"month_ext": info.model_dump()}})


@router.get("", response_model=MonthExtOverview)
async def overview(_: User = Depends(admin_only)):
    cfg = await get_config()
    if not cfg:
        return MonthExtOverview()
    start, end = window(cfg)
    f, t = month_bounds(cfg.accounting_month)
    uploaded = await db.policies.count_documents({**LIVE, "created_at": {"$gte": start, "$lte": end}})
    docs = await db.policies.find({**LIVE, "month_ext.accounting_month": cfg.accounting_month},
                                  {"_id": 0, "id": 1, "fields.policy_number": 1, "fields.vehicle_reg_no": 1, "agent_name": 1, "agent_code": 1,
                                   "month_ext": 1, "mis_month": 1, "commission_statement_id": 1}).sort("created_at", -1).to_list(5000)
    rows = [MonthExtRow(policy_id=d["id"], policy_number=d["fields"].get("policy_number"), vehicle_reg_no=d["fields"].get("vehicle_reg_no"),
                        agent_name=d.get("agent_name"), agent_code=d.get("agent_code"), issue_date=d["month_ext"].get("issue_date"),
                        uploaded_at=d["month_ext"]["uploaded_at"], mis_month=d.get("mis_month"), in_statement=bool(d.get("commission_statement_id")),
                        ext=MonthExtInfo(**d["month_ext"])) for d in docs]
    st = MonthExtStats(uploaded=uploaded)
    for r in rows:
        setattr(st, r.ext.status, getattr(st, r.ext.status) + 1)
    now = now_utc()
    return MonthExtOverview(config=cfg, window_open=cfg.active and start <= now <= end, issue_from=f.isoformat(), issue_to=t.isoformat(), stats=st, rows=rows)


@router.get("/banner", response_model=MonthExtBanner)
async def banner(_: User = Depends(current_user)):
    cfg = await get_config()
    if not cfg or not cfg.active:
        return MonthExtBanner()
    start, end = window(cfg)
    if not (start <= now_utc() <= end):
        return MonthExtBanner()
    f, t = month_bounds(cfg.accounting_month)
    return MonthExtBanner(open=True, accounting_month=cfg.accounting_month, deadline=cfg.deadline, deadline_at=end, issue_from=f.isoformat(), issue_to=t.isoformat())


@router.put("/config", response_model=MonthExtConfig)
async def save_config(body: MonthExtConfigIn, user: User = Depends(admin_only)):
    cfg = MonthExtConfig(**body.model_dump(), updated_by_name=user.full_name, updated_at=now_utc())
    start, end = window(cfg)
    if end <= start:
        raise HTTPException(status_code=422, detail="Extension deadline must be after the end of the accounting month")
    if end > start + timedelta(days=31):
        raise HTTPException(status_code=422, detail="Extension deadline must be within the following month")
    await db.app_settings.update_one({"key": KEY}, {"$set": {"value": cfg.model_dump()}}, upsert=True)
    return cfg


@router.post("/recheck", response_model=MonthExtActionOut)
async def recheck(_: User = Depends(admin_only)):
    """Classify every upload already inside the window (e.g. uploads made before the extension was switched on)."""
    cfg = await get_config()
    if not cfg or not cfg.active:
        raise HTTPException(status_code=400, detail="Month Extension is not active")
    start, end = window(cfg)
    ids = [d["id"] async for d in db.policies.find({**LIVE, "created_at": {"$gte": start, "$lte": end}}, {"_id": 0, "id": 1})]
    for i in ids:
        await evaluate(i)
    return MonthExtActionOut(done=len(ids))


def _audit(user: User, action: str, reason: str) -> dict:
    return MonthExtAudit(action=action, by_name=user.full_name, at=now_utc(), reason=reason.strip()).model_dump()


@router.post("/approve", response_model=MonthExtActionOut)
async def approve(body: MonthExtActionIn, user: User = Depends(admin_only)):
    cfg = await get_config()
    if not cfg:
        raise HTTPException(status_code=400, detail="Month Extension is not configured")
    m, done, skipped = cfg.accounting_month, 0, []
    for pid in body.policy_ids:
        d = await db.policies.find_one({"id": pid, **LIVE}, {"_id": 0, "fields.start_date": 1, "fields.issue_date": 1, "fields.policy_number": 1, "month_ext": 1, "commission_statement_id": 1})
        ext = (d or {}).get("month_ext") or {}
        num = ((d or {}).get("fields") or {}).get("policy_number") or pid
        if not d or ext.get("accounting_month") != m or ext.get("status") not in ("pending", "needs_verification"):
            skipped.append(f"{num}: not pending for {m}")
            continue
        issue, src = issue_of(d["fields"])
        if classify(issue, m) != "pending":  # issue date must be inside the full accounting month
            skipped.append(f"{num}: policy issue date is not in {m}")
            continue
        if d.get("commission_statement_id"):  # already in a commission statement — never moved automatically
            skipped.append(f"{num}: already included in a commission statement")
            continue
        res = await db.policies.update_one(  # atomic: only one approval can win; one policy → one MIS month
            {"id": pid, "month_ext.status": {"$in": ["pending", "needs_verification"]}, "commission_statement_id": {"$in": [None]}},
            {"$set": {"mis_at": mis_instant(m), "mis_month": m, "month_ext.status": "approved", "month_ext.issue_date": issue, "month_ext.issue_source": src,
                      "month_ext.approved_month": m, "month_ext.approved_by_name": user.full_name, "month_ext.approved_at": now_utc(), "month_ext.reason": body.reason.strip()},
             "$push": {"month_ext.history": _audit(user, f"Approved for {m} MIS", body.reason)}})
        done += res.modified_count
    return MonthExtActionOut(done=done, skipped=skipped)


@router.post("/reject", response_model=MonthExtActionOut)
async def reject(body: MonthExtActionIn, user: User = Depends(admin_only)):
    """Keep the existing (upload-month) allocation."""
    res = await db.policies.update_many({"id": {"$in": body.policy_ids}, "month_ext.status": {"$in": ["pending", "needs_verification", "not_eligible"]}},
                                        {"$set": {"month_ext.status": "rejected", "month_ext.reason": body.reason.strip()},
                                         "$push": {"month_ext.history": _audit(user, "Rejected — stays in upload month", body.reason)}})
    return MonthExtActionOut(done=res.modified_count)


@router.post("/revoke", response_model=MonthExtActionOut)
async def revoke(body: MonthExtActionIn, user: User = Depends(admin_only)):
    """Correction: an approved allocation back to the upload month — only while the policy is not in a commission statement."""
    res = await db.policies.update_many({"id": {"$in": body.policy_ids}, "month_ext.status": "approved", "commission_statement_id": {"$in": [None]}},
                                        {"$set": {"mis_at": None, "mis_month": None, "month_ext.status": "pending", "month_ext.approved_month": None},
                                         "$push": {"month_ext.history": _audit(user, "Approval revoked — back to upload month", body.reason)}})
    return MonthExtActionOut(done=res.modified_count, skipped=[] if res.modified_count == len(body.policy_ids) else ["Some policies were not approved or are already in a commission statement"])


@router.post("/move-manual", response_model=MonthExtActionOut)
async def move_manual(body: ManualMoveIn, user: User = Depends(admin_only)):
    """Admin: move named policies into an accounting month (audited). Never touches a policy already in a commission statement."""
    m, done, skipped = body.month, 0, []
    for raw in dict.fromkeys(x.strip() for x in body.policy_numbers if x.strip()):
        docs = await db.policies.find({**LIVE, "fields.policy_number": raw}, {"_id": 0, "id": 1, "mis_month": 1, "created_at": 1, "commission_statement_id": 1, "month_ext": 1}).to_list(5)
        if not docs:
            skipped.append(f"{raw}: not found in Policy MIS")
            continue
        if len(docs) > 1:
            skipped.append(f"{raw}: {len(docs)} records share this policy number — fix the duplicate first")
            continue
        d = docs[0]
        upload_m = _aware(d["created_at"]).astimezone(IST).strftime("%Y-%m") if isinstance(d.get("created_at"), datetime) else None
        if (d.get("mis_month") or upload_m) == m:
            skipped.append(f"{raw}: already in {m}")
            continue
        if d.get("commission_statement_id"):
            skipped.append(f"{raw}: already included in a commission statement — not moved")
            continue
        ext = d.get("month_ext") or {}
        res = await db.policies.update_one(
            {"id": d["id"], "commission_statement_id": {"$in": [None]}},
            {"$set": {"mis_at": mis_instant(m), "mis_month": m, "month_ext.status": "approved", "month_ext.accounting_month": m, "month_ext.approved_month": m,
                      "month_ext.original_month": ext.get("original_month") or upload_m, "month_ext.manual": True, "month_ext.approved_by_name": user.full_name,
                      "month_ext.approved_at": now_utc(), "month_ext.reason": body.reason.strip()},
             "$push": {"month_ext.history": _audit(user, f"Manually moved to {m} MIS (was {d.get('mis_month') or upload_m})", body.reason)}})
        done += res.modified_count
    return MonthExtActionOut(done=done, skipped=skipped)


# ---------------- month-end reminder (platform cron, daily 09:00 IST) ----------------
cron_router = APIRouter(tags=["cron"])
REMIND_DAYS = 2


async def remind_due() -> dict:
    """Bell to every active Admin once per accounting month, from 2 days before the deadline, when uploads still await approval."""
    from lib.notify import notify
    cfg = await get_config()
    if not cfg or not cfg.active:
        return {"sent": False, "why": "inactive"}
    start, end = window(cfg)
    now = now_utc()
    days_left = (end.astimezone(IST).date() - now.astimezone(IST).date()).days
    if now > end or days_left > REMIND_DAYS:
        return {"sent": False, "why": f"{days_left} days left"}
    key = f"{cfg.accounting_month}|{cfg.deadline}"
    if await db.app_settings.find_one({"key": "month_extension_reminder", "value.sent_for": key}, {"_id": 1}):
        return {"sent": False, "why": "already sent"}
    async for d in db.policies.find({**LIVE, "created_at": {"$gte": start, "$lte": end}, "month_ext": None}, {"_id": 0, "id": 1}):
        await evaluate(d["id"])  # uploads never classified (e.g. made before the extension was switched on)
    n = await db.policies.count_documents({**LIVE, "month_ext.accounting_month": cfg.accounting_month, "month_ext.status": {"$in": ["pending", "needs_verification"]}})
    if not n:
        return {"sent": False, "why": "nothing pending"}
    admins = [u["id"] async for u in db.users.find({"role": "admin", "active": {"$ne": False}}, {"_id": 0, "id": 1})]
    dl = datetime.fromisoformat(cfg.deadline).strftime("%d %b %Y %H:%M")
    await notify(admins, "month_ext_deadline", cfg.accounting_month, f"Month Extension {cfg.accounting_month}: {n} upload(s) awaiting approval",
                 f"Approve or reject before the deadline {dl} IST ({'today' if days_left == 0 else f'{days_left} day(s) left'})", "/month-extension")
    await db.app_settings.update_one({"key": "month_extension_reminder"}, {"$set": {"value": {"sent_for": key, "sent_at": now.isoformat(), "pending": n}}}, upsert=True)
    return {"sent": True, "pending": n, "admins": len(admins)}


async def _remind_safe() -> None:
    try:
        logging.getLogger(__name__).info("month-ext reminder: %s", await remind_due())
    except Exception:  # noqa: BLE001
        logging.getLogger(__name__).exception("month-ext reminder failed")


@cron_router.post("/cron/month-ext-reminder")
async def cron_month_ext_reminder(request: Request, background: BackgroundTasks):
    # Cron endpoints must ack 2xx immediately; enqueue/background the actual work.
    secret = os.environ.get("WEBHOOK_CRON_SECRET", "")
    auth = request.headers.get("authorization", "")
    if not secret or not auth.startswith("Bearer ") or not hmac.compare_digest(auth[7:], secret):
        raise HTTPException(status_code=401, detail="Unauthorized")
    try:
        env = await request.json()
    except Exception:
        env = {}
    if env is not None and not isinstance(env, dict):
        raise HTTPException(status_code=400, detail="Invalid body")
    run_id = request.headers.get("x-webhook-id") or (env or {}).get("run_id") or now_utc().isoformat()
    key = f"month-ext-reminder:{run_id}"
    if await db.cron_runs.find_one({"id": key}, {"_id": 1}):
        return {"ok": True, "duplicate": True}
    await db.cron_runs.insert_one({"id": key, "at": now_utc().isoformat()})
    background.add_task(_remind_safe)
    return {"ok": True}
