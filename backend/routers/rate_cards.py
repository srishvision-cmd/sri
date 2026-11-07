"""Payables Update — Rate Cards (replace per-partner rule forms; partner groups are not used on this page).

Saving a card = for each partner on it × each current receivable rule of the card's company / broker / product, one
payable rule with exactly the receivable rule's conditions (GVW, RTO, make, age, NCB, exclusions, hazardous −N%) and the
card % (or receivable − points). Written through the existing process_rows (versioning, payable ≤ receivable, idempotent),
recorded as a rollback batch. The engine is unchanged: a partner's own rule already wins over group margins."""
from datetime import date, timedelta
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException

from lib.auth import require_roles
from lib.commission import derive_payable, insurer_matches, product_type_of, rate_text
from lib.db import db
from models.common import now_utc
from models.masters import PRODUCT_TYPES
from models.rate_card import CardApplyOut, CardCeiling, CardRow, RateCard, RateCardIn, RateCardView
from models.user import User

router = APIRouter(prefix="/commission/rate-cards", tags=["rate-cards"])
admin_only = require_roles("admin")
COND_KEYS = ("rtos", "vehicle_ages", "fuel_types", "tw_segments", "business_types", "makes", "exclude_makes", "exclude_rtos", "exclude_new_makes")


async def _agents() -> list[dict]:
    return await db.users.find({"role": "agent"}, {"_id": 0, "id": 1, "username": 1, "full_name": 1, "agent_group": 1}).to_list(5000)


def _members(card: dict, cards: list[dict], agents: list[dict]) -> list[str]:
    on_card = {p for c in cards for p in c.get("partner_ids") or []}
    extra = [a["id"] for a in agents if card.get("is_default") and a["id"] not in on_card and not a.get("agent_group")]
    return list(dict.fromkeys([*(card.get("partner_ids") or []), *extra]))


async def _receivables(card: dict) -> list[dict]:
    on = card["valid_from"]
    out = []
    for r in await db.commission_rules.find({"kind": "receivable", "active": True, "superseded_by": None}, {"_id": 0}).to_list(5000):
        if r.get("valid_to") and r["valid_to"] < on:
            continue
        if card.get("insurer") and not (r.get("insurer") and (r["insurer"] == card["insurer"] or insurer_matches(card["insurer"], r["insurer"]))):
            continue
        if card.get("broker_id") and r.get("broker_ids") and card["broker_id"] not in r["broker_ids"]:
            continue
        out.append(r)
    return out


def _row_for(rec: dict, rows: list[CardRow]) -> Optional[CardRow]:
    """Most specific card row for a receivable rule: the product row beats the product-type row."""
    prods = rec.get("products") or []
    ptype = product_type_of(prods)
    if not ptype:
        return None
    exact = next((x for x in rows if x.product_type == ptype and x.product and prods == [x.product]), None)
    return exact or next((x for x in rows if x.product_type == ptype and not x.product), None)


def _payable_rates(rec: dict, row: CardRow) -> dict:
    if row.mode == "margin":
        d = derive_payable(rec, row.margin or 0)
        return {k: d.get(k) for k in ("od_percent", "tp_percent", "net_percent", "odtp_percent", "flat_amount")}
    return {"od_percent": row.od_percent, "tp_percent": row.tp_percent, "net_percent": row.net_percent, "odtp_percent": None, "flat_amount": None}


def _ceilings(rows: list[CardRow], recs: list[dict]) -> list[CardCeiling]:
    out = []
    for row in rows:
        mine = [r for r in recs if _row_for(r, [row]) is row]
        mx = lambda k: max((r[k] for r in mine if r.get(k) is not None), default=None)  # noqa: E731
        texts = sorted({t for r in mine if (t := rate_text(r))})
        out.append(CardCeiling(product_type=row.product_type, product=row.product, rules=len(mine), od_max=mx("od_percent"), tp_max=mx("tp_percent"),
                               net_max=mx("net_percent"), text=(" / ".join(texts[:3]) + (f" … (+{len(texts) - 3})" if len(texts) > 3 else "")) or "no receivable rule"))
    return out


def _check(body: RateCardIn) -> None:
    for r in body.rows:
        if r.product_type not in PRODUCT_TYPES:
            raise HTTPException(status_code=400, detail=f"Unknown product type '{r.product_type}'")
        if r.product and r.product not in PRODUCT_TYPES[r.product_type]:
            raise HTTPException(status_code=400, detail=f"'{r.product}' is not a {r.product_type} product")
        if r.mode == "margin" and r.margin is None:
            raise HTTPException(status_code=400, detail=f"{r.product or r.product_type}: enter the points below receivable")
        if r.mode == "rate" and all(v is None for v in (r.od_percent, r.tp_percent, r.net_percent)):
            raise HTTPException(status_code=400, detail=f"{r.product or r.product_type}: enter OD %, TP % or Net %")
    keys = [(r.product_type, r.product) for r in body.rows]
    if len(keys) != len(set(keys)):
        raise HTTPException(status_code=400, detail="Each product appears once on a card")
    try:
        date.fromisoformat(body.valid_from)
    except ValueError:
        raise HTTPException(status_code=400, detail="Effective from must be a date")


@router.get("", response_model=List[RateCardView])
async def list_cards(_: User = Depends(admin_only)):
    cards = await db.rate_cards.find({}, {"_id": 0}).sort("name", 1).to_list(200)
    agents = await _agents()
    out = []
    for c in cards:
        rows = [CardRow(**r) for r in c.get("rows") or []]
        out.append(RateCardView(**c, members=len(_members(c, cards, agents)), ceilings=_ceilings(rows, await _receivables(c))))
    return out


async def _save(body: RateCardIn, id: Optional[str]) -> RateCard:
    _check(body)
    if body.is_default:
        await db.rate_cards.update_many({"id": {"$ne": id}}, {"$set": {"is_default": False}})
    if body.partner_ids:  # a partner is on one card only — assigning moves them
        await db.rate_cards.update_many({"id": {"$ne": id}}, {"$pull": {"partner_ids": {"$in": body.partner_ids}}})
    if id:
        old = await db.rate_cards.find_one({"id": id}, {"_id": 0})
        if not old:
            raise HTTPException(status_code=404, detail="Rate card not found")
        card = RateCard(**{**old, **body.model_dump(), "id": id, "updated_at": now_utc().isoformat()})
        await db.rate_cards.replace_one({"id": id}, card.model_dump())
    else:
        card = RateCard(**body.model_dump())
        await db.rate_cards.insert_one(card.model_dump())
    return card


@router.post("", response_model=RateCard)
async def create_card(body: RateCardIn, _: User = Depends(admin_only)):
    return await _save(body, None)


@router.put("/{id}", response_model=RateCard)
async def update_card(id: str, body: RateCardIn, _: User = Depends(admin_only)):
    return await _save(body, id)


@router.delete("/{id}")
async def delete_card(id: str, _: User = Depends(admin_only)):
    if await db.commission_rules.count_documents({"import_batch": f"card:{id}", "superseded_by": None}):
        raise HTTPException(status_code=409, detail="This card has live payable rules — move its partners to another card and save, then delete it")
    await db.rate_cards.delete_one({"id": id})
    return {"ok": True}


def _raw(rec: dict, row: CardRow, agent: dict, card: dict, bnames: dict) -> dict:
    prods = rec.get("products") or []
    ptype = product_type_of(prods)
    raw = {"kind": "Payable", "name": f"{card['name']} · {rec['name']}"[:120], "insurer": rec.get("insurer") or "All companies",
           "broker": ", ".join(bnames[b] for b in rec.get("broker_ids") or [] if b in bnames), "agent_code": agent["username"],
           "ptype": ptype or "All products", "products": ", ".join(prods), "model": rec.get("model") or "",
           "ncb": rec.get("ncb") if rec.get("ncb") in ("with", "without") else "", "cover": rec.get("cover") if rec.get("cover") in ("package", "satp") else "",
           **{k: rec.get(k) for k in ("gvw_min", "gvw_max", "cc_min", "cc_max", "seating_min", "seating_max")},
           **_payable_rates(rec, row), "hazardous_less": rec.get("hazardous_less"), "source_ref": f"Rate card {card['name']} · from receivable '{rec['name']}'",
           "import_batch": f"card:{card['id']}"}
    for k in COND_KEYS:
        raw[k] = ", ".join(rec.get(k) or []) if k in ("rtos", "vehicle_ages", "fuel_types", "tw_segments", "business_types", "makes") else (rec.get(k) or [])
    return raw


@router.post("/{id}/apply", response_model=CardApplyOut)
async def apply_card(id: str, preview: bool = True, user: User = Depends(admin_only)):
    from routers.auto_upload import SNAP, _snapshot
    from routers.commission import _sync_chain, _today
    from routers.commission_grid import process_rows
    card = await db.rate_cards.find_one({"id": id}, {"_id": 0})
    if not card:
        raise HTTPException(status_code=404, detail="Rate card not found")
    if card["valid_from"][:7] != _today()[:7]:
        raise HTTPException(status_code=400, detail="Rate effective date must be within the current month — change the card's Effective from")
    cards = await db.rate_cards.find({}, {"_id": 0}).to_list(200)
    agents = {a["id"]: a for a in await _agents()}
    members = [m for m in _members(card, cards, list(agents.values())) if m in agents]
    recs = await _receivables(card)
    bnames = {b["id"]: b["name"] for b in await db.brokers.find({}, {"_id": 0, "id": 1, "name": 1}).to_list(1000)}
    base_rows = [CardRow(**r) for r in card.get("rows") or []]
    parsed, n = [], 0
    for aid in members:
        over = {(r.product_type, r.product): r for r in (CardRow(**x) for x in (card.get("overrides") or {}).get(aid, []))}
        rows = [over.get((r.product_type, r.product), r) for r in base_rows] + [r for k, r in over.items() if k not in {(x.product_type, x.product) for x in base_rows}]
        for rec in recs:
            row = _row_for(rec, rows)
            if row:
                n += 1
                parsed.append((n, _raw(rec, row, agents[aid], card, bnames), f"{agents[aid].get('full_name') or agents[aid]['username']}"))
    # card rules no longer produced (partner moved off, product removed, receivable ended) are stopped the day before
    wanted = {(p[1]["agent_code"].lower(), p[1]["name"]) for p in parsed}
    uname = {a["id"]: a["username"].lower() for a in agents.values()}
    stale = [r for r in await db.commission_rules.find({"import_batch": f"card:{id}", "superseded_by": None}, {"_id": 0}).to_list(20000)
             if (uname.get(r.get("agent_id") or "", ""), r["name"]) not in wanted]
    before = None if preview else await _snapshot()
    res = await process_rows(parsed, preview, card["valid_from"], None, False)
    ended = [f"{uname.get(r.get('agent_id') or '', '?').upper()} · {r['name']}" for r in stale]
    if preview:
        return CardApplyOut(preview=True, partners=len(members), rules=res, ended=ended)
    end = (date.fromisoformat(card["valid_from"]) - timedelta(days=1)).isoformat()
    for r in stale:
        await db.commission_rules.update_one({"id": r["id"]}, {"$set": {"valid_to": max(end, r.get("valid_from") or end), "superseded_by": "ended", "updated_at": now_utc()}})
        await _sync_chain(r)
    after = await _snapshot()
    import uuid
    batch = str(uuid.uuid4())
    await db.rule_upload_batches.insert_one({
        "id": batch, "file_name": f"Rate card: {card['name']}", "insurer": card.get("insurer") or "All companies", "valid_from": card["valid_from"],
        "by_name": user.full_name, "at": now_utc().isoformat(), "rolled_back_at": None,
        "summary": f"{len(members)} partners · {res.created} new · {res.updated} updated · {res.unchanged} unchanged payable rules · {len(stale)} stopped",
        "created": {c: [i for i in after[c] if i not in before[c]] for c in SNAP},
        "changed": {c: [d for i, d in before[c].items() if i in after[c] and after[c][i] != d] for c in SNAP}})
    return CardApplyOut(preview=False, batch_id=batch, partners=len(members), rules=res, ended=ended)
