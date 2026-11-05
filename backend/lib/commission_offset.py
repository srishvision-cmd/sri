"""Real-time commission offset: a verified policy's eligible unpaid commission payable (existing rules, untouched)
settles the partner's open premium outstanding, oldest policy first. Offset = min(eligible payable, open outstanding).

Each offset is one linked transaction (collection commission_offsets) + a payment entry on every settled policy
(reference "Commission offset CO-…", settlement_id = offset id). Commission statements pay only payable − offset.
Applied once per source policy (unique active index); corrections reverse it with an audit trail and re-apply.
Kept apart from recon receipts (premium_settlements) and broker / insurer remittances."""
import uuid
from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

from lib.db import db
from lib.history import history
from models.common import now_utc
from models.policy import NET_OF_COMMISSION, OUTSTANDING_MODES, PaymentEntry, Policy

IST = ZoneInfo("Asia/Kolkata")
REF = "Commission offset"
LIVE = {"is_deleted": {"$ne": True}, "status": {"$nin": ["duplicate", "uploaded", "processing", "failed"]}}
_indexed = False


async def _index() -> None:
    global _indexed
    if not _indexed:
        await db.commission_offsets.create_index("source_policy_id", unique=True, partialFilterExpression={"status": "active"}, name="one_active_offset")
        _indexed = True


def _pdate(p: Policy) -> str:
    return p.fields.issue_date or p.created_at.astimezone(IST).strftime("%Y-%m-%d")


async def eligible_payable(doc: dict) -> float:
    """Commission payable already calculated by the existing engine; 0 when not eligible (not verified, held, kept on the spot, already paid in a statement)."""
    from lib.commission import commissions_for
    if doc.get("is_deleted") or doc.get("status") != "verified" or doc.get("payment_mode") == NET_OF_COMMISSION or doc.get("commission_statement_id"):
        return 0.0
    c = (await commissions_for([doc])).get(doc["id"])
    return round(c.payable, 2) if c and not c.held and (c.payable or 0) > 0 else 0.0


async def active_offset(source_id: str) -> Optional[dict]:
    return await db.commission_offsets.find_one({"source_policy_id": source_id, "status": "active"}, {"_id": 0})


async def offset_map(source_ids: list[str]) -> dict[str, float]:
    """Active offset amount per source policy (for commission statements: pay payable − offset)."""
    return {o["source_policy_id"]: o["offset_amount"] async for o in db.commission_offsets.find({"source_policy_id": {"$in": source_ids}, "status": "active"}, {"_id": 0})}


async def _apply(doc: dict, payable: float, by_name: str, reason: str = "") -> Optional[dict]:
    await _index()
    outs = []
    for d in await db.policies.find({**LIVE, "agent_id": doc["agent_id"], "payment_mode": {"$in": OUTSTANDING_MODES}}, {"_id": 0, "history": 0}).sort("created_at", 1).to_list(5000):
        p = Policy(**d)
        if (p.outstanding or 0) > 0.009:
            outs.append(p)
    budget, allocs = payable, []
    for p in outs:  # oldest open premium first — same order as recorded partner payments
        if budget <= 0.009:
            break
        amt = round(min(budget, p.outstanding), 2)
        budget = round(budget - amt, 2)
        allocs.append({"policy_id": p.id, "policy_number": p.fields.policy_number or p.fields.vehicle_reg_no, "policy_date": _pdate(p),
                       "before": round(p.outstanding, 2), "amount": amt, "after": round(p.outstanding - amt, 2)})
    if not allocs:
        return None
    src = Policy(**doc)
    now = now_utc()
    total = round(sum(a["amount"] for a in allocs), 2)
    o = {"id": str(uuid.uuid4()), "ref": f"CO-{now.astimezone(IST):%Y%m%d}-{uuid.uuid4().hex[:6].upper()}", "agent_id": doc["agent_id"], "agent_name": doc.get("agent_name"),
         "source_policy_id": doc["id"], "source_policy_number": src.fields.policy_number or src.fields.vehicle_reg_no, "source_policy_date": _pdate(src),
         "eligible_commission": payable, "offset_amount": total, "commission_remaining": round(payable - total, 2),
         "outstanding_before": round(sum(a["before"] for a in allocs), 2), "outstanding_after": round(sum(a["after"] for a in allocs), 2),
         "allocations": allocs, "offset_on": now.astimezone(IST).strftime("%Y-%m-%d"), "status": "active", "created_at": now, "created_by_name": by_name, "reason": reason,
         "audit": [{"at": now, "by_name": by_name, "action": "applied", "reason": reason}]}
    try:
        await db.commission_offsets.insert_one(dict(o))
    except Exception:  # noqa: BLE001 — another request applied it first (unique active index): never twice
        return None
    for a in allocs:
        e = PaymentEntry(amount=a["amount"], reference=f"{REF} {o['ref']} · commission of {o['source_policy_number']}", paid_on=o["offset_on"],
                         recorded_by_name=by_name, settlement_id=o["id"])
        await db.policies.update_one({"id": a["policy_id"]}, {"$push": {"payments": e.model_dump(), "history": {**history(None, "Commission offset applied", f"₹{a['amount']:,.2f} · {o['ref']} from {o['source_policy_number']}"), "by_name": by_name}},
                                                           "$set": {"updated_at": now}})
    if allocs[0]["after"] <= 0.009:  # the partner's oldest open premium is now fully cleared → alert Accounts
        await _alert(o, allocs[0])
    return o


async def _alert(o: dict, oldest: dict) -> None:
    a = {"id": str(uuid.uuid4()), "offset_id": o["id"], "ref": o["ref"], "agent_id": o["agent_id"], "agent_name": o.get("agent_name"),
         "source_policy_number": o["source_policy_number"], "cleared_policy_number": oldest["policy_number"], "cleared_policy_date": oldest["policy_date"],
         "cleared_amount": oldest["amount"], "offset_amount": o["offset_amount"], "created_at": o["created_at"], "read_by": []}
    await db.offset_alerts.insert_one(dict(a))
    try:  # email every Accounts user who has the Partner Statements right and an email on file — never blocks the offset
        from html import escape
        from lib.email import send_email
        to = [u["email"] async for u in db.users.find({"role": "accounts", "active": True, "can_partner_statements": True, "email": {"$nin": [None, ""]}}, {"_id": 0, "email": 1})]
        html = (f'<table role="presentation" width="100%"><tr><td style="padding:24px;font-family:Arial,sans-serif;color:#0F2747">'
                f'<p>Commission offset <strong>{escape(o["ref"])}</strong> fully cleared the oldest open premium of <strong>{escape(o.get("agent_name") or "")}</strong>.</p>'
                f'<p>Policy {escape(oldest["policy_number"] or "-")} (dated {escape(oldest["policy_date"])}) — Rs. {oldest["amount"]:,.2f} settled from the commission of policy '
                f'{escape(o["source_policy_number"] or "-")}. Total offset Rs. {o["offset_amount"]:,.2f}; commission still payable Rs. {o["commission_remaining"]:,.2f}.</p>'
                f'<p style="font-size:12px;color:#888">Automatic alert from the policy MIS.</p></td></tr></table>')
        for t in to:
            await send_email(to=t, subject=f"Commission offset cleared {o.get('agent_name')}'s oldest outstanding", html=html)
    except Exception as e:  # noqa: BLE001
        import logging
        logging.getLogger(__name__).warning(f"offset alert email failed: {e}")


async def reverse_offset(offset_id: str, by_name: str, reason: str) -> bool:
    o = await db.commission_offsets.find_one({"id": offset_id, "status": "active"}, {"_id": 0})
    if not o:
        return False
    now = now_utc()
    await db.policies.update_many({"id": {"$in": [a["policy_id"] for a in o["allocations"]]}, "payments.settlement_id": offset_id},
                                  {"$pull": {"payments": {"settlement_id": offset_id}},
                                   "$push": {"history": {**history(None, "Commission offset reversed", f"{o['ref']} · {reason}"), "by_name": by_name}}, "$set": {"updated_at": now}})
    await db.commission_offsets.update_one({"id": offset_id}, {"$set": {"status": "reversed", "reversed_at": now, "reversed_by_name": by_name, "reverse_reason": reason},
                                                               "$push": {"audit": {"at": now, "by_name": by_name, "action": "reversed", "reason": reason}}})
    return True


async def reconcile_policy(policy_id: str, by_name: str, reason: str) -> None:
    """Keep the source policy's offset equal to min(current eligible payable, open outstanding): reverse + re-apply when it drifted."""
    doc = await db.policies.find_one({"id": policy_id}, {"_id": 0, "history": 0})
    cur = await active_offset(policy_id)
    if doc and doc.get("commission_statement_id") and cur:
        return  # commission already settled in a statement around this offset — leave it as paid
    payable = await eligible_payable(doc) if doc else 0.0
    if cur:
        stale = payable < cur["offset_amount"] - 0.009 or abs(payable - cur["eligible_commission"]) > 0.009
        if not stale and cur["commission_remaining"] <= 0.009:
            return
        if not stale and not await _has_open(cur["agent_id"]):
            return
        await reverse_offset(cur["id"], by_name, f"recalculated — {reason}")
    if payable > 0:
        await _apply(doc, payable, by_name, reason)


async def _has_open(agent_id: str) -> bool:
    async for d in db.policies.find({**LIVE, "agent_id": agent_id, "payment_mode": {"$in": OUTSTANDING_MODES}}, {"_id": 0, "history": 0}):
        if (Policy(**d).outstanding or 0) > 0.009:
            return True
    return False


async def sweep_agent(agent_id: Optional[str], by_name: str, reason: str) -> None:
    """Re-check every verified, not-yet-paid commission of the partner (oldest first)."""
    if not agent_id:
        return
    ids = [d["id"] for d in await db.policies.find({"agent_id": agent_id, "status": "verified", "is_deleted": {"$ne": True}, "commission_statement_id": None},
                                                   {"_id": 0, "id": 1}).sort("created_at", 1).to_list(5000)]
    # sources that were un-verified / deleted / corrected since: their active offset is reversed by reconcile
    ids += [o["source_policy_id"] async for o in db.commission_offsets.find({"agent_id": agent_id, "status": "active"}, {"_id": 0, "source_policy_id": 1}) if o["source_policy_id"] not in ids]
    for pid in ids:
        await reconcile_policy(pid, by_name, reason)


async def on_policy_removed(policy_id: str, agent_id: Optional[str], by_name: str) -> None:
    """Policy deleted: reverse its own offset and any offset that settled its premium, then re-apply what is still valid."""
    async for o in db.commission_offsets.find({"status": "active", "$or": [{"source_policy_id": policy_id}, {"allocations.policy_id": policy_id}]}, {"_id": 0, "id": 1}):
        await reverse_offset(o["id"], by_name, "policy deleted")
    await sweep_agent(agent_id, by_name, "policy deleted")


def is_offset_entry(e: dict) -> bool:
    return (e.get("reference") or "").startswith(REF)


def as_date(v) -> str:
    return v.astimezone(IST).strftime("%Y-%m-%d") if isinstance(v, datetime) else str(v)


async def initial_sweep() -> None:
    """Go-live: apply offsets once for every partner from commission already calculated (re-runs are harmless — applied once)."""
    if await db.migrations.find_one({"id": "commission_offsets_initial_v1"}):
        return
    async for u in db.users.find({"role": "agent"}, {"_id": 0, "id": 1}):
        await sweep_agent(u["id"], "System (go-live)", "initial offset of commission already earned")
    await db.migrations.update_one({"id": "commission_offsets_initial_v1"}, {"$set": {"id": "commission_offsets_initial_v1", "at": now_utc()}}, upsert=True)
