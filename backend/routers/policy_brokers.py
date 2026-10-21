"""Broker Master (Commission Grid → Brokers on policies): canonical broker / POS names with BRK codes, a review list of
proposed mappings for existing policies, and apply. Only the new policy_broker_* link fields are written — the name
printed on the policy (fields.intermediary_name), the commission broker and all history stay exactly as they were."""
import re
import uuid
from typing import List

from fastapi import APIRouter, Depends, HTTPException
from pymongo import ReturnDocument

from lib.auth import current_user, require_roles
from lib.broker_match import broker_key, canonical, clean_broker_name, masters, next_code, similar, split_branch
from lib.db import db
from models.common import now_utc
from models.policy_broker import (BrokerMapApplyIn, BrokerMapCandidate, BrokerMapProposal, BrokerMapResult, BrokerMapText,
                                  PolicyBroker, PolicyBrokerIn, RematchApplyIn, RematchRow)
from models.user import User

router = APIRouter()
admin_only = require_roles("admin")
LIVE = {"is_deleted": {"$ne": True}}


async def _counts() -> dict:
    rows = await db.policies.aggregate([{"$match": {**LIVE, "policy_broker_id": {"$ne": None}}}, {"$group": {"_id": "$policy_broker_id", "n": {"$sum": 1}}}]).to_list(5000)
    return {r["_id"]: r["n"] for r in rows}


@router.get("/policy-brokers", response_model=List[PolicyBroker])
async def list_policy_brokers(user: User = Depends(current_user)):
    if user.role == "agent":  # partners never see broker data
        raise HTTPException(status_code=403, detail="Not allowed")
    counts = await _counts()
    return [PolicyBroker(**m, policy_count=counts.get(m["id"], 0)) for m in await masters()]


@router.put("/policy-brokers/{id}", response_model=PolicyBroker)
async def update_policy_broker(id: str, body: PolicyBrokerIn, _: User = Depends(admin_only)):
    name = " ".join(body.name.split())
    if await db.policy_brokers.find_one({"id": {"$ne": id}, "name": {"$regex": f"^{re.escape(name)}$", "$options": "i"}}, {"_id": 1}):
        raise HTTPException(status_code=409, detail="Another broker already has this name")
    aliases = sorted({" ".join(a.split()) for a in body.aliases if a.strip()} - {name})
    doc = await db.policy_brokers.find_one_and_update({"id": id}, {"$set": {"name": name, "aliases": aliases}}, {"_id": 0}, return_document=ReturnDocument.AFTER)
    if not doc:
        raise HTTPException(status_code=404, detail="Broker not found")
    await db.policies.update_many({"policy_broker_id": id}, {"$set": {"policy_broker_name": name}})  # display name only
    return PolicyBroker(**doc, policy_count=(await _counts()).get(id, 0))


@router.get("/policy-brokers/review", response_model=List[BrokerMapProposal])
async def review_mappings(_: User = Depends(admin_only)):
    """Every printed broker name on policies not linked yet, grouped by normalised identity, with a proposal."""
    rows = await db.policies.aggregate([
        {"$match": {**LIVE, "policy_broker_id": None, "fields.intermediary_name": {"$nin": [None, ""]}}},
        {"$group": {"_id": "$fields.intermediary_name", "n": {"$sum": 1}}},
    ]).to_list(5000)
    groups: dict[str, list[BrokerMapText]] = {}
    for r in rows:
        if (k := broker_key(r["_id"])):
            groups.setdefault(k, []).append(BrokerMapText(text=r["_id"], count=r["n"]))
    ms = await masters()
    mkeys = [(m, {broker_key(n) for n in [m["name"], *m.get("aliases", [])]}) for m in ms]
    out = []
    for k, texts in groups.items():
        texts.sort(key=lambda t: -t.count)
        exact = next((m for m, keys in mkeys if k in keys), None)
        cands = [] if exact else [BrokerMapCandidate(broker_id=m["id"], code=m["code"], name=m["name"], reason=r)
                                  for m, keys in mkeys if (r := next((x for x in (similar(k, y) for y in keys) if x), None))]
        if not exact:
            cands += [BrokerMapCandidate(name=canonical([t.text for t in o]), reason=r) for ok, o in groups.items() if ok != k and (r := similar(k, ok))]
        out.append(BrokerMapProposal(
            key=k, texts=texts, policy_count=sum(t.count for t in texts), suggested_name=exact["name"] if exact else canonical([t.text for t in texts]),
            status="match" if exact else "uncertain" if cands else "new", broker_id=exact and exact["id"], broker_code=exact and exact["code"],
            broker_name=exact and exact["name"], candidates=cands, branch=split_branch(texts[0].text)[1]))
    order = {"uncertain": 0, "match": 1, "new": 2}
    return sorted(out, key=lambda p: (order[p.status], -p.policy_count))


@router.post("/policy-brokers/review/apply", response_model=BrokerMapResult)
async def apply_mappings(body: BrokerMapApplyIn, _: User = Depends(admin_only)):
    res = BrokerMapResult(created=0, linked_groups=0, policies_linked=0, skipped=0)
    for it in body.items:
        if it.action == "skip":
            res.skipped += 1
            continue
        texts = [t for t in it.texts if broker_key(t) == it.key]  # only spellings that really are this group
        if not texts:
            raise HTTPException(status_code=400, detail=f"No spelling matches group {it.key}")
        if it.action == "flag":  # uncertain: no link, just the "verify" flag on the unlinked policies
            r = await db.policies.update_many({**LIVE, "policy_broker_id": None, "fields.intermediary_name": {"$in": texts}},
                                              {"$set": {"policy_broker_review": True, "policy_broker_note": (it.note or "Uncertain broker match — review in Broker Master")[:300]}})
            res.flagged += r.modified_count
            continue
        if it.action == "create":
            name = " ".join((it.name or canonical(texts)).split())
            if len(name) < 2:
                raise HTTPException(status_code=400, detail="Broker name is too short")
            m = await db.policy_brokers.find_one({"name": {"$regex": f"^{re.escape(name)}$", "$options": "i"}}, {"_id": 0})
            if not m:
                m = {"id": str(uuid.uuid4()), "code": await next_code(), "name": name, "aliases": [], "created_at": now_utc()}
                await db.policy_brokers.insert_one({**m})
                res.created += 1
        else:
            m = await db.policy_brokers.find_one({"id": it.broker_id}, {"_id": 0}) if it.broker_id else None
            if not m:
                raise HTTPException(status_code=400, detail="Pick the master broker to link to")
        # printed spellings become aliases so future uploads match automatically
        await db.policy_brokers.update_one({"id": m["id"]}, {"$addToSet": {"aliases": {"$each": [t for t in texts if t != m["name"]]}}})
        r = await db.policies.update_many(
            {**LIVE, "policy_broker_id": None, "fields.intermediary_name": {"$in": texts}},
            {"$set": {"policy_broker_id": m["id"], "policy_broker_code": m["code"], "policy_broker_name": m["name"], "policy_broker_review": False},
             "$unset": {"policy_broker_note": ""}})
        res.linked_groups += 1
        res.policies_linked += r.modified_count
    return res


async def _rematch_rows() -> list[RematchRow]:
    """Unlinked printed names (incl. ones flagged "verify") whose cleaned form equals a master name / alias."""
    lookup: dict[str, tuple[dict, str]] = {}
    for m in await masters():
        for n in [m["name"], *m.get("aliases", [])]:
            lookup.setdefault(broker_key(n), (m, n))
    rows = await db.policies.aggregate([
        {"$match": {**LIVE, "policy_broker_id": None, "fields.intermediary_name": {"$nin": [None, ""]}}},
        {"$group": {"_id": "$fields.intermediary_name", "n": {"$sum": 1}}},
    ]).to_list(5000)
    out = []
    for r in rows:
        hit = lookup.get(broker_key(r["_id"]))
        if hit:
            m, via = hit
            out.append(RematchRow(text=r["_id"], cleaned=clean_broker_name(r["_id"]), count=r["n"], broker_id=m["id"], code=m["code"], name=m["name"], via=via))
    return sorted(out, key=lambda x: (x.code, -x.count))


@router.get("/policy-brokers/rematch/preview", response_model=List[RematchRow])
async def rematch_preview(_: User = Depends(admin_only)):
    return await _rematch_rows()


@router.post("/policy-brokers/rematch/apply", response_model=BrokerMapResult)
async def rematch_apply(body: RematchApplyIn, _: User = Depends(admin_only)):
    """Link the confirmed printed names to the master they match (recomputed here; only unlinked policies, link fields only)."""
    res = BrokerMapResult(created=0, linked_groups=0, policies_linked=0, skipped=0)
    wanted = set(body.texts)
    for row in await _rematch_rows():
        if row.text not in wanted:
            continue
        await db.policy_brokers.update_one({"id": row.broker_id}, {"$addToSet": {"aliases": row.text}})
        r = await db.policies.update_many(
            {**LIVE, "policy_broker_id": None, "fields.intermediary_name": row.text},
            {"$set": {"policy_broker_id": row.broker_id, "policy_broker_code": row.code, "policy_broker_name": row.name, "policy_broker_review": False},
             "$unset": {"policy_broker_note": ""}})
        res.linked_groups += 1
        res.policies_linked += r.modified_count
    res.skipped = len(wanted) - res.linked_groups
    return res
