import re
from datetime import date, datetime, timedelta, timezone
from typing import List
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from lib.auth import current_user, require_roles
from lib.commission import chain_margins, check_against, receivables_in_scope, signature, group_margin_line, hold_covers, commissions_for, derive_payable, explain_policy, group_margin, insurer_matches, product_type_of, single_product
from lib.db import db
from models.commission import (
    AgentGroup, AgentGroupIn, AgentRate, AgentRateCard, Broker, BrokerIn, CommissionResult, CommissionRule, CommissionRuleIn, CompanyZone, CompanyZoneIn,
    GroupMargin, GroupMarginsIn, GroupRuleLines, VehicleModelIn,
)
from lib.payable_alerts import note_receivable
from routers.insurers import canonical, families
from lib.payable_dedup import ident as rule_ident, payable_key, sync_keys
from pymongo.errors import DuplicateKeyError
from models.common import now_utc
from models.masters import PRODUCT_TYPES, CommissionMasters, masters
from models.policy import BUSINESS_TYPES
from models.recalc import RangePolicies
from models.user import User
from routers.policies import load_scoped

router = APIRouter(tags=["commission"])
IST = ZoneInfo("Asia/Kolkata")
admin_only = require_roles("admin")
reviewers = require_roles("admin", "backoffice")


# ---------- brokers ----------
@router.get("/brokers", response_model=List[Broker])
async def list_brokers(user: User = Depends(current_user)):  # agents pick the broker at upload too
    q = {"id": {"$in": user.allowed_broker_ids}} if user.role == "backoffice" and user.allowed_broker_ids else {}
    return [Broker(**d) for d in await db.brokers.find(q, {"_id": 0}).sort("name", 1).to_list(1000)]


async def _unique_broker(name: str, exclude: str = "") -> None:
    if await db.brokers.find_one({"name": {"$regex": f"^{re.escape(name.strip())}$", "$options": "i"}, "id": {"$ne": exclude}}, {"_id": 1}):
        raise HTTPException(status_code=409, detail="A broker with this name already exists")


@router.post("/brokers", response_model=Broker)
async def create_broker(body: BrokerIn, _: User = Depends(admin_only)):
    await _unique_broker(body.name)
    b = Broker(**{**body.model_dump(), "name": body.name.strip(), "aliases": [a.strip() for a in body.aliases if a.strip()]})
    await db.brokers.insert_one(b.model_dump())
    return b


@router.put("/brokers/{id}", response_model=Broker)
async def update_broker(id: str, body: BrokerIn, _: User = Depends(admin_only)):
    await _unique_broker(body.name, id)
    upd = {**body.model_dump(), "name": body.name.strip(), "aliases": [a.strip() for a in body.aliases if a.strip()]}
    res = await db.brokers.update_one({"id": id}, {"$set": upd})
    if not res.matched_count:
        raise HTTPException(status_code=404, detail="Broker not found")
    await db.policies.update_many({"broker_id": id}, {"$set": {"broker_name": upd["name"]}})
    return Broker(**await db.brokers.find_one({"id": id}, {"_id": 0}))


# ---------- agent groups ----------
@router.get("/agent-groups", response_model=List[AgentGroup])
async def list_groups(_: User = Depends(reviewers)):
    return [AgentGroup(**d) for d in await db.agent_groups.find({}, {"_id": 0}).sort("name", 1).to_list(200)]


@router.post("/agent-groups", response_model=AgentGroup)
async def create_group(body: AgentGroupIn, _: User = Depends(admin_only)):
    name = body.name.strip()
    if await db.agent_groups.find_one({"name": name}, {"_id": 1}):
        raise HTTPException(status_code=409, detail="Group already exists")
    g = AgentGroup(name=name)
    await db.agent_groups.insert_one(g.model_dump())
    return g


@router.delete("/agent-groups/{id}")
async def delete_group(id: str, _: User = Depends(admin_only)):
    g = await db.agent_groups.find_one({"id": id}, {"_id": 0})
    if not g:
        raise HTTPException(status_code=404, detail="Group not found")
    used = await db.users.count_documents({"agent_group": g["name"]}) + await db.commission_rules.count_documents({"agent_group": g["name"]})
    if used:
        raise HTTPException(status_code=409, detail="Group is used by partners or rules — reassign them first")
    await db.agent_groups.delete_one({"id": id})
    return {"ok": True}


# ---------- commission rules (admin only) ----------
@router.get("/commission/rules", response_model=List[CommissionRule])
async def list_rules(_: User = Depends(admin_only)):
    return [CommissionRule(**d) for d in await db.commission_rules.find({}, {"_id": 0}).sort("updated_at", -1).to_list(5000)]


def _clean(body: CommissionRuleIn) -> dict:
    d = body.model_dump(exclude={"apply_to_past"})
    for k in ("insurer", "model", "agent_group", "agent_id", "valid_from", "valid_to"):
        d[k] = (d[k] or "").strip() or None
    d["broker_ids"] = sorted({b.strip() for b in d["broker_ids"] if b and b.strip()})
    d["makes"] = list(dict.fromkeys(m.strip() for m in d["makes"] if m.strip()))
    bad = [b for b in d.get("business_types") or [] if b not in BUSINESS_TYPES]
    if bad:
        raise HTTPException(status_code=400, detail=f"Unknown business type {', '.join(bad)} — use {', '.join(BUSINESS_TYPES)}")
    if d["products"] and set(d["products"]) <= set(PRODUCT_TYPES["GCV"]) and d["gvw_min"] is None and d["gvw_max"] is None:
        raise HTTPException(status_code=400, detail="GCV rules need a GVW slab (GVW from and/or to)")
    d["rtos"] = sorted({r.strip().upper().replace(" ", "") for r in d["rtos"] if r.strip()})
    d["exclude_rtos"] = sorted({r.strip().upper().replace(" ", "").replace("-", "") for r in d.get("exclude_rtos") or [] if r.strip()})
    if d["kind"] == "receivable":
        d["agent_group"] = d["agent_id"] = None
    if not any(d[c] is not None for c in ("od_percent", "tp_percent", "net_percent", "odtp_percent", "flat_amount")):
        raise HTTPException(status_code=400, detail="Enter at least one commission value (OD %, TP %, Net %, OD+TP % or flat ₹)")
    for dim in ("gvw", "cc", "seating"):
        lo, hi = d[f"{dim}_min"], d[f"{dim}_max"]
        if lo is not None and hi is not None and lo > hi:
            raise HTTPException(status_code=400, detail=f"{dim.upper()} 'from' must be ≤ 'to'")
    if d["valid_from"] and d["valid_to"] and d["valid_from"] > d["valid_to"]:
        raise HTTPException(status_code=400, detail="'Applicable from' date must be on or before 'Applicable to' date")
    return d


DUPLICATE_PAYABLE = "This partner / group already has an identical payable rule (same company, products, conditions and start date) — edit that rule instead"


def _live(r: dict) -> bool:
    return not r.get("superseded_by") and (not r.get("valid_to") or r["valid_to"] >= _today())


async def _validate(rule: dict, exclude_id: str = "") -> None:
    others = await db.commission_rules.find({"id": {"$ne": exclude_id}, "active": True}, {"_id": 0}).to_list(5000)
    if not rule["active"]:
        return
    if rule["kind"] == "payable" and _live(rule):  # one rule per agent scope + conditions + start date
        me = rule_ident(rule)
        if any(r["kind"] == "payable" and _live(r) and rule_ident(r) == me for r in others):
            raise HTTPException(status_code=409, detail=DUPLICATE_PAYABLE)
    if rule["kind"] == "payable":
        err = check_against(rule, [r for r in others if r["kind"] == "receivable"])
    else:  # lowering a receivable must not leave an existing payable above it (only payables this receivable caps)
        recs = [r for r in others if r["kind"] == "receivable"] + [rule]
        err = next((e for p in others if p["kind"] == "payable" and any(r is rule for r in receivables_in_scope(p, recs))
                    and (e := check_against(p, [rule]))), None)
        if err:
            err = f"{err} — lower the payable rule first"
    if err:
        raise HTTPException(status_code=400, detail=err)


async def insert_rule(d: dict) -> CommissionRule:
    await _validate(d)
    rule = CommissionRule(**d)
    doc = rule.model_dump()
    if key := payable_key(doc):
        doc["dedup_key"] = key
    try:
        await db.commission_rules.insert_one(doc)
    except DuplicateKeyError:  # the unique index is the last line of defence (e.g. two saves at the same moment)
        raise HTTPException(status_code=409, detail=DUPLICATE_PAYABLE)
    if rule.kind == "receivable":
        await note_receivable(rule.id)
    return rule


def _today() -> str:
    return datetime.now(IST).strftime("%Y-%m-%d")


def _created_today(doc: dict) -> bool:
    c = doc.get("created_at")
    return isinstance(c, datetime) and (c if c.tzinfo else c.replace(tzinfo=timezone.utc)).astimezone(IST).strftime("%Y-%m-%d") == _today()


@router.put("/commission/rules/{id}", response_model=CommissionRule)
async def update_rule(id: str, body: CommissionRuleIn, _: User = Depends(admin_only)):
    """Rate changes are versioned: the new rate applies from its effective date; earlier policies keep the old rate."""
    old = await db.commission_rules.find_one({"id": id}, {"_id": 0})
    if not old:
        raise HTTPException(status_code=404, detail="Rule not found")
    if old.get("superseded_by"):
        raise HTTPException(status_code=409, detail="This is an old version — edit the current rule instead")
    d = _clean(body)
    for k in AUTO_KEYS:  # the rule form does not show the auto-upload conditions → an edit keeps them
        if k not in body.model_fields_set:
            d[k] = old.get(k, d[k])
    return await apply_rule_update(old, d, body.apply_to_past, keep_terms=False)


AUTO_KEYS = ("age_max_years", "exclude_makes", "exclude_rtos", "exclude_new_makes", "hazardous_less", "dis_percent", "uw_remarks", "source_ref", "import_batch", "above_receivable_reason")


async def apply_rule_update(old: dict, d: dict, apply_to_past: bool = False, keep_terms: bool = True) -> CommissionRule:
    """keep_terms: Excel / partner-wise / bulk saves never see the T&C box, so they keep the rule's existing T&C."""
    if keep_terms:
        d = {**d, "terms": old.get("terms"), "terms_all_agents": bool(old.get("terms_all_agents"))}
    rule = await _apply_rule_update(old, d, apply_to_past)
    if rule.kind == "receivable":
        await note_receivable(rule.id)
    else:
        await _sync_chain(old)
    return rule


async def _sync_chain(doc: dict) -> None:
    """Keep dedup_key right on every version of this payable rule after an edit / stop / delete."""
    if doc.get("kind") == "payable":
        root = doc.get("version_of") or doc["id"]
        await sync_keys({"$or": [{"id": root}, {"version_of": root}, {"id": doc["id"]}]})


async def _apply_rule_update(old: dict, d: dict, apply_to_past: bool = False) -> CommissionRule:
    id = old["id"]
    if apply_to_past:  # correct the rule for every policy (incl. already uploaded ones): overwrite + drop its older versions
        root = old.get("version_of") or old["id"]
        await db.commission_rules.delete_many({"$or": [{"id": root}, {"version_of": root}], "id": {"$ne": id}})
        await _validate({**d, "id": id}, id)
        await db.commission_rules.update_one({"id": id}, {"$set": {**d, "updated_at": now_utc()}})
        return CommissionRule(**await db.commission_rules.find_one({"id": id}, {"_id": 0}))
    eff = d["valid_from"] or _today()
    if d.get("valid_to") and (not old.get("valid_to") or d["valid_to"] < old["valid_to"]):
        return await _window_update(old, d, eff)
    # only overwrite when the new date does not leave any earlier period on the old rate
    in_place = bool(old.get("valid_from")) and eff <= old["valid_from"]
    if in_place:
        await _validate({**d, "id": id}, id)
        await db.commission_rules.update_one({"id": id}, {"$set": {**d, "updated_at": now_utc()}})
        return CommissionRule(**await db.commission_rules.find_one({"id": id}, {"_id": 0}))
    if d["valid_to"] and d["valid_to"] < eff:
        raise HTTPException(status_code=400, detail="'Applicable to' date must be on or after the new effective date")
    new = CommissionRule(**{**d, "valid_from": eff}, version_of=old.get("version_of") or old["id"])
    await _validate(new.model_dump(), id)
    end = (date.fromisoformat(eff) - timedelta(days=1)).isoformat()
    if old.get("valid_to") and old["valid_to"] < end:
        end = old["valid_to"]
    await db.commission_rules.insert_one(new.model_dump())
    await db.commission_rules.update_one({"id": id}, {"$set": {"valid_to": end, "superseded_by": new.id, "updated_at": now_utc()}})
    return new


async def _window_update(old: dict, d: dict, eff: str) -> CommissionRule:
    """Revised rate for ONLY the From–To range: old rate before it, revised rate inside it, old rate again after it.
    Saved policy commission is never touched (an admin may recalculate the policies of the range explicitly)."""
    if d["valid_to"] < eff:
        raise HTTPException(status_code=400, detail="'Applicable to' date must be on or after the 'Applicable from' date")
    root = old.get("version_of") or old["id"]
    window = CommissionRule(**{**d, "valid_from": eff}, version_of=root)
    after = (date.fromisoformat(d["valid_to"]) + timedelta(days=1)).isoformat()
    keep = {k: v for k, v in old.items() if k not in ("id", "created_at", "updated_at", "superseded_by", "version_of", "valid_from", "valid_to")}
    cont = CommissionRule(**{**keep, "valid_from": after, "valid_to": old.get("valid_to")}, version_of=root)
    await _validate(window.model_dump(), old["id"])
    await _validate(cont.model_dump(), old["id"])
    before_end = (date.fromisoformat(eff) - timedelta(days=1)).isoformat()
    await db.commission_rules.insert_many([window.model_dump(), cont.model_dump()])
    await db.commission_rules.update_one({"id": old["id"]}, {"$set": {"valid_to": before_end, "superseded_by": window.id, "updated_at": now_utc()}})
    return window


@router.get("/commission/rules/{id}/range-policies", response_model=RangePolicies)
async def range_policies(id: str, _: User = Depends(admin_only)):
    """Existing policies this rule (grid line) covers — for an explicit admin Recalculate only. A policy is listed only when
    EVERY rule condition matches it (insurer, broker ids, partner / group, product, business type, RTO, age, NCB, cover, GVW…,
    risk start inside the rule dates) AND today's grid picks this rule for it. Sharing an insurer or product is not enough."""
    from lib.recalc_scope import broker_names, condition_miss, grid_miss, scope_of, tally
    from lib.commission import commissions_for, load_full_context

    r = await db.commission_rules.find_one({"id": id}, {"_id": 0})
    if not r:
        raise HTTPException(status_code=404, detail="Rule not found")
    q: dict = {"is_deleted": {"$ne": True}, "status": {"$in": ["extracted", "verified", "flagged"]}}
    rng = {k: v for k, v in (("$gte", r.get("valid_from")), ("$lte", r.get("valid_to") or _today())) if v}
    if rng:
        q["fields.start_date"] = rng
    if r.get("broker_ids"):
        q["broker_id"] = {"$in": r["broker_ids"]}  # stable id, never the display name
    if r.get("agent_id"):
        q["agent_id"] = r["agent_id"]
    docs = await db.policies.find(q, {"_id": 0, "history": 0}).sort("created_at", 1).to_list(20000)
    ctx = await load_full_context()
    brokers = await broker_names()
    cands, reasons = [], []
    for d in docs:
        miss = condition_miss(r, d, ctx[1], brokers)
        (reasons.append(miss) if miss else cands.append(d))
    fresh = await commissions_for([{k: v for k, v in d.items() if k != "commission_lock"} for d in cands], lock=False, ctx=ctx) if cands else {}
    ids = []
    for d in cands:
        miss = grid_miss(r, fresh.get(d["id"]))
        (reasons.append(miss) if miss else ids.append(d["id"]))
    return RangePolicies(rule_id=id, valid_from=r.get("valid_from"), valid_to=r.get("valid_to"), count=len(ids), policy_ids=ids[:500],
                         scope=await scope_of(r, brokers), excluded=len(reasons), excluded_reasons=tally(reasons))


@router.delete("/commission/rules/{id}")
async def delete_rule(id: str, _: User = Depends(admin_only)):
    """Rules added today are removed; older rules are stopped from today so past policies keep their commission."""
    doc = await db.commission_rules.find_one({"id": id}, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="Rule not found")
    if _created_today(doc):
        await db.commission_rules.delete_one({"id": id})
        valid_to = doc.get("valid_to")
        if valid_to and doc.get("version_of"):  # a date-range revision: drop its "old rate again after the range" twin too
            after = (date.fromisoformat(valid_to) + timedelta(days=1)).isoformat()
            twin = await db.commission_rules.find_one_and_delete({"version_of": doc["version_of"], "valid_from": after, "superseded_by": None, "id": {"$ne": id}})
            if twin and _created_today(twin):
                valid_to = twin.get("valid_to")
            elif twin:  # older twin → put it back, nothing to merge
                await db.commission_rules.insert_one(twin)
        # re-open the previous version this one replaced
        await db.commission_rules.update_one({"superseded_by": id}, {"$set": {"superseded_by": None, "valid_to": valid_to}})
        await _sync_chain(doc)
        return {"ok": True, "ended": False}
    end = (date.fromisoformat(_today()) - timedelta(days=1)).isoformat()
    await db.commission_rules.update_one({"id": id}, {"$set": {"valid_to": end, "superseded_by": "ended", "updated_at": now_utc()}})
    await _sync_chain(doc)
    return {"ok": True, "ended": True}


@router.get("/commission/masters", response_model=CommissionMasters)
async def commission_masters(_: User = Depends(current_user)):  # agents read labels for their rate card
    m = masters()
    custom = [d["name"] for d in await db.insurers.find({"active": True}, {"_id": 0, "name": 1}).sort("name", 1).to_list(500)]
    # one entry per insurer: names that are the same company (case / punctuation / "Company Limited" / cut short) show once,
    # under the most complete spelling
    m.insurers = [canonical(f) for f in families([*m.insurers, *custom])]
    for d in await db.vehicle_models.find({}, {"_id": 0}).sort("model", 1).to_list(5000):
        m.models.setdefault(d["make"], []).append(d["model"])
    # Product Master products (Marine / Fire / Engineering…) become pickable in the Commission Grid under their product type
    types = {t: list(v) for t, v in m.product_types.items()}
    async for d in db.product_master.find({"merged_into": None, "active": True}, {"_id": 0, "name": 1, "product_type": 1}).sort("name", 1):
        types.setdefault(d["product_type"] or "Others", [])
        if d["name"] not in types[d["product_type"] or "Others"]:
            types[d["product_type"] or "Others"].append(d["name"])
    m.product_types = types
    return m


@router.post("/commission/models")
async def add_vehicle_model(body: VehicleModelIn, _: User = Depends(admin_only)):
    make, model = body.make.strip(), " ".join(body.model.split())
    if not await db.vehicle_models.find_one({"make": make, "model": {"$regex": f"^{re.escape(model)}$", "$options": "i"}}, {"_id": 1}):
        await db.vehicle_models.insert_one({"make": make, "model": model, "created_at": now_utc()})
    return {"ok": True, "make": make, "model": model}


# ---------- company-wise RTO zones ----------
@router.get("/commission/zones", response_model=List[CompanyZone])
async def list_zones(_: User = Depends(current_user)):
    return [CompanyZone(**d) for d in await db.company_zones.find({}, {"_id": 0}).sort([("insurer", 1), ("name", 1)]).to_list(2000)]


@router.post("/commission/zones", response_model=CompanyZone)
async def save_zone(body: CompanyZoneIn, _: User = Depends(admin_only)):
    from lib.insurer_upload import in_rto_master, norm_rto
    raw = [r for r in body.rtos if r.strip()]
    rtos = sorted({norm_rto(r) or r.strip().upper().replace(" ", "") for r in raw})
    if not rtos:
        raise HTTPException(status_code=400, detail="Add at least one RTO code")
    from lib.insurer_upload import STATE_CODES
    bad = [r for r in rtos if r not in STATE_CODES and not (norm_rto(r) and in_rto_master(r))]  # whole-state prefixes (TN) stay allowed
    if bad:
        raise HTTPException(status_code=400, detail=f"Not in the RTO master: {', '.join(bad[:8])} — check the codes (e.g. TN58)")
    z = CompanyZone(insurer=(body.insurer or "").strip() or None, name=body.name.strip(), rtos=rtos)
    existing = await db.company_zones.find_one({"insurer": z.insurer, "name": {"$regex": f"^{re.escape(z.name)}$", "$options": "i"}}, {"_id": 0})
    if existing:  # same company + name = update its RTOs
        synced = existing.get("synced_rtos") if existing.get("synced_rtos") is not None else existing.get("rtos")  # remembered for Metro Group Sync
        await db.company_zones.update_one({"id": existing["id"]}, {"$set": {"rtos": rtos, "name": z.name, "synced_rtos": synced}})
        return CompanyZone(**{**existing, "rtos": rtos, "name": z.name, "synced_rtos": synced})
    z.synced_rtos = []  # a new group: no saved rule carries it yet
    await db.company_zones.insert_one(z.model_dump())
    return z


@router.delete("/commission/zones/{id}")
async def delete_zone(id: str, _: User = Depends(admin_only)):
    if not (await db.company_zones.delete_one({"id": id})).deleted_count:
        raise HTTPException(status_code=404, detail="Zone not found")
    return {"ok": True}


class GroupMembersIn(BaseModel):
    agent_ids: List[str]


@router.put("/agent-groups/{id}/margins", response_model=AgentGroup)
async def set_group_margins(id: str, body: GroupMarginsIn, _: User = Depends(require_roles("admin"))):
    g = await db.agent_groups.find_one({"id": id}, {"_id": 0})
    if not g:
        raise HTTPException(status_code=404, detail="Group not found")
    seen = set()
    for m in body.margins:
        m.insurer = (m.insurer or "").strip() or None
        m.product_type = (m.product_type or "").strip() or None
        m.product = (m.product or "").strip() or None
        m.business_type = (m.business_type or "").strip() or None
        if m.business_type and m.business_type not in BUSINESS_TYPES:
            raise HTTPException(status_code=400, detail=f"Unknown business type '{m.business_type}'")
        m.valid_from = (m.valid_from or "")[:10] or None
        if m.ended:  # admin-entered risk end date
            m.valid_to = (m.valid_to or "")[:10] or None
            m.ended = bool(m.valid_to)
            if m.valid_to and m.valid_from and m.valid_to < m.valid_from:
                raise HTTPException(status_code=400, detail=f"{m.insurer or 'All other companies'}: risk end date is before the risk start date")
        k = (m.insurer, m.product_type, m.product, m.business_type, m.valid_from)
        if k in seen:
            raise HTTPException(status_code=400, detail=f"{m.insurer or 'All other companies'} · {m.product or m.product_type or 'All products'} · {m.business_type or 'All business'} is listed twice with the same applicable date")
        seen.add(k)
    # same company + product with several dates = versions: each ends the day before the next one starts
    body.margins = [GroupMargin(**d) for d in chain_margins([m.model_dump() for m in body.margins])]
    await db.agent_groups.update_one({"id": id}, {"$set": {"margins": [m.model_dump() for m in body.margins]}})
    return AgentGroup(**{**g, "margins": [m.model_dump() for m in body.margins]})


def _rule_lines(r: dict) -> List[GroupMargin]:
    """One manual group payable rule → auto-grid line(s): the rule's % is the margin kept, one line per product type."""
    pct = next((r[k] for k in ("net_percent", "odtp_percent", "od_percent", "tp_percent") if r.get(k) is not None), None)
    if pct is None and r.get("flat_amount") is None:
        return []
    by_type: dict = {}
    for p in r.get("products") or []:
        t = next((t for t, items in masters().product_types.items() if p in items), None)
        by_type.setdefault(t, []).append(p)
    scopes = [(t, ps[0] if len(ps) == 1 else None) for t, ps in by_type.items()] or [(None, None)]
    return [GroupMargin(insurer=r.get("insurer") or None, product_type=t, product=prod if t else None, margin=min(100.0, max(0.0, pct or 0.0)),
                        od_margin=r.get("od_percent"), tp_margin=r.get("tp_percent"), flat_margin=r.get("flat_amount"),
                        valid_from=(r.get("valid_from") or "")[:10] or None, valid_to=(r.get("valid_to") or "")[:10] or None, ended=bool(r.get("valid_to")))
            for t, prod in scopes]


@router.get("/agent-groups/{id}/rule-lines", response_model=GroupRuleLines)
async def group_rule_lines(id: str, _: User = Depends(require_roles("admin"))):
    """The group's saved company payable rules, shown in the Auto grid dialog when the group has no auto-grid lines yet."""
    g = await db.agent_groups.find_one({"id": id}, {"_id": 0, "name": 1})
    if not g:
        raise HTTPException(status_code=404, detail="Group not found")
    rules = await db.commission_rules.find({"kind": "payable", "agent_group": g["name"], "agent_id": None, "active": True, "superseded_by": None},
                                           {"_id": 0}).sort("insurer", 1).to_list(500)
    out, seen = GroupRuleLines(), set()
    for r in rules:
        lines = [m for m in _rule_lines(r) if (k := (m.insurer, m.product_type, m.product, m.business_type, m.valid_from)) not in seen and not seen.add(k)]
        if lines:
            out.lines += lines
            out.rule_ids.append(r["id"])
            out.rule_names.append(r.get("name") or "")
    if out.rule_ids:
        agents = [a["id"] for a in await db.users.find({"role": "agent", "agent_group": g["name"]}, {"_id": 0, "id": 1}).to_list(5000)]
        docs = await db.policies.find({"is_deleted": {"$ne": True}, "agent_id": {"$in": agents}, "commission_lock.payable.payable_rule_id": {"$in": out.rule_ids}},
                                      {"_id": 0, "id": 1}).to_list(500)
        out.policy_ids = [d["id"] for d in docs]
    return out


@router.put("/agent-groups/{id}/members")
async def set_group_members(id: str, body: GroupMembersIn, _: User = Depends(admin_only)):
    """Put exactly these agents in the group (agents removed from the list leave the group)."""
    g = await db.agent_groups.find_one({"id": id}, {"_id": 0})
    if not g:
        raise HTTPException(status_code=404, detail="Group not found")
    await db.users.update_many({"agent_group": g["name"], "id": {"$nin": body.agent_ids}}, {"$set": {"agent_group": None}})
    res = await db.users.update_many({"role": "agent", "id": {"$in": body.agent_ids}}, {"$set": {"agent_group": g["name"]}})
    return {"ok": True, "members": res.matched_count}


@router.delete("/brokers/{id}")
async def delete_broker(id: str, _: User = Depends(admin_only)):
    used = await db.policies.count_documents({"broker_id": id, "is_deleted": {"$ne": True}}) + await db.commission_rules.count_documents({"$or": [{"broker_ids": id}, {"broker_id": id}]})
    if used:
        raise HTTPException(status_code=409, detail="Broker is used by policies or rules — mark it inactive instead")
    res = await db.brokers.delete_one({"id": id})
    if not res.deleted_count:
        raise HTTPException(status_code=404, detail="Broker not found")
    await db.users.update_many({"broker_id": id}, {"$set": {"broker_id": None}})
    return {"ok": True}


@router.get("/commission/insurers", response_model=List[str])
async def insurer_suggestions(_: User = Depends(admin_only)):
    names = await db.policies.distinct("fields.insurer", {"is_deleted": {"$ne": True}})
    return sorted({n.strip() for n in names if isinstance(n, str) and n.strip()})


_signature = signature  # shared with lib.commission (receivable cap uses the same notion of 'same conditions')


def _covers(p: dict, r: dict) -> bool:
    """True when every policy rule `r` matches is also matched by rule `p` (p is equal or broader)."""
    if p.get("insurer") and not (r.get("insurer") and insurer_matches(p["insurer"], r["insurer"])):
        return False
    if p.get("model") and str(p["model"]).lower() != str(r.get("model") or "").lower():
        return False
    for k in ("products", "vehicle_ages", "fuel_types", "tw_segments", "makes", "business_types", "broker_ids"):
        if p.get(k) and not (r.get(k) and set(r[k]) <= set(p[k])):
            return False
    if p.get("rtos") and not (r.get("rtos") and all(any(x.startswith(y) for y in p["rtos"]) for x in r["rtos"])):
        return False
    for k in ("ncb", "cover"):
        if (p.get(k) or "any") != "any" and (p.get(k) or "any") != (r.get(k) or "any"):
            return False
    for dim in ("gvw", "cc", "seating"):
        lo, hi = p.get(f"{dim}_min"), p.get(f"{dim}_max")
        rlo, rhi = r.get(f"{dim}_min"), r.get(f"{dim}_max")
        if lo is not None and (rlo is None or rlo < lo):
            return False
        if hi is not None and (rhi is None or rhi > hi):
            return False
    if p.get("valid_to") and (not r.get("valid_to") or r["valid_to"] > p["valid_to"]):
        return False
    return True


def _terms_key(r: dict) -> tuple:
    products = sorted(r.get("products") or [])
    return ((r.get("insurer") or "").strip().lower(), tuple(sorted(r.get("broker_ids") or [])), product_type_of(products) or "", tuple(products))


def _declined_for(declined: list, r: dict) -> list:
    word = ((r.get("insurer") or "").strip().split() or [""])[0].lower()
    products = r.get("products") or []
    ptype = product_type_of(products) or ""
    codes = set()
    for d in declined:
        if ((d.get("insurer") or "").strip().split() or [""])[0].lower() != word or not word:
            continue
        if d.get("product_type") and ptype and d["product_type"] != ptype:
            continue
        if d.get("products") and products and not set(d["products"]) & set(products):
            continue
        codes.update(c.upper() for c in d["rtos"])
    return sorted(codes)


@router.get("/commission/my-rates", response_model=AgentRateCard)
async def my_rates(agent_id: str = "", user: User = Depends(current_user)):
    """Payable commission rates that apply to an agent today or later. Agents always get their own; admin may preview any agent."""
    if user.role == "agent":
        agent_id = user.id
    elif user.role != "admin":
        raise HTTPException(status_code=403, detail="Only partners and admin can view the partner rate card")
    agent = await db.users.find_one({"id": agent_id, "role": "agent"}, {"_id": 0, "id": 1, "full_name": 1, "username": 1, "agent_group": 1}) if agent_id else None
    if agent_id and not agent:
        raise HTTPException(status_code=404, detail="Partner not found")
    today = _today()
    q = {"kind": "payable", "active": True, "$or": [{"valid_to": None}, {"valid_to": {"$gte": today}}]}
    rules = await db.commission_rules.find(q, {"_id": 0}).to_list(5000)
    group = (agent or {}).get("agent_group")
    if agent:
        rules = [r for r in rules if r.get("agent_id") in (None, agent["id"]) and r.get("agent_group") in (None, group)]
    else:  # admin without an agent picked: rates common to every agent
        rules = [r for r in rules if not r.get("agent_id") and not r.get("agent_group")]
    margins = []
    if group:
        margins = ((await db.agent_groups.find_one({"name": group}, {"_id": 0, "margins": 1})) or {}).get("margins") or []
    if margins:  # auto grid from receivable rules replaces the manual group / common payable rules for covered companies
        rules = [r for r in rules if r.get("agent_id") or group_margin(margins, r.get("insurer"), ptype=product_type_of(r.get("products") or []), on=today, product=single_product(r.get("products") or [])) is None]
        recs = await db.commission_rules.find({**q, "kind": "receivable"}, {"_id": 0}).to_list(5000)
        changes = sorted({m["valid_from"] for m in margins if m.get("valid_from") and m["valid_from"] > today})
        for rec in recs:
            ptype = product_type_of(rec.get("products") or [])
            start = max(today, rec.get("valid_from") or today)
            # one row per period: now, plus every future date a dated margin line changes this rate
            points = [start, *[d for d in changes if d > start and (not rec.get("valid_to") or d <= rec["valid_to"])]]
            rows, prev = [], None
            for d in points:
                line = group_margin_line(margins, rec.get("insurer"), ptype=ptype, on=d, product=single_product(rec.get("products") or []))
                m = (line["margin"], line.get("od_margin"), line.get("tp_margin"), line.get("flat_margin")) if line else None
                if m == prev:
                    continue
                if rows:
                    rows[-1]["valid_to"] = (date.fromisoformat(d) - timedelta(days=1)).isoformat()
                if m is not None:
                    vf = rec.get("valid_from") if d == start else d
                    rows.append({**derive_payable(rec, line), "id": f"auto-{rec['id']}" + ("" if d == start else f"-{d}"), "valid_from": vf, "agent_group": group, "agent_id": None})
                prev = m
            rules.extend(rows)
    # a personal / group rule with the same conditions always wins over the common one (higher match score),
    # so never show the overridden common/group rate to this agent
    level = lambda r: 2 if r.get("agent_id") else 1 if r.get("agent_group") else 0  # noqa: E731
    best_level: dict = {}
    for r in rules:
        if not r.get("valid_from") or r["valid_from"] <= today:
            best_level[_signature(r)] = max(best_level.get(_signature(r), 0), level(r))
    rules = [r for r in rules if level(r) >= best_level.get(_signature(r), 0)]
    # the payout engine always uses a matching personal rule first — hide any other rate a personal rule fully covers
    personal = [r for r in rules if r.get("agent_id") and (not r.get("valid_from") or r["valid_from"] <= today)]
    rules = [r for r in rules if r.get("agent_id") or not any(_covers(p, r) for p in personal)]
    # commission holds: hide rates from the hold date; before it, flag the date the rate stops
    holds = [h for h in await db.commission_holds.find({}, {"_id": 0}).to_list(1000) if not h.get("released_on") or h["released_on"] > today]
    if not agent:
        holds = [h for h in holds if not h.get("agent_ids") and not h.get("agent_groups")]
    kept = []
    for r in rules:
        hit = [h for h in holds if (not h.get("insurer") or r.get("insurer")) and hold_covers(h, r.get("insurer"), product_type_of(r.get("products") or []), single_product(r.get("products") or []), agent, r.get("broker_ids") or [])]
        if any(h["hold_from"] <= today for h in hit):
            continue
        r = {**r, "hold_from": min(h["hold_from"] for h in hit)} if hit else r
        kept.append(r)
    rules = kept
    # T&C: a rule's own T&C shows to the partner(s) the rule is for; "all partners" T&C also shows on every other rate
    # with exactly the same Company + Broker + Product type + Product combination — never across combinations
    shared: dict = {}
    for t in await db.commission_rules.find({**q, "terms_all_agents": True, "terms": {"$nin": [None, ""]}}, {"_id": 0}).to_list(5000):
        shared.setdefault(_terms_key(t), []).append(t["terms"].strip())
    for r in rules:
        own = (r.get("terms") or "").strip()
        r["terms"] = list(dict.fromkeys([*([own] if own else []), *shared.get(_terms_key(r), [])]))
    # display only: pure-RTO declined entries for the rate's company + product (calculation is untouched)
    declined = [d for d in await db.declined_rtos.find({}, {"_id": 0}).to_list(1000)
                if d.get("rtos") and not (d.get("makes") or d.get("models") or any(d.get(k) is not None for k in ("cc_min", "cc_max", "gvw_min", "gvw_max")))]
    for r in rules:
        r["declined_rtos"] = _declined_for(declined, r)
    rates = [
        AgentRate(**{k: r.get(k) for k in AgentRate.model_fields if k in r},
                  personal=bool(r.get("agent_id")), group_rate=bool(r.get("agent_group")), upcoming=bool(r.get("valid_from") and r["valid_from"] > today))
        for r in rules
    ]
    rates.sort(key=lambda a: (a.insurer or "~", ",".join(a.products), a.valid_from or ""))
    return AgentRateCard(
        agent_name=agent["full_name"] if agent else None, agent_code=agent["username"].upper() if agent else None,
        agent_group=group, as_of=today, rates=rates,
    )


@router.get("/policies/{id}/commission", response_model=CommissionResult)
async def policy_commission(id: str, user: User = Depends(admin_only)):
    doc = await load_scoped(id, user)
    res = (await commissions_for([doc])).get(id) or CommissionResult(note="No commission rules set up yet")
    if res.receivable is None or res.payable is None:
        res.misses = await explain_policy(doc)
    return res


def _money(v) -> str:
    return "—" if v is None else f"₹{v:,.2f}"
