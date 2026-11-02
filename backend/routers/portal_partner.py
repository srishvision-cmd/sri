"""Insurer Portal → Policy Issuance User ID by Partner. Admin manages (add / edit / remove + audit); Back Office Executive
views read-only and looks up the User ID for a partner when issuing; every other role → 403. Stores the portal User ID only —
no password, OTP or other portal secret. Every change is written to portal_partner_audit (who + when).
Completely separate from commission rates / rules."""
import uuid
from typing import List

from fastapi import APIRouter, Depends, HTTPException

from lib.auth import require_roles
from lib.db import db
from models.common import now_utc
from models.portal_partner import PartnerOption, PartnerUserId, PartnerUserIdAudit, PartnerUserIdIn, PartnerUserIdList, PartnerUserIdLookup
from models.user import User

router = APIRouter(prefix="/portals", tags=["portal-partner-ids"])
admin_only = require_roles("admin")
viewers = require_roles("admin", "backoffice")
CONTACT_ADMIN = "Contact Admin to assign / resolve the portal User ID for this partner — do not use another partner's User ID."
LIVE = {"deleted": {"$ne": True}}


async def _partner(pid: str) -> dict:
    u = await db.users.find_one({"id": pid, "role": "agent"}, {"_id": 0, "id": 1, "full_name": 1, "username": 1})
    if not u:
        raise HTTPException(status_code=400, detail="Pick a partner from the list")
    return u


async def _portal(pid: str, user: User) -> dict:
    """Only portals this user can already open (same scope as the Insurer Portals list; admin = all)."""
    from routers.portals import _scope
    p = await db.insurer_portals.find_one({"$and": [{"id": pid}, _scope(user)]}, {"_id": 0, "id": 1, "insurer": 1})
    if not p:
        raise HTTPException(status_code=404, detail="Insurer portal not found")
    return p


async def _log(user: User, row: dict, action: str, old: str | None, new: str | None) -> None:
    await db.portal_partner_audit.insert_one({"id": str(uuid.uuid4()), "portal_id": row["portal_id"], "mapping_id": row["id"], "action": action,
                                              "partner_name": row["partner_name"], "old_user_id": old, "new_user_id": new,
                                              "by_id": user.id, "by_name": user.full_name, "by_role": user.role, "at": now_utc()})


@router.get("/partner-ids/partners", response_model=List[PartnerOption])
async def partners(_: User = Depends(admin_only)):
    return await db.users.find({"role": "agent"}, {"_id": 0, "id": 1, "full_name": 1, "username": 1}).sort("full_name", 1).to_list(5000)


@router.get("/{portal_id}/partner-ids", response_model=PartnerUserIdList)
async def list_ids(portal_id: str, user: User = Depends(viewers)):
    await _portal(portal_id, user)
    rows = await db.portal_partner_ids.find({"portal_id": portal_id, **LIVE}, {"_id": 0}).sort("partner_name", 1).to_list(2000)
    audit = await db.portal_partner_audit.find({"portal_id": portal_id}, {"_id": 0}).sort("at", -1).to_list(50) if user.role == "admin" else []
    return PartnerUserIdList(rows=rows, audit=[PartnerUserIdAudit(**a) for a in audit], can_manage=user.role == "admin")


@router.get("/{portal_id}/partner-ids/lookup", response_model=PartnerUserIdLookup)
async def lookup(portal_id: str, partner_id: str, user: User = Depends(viewers)):
    """The one User ID to issue this partner's policy under on this insurer portal. None / several → contact Admin (never another partner's ID)."""
    p, u = await _portal(portal_id, user), await _partner(partner_id)
    ids = sorted({r["user_id"] async for r in db.portal_partner_ids.find({"portal_id": portal_id, "partner_id": u["id"], **LIVE}, {"_id": 0, "user_id": 1})})
    base = {"insurer": p["insurer"], "partner_name": u["full_name"]}
    if len(ids) == 1:
        return PartnerUserIdLookup(status="ok", user_id=ids[0], **base)
    if not ids:
        return PartnerUserIdLookup(status="missing", message=f"No portal User ID is assigned to {u['full_name']} for {p['insurer']}. {CONTACT_ADMIN}", **base)
    return PartnerUserIdLookup(status="ambiguous", message=f"{u['full_name']} has {len(ids)} different User IDs for {p['insurer']}. {CONTACT_ADMIN}", **base)


@router.post("/{portal_id}/partner-ids", response_model=PartnerUserId)
async def add_id(portal_id: str, body: PartnerUserIdIn, user: User = Depends(admin_only)):
    p, u = await _portal(portal_id, user), await _partner(body.partner_id)
    uid = body.user_id.strip()
    if await db.portal_partner_ids.find_one({"portal_id": portal_id, "partner_id": u["id"], "user_id": uid, **LIVE}):
        raise HTTPException(status_code=409, detail=f"{u['full_name']} already has User ID {uid} for {p['insurer']}")
    row = {"id": str(uuid.uuid4()), "portal_id": portal_id, "insurer": p["insurer"], "partner_id": u["id"], "partner_name": u["full_name"],
           "partner_username": u.get("username"), "user_id": uid, "updated_by_name": user.full_name, "updated_at": now_utc(), "deleted": False}
    await db.portal_partner_ids.insert_one(dict(row))
    await _log(user, row, "added", None, uid)
    return PartnerUserId(**row)


@router.put("/partner-ids/{mid}", response_model=PartnerUserId)
async def edit_id(mid: str, body: PartnerUserIdIn, user: User = Depends(admin_only)):
    row = await db.portal_partner_ids.find_one({"id": mid, **LIVE}, {"_id": 0})
    if not row:
        raise HTTPException(status_code=404, detail="Mapping not found")
    await _portal(row["portal_id"], user)
    u = await _partner(body.partner_id)
    uid = body.user_id.strip()
    patch = {"partner_id": u["id"], "partner_name": u["full_name"], "partner_username": u.get("username"), "user_id": uid, "updated_by_name": user.full_name, "updated_at": now_utc()}
    await db.portal_partner_ids.update_one({"id": mid}, {"$set": patch})
    new = {**row, **patch}
    await _log(user, new, "changed", f"{row['partner_name']} · {row['user_id']}" if row["partner_id"] != u["id"] else row["user_id"], uid)
    return PartnerUserId(**new)


@router.delete("/partner-ids/{mid}")
async def remove_id(mid: str, user: User = Depends(admin_only)):
    """Soft delete — kept for the audit trail, hidden from the list."""
    row = await db.portal_partner_ids.find_one({"id": mid, **LIVE}, {"_id": 0})
    if not row:
        raise HTTPException(status_code=404, detail="Mapping not found")
    await _portal(row["portal_id"], user)
    await db.portal_partner_ids.update_one({"id": mid}, {"$set": {"deleted": True, "updated_by_name": user.full_name, "updated_at": now_utc()}})
    await _log(user, row, "removed", row["user_id"], None)
    return {"ok": True}
