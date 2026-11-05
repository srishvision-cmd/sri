"""Commission offsets (read + re-check). Admin and Accounts with the Partner Statements right; the offset itself runs
automatically on verification / corrections (lib/commission_offset.py)."""
from typing import List, Optional

from fastapi import APIRouter, Depends

from lib.auth import require_access, require_roles
from lib.commission_offset import sweep_agent
from lib.db import db
from models.partner_statement import OffsetLine
from models.user import User

router = APIRouter(prefix="/commission-offsets", tags=["commission-offsets"])


@router.get("", response_model=List[OffsetLine])
async def list_offsets(agent_id: Optional[str] = None, status: Optional[str] = "active", _: User = Depends(require_access("partner_statements"))):
    q = {**({"agent_id": agent_id} if agent_id else {}), **({"status": status} if status else {})}
    return [OffsetLine(**o) for o in await db.commission_offsets.find(q, {"_id": 0}).sort("created_at", -1).to_list(5000)]


@router.post("/recheck")
async def recheck(agent_id: Optional[str] = None, user: User = Depends(require_roles("admin"))):
    """Apply / correct offsets for one partner (or every partner) from the commission already calculated."""
    ids = [agent_id] if agent_id else [u["id"] async for u in db.users.find({"role": "agent"}, {"_id": 0, "id": 1})]
    for a in ids:
        await sweep_agent(a, user.full_name, "manual re-check")
    return {"ok": True, "partners": len(ids), "active_offsets": await db.commission_offsets.count_documents({"status": "active", **({"agent_id": agent_id} if agent_id else {})})}
