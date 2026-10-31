"""On-Spot (Net of Commission) cases: UTR / screenshot proof and admin bank confirmation."""
import logging
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from lib.auth import current_user, require_roles
from lib.commission import commissions_for
from lib.dates import today_iso
from lib.db import db
from lib.onspot_ledger import agent_ledgers, describe, refresh_agent, tracked_agents
from lib.storage import get_object
from models.common import now_utc
from models.policy import NET_OF_COMMISSION, OnSpotCheckIn, OnSpotDepositIn, OnSpotExcessRow, OnSpotRow, PaymentEntry, Policy
from models.user import User
from routers.policies import PolicyFilters, history, load_scoped, read_proof, reviewers, store_proof

logger = logging.getLogger(__name__)
router = APIRouter()
admin_only = require_roles("admin")


@router.get("/onspot", response_model=List[OnSpotRow])
async def list_onspot(status: Optional[str] = None, _: User = Depends(admin_only)):
    q: dict = {"payment_mode": NET_OF_COMMISSION, "is_deleted": {"$ne": True}}
    if status == "pending":
        q["onspot_status"] = {"$in": ["pending", None]}
    elif status:
        q["onspot_status"] = status
    docs = await db.policies.find(q, {"_id": 0}).sort("created_at", -1).to_list(2000)
    comm = await commissions_for(docs)
    rows = []
    for d in docs:
        p = Policy(**d)
        c = comm.get(p.id)
        pay = c.payable if c else None
        gross = p.fields.gross_premium
        led = p.onspot_ledger if p.onspot_deposits else None
        rows.append(OnSpotRow(
            policy_id=p.id, policy_number=p.fields.policy_number, insured_name=p.fields.insured_name, reg_no=p.fields.vehicle_reg_no,
            insurer=p.fields.insurer, agent_name=p.agent_name, agent_code=p.agent_code, gross_premium=gross, commission=pay,
            expected_amount=round(gross - (pay or 0), 2) if gross is not None else None, reference=p.onspot_reference,
            deposited=led.deposited if led else None, outstanding=led.outstanding if led else None, excess=led.excess_balance if led else None,
            recon_status=led.recon_status if led else None, last_paid_on=led.last_paid_on if led else None,
            has_proof=p.has_onspot_proof, status=p.onspot_status or "pending", checked_by_name=p.onspot_checked_by_name,
            checked_at=p.onspot_checked_at, note=p.onspot_note, uploaded_at=p.created_at,
        ))
    return rows


@router.put("/policies/{id}/onspot-check", response_model=Policy)
async def check_onspot(id: str, body: OnSpotCheckIn, user: User = Depends(admin_only)):
    doc = await load_scoped(id, user)
    if doc.get("payment_mode") != NET_OF_COMMISSION:
        raise HTTPException(status_code=400, detail="Only On-Spot (Net of Commission) policies are bank-checked here")
    label = {"confirmed": "Bank confirmed", "not_received": "Not received in bank", "pending": "Back to pending"}[body.status]
    await db.policies.update_one({"id": id}, {
        "$set": {"onspot_status": body.status, "onspot_note": (body.note or "").strip() or None, "onspot_checked_by_name": user.full_name,
                 "onspot_checked_at": now_utc(), "updated_at": now_utc()},
        "$push": {"history": history(user, "On-Spot bank check", label + (f" · {body.note}" if body.note else ""))},
    })
    return Policy(**await load_scoped(id, user))


@router.post("/policies/{id}/onspot-proof", response_model=Policy)
async def add_onspot_proof(id: str, reference: Optional[str] = Form(None), proof: Optional[UploadFile] = File(None), user: User = Depends(reviewers)):
    """Add / replace the UTR or screenshot later (e.g. mode switched to On-Spot after upload)."""
    doc = await load_scoped(id, user)
    if doc.get("payment_mode") != NET_OF_COMMISSION:
        raise HTTPException(status_code=400, detail="Set the payment mode to On-Spot (Net of Commission) first")
    data = await read_proof(proof)
    ref = (reference or "").strip().upper()
    if not ref and not data:
        raise HTTPException(status_code=400, detail="Give the UTR / receipt no. or a screenshot")
    upd: dict = {"updated_at": now_utc(), "onspot_status": "pending" if doc.get("onspot_status") == "not_received" else doc.get("onspot_status") or "pending"}
    if ref:
        upd["onspot_reference"] = ref
    if data:
        upd.update(onspot_proof_path=await store_proof(doc["agent_id"], id, data), has_onspot_proof=True)
    await db.policies.update_one({"id": id}, {"$set": upd, "$push": {"history": history(user, "On-Spot proof added", ref or "screenshot")}})
    return Policy(**await load_scoped(id, user))


@router.get("/policies/{id}/onspot-proof")
async def get_onspot_proof(id: str, user: User = Depends(reviewers)):
    doc = await load_scoped(id, user)
    if not doc.get("onspot_proof_path"):
        raise HTTPException(status_code=404, detail="No payment screenshot for this policy")
    try:
        data, mime = await get_object(doc["onspot_proof_path"])
    except Exception:
        logger.exception("On-spot proof download failed")
        raise HTTPException(status_code=502, detail="Could not load the screenshot from storage")
    return Response(content=data, media_type=mime or "application/octet-stream", headers={"Cache-Control": "private, max-age=300"})


# ---------- On-Spot deposits: excess above the net payable is accepted, held per partner + policy and auto-adjusted ----------

async def _onspot_doc(id: str, user: User) -> dict:
    doc = await load_scoped(id, user)
    if doc.get("payment_mode") != NET_OF_COMMISSION:
        raise HTTPException(status_code=400, detail="Deposits are recorded here only for On-Spot (Net of Commission) policies")
    if (doc.get("fields") or {}).get("gross_premium") is None:
        raise HTTPException(status_code=400, detail="Total premium is not captured yet — save it before recording the deposit")
    return doc


async def _after_change(id: str, agent_id: str, user: User, action: str, note: str) -> Policy:
    led = await refresh_agent(agent_id)  # full partner recompute — no duplicate adjustments
    pos = led.get(id)
    await db.policies.update_one({"id": id}, {"$push": {"history": history(user, action, note + (f" → {describe(pos)}" if pos else ""))}, "$set": {"updated_at": now_utc()}})
    return Policy(**await load_scoped(id, user))


@router.post("/policies/{id}/onspot-deposits", response_model=Policy)
async def add_onspot_deposit(id: str, body: OnSpotDepositIn, user: User = Depends(reviewers)):
    """No upper limit: a deposit above the net payable is accepted and the extra is held as the partner's excess."""
    doc = await _onspot_doc(id, user)
    entry = PaymentEntry(amount=round(body.amount, 2), reference=(body.reference or "").strip() or None, paid_on=body.paid_on or today_iso(), recorded_by_name=user.full_name)
    await db.policies.update_one({"id": id}, {"$push": {"onspot_deposits": entry.model_dump()}})
    return await _after_change(id, doc["agent_id"], user, "On-Spot deposit recorded", f"₹{entry.amount:,.2f}" + (f" · {entry.reference}" if entry.reference else ""))


@router.put("/policies/{id}/onspot-deposits/{entry_id}", response_model=Policy)
async def edit_onspot_deposit(id: str, entry_id: str, body: OnSpotDepositIn, user: User = Depends(admin_only)):
    doc = await _onspot_doc(id, user)
    old = next((p for p in doc.get("onspot_deposits") or [] if p.get("id") == entry_id), None)
    if not old:
        raise HTTPException(status_code=404, detail="Deposit entry not found")
    sets = {"onspot_deposits.$.amount": round(body.amount, 2), "onspot_deposits.$.reference": (body.reference or "").strip() or None}
    if body.paid_on:
        sets["onspot_deposits.$.paid_on"] = body.paid_on
    await db.policies.update_one({"id": id, "onspot_deposits.id": entry_id}, {"$set": sets})
    return await _after_change(id, doc["agent_id"], user, "On-Spot deposit edited", f"₹{float(old['amount']):,.2f} → ₹{body.amount:,.2f}")


@router.delete("/policies/{id}/onspot-deposits/{entry_id}", response_model=Policy)
async def delete_onspot_deposit(id: str, entry_id: str, user: User = Depends(admin_only)):
    doc = await load_scoped(id, user)
    old = next((p for p in doc.get("onspot_deposits") or [] if p.get("id") == entry_id), None)
    if not old:
        raise HTTPException(status_code=404, detail="Deposit entry not found")
    await db.policies.update_one({"id": id}, {"$pull": {"onspot_deposits": {"id": entry_id}}})
    return await _after_change(id, doc["agent_id"], user, "On-Spot deposit removed", f"₹{float(old['amount']):,.2f}")


@router.get("/onspot/excess", response_model=List[OnSpotExcessRow])
async def onspot_excess(filters: PolicyFilters = Depends(), user: User = Depends(current_user)):
    """On-Spot cases that were overpaid (Outstanding Report 'Excess'), scoped like the rest of the MIS."""
    query = filters.query(user)
    rows: List[OnSpotExcessRow] = []
    for agent_id in await tracked_agents(query):
        docs, led = await agent_ledgers(agent_id)  # allocation always uses the partner's full set of cases
        visible = {d["id"] for d in await db.policies.find({"$and": [query, {"agent_id": agent_id}]} if query else {"agent_id": agent_id}, {"_id": 0, "id": 1}).to_list(20000)}
        for d in docs:
            l = led.get(d["id"])
            if not l or l.excess <= 0 or d["id"] not in visible:
                continue
            rows.append(OnSpotExcessRow(policy_id=d["id"], policy_number=(d.get("fields") or {}).get("policy_number"), insured_name=(d.get("fields") or {}).get("insured_name"),
                                        agent_id=agent_id, agent_name=d["agent_name"], agent_code=d["agent_code"], net_payable=l.net_payable, deposited=l.deposited,
                                        excess=l.excess, adjusted=round(l.excess - l.excess_balance, 2), excess_balance=l.excess_balance, adjusted_to=l.adjusted_to))
    return rows
