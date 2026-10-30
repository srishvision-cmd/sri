"""Automatic, read-only Policy MIS ↔ quotation matching on the normalized vehicle registration number.
Converted only for exactly one reliable match (same reg + quoted insurer + product, not linked to another quote); anything
ambiguous → review (Pending Match). Policy MIS records, premiums, commissions and converted quotes are never changed."""
import logging
import re
from datetime import timedelta
from typing import Optional

from lib.db import db
from lib.insurer_names import same_family
from models.calculator import AuditEntry, Conversion, Quotation
from models.common import now_utc

logger = logging.getLogger(__name__)


def reg_norm(v: Optional[str]) -> str:
    return re.sub(r"[^A-Z0-9]", "", (v or "").upper())


def _reg_rx(reg: str) -> str:
    return "^" + r"[^A-Za-z0-9]*".join(re.escape(c) for c in reg) + r"[^A-Za-z0-9]*$"


async def match_conversion(doc: dict) -> Optional[Conversion]:
    """Conversion for this quotation (None when the reg no. is too short to match)."""
    q = Quotation(**doc)
    reg = reg_norm(q.vehicle.reg_no)
    if len(reg) < 6:
        return None
    pols = await db.policies.find({"fields.vehicle_reg_no": {"$regex": _reg_rx(reg), "$options": "i"}, "is_deleted": {"$ne": True}, "status": {"$ne": "duplicate"},
                                   "created_at": {"$gte": q.created_at - timedelta(days=7)}},
                                  {"_id": 0, "id": 1, "fields.policy_number": 1, "fields.insurer": 1, "fields.product_category": 1, "fields.start_date": 1}).to_list(50)
    quoted = [q.finalised_insurer] if q.finalised_insurer else [x.insurer for x in q.quotes]
    cands = [{"policy_id": p["id"], "policy_number": p["fields"].get("policy_number"), "insurer": p["fields"].get("insurer"),
              "product": p["fields"].get("product_category"), "start_date": p["fields"].get("start_date"),
              "insurer_match": any(same_family(p["fields"].get("insurer"), n) for n in quoted),
              "product_match": (p["fields"].get("product_category") or "") == q.vehicle.product_code if q.vehicle.product_code
              else (p["fields"].get("product_category") or "").startswith(q.vehicle.product_type.split()[0])} for p in pols]
    strong = [c for c in cands if c["insurer_match"] and c["product_match"]]
    conv = Conversion(candidates=cands, checked_at=now_utc())
    if len(strong) == 1:
        taken = await db.calc_quotes.find_one({"id": {"$ne": q.id}, "conversion.status": "converted", "conversion.policy_id": strong[0]["policy_id"]}, {"_id": 0, "number": 1})
        if taken:
            conv.status, conv.note = "review", f"Policy already linked to quotation {taken['number']}"
        else:
            conv.status, conv.policy_id, conv.policy_number = "converted", strong[0]["policy_id"], strong[0]["policy_number"]
            conv.note = strong[0].get("start_date")
    elif cands:
        conv.status, conv.note = "review", "More than one / partial match — check manually"
    else:
        conv.status = "not_found"
    return conv


async def apply_match(doc: dict, by: str = "System (auto match)") -> Optional[Conversion]:
    """Match one quotation and store the result (audited only when the status changes)."""
    conv = await match_conversion(doc)
    if conv is None:
        return None
    old = (doc.get("conversion") or {}).get("status")
    await db.calc_quotes.update_one({"id": doc["id"], "conversion.status": {"$ne": "converted"}} if by.startswith("System") else {"id": doc["id"]},
                                    {"$set": {"conversion": conv.model_dump(), "reg_norm": reg_norm(doc["vehicle"].get("reg_no"))}})
    if conv.status != old:
        await db.calc_audit.insert_one(AuditEntry(by_name=by, by_role="system" if by.startswith("System") else "staff", entity="quotation", entity_id=doc["id"],
                                                  action=f"conversion {conv.status}", note=conv.policy_number or conv.note).model_dump())
    return conv


async def auto_match_reg(raw_reg: Optional[str]) -> int:
    """A Policy MIS record was added / corrected: re-match every not-yet-converted quotation with that vehicle. Never raises."""
    try:
        reg = reg_norm(raw_reg)
        if len(reg) < 6:
            return 0
        n = 0
        async for d in db.calc_quotes.find({"reg_norm": reg, "conversion.status": {"$ne": "converted"}}, {"_id": 0, "revisions": 0}):
            n += (await apply_match(d)) is not None
        return n
    except Exception:
        logger.exception("Auto quote match failed for %s", raw_reg)
        return 0


async def initial_match() -> int:
    """Migration: store reg_norm on every quotation, then match every not-yet-converted one."""
    n = 0
    async for d in db.calc_quotes.find({}, {"_id": 0, "revisions": 0}):
        await db.calc_quotes.update_one({"id": d["id"]}, {"$set": {"reg_norm": reg_norm((d.get("vehicle") or {}).get("reg_no"))}})
        if (d.get("conversion") or {}).get("status") != "converted":
            try:
                n += (await apply_match(d)) is not None
            except Exception:
                logger.exception("Initial quote match failed for %s", d.get("number"))
    return n
