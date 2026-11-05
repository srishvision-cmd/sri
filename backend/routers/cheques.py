"""Cheque payments: Pending Clearance → Cleared / Bounced. Admin + Accounts update; others read within their scope.
Cleared → commission eligible under the existing rules. Bounced → policy "Cancelled – Cheque Bounced", commission ₹0
(lib/commission.cheque_gate), offsets reversed, commission already paid in a statement reversed through an auditable
commission_reversals entry (deducted in the partner's next commission statement). Bounced cheques never create premium
outstanding and never reactivate the policy. Separate from insurer / broker remittance."""
import uuid
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from lib.auth import current_user
from lib.commission_offset import sweep_agent
from lib.db import db
from lib.history import history
from models.common import UtcDatetime, now_utc
from models.policy import Cancellation, ChequeEvent, ChequeInfo
from models.user import User
from routers.policies import NOT_DELETED, scope_filter

router = APIRouter(prefix="/cheques", tags=["cheques"])


class ChequeRow(BaseModel):
    policy_id: str
    policy_number: Optional[str] = None
    reg_no: Optional[str] = None
    insured_name: Optional[str] = None
    insurer: Optional[str] = None
    agent_id: Optional[str] = None
    agent_name: Optional[str] = None
    agent_code: Optional[str] = None
    gross_premium: Optional[float] = None
    policy_status: str
    cancelled: bool = False
    cheque: Optional[ChequeInfo] = None  # None = old Cheque policy without details yet


class ChequeDetailsIn(BaseModel):
    number: str = Field(min_length=1, max_length=40)
    date: Optional[str] = None
    amount: Optional[float] = None
    bank: Optional[str] = None


class ChequeStatusIn(BaseModel):
    status: Literal["Cleared", "Bounced"]
    reason: Optional[str] = None


class ChequeAlert(BaseModel):
    id: str
    policy_id: str
    policy_number: Optional[str] = None
    agent_id: Optional[str] = None
    agent_name: Optional[str] = None
    cheque_number: str
    status: str
    reason: Optional[str] = None
    by_name: str
    at: UtcDatetime
    read: bool = False


def _scope(user: User) -> dict:
    if user.role in ("admin", "accounts"):
        return {}
    return scope_filter(user)  # agent: own policies; backoffice: existing scope


def _manager(user: User) -> None:
    if user.role not in ("admin", "accounts"):
        raise HTTPException(status_code=403, detail="Only Admin and Accounts can update cheque status")


def _row(d: dict) -> ChequeRow:
    f = d.get("fields") or {}
    return ChequeRow(policy_id=d["id"], policy_number=f.get("policy_number"), reg_no=f.get("vehicle_reg_no"), insured_name=f.get("insured_name"), insurer=f.get("insurer"),
                     agent_id=d.get("agent_id"), agent_name=d.get("agent_name"), agent_code=d.get("agent_code"), gross_premium=f.get("gross_premium"),
                     policy_status=d.get("status", ""), cancelled=bool(d.get("cancellation")), cheque=d.get("cheque"))


async def _load(policy_id: str, user: User) -> dict:
    doc = await db.policies.find_one({"$and": [{"id": policy_id, "payment_mode": "Cheque"}, NOT_DELETED, _scope(user)]}, {"_id": 0, "history": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="Cheque policy not found")
    return doc


@router.get("", response_model=List[ChequeRow])
async def list_cheques(status: Optional[str] = None, agent_id: Optional[str] = None, user: User = Depends(current_user)):
    q: list = [{"payment_mode": "Cheque", "status": {"$ne": "duplicate"}}, NOT_DELETED, _scope(user)]
    if status == "Missing details":
        q.append({"cheque": None})
    elif status:
        q.append({"cheque.status": status})
    if agent_id:
        q.append({"agent_id": agent_id})
    docs = await db.policies.find({"$and": [c for c in q if c]}, {"_id": 0, "history": 0, "commission_lock": 0}).sort("created_at", -1).to_list(3000)
    return [_row(d) for d in docs]


@router.put("/{policy_id}/details", response_model=ChequeRow)
async def set_details(policy_id: str, body: ChequeDetailsIn, user: User = Depends(current_user)):
    """Cheque number / date / amount / bank. Admin, Accounts and Back Office (own scope) may enter them; status is untouched."""
    if user.role == "agent":
        raise HTTPException(status_code=403, detail="Not allowed")
    doc = await _load(policy_id, user)
    ch = ChequeInfo(**doc["cheque"]) if doc.get("cheque") else ChequeInfo(number=body.number, history=[ChequeEvent(to_status="Pending Clearance", by_name=user.full_name, by_role=user.role, reason="Cheque details entered")])
    ch.number, ch.date, ch.amount, ch.bank = body.number.strip().upper(), body.date or ch.date, body.amount if body.amount is not None else ch.amount, (body.bank or "").strip() or ch.bank
    await db.policies.update_one({"id": policy_id}, {"$set": {"cheque": ch.model_dump(), "updated_at": now_utc()},
                                                      "$push": {"history": history(user, "Cheque details", f"No. {ch.number}")}})
    return _row({**doc, "cheque": ch.model_dump()})


@router.post("/{policy_id}/status", response_model=ChequeRow)
async def set_status(policy_id: str, body: ChequeStatusIn, user: User = Depends(current_user)):
    _manager(user)
    doc = await _load(policy_id, user)
    if not doc.get("cheque"):
        raise HTTPException(status_code=400, detail="Enter the cheque number first")
    ch = ChequeInfo(**doc["cheque"])
    if ch.status == "Bounced":
        raise HTTPException(status_code=409, detail="Cheque already bounced — the policy stays cancelled; use an audited cancellation reversal or issue a new policy")
    if ch.status == body.status:
        raise HTTPException(status_code=409, detail=f"Cheque is already {body.status}")
    reason = (body.reason or "").strip() or None
    if body.status == "Bounced" and not reason:
        raise HTTPException(status_code=400, detail="Enter the bounce reason")
    now = now_utc()
    ch.history.append(ChequeEvent(from_status=ch.status, to_status=body.status, by_name=user.full_name, by_role=user.role, at=now, reason=reason))
    prev, ch.status, ch.updated_by_name, ch.updated_at = ch.status, body.status, user.full_name, now
    if body.status == "Bounced":
        ch.bounce_reason = reason
    sets: dict = {"cheque": ch.model_dump(), "updated_at": now}
    hist = [history(user, "Cheque status", f"{prev} → {body.status}" + (f" · {reason}" if reason else ""))]
    if body.status == "Bounced":
        sets["cancellation"] = Cancellation(reason="Cheque Bounced", at=now, by_name=user.full_name, note=reason).model_dump()
        hist.append(history(user, "Cancelled – Cheque Bounced", f"Cheque {ch.number} bounced · commission set to ₹0"))
    await db.policies.update_one({"id": policy_id}, {"$set": sets, "$push": {"history": {"$each": hist}}})
    if body.status == "Bounced":
        await _reverse_paid_commission(doc, user, reason or "")
    await sweep_agent(doc.get("agent_id"), user.full_name, f"cheque {ch.number} {body.status.lower()}")  # offsets follow eligibility
    await db.cheque_alerts.insert_one({"id": str(uuid.uuid4()), "policy_id": policy_id, "policy_number": (doc.get("fields") or {}).get("policy_number"),
                                       "agent_id": doc.get("agent_id"), "agent_name": doc.get("agent_name"), "branch": doc.get("branch"),
                                       "uploaded_by_id": doc.get("uploaded_by_id"), "broker_id": doc.get("broker_id"), "status": "verified",
                                       "cheque_number": ch.number, "cheque_status": body.status, "reason": reason, "by_name": user.full_name, "at": now, "read_by": []})
    return _row({**doc, **sets})


async def _reverse_paid_commission(doc: dict, user: User, reason: str) -> None:
    """Commission of this policy already in a commission statement → auditable reversal deducted in the next statement."""
    sid = doc.get("commission_statement_id")
    if not sid:
        return
    st = await db.commission_statements.find_one({"id": sid}, {"_id": 0, "lines": 1, "number": 1})
    paid = sum(l["payable"] for l in (st or {}).get("lines", []) if l["policy_id"] == doc["id"] and l["payable"] > 0)
    if paid <= 0 or await db.commission_reversals.find_one({"policy_id": doc["id"], "reason_code": "cheque_bounced"}):
        return
    await db.commission_reversals.insert_one({"id": str(uuid.uuid4()), "reason_code": "cheque_bounced", "agent_id": doc.get("agent_id"), "policy_id": doc["id"],
                                              "policy_number": (doc.get("fields") or {}).get("policy_number"), "statement_id": sid, "statement_no": (st or {}).get("number"),
                                              "amount": round(paid, 2), "reason": f"Cheque bounced — {reason}", "created_by_name": user.full_name, "created_at": now_utc(),
                                              "applied_statement_id": None})
    await db.policies.update_one({"id": doc["id"]}, {"$push": {"history": history(user, "Commission reversal", f"₹{paid:,.2f} paid in {(st or {}).get('number')} — deducted in the next statement")}})


@router.get("/alerts", response_model=List[ChequeAlert])
async def alerts(user: User = Depends(current_user)):
    docs = await db.cheque_alerts.find({"$and": [_scope(user)]} if _scope(user) else {}, {"_id": 0}).sort("at", -1).to_list(100)
    return [ChequeAlert(**{**d, "status": d["cheque_status"]}, read=user.id in d.get("read_by", [])) for d in docs]


@router.post("/alerts/read")
async def mark_read(id: Optional[str] = None, user: User = Depends(current_user)):
    q = {"$and": [c for c in ({"id": id} if id else None, _scope(user)) if c]}
    await db.cheque_alerts.update_many(q if q["$and"] else {}, {"$addToSet": {"read_by": user.id}})
    return {"ok": True}
