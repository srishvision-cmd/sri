"""Partner Premium Statements (Admin + Accounts with the right only).

Opening + Issued this period − Payments allocated this period ± Approved adjustments = Closing (as of the as-of date).
Policy period date = issue date printed on the policy (upload date only when it is missing) — month-extension uploads
therefore fall in their issue month. Only Cash / Partial Payment policies carry partner premium outstanding.
Receipts come from the partner → Srishvision ledger (Policy.payments) only; broker / insurer remittances and
commission figures are never mixed in. Saved statements are immutable snapshots."""

import re
from datetime import date, datetime, timedelta
from typing import List, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response

from lib.auth import require_access, require_roles
from lib.dates import today_iso
from lib.db import db
from lib.partner_statement_docs import partner_statement_pdf, partner_statement_xlsx
from models.common import now_utc
from models.partner_statement import (AdjustmentDecision, PartnerStatement, PartnerStatementIn, PartnerStatementMeta, PartnerStatementSummary,
                                      PolicyLine, PremiumAdjustment, PremiumAdjustmentIn, Receipt, ReceiptAllocation)
from models.policy import OUTSTANDING_MODES, Policy
from models.recon import Settlement
from models.user import User

router = APIRouter(prefix="/partner-statements", tags=["partner-statements"])
access = require_access("partner_statements")
admin_only = require_roles("admin")
IST = ZoneInfo("Asia/Kolkata")
LIVE = {"is_deleted": {"$ne": True}, "status": {"$nin": ["duplicate", "uploaded", "processing", "failed"]}}
ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _d(v: Optional[str], name: str) -> str:
    if not v or not ISO.match(v):
        raise HTTPException(status_code=400, detail=f"{name} must be a date (YYYY-MM-DD)")
    try:
        date.fromisoformat(v)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"{name} is not a valid date")
    return v


def _ist(dt: datetime) -> str:
    return dt.astimezone(IST).strftime("%Y-%m-%d")


def policy_date(p: Policy) -> tuple[str, str]:
    d = p.fields.issue_date
    if d and ISO.match(d):
        return d, "issue"
    return _ist(p.created_at), "upload"


async def _partner(pid: str) -> dict:
    u = await db.users.find_one({"id": pid, "role": "agent"}, {"_id": 0, "id": 1, "full_name": 1, "username": 1})
    if not u:
        raise HTTPException(status_code=404, detail="Partner not found")
    return u


def _mode_of(ref: Optional[str]) -> str:
    r = (ref or "").strip()
    if r.lower().startswith("adjusted from commission"):
        return "Commission set-off"
    return r.split(" · ")[0] if r else "Payment"


async def build(body: PartnerStatementIn, user: User) -> PartnerStatement:
    frm, to = _d(body.period_from, "Period from"), _d(body.period_to, "Period to")
    as_of = _d(body.as_of or to, "As of")
    if frm > to:
        raise HTTPException(status_code=400, detail="Period from must be on or before Period to")
    if as_of < frm:
        raise HTTPException(status_code=400, detail="As-of date cannot be before the start of the period")
    u = await _partner(body.partner_id)
    cutoff = min(to, as_of)  # policies dated after the as-of date are not due yet
    docs = await db.policies.find({**LIVE, "agent_id": u["id"], "payment_mode": {"$in": OUTSTANDING_MODES}}, {"_id": 0}).to_list(50000)
    opening, issued, closing = [], [], []
    receipts: dict[str, Receipt] = {}
    sett_ids: set[str] = set()
    for d in docs:
        p = Policy(**d)
        gross = p.fields.gross_premium
        if gross is None:
            continue
        pdate, src = policy_date(p)
        if pdate > cutoff:
            continue
        base = dict(policy_id=p.id, policy_number=p.fields.policy_number, reg_no=p.fields.vehicle_reg_no, insured_name=p.fields.insured_name,
                    insurer=p.fields.insurer, policy_date=pdate, date_source=src, payment_mode=p.payment_mode, premium=round(gross, 2))
        before = upto = 0.0
        for e in p.payments:
            paid_on = e.paid_on if e.paid_on and ISO.match(e.paid_on) else _ist(e.at)
            eff = max(paid_on, pdate)  # a payment can never fall before the policy it pays for
            if eff < frm:
                before += e.amount
            if eff <= as_of:
                upto += e.amount
            if frm <= eff <= as_of:
                key = e.settlement_id or e.id
                r = receipts.get(key) or Receipt(key=key, paid_on=paid_on, mode=_mode_of(e.reference), reference=e.reference,
                                                 received_by=e.recorded_by_name, amount=0)
                r.amount = round(r.amount + e.amount, 2)
                r.allocations.append(ReceiptAllocation(policy_id=p.id, policy_number=p.fields.policy_number, reg_no=p.fields.vehicle_reg_no,
                                                       policy_date=pdate, amount=round(e.amount, 2)))
                receipts[key] = r
                if e.settlement_id:
                    sett_ids.add(e.settlement_id)
        if pdate < frm:
            if gross - before > 0.009 or upto - before > 0.009:
                opening.append(PolicyLine(**base, paid=round(before, 2), outstanding=round(gross - before, 2)))
        else:
            issued.append(PolicyLine(**base, paid=0, outstanding=round(gross, 2)))
        if gross - upto > 0.009:
            closing.append(PolicyLine(**base, paid=round(upto, 2), outstanding=round(gross - upto, 2)))
    # receipt header from the Premium Recon batch (mode, reference, who recorded it, on-account part)
    for s in [Settlement(**x) async for x in db.premium_settlements.find({"id": {"$in": list(sett_ids)}}, {"_id": 0})]:
        r = receipts[s.id]
        r.paid_on, r.mode, r.reference, r.received_by = s.paid_on, s.mode, s.reference, s.created_by_name
        r.receipt_total, r.on_account = s.amount, s.unallocated
    adjs = [PremiumAdjustment(**a) for a in await db.partner_premium_adjustments.find({"partner_id": u["id"], "date": {"$lte": as_of}}, {"_id": 0}).sort("date", 1).to_list(5000)]
    appr = [a for a in adjs if a.status == "approved"]
    adj_before = round(sum(a.amount for a in appr if a.date < frm), 2)
    period_adj = [a for a in appr if a.date >= frm]
    key = lambda x: (x.policy_date, x.policy_number or "")  # noqa: E731
    opening.sort(key=key), issued.sort(key=key), closing.sort(key=key)
    rec = sorted(receipts.values(), key=lambda r: (r.paid_on, r.key))
    o_tot = round(sum(x.outstanding for x in opening) + adj_before, 2)
    i_tot = round(sum(x.premium for x in issued), 2)
    p_tot = round(sum(r.amount for r in rec), 2)
    a_tot = round(sum(a.amount for a in period_adj), 2)
    return PartnerStatement(
        partner_id=u["id"], partner_name=u["full_name"], partner_code=u["username"].upper(), period_from=frm, period_to=to, as_of=as_of,
        opening_lines=opening, opening_adjustments=adj_before, opening_total=o_tot, issued_lines=issued, issued_total=i_tot,
        receipts=rec, payments_total=p_tot, adjustments=period_adj, adjustments_total=a_tot, closing_lines=closing,
        closing_adjustments=round(adj_before + a_tot, 2), closing_total=round(o_tot + i_tot - p_tot + a_tot, 2),
        pending_adjustments=sum(1 for a in adjs if a.status == "pending"), generated_by_name=user.full_name)


@router.get("/meta", response_model=PartnerStatementMeta)
async def meta(user: User = Depends(access)):
    t = date.fromisoformat(today_iso("Asia/Kolkata"))
    ms = t.replace(day=1)
    pe = ms - timedelta(days=1)
    return PartnerStatementMeta(today=t.isoformat(), month_start=ms.isoformat(), prev_month_start=pe.replace(day=1).isoformat(),
                                prev_month_end=pe.isoformat(), can_approve=user.role == "admin")


@router.post("/preview", response_model=PartnerStatement)
async def preview(body: PartnerStatementIn, user: User = Depends(access)):
    return await build(body, user)


@router.post("", response_model=PartnerStatement)
async def generate(body: PartnerStatementIn, user: User = Depends(access)):
    """Save the statement as a historical snapshot — later payments / adjustments never rewrite it."""
    s = await build(body, user)
    prefix = f"PS-{s.period_from[:7].replace('-', '')}-"
    n = await db.partner_statements.count_documents({"number": {"$regex": f"^{prefix}"}}) + 1
    while await db.partner_statements.find_one({"number": f"{prefix}{n:04d}"}, {"_id": 1}):
        n += 1
    s.number, s.saved, s.generated_at = f"{prefix}{n:04d}", True, now_utc()
    await db.partner_statements.insert_one(s.model_dump())
    return s


@router.get("", response_model=List[PartnerStatementSummary])
async def list_statements(partner_id: Optional[str] = None, _: User = Depends(access)):
    q = {"partner_id": partner_id} if partner_id else {}
    return [PartnerStatementSummary(**d) for d in await db.partner_statements.find(q, {"_id": 0}).sort("generated_at", -1).to_list(1000)]


# ---- adjustments (Admin: counted at once; Accounts: pending until Admin approves) ----
@router.get("/adjustments", response_model=List[PremiumAdjustment])
async def list_adjustments(partner_id: Optional[str] = None, status: Optional[str] = None, _: User = Depends(access)):
    q: dict = {**({"partner_id": partner_id} if partner_id else {}), **({"status": status} if status else {})}
    return [PremiumAdjustment(**a) for a in await db.partner_premium_adjustments.find(q, {"_id": 0}).sort("created_at", -1).to_list(2000)]


@router.post("/adjustments", response_model=PremiumAdjustment)
async def add_adjustment(body: PremiumAdjustmentIn, user: User = Depends(access)):
    _d(body.date, "Adjustment date")
    if abs(body.amount) < 0.01:
        raise HTTPException(status_code=400, detail="Adjustment amount cannot be zero")
    u = await _partner(body.partner_id)
    pol_no = None
    if body.policy_id:
        pol = await db.policies.find_one({"id": body.policy_id, "agent_id": u["id"]}, {"_id": 0, "fields.policy_number": 1, "fields.vehicle_reg_no": 1})
        if not pol:
            raise HTTPException(status_code=400, detail="That policy does not belong to this partner")
        pol_no = pol["fields"].get("policy_number") or pol["fields"].get("vehicle_reg_no")
    admin = user.role == "admin"
    a = PremiumAdjustment(partner_id=u["id"], partner_name=u["full_name"], policy_id=body.policy_id, policy_number=pol_no, date=body.date,
                          amount=round(body.amount, 2), reason=body.reason.strip(), status="approved" if admin else "pending",
                          created_by_id=user.id, created_by_name=user.full_name, created_by_role=user.role,
                          **({"decided_by_name": user.full_name, "decided_at": now_utc(), "decision_note": "Entered by Admin"} if admin else {}))
    await db.partner_premium_adjustments.insert_one(a.model_dump())
    return a


async def _decide(id: str, status: str, body: AdjustmentDecision, user: User) -> PremiumAdjustment:
    doc = await db.partner_premium_adjustments.find_one({"id": id}, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="Adjustment not found")
    if doc["status"] != "pending":
        raise HTTPException(status_code=409, detail=f"Adjustment already {doc['status']}")
    upd = {"status": status, "decided_by_name": user.full_name, "decided_at": now_utc(), "decision_note": (body.note or "").strip() or None}
    await db.partner_premium_adjustments.update_one({"id": id}, {"$set": upd})
    return PremiumAdjustment(**{**doc, **upd})


@router.post("/adjustments/{id}/approve", response_model=PremiumAdjustment)
async def approve(id: str, body: AdjustmentDecision, user: User = Depends(admin_only)):
    return await _decide(id, "approved", body, user)


@router.post("/adjustments/{id}/reject", response_model=PremiumAdjustment)
async def reject(id: str, body: AdjustmentDecision, user: User = Depends(admin_only)):
    return await _decide(id, "rejected", body, user)


# ---- saved snapshots ----
async def _load(id: str) -> PartnerStatement:
    doc = await db.partner_statements.find_one({"id": id}, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="Statement not found")
    return PartnerStatement(**doc)


@router.get("/{id}", response_model=PartnerStatement)
async def get_statement(id: str, _: User = Depends(access)):
    return await _load(id)


@router.get("/{id}/pdf")
async def get_pdf(id: str, _: User = Depends(access)):
    s = await _load(id)
    return Response(partner_statement_pdf(s), media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{s.number}_{s.partner_code}.pdf"'})


@router.get("/{id}/excel")
async def get_excel(id: str, _: User = Depends(access)):
    s = await _load(id)
    return Response(partner_statement_xlsx(s), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{s.number}_{s.partner_code}.xlsx"'})
