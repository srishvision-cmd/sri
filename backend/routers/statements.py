from datetime import date, datetime, timedelta
from typing import List, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response

from lib.auth import current_user, require_roles
from lib.commission import commissions_for
from lib.db import db
from lib.statement_docs import statement_pdf, statement_xlsx
from models.common import now_utc
from routers.recon import allocate_stale_batches
from models.policy import NET_OF_COMMISSION, OUTSTANDING_MODES, Policy
from models.statement import (CommissionStatement, NotIncludedLine, OnSpotLine, OutstandingLine, StatementAudit, StatementDecisionIn, StatementGenerateIn, StatementLine,
                              StatementPaidIn, StatementRejectIn)
from models.user import User
from lib.history import history
from lib.onspot_ledger import refresh_agent
from lib.statement_adjust import record_adjustments, reverse_adjustments

router = APIRouter(tags=["statements"])
admin_only = require_roles("admin")
IST = ZoneInfo("Asia/Kolkata")
AGENT_VISIBLE = ("approved", "paid")  # agents never see a statement before it is approved
OPEN = ("pending_approval", "approved")  # statements that still hold the agent's policies


def _audit(user: User, action: str, note: Optional[str] = None) -> dict:
    return StatementAudit(action=action, by_id=user.id, by_name=user.full_name, by_role=user.role, note=(note or "").strip() or None).model_dump()


LIVE = {"is_deleted": {"$ne": True}, "status": {"$nin": ["duplicate", "uploaded", "processing", "failed"]}}


def period_range(body: StatementGenerateIn) -> tuple[str, str]:
    try:
        if body.period_type == "custom":
            f, t = date.fromisoformat(body.from_date or ""), date.fromisoformat(body.to_date or "")
        else:
            ref = date.fromisoformat(body.ref_date) if body.ref_date else datetime.now(IST).date()
            if body.period_type == "daily":
                f = t = ref
            elif body.period_type == "weekly":
                f = ref - timedelta(days=ref.weekday())
                t = f + timedelta(days=6)
            else:
                f = ref.replace(day=1)
                t = (f.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)
    except ValueError:
        raise HTTPException(status_code=400, detail="Enter valid dates")
    if f > t:
        raise HTTPException(status_code=400, detail="'From' date must be on or before 'To' date")
    return f.isoformat(), t.isoformat()


def _utc_bounds(f: str, t: str) -> tuple[datetime, datetime]:
    start = datetime.combine(date.fromisoformat(f), datetime.min.time(), IST)
    end = datetime.combine(date.fromisoformat(t), datetime.min.time(), IST) + timedelta(days=1)
    return start.astimezone(ZoneInfo("UTC")), end.astimezone(ZoneInfo("UTC"))


async def _load(id: str, user: User) -> CommissionStatement:
    doc = await db.commission_statements.find_one({"id": id}, {"_id": 0})
    if not doc or (user.role != "admin" and doc["agent_id"] != user.id):
        raise HTTPException(status_code=404, detail="Statement not found")
    if user.role == "agent" and doc.get("status") not in AGENT_VISIBLE:
        raise HTTPException(status_code=404, detail="Statement not found")
    if user.role == "backoffice":
        raise HTTPException(status_code=403, detail="Not allowed")
    s = CommissionStatement(**doc)
    missing = [l for l in s.lines if not l.commission_rate and l.payable > 0]
    if missing:  # statements made before the % column: show the rate the grid gives these policies
        docs = await db.policies.find({"id": {"$in": [l.policy_id for l in missing]}}, {"_id": 0}).to_list(5000)
        comm = await commissions_for(docs)
        for l in missing:
            c = comm.get(l.policy_id)
            l.commission_rate = c.payable_rate if c else None
    return s


@router.post("/statements", response_model=CommissionStatement)
async def generate(body: StatementGenerateIn, user: User = Depends(admin_only)):
    await allocate_stale_batches(body.agent_id)  # a batch "paid at upload" must be on the policies before the outstanding is read
    agent = await db.users.find_one({"id": body.agent_id, "role": "agent"}, {"_id": 0})
    if not agent:
        raise HTTPException(status_code=404, detail="Partner not found")
    if await db.commission_statements.find_one({"agent_id": body.agent_id, "status": {"$in": OPEN}}, {"_id": 1}):
        raise HTTPException(status_code=409, detail="This partner already has a statement pending approval / payment — finish, reject or delete it first")
    f, t = period_range(body)
    start, end = _utc_bounds(f, t)
    await refresh_agent(body.agent_id)  # On-Spot excess / adjustments as of now

    docs = await db.policies.find(
        {**LIVE, "agent_id": body.agent_id, "commission_statement_id": None,
         "$or": [{"mis_at": {"$gte": start, "$lt": end}}, {"mis_at": None, "created_at": {"$gte": start, "$lt": end}}]},  # Month Extension → allocated month
        {"_id": 0},
    ).sort("created_at", 1).to_list(5000)
    comm = await commissions_for(docs)
    from lib.commission_offset import offset_map
    offs = await offset_map([d["id"] for d in docs])  # commission already offset against premium outstanding is never paid out again
    lines, skipped, onspot = [], [], []
    for d in docs:
        c = comm.get(d["id"])
        fl = Policy(**d).fields
        if d.get("payment_mode") == NET_OF_COMMISSION:  # commission already kept on the spot — shown, never paid again
            led = d.get("onspot_ledger") if d.get("onspot_deposits") else None
            over, bal = (float(led.get("excess") or 0), float(led.get("excess_balance") or 0)) if led else (0.0, 0.0)
            onspot.append(OnSpotLine(policy_id=d["id"], policy_number=fl.policy_number, reg_no=fl.vehicle_reg_no, insured_name=fl.insured_name, insurer=fl.insurer,
                                     gross_premium=fl.gross_premium, commission_kept=round(c.payable, 2) if c and c.payable is not None else None,
                                     excess_received=round(over, 2), excess_balance=round(bal, 2), excess_note="Excess payment received" if over > 0 else None))
            continue
        off = offs.get(d["id"], 0.0)
        if c and off and (c.payable or 0) - off <= 0.009:
            skipped.append(NotIncludedLine(policy_id=d["id"], policy_number=fl.policy_number, reg_no=fl.vehicle_reg_no, insured_name=fl.insured_name,
                                           insurer=fl.insurer, product=fl.product_category, payment_mode=d.get("payment_mode"),
                                           reason=f"Commission ₹{c.payable:,.2f} fully offset against premium outstanding"))
            continue
        why = (None if c and (c.payable or 0) > 0
               else (c.note if c and c.note else "Commission on hold for this partner" if c and c.held
                     else "No payable rate matched for this partner — set / fix the payable rule, then delete & regenerate"))
        if why:  # listed in "Not included" instead of silently dropping out; never locked to this statement
            skipped.append(NotIncludedLine(policy_id=d["id"], policy_number=fl.policy_number, reg_no=fl.vehicle_reg_no, insured_name=fl.insured_name,
                                           insurer=fl.insurer, product=fl.product_category, payment_mode=d.get("payment_mode"), reason=why))
        else:
            lines.append(StatementLine(policy_id=d["id"], policy_number=fl.policy_number, reg_no=fl.vehicle_reg_no, insured_name=fl.insured_name,
                                       insurer=fl.insurer, product=fl.product_category, start_date=fl.start_date, net_premium=fl.net_premium,
                                       payable=round(c.payable - off, 2), rule_name=c.payable_rule_name + (f" · ₹{off:,.2f} offset against premium" if off else "") if c.payable_rule_name else None,
                                       commission_rate=(c.payable_rate or "") + (" (capped at receivable)" if c.capped else "") or None))

    # commission already paid on a policy whose cheque later bounced → deducted here (auditable commission_reversals)
    revs = await db.commission_reversals.find({"agent_id": body.agent_id, "applied_statement_id": None, "voided": {"$ne": True}}, {"_id": 0}).to_list(500)
    for r in revs:
        lines.append(StatementLine(policy_id=r["policy_id"], policy_number=r.get("policy_number"), payable=-round(r["amount"], 2),
                                   rule_name=f"Reversal — {r['reason']} (paid in {r.get('statement_no') or '-'})"))
    out_docs = await db.policies.find({**LIVE, "agent_id": body.agent_id, "payment_mode": {"$in": OUTSTANDING_MODES}}, {"_id": 0}).sort("created_at", 1).to_list(5000)
    total_payable = round(sum(l.payable for l in lines), 2)
    budget = max(total_payable, 0)
    outs = []
    for d in out_docs:
        p = Policy(**d)
        if (p.outstanding or 0) <= 0:
            continue
        ded = round(min(budget, p.outstanding), 2)
        budget = round(budget - ded, 2)
        outs.append(OutstandingLine(policy_id=p.id, policy_number=p.fields.policy_number, reg_no=p.fields.vehicle_reg_no, insured_name=p.fields.insured_name,
                                    payment_mode=p.payment_mode, gross_premium=p.fields.gross_premium, outstanding=p.outstanding, deducted=ded))
    if not lines and not outs and not onspot:
        raise HTTPException(status_code=400, detail="No commission or outstanding for this partner in the selected period")
    total_out = round(sum(o.outstanding for o in outs), 2)
    deducted = round(sum(o.deducted for o in outs), 2)
    seq = await db.commission_statements.count_documents({"number": {"$regex": f"^CS-{f[:7].replace('-', '')}-"}}) + 1
    s = CommissionStatement(
        number=f"CS-{f[:7].replace('-', '')}-{seq:04d}", agent_id=agent["id"], agent_name=agent["full_name"], agent_code=agent["username"].upper(),
        branch=agent.get("branch"), period_type=body.period_type, from_date=f, to_date=t, lines=lines, outstanding_lines=outs, not_included=skipped,
        onspot_lines=onspot, onspot_excess_payable=round(sum(o.excess_balance for o in onspot), 2),
        total_payable=total_payable, total_outstanding=total_out, outstanding_deducted=deducted,
        outstanding_balance=round(total_out - deducted, 2), net_payable=round(total_payable - deducted, 2), created_by_name=user.full_name,
        status="pending_approval", approval_log=[StatementAudit(**_audit(user, "generated"))],
    )
    await db.commission_statements.insert_one(s.model_dump())
    if lines:  # lock these policies so they are never paid twice (reversal lines keep their original statement link)
        await db.policies.update_many({"id": {"$in": [l.policy_id for l in lines if l.payable > 0]}}, {"$set": {"commission_statement_id": s.id, "commission_statement_no": s.number}})
    if revs:
        await db.commission_reversals.update_many({"id": {"$in": [r["id"] for r in revs]}}, {"$set": {"applied_statement_id": s.id, "applied_statement_no": s.number}})
    await record_adjustments(s.model_dump(), user.full_name)  # deducted premium settles the outstanding now (reversed if deleted)
    return s


@router.get("/statements", response_model=List[CommissionStatement])
async def list_statements(agent_id: Optional[str] = None, status: Optional[str] = None, user: User = Depends(current_user)):
    if user.role == "backoffice":
        raise HTTPException(status_code=403, detail="Not allowed")
    q: dict = {"agent_id": user.id} if user.role == "agent" else ({"agent_id": agent_id} if agent_id else {})
    if status:
        q["status"] = status
    if user.role == "agent":
        q["status"] = {"$in": [x for x in AGENT_VISIBLE if not status or x == status]}
    return [CommissionStatement(**d) for d in await db.commission_statements.find(q, {"_id": 0}).sort("created_at", -1).to_list(2000)]


@router.get("/statements/{id}", response_model=CommissionStatement)
async def get_statement(id: str, user: User = Depends(current_user)):
    return await _load(id, user)


@router.get("/statements/{id}/pdf")
async def get_pdf(id: str, user: User = Depends(current_user)):
    s = await _load(id, user)
    return Response(statement_pdf(s), media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{s.number}_{s.agent_code}.pdf"'})


@router.get("/statements/{id}/excel")
async def get_excel(id: str, user: User = Depends(current_user)):
    s = await _load(id, user)
    return Response(statement_xlsx(s), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{s.number}_{s.agent_code}.xlsx"'})


@router.post("/statements/{id}/paid", response_model=CommissionStatement)
async def mark_paid(id: str, body: StatementPaidIn, user: User = Depends(admin_only)):
    s = await _load(id, user)
    if s.status != "approved":
        raise HTTPException(status_code=409, detail="Only an approved statement can be paid" if s.status != "paid" else "Statement is already marked paid")
    res = await db.commission_statements.update_one(
        {"id": id, "status": "approved"},
        {"$set": {"status": "paid", "paid_date": body.paid_date, "utr": body.utr.strip(), "paid_by_name": user.full_name},
         "$push": {"approval_log": _audit(user, "paid", f"{body.paid_date} · UTR {body.utr.strip()}")}},
    )
    if not res.modified_count:
        raise HTTPException(status_code=409, detail="Statement is no longer approved — refresh")
    note = f"{s.number} · {body.paid_date} · UTR {body.utr.strip()}"
    await db.policies.update_many(
        {"id": {"$in": [l.policy_id for l in s.lines if l.payable > 0]}},
        {"$set": {"commission_paid": True, "commission_paid_date": body.paid_date, "commission_utr": body.utr.strip(), "updated_at": now_utc()},
         "$push": {"history": history(user, "Commission paid", note)}},
    )
    await record_adjustments(s.model_dump(), user.full_name, body.paid_date)  # older statements: deduction not yet recorded
    return await _load(id, user)


@router.delete("/statements/{id}")
async def delete_statement(id: str, user: User = Depends(admin_only)):
    await db.commission_reversals.update_many({"applied_statement_id": id}, {"$set": {"applied_statement_id": None, "applied_statement_no": None}})
    s = await _load(id, user)
    if s.status == "paid":
        raise HTTPException(status_code=409, detail="Paid statements cannot be deleted")
    if s.status != "rejected":  # a rejected statement already released its policies
        await _release(s, user)
    await db.commission_statements.delete_one({"id": id})
    return {"ok": True}


async def _release(s: CommissionStatement, user: User) -> None:
    """Free the statement's policies for a new statement and undo its outstanding deductions."""
    await db.policies.update_many({"commission_statement_id": s.id}, {"$set": {"commission_statement_id": None, "commission_statement_no": None}})
    await reverse_adjustments(s.model_dump(), user)


@router.post("/statements/{id}/approve", response_model=CommissionStatement)
async def approve(id: str, body: StatementDecisionIn, user: User = Depends(admin_only)):
    """Authorised approver (admin) approves a pending statement — only then can it be shared with the agent and paid."""
    now = now_utc()
    res = await db.commission_statements.update_one(
        {"id": id, "status": "pending_approval"},
        {"$set": {"status": "approved", "approved_by_name": user.full_name, "approved_at": now}, "$push": {"approval_log": _audit(user, "approved", body.note)}})
    if not res.modified_count:
        raise HTTPException(status_code=409, detail="Only a statement pending approval can be approved")
    return await _load(id, user)


@router.post("/statements/{id}/reject", response_model=CommissionStatement)
async def reject(id: str, body: StatementRejectIn, user: User = Depends(admin_only)):
    """Reject with a reason: the policies are released (a corrected statement can be generated); the record stays for audit."""
    s = await _load(id, user)
    res = await db.commission_statements.update_one(
        {"id": id, "status": "pending_approval"}, {"$set": {"status": "rejected"}, "$push": {"approval_log": _audit(user, "rejected", body.note)}})
    if not res.modified_count:
        raise HTTPException(status_code=409, detail="Only a statement pending approval can be rejected")
    await _release(s, user)
    return await _load(id, user)
