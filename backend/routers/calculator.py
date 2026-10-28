"""Motor Insurance Calculator: masters, insurer restriction, quotations, PDF (streamed only), Policy MIS conversion."""
import io
import re
from datetime import timedelta
from typing import List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response, StreamingResponse

from lib.auth import current_user, require_roles
from lib.calc_engine import OD_DEFAULTS, TP_DEFAULTS, compute, rank
from lib.calc_pdf import quotation_pdf
from lib.commission import commissions_for
from lib.dates import today_iso
from lib.db import db
from lib.insurer_names import same_family
from lib.storage import get_object, put_object
from models.calculator import (CALC_PRODUCTS, MASTER_KINDS, MASTER_MODELS, AuditEntry, BulkRateError, BulkRateResult, CalcInsurer, CalcInsurerIn, CalcMeta,
                               CalcSettings, Conversion, FinaliseIn, InsurerQuote, MasterIn, MasterKind, MasterRow, PreviewOut, QuoteIn, Quotation, Revision,
                               SettingsDoc)
from models.common import now_utc
from models.masters import PRODUCT_TYPES, RTO_STATES
from models.rto import TN_RTO
from models.policy import PRODUCT_CATEGORIES
from models.user import User

router = APIRouter(prefix="/calculator", tags=["calculator"])
admin_only = require_roles("admin")  # Super Admin + Admin (+ Accounts) map to the existing admin role
staff = require_roles("admin", "backoffice", "agent")
COMMISSION_ROLES = {"admin", "agent"}  # back office never sees commission
SEED_FROM = "2024-01-01"


def _today():
    from datetime import date
    return date.fromisoformat(today_iso())


async def _audit(user: User, entity: str, entity_id: str, action: str, note: Optional[str] = None) -> None:
    await db.calc_audit.insert_one(AuditEntry(by_name=user.full_name, by_role=user.role, entity=entity, entity_id=entity_id, action=action, note=note).model_dump())


async def _ensure_seed() -> None:
    await _ensure_tppd_seed()
    await _ensure_tariff_seed()


async def _ensure_tariff_seed() -> None:
    """First use only: tariff OD / TP defaults into the calculator's own collection (existing data untouched)."""
    if await db.calc_masters.count_documents({"kind": {"$in": ["od_rates", "tp_rates"]}}, limit=1):
        return
    rows = [MasterRow(kind="od_rates", data=d, effective_from=SEED_FROM, updated_by_name="India Motor Tariff (seed)").model_dump() for d in OD_DEFAULTS]
    rows += [MasterRow(kind="tp_rates", data=d, effective_from=SEED_FROM, updated_by_name="TP rates (seed)").model_dump() for d in TP_DEFAULTS]
    await db.calc_masters.insert_many(rows)


async def _ensure_tppd_seed() -> None:
    """Supplied business values (configurable; verify against insurer / regulator documents before production)."""
    if await db.calc_masters.count_documents({"kind": "tppd_discounts"}, limit=1):
        return
    vals = [("Private Car", None, 100), ("Two Wheeler", None, 50), ("PCV", "3W", 150), ("PCV", "Taxi", 150), ("PCV", "Bus", 200), ("PCV", "School Bus", 200),
            ("GCV", None, 200), ("Misc D", None, 200)]
    await db.calc_masters.insert_many([MasterRow(kind="tppd_discounts", data={"insurer": None, "product_type": p, "segment": sg, "tppd_limit": "6000", "discount": d},
                                                 effective_from=SEED_FROM, updated_by_name="Supplied requirement (seed)").model_dump() for p, sg, d in vals])


async def _settings() -> SettingsDoc:
    doc = await db.calc_settings.find_one({}, {"_id": 0}, sort=[("version", -1)])
    if not doc:
        s = SettingsDoc(effective_from=SEED_FROM)
        await db.calc_settings.insert_one(s.model_dump())
        return s
    return SettingsDoc(**doc)


async def _masters_today() -> dict:
    t = today_iso()
    docs = await db.calc_masters.find({"active": True, "effective_from": {"$lte": t}, "$or": [{"effective_to": None}, {"effective_to": {"$gte": t}}]},
                                      {"_id": 0}).sort("effective_from", -1).to_list(20000)
    out: dict = {k: [] for k in MASTER_KINDS}
    for d in docs:
        out[d["kind"]].append(d)
    return out


async def _insurer_names() -> List[str]:
    from routers.insurers import _master
    seen, out = set(), []
    for i in await _master():
        if i.active and i.name.lower() not in seen:
            seen.add(i.name.lower())
            out.append(i.name)
    return sorted(out)


async def _insurer_cfg() -> dict:
    return {d["name"]: d for d in await db.calc_insurers.find({}, {"_id": 0}).to_list(500)}


def _grid_ctx(v, insurer: str, ncb: Optional[float] = None, age: Optional[float] = None) -> dict:
    """Vehicle → the same matching context the Commission Grid builds for a policy."""
    from lib.commission import policy_context
    doc = {"id": "calc", "created_at": now_utc(), "fields": {
        "insurer": insurer, "product_category": _product_category(v), "rto": (v.rto_code or "").upper() or None, "vehicle_reg_no": v.reg_no,
        "ncb_percent": ncb, "cover_type": {"Package": "Package", "SAOD": "Standalone OD", "SATP": "Liability Only"}[v.policy_type], "gvw": v.gvw, "cc": v.cc,
        "seating_capacity": v.seating, "vehicle_age_years": age, "fuel_type": v.fuel, "make": v.make, "model": v.model, "start_date": v.policy_start or today_iso()}}
    return policy_context(doc)


async def _ctx(user: User) -> dict:
    """Declined / excluded RTOs come from the Commission Grid list; OD discount rules use the Commission Grid matcher + precedence."""
    from lib.commission import best_rule, declined_hit, product_type_of, refresh_custom_insurers
    await _ensure_seed()
    await refresh_custom_insurers()
    s = await _settings()
    masters = await _masters_today()
    declined = await db.declined_rtos.find({}, {"_id": 0}).to_list(2000)

    def decline_of(v, insurer):
        c = _grid_ctx(v, insurer)
        hit = declined_hit(declined, c, product_type_of([c["product"]]) or v.product_type)
        return {"id": hit[0].get("id"), "text": f"{hit[0]['insurer']} declines {', '.join(hit[1])} for {c['product']}"} if hit else None

    def od_rule_of(v, insurer, ncb, age):
        c = _grid_ctx(v, insurer, ncb, age)
        rows = [r for r in masters["od_discounts"] if same_family(r["data"]["insurer"], insurer) and (not r["data"].get("product_type") or r["data"]["product_type"] == v.product_type)]
        flat = [{**r["data"], "_row": r, "valid_from": r.get("effective_from"), "valid_to": r.get("effective_to"), "updated_at": str(r.get("updated_at"))} for r in rows]
        best = best_rule(flat, c)
        return best["_row"] if best else None

    return {"settings": CalcSettings(**s.model_dump()), "settings_version": s.version, "masters": masters, "insurer_cfg": await _insurer_cfg(),
            "today": _today(), "can_override": user.role == "admin", "decline_of": decline_of, "od_rule_of": od_rule_of}


PCV_PRODUCT = {"Taxi": "PCV - Taxi", "Bus": "PCV - Bus", "School Bus": "PCV - School Bus", "3W": "PCV - 3W Auto"}
PCV_KIND_OF = {p: k for k, p in PCV_PRODUCT.items()}


def _subcats() -> dict:
    """Calculator category → existing Product Master codes (the same codes the Policy MIS product filter uses). Never invented here."""
    return {c: [p for p in PRODUCT_TYPES.get(c, []) if p in PRODUCT_CATEGORIES] for c in CALC_PRODUCTS}


def _rto_locations() -> dict:
    out: dict = {}
    for place, code in TN_RTO.items():  # first (main) name per code
        out.setdefault(code, place.title())
    return out


def _unmapped() -> List[str]:
    mapped = {p for ps in _subcats().values() for p in ps}
    return [p for p in PRODUCT_CATEGORIES if p not in mapped]


def _apply_product(v) -> None:
    """Product Sub Category is mandatory and must be an existing product mapped to the chosen category; it fixes the cover / PCV kind."""
    code = (v.product_code or "").strip()
    if not code:
        raise HTTPException(status_code=400, detail="Select the Product Sub Category before calculating premiums")
    if code not in _subcats().get(v.product_type, []):
        raise HTTPException(status_code=400, detail=f'"{code}" is not mapped to {v.product_type} in the Product Master — ask Admin to review the product mapping')
    v.product_code = code
    if v.product_type in ("Private Car", "Two Wheeler"):
        v.policy_type = "SAOD" if code.endswith("SAOD") else "SATP" if code.endswith("SATP") else "Package"
    if code in PCV_KIND_OF:
        v.pcv_kind = PCV_KIND_OF[code]


def _product_category(v) -> str:
    if v.product_code:
        return v.product_code
    if v.product_type in ("Private Car", "Two Wheeler"):
        return f"{v.product_type} {'Package' if v.policy_type == 'Package' else v.policy_type}"
    if v.product_type == "PCV":
        return PCV_PRODUCT[v.pcv_kind]
    if v.product_type == "GCV":
        return "GCV"
    return "Misc D - Tractor" if "tractor" in f"{v.make} {v.model}".lower() else "Misc D - Others"


async def _with_commission(vehicle, quotes: List[InsurerQuote], agent_id: Optional[str]) -> None:
    """Expected agent payable from the EXISTING payable commission grid (read-only: nothing is saved on any policy)."""
    docs = []
    for i, q in enumerate(quotes):
        if q.status != "ok":
            continue
        b = q.breakdown
        tp = b.tp - b.tppd_discount + b.pa_owner + b.unnamed_pa + b.paid_driver
        docs.append({"id": f"calc-{i}", "agent_id": agent_id, "status": "calc_preview", "created_at": now_utc(), "fields": {
            "insurer": q.insurer, "product_category": _product_category(vehicle),
            "cover_type": {"Package": "Package", "SAOD": "Standalone OD", "SATP": "Liability Only"}[vehicle.policy_type],
            "vehicle_reg_no": vehicle.reg_no, "rto": (vehicle.rto_code or "").upper() or None, "cc": vehicle.cc, "gvw": vehicle.gvw, "seating_capacity": vehicle.seating,
            "vehicle_age_years": q.applied.get("vehicle_age"), "fuel_type": vehicle.fuel, "make": vehicle.make, "model": vehicle.model,
            "ncb_percent": q.applied.get("ncb_percent"), "start_date": vehicle.policy_start or today_iso(),
            "od_premium": b.net_od + b.addons, "tp_premium": tp, "net_premium": b.net_od + b.addons + tp, "gross_premium": b.final_premium}})
    comm = await commissions_for(docs, lock=False) if docs and agent_id else {}
    for i, q in enumerate(quotes):
        c = comm.get(f"calc-{i}")
        q.commission = round(c.payable, 2) if c and c.payable is not None and not c.declined else None
        q.commission_rule = c.payable_rule_name if c else None


def _strip(quotes: List[InsurerQuote], user: User) -> List[InsurerQuote]:
    if user.role not in COMMISSION_ROLES:
        for q in quotes:
            q.commission, q.commission_rule, q.highest_commission = None, None, False
    return quotes


async def _calc(body: QuoteIn, user: User) -> List[InsurerQuote]:
    ctx = await _ctx(user)
    if len({i.insurer.lower() for i in body.insurers}) != len(body.insurers):
        raise HTTPException(status_code=400, detail="Each insurance company can be added only once per quotation")
    quotes = [compute(body.vehicle, i, ctx) for i in body.insurers]
    await _with_commission(body.vehicle, quotes, body.agent_id)
    rank(quotes)
    return quotes


def _agent_for(body: QuoteIn, user: User) -> Optional[str]:
    return user.id if user.role == "agent" else body.agent_id


async def _require_partner(agent_id: Optional[str]) -> dict:
    """Admin / back office must issue the quote for a partner — that is how partner-wise conversion is tracked."""
    if not agent_id:
        raise HTTPException(status_code=400, detail="Select the partner this quotation is issued for")
    a = await db.users.find_one({"id": agent_id, "role": "agent"}, {"_id": 0, "full_name": 1})
    if not a:
        raise HTTPException(status_code=400, detail="Selected partner not found")
    return a


# ---------- meta / settings ----------
@router.get("/meta", response_model=CalcMeta)
async def meta(user: User = Depends(staff)):
    await _ensure_seed()
    cfg = await _insurer_cfg()
    ins = [CalcInsurer(**{**cfg.get(n, {}), "name": n}) for n in await _insurer_names()]
    return CalcMeta(insurers=ins, settings=await _settings(), can_see_commission=user.role in COMMISSION_ROLES, can_manage_masters=user.role == "admin",
                    product_subcategories=_subcats(), unmapped_products=_unmapped() if user.role == "admin" else [],
                    rto_locations=_rto_locations(), rto_states={c: n for c, n, _ in RTO_STATES})


@router.put("/settings", response_model=SettingsDoc)
async def save_settings(body: CalcSettings, user: User = Depends(admin_only)):
    cur = await _settings()
    s = SettingsDoc(**body.model_dump(), version=cur.version + 1, effective_from=today_iso(), updated_by_name=user.full_name)
    await db.calc_settings.insert_one(s.model_dump())  # new version; quotes keep the version they were calculated with
    await _audit(user, "settings", str(s.version), "settings saved", f"version {cur.version} → {s.version}")
    return s


# ---------- masters ----------
def _validate(kind: str, data: dict) -> dict:
    try:
        return MASTER_MODELS[kind](**data).model_dump()
    except Exception as e:  # pydantic ValidationError → readable 400
        raise HTTPException(status_code=400, detail=f"Invalid {kind.replace('_', ' ')} row: {e}")


@router.get("/masters/{kind}", response_model=List[MasterRow])
async def list_master(kind: MasterKind, user: User = Depends(staff)):
    await _ensure_seed()
    if kind == "rto_declines":
        raise HTTPException(status_code=410, detail="RTO declines now come from Commission Grid → Declined / Excluded RTOs")
    if user.role != "admin" and kind not in ("make_models", "addon_bundles"):
        raise HTTPException(status_code=403, detail="Not permitted for your role")
    return [MasterRow(**d) for d in await db.calc_masters.find({"kind": kind}, {"_id": 0}).sort([("active", -1), ("updated_at", -1)]).to_list(5000)]


@router.post("/masters/{kind}", response_model=MasterRow)
async def add_master(kind: MasterKind, body: MasterIn, user: User = Depends(admin_only)):
    row = MasterRow(kind=kind, data=_validate(kind, body.data), effective_from=body.effective_from, effective_to=body.effective_to, active=body.active,
                    updated_by_name=user.full_name)
    await db.calc_masters.insert_one(row.model_dump())
    await _audit(user, kind, row.id, "added", str(row.data))
    return row


@router.put("/masters/{kind}/{id}", response_model=MasterRow)
async def edit_master(kind: MasterKind, id: str, body: MasterIn, user: User = Depends(admin_only)):
    old = await db.calc_masters.find_one({"kind": kind, "id": id}, {"_id": 0})
    if not old:
        raise HTTPException(status_code=404, detail="Master row not found")
    sets = {"data": _validate(kind, body.data), "effective_from": body.effective_from, "effective_to": body.effective_to, "active": body.active,
            "version": old.get("version", 1) + 1, "updated_by_name": user.full_name, "updated_at": now_utc()}
    await db.calc_masters.update_one({"id": id}, {"$set": sets})
    await _audit(user, kind, id, "edited", f"before {old['data']} → after {sets['data']}")
    return MasterRow(**{**old, **sets})


@router.delete("/masters/{kind}/{id}", response_model=MasterRow)
async def deactivate_master(kind: MasterKind, id: str, user: User = Depends(admin_only)):
    """Rows are never hard-deleted (saved quotations reference them) — deactivated instead."""
    res = await db.calc_masters.find_one_and_update({"kind": kind, "id": id}, {"$set": {"active": False, "updated_by_name": user.full_name, "updated_at": now_utc()}},
                                                    projection={"_id": 0}, return_document=True)
    if not res:
        raise HTTPException(status_code=404, detail="Master row not found")
    await _audit(user, kind, id, "deactivated")
    return MasterRow(**res)


# ---------- insurer enable / restrict + logo ----------
@router.put("/insurers/{name:path}", response_model=CalcInsurer)
async def set_insurer(name: str, body: CalcInsurerIn, user: User = Depends(admin_only)):
    if name not in await _insurer_names():
        raise HTTPException(status_code=404, detail="Insurance company not in the Insurer Master")
    if body.status == "restricted" and not body.restriction:
        raise HTTPException(status_code=400, detail="Give the restriction scope, reason and effective date")
    if body.restriction and body.restriction.scope == "product" and not body.restriction.product_types:
        raise HTTPException(status_code=400, detail="Pick at least one product for a product-wise restriction")
    sets = {"name": name, "status": body.status, "restriction": body.restriction.model_dump() if body.status == "restricted" and body.restriction else None,
            "modified_by_name": user.full_name, "modified_at": now_utc()}
    await db.calc_insurers.update_one({"name": name}, {"$set": sets}, upsert=True)
    r = body.restriction
    await _audit(user, "insurer", name, "restricted" if body.status == "restricted" else "enabled",
                 f"{r.scope}{' ' + ', '.join(r.product_types) if r.product_types else ''} from {r.effective_from}: {r.reason}" if body.status == "restricted" and r else None)
    return CalcInsurer(**(await db.calc_insurers.find_one({"name": name}, {"_id": 0})))


@router.post("/insurers/{name:path}/logo", response_model=CalcInsurer)
async def upload_logo(name: str, file: UploadFile = File(...), user: User = Depends(admin_only)):
    if name not in await _insurer_names():
        raise HTTPException(status_code=404, detail="Insurance company not in the Insurer Master")
    data = await file.read()
    if not (file.content_type or "").startswith(("image/png", "image/jpeg")) or len(data) > 500_000:
        raise HTTPException(status_code=400, detail="Logo must be a PNG or JPG under 500 KB")
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    res = await put_object(f"calculator/logos/{slug}.{'png' if 'png' in file.content_type else 'jpg'}", data, file.content_type)
    await db.calc_insurers.update_one({"name": name}, {"$set": {"name": name, "logo_path": res["path"], "has_logo": True, "modified_by_name": user.full_name,
                                                                 "modified_at": now_utc()}, "$setOnInsert": {"status": "active"}}, upsert=True)
    await _audit(user, "insurer", name, "logo uploaded")
    return CalcInsurer(**(await db.calc_insurers.find_one({"name": name}, {"_id": 0})))


async def _logo_bytes(name: str) -> Optional[bytes]:
    d = await db.calc_insurers.find_one({"name": name}, {"_id": 0, "logo_path": 1})
    if not d or not d.get("logo_path"):
        return None
    try:
        return (await get_object(d["logo_path"]))[0]
    except Exception:
        return None  # PDF falls back to the insurer name as text


@router.get("/insurers/{name:path}/logo")
async def get_logo(name: str, _: User = Depends(staff)):
    data = await _logo_bytes(name)
    if not data:
        raise HTTPException(status_code=404, detail="No logo")
    return Response(content=data, media_type="image/png" if data[:4] == b"\x89PNG" else "image/jpeg", headers={"Cache-Control": "private, max-age=600"})


@router.get("/audit", response_model=List[AuditEntry])
async def audit_log(_: User = Depends(admin_only)):
    return [AuditEntry(**d) for d in await db.calc_audit.find({}, {"_id": 0}).sort("at", -1).to_list(500)]


# ---------- quotations ----------
def _no_restricted(quotes: List[InsurerQuote], allowed: set = frozenset()) -> None:
    bad = [q for q in quotes if q.status == "restricted" and q.insurer not in allowed]
    if bad:  # enforced here, not just hidden in the UI
        raise HTTPException(status_code=400, detail=f"{bad[0].insurer}: {bad[0].reasons[0]}")


def _check_override(body: QuoteIn, user: User) -> None:
    if user.role != "admin" and any(i.override_decline for i in body.insurers):
        raise HTTPException(status_code=403, detail="Only an authorised admin can override a declined RTO")


async def _load(id: str, user: User) -> dict:
    doc = await db.calc_quotes.find_one({"id": id}, {"_id": 0})
    if not doc or (user.role == "agent" and user.id not in (doc.get("created_by_id"), doc.get("agent_id"))):
        raise HTTPException(status_code=404, detail="Quotation not found")
    return doc


def _out(doc: dict, user: User) -> Quotation:
    q = Quotation(**doc)
    _strip(q.quotes, user)
    return q


@router.post("/preview", response_model=PreviewOut)
async def preview(body: QuoteIn, user: User = Depends(staff)):
    _check_override(body, user)
    _apply_product(body.vehicle)
    quotes = await _calc(QuoteIn(**{**body.model_dump(), "agent_id": _agent_for(body, user)}), user)
    first = quotes[0].applied if quotes else {}
    return PreviewOut(quotes=_strip(quotes, user), zone=first.get("zone", "B"), vehicle_age=first.get("vehicle_age"))


@router.post("/quotes", response_model=Quotation)
async def create_quote(body: QuoteIn, user: User = Depends(staff)):
    _check_override(body, user)
    _apply_product(body.vehicle)
    agent_id = _agent_for(body, user)
    quotes = await _calc(QuoteIn(**{**body.model_dump(), "agent_id": agent_id}), user)
    _no_restricted(quotes)
    agent = await _require_partner(agent_id)
    month = today_iso()[:7].replace("-", "")
    seq = await db.calc_quotes.count_documents({"number": {"$regex": f"^Q-{month}-"}}) + 1
    s = await _settings()
    q = Quotation(number=f"Q-{month}-{seq:04d}", vehicle=body.vehicle, quotes=quotes, agent_id=agent_id, agent_name=(agent or {}).get("full_name"),
                  created_by_id=user.id, created_by_name=user.full_name, settings_version=s.version)
    await db.calc_quotes.insert_one(q.model_dump())
    await _audit(user, "quotation", q.id, "created", f"{q.number} · {len(quotes)} insurer(s)")
    for x in quotes:
        if x.applied.get("decline_overridden"):
            await _audit(user, "quotation", q.id, "decline overridden", f"{x.insurer}: {x.inputs.override_reason}")
    return _out(q.model_dump(), user)


@router.get("/quotes", response_model=List[Quotation])
async def list_quotes(user: User = Depends(staff)):
    query = {"$or": [{"created_by_id": user.id}, {"agent_id": user.id}]} if user.role == "agent" else {}
    docs = await db.calc_quotes.find(query, {"_id": 0, "revisions": 0}).sort("created_at", -1).to_list(500)
    return [_out(d, user) for d in docs]


@router.get("/quotes/{id}", response_model=Quotation)
async def get_quote(id: str, user: User = Depends(staff)):
    return _out(await _load(id, user), user)


@router.put("/quotes/{id}", response_model=Quotation)
async def edit_quote(id: str, body: QuoteIn, user: User = Depends(staff)):
    """Recalculate with today's masters; the previous version is kept in revisions (history never overwritten)."""
    doc = await _load(id, user)
    if doc["status"] == "finalised" and user.role == "agent":
        raise HTTPException(status_code=409, detail="A finalised quotation can be edited only by admin / back office")
    _check_override(body, user)
    _apply_product(body.vehicle)
    agent_id = doc.get("agent_id") if user.role == "agent" else (body.agent_id or doc.get("agent_id"))
    agent = await _require_partner(agent_id)
    quotes = await _calc(QuoteIn(**{**body.model_dump(), "agent_id": agent_id}), user)
    _no_restricted(quotes, allowed={q["insurer"] for q in doc["quotes"]})  # newly added restricted insurers are refused
    s = await _settings()
    rev = Revision(revision=doc["revision"], by_name=user.full_name, vehicle=doc["vehicle"], quotes=doc["quotes"])
    sets = {"vehicle": body.vehicle.model_dump(), "quotes": [q.model_dump() for q in quotes], "revision": doc["revision"] + 1, "updated_at": now_utc(),
            "settings_version": s.version, "status": "draft", "finalised_insurer": None, "verified_by_name": None, "agent_id": agent_id, "agent_name": agent.get("full_name")}
    await db.calc_quotes.update_one({"id": id}, {"$set": sets, "$push": {"revisions": rev.model_dump()}})
    await _audit(user, "quotation", id, "edited", f"revision {doc['revision']} → {doc['revision'] + 1}")
    return _out(await _load(id, user), user)


@router.post("/quotes/{id}/finalise", response_model=Quotation)
async def finalise(id: str, body: FinaliseIn, user: User = Depends(staff)):
    doc = await _load(id, user)
    q = next((x for x in doc["quotes"] if x["insurer"] == body.insurer), None)
    if not q:
        raise HTTPException(status_code=404, detail="Insurer not in this quotation")
    cfg = (await _insurer_cfg()).get(body.insurer)
    from lib.calc_engine import restriction_hit
    hit = restriction_hit(cfg, doc["vehicle"]["product_type"], today_iso())
    if hit:
        raise HTTPException(status_code=400, detail=hit)
    if q["status"] != "ok":
        raise HTTPException(status_code=400, detail=f"{body.insurer} quote is {q['status'].upper()} — {'; '.join(q['reasons']) or 'cannot be finalised'}")
    await db.calc_quotes.update_one({"id": id}, {"$set": {"status": "finalised", "finalised_insurer": body.insurer, "updated_at": now_utc()}})
    await _audit(user, "quotation", id, "finalised", body.insurer)
    return _out(await _load(id, user), user)


@router.post("/quotes/{id}/verify", response_model=Quotation)
async def verify(id: str, user: User = Depends(require_roles("admin", "backoffice"))):
    await _load(id, user)
    await db.calc_quotes.update_one({"id": id}, {"$set": {"verified_by_name": user.full_name, "updated_at": now_utc()}})
    await _audit(user, "quotation", id, "verified")
    return _out(await _load(id, user), user)


@router.get("/quotes/{id}/pdf")
async def quote_pdf(id: str, insurers: Optional[str] = None, inline: bool = False, user: User = Depends(staff)):
    """Built on demand from the saved quotation and streamed — never stored (only a download log line)."""
    q = Quotation(**await _load(id, user))
    wanted = [n for n in (insurers or "").split("|") if n]
    quotes = [x for x in q.quotes if not wanted or x.insurer in wanted]
    if not quotes:
        raise HTTPException(status_code=400, detail="Select at least one insurer for the PDF")
    s = await _settings()
    who = await db.users.find_one({"id": q.agent_id or q.created_by_id}, {"_id": 0, "full_name": 1, "username": 1, "mobile": 1, "email": 1}) or {}
    contact = {"name": who.get("full_name") or q.agent_name or q.created_by_name, "code": (who.get("username") or "").upper() or None, "mobile": who.get("mobile"), "email": who.get("email")}
    gst = {"od": s.gst_od_percent, "tp": s.gst_tp_gcv_percent if q.vehicle.product_type == "GCV" else s.gst_tp_other_percent}
    pdf = quotation_pdf(q, quotes, {x.insurer: await _logo_bytes(x.insurer) for x in quotes}, s.pdf_footer, contact, gst)
    await db.calc_pdf_log.insert_one({"quotation_id": q.id, "number": q.number, "revision": q.revision, "insurers": [x.insurer for x in quotes],
                                      "by_id": user.id, "by_name": user.full_name, "at": now_utc()})
    return StreamingResponse(io.BytesIO(pdf), media_type="application/pdf", headers={"Content-Disposition": f'{"inline" if inline else "attachment"}; filename="{q.number}_r{q.revision}.pdf"'})


def _reg_norm(v: Optional[str]) -> str:
    return re.sub(r"[^A-Z0-9]", "", (v or "").upper())


@router.post("/quotes/{id}/conversion", response_model=Quotation)
async def check_conversion(id: str, user: User = Depends(staff)):
    """Read-only match against Policy MIS: Converted only for exactly one reliable match; anything ambiguous → review."""
    doc = await _load(id, user)
    q = Quotation(**doc)
    reg = _reg_norm(q.vehicle.reg_no)
    if len(reg) < 6:
        raise HTTPException(status_code=400, detail="Enter the vehicle registration number to check conversion")
    rx = "^" + r"[^A-Za-z0-9]*".join(re.escape(c) for c in reg) + r"[^A-Za-z0-9]*$"
    pols = await db.policies.find({"fields.vehicle_reg_no": {"$regex": rx, "$options": "i"}, "is_deleted": {"$ne": True}, "status": {"$ne": "duplicate"},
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
        taken = await db.calc_quotes.find_one({"id": {"$ne": id}, "conversion.status": "converted", "conversion.policy_id": strong[0]["policy_id"]}, {"_id": 0, "number": 1})
        if taken:
            conv.status, conv.note = "review", f"Policy already linked to quotation {taken['number']}"
        else:
            conv.status, conv.policy_id, conv.policy_number = "converted", strong[0]["policy_id"], strong[0]["policy_number"]
    elif cands:
        conv.status, conv.note = "review", "More than one / partial match — check manually"
    else:
        conv.status = "not_found"
    await db.calc_quotes.update_one({"id": id}, {"$set": {"conversion": conv.model_dump()}})
    await _audit(user, "quotation", id, f"conversion {conv.status}", conv.policy_number or conv.note)
    return _out(await _load(id, user), user)


@router.post("/quotes/{id}/quote-request")
@router.post("/quotes/{id}/issuance-request")
async def future_workflow(id: str, user: User = Depends(staff)):
    await _load(id, user)
    raise HTTPException(status_code=403, detail="Send Quote Request / Policy Issuance Request is disabled until separately approved — nothing was sent")


# ---------- Quote Analysis: monthly quotes vs conversions ----------
from models.calculator import AnalysisMonth, PartnerAnalysis, QuoteAnalysis, RefreshResult  # noqa: E402


def _scope(user: User) -> dict:
    return {"$or": [{"created_by_id": user.id}, {"agent_id": user.id}]} if user.role == "agent" else {}


async def _analysis(user: User, months: int) -> QuoteAnalysis:
    from zoneinfo import ZoneInfo
    ist = ZoneInfo("Asia/Kolkata")
    docs = await db.calc_quotes.find(_scope(user), {"_id": 0, "created_at": 1, "conversion.status": 1, "agent_id": 1, "agent_name": 1, "created_by_name": 1}).to_list(50000)
    agg: dict = {}
    by_partner: dict = {}
    unchecked = 0
    for d in docs:
        at = d["created_at"]
        at = at if at.tzinfo else at.replace(tzinfo=__import__("datetime").timezone.utc)
        m = at.astimezone(ist).strftime("%Y-%m")
        a = agg.setdefault(m, [0, 0])
        a[0] += 1
        st = (d.get("conversion") or {}).get("status", "not_checked")
        a[1] += st == "converted"
        unchecked += st == "not_checked"
        pa = by_partner.setdefault(d.get("agent_id") or "-", [d.get("agent_name") or "No partner selected", 0, 0])
        pa[1] += 1
        pa[2] += st == "converted"
    keys = sorted(agg, reverse=True)[:months]
    pct = lambda c, q: round(100 * c / q, 1) if q else 0.0  # noqa: E731
    rows = [AnalysisMonth(month=k, quotes=agg[k][0], converted=agg[k][1], conversion_percent=pct(agg[k][1], agg[k][0])) for k in keys]
    tq, tc = sum(r.quotes for r in rows), sum(r.converted for r in rows)
    partners = [] if user.role == "agent" else sorted(
        (PartnerAnalysis(agent_id=None if k == "-" else k, agent_name=v[0], quotes=v[1], converted=v[2], conversion_percent=pct(v[2], v[1])) for k, v in by_partner.items()),
        key=lambda p: (-p.quotes, p.agent_name))
    return QuoteAnalysis(months=rows, partners=partners, total_quotes=tq, total_converted=tc, conversion_percent=pct(tc, tq), unchecked=unchecked)


@router.get("/analysis", response_model=QuoteAnalysis)
async def analysis(months: int = 12, user: User = Depends(staff)):
    return await _analysis(user, max(1, min(months, 60)))


@router.post("/analysis/refresh-conversions", response_model=RefreshResult)
async def refresh_conversions(user: User = Depends(staff)):
    """Re-run the read-only Policy MIS match for every not-yet-converted quote in scope (Policy MIS is never changed)."""
    ids = [d["id"] for d in await db.calc_quotes.find({**_scope(user), "conversion.status": {"$ne": "converted"}, "vehicle.reg_no": {"$nin": [None, ""]}},
                                                      {"_id": 0, "id": 1}).to_list(5000)]
    converted = 0
    for qid in ids:
        try:
            q = await check_conversion(qid, user)
            converted += q.conversion.status == "converted"
        except HTTPException:
            continue  # reg no too short etc.
    return RefreshResult(checked=len(ids), converted=converted)


@router.get("/analysis/excel")
async def analysis_excel(months: int = 12, user: User = Depends(staff)):
    from openpyxl import Workbook
    from openpyxl.styles import Font
    from lib.excel_safe import neutralise_formulas
    a = await _analysis(user, max(1, min(months, 60)))
    wb = Workbook()
    ws = wb.active
    ws.title = "Quote Analysis"
    ws.append(["Month", "Quotes", "Converted", "Conversion %"])
    for c in ws[1]:
        c.font = Font(bold=True)
    for r in a.months:
        ws.append([r.month, r.quotes, r.converted, r.conversion_percent])
    ws.append(["Total", a.total_quotes, a.total_converted, a.conversion_percent])
    for c in ws[ws.max_row]:
        c.font = Font(bold=True)
    ws.append([])
    ws.append([f"{a.unchecked} quotation(s) not yet matched against Policy MIS"])
    if a.partners:
        ps = wb.create_sheet("By Partner")
        ps.append(["Partner", "Quotes", "Converted", "Conversion %"])
        for c in ps[1]:
            c.font = Font(bold=True)
        for p in a.partners:
            ps.append([p.agent_name, p.quotes, p.converted, p.conversion_percent])
        ps.column_dimensions["A"].width = 32
    for col, w in zip("ABCD", (12, 10, 12, 14)):
        ws.column_dimensions[col].width = w
    neutralise_formulas(wb)
    out = io.BytesIO()
    wb.save(out)
    return Response(out.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="Quote_Analysis_{today_iso()}.xlsx"'})


# ---------- bulk rate upload (PA to Owner, Unnamed PA, OD discount — one Excel workbook) ----------
BULK_SHEETS = {
    "PA to Owner": ("pa_owner_rates", ["Insurer", "Product Category", "Premium (Rs)", "Effective From", "Effective To"]),
    "Unnamed PA": ("unnamed_pa_rates", ["Insurer", "Product Category", "Rate per Rs 10,000 per Seat", "Effective From", "Effective To"]),
    "OD Discount": ("od_discounts", ["Insurer", "Product Category", "Product Sub Categories", "NCB (any / with / without)", "RTOs", "Makes", "Model",
                                     "Fuel Types", "Discount %", "Rule Name", "Effective From", "Effective To"]),
}


def _cell_date(v, required: bool) -> Optional[str]:
    from datetime import date, datetime
    if v in (None, ""):
        if required:
            return today_iso()
        return None
    if isinstance(v, (datetime, date)):
        return (v.date() if isinstance(v, datetime) else v).isoformat()
    s = str(v).strip()
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            pass
    raise ValueError(f'"{s}" is not a date (use YYYY-MM-DD or DD-MM-YYYY)')


def _list(v) -> List[str]:
    return [x.strip() for x in str(v or "").replace(";", ",").split(",") if x.strip()]


@router.get("/masters-bulk/template")
async def bulk_template(_: User = Depends(admin_only)):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from lib.excel_safe import neutralise_formulas
    wb = Workbook()
    wb.remove(wb.active)
    eg = {"PA to Owner": ["HDFC ERGO", "Private Car", 320, today_iso(), ""], "Unnamed PA": ["HDFC ERGO", "Private Car", 50, today_iso(), ""],
          "OD Discount": ["HDFC ERGO", "Private Car", "Private Car Package", "with", "TN01, TN02", "Maruti Suzuki", "", "Petrol", 55, "HDFC PC with NCB", today_iso(), ""]}
    for sheet, (_, cols) in BULK_SHEETS.items():
        ws = wb.create_sheet(sheet)
        ws.append(cols)
        for c in ws[1]:
            c.font, c.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="1D4ED8")
        ws.append(eg[sheet])
        for i in range(len(cols)):
            ws.column_dimensions[chr(65 + i)].width = 24
    ls = wb.create_sheet("Lists")
    ls.append(["Insurers (Insurance Company Master)", "Product Category", "Product Sub Categories (Product Master)"])
    for c in ls[1]:
        c.font = Font(bold=True)
    names, sub = await _insurer_names(), _subcats()
    pairs = [(c, p) for c in CALC_PRODUCTS for p in sub[c]]
    for i in range(max(len(names), len(pairs))):
        ls.append([names[i] if i < len(names) else None, pairs[i][0] if i < len(pairs) else None, pairs[i][1] if i < len(pairs) else None])
    for col in "ABC":
        ls.column_dimensions[col].width = 36
    neutralise_formulas(wb)
    out = io.BytesIO()
    wb.save(out)
    return Response(out.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="Calculator_Rates_Template.xlsx"'})


@router.post("/masters-bulk", response_model=BulkRateResult)
async def bulk_upload(file: UploadFile = File(...), user: User = Depends(admin_only)):
    """All-or-nothing: every row is validated first; any error → nothing imported. Existing rows stay (history); newest upload wins."""
    from openpyxl import load_workbook
    raw = await file.read()
    if len(raw) > 5 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File is larger than 5 MB")
    try:
        wb = load_workbook(io.BytesIO(raw), data_only=True, read_only=True)
    except Exception:
        raise HTTPException(status_code=400, detail="Upload the Excel (.xlsx) template")
    if not any(s in wb.sheetnames for s in BULK_SHEETS):
        raise HTTPException(status_code=400, detail=f"No rate sheet found — expected sheets: {', '.join(BULK_SHEETS)}")
    names, sub = await _insurer_names(), _subcats()
    rows: List[MasterRow] = []
    errors: List[BulkRateError] = []
    for sheet, (kind, cols) in BULK_SHEETS.items():
        if sheet not in wb.sheetnames:
            continue
        for n, vals in enumerate(wb[sheet].iter_rows(min_row=2, values_only=True), start=2):
            r = dict(zip(cols, list(vals) + [None] * len(cols)))
            if all(v in (None, "") for v in r.values()):
                continue
            try:
                ins = next((x for x in names if same_family(x, str(r["Insurer"] or "").strip())), None)
                if not ins:
                    raise ValueError(f'Insurer "{r["Insurer"] or ""}" is not in the Insurance Company Master')
                cat = str(r["Product Category"] or "").strip()
                if cat not in CALC_PRODUCTS:
                    raise ValueError(f'Product Category "{cat}" must be one of {", ".join(CALC_PRODUCTS)}')
                if kind == "pa_owner_rates":
                    data = {"insurer": ins, "product_type": cat, "premium": float(r["Premium (Rs)"])}
                elif kind == "unnamed_pa_rates":
                    data = {"insurer": ins, "product_type": cat, "rate_per_10000": float(r["Rate per Rs 10,000 per Seat"])}
                else:
                    prods = _list(r["Product Sub Categories"])
                    bad = [p for p in prods if p not in sub[cat]]
                    if bad:
                        raise ValueError(f'{", ".join(bad)} not mapped to {cat} in the Product Master')
                    ncb = str(r["NCB (any / with / without)"] or "any").strip().lower()
                    if ncb not in ("any", "with", "without"):
                        raise ValueError("NCB must be any, with or without")
                    if r["Discount %"] in (None, ""):
                        raise ValueError("Discount % is required")
                    data = {"insurer": ins, "product_type": cat, "products": prods, "ncb": ncb, "rtos": [x.upper() for x in _list(r["RTOs"])],
                            "makes": _list(r["Makes"]), "model": str(r["Model"]).strip() if r["Model"] else None, "fuel_types": _list(r["Fuel Types"]),
                            "discount_percent": float(r["Discount %"]), "name": str(r["Rule Name"]).strip() if r["Rule Name"] else None, "source": "Bulk upload"}
                data = MASTER_MODELS[kind](**data).model_dump()
                frm, to = _cell_date(r["Effective From"], True), _cell_date(r["Effective To"], False)
                if to and to < frm:
                    raise ValueError("Effective To is before Effective From")
                rows.append(MasterRow(kind=kind, data=data, effective_from=frm, effective_to=to, updated_by_name=user.full_name))
            except (TypeError, ValueError) as e:  # float(None) / pydantic ValidationError (a ValueError)
                msg = str(e).split("\n")[0] if not hasattr(e, "errors") else "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors())
                errors.append(BulkRateError(sheet=sheet, row=n, error=msg if "float" not in msg else "A number is required"))
    if errors:
        return BulkRateResult(errors=errors)
    if not rows:
        raise HTTPException(status_code=400, detail="The workbook has no rate rows")
    await db.calc_masters.insert_many([r.model_dump() for r in rows])
    counts: dict = {}
    for r in rows:
        counts[r.kind] = counts.get(r.kind, 0) + 1
    await _audit(user, "bulk_rates", file.filename or "upload", "bulk upload", ", ".join(f"{k}: {v}" for k, v in counts.items()))
    return BulkRateResult(imported=counts)
