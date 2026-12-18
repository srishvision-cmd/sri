"""Motor Insurance Calculator: masters, insurer restriction, quotations, PDF (streamed only), Policy MIS conversion."""
import io
import re
from datetime import date, datetime, timedelta
from typing import List, Literal, Optional
import asyncio

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response, StreamingResponse

from lib.auth import current_user, require_roles
from lib.business_type import BUSINESS_TYPES
from lib.calc_engine import EV_BUS_OLD_LABELS, EV_BUS_TP, EV_TAXI_TP, GCV_3W_TP, OD_DEFAULTS, PCV_AGE_SLABS, PCV_PAX_SLABS, TP_DEFAULTS, TP_LONG_TERM_DEFAULTS, compute, rank, slab_label
from lib.calc_pdf import quotation_pdf
from lib.commission import commissions_for
from lib.dates import today_iso
from lib.db import db
from lib.insurer_names import same_family
from lib.quote_match import apply_match, reg_norm
from lib.storage import get_object, put_object
from models.calculator import (GcvInsurerRuleRow, ADDON_COVERS, CALC_PRODUCTS, TpRateRow, QuotePage, RuleTestIn, RuleTestOut, CoverageCell, CoverageRow, MASTER_KINDS, MASTER_MODELS, AuditEntry, BulkRateAccepted, BulkRateError, BulkRateResult, OdDiscountRow, PaOwnerRateRow, AddonRateRow, MakeModelRow, AddonBundleRow, OdRateRow, RtoZoneRow, RTO_PRODUCTS, CalcInsurer, CalcInsurerIn, CalcMeta,
                               CalcSettings, Conversion, FinaliseIn, InsurerQuote, MasterIn, MasterKind, MasterRow, PreviewOut, QuoteIn, Quotation, Revision,
                               SettingsDoc, EligibilityIn, EligibilityRow)
from models.common import now_utc
from models.masters import PRODUCT_TYPES, RTO_STATES
from lib.product_names import active_products
from models.rto import TN_RTO
from models.policy import AGE_BANDS, PRODUCT_CATEGORIES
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


_SEED_LOCK = asyncio.Lock()


async def _ensure_seed() -> None:
    async with _SEED_LOCK:  # concurrent first requests must not run the count-then-insert seeds twice
        await _ensure_seed_inner()


async def _ensure_seed_inner() -> None:
    await _ensure_tariff_seed()  # base Private Car / 2W / annual TP defaults FIRST — its guard is "no od/tp rows yet"; later matrices supersede it
    await _ensure_tppd_seed()
    await _ensure_gvw_loading_seed()
    await _ensure_pcv_matrix_seed()
    await _ensure_gcv_matrix_seed()
    await _ensure_rto_zone_defaults()
    await _ensure_misc_matrix_seed()
    await _ensure_3w_tariff_seed()
    await _ensure_long_term_tp_seed()
    await _ensure_ev_taxi_tp_seed()
    await _ensure_ev_bus_tp_seed()
    await _ensure_gcv_3w_tp_seed()
    await _dedupe_ev_seed_rows()


async def _ensure_ev_taxi_tp_seed() -> None:
    """Additive, once: electric PCV Taxi (C1a, ≤ 6 passengers) TP rows by battery kW band; nothing else touched."""
    if await db.calc_masters.count_documents({"kind": "tp_rates", "data.product_type": "PCV", "data.segment": "Taxi", "data.electric": True}, limit=1):
        return
    await _upsert_seed([MasterRow(id=f"seed-ev-taxi-{i}", kind="tp_rates", data=d, effective_from=SEED_FROM, updated_by_name="Electric PCV TP (IRDAI seed)").model_dump()
                        for i, d in enumerate(EV_TAXI_TP)])


async def _ensure_ev_bus_tp_seed() -> None:
    """Additive, once: electric Bus / School Bus TP rows. The superseded first seed (untouched by any admin edit) is closed — never deleted — and replaced."""
    await db.calc_masters.update_many({"kind": "tp_rates", "active": True, "updated_by_name": "Electric Bus TP (IRDAI seed)", "data.label": {"$in": EV_BUS_OLD_LABELS}},
                                      {"$set": {"active": False, "effective_to": today_iso()}})
    if await db.calc_masters.count_documents({"kind": "tp_rates", "active": True, "data.product_type": "PCV", "data.segment": {"$in": ["Bus", "School Bus"]}, "data.electric": True}, limit=1):
        return
    await _upsert_seed([MasterRow(id=f"seed-ev-bus-v2-{i}", kind="tp_rates", data=d, effective_from=SEED_FROM, updated_by_name="Electric Bus TP (IRDAI seed)").model_dump()
                        for i, d in enumerate(EV_BUS_TP)])


async def _ensure_gcv_3w_tp_seed() -> None:
    """Additive, once: 3W goods-carrier TP rows (Public / Private, non-electric / e-cart) with a GVW band — the GVW picker was empty without them."""
    if await db.calc_masters.count_documents({"kind": "tp_rates", "active": True, "data.product_type": "GCV", "data.segment": {"$regex": "^3W"}}, limit=1):
        return
    await _upsert_seed([MasterRow(id=f"seed-gcv-3w-tp-{i}", kind="tp_rates", data=d, effective_from=SEED_FROM, updated_by_name="3W Goods TP (IRDAI seed)").model_dump()
                        for i, d in enumerate(GCV_3W_TP)])


async def _upsert_seed(rows: list) -> None:
    for r in rows:
        await db.calc_masters.update_one({"id": r["id"]}, {"$setOnInsert": r}, upsert=True)


async def _dedupe_ev_seed_rows() -> None:
    """Repair: concurrent first requests could insert the electric seed rows more than once. Keep the oldest active row per label,
    close (active False — never delete) the extra identical, admin-unedited seed copies."""
    for who in ("Electric PCV TP (IRDAI seed)", "Electric Bus TP (IRDAI seed)"):
        seen: dict = {}
        async for d in db.calc_masters.find({"kind": "tp_rates", "active": True, "updated_by_name": who, "version": 1}, {"_id": 0, "id": 1, "data": 1}).sort("updated_at", 1):
            k = (d["data"].get("label"), d["data"].get("premium"), d["data"].get("per_passenger"), d["data"].get("segment"))
            if k in seen:
                await db.calc_masters.update_one({"id": d["id"], "active": True}, {"$set": {"active": False, "effective_to": today_iso()}})
            else:
                seen[k] = d["id"]


async def _ensure_long_term_tp_seed() -> None:
    """Additive, once: 3-yr (Private Car) / 5-yr (Two Wheeler) bundled TP rows; existing 1-year rows untouched."""
    if await db.calc_masters.count_documents({"kind": "tp_rates", "data.term_years": {"$gt": 1}}, limit=1):
        return
    await db.calc_masters.insert_many([MasterRow(kind="tp_rates", data=d, effective_from=SEED_FROM, updated_by_name="Long-term TP rates (seed)").model_dump()
                                       for d in TP_LONG_TERM_DEFAULTS])


async def _ensure_tariff_seed() -> None:
    """First use only: tariff OD / TP defaults into the calculator's own collection (existing data untouched)."""
    if await db.calc_masters.count_documents({"kind": {"$in": ["od_rates", "tp_rates"]}}, limit=1):
        return
    rows = [MasterRow(kind="od_rates", data=d, effective_from=SEED_FROM, updated_by_name="India Motor Tariff (seed)").model_dump() for d in OD_DEFAULTS]
    rows += [MasterRow(kind="tp_rates", data=d, effective_from=SEED_FROM, updated_by_name="TP rates (seed)").model_dump() for d in TP_DEFAULTS]
    await db.calc_masters.insert_many(rows)


PCV_MATRIX_SRC = "Supplied PCV OD matrix (Oct 2026)"  # v1 marker (same rate in every zone) — superseded by v2
PCV_MATRIX_V2 = "Supplied PCV 3-zone OD matrix (Oct 2026)"
PCV_MATRIX_SEGMENTS = ("Bus", "School Bus")
PCV_ZONE_RATES = {"A": (1.680, 1.722, 1.764), "B": (1.672, 1.714, 1.756), "C": (1.656, 1.697, 1.739)}  # <5 / 5–7 / >7 yrs, all passenger slabs


async def _supersede_od(q: dict, frm: str, kind: str = "od_rates") -> None:
    """New rate version from `frm`: older overlapping rows end the day before (kept for history); rows not yet started are switched off."""
    y = (date.fromisoformat(frm) - timedelta(days=1)).isoformat()
    base = {"kind": kind, "active": True, **q, "$or": [{"effective_to": None}, {"effective_to": {"$gte": frm}}]}
    await db.calc_masters.update_many({**base, "effective_from": {"$gte": frm}}, {"$set": {"active": False, "effective_to": y}})
    await db.calc_masters.update_many({**base, "effective_from": {"$lt": frm}}, {"$set": {"effective_to": y}})


async def _ensure_pcv_matrix_seed() -> None:
    """Supplied 3-zone PCV OD matrix for PCV above 6 passengers (Bus / School Bus) × age slab × 4 passenger slabs, and the
    carrying-capacity loading (≤18 ₹350, 18–36 ₹450, 36–60 ₹550, >60 ₹680). Runs once; older all-insurer rows are end-dated, never deleted."""
    if await db.calc_masters.count_documents({"kind": "od_rates", "updated_by_name": PCV_MATRIX_V2}, limit=1):
        for f in ("data.min_age", "data.max_age"):  # 7-year boundary tightened to the anniversary day (7.003 → 7.001)
            await db.calc_masters.update_many({"kind": "od_rates", "data.product_type": "PCV", f: 7.003}, {"$set": {f: 7.001}})
        return
    t = today_iso()
    await _supersede_od({"data.product_type": "PCV", "data.segment": {"$in": list(PCV_MATRIX_SEGMENTS)}, "data.insurer": {"$in": [None, ""]}}, t)
    rows = [MasterRow(kind="od_rates", data=OdRateRow(product_type="PCV", zone=z, segment=seg, min_age=a0, max_age=a1, rate_percent=rates[i],
                                                      min_passengers=p0, max_passengers=p1).model_dump(), effective_from=t, updated_by_name=PCV_MATRIX_V2).model_dump()
            for seg in PCV_MATRIX_SEGMENTS for z, rates in PCV_ZONE_RATES.items() for i, (a0, a1, _) in enumerate(PCV_AGE_SLABS) for p0, p1, _ in PCV_PAX_SLABS]
    if not await db.calc_masters.count_documents({"kind": "pcv_capacity_loadings"}, limit=1):
        rows += [MasterRow(kind="pcv_capacity_loadings", data={"insurer": None, "segments": list(PCV_MATRIX_SEGMENTS), "min_passengers": lo, "max_passengers": hi,
                                                                "amount": amt, "note": PCV_MATRIX_V2}, effective_from=t, updated_by_name=PCV_MATRIX_V2).model_dump()
                 for (lo, hi, _), amt in zip(PCV_PAX_SLABS, (350, 450, 550, 680))]
    await db.calc_masters.insert_many(rows)


GCV_MATRIX_SRC = "Supplied GCV 3-zone OD matrix (Oct 2026)"
GCV_ZONE_RATES = {False: {"A": (1.751, 1.795, 1.839), "B": (1.743, 1.787, 1.830), "C": (1.730, 1.770, 1.812)},   # GCV: <5 / 5–7 / >7 yrs
                  True: {"A": (1.664, 1.706, 1.747), "B": (1.656, 1.697, 1.739), "C": (1.640, 1.681, 1.722)}}    # 3-Wheeler GCV


def _all_rto_codes() -> List[tuple]:
    """(state, code, place) for every RTO series from the RTO state list (TN with its office names)."""
    tn = _rto_locations()
    return [(name, f"{st}{n:02d}", tn.get(f"{st}{n:02d}") if st == "TN" else None) for st, name, mx in RTO_STATES for n in range(1, mx + 1)]


async def _ensure_gcv_matrix_seed() -> None:
    """One-time: GCV + 3W GCV OD matrices (all insurers, any carrier) and the GCV / GCV 3W RTO Zone Master
    (A = Chennai, Delhi, Kolkata, Mumbai; B = other State Capitals; C = rest). Older all-insurer GCV rows are end-dated, never deleted."""
    if await db.calc_masters.count_documents({"kind": "od_rates", "updated_by_name": GCV_MATRIX_SRC}, limit=1):
        await db.calc_masters.update_many({"kind": "od_rates", "updated_by_name": GCV_MATRIX_SRC, "data.gcv_3w": True, "data.segment": None}, {"$set": {"data.segment": "3W"}})
        return
    t = today_iso()
    await _supersede_od({"data.product_type": "GCV", "data.insurer": {"$in": [None, ""]}}, t)
    rows = [MasterRow(kind="od_rates", data=OdRateRow(product_type="GCV", zone=z, segment="3W" if w3 else None, min_age=a0, max_age=a1, rate_percent=rates[i], gcv_3w=w3).model_dump(),
                      effective_from=t, updated_by_name=GCV_MATRIX_SRC).model_dump()
            for w3, zr in GCV_ZONE_RATES.items() for z, rates in zr.items() for i, (a0, a1, _) in enumerate(PCV_AGE_SLABS)]
    if not await db.calc_masters.count_documents({"kind": "rto_zones", "data.products": {"$in": ["GCV", "GCV 3W"]}}, limit=1):
        st = SettingsDoc(effective_from=t)  # default capital / metro RTO lists
        def zone(code: str) -> str:
            return "A" if any(code.startswith(z) for z in st.pcv_large_zone_a_rtos) else "B" if any(code.startswith(z) for z in st.pcv_large_zone_b_rtos) else "C"
        rows += [MasterRow(kind="rto_zones", data=RtoZoneRow(products=["GCV", "GCV 3W"], state=state, rto_code=code, rto_name=place, city=place, zone=zone(code)).model_dump(),
                           effective_from=t, updated_by_name=GCV_MATRIX_SRC).model_dump() for state, code, place in _all_rto_codes()]
    await db.calc_masters.insert_many(rows)


MISC_MATRIX_SRC = "Supplied MISC-D 3-zone OD matrix (Oct 2026)"
MISC_ZONE_RATES = {"A": (1.208, 1.238, 1.268), "B": (1.202, 1.232, 1.262), "C": (1.190, 1.220, 1.250)}  # <5 / 5–7 / >7 yrs


async def _ensure_misc_matrix_seed() -> None:
    """One-time: MISC-D (incl. Tractor) 3-zone OD matrix for all insurers. Older all-insurer MISC-D rows are end-dated, never deleted."""
    if await db.calc_masters.count_documents({"kind": "od_rates", "updated_by_name": MISC_MATRIX_SRC}, limit=1):
        return
    t = today_iso()
    await _supersede_od({"data.product_type": "Misc D", "data.insurer": {"$in": [None, ""]}}, t)
    await db.calc_masters.insert_many([MasterRow(kind="od_rates", data=OdRateRow(product_type="Misc D", zone=z, min_age=a0, max_age=a1, rate_percent=rates[i]).model_dump(),
                                                 effective_from=t, updated_by_name=MISC_MATRIX_SRC).model_dump()
                                       for z, rates in MISC_ZONE_RATES.items() for i, (a0, a1, _) in enumerate(PCV_AGE_SLABS)])


W3_TARIFF_SRC = "Supplied PCV 3W Auto / E-Rickshaw tariff (Oct 2026)"
W3_ZONE_RATES = {"A": (1.278, 1.310, 1.342), "B": (1.272, 1.304, 1.336), "C": (1.260, 1.292, 1.323)}  # <5 / 5–7 / >7 yrs (same matrix supplied for non-electric and electric)
W3_TP = {False: ("3W ≤6 passengers", 2371, 1134), True: ("E-Rickshaw ≤6 passengers", 1648, 789)}  # basic TP, per licensed passenger (driver excluded)


async def _ensure_3w_tariff_seed() -> None:
    """One-time: PCV 3W Auto OD (separate Non-Electric / Electric rows) + annual TP (≤6 passengers). Older all-insurer 3W rows are end-dated, never deleted."""
    if await db.calc_masters.count_documents({"updated_by_name": W3_TARIFF_SRC}, limit=1):
        return
    t = today_iso()
    await _supersede_od({"data.product_type": "PCV", "data.segment": "3W", "data.insurer": {"$in": [None, ""]}, "data.term_years": {"$in": [None, 1]}}, t)
    await _supersede_od({"data.product_type": "PCV", "data.segment": "3W", "data.max_seats": {"$lte": 6}, "data.term_years": {"$in": [None, 1]}}, t, "tp_rates")
    rows = [MasterRow(kind="od_rates", data=OdRateRow(product_type="PCV", zone=z, segment="3W", electric=el, min_age=a0, max_age=a1, rate_percent=rates[i]).model_dump(),
                      effective_from=t, updated_by_name=W3_TARIFF_SRC).model_dump()
            for el in (False, True) for z, rates in W3_ZONE_RATES.items() for i, (a0, a1, _) in enumerate(PCV_AGE_SLABS)]
    rows += [MasterRow(kind="tp_rates", data=TpRateRow(product_type="PCV", label=lb, segment="3W", electric=el, min_seats=0, max_seats=6, premium=prem, per_passenger=per).model_dump(),
                       effective_from=t, updated_by_name=W3_TARIFF_SRC).model_dump() for el, (lb, prem, per) in W3_TP.items()]
    await db.calc_masters.insert_many(rows)


RTO_DEFAULTS_SRC = "Product-wise RTO zones (Oct 2026)"


async def _ensure_rto_zone_defaults() -> None:
    """One-time default RTO Zone Master for every product: Private Car + Two Wheeler → A (metro RTO list) / B;
    PCV, MISC-D and Tractor join the GCV geography rows (A metros / B State Capitals / C rest). Existing zones keep their rates."""
    if await db.calc_masters.count_documents({"kind": "rto_zones", "updated_by_name": RTO_DEFAULTS_SRC}, limit=1):
        return
    t = today_iso()
    st = SettingsDoc(effective_from=t)
    rows = [MasterRow(kind="rto_zones", data=RtoZoneRow(products=["Private Car", "Two Wheeler"], state=state, rto_code=code, rto_name=place, city=place,
                                                        zone="A" if any(code.startswith(z) for z in st.zone_a_rtos) else "B").model_dump(),
                      effective_from=t, updated_by_name=RTO_DEFAULTS_SRC).model_dump() for state, code, place in _all_rto_codes()]
    if not await db.calc_masters.count_documents({"kind": "rto_zones", "active": True, "data.products": {"$in": ["Private Car", "Two Wheeler"]}}, limit=1):
        await db.calc_masters.insert_many(rows)
    await db.calc_masters.update_many({"kind": "rto_zones", "updated_by_name": GCV_MATRIX_SRC, "active": True},
                                      {"$addToSet": {"data.products": {"$each": ["PCV", "Misc D", "Tractor"]}}})
    if not rows or await db.calc_masters.count_documents({"kind": "rto_zones", "updated_by_name": RTO_DEFAULTS_SRC}, limit=1) == 0:
        await db.calc_masters.insert_one(MasterRow(kind="rto_zones", active=False, data=RtoZoneRow(products=["Private Car"], state="-", rto_code="SEEDMARK", zone="A").model_dump(),
                                                   effective_from=t, updated_by_name=RTO_DEFAULTS_SRC).model_dump())  # marker when an admin list already existed


async def _rto_zone_clash(data: dict, frm: str, to: Optional[str], skip_id: Optional[str] = None) -> Optional[str]:
    """Another active mapping of the same RTO for any of the same products in an overlapping period?"""
    q = {"kind": "rto_zones", "active": True, "data.rto_code": data["rto_code"], "data.products": {"$in": data["products"]},
         "$and": [{"$or": [{"effective_to": None}, {"effective_to": {"$gte": frm}}]}] + ([{"effective_from": {"$lte": to}}] if to else [])}
    if skip_id:
        q["id"] = {"$ne": skip_id}
    hit = await db.calc_masters.find_one(q, {"_id": 0})
    if not hit:
        return None
    both = sorted(set(hit["data"]["products"]) & set(data["products"]))
    return f"{data['rto_code']} already has an active {', '.join(both)} zone ({hit['data']['zone']}) from {hit['effective_from']} — end-date or edit that row first"


async def _ensure_gvw_loading_seed() -> None:
    """Supplied rule (₹27 per 100 kg or part above 12,000 kg GVW, GCV OD) — configurable; verify against the current tariff before production."""
    if await db.calc_masters.count_documents({"kind": "gvw_loadings"}, limit=1):
        return
    await db.calc_masters.insert_one(MasterRow(kind="gvw_loadings", data={"insurer": None, "threshold_kg": 12000, "step_kg": 100, "amount_per_step": 27,
                                                                          "note": "Supplied rule — verify against current IRDAI / insurer tariff"},
                                               effective_from=SEED_FROM, updated_by_name="Supplied requirement (seed)").model_dump())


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
        "seating_capacity": v.seating, "vehicle_age_years": age, "registration_date": v.registration_date, "mfg_year": v.manufacture_year, "fuel_type": v.fuel, "make": v.make, "model": v.model, "start_date": v.policy_start or today_iso()}}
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

    def od_miss_of(v, insurer, ncb, age):
        """Why the closest OD discount rule of this insurer did not apply (fewest failed conditions)."""
        from lib.commission import explain
        c = _grid_ctx(v, insurer, ncb, age)
        rows = [r for r in masters["od_discounts"] if same_family(r["data"]["insurer"], insurer)]
        if not rows:
            return f"no OD Discount rule exists for {insurer}"
        if not any(not r["data"].get("product_type") or r["data"]["product_type"] == v.product_type for r in rows):
            return f"{insurer} has OD Discount rules, but none for {v.product_type}"
        tried = sorted(((explain({**r["data"], "valid_from": r.get("effective_from"), "valid_to": r.get("effective_to")}, c, {}), r) for r in rows
                        if not r["data"].get("product_type") or r["data"]["product_type"] == v.product_type), key=lambda x: len(x[0]))
        why, r = tried[0]
        label = r["data"].get("name") or f'{r["data"].get("discount_percent")}% rule'
        return f'closest rule "{label}" failed: {"; ".join(why) or "dates"}'

    return {"settings": CalcSettings(**s.model_dump()), "settings_version": s.version, "masters": masters, "insurer_cfg": await _insurer_cfg(),
            "today": _today(), "can_override": user.role == "admin", "decline_of": decline_of, "od_rule_of": od_rule_of, "od_miss_of": od_miss_of}


PCV_PRODUCT = {"Taxi": "PCV - Taxi", "Bus": "PCV - Bus", "School Bus": "PCV - School Bus", "3W": "PCV - 3W Auto"}
PCV_KIND_OF = {**{p: k for k, p in PCV_PRODUCT.items()}, "PCV - Maxi Cab": "Bus", "PCV - Staff Bus": "Bus"}  # >6 passengers non-school → bus tariff
MISC_CLASS_OF = {"Misc D - Tractor": "Tractor", "Misc D - Others": "Other Than Tractor"}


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
    if code in MISC_CLASS_OF:
        v.misc_class = MISC_CLASS_OF[code]
    if v.product_type in ("GCV", "Misc D") or (v.product_type == "PCV" and (v.seating or 0) > 10):
        v.cc = None  # not a rating input for these vehicles (hidden on the form)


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
            "registration_date": vehicle.registration_date, "mfg_year": vehicle.manufacture_year, "hazardous": "yes" if vehicle.hazardous else None,
            "od_premium": b.net_od + b.addons, "tp_premium": tp, "net_premium": b.net_od + b.addons + tp, "gross_premium": b.final_premium}})
    comm = await commissions_for(docs, lock=False) if docs and agent_id else {}
    for i, q in enumerate(quotes):
        c = comm.get(f"calc-{i}")
        q.commission = round(c.payable, 2) if c and c.payable is not None and not c.declined else None
        q.commission_rule = c.payable_rule_name if c else None
    await _grid_rules(docs, quotes)


async def _grid_rules(docs: List[dict], quotes: List[InsurerQuote]) -> None:
    """Winning RECEIVABLE rule of the Commission Grid for each quote (display only, admin) — the same resolver as policies.
    A quote has no broker yet, so when no common rule matches, each broker's rules are tried and the broker is named."""
    from lib.commission import compute, load_full_context
    if not docs:
        return
    rules, agents, holds, declined = await load_full_context()
    rec = [r for r in rules if r["kind"] == "receivable"]
    brokers = {b["id"]: b["name"] for b in await db.brokers.find({}, {"_id": 0, "id": 1, "name": 1}).to_list(1000)}
    broker_ids = list(dict.fromkeys(b for r in rec for b in r.get("broker_ids") or []))
    by_id = {r["id"]: r for r in rec}
    for d in docs:
        q = quotes[int(d["id"].split("-")[1])]
        hit, via = None, None
        for bid in [None, *broker_ids]:
            res = compute({**d, "agent_id": None, "broker_id": bid}, rec, None, holds, declined)
            if res.declined:
                q.grid_rule = f"Declined in Commission Grid — {res.note}"
                break
            if res.receivable_rule_id:
                hit, via = res, bid
                break
        if hit:
            r = by_id.get(hit.receivable_rule_id, {})
            q.grid_rule = " · ".join(x for x in (f"Receivable rule: {hit.receivable_rule_name}", hit.receivable_rate, f"broker {brokers.get(via)}" if via else None,
                                                  f"from {r.get('valid_from')}" if r.get("valid_from") else None,
                                                  f"source {r['source_ref']}" if r.get("source_ref") else None, f"id {r.get('id', '')[:8]}") if x)


def _strip(quotes: List[InsurerQuote], user: User) -> List[InsurerQuote]:
    if user.role != "admin":
        for q in quotes:
            q.grid_rule = None  # receivable (what the broker pays us) is admin-only
    if user.role not in COMMISSION_ROLES:
        for q in quotes:
            q.commission, q.commission_rule, q.highest_commission = None, None, False
    return quotes


async def _calc(body: QuoteIn, user: User) -> List[InsurerQuote]:
    ctx = await _ctx(user)
    if len({i.insurer.lower() for i in body.insurers}) != len(body.insurers):
        raise HTTPException(status_code=400, detail="Each insurance company can be added only once per quotation")
    quotes = [compute(body.vehicle, i, ctx) for i in body.insurers]
    for q in quotes:  # manual OD discount: saved with this quote only (never written to the masters), with who / when
        od = q.applied.get("od_discount") or {}
        if od.get("source", "").startswith("manual"):
            od.update(entered_by=user.full_name, entered_at=now_utc().isoformat())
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


# ---------- product → eligible insurers (Admin) ----------
GCV_SEED = ["HDFC ERGO", "IndusInd General", "United India Insurance"]


def _elig_key(pt: str, code: Optional[str]) -> str:
    return f"{pt}|{code}" if code else pt


async def _eligibility() -> dict:
    """{key: [insurers]} — one-time seed: GCV = HDFC ERGO, IndusInd General, United India Insurance (Admin can change it)."""
    if not await db.calc_migrations.find_one({"id": "gcv_eligibility_v1"}):
        names = set(await _insurer_names())
        if not await db.calc_insurer_eligibility.find_one({"key": "GCV"}):
            await db.calc_insurer_eligibility.insert_one({"key": "GCV", "product_type": "GCV", "product_code": None, "insurers": [n for n in GCV_SEED if n in names],
                                                          "updated_by_name": "System (initial setup)", "updated_at": now_utc()})
        await db.calc_migrations.update_one({"id": "gcv_eligibility_v1"}, {"$set": {"id": "gcv_eligibility_v1", "at": now_utc()}}, upsert=True)
    return {d["key"]: d["insurers"] async for d in db.calc_insurer_eligibility.find({}, {"_id": 0})}


async def eligible_for(pt: str, code: Optional[str]) -> Optional[set]:
    """Eligible insurers for a product (sub category list wins over the category list); None = not configured = all."""
    e = await _eligibility()
    lst = e.get(_elig_key(pt, code)) if code and _elig_key(pt, code) in e else e.get(pt)
    return None if lst is None else set(lst)


async def _check_eligible(body: QuoteIn, allowed: set = frozenset()) -> None:
    ok = await eligible_for(body.vehicle.product_type, body.vehicle.product_code)
    if ok is None:
        return
    if not ok:
        raise HTTPException(status_code=400, detail=f"No insurance company is enabled for {body.vehicle.product_code or body.vehicle.product_type} — contact Admin")
    bad = [i.insurer for i in body.insurers if i.insurer not in ok and i.insurer not in allowed]
    if bad:  # enforced here, not just hidden in the UI
        raise HTTPException(status_code=400, detail=f"{', '.join(bad)} not enabled by Admin for {body.vehicle.product_code or body.vehicle.product_type}")


@router.get("/eligibility", response_model=List[EligibilityRow])
async def list_eligibility(_: User = Depends(staff)):
    await _eligibility()
    return [EligibilityRow(**d) async for d in db.calc_insurer_eligibility.find({}, {"_id": 0}).sort("key", 1)]


@router.put("/eligibility", response_model=EligibilityRow)
async def set_eligibility(body: EligibilityIn, user: User = Depends(admin_only)):
    if body.product_type not in CALC_PRODUCTS:
        raise HTTPException(status_code=400, detail="Unknown product category")
    if body.product_code and body.product_code not in _subcats().get(body.product_type, []):
        raise HTTPException(status_code=400, detail="That sub category does not belong to this product category")
    names = set(await _insurer_names())
    unknown = [n for n in body.insurers if n not in names]
    if unknown:
        raise HTTPException(status_code=400, detail=f"Not in the Insurer Master: {', '.join(unknown)}")
    key = _elig_key(body.product_type, body.product_code)
    row = EligibilityRow(key=key, product_type=body.product_type, product_code=body.product_code, insurers=sorted(set(body.insurers)),
                         updated_by_name=user.full_name, updated_at=now_utc())
    await _eligibility()
    await db.calc_insurer_eligibility.update_one({"key": key}, {"$set": row.model_dump()}, upsert=True)
    await _audit(user, "eligibility", key, "insurers set", f"{len(row.insurers)}: {', '.join(row.insurers) or 'none'}")
    return row


@router.delete("/eligibility")
async def clear_eligibility(product_type: str, product_code: Optional[str] = None, user: User = Depends(admin_only)):
    """Remove the list → that product falls back to the category list (sub category) or to all insurers (category)."""
    key = _elig_key(product_type, product_code)
    await _eligibility()
    r = await db.calc_insurer_eligibility.delete_one({"key": key})
    if not r.deleted_count:
        raise HTTPException(status_code=404, detail="No list set for this product")
    await _audit(user, "eligibility", key, "list removed", "falls back to " + ("the category list" if product_code else "all insurers"))
    return {"ok": True}


# ---------- meta / settings ----------
@router.get("/meta", response_model=CalcMeta)
async def meta(user: User = Depends(staff)):
    await _ensure_seed()
    cfg = await _insurer_cfg()
    ins = [CalcInsurer(**{**cfg.get(n, {}), "name": n}) for n in await _insurer_names()]
    return CalcMeta(insurers=ins, settings=await _settings(), can_see_commission=user.role in COMMISSION_ROLES, can_manage_masters=user.role == "admin",
                    addon_covers=await _addon_names(), product_subcategories={c: active_products(v) for c, v in _subcats().items()}, pcv_kind_of=PCV_KIND_OF, unmapped_products=_unmapped() if user.role == "admin" else [],
                    tp_bands=[{"id": r["id"], **r["data"]} for r in (await _masters_today()).get("tp_rates", []) if int(r["data"].get("term_years") or 1) == 1],
                    rto_locations=_rto_locations(), rto_states={c: n for c, n, _ in RTO_STATES}, eligibility=await _eligibility())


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
    except Exception as e:  # pydantic ValidationError → readable 400 ("Included covers: required")
        names = {"covers": "Included covers", "name": "Bundle name", "cover": "Add-on name", "insurer": "Insurer", "product_type": "Product"}
        def one(x):
            msg_ = "required" if x["type"] in ("missing", "too_short") else str(x["msg"]).removeprefix("Value error, ")
            if not x["loc"]:  # whole-row rule (e.g. "GVW required for GCV")
                return msg_
            return f"{names.get(str(x['loc'][0]), str(x['loc'][0]))}: {msg_}"
        msg = "; ".join(one(x) for x in e.errors()) if hasattr(e, "errors") else str(e)
        raise HTTPException(status_code=400, detail=f"Invalid {kind.replace('_', ' ')} row — {msg}")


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
    if kind == "rto_zones" and row.active and (clash := await _rto_zone_clash(row.data, row.effective_from, row.effective_to)):
        raise HTTPException(status_code=409, detail=clash)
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
    if kind == "rto_zones" and body.active and (clash := await _rto_zone_clash(sets["data"], body.effective_from, body.effective_to, id)):
        raise HTTPException(status_code=409, detail=clash)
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
    await _check_eligible(body)
    if not body.insurers:
        raise HTTPException(status_code=400, detail="Select at least one insurance company")
    quotes = await _calc(QuoteIn(**{**body.model_dump(), "agent_id": agent_id}), user)
    _no_restricted(quotes)
    _check_customer_discount(quotes, user)
    agent = await _require_partner(agent_id)
    month = today_iso()[:7].replace("-", "")
    seq = await db.calc_quotes.count_documents({"number": {"$regex": f"^Q-{month}-"}}) + 1
    s = await _settings()
    q = Quotation(number=f"Q-{month}-{seq:04d}", vehicle=body.vehicle, quotes=quotes, agent_id=agent_id, agent_name=(agent or {}).get("full_name"),
                  created_by_id=user.id, created_by_name=user.full_name, settings_version=s.version)
    await db.calc_quotes.insert_one({**q.model_dump(), "reg_norm": reg_norm(q.vehicle.reg_no)})
    await _audit(user, "quotation", q.id, "created", f"{q.number} · {len(quotes)} insurer(s)")
    await _auto_match(q.id)
    for x in quotes:
        if x.applied.get("decline_overridden"):
            await _audit(user, "quotation", q.id, "decline overridden", f"{x.insurer}: {x.inputs.override_reason}")
    return _out(q.model_dump(), user)


def _check_customer_discount(quotes, user: User, prev: Optional[list] = None) -> None:
    """Customer Discount: internal users only, never above the insurer's Final Premium (presentation-only — premiums untouched)."""
    old = {x["insurer"]: (x.get("inputs") or {}).get("customer_discount") for x in prev or []}
    for x in quotes:
        cd = x.inputs.customer_discount
        if user.role == "agent" and (cd or None) != (old.get(x.insurer) or None):
            raise HTTPException(status_code=403, detail="Customer Discount can be entered only by back office / admin")
        if cd and x.status == "ok" and cd > x.breakdown.final_premium:
            raise HTTPException(status_code=422, detail=f"{x.insurer}: Customer Discount ₹{cd:,.0f} cannot exceed the Final Premium ₹{x.breakdown.final_premium:,.0f}")


async def _auto_match(id: str) -> None:
    d = await db.calc_quotes.find_one({"id": id, "conversion.status": {"$ne": "converted"}}, {"_id": 0, "revisions": 0})
    if d:
        try:
            await apply_match(d)
        except Exception:
            pass  # matching is advisory — never blocks saving a quotation


QUOTE_SORT = {"number": "number", "created_at": "created_at", "customer": "vehicle.customer_name", "partner": "agent_name", "vehicle": "vehicle.reg_no",
              "premium": "quotes.breakdown.final_premium", "status": "status", "conversion": "conversion.status"}


@router.get("/quotes/page", response_model=QuotePage)
async def quotes_page(q: Optional[str] = None, date_from: Optional[str] = None, date_to: Optional[str] = None, product: Optional[str] = None,
                      insurer: Optional[str] = None, partner: Optional[str] = None, status: Optional[Literal["draft", "finalised"]] = None,
                      conversion: Optional[Literal["converted", "pending", "not_matched"]] = None, sort: str = "created_at", order: Literal["asc", "desc"] = "desc",
                      page: int = 1, size: int = 25, user: User = Depends(staff)):
    """Server-side filtered / sorted / paginated Quote List (scope: agents see only their own quotations)."""
    and_: list = [_scope(user)] if _scope(user) else []
    if q and q.strip():
        t = re.escape(q.strip())
        rn = reg_norm(q)
        and_.append({"$or": [{"number": {"$regex": t, "$options": "i"}}, {"vehicle.customer_name": {"$regex": t, "$options": "i"}}, {"vehicle.reg_no": {"$regex": t, "$options": "i"}},
                             {"agent_name": {"$regex": t, "$options": "i"}}, {"conversion.policy_number": {"$regex": t, "$options": "i"}}, {"vehicle.mobile": {"$regex": t}},
                             *([{"reg_norm": {"$regex": re.escape(rn)}}] if len(rn) >= 3 else [])]})
    rng = {}
    if date_from:
        rng["$gte"] = datetime.fromisoformat(f"{date_from[:10]}T00:00:00+05:30")
    if date_to:
        rng["$lt"] = datetime.fromisoformat(f"{date_to[:10]}T00:00:00+05:30") + timedelta(days=1)
    if rng:
        and_.append({"created_at": rng})
    if product:
        and_.append({"vehicle.product_type": product})
    if insurer:
        and_.append({"quotes.insurer": insurer})
    if partner:
        and_.append({"agent_id": partner})
    if status:
        and_.append({"status": status})
    if conversion == "converted":
        and_.append({"conversion.status": "converted"})
    elif conversion == "pending":
        and_.append({"$or": [{"conversion.status": "review"}, {"conversion.status": {"$in": ["not_checked", None]}, "reg_norm": {"$regex": "^.{6,}$"}}]})
    elif conversion == "not_matched":
        and_.append({"$or": [{"conversion.status": "not_found"}, {"conversion.status": {"$in": ["not_checked", None]}, "reg_norm": {"$not": {"$regex": "^.{6,}$"}}}]})
    if size not in (25, 50, 100):
        raise HTTPException(status_code=400, detail="Page size must be 25, 50 or 100")
    query = {"$and": and_} if and_ else {}
    total = await db.calc_quotes.count_documents(query)
    page = max(1, page)
    key = QUOTE_SORT.get(sort, "created_at")
    docs = await db.calc_quotes.find(query, {"_id": 0, "revisions": 0}).sort([(key, 1 if order == "asc" else -1), ("created_at", -1)]).skip((page - 1) * size).limit(size).to_list(size)
    return QuotePage(items=[_out(d, user) for d in docs], total=total, page=page, size=size)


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
    await _check_eligible(body, allowed={q["insurer"] for q in doc["quotes"]} if doc["vehicle"]["product_code"] == body.vehicle.product_code else set())
    if not body.insurers:
        raise HTTPException(status_code=400, detail="Select at least one insurance company")
    quotes = await _calc(QuoteIn(**{**body.model_dump(), "agent_id": agent_id}), user)
    _no_restricted(quotes, allowed={q["insurer"] for q in doc["quotes"]})  # newly added restricted insurers are refused
    _check_customer_discount(quotes, user, doc["quotes"])
    s = await _settings()
    rev = Revision(revision=doc["revision"], by_name=user.full_name, vehicle=doc["vehicle"], quotes=doc["quotes"])
    sets = {"vehicle": body.vehicle.model_dump(), "quotes": [q.model_dump() for q in quotes], "revision": doc["revision"] + 1, "updated_at": now_utc(),
            "settings_version": s.version, "status": "draft", "finalised_insurer": None, "verified_by_name": None, "agent_id": agent_id, "agent_name": agent.get("full_name")}
    await db.calc_quotes.update_one({"id": id}, {"$set": sets, "$push": {"revisions": rev.model_dump()}})
    await db.calc_quotes.update_one({"id": id}, {"$set": {"reg_norm": reg_norm(body.vehicle.reg_no)}})
    await _audit(user, "quotation", id, "edited", f"revision {doc['revision']} → {doc['revision'] + 1}")
    await _auto_match(id)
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


def _pdf_to_png(pdf: bytes, dpi: int = 150) -> bytes:
    import pymupdf
    from PIL import Image
    doc = pymupdf.open(stream=pdf, filetype="pdf")
    pages = [Image.frombytes("RGB", (p.width, p.height), p.samples) for p in (pg.get_pixmap(dpi=dpi, alpha=False) for pg in doc)]
    out = Image.new("RGB", (max(i.width for i in pages), sum(i.height for i in pages)), "white")
    y = 0
    for i in pages:
        out.paste(i, (0, y))
        y += i.height
    buf = io.BytesIO()
    out.save(buf, "PNG", optimize=True)
    return buf.getvalue()


@router.get("/quotes/{id}/pdf")
async def quote_pdf(id: str, insurers: Optional[str] = None, inline: bool = False, sheet: Literal["full", "single"] = "full", format: Literal["pdf", "png"] = "pdf",
                    user: User = Depends(staff)):
    """Built on demand from the saved quotation and streamed — never stored (only a download log line)."""
    q = Quotation(**await _load(id, user))
    wanted = [n for n in (insurers or "").split("|") if n]
    picked = [x for x in q.quotes if not wanted or x.insurer in wanted]
    if not picked:
        raise HTTPException(status_code=400, detail="Select at least one insurer for the PDF")
    quotes = [x for x in picked if x.status != "incomplete"]  # incomplete insurers are left out — never printed as a premium
    if not quotes:
        raise HTTPException(status_code=400, detail="No complete premium to print — " + "; ".join(f"{x.insurer}: {', '.join(x.reasons[:2])}" for x in picked))
    s = await _settings()
    who = await db.users.find_one({"id": q.agent_id or q.created_by_id}, {"_id": 0, "full_name": 1, "username": 1, "mobile": 1, "email": 1}) or {}
    contact = {"name": who.get("full_name") or q.agent_name or q.created_by_name, "code": (who.get("username") or "").upper() or None, "mobile": who.get("mobile"), "email": who.get("email")}
    gst = {"od": s.gst_od_percent, "tp": s.gst_tp_gcv_percent if q.vehicle.product_type == "GCV" else s.gst_tp_other_percent}
    from lib.calc_pdf import VEHICLE_IMG
    from lib.vehicle_image import cached as vimg_cached, generate as vimg_generate
    pic = await vimg_cached(q.vehicle.make, q.vehicle.model)
    if not pic and q.vehicle.make and q.vehicle.model:  # first PDF for this make / model: picture is made in the background for the next one
        asyncio.create_task(vimg_generate(q.vehicle.make, q.vehicle.model, q.vehicle.product_type))
    tok = VEHICLE_IMG.set(pic)
    try:
        logos = {x.insurer: await _logo_bytes(x.insurer) for x in quotes}
        try:
            pdf = quotation_pdf(q, quotes, logos, s.pdf_footer, contact, gst, single=sheet == "single")
        except Exception:  # noqa: BLE001 — never lose the PDF because of the picture: rebuild without it
            if not pic:
                raise
            VEHICLE_IMG.set(None)
            pdf = quotation_pdf(q, quotes, logos, s.pdf_footer, contact, gst, single=sheet == "single")
    finally:
        VEHICLE_IMG.reset(tok)
    await db.calc_pdf_log.insert_one({"quotation_id": q.id, "number": q.number, "revision": q.revision, "insurers": [x.insurer for x in quotes], "sheet": sheet,
                                      "format": format, "by_id": user.id, "by_name": user.full_name, "at": now_utc()})
    if format == "png":  # WhatsApp image: the same PDF rendered as one picture (pages stacked) — customers see it without opening a PDF
        png = await asyncio.to_thread(_pdf_to_png, pdf)
        return Response(png, media_type="image/png", headers={"Content-Disposition": f'{"inline" if inline else "attachment"}; filename="Quotation_{q.number}.png"'})
    return StreamingResponse(io.BytesIO(pdf), media_type="application/pdf", headers={"Content-Disposition": f'{"inline" if inline else "attachment"}; filename="Quotation_{q.number}.pdf"'})  # generated on demand from saved data — never stored


@router.post("/quotes/{id}/conversion", response_model=Quotation)
async def check_conversion(id: str, user: User = Depends(staff)):
    """Read-only match against Policy MIS (same rule as the automatic match): Converted only for exactly one reliable match; anything ambiguous → review."""
    doc = await _load(id, user)
    if len(reg_norm(doc["vehicle"].get("reg_no"))) < 6:
        raise HTTPException(status_code=400, detail="Enter the vehicle registration number to check conversion")
    await apply_match(doc, by=user.full_name)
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


# ---------- bulk rate upload (PA to Owner, Unnamed PA global rule, OD discount — one Excel workbook) ----------
ALL = "All"
OD_COLS = ["Rule Name", "Insurer", "Product Category", "Product Sub Categories", "NCB", "Cover", "RTOs", "Makes", "Model", "Fuel Types", "Vehicle Ages",
           "Business Types", "CC Min", "CC Max", "GVW Min", "GVW Max", "Seating Min", "Seating Max", "Discount %", "Effective From", "Effective To", "Status"]
OD_REQUIRED = ["Rule Name", "Insurer", "Product Category", "Product Sub Categories", "NCB", "Discount %", "Effective From"]
BULK_SHEETS = {
    "PA to Owner": ["Insurer", "Product Category", "PA to Owner Premium (Rs)", "Effective From", "Effective To", "Status"],
    "Unnamed PA": ["Premium per Rs 1 Lakh SI per Seat"],
    "OD Discount": OD_COLS,
    "Add-on Rates": ["Insurer", "Product Category", "Add-on Name", "Availability", "% of IDV", "Flat Premium (Rs)", "Max Vehicle Age", "Effective From", "Effective To", "Status"],
    "Make & Model": ["Product Category", "Make", "Model", "Variant", "CC / kW", "Fuel Type", "GVW (kg)", "Seating Capacity", "Default IDV (Rs)", "Effective From", "Effective To", "Status"],
    "Add-on Bundles": ["Insurer", "Product Category", "Bundle Name", "Included Covers", "% of IDV", "Flat Premium (Rs)", "Effective From", "Effective To", "Status"],
    "PCV OD Rates": ["PCV Kinds", "Zone", "Age Slab", "Passenger Slab", "OD Rate %", "Insurer", "Effective From", "Effective To", "Status"],
    "PCV Capacity Loading": ["Insurer", "PCV Kinds", "Passenger Slab", "Loading (Rs)", "Effective From", "Effective To", "Status"],
    "RTO Zones": ["Products", "State", "RTO Code", "RTO Name", "City / District", "Zone", "Effective From", "Effective To", "Status"],
}
RTOZ_REQUIRED = ["Products", "State", "RTO Code", "Zone", "Effective From"]
PCVOD_REQUIRED = ["Zone", "Age Slab", "Passenger Slab", "OD Rate %", "Effective From"]
PCVLOAD_REQUIRED = ["Passenger Slab", "Loading (Rs)", "Effective From"]
BUNDLE_REQUIRED = ["Insurer", "Product Category", "Bundle Name", "Included Covers", "Effective From"]
MM_REQUIRED = ["Product Category", "Make", "Model", "Fuel Type", "Effective From"]
ADDON_REQUIRED = ["Insurer", "Product Category", "Add-on Name", "Effective From"]
INSTRUCTIONS = [
    ("General", "Every sheet is validated before anything is saved. Any rejected row = nothing is imported. Upload shows a preview first; confirm to save."),
    ("General", "Dates: YYYY-MM-DD or DD-MM-YYYY. Status: Active / Inactive (blank = Active). Lists: comma separated. Existing rows are kept as history; the newest upload wins."),
    ("PA to Owner", "Fixed ₹ premium per insurer. Product Category: All, Two Wheeler, Private Car, GCV, PCV, Misc D (a specific category beats All)."),
    ("Unnamed PA", "GLOBAL rule — one value for every insurer and product (not GCV). Pre-filled with the current rate; e.g. ₹50 → SI ₹1 lakh = ₹50 per seat, ₹2 lakh = ₹100 per seat; 5 seats × ₹1 lakh = ₹250."),
    ("OD Discount", "Same conditions as a Commission Grid rule and matched by the grid's own matcher (most specific rule wins, then newest)."),
    ("OD Discount", "Mandatory: " + ", ".join(OD_REQUIRED) + ". Write All for 'Product Sub Categories' to cover every sub category of the Product Category."),
    ("OD Discount", "NCB: any / with / without. Cover: any / package / saod / satp (blank = any). Condition columns left blank do not restrict the rule (Commission Grid wildcard)."),
    ("OD Discount", "Vehicle Ages: " + ", ".join(AGE_BANDS) + ". Business Types: " + ", ".join(BUSINESS_TYPES) + "."),
    ("Add-on Rates", "One row per insurer + product category + add-on. Mandatory: " + ", ".join(ADDON_REQUIRED) + ". Add-on Name: pick from the list or type a NEW name (e.g. EV Secure) — it then appears in New Quote."),
    ("Add-on Rates", "Availability: available / not_available / unknown (blank = available). Give % of IDV OR Flat Premium (Rs) — not both; leave both blank for not_available. Max Vehicle Age blank = no limit."),
    ("Make & Model", "One row per make + model (+ variant). Mandatory: " + ", ".join(MM_REQUIRED) + "; CC / kW for Private Car, Two Wheeler and PCV; GVW (kg) for GCV; Seating Capacity (incl. driver) for PCV."),
    ("Make & Model", "Make: pick from the list or type a new one. Fuel Type from the dropdown. Rows appear in the calculator's Make / Model dropdowns and fill CC, fuel, seats and IDV."),
    ("Add-on Bundles", "One row per insurer + product category + bundle. Mandatory: " + ", ".join(BUNDLE_REQUIRED) + ". Included Covers: comma separated add-on names (pick from the list; a new name is created). Give % of IDV OR Flat Premium (Rs) — not both."),
]


REQUIRED_COLS = {"PA to Owner": ["Insurer", "Product Category", "PA to Owner Premium (Rs)", "Effective From"],
                 "Unnamed PA": ["Premium per Rs 1 Lakh SI per Seat"], "OD Discount": OD_REQUIRED, "Add-on Rates": ADDON_REQUIRED, "Make & Model": MM_REQUIRED, "Add-on Bundles": BUNDLE_REQUIRED, "PCV OD Rates": PCVOD_REQUIRED, "PCV Capacity Loading": PCVLOAD_REQUIRED, "RTO Zones": RTOZ_REQUIRED}
HEADER_ALIAS = {"Premium (Rs)": "PA to Owner Premium (Rs)", "Premium": "PA to Owner Premium (Rs)", "NCB (any / with / without)": "NCB",
                "Premium per 1 Lakh SI per Seat": "Premium per Rs 1 Lakh SI per Seat", "Premium per Rs 1,00,000 SI per Seat": "Premium per Rs 1 Lakh SI per Seat"}  # earlier template versions


def _cell_date(v) -> Optional[str]:
    from datetime import date, datetime
    if v in (None, ""):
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


def _blank(v) -> bool:
    return v is None or str(v).strip() == ""


class _Cell(ValueError):
    def __init__(self, column: str, msg: str):
        super().__init__(msg)
        self.column = column


def _num(r: dict, col: str, required: bool = False) -> Optional[float]:
    if _blank(r.get(col)):
        if required:
            raise _Cell(col, f"{col} is required")
        return None
    try:
        return float(str(r[col]).replace(",", "").replace("₹", "").strip())
    except ValueError:
        raise _Cell(col, f'{col} must be a number (got "{r[col]}")')


def _canon_insurer(raw, names: List[str]) -> tuple:
    s = str(raw or "").strip()
    if not s:
        raise _Cell("Insurer", "Insurer is required")
    from lib.insurer_names import family_key
    compact = lambda x: "".join(family_key(x))  # noqa: E731 — "godigit" = "Go Digit"
    words = set(family_key(s))
    fam = ([n for n in names if same_family(n, s)] or [n for n in names if compact(n) == compact(s)]
           or [n for n in names if words and words <= set(family_key(n))])  # "Digit" → "Go Digit" (only when unique)
    hit = next((n for n in names if n.lower() == s.lower()), None) or (fam[0] if len(fam) == 1 else None)
    if not hit and len(fam) > 1:
        raise _Cell("Insurer", f'Insurer "{s}" matches more than one company ({", ".join(fam)}) — use the exact master name')
    if not hit:
        raise _Cell("Insurer", f'Insurer "{s}" is not in the Insurance Company Master')
    return hit, (None if hit == s else f'insurer "{s}" → {hit}')


def _status(r: dict) -> bool:
    s = str(r.get("Status") or "Active").strip().lower()
    if s not in ("active", "inactive"):
        raise _Cell("Status", "Status must be Active or Inactive")
    return s == "active"


def _dates(r: dict, required: bool) -> tuple:
    try:
        frm = _cell_date(r.get("Effective From"))
    except ValueError as e:
        raise _Cell("Effective From", str(e))
    if not frm:
        if required:
            raise _Cell("Effective From", "Effective From is required")
        frm = today_iso()
    try:
        to = _cell_date(r.get("Effective To"))
    except ValueError as e:
        raise _Cell("Effective To", str(e))
    if to and to < frm:
        raise _Cell("Effective To", "Effective To is before Effective From")
    return frm, to


def _category(r: dict, allow_all: bool) -> Optional[str]:
    cat = str(r.get("Product Category") or "").strip()
    if not cat:
        raise _Cell("Product Category", "Product Category is required")
    if allow_all and cat.lower() == "all":
        return None
    hit = next((c for c in CALC_PRODUCTS if c.lower() == cat.lower() or (c == "Misc D" and cat.lower() in ("misc-d", "misc d / tractor", "misc-d/tractor"))), None)
    if not hit:
        raise _Cell("Product Category", f'Product Category "{cat}" must be {"All, " if allow_all else ""}{", ".join(CALC_PRODUCTS)}')
    return hit


async def _pcv_matrix_rows() -> tuple:
    """Current PCV OD matrix + capacity loading as rows of the "PCV OD Rates" / "PCV Capacity Loading" sheets (re-importable)."""
    mt = await _masters_today()
    od = []
    for r in mt.get("od_rates", []):
        d = r["data"]
        if d["product_type"] != "PCV" or (d.get("max_passengers") or 9999) >= 9999 and not d.get("min_passengers"):
            continue
        pax = next((l for a, b, l in PCV_PAX_SLABS if a == (d.get("min_passengers") or 0) and b == (d.get("max_passengers") or 9999)), None)
        if pax:
            od.append([d.get("segment") or "", d["zone"], slab_label(d["min_age"], d["max_age"], PCV_AGE_SLABS), pax, d["rate_percent"], d.get("insurer") or "",
                       r["effective_from"], r.get("effective_to") or "", "Active"])
    order = {l: i for i, (*_, l) in enumerate(PCV_AGE_SLABS)}
    od.sort(key=lambda x: (x[5], x[0], x[1], order.get(x[2], 9), [l for *_, l in PCV_PAX_SLABS].index(x[3])))
    ld = [[r["data"].get("insurer") or "", ", ".join(r["data"].get("segments") or []),
           next((l for a, b, l in PCV_PAX_SLABS if a == r["data"]["min_passengers"] and b == r["data"]["max_passengers"]), f"{r['data']['min_passengers']}-{r['data']['max_passengers']}"),
           r["data"]["amount"], r["effective_from"], r.get("effective_to") or "", "Active"] for r in mt.get("pcv_capacity_loadings", [])]
    return od, sorted(ld, key=lambda x: (x[0], x[3]))


@router.get("/rto-zones/export")
async def rto_zones_export(_: User = Depends(admin_only)):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from lib.excel_safe import neutralise_formulas
    mt = await _masters_today()
    wb = Workbook()
    ws = wb.active
    ws.title = "RTO Zones"
    ws.append(BULK_SHEETS["RTO Zones"])
    for c in ws[1]:
        c.font, c.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="1D4ED8")
    for r in sorted(mt.get("rto_zones", []), key=lambda r: (r["data"]["rto_code"], r["data"]["products"])):
        d = r["data"]
        ws.append([", ".join(d["products"]), d["state"], d["rto_code"], d.get("rto_name") or "", d.get("city") or "", d["zone"], r["effective_from"], r.get("effective_to") or "", "Active"])
    for i in range(9):
        ws.column_dimensions[chr(65 + i)].width = 18
    neutralise_formulas(wb)
    out = io.BytesIO()
    wb.save(out)
    return Response(out.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="RTO_Zone_Master_{today_iso()}.xlsx"'})


@router.get("/pcv-matrix/export")
async def pcv_matrix_export(_: User = Depends(admin_only)):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from lib.excel_safe import neutralise_formulas
    od, ld = await _pcv_matrix_rows()
    wb = Workbook()
    ws = wb.active
    ws.title = "Instructions"
    ws.append(["Current PCV OD Rate Matrix and Carrying Capacity Loading. Edit the rates / Effective From and upload this file in Bulk Rate Upload — "
               "older matching rows are end-dated the day before (history kept)."])
    for sheet, rows in (("PCV OD Rates", od), ("PCV Capacity Loading", ld)):
        s_ = wb.create_sheet(sheet)
        s_.append(BULK_SHEETS[sheet])
        for c in s_[1]:
            c.font, c.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="1D4ED8")
        for r in rows:
            s_.append(r)
        for i in range(len(BULK_SHEETS[sheet])):
            s_.column_dimensions[chr(65 + i)].width = 20
    neutralise_formulas(wb)
    out = io.BytesIO()
    wb.save(out)
    return Response(out.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="PCV_Rate_Matrix_{today_iso()}.xlsx"'})


def _mm_fuels() -> List[str]:
    from models.masters import FUEL_BY_TYPE, FUEL_TYPES
    return list(dict.fromkeys([*FUEL_TYPES, *(f for v in FUEL_BY_TYPE.values() for f in v)]))


async def _addon_names() -> List[str]:
    """Built-in add-ons + custom names already in the Add-on Rates / Bundles masters (same list New Quote shows)."""
    mt = await _masters_today()
    names = {r["data"]["cover"].strip() for r in mt.get("addon_rates", []) if r["data"].get("cover")}
    names |= {c.strip() for r in mt.get("addon_bundles", []) for c in (r["data"].get("covers") or []) if c and c.strip()}
    return ADDON_COVERS + sorted(names - set(ADDON_COVERS) - {"IMT 23"})


@router.get("/masters-bulk/template")
async def bulk_template(_: User = Depends(admin_only)):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from lib.excel_safe import neutralise_formulas
    wb = Workbook()
    ins = wb.active
    ins.title = "Instructions"
    ins.append(["Sheet", "Rule"])
    for row in INSTRUCTIONS:
        ins.append(list(row))
    ins.column_dimensions["A"].width, ins.column_dimensions["B"].width = 16, 140
    s = await _settings()
    ins.append([])
    ins.append(["Example (do not paste as is)", "PA to Owner: Go Digit | All | 320 | 2026-11-01 | | Active"])
    ins.append(["Example (do not paste as is)", "OD Discount: Digit PC with NCB TN09 | Go Digit | Private Car | Private Car Package | with | package | TN09 | | | Diesel | | | 1000 | 1500 | | | | | 55 | 2026-11-01 | | Active"])
    # data sheets hold only real data: Unnamed PA is pre-filled with the CURRENT global rule (importing it unchanged changes nothing)
    ins.append(["Example (do not paste as is)", "Add-on Rates: Go Digit | Private Car | Nil Depreciation | available | 0.35 | | 5 | 2026-11-01 | | Active"])
    eg = {"PA to Owner": [], "OD Discount": [], "Add-on Rates": [], "Make & Model": [], "Add-on Bundles": [],
          "Unnamed PA": [[s.unnamed_pa_per_lakh]]}
    eg["PCV OD Rates"], eg["PCV Capacity Loading"], eg["RTO Zones"] = [], [], []  # filled copies: Export matrix / Export RTO zones
    req_of = {"RTO Zones": RTOZ_REQUIRED, "OD Discount": OD_REQUIRED, "Add-on Rates": ADDON_REQUIRED, "Make & Model": MM_REQUIRED, "Add-on Bundles": BUNDLE_REQUIRED,
              "PCV OD Rates": PCVOD_REQUIRED, "PCV Capacity Loading": PCVLOAD_REQUIRED}
    for sheet, cols in BULK_SHEETS.items():
        ws = wb.create_sheet(sheet)
        ws.append(cols)
        for c in ws[1]:
            req = c.value in req_of[sheet] if sheet in req_of else True
            c.font, c.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="1D4ED8" if req else "64748B")
        for r in eg[sheet]:
            ws.append(r)
        for i in range(len(cols)):
            ws.column_dimensions[chr(65 + i)].width = 22
    # Lists sheet → dropdowns on every rule column (single-value columns are strict; list columns suggest values but allow "A, B")
    from openpyxl.utils import get_column_letter
    from openpyxl.worksheet.datavalidation import DataValidation
    from models.masters import FUEL_TYPES, MAKES
    sub = _subcats()
    lists = {
        "Insurers (Insurance Company Master)": await _insurer_names(),
        "Product Category": [ALL] + CALC_PRODUCTS,
        "Product Sub Categories (Product Master)": [ALL] + [p for c in CALC_PRODUCTS for p in active_products(sub[c])],
        "NCB": ["any", "with", "without"], "Cover": ["any", "package", "saod", "satp"], "Status": ["Active", "Inactive"], "Zones": ["A", "B", "C"], "PCV Age Slabs": [l for *_, l in PCV_AGE_SLABS],
        "PCV Passenger Slabs": [l for *_, l in PCV_PAX_SLABS], "PCV Kinds": ["Bus", "School Bus", "Taxi", "3W"], "RTO Products": RTO_PRODUCTS,
        "RTOs": sorted({c for c in TN_RTO.values()} | {f"{st}{i:02d}" for st, _, n in RTO_STATES for i in range(1, n + 1)}),
        "Makes": sorted({m for ms in MAKES.values() for m in ms}), "Fuel Types": FUEL_TYPES, "Vehicle Ages": AGE_BANDS, "Business Types": BUSINESS_TYPES,
        "Add-on Names": await _addon_names(), "Availability": ["available", "not_available", "unknown"],
        "Vehicle Fuel Types": _mm_fuels(),
    }
    ls = wb.create_sheet("Lists")
    ref: dict = {}
    for ci, (head, vals) in enumerate(lists.items(), start=1):
        col = get_column_letter(ci)
        ls.cell(row=1, column=ci, value=head).font = Font(bold=True)
        for ri, val in enumerate(vals, start=2):
            ls.cell(row=ri, column=ci, value=val)
        ls.column_dimensions[col].width = 30
        ref[head] = (col, len(vals) + 1)

    def dv(ws, header: str, list_head: str, strict: bool, skip_all: bool = False):
        cols = [c.value for c in ws[1]]
        if header not in cols:
            return
        col, last = ref[list_head]
        v = DataValidation(type="list", formula1=f"=Lists!${col}${3 if skip_all else 2}:${col}${last}", allow_blank=True, showErrorMessage=strict,
                           errorTitle="Pick from the list", error=f"Choose a {header} from the dropdown")
        if not strict:
            v.promptTitle, v.prompt, v.showInputMessage = header, "Pick one, or type several separated by commas", True
        ws.add_data_validation(v)
        letter = get_column_letter(cols.index(header) + 1)
        v.add(f"{letter}2:{letter}1000")

    pa, od, up = wb["PA to Owner"], wb["OD Discount"], wb["Unnamed PA"]
    dv(pa, "Insurer", "Insurers (Insurance Company Master)", True)
    dv(pa, "Product Category", "Product Category", True)
    dv(pa, "Status", "Status", True)
    for h, lh, strict, skip in [("Insurer", "Insurers (Insurance Company Master)", True, False), ("Product Category", "Product Category", True, True),
                                ("Product Sub Categories", "Product Sub Categories (Product Master)", False, False), ("NCB", "NCB", True, False),
                                ("Cover", "Cover", True, False), ("RTOs", "RTOs", False, False), ("Makes", "Makes", False, False),
                                ("Fuel Types", "Fuel Types", False, False), ("Vehicle Ages", "Vehicle Ages", False, False),
                                ("Business Types", "Business Types", False, False), ("Status", "Status", True, False)]:
        dv(od, h, lh, strict, skip)
    ad = wb["Add-on Rates"]
    for h, lh, strict, skip in [("Insurer", "Insurers (Insurance Company Master)", True, False), ("Product Category", "Product Category", True, True),
                                ("Add-on Name", "Add-on Names", False, False), ("Availability", "Availability", True, False), ("Status", "Status", True, False)]:
        dv(ad, h, lh, strict, skip)
    for h, hi in [("% of IDV", "100"), ("Flat Premium (Rs)", "10000000"), ("Max Vehicle Age", "99")]:
        nv = DataValidation(type="decimal", operator="between", formula1="0", formula2=hi, allow_blank=True, showErrorMessage=True, error=f"{h} must be 0–{hi}")
        ad.add_data_validation(nv)
        letter = get_column_letter(BULK_SHEETS["Add-on Rates"].index(h) + 1)
        nv.add(f"{letter}2:{letter}1000")
    mmws = wb["Make & Model"]
    for h, lh, strict, skip in [("Product Category", "Product Category", True, True), ("Make", "Makes", False, False),
                                ("Fuel Type", "Vehicle Fuel Types", True, False), ("Status", "Status", True, False)]:
        dv(mmws, h, lh, strict, skip)
    for h in ["CC / kW", "GVW (kg)", "Seating Capacity", "Default IDV (Rs)"]:
        nv = DataValidation(type="decimal", operator="greaterThanOrEqual", formula1="0", allow_blank=True, showErrorMessage=True, error=f"{h} must be a number")
        mmws.add_data_validation(nv)
        letter = get_column_letter(BULK_SHEETS["Make & Model"].index(h) + 1)
        nv.add(f"{letter}2:{letter}1000")
    bw = wb["Add-on Bundles"]
    for h, lh, strict, skip in [("Insurer", "Insurers (Insurance Company Master)", True, False), ("Product Category", "Product Category", True, True),
                                ("Included Covers", "Add-on Names", False, False), ("Status", "Status", True, False)]:
        dv(bw, h, lh, strict, skip)
    for h, hi in [("% of IDV", "100"), ("Flat Premium (Rs)", "10000000")]:
        nv = DataValidation(type="decimal", operator="between", formula1="0", formula2=hi, allow_blank=True, showErrorMessage=True, error=f"{h} must be 0–{hi}")
        bw.add_data_validation(nv)
        letter = get_column_letter(BULK_SHEETS["Add-on Bundles"].index(h) + 1)
        nv.add(f"{letter}2:{letter}1000")
    num = DataValidation(type="decimal", operator="between", formula1="0", formula2="95", allow_blank=True, showErrorMessage=True, error="Discount % must be 0–95")
    od.add_data_validation(num)
    num.add(f"{get_column_letter(OD_COLS.index('Discount %') + 1)}2:{get_column_letter(OD_COLS.index('Discount %') + 1)}1000")
    for ws, h in [(pa, "PA to Owner Premium (Rs)"), (up, "Premium per Rs 1 Lakh SI per Seat")]:
        pos = DataValidation(type="decimal", operator="greaterThanOrEqual", formula1="0", allow_blank=True, showErrorMessage=True, error="Enter a premium in ₹ (0 or more)")
        ws.add_data_validation(pos)
        letter = get_column_letter([c.value for c in ws[1]].index(h) + 1)
        pos.add(f"{letter}2:{letter}1000")
    for sheet, specs in [("PCV OD Rates", [("PCV Kinds", "PCV Kinds", False), ("Zone", "Zones", True), ("Age Slab", "PCV Age Slabs", True),
                                           ("Passenger Slab", "PCV Passenger Slabs", True), ("Insurer", "Insurers (Insurance Company Master)", True), ("Status", "Status", True)]),
                         ("RTO Zones", [("Products", "RTO Products", False), ("Zone", "Zones", True), ("Status", "Status", True)]),
                         ("PCV Capacity Loading", [("Insurer", "Insurers (Insurance Company Master)", True), ("PCV Kinds", "PCV Kinds", False),
                                                   ("Passenger Slab", "PCV Passenger Slabs", True), ("Status", "Status", True)])]:
        for h, lh, strict in specs:
            dv(wb[sheet], h, lh, strict)
        for h in ("Effective From", "Effective To"):
            d = DataValidation(type="date", operator="greaterThan", formula1="36526", allow_blank=True, showErrorMessage=True, error="Enter a date (YYYY-MM-DD)")
            wb[sheet].add_data_validation(d)
            letter = get_column_letter(BULK_SHEETS[sheet].index(h) + 1)
            d.add(f"{letter}2:{letter}1000")
    for ws, h in [(pa, "Effective From"), (pa, "Effective To"), (od, "Effective From"), (od, "Effective To"), (ad, "Effective From"), (ad, "Effective To"), (mmws, "Effective From"), (mmws, "Effective To"), (bw, "Effective From"), (bw, "Effective To")]:
        d = DataValidation(type="date", operator="greaterThan", formula1="36526", allow_blank=True, showErrorMessage=True, error="Enter a date (YYYY-MM-DD)")
        ws.add_data_validation(d)
        letter = get_column_letter([c.value for c in ws[1]].index(h) + 1)
        d.add(f"{letter}2:{letter}1000")
    neutralise_formulas(wb)
    out = io.BytesIO()
    wb.save(out)
    return Response(out.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="Calculator_Rates_Template.xlsx"'})


@router.post("/masters-bulk", response_model=BulkRateResult)
async def bulk_upload(file: UploadFile = File(...), commit: bool = False, user: User = Depends(admin_only)):
    """Validate the whole workbook; commit=false → preview (accepted / rejected / normalised). commit=true saves only when nothing is rejected."""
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
    cur = await _settings()
    rows: List[MasterRow] = []
    unnamed: dict = {}
    supers: list = []  # (kind, match, effective_from) rows superseded on commit
    accepted: List[BulkRateAccepted] = []
    errors: List[BulkRateError] = []
    for sheet, cols in BULK_SHEETS.items():
        if sheet not in wb.sheetnames:
            continue
        it = wb[sheet].iter_rows(values_only=True)
        header = [HEADER_ALIAS.get(str(h or "").strip(), str(h or "").strip()) for h in next(it, [])]
        missing = [c for c in REQUIRED_COLS[sheet] if c not in header]  # optional columns may be absent (older template)
        if missing:
            errors.append(BulkRateError(sheet=sheet, row=1, column=", ".join(missing), error="Missing column(s) — download the latest template"))
            continue
        for n, vals in enumerate(it, start=2):
            r = {h: v for h, v in zip(header, vals) if h}
            if all(_blank(v) for v in r.values()):
                continue
            try:
                if sheet == "PA to Owner":
                    ins, note = _canon_insurer(r.get("Insurer"), names)
                    cat = _category(r, True)
                    prem = _num(r, "PA to Owner Premium (Rs)", True)
                    if prem < 0:
                        raise _Cell("PA to Owner Premium (Rs)", "Premium cannot be negative")
                    frm, to = _dates(r, True)
                    rows.append(MasterRow(kind="pa_owner_rates", data=PaOwnerRateRow(insurer=ins, product_type=cat, premium=prem).model_dump(),
                                          effective_from=frm, effective_to=to, active=_status(r), updated_by_name=user.full_name))
                    accepted.append(BulkRateAccepted(sheet=sheet, row=n, note=note, summary=f"{ins} · {cat or ALL} · ₹{prem:g} · from {frm}{f' to {to}' if to else ''}"))
                elif sheet == "Unnamed PA":
                    if not _blank(r.get("Insurer")) and str(r["Insurer"]).strip().lower() != "all":
                        raise _Cell("Insurer", "Unnamed PA is a global rule — leave Insurer blank or All")
                    col = "Premium per Rs 1 Lakh SI per Seat"
                    rate = _num(r, col, True)
                    if rate < 0:
                        raise _Cell(col, "Premium cannot be negative")
                    if "rate" in unnamed and unnamed["rate"] != rate:
                        raise _Cell(col, "Unnamed PA is one global rate — use a single row")
                    unnamed["rate"] = rate
                    accepted.append(BulkRateAccepted(sheet=sheet, row=n, summary=f"Global · ₹{rate:g} per ₹1 lakh SI per seat",
                                                     note="unchanged" if cur.unnamed_pa_per_lakh == rate else f"changes the global rate from ₹{cur.unnamed_pa_per_lakh:g}"))
                elif sheet == "RTO Zones":
                    for col in RTOZ_REQUIRED:
                        if _blank(r.get(col)):
                            raise _Cell(col, f"{col} is required")
                    prods = [next((p for p in RTO_PRODUCTS if p.lower() == x.lower()), x) for x in _list(r["Products"])]
                    bad = [p for p in prods if p not in RTO_PRODUCTS]
                    if bad:
                        raise _Cell("Products", f"Unknown product: {', '.join(bad)} — use {', '.join(RTO_PRODUCTS)}")
                    zone = str(r["Zone"]).strip().upper()
                    if zone not in ("A", "B", "C"):
                        raise _Cell("Zone", "Zone must be A, B or C")
                    frm, to = _dates(r, True)
                    txt = lambda c: None if _blank(r.get(c)) else " ".join(str(r[c]).split())
                    data = RtoZoneRow(products=prods, state=txt("State"), rto_code=str(r["RTO Code"]), rto_name=txt("RTO Name"), city=txt("City / District"), zone=zone).model_dump()
                    seen = unnamed.setdefault("_rtoz_keys", {})
                    for p in prods:
                        if (data["rto_code"], p) in seen:
                            raise _Cell("RTO Code", f"Duplicate of row {seen[(data['rto_code'], p)]} ({data['rto_code']} · {p})")
                        seen[(data["rto_code"], p)] = n
                    rows.append(MasterRow(kind="rto_zones", data=data, effective_from=frm, effective_to=to, active=_status(r), updated_by_name=user.full_name))
                    supers.append(("rto_zones", {"data.rto_code": data["rto_code"], "data.products": {"$in": prods}}, frm))
                    accepted.append(BulkRateAccepted(sheet=sheet, row=n, summary=f"{data['rto_code']} · {', '.join(prods)} · Zone {zone}{' · ' + data['city'] if data['city'] else ''} · from {frm}"))
                elif sheet in ("PCV OD Rates", "PCV Capacity Loading"):
                    req = PCVOD_REQUIRED if sheet == "PCV OD Rates" else PCVLOAD_REQUIRED
                    for col in req:
                        if _blank(r.get(col)):
                            raise _Cell(col, f"{col} is required")
                    ins = None
                    if not _blank(r.get("Insurer")) and str(r["Insurer"]).strip().lower() != "all":
                        ins, _n = _canon_insurer(r.get("Insurer"), names)
                    kinds = _list(r.get("PCV Kinds")) or ["Bus", "School Bus"]
                    bad = [k for k in kinds if k not in ("Bus", "School Bus", "Taxi", "3W")]
                    if bad:
                        raise _Cell("PCV Kinds", f"Unknown PCV kind: {', '.join(bad)}")
                    pax = next(((a, b) for a, b, l in PCV_PAX_SLABS if l == str(r["Passenger Slab"]).strip()), None)
                    if not pax:
                        raise _Cell("Passenger Slab", "Pick a Passenger Slab from the list: " + ", ".join(l for *_, l in PCV_PAX_SLABS))
                    frm, to = _dates(r, True)
                    who = ins or "All insurers"
                    if sheet == "PCV OD Rates":
                        zone = str(r["Zone"]).strip().upper()
                        if zone not in ("A", "B", "C"):
                            raise _Cell("Zone", "Zone must be A, B or C")
                        age = next(((a, b) for a, b, l in PCV_AGE_SLABS if l == str(r["Age Slab"]).strip()), None)
                        if not age:
                            raise _Cell("Age Slab", "Pick an Age Slab from the list: " + ", ".join(l for *_, l in PCV_AGE_SLABS))
                        rate = _num(r, "OD Rate %", True)
                        if not 0 < rate <= 100:
                            raise _Cell("OD Rate %", "OD Rate % must be above 0 and at most 100")
                        for k in kinds:
                            key = (sheet, k, zone, age, pax, ins)
                            seen = unnamed.setdefault("_pcv_keys", {})
                            if key in seen:
                                raise _Cell("Zone", f"Duplicate of row {seen[key]} (same kind, zone, age and passenger slab)")
                            seen[key] = n
                            rows.append(MasterRow(kind="od_rates", data=OdRateRow(product_type="PCV", zone=zone, segment=k, min_age=age[0], max_age=age[1], rate_percent=rate,
                                                  insurer=ins, min_passengers=pax[0], max_passengers=pax[1]).model_dump(),
                                                  effective_from=frm, effective_to=to, active=_status(r), updated_by_name=user.full_name))
                            supers.append(("od_rates", {"data.product_type": "PCV", "data.zone": zone, "data.segment": k, "data.min_age": age[0], "data.max_age": age[1],
                                                        "data.min_passengers": pax[0], "data.max_passengers": pax[1], "data.insurer": ins}, frm))
                        accepted.append(BulkRateAccepted(sheet=sheet, row=n, summary=f"{who} · {', '.join(kinds)} · Zone {zone} · {r['Age Slab']} · {r['Passenger Slab']} · {rate:g}% · from {frm}"))
                    else:
                        amt = _num(r, "Loading (Rs)", True)
                        if amt < 0:
                            raise _Cell("Loading (Rs)", "Loading cannot be negative")
                        key = (sheet, tuple(sorted(kinds)), pax, ins)
                        seen = unnamed.setdefault("_pcv_keys", {})
                        if key in seen:
                            raise _Cell("Passenger Slab", f"Duplicate of row {seen[key]} (same insurer, kinds and passenger slab)")
                        seen[key] = n
                        rows.append(MasterRow(kind="pcv_capacity_loadings", data={"insurer": ins, "segments": kinds, "min_passengers": pax[0], "max_passengers": pax[1],
                                                                                   "amount": amt, "note": "Bulk upload"},
                                              effective_from=frm, effective_to=to, active=_status(r), updated_by_name=user.full_name))
                        supers.append(("pcv_capacity_loadings", {"data.min_passengers": pax[0], "data.max_passengers": pax[1], "data.insurer": ins}, frm))
                        accepted.append(BulkRateAccepted(sheet=sheet, row=n, summary=f"{who} · {', '.join(kinds)} · {r['Passenger Slab']} · ₹{amt:g} · from {frm}"))
                elif sheet == "Add-on Bundles":
                    for col in BUNDLE_REQUIRED:
                        if _blank(r.get(col)):
                            raise _Cell(col, f"{col} is required")
                    ins, note = _canon_insurer(r.get("Insurer"), names)
                    cat = _category(r, False)
                    bname = " ".join(str(r["Bundle Name"]).split())
                    if len(bname) < 2:
                        raise _Cell("Bundle Name", "Bundle Name is too short")
                    known = unnamed.get("_an") or await _addon_names()
                    unnamed["_an"] = known
                    covers = list(dict.fromkeys(next((c for c in known if c.lower() == x.lower()), " ".join(x.split())) for x in _list(r["Included Covers"])))
                    if not covers:
                        raise _Cell("Included Covers", "Included Covers is required")
                    pct, flat = _num(r, "% of IDV"), _num(r, "Flat Premium (Rs)")
                    if pct is not None and flat is not None:
                        raise _Cell("Flat Premium (Rs)", "Give % of IDV or Flat Premium (Rs) — not both")
                    if pct is not None and not 0 <= pct <= 100:
                        raise _Cell("% of IDV", "% of IDV must be between 0 and 100")
                    if flat is not None and flat < 0:
                        raise _Cell("Flat Premium (Rs)", "Flat Premium cannot be negative")
                    key = (ins, cat, bname.lower())
                    seen = unnamed.setdefault("_bundle_keys", {})
                    if key in seen:
                        raise _Cell("Bundle Name", f"Duplicate of row {seen[key]} (same insurer, product and bundle)")
                    seen[key] = n
                    frm, to = _dates(r, True)
                    data = AddonBundleRow(insurer=ins, product_type=cat, name=bname, covers=covers, rate_percent_idv=pct, flat_amount=flat).model_dump()
                    rows.append(MasterRow(kind="addon_bundles", data=data, effective_from=frm, effective_to=to, active=_status(r), updated_by_name=user.full_name))
                    new = [c for c in covers if c not in known]
                    price = f"{pct:g}% of IDV" if pct is not None else f"₹{flat:g}" if flat is not None else "no rate"
                    accepted.append(BulkRateAccepted(sheet=sheet, row=n, note="; ".join(x for x in (note, f"new add-on name(s): {', '.join(new)}" if new else None) if x) or None,
                                                     summary=f"{ins} · {cat} · {bname} · {', '.join(covers)} · {price} · from {frm}"))
                elif sheet == "Make & Model":
                    for col in MM_REQUIRED:
                        if _blank(r.get(col)):
                            raise _Cell(col, f"{col} is required")
                    cat = _category(r, False)
                    from models.masters import MAKES
                    typed = " ".join(str(r["Make"]).split())
                    make = next((m for m in MAKES.get(cat, []) if m.lower() == typed.lower()), typed)
                    model = " ".join(str(r["Model"]).split())
                    fuels = _mm_fuels()
                    fuel = next((f for f in fuels if f.lower() == str(r["Fuel Type"]).strip().lower()), None)
                    if not fuel:
                        raise _Cell("Fuel Type", f"Fuel Type must be one of: {', '.join(fuels)}")
                    cc, gvw, seats, idv = _num(r, "CC / kW"), _num(r, "GVW (kg)"), _num(r, "Seating Capacity"), _num(r, "Default IDV (Rs)")
                    for col, val in [("CC / kW", cc), ("GVW (kg)", gvw), ("Seating Capacity", seats), ("Default IDV (Rs)", idv)]:
                        if val is not None and val < 0:
                            raise _Cell(col, f"{col} cannot be negative")
                    if cat in ("Private Car", "Two Wheeler", "PCV") and cc is None:
                        raise _Cell("CC / kW", f"CC / kW is required for {cat}")
                    if cat == "GCV" and gvw is None:
                        raise _Cell("GVW (kg)", "GVW (kg) is required for GCV")
                    if cat == "PCV" and not seats:
                        raise _Cell("Seating Capacity", "Seating Capacity is required for PCV")
                    variant = None if _blank(r.get("Variant")) else " ".join(str(r["Variant"]).split())
                    key = (cat, make.lower(), model.lower(), (variant or "").lower())
                    seen = unnamed.setdefault("_mm_keys", {})
                    if key in seen:
                        raise _Cell("Model", f"Duplicate of row {seen[key]} (same product, make, model and variant)")
                    seen[key] = n
                    frm, to = _dates(r, True)
                    data = MakeModelRow(product_type=cat, make=make, model=model, variant=variant, cc=cc, fuel=fuel, gvw=gvw,
                                        seating=int(seats) if seats else None, default_idv=idv).model_dump()
                    rows.append(MasterRow(kind="make_models", data=data, effective_from=frm, effective_to=to, active=_status(r), updated_by_name=user.full_name))
                    spec = " · ".join(x for x in [f"{cc:g} CC" if cc is not None else "", fuel, f"GVW {gvw:g} kg" if data["gvw"] is not None else "", f"{int(seats)} seats" if seats else ""] if x)
                    accepted.append(BulkRateAccepted(sheet=sheet, row=n, note=None if make in MAKES.get(cat, []) else "new make",
                                                     summary=f"{cat} · {make} {model}{f' {variant}' if variant else ''} · {spec} · from {frm}"))
                elif sheet == "Add-on Rates":
                    for col in ADDON_REQUIRED:
                        if _blank(r.get(col)):
                            raise _Cell(col, f"{col} is required")
                    ins, note = _canon_insurer(r.get("Insurer"), names)
                    cat = _category(r, False)
                    typed = " ".join(str(r["Add-on Name"]).split())
                    known = await _addon_names() if "_an" not in unnamed else unnamed["_an"]
                    unnamed["_an"] = known
                    cover = next((c for c in known if c.lower() == typed.lower()), typed)  # "nil depreciation" → "Nil Depreciation"
                    if len(cover) < 2:
                        raise _Cell("Add-on Name", "Add-on Name is too short")
                    avail = str(r.get("Availability") or "available").strip().lower().replace(" ", "_").replace("-", "_")
                    if avail not in ("available", "not_available", "unknown"):
                        raise _Cell("Availability", "Availability must be available, not_available or unknown")
                    pct, flat, mx = _num(r, "% of IDV"), _num(r, "Flat Premium (Rs)"), _num(r, "Max Vehicle Age")
                    if pct is not None and flat is not None:
                        raise _Cell("Flat Premium (Rs)", "Give % of IDV or Flat Premium (Rs) — not both")
                    if pct is not None and not 0 <= pct <= 100:
                        raise _Cell("% of IDV", "% of IDV must be between 0 and 100")
                    if flat is not None and flat < 0:
                        raise _Cell("Flat Premium (Rs)", "Flat Premium cannot be negative")
                    if mx is not None and mx < 0:
                        raise _Cell("Max Vehicle Age", "Max Vehicle Age cannot be negative")
                    key = (ins, cat, cover.lower())
                    seen = unnamed.setdefault("_addon_keys", {})
                    if key in seen:
                        raise _Cell("Add-on Name", f"Duplicate of row {seen[key]} (same insurer, product and add-on)")
                    seen[key] = n
                    frm, to = _dates(r, True)
                    data = AddonRateRow(insurer=ins, product_type=cat, cover=cover, availability=avail, rate_percent_idv=pct, flat_amount=flat, max_age=mx).model_dump()
                    rows.append(MasterRow(kind="addon_rates", data=data, effective_from=frm, effective_to=to, active=_status(r), updated_by_name=user.full_name))
                    price = f"{pct:g}% of IDV" if pct is not None else f"₹{flat:g}" if flat is not None else "no rate"
                    new = None if cover in known else "new add-on name"
                    accepted.append(BulkRateAccepted(sheet=sheet, row=n, note="; ".join(x for x in (note, new) if x) or None,
                                                     summary=f"{ins} · {cat} · {cover} · {avail} · {price}{f' · max age {mx:g}' if mx is not None else ''} · from {frm}"))
                else:
                    for col in OD_REQUIRED:
                        if _blank(r.get(col)):
                            raise _Cell(col, f"{col} is required")
                    ins, note = _canon_insurer(r.get("Insurer"), names)
                    cat = _category(r, False)
                    prods = [] if str(r["Product Sub Categories"]).strip().lower() == "all" else _list(r["Product Sub Categories"])
                    bad = [p for p in prods if p not in sub[cat]]
                    if bad:
                        raise _Cell("Product Sub Categories", f'{", ".join(bad)} not mapped to {cat} in the Product Master')
                    ncb = str(r["NCB"]).strip().lower()
                    if ncb not in ("any", "with", "without"):
                        raise _Cell("NCB", "NCB must be any, with or without")
                    cover = str(r.get("Cover") or "any").strip().lower()
                    if cover not in ("any", "package", "saod", "satp"):
                        raise _Cell("Cover", "Cover must be any, package, saod or satp")
                    ages = _list(r.get("Vehicle Ages"))
                    if [a for a in ages if a not in AGE_BANDS]:
                        raise _Cell("Vehicle Ages", f"Vehicle Ages must be from: {', '.join(AGE_BANDS)}")
                    bts = _list(r.get("Business Types"))
                    if [b for b in bts if b not in BUSINESS_TYPES]:
                        raise _Cell("Business Types", f"Business Types must be from: {', '.join(BUSINESS_TYPES)}")
                    disc = _num(r, "Discount %", True)
                    if not 0 <= disc <= 95:
                        raise _Cell("Discount %", "Discount % must be between 0 and 95")
                    rng = {k: _num(r, c) for k, c in [("cc_min", "CC Min"), ("cc_max", "CC Max"), ("gvw_min", "GVW Min"), ("gvw_max", "GVW Max"),
                                                       ("seating_min", "Seating Min"), ("seating_max", "Seating Max")]}
                    for lo, hi, col in [("cc_min", "cc_max", "CC Max"), ("gvw_min", "gvw_max", "GVW Max"), ("seating_min", "seating_max", "Seating Max")]:
                        if rng[lo] is not None and rng[hi] is not None and rng[hi] < rng[lo]:
                            raise _Cell(col, f"{col} is below the minimum")
                    frm, to = _dates(r, True)
                    data = OdDiscountRow(insurer=ins, product_type=cat, name=str(r["Rule Name"]).strip(), products=prods, rtos=[x.upper().replace(" ", "") for x in _list(r.get("RTOs"))],
                                         ncb=ncb, cover=cover, makes=_list(r.get("Makes")), model=str(r["Model"]).strip() if not _blank(r.get("Model")) else None,
                                         fuel_types=_list(r.get("Fuel Types")), vehicle_ages=ages, business_types=bts, discount_percent=disc, source="Bulk upload",
                                         **rng).model_dump()
                    rows.append(MasterRow(kind="od_discounts", data=data, effective_from=frm, effective_to=to, active=_status(r), updated_by_name=user.full_name))
                    conds = [f"{k}: {', '.join(v) if isinstance(v, list) else v}" for k, v in [("Sub", prods or [ALL]), ("NCB", ncb), ("Cover", cover), ("RTO", data["rtos"]),
                                                                                              ("Make", data["makes"]), ("Model", data["model"]), ("Fuel", data["fuel_types"])] if v and v != "any"]
                    accepted.append(BulkRateAccepted(sheet=sheet, row=n, note=note, summary=f"{data['name']} · {ins} · {cat} · {disc:g}% · {' · '.join(conds)} · from {frm}"))
            except _Cell as e:
                errors.append(BulkRateError(sheet=sheet, row=n, column=e.column, error=str(e)))
            except ValueError as e:  # pydantic ValidationError
                msg = "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors()) if hasattr(e, "errors") else str(e)
                errors.append(BulkRateError(sheet=sheet, row=n, error=msg))
    if not errors and not accepted:
        raise HTTPException(status_code=400, detail="The workbook has no rate rows")
    res = BulkRateResult(accepted=accepted, errors=errors)
    if errors or not commit:
        return res
    for kind, q, frm in supers:  # a new PCV rate / loading version ends the older matching row the day before
        if kind != "rto_zones":
            q = {**q, "data.insurer": {"$in": [None, ""]} if q.get("data.insurer") is None else q["data.insurer"]}
        await _supersede_od(q, frm, kind)
    if rows:
        await db.calc_masters.insert_many([r.model_dump() for r in rows])
    changed = {"rate": unnamed["rate"]} if "rate" in unnamed and unnamed["rate"] != cur.unnamed_pa_per_lakh else {}
    if changed:  # global rule → new settings version (quotes keep the version they used)
        body = cur.model_dump(include=set(CalcSettings.model_fields))
        body["unnamed_pa_per_lakh"] = changed["rate"]
        await db.calc_settings.insert_one(SettingsDoc(**body, version=cur.version + 1, effective_from=today_iso(), updated_by_name=user.full_name).model_dump())
    for r in rows:
        res.imported[r.kind] = res.imported.get(r.kind, 0) + 1
    if changed:
        res.imported["unnamed_pa_global"] = len(changed)
    res.committed = True
    await _audit(user, "bulk_rates", file.filename or "upload", "bulk upload", ", ".join(f"{k}: {v}" for k, v in res.imported.items()) or "no changes")
    return res


# ---------- rate coverage (which insurer × product still lacks OD Discount / PA to Owner) ----------
@router.get("/rate-coverage", response_model=List[CoverageRow])
async def rate_coverage(_: User = Depends(admin_only)):
    from lib.calc_engine import restriction_hit
    m, cfg, t = await _masters_today(), await _insurer_cfg(), today_iso()
    out: List[CoverageRow] = []
    for ins in await _insurer_names():
        cells = []
        for p in CALC_PRODUCTS:
            if restriction_hit(cfg.get(ins), p, t):
                continue
            od = sum(1 for r in m.get("od_discounts", []) if same_family(r["data"]["insurer"], ins) and r["data"].get("product_type") in (None, "", p))
            pa = [r for r in m.get("pa_owner_rates", []) if same_family(r["data"]["insurer"], ins) and r["data"].get("product_type") in (None, "", "All", p)]
            best = max(pa, key=lambda r: (r["data"].get("product_type") not in (None, "", "All"), str(r.get("updated_at") or ""))) if pa else None
            cells.append(CoverageCell(product_type=p, od_rules=od, pa_owner=best["data"]["premium"] if best else None))
        if cells:
            out.append(CoverageRow(insurer=ins, cells=cells, missing=sum((c.od_rules == 0) + (c.pa_owner is None) for c in cells)))
    return out


@router.get("/rate-coverage/excel")
async def rate_coverage_excel(user: User = Depends(admin_only)):
    """Gaps only: one summary sheet + one sheet per insurer (to send to that insurer for rates)."""
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from lib.excel_safe import neutralise_formulas
    rows = await rate_coverage(user)
    head = ["Insurer", "Product Category", "Missing", "OD Discount rules in force", "PA to Owner premium (Rs)"]
    gaps = [(r.insurer, c.product_type, " + ".join(x for x, miss in [("OD Discount", c.od_rules == 0), ("PA to Owner", c.pa_owner is None)] if miss),
             c.od_rules, c.pa_owner) for r in rows for c in r.cells if c.od_rules == 0 or c.pa_owner is None]
    wb = Workbook()
    ws = wb.active
    ws.title = "All gaps"

    def fill(sheet, data):
        sheet.append(head)
        for c in sheet[1]:
            c.font, c.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="1D4ED8")
        for d in data:
            sheet.append(list(d))
        for col, w in zip("ABCDE", (30, 18, 26, 24, 24)):
            sheet.column_dimensions[col].width = w
        sheet.freeze_panes = "A2"

    fill(ws, gaps)
    ws.append([])
    ws.append([f"Generated {today_iso()} · {len(gaps)} gap(s) across {len({g[0] for g in gaps})} insurer(s) · restricted insurer / product pairs are not listed"])
    used: set = set()
    for ins in sorted({g[0] for g in gaps}):
        title = re.sub(r"[\[\]:*?/\\]", "", ins)[:28] or "Insurer"
        while title in used:
            title = title[:26] + str(len(used) % 10)
        used.add(title)
        fill(wb.create_sheet(title), [g for g in gaps if g[0] == ins])
    neutralise_formulas(wb)
    out = io.BytesIO()
    wb.save(out)
    return Response(out.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="Rate_Coverage_Gaps_{today_iso()}.xlsx"'})


@router.post("/masters/od_discounts/{id}/test", response_model=RuleTestOut)
async def test_od_rule(id: str, body: RuleTestIn, user: User = Depends(admin_only)):
    """Check one OD Discount rule against a sample vehicle with the same matcher a quote uses (read-only)."""
    from lib.calc_engine import ncb_check, vehicle_age
    from lib.commission import explain
    from datetime import date as _date
    row = await db.calc_masters.find_one({"id": id, "kind": "od_discounts"}, {"_id": 0})
    if not row:
        raise HTTPException(status_code=404, detail="OD Discount rule not found")
    v = body.vehicle
    _apply_product(v)
    ins = body.insurer or row["data"]["insurer"]
    age = vehicle_age(v, _date.fromisoformat(today_iso()))
    ncb, note, _ = ncb_check(v, await _settings(), age)
    c = _grid_ctx(v, ins, ncb, age)
    fails = [] if row["data"].get("product_type") in (None, "", v.product_type) else [f"Product Category is {v.product_type}, rule needs {row['data']['product_type']}"]
    if not same_family(row["data"]["insurer"], ins):
        fails.append(f"Insurer is {ins}, rule needs {row['data']['insurer']}")
    fails += explain({**row["data"], "valid_from": row.get("effective_from"), "valid_to": row.get("effective_to")}, c, {})
    if not row.get("active", True):
        fails.append("Rule is inactive")
    win = (await _ctx(user))["od_rule_of"](v, ins, ncb, age)
    return RuleTestOut(matched=not fails, failures=fails, discount_percent=row["data"].get("discount_percent"), ncb_percent=ncb, ncb_note=note, vehicle_age=round(age, 1),
                       product_code=v.product_code, policy_type=v.policy_type,
                       winning_rule=(win["data"].get("name") or f"{win['data'].get('discount_percent')}% rule") if win else None)


from models.calculator import NcbProof  # noqa: E402


@router.get("/ncb-proof", response_model=NcbProof)
async def ncb_proof(reg_no: str, previous_ncb: float = 0, previous_policy_expiry: Optional[str] = None, user: User = Depends(staff)):
    """Read-only: compare the entered Previous Year NCB with the latest uploaded Policy MIS policy for this registration number (user's own scope).
    Never changes the quote's NCB — it only flags discrepancies for review."""
    from lib.quote_match import _reg_rx
    from routers.policies import scope_filter
    reg = reg_norm(reg_no)
    if len(reg) < 6:
        return NcbProof(status="not_found", message="Enter the registration number to check the previous policy NCB")
    q = {"$and": [scope_filter(user), {"fields.vehicle_reg_no": {"$regex": _reg_rx(reg), "$options": "i"}, "is_deleted": {"$ne": True}, "status": {"$nin": ["duplicate", "failed"]}}]}
    pols = await db.policies.find(q, {"_id": 0, "id": 1, "fields.policy_number": 1, "fields.insurer": 1, "fields.end_date": 1, "fields.start_date": 1,
                                      "fields.ncb_percent": 1, "fields.cover_type": 1, "fields.fuel_type": 1}).to_list(50)
    if not pols:
        return NcbProof(status="not_found", message="No uploaded previous policy found in Policy MIS for this registration number — verify the NCB from the policy copy")
    p = max(pols, key=lambda d: (d["fields"].get("end_date") or d["fields"].get("start_date") or ""))
    f = p["fields"]
    base = dict(policy_id=p["id"], policy_number=f.get("policy_number"), insurer=f.get("insurer"), end_date=f.get("end_date"), policy_ncb=f.get("ncb_percent"), policy_fuel=f.get("fuel_type"))
    exp_mis = bool(previous_policy_expiry and f.get("end_date") and previous_policy_expiry[:10] != f["end_date"][:10])
    tail = f" Previous Policy Expiry entered {previous_policy_expiry[:10]} but the policy shows {f['end_date'][:10]}." if exp_mis else ""
    if f.get("cover_type") == "Liability Only" or f.get("ncb_percent") is None:
        why = "it is a Liability Only policy (no NCB)" if f.get("cover_type") == "Liability Only" else "its NCB % was not captured"
        return NcbProof(status="not_verifiable", message=f"Previous policy {f.get('policy_number') or ''} found but {why} — verify the NCB manually.{tail}", expiry_mismatch=exp_mis, **base)
    if abs(float(f["ncb_percent"]) - previous_ncb) < 0.01:
        return NcbProof(status="match", message=f"Previous NCB {previous_ncb:g}% matches the uploaded policy {f.get('policy_number') or ''}.{tail}", expiry_mismatch=exp_mis, **base)
    return NcbProof(status="mismatch", expiry_mismatch=exp_mis, **base,
                    message=f"NCB mismatch: entered {previous_ncb:g}% but the uploaded policy {f.get('policy_number') or ''} shows {float(f['ncb_percent']):g}% — verify before finalising.{tail}")


@router.get("/tariff-card.pdf")
async def tariff_card(user: User = Depends(require_roles("admin", "backoffice"))):
    """Printable one-page IRDAI TP rates + fixed kit values (generated on demand, never stored)."""
    from lib.calc_pdf import tariff_card_pdf
    from models.calculator import IRDA_KIT
    await _ensure_seed()
    rows = [r["data"] for r in (await _masters_today()).get("tp_rates", [])]
    seen, uniq = set(), []
    for d in rows:  # identical copies print once
        k = (d["product_type"], d.get("segment"), bool(d.get("electric")), d.get("label"), d.get("term_years"), d.get("premium"), d.get("per_passenger"))
        if k not in seen:
            seen.add(k)
            uniq.append(d)
    pdf = tariff_card_pdf(uniq, IRDA_KIT, today_iso())
    return Response(pdf, media_type="application/pdf", headers={"Content-Disposition": f'inline; filename="IRDAI-TP-Tariff-Card-{today_iso()}.pdf"'})


_GCV_COLS = {"insurer": "insurer", "state/rto": "rto_condition", "state": "rto_condition", "rto": "rto_condition", "gcv class": "gcv_class", "class": "gcv_class",
             "gvw min": "min_gvw", "gvw max": "max_gvw", "age min": "min_age", "age max": "max_age", "make": "makes", "ncb": "ncb", "hazardous": "hazardous",
             "dis %": "source_percent", "dis%": "source_percent", "remarks": "remarks", "source": "source"}


def _gcv_val(k: str, v):
    import math
    if v is None or (isinstance(v, float) and math.isnan(v)) or str(v).strip() == "":
        return None
    s = str(v).strip()
    if k in ("min_gvw", "max_gvw", "min_age", "max_age"):
        return float(s.replace(",", ""))
    if k in ("rto_condition", "makes"):
        return [t.strip() for t in s.replace(";", ",").split(",") if t.strip()]
    if k == "gcv_class":
        return s.upper()
    if k in ("ncb", "hazardous"):
        return s.lower()
    return s


@router.post("/gcv-rules/import")
async def gcv_rules_import(file: UploadFile = File(...), commit: bool = False, user: User = Depends(admin_only)):
    """Insurer GCV worksheet → gcv_insurer_rules master rows. Preview first; commit only when every row is valid. Values kept verbatim."""
    import io as _io
    import pandas as pd
    from lib.gcv_rules import review
    raw = await file.read()
    df = pd.read_csv(_io.BytesIO(raw), dtype=str) if (file.filename or "").lower().endswith(".csv") else pd.read_excel(_io.BytesIO(raw), dtype=str)
    cols = {c: _GCV_COLS.get(str(c).strip().lower()) for c in df.columns}
    if "insurer" not in cols.values() or "min_gvw" not in cols.values():
        raise HTTPException(status_code=400, detail="Sheet needs at least 'Insurer' and 'GVW Min' columns")
    out, rows = [], []
    for i, rec in enumerate(df.to_dict("records"), start=2):
        data = {cols[c]: _gcv_val(cols[c], v) for c, v in rec.items() if cols.get(c)}
        data = {k: v for k, v in data.items() if v is not None}
        try:
            row = GcvInsurerRuleRow(**data).model_dump()
            out.append({"row": i, "data": row, "error": None})
            rows.append(row)
        except Exception as e:  # noqa: BLE001 — row-level validation message for the admin
            out.append({"row": i, "data": data, "error": str(e).split("\n")[-1][:160]})
    flags = review([{"id": f"row-{o['row']}", "data": o["data"]} for o in out if not o["error"]])
    inserted = 0
    if commit:
        if any(o["error"] for o in out):
            raise HTTPException(status_code=400, detail="Fix the rows with errors before importing")
        docs = [MasterRow(kind="gcv_insurer_rules", data=r, effective_from=today_iso(), updated_by_name=user.full_name).model_dump() for r in rows]
        if docs:
            await db.calc_masters.insert_many(docs)
        inserted = len(docs)
    return {"rows": out, "inserted": inserted, "flags": flags}


@router.get("/gcv-rules/review")
async def gcv_rules_review(_: User = Depends(admin_only)):
    from lib.gcv_rules import review
    return review((await _masters_today()).get("gcv_insurer_rules", []))
