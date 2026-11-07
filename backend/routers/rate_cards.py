"""Payables Update — Rate Cards (replace per-partner rule forms; partner groups are not used on this page).

Saving a card = for each partner on it × each current receivable rule of the card's company / broker / product, one
payable rule with exactly the receivable rule's conditions (GVW, RTO, make, age, NCB, exclusions, hazardous −N%) and the
card % (or receivable − points). Written through the existing process_rows (versioning, payable ≤ receivable, idempotent),
recorded as a rollback batch. The engine is unchanged: a partner's own rule already wins over group margins."""
from datetime import date, timedelta
from typing import List, Optional

import hmac
import io
import os
import re

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from openpyxl import Workbook, load_workbook

from lib.auth import require_roles
from lib.commission import derive_payable, insurer_matches, product_type_of, rate_text
from lib.db import db
from models.common import now_utc
from models.masters import PRODUCT_TYPES
from models.policy import BUSINESS_TYPES
from models.rate_card import (CardApplyOut, CardCeiling, CardRow, CopyMonthIn, CopyMonthOut, GroupMoveOut, GroupMovePlan, PartnerUploadLine, PartnerUploadOut, RateCard, RateCardIn,
                               RateCardView)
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


def _ins_ok(row: CardRow, rec: dict) -> bool:
    return not row.insurer or bool(rec.get("insurer") and (rec["insurer"] == row.insurer or insurer_matches(row.insurer, rec["insurer"])))


def _row_for(rec: dict, rows: list[CardRow]) -> Optional[CardRow]:
    """Most specific card row for a receivable rule: company + product > company + type > product > type."""
    prods = rec.get("products") or []
    ptype = product_type_of(prods)
    if not ptype:
        return None
    fit = [x for x in rows if x.product_type == ptype and (not x.product or prods == [x.product]) and _ins_ok(x, rec) and not x.business_type]
    return max(fit, key=lambda x: (bool(x.insurer), bool(x.product)), default=None)


def _rows_for(rec: dict, rows: list[CardRow]) -> list[CardRow]:
    """All-business line plus one line per business type (New / Renewal…) the card sets for this rule's product.
    A business-type line is skipped when the receivable rule itself excludes that business type."""
    out = [r] if (r := _row_for(rec, rows)) else []
    prods, ptype = rec.get("products") or [], product_type_of(rec.get("products") or [])
    for bt in dict.fromkeys(x.business_type for x in rows if x.business_type):
        if rec.get("business_types") and bt not in rec["business_types"]:
            continue
        fit = [x for x in rows if x.business_type == bt and x.product_type == ptype and (not x.product or prods == [x.product]) and _ins_ok(x, rec)]
        if fit:
            out.append(max(fit, key=lambda x: (bool(x.insurer), bool(x.product))))
    return out


def _above(rec: dict, rates: dict) -> bool:
    return any(rates.get(k) is not None and rec.get(k) is not None and rates[k] > rec[k] for k in ("od_percent", "tp_percent", "net_percent", "odtp_percent"))


def _payable_rates(rec: dict, row: CardRow) -> dict:
    if row.mode == "margin":
        d = derive_payable(rec, row.margin or 0, tp_margin=row.tp_margin, od_margin=row.od_margin)
        return {k: d.get(k) for k in ("od_percent", "tp_percent", "net_percent", "odtp_percent", "flat_amount")}
    return {"od_percent": row.od_percent, "tp_percent": row.tp_percent, "net_percent": row.net_percent, "odtp_percent": None, "flat_amount": None}


def _ceilings(rows: list[CardRow], recs: list[dict]) -> list[CardCeiling]:
    out = []
    for row in rows:
        mine = [r for r in recs if any(x is row for x in _rows_for(r, [row]))]
        mx = lambda k: max((r[k] for r in mine if r.get(k) is not None), default=None)  # noqa: E731
        mn = lambda k: min((r[k] for r in mine if r.get(k) is not None), default=None)  # noqa: E731
        texts = sorted({t for r in mine if (t := rate_text(r))})
        out.append(CardCeiling(insurer=row.insurer, business_type=row.business_type, product_type=row.product_type, product=row.product, rules=len(mine), od_max=mx("od_percent"), tp_max=mx("tp_percent"),
                               net_max=mx("net_percent"), od_min=mn("od_percent"), tp_min=mn("tp_percent"), net_min=mn("net_percent"), text=(" / ".join(texts[:3]) + (f" … (+{len(texts) - 3})" if len(texts) > 3 else "")) or "no receivable rule"))
    return out


def _check(body: RateCardIn) -> None:
    for r in body.rows:
        if r.product_type not in PRODUCT_TYPES:
            raise HTTPException(status_code=400, detail=f"Unknown product type '{r.product_type}'")
        if r.product and r.product not in PRODUCT_TYPES[r.product_type]:
            raise HTTPException(status_code=400, detail=f"'{r.product}' is not a {r.product_type} product")
        if r.business_type and r.business_type not in BUSINESS_TYPES:
            raise HTTPException(status_code=400, detail=f"Business type must be one of {', '.join(BUSINESS_TYPES)}")
        if r.mode == "margin" and r.margin is None:
            raise HTTPException(status_code=400, detail=f"{r.product or r.product_type}: enter the points below receivable")
        if r.mode == "rate" and all(v is None for v in (r.od_percent, r.tp_percent, r.net_percent)):
            raise HTTPException(status_code=400, detail=f"{r.product or r.product_type}: enter OD %, TP % or Net %")
    keys = [_k(r) for r in body.rows]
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
    raw = {"kind": "Payable", "name": f"{card['name']} · {rec['name']}{' · ' + row.business_type if row.business_type else ''}"[:120], "insurer": rec.get("insurer") or "All companies",
           "broker": ", ".join(bnames[b] for b in rec.get("broker_ids") or [] if b in bnames), "agent_code": agent["username"],
           "ptype": ptype or "All products", "products": ", ".join(prods), "model": rec.get("model") or "",
           "ncb": rec.get("ncb") if rec.get("ncb") in ("with", "without") else "", "cover": rec.get("cover") if rec.get("cover") in ("package", "satp") else "",
           **{k: rec.get(k) for k in ("gvw_min", "gvw_max", "cc_min", "cc_max", "seating_min", "seating_max")},
           **(rates := _payable_rates(rec, row)), "hazardous_less": rec.get("hazardous_less"), "age_max_years": rec.get("age_max_years"),
           "above_receivable_reason": (row.override_reason or "").strip()[:300] or None if _above(rec, rates) else None, "source_ref": f"Rate card {card['name']} · from receivable '{rec['name']}'",
           "import_batch": f"card:{card['id']}"}
    for k in COND_KEYS:
        raw[k] = ", ".join(rec.get(k) or []) if k in ("rtos", "vehicle_ages", "fuel_types", "tw_segments", "business_types", "makes") else (rec.get(k) or [])
    if row.business_type:
        raw["business_types"] = row.business_type
    return raw


@router.post("/{id}/apply", response_model=CardApplyOut)
async def apply_card(id: str, preview: bool = True, user: User = Depends(admin_only)):
    return await _apply(id, preview, user)


async def _apply(id: str, preview: bool, user: User) -> CardApplyOut:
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
        over = {_k(r): r for r in (CardRow(**x) for x in (card.get("overrides") or {}).get(aid, []))}
        rows = [over.get(_k(r), r) for r in base_rows] + [r for k, r in over.items() if k not in {_k(x) for x in base_rows}]
        for rec in recs:
            for row in _rows_for(rec, rows):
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
    overs = [f"{p[2]} · {p[1]['name']} — {p[1]['above_receivable_reason']}" for p in parsed if p[1].get("above_receivable_reason")]
    if preview:
        return CardApplyOut(preview=True, partners=len(members), rules=res, ended=ended, overrides=overs)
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
        "summary": f"{len(members)} partners · {res.created} new · {res.updated} updated · {res.unchanged} unchanged payable rules · {len(stale)} stopped"
                   + (f" · {len(overs)} above receivable (reason: {'; '.join(sorted({o.split(' — ', 1)[1] for o in overs}))[:200]})" if overs else ""),
        "overrides": overs,
        "created": {c: [i for i in after[c] if i not in before[c]] for c in SNAP},
        "changed": {c: [d for i, d in before[c].items() if i in after[c] and after[c][i] != d] for c in SNAP}})
    return CardApplyOut(preview=False, batch_id=batch, partners=len(members), rules=res, ended=ended, overrides=overs)


def _k(r: CardRow) -> tuple:
    return (r.insurer, r.product_type, r.product, r.business_type)


# ---------------- Move partner groups to rate cards (one click) ----------------
def _group_rows(g: dict) -> tuple[list[CardRow], list[str]]:
    rows: dict[tuple, CardRow] = {}
    skipped = []
    for m in sorted((m for m in g.get("margins") or [] if not m.get("ended") and not m.get("valid_to")), key=lambda m: m.get("valid_from") or ""):
        for pt in ([m["product_type"]] if m.get("product_type") else list(PRODUCT_TYPES)):
            r = CardRow(insurer=m.get("insurer"), product_type=pt, product=m.get("product"), business_type=m.get("business_type"), mode="margin", margin=m["margin"],
                        od_margin=m.get("od_margin"), tp_margin=m.get("tp_margin"))
            rows[_k(r)] = r
    return list(rows.values()), skipped


@router.post("/from-groups", response_model=GroupMoveOut)
async def from_groups(preview: bool = True, user: User = Depends(admin_only)):
    """Every partner group → a rate card with the same margins (points below receivable, per company / product) and the
    group's partners on it. Groups whose card name already exists are skipped. Saving also writes the card payables."""
    from routers.commission import _today
    groups = await db.agent_groups.find({}, {"_id": 0}).sort("name", 1).to_list(200)
    names = {c["name"].lower() for c in await db.rate_cards.find({}, {"_id": 0, "name": 1}).to_list(200)}
    agents = await _agents()
    plans, applied = [], []
    for g in groups:
        rows, skipped = _group_rows(g)
        members = [a["id"] for a in agents if a.get("agent_group") == g["name"]]
        plan = GroupMovePlan(group=g["name"], card=g["name"][:60], partners=len(members), rows=len(rows), skipped=skipped, exists=g["name"].lower() in names)
        plans.append(plan)
        if preview or plan.exists or not rows:
            continue
        card = await _save(RateCardIn(name=plan.card, description=f"Moved from partner group {g['name']}", valid_from=f"{_today()[:7]}-01", rows=rows,
                                      partner_ids=members), None)
        res = await _apply(card.id, False, user)
        applied.append(f"{card.name}: {res.partners} partners · {res.rules.created} new · {res.rules.updated} updated payable rules"
                       + (f" · {len(res.rules.errors)} lines refused" if res.rules.errors else ""))
    return GroupMoveOut(preview=preview, plans=plans, applied=applied)


# ---------------- Partner payable grid upload ----------------
_HEAD = {"partnerid": "partner", "partner": "partner", "partnercode": "partner", "agentcode": "partner", "agentid": "partner", "username": "partner",
         "partnername": "name", "name": "name", "company": "insurer", "insurer": "insurer", "insurancecompany": "insurer",
         "producttype": "product_type", "product": "product", "payableod%": "od", "od%": "od", "payabletp%": "tp", "tp%": "tp",
         "payablenet%": "net", "net%": "net", "%po": "net", "payout%": "net", "pointsbelowreceivable": "margin", "margin": "margin", "points": "margin",
         "card": "card", "ratecard": "card", "businesstype": "business_type", "business": "business_type", "reason": "reason", "overridereason": "reason"}
TEMPLATE_COLS = ["Partner ID", "Partner Name", "Card", "Company", "Product Type", "Product", "Business Type", "Payable OD %", "Payable TP %", "Payable Net %", "Points below receivable", "Reason"]


@router.get("/partner-template")
async def partner_template(_: User = Depends(admin_only)):
    wb = Workbook()
    ws = wb.active
    ws.title = "Partner payables"
    ws.append(TEMPLATE_COLS)
    ws.append(["AG0001", "Sample Partner", "Gold", "", "GCV", "", "", "", "", "", 2, ""])
    ws.append(["AG0001", "Sample Partner", "Gold", "", "GCV", "", "New", "", "", "", 1, ""])
    ws.append(["AG0001", "Sample Partner", "Gold", "Shriram General", "Private Car", "", "", 20, 0, "", "", ""])
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": 'attachment; filename="partner-payables-template.xlsx"'})


def _f(v):
    try:
        return None if v in (None, "") else float(str(v).replace("%", "").strip())
    except ValueError:
        raise ValueError(f"'{v}' is not a number")


def _same_rows(a: list[CardRow], b: list[CardRow]) -> bool:
    dump = lambda rows: sorted((r.model_dump(exclude={"override_reason"}) for r in rows), key=lambda d: str(d))  # noqa: E731
    return dump(a) == dump(b)


@router.post("/partner-upload", response_model=PartnerUploadOut)
async def partner_upload(file: UploadFile = File(...), preview: bool = True, user: User = Depends(admin_only)):
    """Excel of partner payables → each partner is matched automatically: the Card column (by name), else a card whose
    rates are exactly the partner's, else the partner's current card, else the Default card. Lines that differ from that
    card become the partner's override. Saving updates the cards and writes their payables."""
    if not (file.filename or "").lower().endswith((".xlsx", ".xlsm")):
        raise HTTPException(status_code=400, detail="Upload an Excel (.xlsx) file — download the template for the columns")
    try:
        ws = load_workbook(io.BytesIO(await file.read()), data_only=True, read_only=True).worksheets[0]
        raw = [list(r) for r in ws.iter_rows(values_only=True)]
    except Exception:
        raise HTTPException(status_code=400, detail="Could not read this Excel file")
    hi = next((i for i, r in enumerate(raw[:10]) if sum(re.sub(r"[^a-z0-9%]", "", str(v or "").lower()) in _HEAD for v in r) >= 3), None)
    if hi is None:
        raise HTTPException(status_code=400, detail="Heading row not found — needs Partner ID, Product Type and a rate column (see template)")
    cols = {j: _HEAD[re.sub(r"[^a-z0-9%]", "", str(v or "").lower())] for j, v in enumerate(raw[hi]) if re.sub(r"[^a-z0-9%]", "", str(v or "").lower()) in _HEAD}
    agents = {a["username"].lower(): a for a in await _agents()}
    cards = await db.rate_cards.find({}, {"_id": 0}).to_list(200)
    by_name = {c["name"].lower(): c for c in cards}
    default = next((c for c in cards if c.get("is_default")), None)
    per: dict[str, dict] = {}
    lines: list[PartnerUploadLine] = []
    for n, row in enumerate(raw[hi + 1:], start=hi + 2):
        d = {f: row[j] for j, f in cols.items() if j < len(row) and row[j] not in (None, "")}
        if not d:
            continue
        pid = str(d.get("partner") or "").strip()
        try:
            if not pid or pid.lower() not in agents:
                raise ValueError(f"row {n}: partner '{pid or 'blank'}' not found")
            pt, prod = str(d.get("product_type") or "").strip(), (str(d["product"]).strip() if d.get("product") else None)
            pt = next((t for t in PRODUCT_TYPES if t.lower() == pt.lower()), pt)
            margin, od, tp, net = _f(d.get("margin")), _f(d.get("od")), _f(d.get("tp")), _f(d.get("net"))
            ins = str(d["insurer"]).strip() if d.get("insurer") else None
            bt = next((b for b in BUSINESS_TYPES if b.lower() == str(d.get("business_type") or "").strip().lower()), None)
            if d.get("business_type") and not bt:
                raise ValueError(f"row {n}: business type '{d['business_type']}' — use {', '.join(BUSINESS_TYPES)}")
            r = CardRow(insurer=ins, product_type=pt, product=prod, business_type=bt, mode="margin" if margin is not None else "rate", margin=margin,
                        od_percent=None if margin is not None else od, tp_percent=None if margin is not None else tp, net_percent=None if margin is not None else net,
                        override_reason=str(d["reason"])[:300] if d.get("reason") else None)
            _check(RateCardIn(name="x", valid_from="2000-01-01", rows=[r]))
        except (ValueError, HTTPException) as e:
            lines.append(PartnerUploadLine(partner=pid or "?", action="error", detail=str(getattr(e, "detail", e))))
            continue
        p = per.setdefault(pid.lower(), {"agent": agents[pid.lower()], "rows": {}, "card": None, "name": d.get("name")})
        p["rows"][_k(r)] = r
        if d.get("card"):
            p["card"] = str(d["card"]).strip()
    changes: dict[str, dict] = {}
    for key, p in per.items():
        a, rows = p["agent"], list(p["rows"].values())
        cur = next((c for c in cards if a["id"] in (c.get("partner_ids") or [])), None)
        if p["card"] and p["card"].lower() not in by_name:
            lines.append(PartnerUploadLine(partner=a["username"], name=a.get("full_name"), card=p["card"], action="error", detail=f"card '{p['card']}' not found"))
            continue
        target = (by_name.get(p["card"].lower()) if p["card"] else None) or next((c for c in cards if _same_rows([CardRow(**x) for x in c.get("rows") or []], rows)), None) or cur or default
        if not target:
            lines.append(PartnerUploadLine(partner=a["username"], name=a.get("full_name"), action="error", detail="no card to join — add a Card column or mark a Default card"))
            continue
        base = {_k(CardRow(**x)): CardRow(**x) for x in target.get("rows") or []}
        diff = [r for r in rows if _k(r) not in base or base[_k(r)].model_dump(exclude={"override_reason"}) != r.model_dump(exclude={"override_reason"})]
        old_over = [CardRow(**x) for x in (target.get("overrides") or {}).get(a["id"], [])]
        joined = a["id"] in (target.get("partner_ids") or [])
        if joined and _same_rows(diff, old_over):
            lines.append(PartnerUploadLine(partner=a["username"], name=a.get("full_name"), card=target["name"], action="unchanged"))
            continue
        lines.append(PartnerUploadLine(partner=a["username"], name=a.get("full_name"), card=target["name"], action="override" if diff else "join",
                                       detail=(f"{'joins' if not joined else 'on'} {target['name']}" + (f"{' (moves from ' + cur['name'] + ')' if cur and cur['id'] != target['id'] else ''}")
                                               + (f" · override: {', '.join((r.insurer + ' ' if r.insurer else '') + (r.product or r.product_type) for r in diff)}" if diff else ""))))
        ch = changes.setdefault(target["id"], {"add": [], "over": {}})
        ch["add"].append(a["id"])
        ch["over"][a["id"]] = diff
    applied = []
    if not preview:
        for cid, ch in changes.items():
            c = await db.rate_cards.find_one({"id": cid}, {"_id": 0})
            over = dict(c.get("overrides") or {})
            for aid, diff in ch["over"].items():
                if diff:
                    over[aid] = [r.model_dump() for r in diff]
                else:
                    over.pop(aid, None)
            body = RateCardIn(**{**c, "partner_ids": list(dict.fromkeys([*(c.get("partner_ids") or []), *ch["add"]])), "overrides": over})
            await _save(body, cid)
        for cid in {*changes, *[c["id"] for c in cards if set(c.get("partner_ids") or []) & {a for ch in changes.values() for a in ch["add"]}]}:
            res = await _apply(cid, False, user)
            name = next((c["name"] for c in cards if c["id"] == cid), cid)
            applied.append(f"{name}: {res.partners} partners · {res.rules.created} new · {res.rules.updated} updated payable rules"
                           + (f" · {len(res.ended)} stopped" if res.ended else "") + (f" · {len(res.rules.errors)} refused" if res.rules.errors else ""))
    return PartnerUploadOut(preview=preview, lines=lines, applied=applied)


# ---------------- Copy every card into next month (+/− change) ----------------
def _shift(rows: list, change: float) -> list[CardRow]:
    """Rate lines move by `change` points; points-below-receivable lines move the opposite way (+1% to the partner = 1 point less kept)."""
    out = []
    for x in rows:
        r = CardRow(**x) if isinstance(x, dict) else x
        if r.mode == "margin":
            r = r.model_copy(update={k: (None if getattr(r, k) is None else round(max(0.0, getattr(r, k) - change), 4)) for k in ("margin", "od_margin", "tp_margin")})
        else:
            r = r.model_copy(update={k: (None if getattr(r, k) is None else round(min(100.0, max(0.0, getattr(r, k) + change)), 4)) for k in ("od_percent", "tp_percent", "net_percent")})
        out.append(r)
    return out


def _next_first(today: str) -> str:
    d = date.fromisoformat(today[:7] + "-01")
    return (d.replace(year=d.year + 1, month=1) if d.month == 12 else d.replace(month=d.month + 1)).isoformat()


@router.post("/copy-next-month", response_model=CopyMonthOut)
async def copy_next_month(body: CopyMonthIn, user: User = Depends(admin_only)):
    """One click: every card's lines (and partner overrides) are copied into a draft starting the 1st of next month,
    moved by `change`. Nothing changes today; the draft is applied on that 1st (daily job) — or by "Apply now" once it is due."""
    from models.rate_card import NextMonth
    from routers.commission import _today
    vf = _next_first(_today())
    cards = await db.rate_cards.find({}, {"_id": 0}).to_list(200)
    for c in cards:
        nm = NextMonth(valid_from=vf, change=body.change, rows=_shift(c.get("rows") or [], body.change),
                       overrides={a: _shift(rows, body.change) for a, rows in (c.get("overrides") or {}).items()}, by_name=user.full_name)
        await db.rate_cards.update_one({"id": c["id"]}, {"$set": {"next_month": nm.model_dump()}})
    return CopyMonthOut(cards=len(cards), valid_from=vf)


@router.delete("/{id}/next-month")
async def cancel_next_month(id: str, _: User = Depends(admin_only)):
    await db.rate_cards.update_one({"id": id}, {"$set": {"next_month": None}})
    return {"ok": True}


class _System:
    full_name = "Monthly card copy (automatic)"


async def apply_due_drafts(user=None) -> list[str]:
    """Drafts whose month has started → become the card (lines, overrides, effective date) and its payables are written."""
    from routers.commission import _today
    today = _today()
    out = []
    for c in await db.rate_cards.find({"next_month.valid_from": {"$lte": today}}, {"_id": 0}).to_list(200):
        nm = c["next_month"]
        if nm["valid_from"][:7] != today[:7]:  # a draft for a month already past is stale — leave it for the admin
            continue
        await db.rate_cards.update_one({"id": c["id"]}, {"$set": {"rows": nm["rows"], "overrides": nm["overrides"], "valid_from": nm["valid_from"],
                                                                  "next_month": None, "updated_at": now_utc().isoformat()}})
        res = await _apply(c["id"], False, user or _System())
        out.append(f"{c['name']}: {res.partners} partners · {res.rules.created} new · {res.rules.updated} updated payable rules"
                   + (f" · {len(res.rules.errors)} refused" if res.rules.errors else ""))
    return out


@router.post("/apply-next-month", response_model=CopyMonthOut)
async def apply_next_month(user: User = Depends(admin_only)):
    from routers.commission import _today
    return CopyMonthOut(cards=0, valid_from=_today(), applied=await apply_due_drafts(user))


# ---------------- Partner's own rate card as a branded PDF ----------------
@router.get("/my-pdf")
async def my_rate_card_pdf(agent_id: str = "", user: User = Depends(require_roles("admin", "agent"))):
    """Same rates as My Commission Rates (partners: only their own; admin may pick a partner) — streamed, never stored."""
    from lib.rate_card_pdf import rate_card_pdf
    from routers.commission import my_rates
    card = await my_rates(agent_id, user)
    aid = user.id if user.role == "agent" else agent_id
    on = next((c for c in await db.rate_cards.find({}, {"_id": 0, "name": 1, "partner_ids": 1}).to_list(200) if aid in (c.get("partner_ids") or [])), None)
    pdf = rate_card_pdf(card, on["name"] if on else None)
    fname = f"rate-card-{(card.agent_code or 'common').lower()}-{card.as_of}.pdf"
    return StreamingResponse(io.BytesIO(pdf), media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{fname}"'})


# ---------------- daily job (platform cron) ----------------
cron_router = APIRouter(tags=["cron"])


@cron_router.post("/cron/rate-cards-next-month")
async def cron_next_month(request: Request, background: BackgroundTasks):
    # Cron endpoints must ack 2xx immediately; enqueue/background the actual work.
    secret = os.environ.get("WEBHOOK_CRON_SECRET", "")
    auth = request.headers.get("authorization", "")
    if not secret or not auth.startswith("Bearer ") or not hmac.compare_digest(auth[7:], secret):
        raise HTTPException(status_code=401, detail="Unauthorized")
    try:
        env = await request.json()
    except Exception:
        env = {}
    if env is not None and not isinstance(env, dict):
        raise HTTPException(status_code=400, detail="Invalid body")
    run_id = request.headers.get("x-webhook-id") or (env or {}).get("run_id") or now_utc().isoformat()
    key = f"rate-cards-next-month:{run_id}"
    if await db.cron_runs.find_one({"id": key}, {"_id": 1}):
        return {"ok": True, "duplicate": True}
    await db.cron_runs.insert_one({"id": key, "at": now_utc().isoformat()})
    background.add_task(apply_due_drafts)
    return {"ok": True}
