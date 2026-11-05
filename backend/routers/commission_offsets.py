"""Commission offsets (read + re-check). Admin and Accounts with the Partner Statements right; the offset itself runs
automatically on verification / corrections (lib/commission_offset.py)."""
from typing import List, Optional

from fastapi import APIRouter, Depends

from lib.auth import require_access, require_roles
from lib.commission_offset import sweep_agent
from lib.db import db
from models.partner_statement import OffsetAlert, OffsetEvent, OffsetLine
from models.user import User

router = APIRouter(prefix="/commission-offsets", tags=["commission-offsets"])
access = require_access("partner_statements")


@router.get("", response_model=List[OffsetLine])
async def list_offsets(agent_id: Optional[str] = None, status: Optional[str] = "active", _: User = Depends(access)):
    q = {**({"agent_id": agent_id} if agent_id else {}), **({"status": status} if status else {})}
    return [OffsetLine(**o) for o in await db.commission_offsets.find(q, {"_id": 0}).sort("created_at", -1).to_list(5000)]


@router.get("/history", response_model=List[OffsetEvent])
async def history(agent_id: str, _: User = Depends(access)):
    """Every offset and reversal of the partner, newest first — who, when, why."""
    ev = []
    async for o in db.commission_offsets.find({"agent_id": agent_id}, {"_id": 0}):
        base = dict(offset_id=o["id"], ref=o["ref"], source_policy_number=o.get("source_policy_number"), amount=o["offset_amount"],
                    applied_to=[a["policy_number"] or "-" for a in o["allocations"]])
        audit = o.get("audit") or []
        if not any(a["action"] == "applied" for a in audit):
            audit = [{"at": o["created_at"], "by_name": o.get("created_by_name") or "-", "action": "applied", "reason": o.get("reason")}, *audit]
        ev += [OffsetEvent(at=a["at"], action=a["action"], by_name=a["by_name"], reason=a.get("reason"), **base) for a in audit]
    return sorted(ev, key=lambda e: e.at, reverse=True)


@router.get("/alerts", response_model=List[OffsetAlert])
async def alerts(user: User = Depends(access)):
    return [OffsetAlert(**a, read=user.id in a.get("read_by", [])) for a in await db.offset_alerts.find({}, {"_id": 0}).sort("created_at", -1).to_list(100)]


@router.post("/alerts/read")
async def mark_read(id: Optional[str] = None, user: User = Depends(access)):
    """Mark one alert (or all) read for this user."""
    await db.offset_alerts.update_many({"id": id} if id else {}, {"$addToSet": {"read_by": user.id}})
    return {"ok": True}


@router.post("/recheck")
async def recheck(agent_id: Optional[str] = None, user: User = Depends(require_roles("admin"))):
    """Apply / correct offsets for one partner (or every partner) from the commission already calculated."""
    ids = [agent_id] if agent_id else [u["id"] async for u in db.users.find({"role": "agent"}, {"_id": 0, "id": 1})]
    for a in ids:
        await sweep_agent(a, user.full_name, "manual re-check")
    return {"ok": True, "partners": len(ids), "active_offsets": await db.commission_offsets.count_documents({"status": "active", **({"agent_id": agent_id} if agent_id else {})})}
