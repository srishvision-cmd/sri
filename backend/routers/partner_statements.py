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
from html import escape

from lib.email import from_name, send_email
from lib.partner_statement_docs import all_partner_xlsx, partner_statement_pdf, partner_statement_xlsx
from models.common import now_utc
from models.partner_statement import (AllPartnerRow, AllPartnerSummary, StatementEmail, AdjustmentDecision, PartnerStatement, PartnerStatementIn, PartnerStatementMeta, PartnerStatementSummary,
                                      PolicyLine, PremiumAdjustment, PremiumAdjustmentIn, Receipt, ReceiptAllocation)
from lib.commission_offset import is_offset_entry
from models.partner_statement import OffsetLine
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


async def build(body: PartnerStatementIn, user: User, u: Optional[dict] = None) -> PartnerStatement:
    frm, to = _d(body.period_from, "Period from"), _d(body.period_to, "Period to")
    as_of = _d(body.as_of or to, "As of")
    if frm > to:
        raise HTTPException(status_code=400, detail="Period from must be on or before Period to")
    if as_of < frm:
        raise HTTPException(status_code=400, detail="As-of date cannot be before the start of the period")
    u = u or await _partner(body.partner_id)
    cutoff = min(to, as_of)  # policies dated after the as-of date are not due yet
    docs = await db.policies.find({**LIVE, "agent_id": u["id"], "payment_mode": {"$in": OUTSTANDING_MODES}}, {"_id": 0}).to_list(50000)
    opening, issued, closing = [], [], []
    pol_ids: set[str] = set()
    receipts: dict[str, Receipt] = {}
    off_amt: dict[str, float] = {}  # commission offset id → amount in this statement
    sett_ids: set[str] = set()
    for d in docs:
        p = Policy(**d)
        gross = p.fields.gross_premium
        if gross is None:
            continue
        pol_ids.add(p.id)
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
            if frm <= eff <= as_of and is_offset_entry(e.model_dump()) and e.settlement_id:
                off_amt[e.settlement_id] = round(off_amt.get(e.settlement_id, 0) + e.amount, 2)
            elif frm <= eff <= as_of:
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
    offsets = [OffsetLine(**{**o, "offset_amount": off_amt[o["id"]], "allocations": [a for a in o["allocations"] if a["policy_id"] in pol_ids]})
               async for o in db.commission_offsets.find({"id": {"$in": list(off_amt)}}, {"_id": 0})]
    offsets.sort(key=lambda o: (o.offset_on, o.ref))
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
    c_tot = round(sum(o.offset_amount for o in offsets), 2)
    a_tot = round(sum(a.amount for a in period_adj), 2)
    return PartnerStatement(
        partner_id=u["id"], partner_name=u["full_name"], partner_code=u["username"].upper(), period_from=frm, period_to=to, as_of=as_of,
        opening_lines=opening, opening_adjustments=adj_before, opening_total=o_tot, issued_lines=issued, issued_total=i_tot,
        receipts=rec, payments_total=p_tot, offsets=offsets, offsets_total=c_tot, adjustments=period_adj, adjustments_total=a_tot, closing_lines=closing,
        closing_adjustments=round(adj_before + a_tot, 2), closing_total=round(o_tot + i_tot - p_tot - c_tot + a_tot, 2),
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
    out = []
    for d in await db.partner_statements.find(q, {"_id": 0}).sort("generated_at", -1).to_list(1000):
        last = (d.get("emails") or [None])[-1]
        out.append(PartnerStatementSummary(**d, last_emailed_at=last and last["sent_at"], last_emailed_to=last and last["to"]))
    return out


async def _all_partners(frm: str, to: str, as_of: Optional[str], user: User) -> AllPartnerSummary:
    """Every partner's opening / issued / paid / adjustments / closing for one period (live figures, same rules as one statement)."""
    rows = []
    async for u in db.users.find({"role": "agent"}, {"_id": 0, "id": 1, "full_name": 1, "username": 1, "email": 1}).sort("full_name", 1):
        s = await build(PartnerStatementIn(partner_id=u["id"], period_from=frm, period_to=to, as_of=as_of), user, u)
        if any(abs(v) > 0.009 for v in (s.opening_total, s.issued_total, s.payments_total, s.offsets_total, s.adjustments_total, s.closing_total)) or s.pending_adjustments:
            rows.append(AllPartnerRow(partner_id=u["id"], partner_name=u["full_name"], partner_code=s.partner_code, partner_email=u.get("email"),
                                      opening_total=s.opening_total, issued_total=s.issued_total, payments_total=s.payments_total, offsets_total=s.offsets_total,
                                      adjustments_total=s.adjustments_total, closing_total=s.closing_total, pending_adjustments=s.pending_adjustments))
    tot = lambda k: round(sum(getattr(r, k) for r in rows), 2)  # noqa: E731
    totals = AllPartnerRow(partner_id="", partner_name="All partners", partner_code="", opening_total=tot("opening_total"), issued_total=tot("issued_total"),
                           payments_total=tot("payments_total"), offsets_total=tot("offsets_total"), adjustments_total=tot("adjustments_total"), closing_total=tot("closing_total"),
                           pending_adjustments=sum(r.pending_adjustments for r in rows))
    return AllPartnerSummary(period_from=frm, period_to=to, as_of=as_of or to, rows=rows, totals=totals)


@router.get("/all-partners", response_model=AllPartnerSummary)
async def all_partners(period_from: str, period_to: str, as_of: Optional[str] = None, user: User = Depends(access)):
    return await _all_partners(period_from, period_to, as_of, user)


@router.get("/all-partners/excel")
async def all_partners_excel(period_from: str, period_to: str, as_of: Optional[str] = None, user: User = Depends(access)):
    s = await _all_partners(period_from, period_to, as_of, user)
    return Response(all_partner_xlsx(s), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="Partner_Outstanding_{s.period_from}_to_{s.period_to}.xlsx"'})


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


@router.post("/{id}/email", response_model=StatementEmail)
async def email_statement(id: str, user: User = Depends(access)):
    """Send this saved statement's PDF to the partner's email on file (recipient from the user record only)."""
    s = await _load(id)
    u = await db.users.find_one({"id": s.partner_id}, {"_id": 0, "email": 1, "full_name": 1})
    to = (u or {}).get("email")
    if not to:
        raise HTTPException(status_code=400, detail=f"No email address on file for {s.partner_name} — Admin can add it in Users & Access")
    brand = from_name()
    period = f"{s.period_from[8:]}-{s.period_from[5:7]}-{s.period_from[:4]} to {s.period_to[8:]}-{s.period_to[5:7]}-{s.period_to[:4]}"
    row = lambda k, v, b=False: f'<tr><td style="padding:4px 12px 4px 0;color:#475569">{k}</td><td style="padding:4px 0;text-align:right;{"font-weight:bold;" if b else ""}">Rs. {v:,.2f}</td></tr>'  # noqa: E731
    html = (f'<table role="presentation" width="100%"><tr><td style="padding:24px;font-family:Arial,sans-serif;color:#0F2747">'
            f'<p>Dear {escape(s.partner_name)},</p>'
            f'<p>Please find attached your premium statement <strong>{escape(s.number or "")}</strong> for {escape(period)} (as of {escape(s.as_of)}).</p>'
            f'<table role="presentation" style="border-collapse:collapse;font-size:14px">'
            f'{row("Opening premium outstanding", s.opening_total)}{row("Policies issued this period", s.issued_total)}'
            f'{row("Payments received this period", s.payments_total)}{row("Commission offsets", s.offsets_total)}{row("Approved adjustments", s.adjustments_total)}'
            f'{row("Closing premium outstanding", s.closing_total, True)}</table>'
            f'<p>For any difference, please contact our accounts team.</p>'
            f'<p style="font-size:12px;color:#888">Sent by {escape(brand)}. We never ask for your password or card details by email.</p>'
            f'</td></tr></table>')
    eid = await send_email(to=to, subject=f"{brand} — Premium statement {s.number} ({period})", html=html,
                           attachments=[(f"{s.number}_{s.partner_code}.pdf", partner_statement_pdf(s))])
    e = StatementEmail(to=to, sent_by_name=user.full_name, email_id=eid)
    await db.partner_statements.update_one({"id": id}, {"$push": {"emails": e.model_dump()}})
    return e


@router.get("/{id}/excel")
async def get_excel(id: str, _: User = Depends(access)):
    s = await _load(id)
    return Response(partner_statement_xlsx(s), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{s.number}_{s.partner_code}.xlsx"'})
