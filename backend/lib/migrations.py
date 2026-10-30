"""One-time data fixes, run in the background at startup (each guarded by a flag in db.migrations)."""
import logging

from lib.db import db
from models.common import now_utc
from models.policy import age_bucket, product_category, vehicle_age

logger = logging.getLogger(__name__)


async def _fix_3w_categories() -> int:
    """'Auto Secure' product names were read as 3-wheelers — re-derive every policy tagged 3W."""
    fixed = 0
    q = {"fields.product_category": {"$in": ["PCV - 3W Auto", "GCV - 3W Goods Carrying"]}}
    async for d in db.policies.find(q, {"_id": 0, "id": 1, "fields": 1}):
        f = d.get("fields") or {}
        hint = " ".join(str(f.get(k) or "") for k in ("product_name", "plan_name"))
        new = product_category(f, hint, True)
        if new and new != f.get("product_category"):
            await db.policies.update_one({"id": d["id"]}, {
                "$set": {"fields.product_category": new, "updated_at": now_utc()},
                "$push": {"history": {"at": now_utc(), "by_name": "System", "by_role": "system", "action": "Product corrected",
                                      "note": f"{f.get('product_category')} → {new} (3-wheeler detection fix)"}},
            })
            fixed += 1
    return fixed


async def _recap_vehicle_age() -> int:
    """Re-derive vehicle age with year capping (5y 1d → 6) on every existing policy."""
    fixed = 0
    async for d in db.policies.find({"fields.start_date": {"$nin": [None, ""]}}, {"_id": 0, "id": 1, "fields": 1}):
        f = d.get("fields") or {}
        age = vehicle_age(f.get("start_date"), f.get("registration_date"), f.get("mfg_year"))
        bucket = age_bucket(age) if age is not None else None
        if age != f.get("vehicle_age_years") or bucket != f.get("vehicle_age_bucket"):
            await db.policies.update_one({"id": d["id"]}, {"$set": {"fields.vehicle_age_years": age, "fields.vehicle_age_bucket": bucket}})
            fixed += 1
    return fixed


async def _rule_makes_and_long_term() -> int:
    """Rules: single `make` → `makes` list; product 'Private Car 1+5 (Long Term)' renamed to '3+3'."""
    old, new = "Private Car 1+5 (Long Term)", "Private Car 3+3 (Long Term)"
    n = 0
    async for r in db.commission_rules.find({"make": {"$exists": True}}, {"_id": 0, "id": 1, "make": 1}):
        await db.commission_rules.update_one({"id": r["id"]}, {"$set": {"makes": [r["make"]] if r.get("make") else []}, "$unset": {"make": ""}})
        n += 1
    n += (await db.commission_rules.update_many({"products": old}, {"$set": {"products.$": new}})).modified_count
    n += (await db.policies.update_many({"fields.product_category": old}, {"$set": {"fields.product_category": new}})).modified_count
    return n


async def _business_type_backfill() -> int:
    """Existing policies: New where the vehicle is clearly new (or Renewal/Rollover if a previous insurer was read); others stay blank to edit."""
    from lib.business_type import infer_business_type
    n = 0
    async for d in db.policies.find({"fields.business_type": {"$in": [None, ""]}}, {"_id": 0, "id": 1, "fields": 1}):
        bt = infer_business_type(d.get("fields") or {}, allow_used=False)
        if bt:
            await db.policies.update_one({"id": d["id"]}, {"$set": {"fields.business_type": bt}})
            n += 1
    return n


async def _pcv_subtypes() -> int:
    """'PCV - Others' policies: re-derive with seats / usage (Taxi ≤7, Maxi Cab 8-12, Bus 13+, School / Staff Bus)."""
    n = 0
    async for d in db.policies.find({"fields.product_category": "PCV - Others"}, {"_id": 0, "id": 1, "fields": 1}):
        f = d.get("fields") or {}
        hint = " ".join(str(f.get(k) or "") for k in ("product_name", "plan_name"))
        new = product_category(f, hint, True)
        if new and new != "PCV - Others":
            await db.policies.update_one({"id": d["id"]}, {
                "$set": {"fields.product_category": new, "updated_at": now_utc()},
                "$push": {"history": {"at": now_utc(), "by_name": "System", "by_role": "system", "action": "Product corrected",
                                      "note": f"PCV - Others → {new} (seating / usage detection)"}},
            })
            n += 1
    return n


async def _statement_adjustments() -> int:
    """Generated (unpaid) statements: record their premium deductions on the policies (they used to wait for 'paid')."""
    from lib.statement_adjust import record_adjustments
    n = 0
    async for s in db.commission_statements.find({"status": "generated"}, {"_id": 0}):
        n += await record_adjustments(s, s.get("created_by_name") or "System", (s.get("created_at") or now_utc()).strftime("%Y-%m-%d") if hasattr(s.get("created_at"), "strftime") else None)
    return n


async def _rule_broker_ids() -> int:
    """Rules: single `broker_id` → `broker_ids` list (a rule can now cover several channel partners)."""
    n = 0
    async for r in db.commission_rules.find({"broker_id": {"$exists": True}}, {"_id": 0, "id": 1, "broker_id": 1, "broker_ids": 1}):
        ids = r.get("broker_ids") or ([r["broker_id"]] if r.get("broker_id") else [])
        await db.commission_rules.update_one({"id": r["id"]}, {"$set": {"broker_ids": ids}, "$unset": {"broker_id": ""}})
        n += 1
    return n


async def _snapshot_all() -> int:
    """Every policy already in MIS gets its permanent commission snapshot (later grid changes no longer move it)."""
    from lib.commission import SNAPSHOT_STATUSES, commissions_for
    docs = await db.policies.find({"status": {"$in": list(SNAPSHOT_STATUSES)}, "is_deleted": {"$ne": True}}, {"_id": 0, "history": 0}).to_list(100000)
    for i in range(0, len(docs), 500):
        await commissions_for(docs[i:i + 500])
    return len(docs)


async def _statement_approval() -> int:
    """Legacy unpaid statements ('generated') wait for approval like new ones."""
    res = await db.commission_statements.update_many({"status": "generated"}, {"$set": {"status": "pending_approval"}})
    return res.modified_count


async def _receivable_rate() -> int:
    """Old snapshots: store the receivable % of the rule they were frozen from (same rule version, so same rate)."""
    from lib.commission import rate_text
    n = 0
    async for p in db.policies.find({"commission_lock.receivable.receivable_rule_id": {"$exists": True}, "commission_lock.receivable.receivable_rate": {"$exists": False}},
                                    {"_id": 0, "id": 1, "commission_lock.receivable": 1}):
        rule = await db.commission_rules.find_one({"id": p["commission_lock"]["receivable"]["receivable_rule_id"]}, {"_id": 0})
        await db.policies.update_one({"id": p["id"]}, {"$set": {"commission_lock.receivable.receivable_rate": rate_text(rule) if rule else None}})
        n += 1
    return n


LIBERTY_GROUPS = ("LIBERTY -5%", "LIBERTY -6%", "LIBERTY -7%")
LIBERTY_FIX_LOCK = "liberty_group_payable_fix_v1_lock"


async def _liberty_group_payable_fix() -> int:
    """Liberty group margin lines kept OD margin = the payable (receivable − margin) instead of the points kept, so once the
    Liberty receivable became OD 27 the engine paid 5 / 6 / 7%. Clear those OD margins, and re-version the stale manual group
    payables (OD = margin) to receivable − margin from 19 Oct. Matches exact values only, so a re-run changes nothing; policy
    snapshots and statements are never touched (recalculation stays an explicit admin action)."""
    from pymongo.errors import DuplicateKeyError
    from models.commission import CommissionRuleIn
    from routers.commission import _clean, apply_rule_update
    eff, insurer, ptype = "2026-10-19", "Liberty General", "Private Car"
    recv = await db.commission_rules.find_one({"kind": "receivable", "insurer": insurer, "active": True, "superseded_by": None, "valid_to": None,
                                               "od_percent": {"$ne": None}}, {"_id": 0, "od_percent": 1})
    if not recv:
        return 0
    full = float(recv["od_percent"])
    try:  # two replicas start together — only one runs the fix (the loser retries on its next start, finding nothing to do)
        await db.migrations.insert_one({"_id": LIBERTY_FIX_LOCK, "at": now_utc()})
    except DuplicateKeyError:
        raise RuntimeError("liberty_group_payable_fix_v1 already running on another instance")
    n = 0
    try:
        for g in await db.agent_groups.find({"name": {"$in": list(LIBERTY_GROUPS)}}, {"_id": 0}).to_list(10):
            margins, lines, changed = g.get("margins") or [], [], False
            for m in margins:
                if m.get("insurer") == insurer and m.get("product_type") == ptype:
                    lines.append(m)
                    if m.get("od_margin") is not None and abs(m["od_margin"] - (full - m["margin"])) < 1e-9:
                        m["od_margin"], changed = None, True
            if changed:
                await db.migration_backups.insert_one({"migration": "liberty_group_payable_fix_v1", "collection": "agent_groups", "at": now_utc(),
                                                       "doc": {**g, "margins": (await db.agent_groups.find_one({"id": g["id"]}, {"_id": 0, "margins": 1}))["margins"]}})
                await db.agent_groups.update_one({"id": g["id"]}, {"$set": {"margins": margins}})
                n += 1
            if len(lines) != 1:
                continue
            margin = float(lines[0]["margin"])
            q = {"kind": "payable", "agent_group": g["name"], "agent_id": None, "insurer": insurer, "active": True, "superseded_by": None, "valid_to": None}
            for old in await db.commission_rules.find(q, {"_id": 0}).to_list(20):
                if old.get("od_percent") != margin or any(old.get(k) is not None for k in ("tp_percent", "net_percent", "odtp_percent", "flat_amount")):
                    continue
                body = CommissionRuleIn(**{k: old[k] for k in CommissionRuleIn.model_fields if k in old})
                body.od_percent, body.valid_from, body.valid_to = round(full - margin, 4), eff, None
                await apply_rule_update(old, _clean(body))
                n += 1
    except Exception:
        await db.migrations.delete_one({"_id": LIBERTY_FIX_LOCK})  # let the next start retry
        raise
    return n


async def _quote_reg_match() -> int:
    from lib.quote_match import initial_match
    return await initial_match()


MIGRATIONS = [("fix_3w_categories_v1", _fix_3w_categories), ("vehicle_age_capping_v1", _recap_vehicle_age),
              ("rule_makes_long_term_v1", _rule_makes_and_long_term),
              ("business_type_backfill_v1", _business_type_backfill), ("rule_broker_ids_v1", _rule_broker_ids), ("pcv_subtypes_v1", _pcv_subtypes), ("statement_adjustments_v1", _statement_adjustments),
              ("commission_snapshot_all_v1", _snapshot_all),
              ("statement_approval_v1", _statement_approval), ("snapshot_receivable_rate_v1", _receivable_rate),
              ("liberty_group_payable_fix_v1", _liberty_group_payable_fix), ("quote_reg_match_v1", _quote_reg_match)]


async def run_migrations() -> None:
    for key, fn in MIGRATIONS:
        try:
            if await db.migrations.find_one({"key": key}):
                continue
            n = await fn()
            await db.migrations.insert_one({"key": key, "done_at": now_utc(), "changed": n})
            logger.info("Migration %s done (%s changed)", key, n)
        except Exception:
            logger.exception("Migration %s failed", key)
