"""Historical business-type reclassification — Admin only, explicit: preview the affected policies, then confirm with a reason.
Only fields.business_type + business_type_info change (with a history entry and an audit record). Saved commission snapshots,
receivable / payable records and statements are never touched; reviewer-set (manual) types are never overridden."""
import uuid

from fastapi import APIRouter, Depends

from lib.auth import require_roles
from lib.business_type import classify
from lib.db import db
from lib.history import history
from models.business_type import ReclassifyApplyIn, ReclassifyPreview, ReclassifyResult, ReclassifyRow
from models.common import now_utc
from models.user import User

router = APIRouter()
admin_only = require_roles("admin")
_Q = {"is_deleted": {"$ne": True}, "status": {"$nin": ["duplicate", "processing", "uploaded", "failed"]}, "business_type_info.source": {"$ne": "manual"}}
_P = {"_id": 0, "id": 1, "fields": 1, "agent_name": 1, "business_type_info": 1, "commission_lock": 1, "commission_statement_no": 1}


def _diff(d: dict):
    f = d.get("fields") or {}
    prev = d.get("business_type_info") or {}
    # a rule-derived type is re-derived from scratch; an unclassified / printed one is checked against the printed type
    bt, info = classify({**f, "business_type": None if prev.get("source") == "rule" else f.get("business_type")})
    if not info or (bt == f.get("business_type") and prev.get("status") == info["status"]):
        return None
    return bt, info


@router.get("/policies/business-type/reclassify/preview", response_model=ReclassifyPreview)
async def reclassify_preview(_: User = Depends(admin_only)):
    out = ReclassifyPreview()
    async for d in db.policies.find(_Q, _P):
        out.scanned += 1
        hit = _diff(d)
        if not hit or hit[0] == (d.get("fields") or {}).get("business_type"):
            continue  # only real type changes are listed (status-only refreshes are not historical changes)
        out.total_changes += 1
        if len(out.rows) < 500:
            f = d.get("fields") or {}
            out.rows.append(ReclassifyRow(policy_id=d["id"], policy_number=f.get("policy_number"), insured_name=f.get("insured_name"), agent_name=d.get("agent_name"),
                                          current=f.get("business_type"), proposed=hit[0], reason=hit[1]["reason"], commission_saved=bool(d.get("commission_lock")),
                                          on_statement=d.get("commission_statement_no")))
    return out


@router.post("/policies/business-type/reclassify", response_model=ReclassifyResult)
async def reclassify_apply(body: ReclassifyApplyIn, user: User = Depends(admin_only)):
    batch, updated = str(uuid.uuid4()), 0
    async for d in db.policies.find({**_Q, "id": {"$in": body.policy_ids}}, _P):
        hit = _diff(d)
        old = (d.get("fields") or {}).get("business_type")
        if not hit or hit[0] == old:
            continue
        bt, info = hit
        note = f"{old or 'blank'} → {bt or 'review required'} ({info['reason']}) · {body.reason.strip()} · commission unchanged"
        res = await db.policies.update_one({"id": d["id"], "fields.business_type": old},  # unchanged since the preview, else skipped
                                           {"$set": {"fields.business_type": bt, "business_type_info": info, "updated_at": now_utc()},
                                            "$push": {"history": history(user, "Business type reclassified", note)}})
        if not res.modified_count:
            continue
        updated += 1
        await db.business_type_audit.insert_one({"id": str(uuid.uuid4()), "batch_id": batch, "policy_id": d["id"], "old": old, "new": bt, "reason": body.reason.strip(),
                                                 "rule_reason": info["reason"], "by_id": user.id, "by_name": user.full_name, "at": now_utc()})
    return ReclassifyResult(updated=updated, skipped=len(set(body.policy_ids)) - updated)  # incl. ids out of scope / manual now
