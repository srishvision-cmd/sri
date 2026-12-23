"""Month Extension — accounting-month attribution by the Policy Issued Date.

Per accounting month (collection month_periods) Admin sets the extension cutoff: 1st / 2nd / 3rd of the following month (23:59 IST).
• Issued in month M, uploaded after month-end up to the cutoff → "pending" → Admin approves into M.
• Issued in an earlier month, uploaded after the cutoff → "late_entry" (exception queue) → Admin approves into M or keeps the upload month.
• No issued date printed → "needs_verification" → Admin enters the issued date first.
Month status: Open · Extension Active · Closed. A closed month cannot gain or lose policies until Admin reopens it (audited).
Approval only sets policies.mis_at / mis_month — created_at (upload time), issue date, premium and commission stay untouched."""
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
from models.month_ext import (IssueDateIn, ManualMoveIn, MonthExtActionIn, MonthExtActionOut, MonthExtAudit, MonthExtBanner, MonthExtConfig, MonthExtConfigIn,
                              MonthExtInfo, MonthExtOverview, MonthExtRow, MonthExtStats, MonthPeriod, ReasonIn)
from models.user import User

router = APIRouter(prefix="/month-extension", tags=["month-extension"])
admin_only = require_roles("admin")
IST = ZoneInfo("Asia/Kolkata")
UTC = ZoneInfo("UTC")
KEY = "month_extension"  # legacy single config (app_settings) — imported once into month_periods
LIVE = {"is_deleted": {"$ne": True}, "status": {"$nin": ["duplicate", "failed"]}}
UNDECIDED = ["pending", "late_entry", "needs_verification"]


def month_bounds(m: str) -> tuple[date, date]:
    y, mo = int(m[:4]), int(m[5:7])
    return date(y, mo, 1), date(y, mo, calendar.monthrange(y, mo)[1])


def next_month(m: str) -> str:
    _, last = month_bounds(m)
    return (last + timedelta(days=1)).strftime("%Y-%m")


def prev_month(m: str) -> str:
    f, _ = month_bounds(m)
    return (f - timedelta(days=1)).strftime("%Y-%m")


def mis_instant(m: str) -> datetime:
    """Last second of the accounting month in IST — every month / period report (UTC or IST bounds) puts it in that month."""
    _, last = month_bounds(m)
    return datetime.combine(last, datetime.max.time().replace(microsecond=0), IST).astimezone(UTC)


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def _ist_month(d: datetime) -> str:
    return _aware(d).astimezone(IST).strftime("%Y-%m")


def deadline_end(p: dict) -> Optional[datetime]:
    return datetime.fromisoformat(p["deadline"]).replace(tzinfo=IST) + timedelta(seconds=59) if p.get("deadline") else None


def window_start(m: str) -> datetime:
    _, last = month_bounds(m)
    return datetime.combine(last + timedelta(days=1), datetime.min.time(), IST)


def _status(p: dict) -> str:
    if p.get("closed"):
        return "closed"
    end = deadline_end(p)
    return "extension_active" if p.get("extension_on") and end and now_utc() <= end else "open"


def _period_model(p: dict) -> MonthPeriod:
    return MonthPeriod(**{**p, "status": _status(p)})


async def _import_legacy() -> None:
    """One-time, non-destructive: the old single config becomes that month's period row."""
    if await db.month_periods.estimated_document_count():
        return
    d = await db.app_settings.find_one({"key": KEY}, {"_id": 0})
    v = (d or {}).get("value")
    if not v or not v.get("deadline"):
        return
    day = int(v["deadline"][8:10])
    await db.month_periods.update_one({"accounting_month": v["accounting_month"]}, {"$setOnInsert": {
        "accounting_month": v["accounting_month"], "cutoff_day": day if day in (1, 2, 3) and v["deadline"][:7] == next_month(v["accounting_month"]) else None,
        "cutoff_date": v["deadline"][:10], "deadline": v["deadline"], "extension_on": bool(v.get("active")), "closed": False,
        "configured_at": v.get("updated_at"), "configured_by_name": v.get("updated_by_name"),
        "history": [MonthExtAudit(action="Imported from the earlier Month Extension setting", by_name="System", at=now_utc()).model_dump()]}}, upsert=True)


async def get_period(m: str) -> Optional[dict]:
    await _import_legacy()
    return await db.month_periods.find_one({"accounting_month": m}, {"_id": 0})


async def is_closed(m: Optional[str]) -> bool:
    return bool(m and await db.month_periods.find_one({"accounting_month": m, "closed": True}, {"_id": 1}))


async def get_config() -> Optional[MonthExtConfig]:
    """The extension whose upload window is current (else the latest configured one)."""
    await _import_legacy()
    docs = await db.month_periods.find({"extension_on": True, "closed": {"$ne": True}}, {"_id": 0}).sort("accounting_month", -1).to_list(24)
    now = now_utc()
    cur = next((p for p in docs if window_start(p["accounting_month"]) <= now <= (deadline_end(p) or now)), docs[0] if docs else None)
    if not cur or not cur.get("deadline"):
        return None
    return MonthExtConfig(accounting_month=cur["accounting_month"], deadline=cur["deadline"], active=True, cutoff_day=cur.get("cutoff_day"),
                          updated_by_name=cur.get("configured_by_name"), updated_at=cur.get("configured_at"))


def issue_of(fields: dict) -> tuple[Optional[str], Optional[str]]:
    """Only the Policy Issued Date counts — when none is printed, Admin verifies it."""
    return (fields["issue_date"], "Policy issued date") if fields.get("issue_date") else (None, None)


def _in_month(issue: Optional[str], m: str) -> bool:
    try:
        f, t = month_bounds(m)
        return bool(issue) and f <= date.fromisoformat(issue[:10]) <= t  # type: ignore[index]
    except ValueError:
        return False


async def evaluate(policy_id: str, historical: bool = False) -> Optional[str]:
    """Called once the policy's fields are known (OCR done / edit / verification). Idempotent; approved / rejected decisions are never touched.
    Returns the status set (or None when the policy belongs to its upload month)."""
    d = await db.policies.find_one({"id": policy_id, **LIVE}, {"_id": 0, "created_at": 1, "fields.issue_date": 1, "month_ext": 1, "mis_month": 1})
    if not d or not isinstance(d.get("created_at"), datetime):
        return None
    old = d.get("month_ext") or {}
    if old.get("status") in ("approved", "rejected"):
        return None
    up = _aware(d["created_at"])
    up_m = _ist_month(up)
    issue, src = issue_of(d.get("fields") or {})
    if not issue:
        pm = prev_month(up_m)
        p = await get_period(pm)
        end = deadline_end(p) if p and p.get("extension_on") else None
        if not end or up > end:
            return None
        m, status = pm, "needs_verification"
    else:
        try:
            im = date.fromisoformat(issue[:10]).strftime("%Y-%m")
        except ValueError:
            return None
        if im >= up_m or d.get("mis_month") == im:
            if old and old.get("status") in UNDECIDED:  # issued date corrected into the upload month — nothing to move
                await db.policies.update_one({"id": policy_id, "month_ext.status": {"$in": UNDECIDED}}, {"$set": {"month_ext.status": "not_eligible", "month_ext.issue_date": issue},
                                             "$push": {"month_ext.history": MonthExtAudit(action="Issued date is in the upload month — no move needed", by_name="System", at=now_utc()).model_dump()}})
            return None
        p = await get_period(im)
        end = deadline_end(p) if p and p.get("extension_on") else None
        m, status = im, ("pending" if end and up <= end else "late_entry")
    info = MonthExtInfo(accounting_month=m, issue_date=issue, issue_source=src, uploaded_at=up, original_month=up_m, status=status,  # type: ignore[arg-type]
                        historical=historical or bool(old.get("historical")), history=old.get("history") or [])
    await db.policies.update_one({"id": policy_id, "month_ext.status": {"$nin": ["approved", "rejected"]}}, {"$set": {"month_ext": info.model_dump()}})
    return status


def _audit(user: User, action: str, reason: str) -> dict:
    return MonthExtAudit(action=action, by_name=user.full_name, at=now_utc(), reason=reason.strip()).model_dump()


@router.get("", response_model=MonthExtOverview)
async def overview(month: Optional[str] = None, _: User = Depends(admin_only)):
    await _import_legacy()
    periods = [_period_model(p) for p in await db.month_periods.find({}, {"_id": 0}).sort("accounting_month", -1).to_list(60)]
    cfg = await get_config()
    m = month or (cfg.accounting_month if cfg else periods[0].accounting_month if periods else prev_month(now_utc().astimezone(IST).strftime("%Y-%m")))
    p = next((x for x in periods if x.accounting_month == m), None)
    f, t = month_bounds(m)
    end = deadline_end(p.model_dump()) if p else None
    uploaded = await db.policies.count_documents({**LIVE, "created_at": {"$gte": window_start(m), "$lte": end}}) if end else 0
    docs = await db.policies.find({**LIVE, "month_ext.accounting_month": m},
                                  {"_id": 0, "id": 1, "fields.policy_number": 1, "fields.vehicle_reg_no": 1, "agent_name": 1, "agent_code": 1,
                                   "month_ext": 1, "mis_month": 1, "commission_statement_id": 1}).sort("created_at", -1).to_list(5000)
    rows = [MonthExtRow(policy_id=d["id"], policy_number=d["fields"].get("policy_number"), vehicle_reg_no=d["fields"].get("vehicle_reg_no"),
                        agent_name=d.get("agent_name"), agent_code=d.get("agent_code"), issue_date=d["month_ext"].get("issue_date"),
                        uploaded_at=d["month_ext"]["uploaded_at"], mis_month=d.get("mis_month"), in_statement=bool(d.get("commission_statement_id")),
                        ext=MonthExtInfo(**d["month_ext"])) for d in docs]
    st = MonthExtStats(uploaded=uploaded)
    for r in rows:
        setattr(st, r.ext.status, getattr(st, r.ext.status) + 1)
    queue = {x["_id"]: x["n"] async for x in db.policies.aggregate([{"$match": {**LIVE, "month_ext.status": {"$in": UNDECIDED}}},
                                                                     {"$group": {"_id": "$month_ext.accounting_month", "n": {"$sum": 1}}}])}
    return MonthExtOverview(month=m, period=p, periods=periods, config=cfg, undecided_by_month=dict(sorted(queue.items(), reverse=True)), window_open=bool(p and p.status == "extension_active" and now_utc() >= window_start(m)),
                            issue_from=f.isoformat(), issue_to=t.isoformat(), stats=st, rows=rows)


@router.get("/banner", response_model=MonthExtBanner)
async def banner(_: User = Depends(current_user)):
    cfg = await get_config()
    if not cfg:
        return MonthExtBanner()
    end = datetime.fromisoformat(cfg.deadline).replace(tzinfo=IST) + timedelta(seconds=59)
    if not (window_start(cfg.accounting_month) <= now_utc() <= end):
        return MonthExtBanner()
    f, t = month_bounds(cfg.accounting_month)
    return MonthExtBanner(open=True, accounting_month=cfg.accounting_month, deadline=cfg.deadline, deadline_at=end, issue_from=f.isoformat(), issue_to=t.isoformat())


async def _recheck_month(m: str) -> int:
    """Re-classify the undecided policies of month m and every upload inside its extension window."""
    p = await get_period(m)
    ids = {d["id"] async for d in db.policies.find({**LIVE, "month_ext.accounting_month": m, "month_ext.status": {"$in": UNDECIDED}}, {"_id": 0, "id": 1})}
    end = deadline_end(p) if p and p.get("extension_on") else None
    if end:
        ids |= {d["id"] async for d in db.policies.find({**LIVE, "created_at": {"$gte": window_start(m), "$lte": end}}, {"_id": 0, "id": 1})}
    for i in ids:
        await evaluate(i)
    return len(ids)


@router.put("/config", response_model=MonthPeriod)
async def save_config(body: MonthExtConfigIn, user: User = Depends(admin_only)):
    m = body.accounting_month
    old = await get_period(m) or {}
    if old.get("closed"):
        raise HTTPException(status_code=409, detail=f"{m} is closed — reopen it before changing the extension")
    cut = f"{next_month(m)}-{body.cutoff_day:02d}"
    p = {"accounting_month": m, "cutoff_day": body.cutoff_day, "cutoff_date": cut, "deadline": f"{cut}T23:59", "extension_on": body.active, "closed": False,
         "configured_at": now_utc(), "configured_by_id": user.id, "configured_by_name": user.full_name}
    what = f"Extension cutoff set to {date.fromisoformat(cut).strftime('%d %b %Y')}" if body.active else "Extension switched off"
    await db.month_periods.update_one({"accounting_month": m}, {"$set": p, "$push": {"history": _audit(user, what, what)}}, upsert=True)
    await _recheck_month(m)  # a changed cutoff can turn pending ↔ late entry for undecided uploads
    return _period_model(await get_period(m) or p)


@router.post("/periods/{m}/close", response_model=MonthPeriod)
async def close_month(m: str, body: ReasonIn, user: User = Depends(admin_only)):
    f, last = month_bounds(m)
    p = await get_period(m) or {}
    if p.get("closed"):
        raise HTTPException(status_code=409, detail=f"{m} is already closed")
    end = deadline_end(p) if p.get("extension_on") else None
    if now_utc() <= (end or datetime.combine(last, datetime.max.time(), IST)):
        raise HTTPException(status_code=409, detail=f"{m} can be closed only after {'its extension cutoff' if end else 'month-end'}")
    n = await db.policies.count_documents({**LIVE, "month_ext.accounting_month": m, "month_ext.status": {"$in": UNDECIDED}})
    if n:
        raise HTTPException(status_code=409, detail=f"{n} upload(s) for {m} still await a decision — approve or reject them first")
    await db.month_periods.update_one({"accounting_month": m}, {"$set": {"accounting_month": m, "closed": True, "closed_at": now_utc(), "closed_by_name": user.full_name},
                                                               "$setOnInsert": {"extension_on": False}, "$push": {"history": _audit(user, "Month closed", body.reason)}}, upsert=True)
    return _period_model(await get_period(m) or {})


@router.post("/periods/{m}/reopen", response_model=MonthPeriod)
async def reopen_month(m: str, body: ReasonIn, user: User = Depends(admin_only)):
    res = await db.month_periods.update_one({"accounting_month": m, "closed": True}, {"$set": {"closed": False, "closed_at": None, "closed_by_name": None},
                                                                                     "$push": {"history": _audit(user, "Month reopened for an authorised correction", body.reason)}})
    if not res.modified_count:
        raise HTTPException(status_code=409, detail=f"{m} is not closed")
    return _period_model(await get_period(m) or {})


@router.post("/recheck", response_model=MonthExtActionOut)
async def recheck(month: Optional[str] = None, _: User = Depends(admin_only)):
    """Classify uploads already inside the window (e.g. made before the extension was configured)."""
    cfg = await get_config()
    m = month or (cfg.accounting_month if cfg else None)
    if not m:
        raise HTTPException(status_code=400, detail="Configure the month's extension cutoff first")
    return MonthExtActionOut(done=await _recheck_month(m))


@router.post("/scan-history", response_model=MonthExtActionOut)
async def scan_history(_: User = Depends(admin_only)):
    """Review list: older policies counted in their upload month although issued earlier. Nothing moves until Admin approves."""
    n = 0
    async for d in db.policies.find({**LIVE, "month_ext": None, "fields.issue_date": {"$nin": [None, ""]}}, {"_id": 0, "id": 1, "created_at": 1, "fields.issue_date": 1}):
        try:
            if isinstance(d.get("created_at"), datetime) and d["fields"]["issue_date"][:7] < _ist_month(d["created_at"]) and await evaluate(d["id"], historical=True):
                n += 1
        except (TypeError, KeyError):
            continue
    return MonthExtActionOut(done=n)


@router.post("/issue-date", response_model=MonthExtActionOut)
async def verify_issue_date(body: IssueDateIn, user: User = Depends(admin_only)):
    res = await db.policies.update_one({"id": body.policy_id, "month_ext.status": "needs_verification"},
                                       {"$set": {"fields.issue_date": body.issue_date},
                                        "$push": {"month_ext.history": _audit(user, f"Issued date verified as {body.issue_date}", body.reason)}})
    if not res.modified_count:
        raise HTTPException(status_code=409, detail="This policy is not waiting for issued-date verification")
    st = await evaluate(body.policy_id)
    return MonthExtActionOut(done=1, skipped=[] if st else ["Issued in the upload month — it stays there"])


@router.post("/approve", response_model=MonthExtActionOut)
async def approve(body: MonthExtActionIn, user: User = Depends(admin_only)):
    done, skipped = 0, []
    for pid in body.policy_ids:
        d = await db.policies.find_one({"id": pid, **LIVE}, {"_id": 0, "fields.issue_date": 1, "fields.policy_number": 1, "month_ext": 1, "commission_statement_id": 1, "created_at": 1})
        ext = (d or {}).get("month_ext") or {}
        num = ((d or {}).get("fields") or {}).get("policy_number") or pid
        m = ext.get("accounting_month")
        if not d or ext.get("status") not in ("pending", "late_entry"):
            skipped.append(f"{num}: {'verify the issued date first' if ext.get('status') == 'needs_verification' else 'not awaiting approval'}")
            continue
        issue, src = issue_of(d["fields"])
        if not _in_month(issue, m):
            skipped.append(f"{num}: policy issued date is not in {m}")
            continue
        if await is_closed(m):
            skipped.append(f"{num}: {m} is closed — reopen it first")
            continue
        if await is_closed(_ist_month(d["created_at"])):
            skipped.append(f"{num}: its upload month is closed — reopen it first")
            continue
        if d.get("commission_statement_id"):  # already in a commission statement — never moved automatically
            skipped.append(f"{num}: already included in a commission statement")
            continue
        label = "late entry approved" if ext["status"] == "late_entry" else "approved"
        res = await db.policies.update_one(  # atomic: only one approval can win; one policy → one MIS month
            {"id": pid, "month_ext.status": {"$in": ["pending", "late_entry"]}, "commission_statement_id": {"$in": [None]}},
            {"$set": {"mis_at": mis_instant(m), "mis_month": m, "month_ext.status": "approved", "month_ext.issue_date": issue, "month_ext.issue_source": src,
                      "month_ext.approved_month": m, "month_ext.approved_by_name": user.full_name, "month_ext.approved_at": now_utc(), "month_ext.reason": body.reason.strip()},
             "$push": {"month_ext.history": _audit(user, f"{m} MIS — {label}", body.reason)}})
        done += res.modified_count
    return MonthExtActionOut(done=done, skipped=skipped)


@router.post("/reject", response_model=MonthExtActionOut)
async def reject(body: MonthExtActionIn, user: User = Depends(admin_only)):
    """Keep the existing (upload-month) allocation."""
    res = await db.policies.update_many({"id": {"$in": body.policy_ids}, "month_ext.status": {"$in": [*UNDECIDED, "not_eligible"]}},
                                        {"$set": {"month_ext.status": "rejected", "month_ext.reason": body.reason.strip()},
                                         "$push": {"month_ext.history": _audit(user, "Rejected — stays in upload month", body.reason)}})
    return MonthExtActionOut(done=res.modified_count)


@router.post("/revoke", response_model=MonthExtActionOut)
async def revoke(body: MonthExtActionIn, user: User = Depends(admin_only)):
    """Correction: an approved allocation back to the upload month — only while neither month is closed and the policy is not in a commission statement."""
    done, skipped = 0, []
    for pid in body.policy_ids:
        d = await db.policies.find_one({"id": pid, "month_ext.status": "approved"}, {"_id": 0, "mis_month": 1, "created_at": 1, "commission_statement_id": 1, "fields.policy_number": 1})
        if not d:
            skipped.append(f"{pid}: not approved")
            continue
        num = (d.get("fields") or {}).get("policy_number") or pid
        if d.get("commission_statement_id"):
            skipped.append(f"{num}: already included in a commission statement")
            continue
        if await is_closed(d.get("mis_month")) or await is_closed(_ist_month(d["created_at"])):
            skipped.append(f"{num}: a closed month is involved — reopen it first")
            continue
        res = await db.policies.update_one({"id": pid, "month_ext.status": "approved", "commission_statement_id": {"$in": [None]}},
                                           {"$set": {"mis_at": None, "mis_month": None, "month_ext.status": "pending", "month_ext.approved_month": None},
                                            "$push": {"month_ext.history": _audit(user, "Approval revoked — back to upload month", body.reason)}})
        done += res.modified_count
        if res.modified_count:
            await evaluate(pid)  # back to pending or late entry by its cutoff
    return MonthExtActionOut(done=done, skipped=skipped)


@router.post("/move-manual", response_model=MonthExtActionOut)
async def move_manual(body: ManualMoveIn, user: User = Depends(admin_only)):
    """Admin: move named policies into an accounting month (audited). Never touches a policy already in a commission statement or a closed month."""
    m, done, skipped = body.month, 0, []
    if await is_closed(m):
        raise HTTPException(status_code=409, detail=f"{m} is closed — reopen it first")
    for raw in dict.fromkeys(x.strip() for x in body.policy_numbers if x.strip()):
        docs = await db.policies.find({**LIVE, "fields.policy_number": raw}, {"_id": 0, "id": 1, "mis_month": 1, "created_at": 1, "commission_statement_id": 1, "month_ext": 1}).to_list(5)
        if not docs:
            skipped.append(f"{raw}: not found in Policy MIS")
            continue
        if len(docs) > 1:
            skipped.append(f"{raw}: {len(docs)} records share this policy number — fix the duplicate first")
            continue
        d = docs[0]
        upload_m = _ist_month(d["created_at"]) if isinstance(d.get("created_at"), datetime) else None
        cur = d.get("mis_month") or upload_m
        if cur == m:
            skipped.append(f"{raw}: already in {m}")
            continue
        if d.get("commission_statement_id"):
            skipped.append(f"{raw}: already included in a commission statement — not moved")
            continue
        if await is_closed(cur):
            skipped.append(f"{raw}: its current month {cur} is closed — reopen it first")
            continue
        ext = d.get("month_ext") or {}
        res = await db.policies.update_one(
            {"id": d["id"], "commission_statement_id": {"$in": [None]}},
            {"$set": {"mis_at": mis_instant(m), "mis_month": m, "month_ext.status": "approved", "month_ext.accounting_month": m, "month_ext.approved_month": m,
                      "month_ext.original_month": ext.get("original_month") or upload_m, "month_ext.uploaded_at": ext.get("uploaded_at") or d.get("created_at"),
                      "month_ext.manual": True, "month_ext.approved_by_name": user.full_name, "month_ext.approved_at": now_utc(), "month_ext.reason": body.reason.strip()},
             "$push": {"month_ext.history": _audit(user, f"Manually moved to {m} MIS (was {cur})", body.reason)}})
        done += res.modified_count
    return MonthExtActionOut(done=done, skipped=skipped)


# ---------------- month-close report (Excel) ----------------
def month_query(m: str) -> dict:
    """Policies whose accounting month is m: Month Extension allocation (mis_at) wins over the upload time."""
    f, t = month_bounds(m)
    rng = {"$gte": datetime.combine(f, datetime.min.time(), IST), "$lt": datetime.combine(t + timedelta(days=1), datetime.min.time(), IST)}
    return {**LIVE, "$or": [{"mis_at": rng}, {"mis_at": None, "created_at": rng}]}


@router.get("/periods/{m}/report")
async def month_report(m: str, _: User = Depends(admin_only)):
    """One workbook: summary by insurer & product, summary by partner, full policy list with issued / upload / accounting month."""
    import io
    from fastapi.responses import Response
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from lib.commission import commissions_for
    from lib.excel_safe import neutralise_formulas
    try:
        month_bounds(m)
    except (ValueError, IndexError):
        raise HTTPException(status_code=400, detail="Month must be YYYY-MM")
    docs = await db.policies.find(month_query(m), {"_id": 0, "history": 0, "confidence": 0}).sort("created_at", 1).to_list(20000)
    comm = await commissions_for(docs, lock=False) if docs else {}
    p = await get_period(m) or {}
    num = lambda v: float(v) if isinstance(v, (int, float)) else 0.0  # noqa: E731
    rows = []
    for d in docs:
        f = d.get("fields") or {}
        c = comm.get(d["id"])
        rec = sum(num(r.get("amount")) for r in d.get("commission_receipts") or [])
        rows.append({"insurer": f.get("insurer") or "—", "product": f.get("product_name") or f.get("lob") or "—", "partner": d.get("agent_name") or "—", "code": d.get("agent_code") or "",
                     "policy_no": f.get("policy_number"), "reg": f.get("vehicle_reg_no"), "issue": f.get("issue_date"), "start": f.get("start_date"),
                     "uploaded": _aware(d["created_at"]).astimezone(IST).strftime("%Y-%m-%d %H:%M") if isinstance(d.get("created_at"), datetime) else None,
                     "upload_m": _ist_month(d["created_at"]) if isinstance(d.get("created_at"), datetime) else None, "acct_m": d.get("mis_month") or m,
                     "via": "Month Extension" if d.get("mis_month") else "Upload month", "status": d.get("status"),
                     "od": num(f.get("od_premium")), "tp": num(f.get("tp_premium")), "net": num(f.get("net_premium")), "gst": num(f.get("gst")), "gross": num(f.get("gross_premium")),
                     "rec": num(c.receivable if c else None), "pay": num(c.payable if c else None), "margin": num(c.margin if c else None), "received": rec,
                     "stmt": d.get("commission_statement_no"), "paid": "Yes" if d.get("commission_paid") else "No"})
    wb = Workbook()
    head_font, head_fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="0B2A5B")

    def sheet(ws, title: str, headers: list, data: list, money_from: int) -> None:
        ws.title = title
        ws.append(headers)
        for c in ws[1]:
            c.font, c.fill, c.alignment = head_font, head_fill, Alignment(vertical="center", wrap_text=True)
        for r in data:
            ws.append(list(r))
        if data:
            tot = ["TOTAL"] + [""] * (money_from - 1) + [sum(r[i] for r in data) for i in range(money_from, len(headers))]
            ws.append(tot)
            for c in ws[ws.max_row]:
                c.font = Font(bold=True)
        for row in ws.iter_rows(min_row=2, min_col=money_from + 1):
            for c in row:
                if isinstance(c.value, float):
                    c.number_format = "#,##0.00"
        for i, h in enumerate(headers, 1):
            ws.column_dimensions[ws.cell(1, i).column_letter].width = max(12, min(34, len(h) + 4))
        ws.freeze_panes = "A2"

    def group(keys: tuple) -> list:
        g: dict = {}
        for r in rows:
            k = tuple(r[x] for x in keys)
            a = g.setdefault(k, [0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0])
            for i, f in enumerate(["gross", "net", "rec", "pay", "margin", "received"], 1):
                a[i] += r[f]
            a[0] += 1
        return [[*k, *v] for k, v in sorted(g.items())]

    ws = wb.active
    sheet(ws, "Insurer & Product", ["Insurer", "Product", "Policies", "Total Premium", "Net Premium", "Commission Receivable", "Commission Payable", "Margin", "Commission Received"], group(("insurer", "product")), 2)
    ws.insert_rows(1, 3)
    ws["A1"] = f"Month-close summary — {datetime.strptime(m, '%Y-%m').strftime('%B %Y')}"
    ws["A1"].font = Font(bold=True, size=14)
    ws["A2"] = (f"Status: {_status(p).replace('_', ' ').title()} · Extension cutoff: {p.get('cutoff_date') or 'none'} · Policies: {len(rows)} · "
                f"Generated {now_utc().astimezone(IST).strftime('%d %b %Y %H:%M')} IST")
    ws.freeze_panes = "A5"
    sheet(wb.create_sheet(), "By Partner", ["Partner", "Partner Code", "Policies", "Total Premium", "Net Premium", "Commission Receivable", "Commission Payable (Partner Payout)", "Margin", "Commission Received"],
          group(("partner", "code")), 2)
    sheet(wb.create_sheet(), "Policy List", ["Policy No", "Registration No", "Insurer", "Product", "Partner", "Partner Code", "Policy Issued Date", "Risk Start Date", "Uploaded At (IST)", "Upload Month",
                                             "Accounting Month", "Allocated By", "Status", "Commission Statement", "Commission Paid", "OD Premium", "TP Premium", "Net Premium", "GST", "Total Premium",
                                             "Commission Receivable", "Commission Payable", "Margin", "Commission Received"],
          [[r["policy_no"], r["reg"], r["insurer"], r["product"], r["partner"], r["code"], r["issue"], r["start"], r["uploaded"], r["upload_m"], r["acct_m"], r["via"], r["status"], r["stmt"], r["paid"],
            r["od"], r["tp"], r["net"], r["gst"], r["gross"], r["rec"], r["pay"], r["margin"], r["received"]] for r in rows], 15)
    neutralise_formulas(wb)
    buf = io.BytesIO()
    wb.save(buf)
    return Response(buf.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="Month-Close-{m}.xlsx"'})


# ---------------- month-end reminder (platform cron, daily 09:00 IST) ----------------
cron_router = APIRouter(tags=["cron"])
REMIND_DAYS = 2


async def remind_due() -> dict:
    """Bell to every active Admin once per accounting month, from 2 days before the cutoff, when uploads still await approval."""
    from lib.notify import notify
    cfg = await get_config()
    if not cfg:
        return {"sent": False, "why": "inactive"}
    start = window_start(cfg.accounting_month)
    end = datetime.fromisoformat(cfg.deadline).replace(tzinfo=IST) + timedelta(seconds=59)
    now = now_utc()
    days_left = (end.astimezone(IST).date() - now.astimezone(IST).date()).days
    if now > end or days_left > REMIND_DAYS:
        return {"sent": False, "why": f"{days_left} days left"}
    key = f"{cfg.accounting_month}|{cfg.deadline}"
    if await db.app_settings.find_one({"key": "month_extension_reminder", "value.sent_for": key}, {"_id": 1}):
        return {"sent": False, "why": "already sent"}
    async for d in db.policies.find({**LIVE, "created_at": {"$gte": start, "$lte": end}, "month_ext": None}, {"_id": 0, "id": 1}):
        await evaluate(d["id"])  # uploads never classified (e.g. made before the extension was switched on)
    n = await db.policies.count_documents({**LIVE, "month_ext.accounting_month": cfg.accounting_month, "month_ext.status": {"$in": UNDECIDED}})
    if not n:
        return {"sent": False, "why": "nothing pending"}
    admins = [u["id"] async for u in db.users.find({"role": "admin", "active": {"$ne": False}}, {"_id": 0, "id": 1})]
    dl = datetime.fromisoformat(cfg.deadline).strftime("%d %b %Y %H:%M")
    await notify(admins, "month_ext_deadline", cfg.accounting_month, f"Month Extension {cfg.accounting_month}: {n} upload(s) awaiting approval",
                 f"Approve or reject before the cutoff {dl} IST ({'today' if days_left == 0 else f'{days_left} day(s) left'})", "/month-extension")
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
