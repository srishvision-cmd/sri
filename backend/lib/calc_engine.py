"""Motor premium calculation (decimal-safe) + India Motor Tariff / TP rate defaults used to seed the calculator masters."""
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Dict, List, Optional

from lib.insurer_names import same_family
from models.calculator import ADDON_COVERS, Breakdown, CalcSettings, InsurerInputs, InsurerQuote, VehicleDetails

RESTRICTED_MSG = "This insurance company is currently restricted. Please select another company."
D = Decimal


def _m(v) -> Decimal:
    return D(str(v or 0)).quantize(D("1"), rounding=ROUND_HALF_UP)


def _f(v: Decimal) -> float:
    return float(v)


# ---------- tariff defaults (seeded once into calc_masters; Admin edits them there) ----------
def _bands(product, zones, cc_bands, age_bands, rates, segment=None):
    rows = []
    for z, table in zip(zones, rates):
        for ai, (a0, a1) in enumerate(age_bands):
            for ci, (c0, c1) in enumerate(cc_bands):
                rows.append({"product_type": product, "zone": z, "segment": segment, "min_cc": c0, "max_cc": c1, "min_age": a0, "max_age": a1,
                             "rate_percent": table[ai][ci] if isinstance(table[ai], list) else table[ai]})
    return rows


AGE3 = [(0, 5), (5, 10), (10, 99)]
AGE_CV = [(0, 5), (5, 7), (7, 99)]
OD_DEFAULTS = (
    _bands("Private Car", ["A", "B"], [(0, 1000), (1000, 1500), (1500, 999999)], AGE3,
           [[[3.127, 3.283, 3.440], [3.283, 3.447, 3.612], [3.362, 3.529, 3.698]], [[3.039, 3.191, 3.343], [3.191, 3.351, 3.510], [3.267, 3.430, 3.594]]])
    + _bands("Two Wheeler", ["A", "B"], [(0, 150), (150, 350), (350, 999999)], AGE3,
             [[[1.708, 1.793, 1.879], [1.793, 1.883, 1.973], [1.836, 1.928, 2.020]], [[1.676, 1.760, 1.844], [1.760, 1.848, 1.936], [1.802, 1.892, 1.982]]])
    + _bands("GCV", ["A", "B", "C"], [(0, 999999)], [(0, 7), (7, 99)], [[1.751, 1.839], [1.743, 1.830], [1.726, 1.812]], "Public")
    + _bands("GCV", ["A", "B", "C"], [(0, 999999)], [(0, 7), (7, 99)], [[1.226, 1.287], [1.220, 1.281], [1.208, 1.268]], "Private")
    + _bands("PCV", ["A", "B", "C"], [(0, 999999)], AGE_CV, [[3.284, 3.366, 3.448], [3.351, 3.435, 3.519], [3.191, 3.271, 3.351]], "Taxi")
    + _bands("PCV", ["A", "B", "C"], [(0, 999999)], AGE_CV, [[3.612, 3.703, 3.793], [3.447, 3.534, 3.519], [3.343, 3.510, 3.686]], "Bus")
    + _bands("PCV", ["A", "B", "C"], [(0, 999999)], AGE_CV, [[3.612, 3.703, 3.793], [3.447, 3.534, 3.519], [3.343, 3.510, 3.686]], "School Bus")
    + _bands("PCV", ["A", "B", "C"], [(0, 999999)], AGE_CV, [[1.785, 1.830, 1.874], [1.777, 1.821, 1.866], [1.759, 1.803, 1.847]], "3W")
    + _bands("Misc D", ["A", "B", "C"], [(0, 999999)], AGE_CV, [[1.208, 1.238, 1.268], [1.202, 1.232, 1.262], [1.190, 1.220, 1.250]])
)


def _tp(product, label, premium, electric=False, cc=(0, 999999), gvw=(0, 9999999), seats=(0, 999), per=0, segment=None, years=1):
    return {"product_type": product, "label": label, "segment": segment, "electric": electric, "min_cc": cc[0], "max_cc": cc[1], "min_gvw": gvw[0], "max_gvw": gvw[1],
            "min_seats": seats[0], "max_seats": seats[1], "premium": premium, "per_passenger": per, "term_years": years}


TP_DEFAULTS = [
    _tp("Private Car", "≤1000 CC", 2094, cc=(0, 1000)), _tp("Private Car", "1000–1500 CC", 3416, cc=(1000, 1500)), _tp("Private Car", ">1500 CC", 7897, cc=(1500, 999999)),
    _tp("Private Car", "EV ≤30 kW", 1780, True, (0, 30)), _tp("Private Car", "EV 30–65 kW", 2904, True, (30, 65)), _tp("Private Car", "EV >65 kW", 6712, True, (65, 999999)),
    _tp("Two Wheeler", "≤75 CC", 538, cc=(0, 75)), _tp("Two Wheeler", "75–150 CC", 714, cc=(75, 150)), _tp("Two Wheeler", "150–350 CC", 1366, cc=(150, 350)),
    _tp("Two Wheeler", ">350 CC", 2804, cc=(350, 999999)), _tp("Two Wheeler", "EV ≤3 kW", 457, True, (0, 3)), _tp("Two Wheeler", "EV 3–7 kW", 607, True, (3, 7)),
    _tp("Two Wheeler", "EV 7–16 kW", 1161, True, (7, 16)), _tp("Two Wheeler", "EV >16 kW", 2383, True, (16, 999999)),
    _tp("GCV", "GVW ≤7500", 16049, gvw=(0, 7500)), _tp("GCV", "GVW 7500–12000", 27186, gvw=(7500, 12000)), _tp("GCV", "GVW 12000–20000", 35313, gvw=(12000, 20000)),
    _tp("GCV", "GVW 20000–40000", 43950, gvw=(20000, 40000)), _tp("GCV", "GVW >40000", 44242, gvw=(40000, 9999999)),
    _tp("GCV", "EV GVW ≤7500", 13642, True, gvw=(0, 7500)), _tp("GCV", "EV GVW 7500–12000", 23108, True, gvw=(7500, 12000)),
    _tp("GCV", "EV GVW 12000–20000", 30016, True, gvw=(12000, 20000)), _tp("GCV", "EV GVW 20000–40000", 37357, True, gvw=(20000, 40000)),
    _tp("GCV", "EV GVW >40000", 37606, True, gvw=(40000, 9999999)),
    _tp("PCV", "Taxi ≤1000 CC", 6040, cc=(0, 1000), per=1162, segment="Taxi"), _tp("PCV", "Taxi 1000–1500 CC", 7940, cc=(1000, 1500), per=978, segment="Taxi"),
    _tp("PCV", "Taxi >1500 CC", 10523, cc=(1500, 999999), per=1117, segment="Taxi"),
    _tp("PCV", "3W ≤6 passengers", 2539, seats=(0, 6), per=1214, segment="3W"), _tp("PCV", "3W 7–17 passengers", 6763, seats=(7, 17), per=1349, segment="3W"),
    _tp("PCV", "School bus", 12192, per=745, segment="School Bus"), _tp("PCV", "Bus (other than school)", 14343, per=877, segment="Bus"),
    _tp("Misc D", "Misc / special type", 7267),
]

# Electric passenger-carrying TP (IRDAI): C1a 4-wheeled hire/reward ≤ 6 passengers by battery kW; C1b e-rickshaw is the 3W seed (W3_TP).
# Seeded once into tp_rates (Calculator Masters → TP Rates, effective-dated, admin-editable) — never read from here at quote time.
# Goods-carrying 3-wheelers (IRDAI TP, in force from 1 Jun 2022): one rate per carrier type, not GVW-rated — one GVW band (up to 3,500 kg) so the band picker works.
GCV_3W_TP = [_tp("GCV", f"{'E-cart' if e else '3W goods'} up to 3500 kg ({c})", p, e, gvw=(0, 3500), segment=f"3W {c}")
             for c, e, p in [("Public", False, 4492), ("Private", False, 3922), ("Public", True, 3139), ("Private", True, 2722)]]

EV_TAXI_TP = [_tp("PCV", "EV Taxi ≤30 kW", 5134, True, (0, 30), seats=(0, 6), per=988, segment="Taxi"),
              _tp("PCV", "EV Taxi 30–65 kW", 6749, True, (30, 65), seats=(0, 6), per=831, segment="Taxi"),
              _tp("PCV", "EV Taxi >65 kW", 8945, True, (65, 999999), seats=(0, 6), per=949, segment="Taxi")]
# Electric buses (IRDAI, supplied rate sheet): educational institution bus / commercial bus (staff / public transport) — any seating
EV_BUS_TP = [_tp("PCV", "EV Educational institution bus", 11670, True, per=713, segment="School Bus"),
             _tp("PCV", "EV Commercial bus (staff / public)", 12192, True, per=745, segment="Bus")]
EV_BUS_OLD_LABELS = ["EV School / educational bus", "EV Bus 7–17 passengers", "EV Bus >17 passengers"]  # superseded seed rows

# long-term (bundled) TP — same IRDAI schedule as the 1-year rows above; seeded once, editable in Calculator Masters → TP Rates
TP_LONG_TERM_DEFAULTS = [
    _tp("Private Car", "3-yr ≤1000 CC", 6521, cc=(0, 1000), years=3), _tp("Private Car", "3-yr 1000–1500 CC", 10640, cc=(1000, 1500), years=3),
    _tp("Private Car", "3-yr >1500 CC", 24596, cc=(1500, 999999), years=3), _tp("Private Car", "3-yr EV ≤30 kW", 5543, True, (0, 30), years=3),
    _tp("Private Car", "3-yr EV 30–65 kW", 9044, True, (30, 65), years=3), _tp("Private Car", "3-yr EV >65 kW", 20907, True, (65, 999999), years=3),
    _tp("Two Wheeler", "5-yr ≤75 CC", 2901, cc=(0, 75), years=5), _tp("Two Wheeler", "5-yr 75–150 CC", 3851, cc=(75, 150), years=5),
    _tp("Two Wheeler", "5-yr 150–350 CC", 7365, cc=(150, 350), years=5), _tp("Two Wheeler", "5-yr >350 CC", 15117, cc=(350, 999999), years=5),
    _tp("Two Wheeler", "5-yr EV ≤3 kW", 2466, True, (0, 3), years=5), _tp("Two Wheeler", "5-yr EV 3–7 kW", 3273, True, (3, 7), years=5),
    _tp("Two Wheeler", "5-yr EV 7–16 kW", 6260, True, (7, 16), years=5), _tp("Two Wheeler", "5-yr EV >16 kW", 12849, True, (16, 999999), years=5),
]


def terms_of(v: VehicleDetails) -> tuple:
    """(OD years, TP years) from the Product Sub Category: '… 1+3 (Bundle)' → (1, 3), '… 3+3 (Long Term)' → (3, 3), '… 1+5' → (1, 5)."""
    import re
    m = re.search(r"(\d)\s*\+\s*(\d)", v.product_code or "")
    return (int(m.group(1)), int(m.group(2))) if m else (1, 1)


# ---------- matching helpers ----------
def _within(v: Optional[float], lo: float, hi: float) -> bool:
    """lo < v <= hi ("not exceeding hi"); an unknown value only matches an open band."""
    if v is None:
        return lo <= 0 and hi >= 999999
    return (lo < v or (lo == 0 and v == 0)) and v <= hi


def vehicle_age(v: VehicleDetails, today: date) -> float:
    if v.registration_date:
        try:
            rd = date.fromisoformat(v.registration_date[:10])
            if today <= rd:
                return 0
            # calendar age: the registration anniversary counts as a full year (exactly 5 yrs → 5.0, not 4.999)
            y = today.year - rd.year - ((today.month, today.day) < (rd.month, rd.day))
            def _ann(n: int) -> date:
                try:
                    return rd.replace(year=rd.year + n)
                except ValueError:  # 29 Feb
                    return rd.replace(year=rd.year + n, day=28)
            last, nxt = _ann(y), _ann(y + 1)
            return y + (today - last).days / max((nxt - last).days, 1)
        except ValueError:
            pass
    return max(today.year - v.manufacture_year, 0) if v.manufacture_year else 0


def passengers_of(v: VehicleDetails) -> int:
    """PCV TP is charged on passengers EXCLUDING the driver: RC seating 5 (4+1) → 4 passengers."""
    return max((v.seating or 0) - 1, 0) if v.product_type == "PCV" else (v.seating or 0)


def is_gcv_3w(v: VehicleDetails) -> bool:
    return v.product_type == "GCV" and "3W" in (v.product_code or "")


def is_3w_auto(v: VehicleDetails) -> bool:
    return v.product_type == "PCV" and getattr(v, "pcv_kind", None) == "3W"


def kit_fuel(v: VehicleDetails) -> bool:
    return (v.fuel or "").strip().upper() in ("CNG", "LPG")


def kit_applies(v: VehicleDetails) -> bool:
    """Non-electric PCV 3W Auto on CNG / LPG with the kit declared → kit OD + compulsory kit TP liability."""
    return is_3w_auto(v) and not v.electric and v.cng_kit and kit_fuel(v)


def kit_ext_product(v: VehicleDetails) -> bool:
    """Private Car, PCV Taxi and GCV Truck (4W) — CNG/LPG kit rules separate from PCV 3W Auto (which stays as is)."""
    return v.product_type == "Private Car" or (v.product_type == "PCV" and getattr(v, "pcv_kind", None) == "Taxi") or (v.product_type == "GCV" and not is_gcv_3w(v))


def kit_ext_applies(v: VehicleDetails) -> bool:
    """CNG/LPG fuel OR a fitted CNG/LPG kit (e.g. petrol + CNG) → compulsory kit TP liability + kit OD."""
    return kit_ext_product(v) and not v.electric and (kit_fuel(v) or v.cng_kit)


def rto_of(v: VehicleDetails) -> str:
    raw = (v.rto_code or v.reg_no or "").upper().replace(" ", "").replace("-", "")
    return raw[:4] if len(raw) >= 4 and raw[2:4].isdigit() else raw[:2]


def rto_product(v: VehicleDetails) -> str:
    """Product key of the RTO Zone Master (each product keeps its own RTO → zone mapping)."""
    if is_gcv_3w(v):
        return "GCV 3W"
    if v.product_type == "Misc D" and "tractor" in (v.product_code or "").lower():
        return "Tractor"
    return v.product_type


def master_zone(v: VehicleDetails, rows: List[dict]) -> tuple:
    """(zone, row, uses_master). uses_master=False when the product has no RTO Zone Master rows yet (older zone rules apply)."""
    pk = rto_product(v)
    if v.product_type == "PCV" and getattr(v, "pcv_kind", None) != "3W" and passengers_of(v) <= 6:  # PCV up to 6 passengers (taxis) keeps its own metro A / B rule; 3W Auto uses the master
        return None, None, False
    mine = [r for r in rows if pk in (r["data"].get("products") or [])]
    if not mine:
        return None, None, False
    code = rto_of(v)
    hit = next((r for r in mine if r["data"]["rto_code"] == code), None) or next((r for r in mine if r["data"]["rto_code"] == code[:2] and len(r["data"]["rto_code"]) == 2), None)
    return (hit["data"]["zone"] if hit else None), hit, True


def pcv_large(v: VehicleDetails) -> bool:
    return v.product_type == "PCV" and passengers_of(v) > 6


def zone_of(v: VehicleDetails, s: CalcSettings) -> str:
    """RTO-wise geographical zone from the zone lists in the rules master (no city names here).
    PCV > 6 passengers: A / B (State Capitals) / C; everything else: A (metros) / B."""
    if v.zone:
        return v.zone
    r = rto_of(v)
    if pcv_large(v):
        return "A" if any(r.startswith(z) for z in s.pcv_large_zone_a_rtos) else "B" if any(r.startswith(z) for z in s.pcv_large_zone_b_rtos) else "C"
    return "A" if any(r.startswith(z) for z in s.zone_a_rtos) else "B"


def _pax_ok(d: dict, v: VehicleDetails) -> bool:
    lo, hi = d.get("min_passengers") or 0, d.get("max_passengers") or 9999
    return (lo == 0 and hi >= 9999) or lo < passengers_of(v) <= hi


PCV_AGE_SLABS = [(0, 5, "Less than 5 years"), (5, 7.001, "5–7 years"), (7.001, 99, "Above 7 years")]  # exactly 7 yrs (the anniversary day) stays in 5–7
PCV_PAX_SLABS = [(0, 18, "Up to 18"), (18, 36, "Above 18–36"), (36, 60, "Above 36–60"), (60, 9999, "Above 60")]


def slab_label(lo: float, hi: float, slabs: list) -> str:
    return next((l for a, b, l in slabs if abs(a - lo) < 0.01 and abs(b - hi) < 0.01), f"{lo:g}–{hi:g}")


def segment_of(v: VehicleDetails) -> Optional[str]:
    return v.gcv_carrier if v.product_type == "GCV" else v.pcv_kind if v.product_type == "PCV" else v.misc_class if v.product_type == "Misc D" else None


def _seg_ok(row: dict, v: VehicleDetails) -> bool:
    seg = row.get("segment") or ""
    if v.product_type == "GCV" and seg.startswith("3W") != is_gcv_3w(v):  # 3-wheeler goods carriers have their own TP rows ("3W" / "3W Public")
        return False
    if seg.startswith("3W") and v.product_type == "GCV":
        return seg in ("3W", f"3W {v.gcv_carrier}")
    return not seg or seg == segment_of(v)


def _od_cc(v: VehicleDetails) -> Optional[float]:
    """OD tariff bands are in CC. An electric Private Car carries kW in v.cc, so map its battery band to the
    equivalent CC band (≤30 kW → ≤1000 CC, 30–65 kW → 1000–1500 CC, >65 kW → >1500 CC) — same for every insurer."""
    if v.product_type == "Private Car" and v.electric and v.cc is not None:
        return 1000 if v.cc <= 30 else 1500 if v.cc <= 65 else 1501
    return v.cc


def od_rate_row(rows: List[dict], v: VehicleDetails, zone: str, age: float, years: int = 1, insurer: Optional[str] = None) -> Optional[dict]:
    """1-year tariff rows by default. Long-term (years > 1) only from an approved row configured for that exact OD term
    (and, when the row names an insurer, that insurer) — never derived from the annual rate."""
    cand = [r for r in rows if int(r["data"].get("term_years") or 1) == years
            and (years == 1 or not r["data"].get("insurer") or (insurer and same_family(r["data"]["insurer"], insurer)))]
    cand.sort(key=lambda r: not r["data"].get("insurer"))  # insurer-specific long-term row beats an all-insurer one
    cc = _od_cc(v)
    own_c = pcv_large(v) or v.product_type == "Misc D" or is_3w_auto(v)
    for z in ([zone, "B"] if zone == "C" and not own_c else [zone]):  # large PCV / MISC-D / 3W Auto have their own Zone C rates — never borrowed from B
        for r in cand:
            d = r["data"]
            if d["product_type"] == v.product_type and d["zone"] == z and _seg_ok(d, v) and _within(cc, d["min_cc"], d["max_cc"]) and _pax_ok(d, v) \
                    and (d.get("gcv_3w") is None or v.product_type != "GCV" or d["gcv_3w"] == is_gcv_3w(v)) \
                    and (d.get("electric") is None or bool(d["electric"]) == v.electric) \
                    and d["min_age"] <= age < d["max_age"] and _within(v.gvw, d.get("min_gvw", 0), d.get("max_gvw", 9999999)):
                return r
    return None


def tp_rate_row(rows: List[dict], v: VehicleDetails, years: int = 1) -> Optional[dict]:
    seats = passengers_of(v)
    hits = [r for r in rows if (d := r["data"])["product_type"] == v.product_type and int(d.get("term_years") or 1) == years and bool(d.get("electric")) == v.electric
            and _seg_ok(d, v) and _within(v.cc, d["min_cc"], d["max_cc"]) and _within(v.gvw, d["min_gvw"], d["max_gvw"]) and d["min_seats"] <= seats <= d["max_seats"]]
    return max(hits, key=lambda r: bool(r["data"].get("segment"))) if hits else None  # a segment-specific row beats a generic one


NCB_RETAINED = "Previous NCB retained, subject to insurer eligibility."
NCB_LAPSED = "Previous NCB has lapsed because renewal is beyond 90 days. Eligible NCB: 0%."
NCB_CLAIM = "NCB is not applicable because a claim was made during the previous policy year."
INSPECTION_NOTE = "Previous policy has expired — the insurer may require a vehicle inspection before the policy is issued."


def renewal_gap(v: VehicleDetails, today: Optional[date] = None) -> Optional[dict]:
    """Calendar days from the previous policy expiry to the proposed policy start (blank start = today). None when no expiry is entered.
    Day 1–90 after expiry = within the grace period; day 91+ = lapsed. The gap days are NOT insured."""
    if not v.previous_policy_expiry:
        if getattr(v, "policy_expired", None):  # Yes/No only (no dates): break-in; "more than 90 days?" decides the NCB lapse
            return {"previous_expiry": None, "policy_start": None, "days": None, "expired": True, "within_90": not getattr(v, "expired_over_90", None), "uninsured_days": None}
        return None
    try:
        exp = date.fromisoformat(v.previous_policy_expiry[:10])
        start = date.fromisoformat(v.policy_start[:10]) if v.policy_start else (today or date.today())
    except ValueError:
        return None
    days = (start - exp).days
    return {"previous_expiry": exp.isoformat(), "policy_start": start.isoformat(), "days": days, "expired": days > 0, "within_90": days <= 90,
            "uninsured_days": max(days - 1, 0)}  # expiry day is covered; the days between expiry and the new start are not


def ncb_check(v: VehicleDetails, s: CalcSettings, age: float, today: Optional[date] = None) -> tuple:
    """(eligible NCB %, note, needs_review). Claim in the previous year → 0% (overrides everything); renewal more than 90 days after
    expiry → 0% (lapsed); otherwise (on time, or within 90 days of expiry) → next slab."""
    slabs = sorted(s.ncb_slabs)
    if v.policy_type == "SATP":
        return 0, "NCB applies to OD only", False
    # The selected Vehicle Type is the source of truth: New Vehicle → no NCB to earn; Registered Vehicle → the NCB rules below,
    # never "new" because of a young registration date or a blank previous-policy expiry.
    status = getattr(v, "vehicle_status", None)
    if status == "New":
        return 0, "New vehicle — no NCB", False
    if v.previous_ncb not in slabs:
        return 0, f"Previous NCB {v.previous_ncb:g}% is not an approved slab ({', '.join(f'{x:g}' for x in slabs)}) — review", True
    # Vehicle age is NOT an NCB reason: a valid previous-policy NCB progresses even when the vehicle is under 1 year old.
    # Legacy quotes without a Vehicle Type only: under 1 year, 0% previous NCB, no previous policy entered → treated as new.
    if status is None and age < 1 and not v.previous_ncb and not v.previous_policy_expiry and getattr(v, "policy_expired", None) is None:
        return 0, "New vehicle — no NCB", False
    if v.claim_last_year:
        return 0, NCB_CLAIM, False
    if v.name_transfer:
        return 0, "Name transferred within 12 months — previous owner's NCB is not carried", False
    gap = renewal_gap(v, today)
    if gap and not gap["within_90"]:
        return 0, NCB_LAPSED, False
    nxt = [x for x in slabs if x > v.previous_ncb]
    nxt_pct = nxt[0] if nxt else slabs[-1]
    if gap and gap["expired"]:  # renewed within 90 days of expiry → same progression as an on-time renewal
        return nxt_pct, NCB_RETAINED, False
    return nxt_pct, f"Previous {v.previous_ncb:g}% → next slab", False


def applicable_ncb(v: VehicleDetails, s: CalcSettings, age: float) -> float:
    return ncb_check(v, s, age)[0]


def imt23_block(v: VehicleDetails) -> Optional[str]:
    if v.product_type in ("Two Wheeler", "Private Car"):
        return f"not offered for {v.product_type}"
    if v.product_type == "PCV" and v.pcv_kind == "Taxi":
        return "not offered for PCV Taxi"
    if v.product_type == "PCV" and v.pcv_kind != "3W" and (v.seating or 0) <= 7:  # 3W Auto is a commercial 3-wheeler — IMT 23 offered (insurer master may still mark it not available)
        return "PCV up to 7 seats (6+1)"
    return None


def restriction_hit(cfg: Optional[dict], product: str, today: str) -> Optional[str]:
    """Restricted insurer (globally or for this product) from its effective date → reason; None = may be quoted."""
    if not cfg or cfg.get("status") != "restricted" or not cfg.get("restriction"):
        return None
    r = cfg["restriction"]
    if r.get("effective_from") and r["effective_from"] > today:
        return None
    if r.get("scope") == "product" and product not in (r.get("product_types") or []):
        return None
    return f"{RESTRICTED_MSG} Reason: {r.get('reason')}"


def decline_hit(rows: List[dict], v: VehicleDetails, insurer: str) -> Optional[dict]:
    rto = rto_of(v)
    for r in rows:
        d = r["data"]
        code = d["rto_code"].upper().replace("-", "").replace(" ", "")
        if d.get("approval") == "approved" and rto and (rto == code or rto.startswith(code)) and d["product_type"] == v.product_type \
                and (not d.get("policy_type") or d["policy_type"] == v.policy_type) and same_family(d["insurer"], insurer):
            return r
    return None


def _pick(rows: List[dict], insurer: str, v: VehicleDetails, optional_insurer: bool = False) -> Optional[dict]:
    """Company-wise master row for this insurer + product (insurer-specific beats an all-insurer row; segment-specific beats blank)."""
    cands = [r for r in rows if r["data"].get("product_type") in (None, "", "All", v.product_type) and (not r["data"].get("segment") or r["data"]["segment"] == segment_of(v))
             and ((r["data"].get("insurer") and same_family(r["data"]["insurer"], insurer)) or (optional_insurer and not r["data"].get("insurer")))]
    return max(cands, key=lambda r: (bool(r["data"].get("insurer")), r["data"].get("product_type") not in (None, "", "All"), bool(r["data"].get("segment")),
                                     str(r.get("updated_at") or ""))) if cands else None


def compute(v: VehicleDetails, inp: InsurerInputs, ctx: dict) -> InsurerQuote:
    """ctx: settings (CalcSettings), settings_version, masters {kind: [rows effective today]}, insurer_cfg {name: doc}, today (date),
    can_override (bool)."""
    s: CalcSettings = ctx["settings"]
    m: Dict[str, List[dict]] = ctx["masters"]
    today: date = ctx["today"]
    q = InsurerQuote(insurer=inp.insurer, inputs=inp)
    reasons: List[str] = []
    age = vehicle_age(v, today)
    if v.product_type == "GCV" and v.policy_start:  # GCV rating basis: age at policy inception
        try:
            age = vehicle_age(v, date.fromisoformat(v.policy_start[:10]))
        except ValueError:
            pass
    zone = zone_of(v, s)
    zsrc: dict = {"source": "manual" if v.zone else "zone rules (GST / PA / TPPD Rules)"}
    if not v.zone:
        mz, mrow, uses = master_zone(v, m.get("rto_zones", []))
        if uses:
            zone = mz or "REVIEW_REQUIRED"
            zsrc = {"source": "RTO Zone Master", "product": rto_product(v), "rto": rto_of(v)}
            if mrow:
                zsrc.update(id=mrow["id"], version=mrow.get("version"), city=mrow["data"].get("city") or mrow["data"].get("rto_name"))
    applied: dict = {"settings_version": ctx.get("settings_version"), "zone": zone, "zone_source": zsrc, "vehicle_age": age}

    # availability: stored per insurer quote, else the add-on master; never inferred from a premium
    ins_addons = [r for r in m.get("addon_rates", []) if same_family(r["data"]["insurer"], inp.insurer) and r["data"]["product_type"] == v.product_type]
    custom = sorted({r["data"]["cover"] for r in ins_addons if r["data"]["cover"] not in ADDON_COVERS and r["data"]["cover"] != "IMT 23"})
    for cover in ADDON_COVERS + custom:  # custom add-on names added by Admin in Add-on Rates are quoted like the built-in ones
        master = next((r["data"]["availability"] for r in ins_addons if r["data"]["cover"] == cover), None)
        q.availability[cover] = inp.addon_availability.get(cover) or master or "unknown"

    hit = restriction_hit(ctx["insurer_cfg"].get(inp.insurer), v.product_type, today.isoformat())
    if hit:
        q.status, q.reasons, q.applied = "restricted", [hit], applied
        return q
    dec = ctx["decline_of"](v, inp.insurer) if ctx.get("decline_of") else None  # Commission Grid declined / excluded list
    if dec:
        if inp.override_decline and ctx.get("can_override") and (inp.override_reason or "").strip():
            reasons.append(f"DECLINED RTO overridden by authorised user: {inp.override_reason}")
            applied["decline_overridden"] = dec["id"]
        else:
            q.status, q.reasons, q.applied = "declined", [f"DECLINED / EXCLUDED — {dec['text']}"], {**applied, "decline": dec["id"]}
            return q
    elig: List[str] = []
    for r in m.get("eligibility", []):
        d = r["data"]
        if d["product_type"] != v.product_type or (d.get("insurer") and not same_family(d["insurer"], inp.insurer)):
            continue
        if d.get("max_age") is not None and age > d["max_age"]:
            elig.append(f"Vehicle age {age:g} yrs above the {d['max_age']:g} yrs limit")
        if d.get("max_cc") is not None and (v.cc or 0) > d["max_cc"] or d.get("min_cc") is not None and (v.cc or 0) < d["min_cc"]:
            elig.append("CC / kW outside the insurer's accepted range")
        if d.get("max_gvw") is not None and (v.gvw or 0) > d["max_gvw"]:
            elig.append(f"GVW above {d['max_gvw']:g} kg")
    if elig:
        q.status, q.reasons, q.applied = "ineligible", elig, applied
        return q

    b = Breakdown()
    incomplete: List[str] = []
    if zone == "REVIEW_REQUIRED":
        incomplete.append(f"REVIEW_REQUIRED — RTO {rto_of(v) or '?'} has no {rto_product(v)} zone in the RTO Zone Master; add the mapping (or pick the zone) — the zone is never guessed")
    if zone == "C" and v.product_type in ("Private Car", "Two Wheeler"):
        incomplete.append(f"Zone C is not applicable to {v.product_type} — only Zone A or B (check the zone selected / RTO Zone Master)")
    has_od = v.policy_type != "SATP"
    has_tp = v.policy_type != "SAOD"
    od_years, tp_years = terms_of(v)
    applied["term"] = {"od_years": od_years, "tp_years": tp_years}
    idv = D(str(v.idv or 0))
    if v.cc is None and (v.product_type in ("Private Car", "Two Wheeler") or (v.product_type == "PCV" and v.pcv_kind == "Taxi")):
        incomplete.append("Enter CC / kW")
    if v.product_type == "GCV" and v.gvw is None:
        incomplete.append("Select the GVW band")
    if not v.manufacture_year and not v.registration_date:
        incomplete.append("Enter the Registration Date or Manufacturing Year")
    if v.product_type == "Misc D" and not v.misc_class:
        incomplete.append("Select the vehicle classification: Tractor / Other Than Tractor")
    if v.product_type == "PCV" and not v.seating:
        incomplete.append("Enter the seating capacity as per RC (including driver)")
    if is_3w_auto(v) and v.electric and v.cng_kit:
        reasons.append("CNG/LPG kit is not applicable to an electric 3W / E-Rickshaw — ignored")
    elif is_3w_auto(v) and kit_fuel(v) and not v.cng_kit:
        incomplete.append(f"Fuel is {v.fuel} but CNG/LPG Kit = No — please verify the kit (CNG/LPG kit OD and the compulsory kit TP liability depend on it)")
    elif is_3w_auto(v) and v.cng_kit and not kit_fuel(v):
        incomplete.append(f"CNG/LPG Kit = Yes but fuel is {v.fuel or 'not selected'} — select CNG or LPG as the fuel")
    elif kit_applies(v) and not v.kit_type:
        incomplete.append("Select the CNG/LPG kit type — Internal (factory-fitted) or External (retrofitted)")
    elif kit_ext_product(v) and not v.electric and v.cng_kit and not v.kit_type:
        incomplete.append("Select the CNG/LPG kit type — Internal (factory-fitted) or External (retrofitted)")
    elif kit_ext_product(v) and not v.electric and v.cng_kit and v.kit_type == "External" and not v.kit_idv:
        incomplete.append("Enter the External CNG/LPG kit IDV / declared value")
    elif kit_ext_product(v) and not v.electric and kit_fuel(v) and not v.cng_kit:  # warning only — the ₹60 kit TP liability still applies to CNG/LPG fuel
        reasons.append(f"Fuel is {v.fuel} but CNG/LPG Kit = No — please verify (the compulsory ₹{s.kit_tp_liability:g} kit TP liability applies to CNG/LPG).")
    if has_od:
        if not v.idv:
            incomplete.append("Enter IDV")
        row = od_rate_row(m.get("od_rates", []), v, zone, age, od_years, inp.insurer)
        if inp.basic_od_override is not None and (od_years == 1 or inp.basic_od_override > 0):
            basic = _m(inp.basic_od_override)
            applied["basic_od"] = "insurer portal" + (f" ({od_years}-year, insurer-confirmed)" if od_years > 1 else "")
        elif od_years > 1 and row:  # approved long-term OD tariff for this exact term
            basic = _m(idv * D(str(row["data"]["rate_percent"])) / 100)
            applied["od_rate"] = {"id": row["id"], "rate_percent": row["data"]["rate_percent"], "term_years": od_years, "version": row.get("version")}
        elif od_years > 1:
            basic = D(0)
            incomplete.append(f"Enter the insurer-confirmed {od_years}-year Basic OD Premium. Annual OD rates cannot be used to derive the long-term premium.")
        elif row:
            basic = _m(idv * D(str(row["data"]["rate_percent"])) / 100)
            applied["od_rate"] = {"id": row["id"], "rate_percent": row["data"]["rate_percent"], "version": row.get("version")}
        else:
            basic = D(0)
            incomplete.append("No OD rate in the OD tariff master for this vehicle")
        b.base_od = _f(basic)
        if v.product_type == "GCV" and "3W" not in (v.product_code or "") and applied.get("od_rate") and v.gvw:  # 4W trucks, tariff-rated only — a portal Basic OD already includes any loading
            lr = sorted([r for r in m.get("gvw_loadings", []) if not r["data"].get("insurer") or same_family(r["data"]["insurer"], inp.insurer)],
                        key=lambda r: not r["data"].get("insurer"))
            if lr:
                d = lr[0]["data"]
                excess = max(D(0), D(str(v.gvw)) - D(str(d["threshold_kg"])))
                units = int((excess / D(str(d["step_kg"]))).to_integral_value(rounding="ROUND_CEILING"))
                load = _m(units * D(str(d["amount_per_step"])))
                if load > 0:
                    basic += load
                    b.gvw_loading = _f(load)
                applied["gvw_loading"] = {"id": lr[0]["id"], "excess_kg": float(excess), "units": units, "per_step": d["amount_per_step"], "step_kg": d["step_kg"],
                                          "threshold_kg": d["threshold_kg"], "amount": _f(load), "version": lr[0].get("version")}
        if v.product_type == "PCV" and applied.get("od_rate"):  # carrying-capacity loading (tariff-rated only; a portal Basic OD already includes it)
            pax = passengers_of(v)
            cl = sorted([r for r in m.get("pcv_capacity_loadings", [])
                         if (not r["data"].get("insurer") or same_family(r["data"]["insurer"], inp.insurer))
                         and (not r["data"].get("segments") or (v.pcv_kind in r["data"]["segments"]))
                         and r["data"]["min_passengers"] < pax <= r["data"]["max_passengers"]],
                        key=lambda r: not r["data"].get("insurer"))
            if cl:
                load = _m(D(str(cl[0]["data"]["amount"])))
                basic += load
                b.capacity_loading = _f(load)
                applied["capacity_loading"] = {"id": cl[0]["id"], "passengers": pax, "amount": _f(load), "version": cl[0].get("version")}
        kit_after_pct = None  # 5% kit loading worked out AFTER the OD discount (insurer setting) — added after the discount, never discounted again
        if kit_applies(v) and v.kit_type and applied.get("od_rate"):  # tariff-rated only (a portal Basic OD already carries the kit); exactly ONE kit method
            veh_od = D(str(b.base_od))
            if v.kit_type == "External" and (v.kit_idv or 0) > 0:
                k, how = _m(D(str(v.kit_idv)) * D(str(s.kit_external_od_rate_percent)) / 100), {"method": "external_declared", "percent": s.kit_external_od_rate_percent, "on": v.kit_idv}
            elif v.kit_type == "External":
                k, how = _m(veh_od * D(str(s.kit_undeclared_od_loading_percent)) / 100), {"method": "undeclared", "percent": s.kit_undeclared_od_loading_percent, "on": _f(veh_od)}
                reasons.append(f"External kit IDV not declared — {s.kit_undeclared_od_loading_percent:g}% undeclared-kit OD loading applied; enter the kit IDV to use the {s.kit_external_od_rate_percent:g}% declared-kit rate")
            else:
                k, how = _m(veh_od * D(str(s.kit_internal_od_loading_percent)) / 100), {"method": "internal", "percent": s.kit_internal_od_loading_percent, "on": _f(veh_od)}
            kb = next((b_ for k_, b_ in s.kit_loading_basis_by_insurer.items() if same_family(k_, inp.insurer)), s.kit_loading_basis)
            if how["method"] != "external_declared" and kb == "after_discount":
                kit_after_pct, how = D(str(how["percent"])), {**how, "basis": "after_discount"}
            else:
                basic += k
                b.kit_od = _f(k)
                how = {**how, "basis": "before_discount" if how["method"] != "external_declared" else "kit_idv"}
            applied["kit"] = {**how, "kit_type": v.kit_type, "fuel": v.fuel, "amount": _f(k), "settings_version": ctx.get("settings_version")}
        elif kit_ext_applies(v) and applied.get("od_rate"):  # Private Car / PCV Taxi / GCV Truck: ONE kit method, part of Basic OD (discount + NCB apply to vehicle + kit OD)
            veh_od = D(str(b.base_od))
            if v.cng_kit and v.kit_type == "External" and (v.kit_idv or 0) > 0:  # retrofitted kit with declared value → 4% of kit IDV
                k, how = _m(D(str(v.kit_idv)) * D(str(s.kit_external_od_rate_percent)) / 100), {"method": "declared_kit_value", "percent": s.kit_external_od_rate_percent, "on": v.kit_idv}
            elif v.product_type != "GCV":
                k, how = _m(veh_od * D(str(s.kit_undeclared_od_loading_percent)) / 100), {"method": "loading", "percent": s.kit_undeclared_od_loading_percent, "on": _f(veh_od)}
            else:  # GCV Truck: kit OD only on a declared external kit value (internal kit is part of the vehicle IDV)
                k, how = D(0), {"method": "none"}
            if k > 0:
                basic += k
                b.kit_od = _f(k)
                applied["kit"] = {**how, "basis": "before_discount", "kit_type": v.kit_type, "fuel": v.fuel, "amount": _f(k), "settings_version": ctx.get("settings_version")}
        elif (kit_applies(v) and v.kit_type or kit_ext_applies(v)) and inp.basic_od_override is not None:
            reasons.append("Portal Basic OD used — the CNG/LPG kit OD is taken as included in it (not added again)")
        if v.product_type in ("PCV", "GCV"):  # shown in the breakdown: which zone / age / passenger slab / rate / loading was picked
            od = row["data"] if row and applied.get("od_rate") else {}
            applied["rating_basis"] = {
                "zone": zone, "zone_rule": f"RTO Zone Master · {zsrc.get('product')} · {zsrc.get('rto')}{' · ' + zsrc['city'] if zsrc.get('city') else ''}" if zsrc.get("source") == "RTO Zone Master"
                else zsrc["source"] if v.zone else "PCV above 6 passengers (A / B State Capitals / C)" if pcv_large(v) else "zone rules (A / B)",
                "vehicle_age": round(age, 2), "age_slab": slab_label(od["min_age"], od["max_age"], PCV_AGE_SLABS) if od else None,
                "passengers": passengers_of(v) if v.product_type == "PCV" else None,
                "passenger_slab": next((l for a, b_, l in PCV_PAX_SLABS if a < passengers_of(v) <= b_), None) if v.product_type == "PCV" else None,
                "product": rto_product(v), "od_rate": od.get("rate_percent"), "base_od": b.base_od, "loading": b.capacity_loading + b.gvw_loading,
                **({"vehicle_class": "Electric (E-Rickshaw)" if v.electric else "Non-Electric"} if is_3w_auto(v) else {})}
        disc_pct = inp.od_discount_percent
        ncb_pct, ncb_note, ncb_review = ncb_check(v, s, age, today)
        applied["previous_ncb"], applied["ncb_note"] = v.previous_ncb, ncb_note
        gap = renewal_gap(v, today)
        if gap:
            applied["renewal_gap"] = gap
            if gap["expired"] and v.policy_type != "SATP":  # break-in renewal (any gap) → inspection notice; no premium effect
                applied["inspection_note"] = INSPECTION_NOTE
        if ncb_review:
            incomplete.append(f"NCB needs review: {ncb_note}")
        if disc_pct is not None:
            applied["od_discount"] = {"percent": disc_pct, "source": "manual (insurer-confirmed)"}
        else:
            rule = ctx["od_rule_of"](v, inp.insurer, ncb_pct, age) if ctx.get("od_rule_of") else None
            if rule:
                disc_pct = rule["data"]["discount_percent"]
                applied["od_discount"] = {"id": rule["id"], "percent": disc_pct, "rule": rule["data"].get("name"), "version": rule.get("version"), "source": rule["data"].get("source")}
            else:
                miss = ctx["od_miss_of"](v, inp.insurer, ncb_pct, age) if ctx.get("od_miss_of") else None
                incomplete.append("No OD discount rule matches this vehicle — add one in Calculator Masters → OD Discount or type the insurer's portal discount"
                                  + (f" ({miss})" if miss else ""))
        b.basic_od = _f(basic)
        disc = _m(basic * D(str(disc_pct or 0)) / 100)
        post = D(0)
        if kit_after_pct is not None:  # vehicle Basic OD after the OD discount × kit %
            veh_net = D(str(b.base_od)) - _m(D(str(b.base_od)) * D(str(disc_pct or 0)) / 100)
            post = _m(veh_net * kit_after_pct / 100)
            b.kit_od = _f(post)
            applied["kit"].update({"on": _f(veh_net), "amount": _f(post)})
        applied["ncb_percent"] = ncb_pct
        b.od_discount = _f(disc)  # NCB / net OD are set after IMT 23 (NCB base = OD after discount + IMT 23)

        # add-ons: bundle first (its covers never charged again), then the remaining selected covers
        covered: set = set()
        if inp.bundle_id:
            br = next((r for r in m.get("addon_bundles", []) if r["id"] == inp.bundle_id and same_family(r["data"]["insurer"], inp.insurer)), None)
            if not br:
                incomplete.append("Selected add-on bundle is not configured for this insurer")
            else:
                bd = br["data"]
                amt = _m(inp.addon_premiums.get(bd["name"]) if bd["name"] in inp.addon_premiums else (idv * D(str(bd["rate_percent_idv"])) / 100 if bd.get("rate_percent_idv") is not None else bd.get("flat_amount") or 0))
                b.addon_lines[f"Bundle: {bd['name']}"] = _f(amt)
                covered = set(bd["covers"])
                for c in covered:
                    if q.availability.get(c) in (None, "unknown"):  # custom names typed only in the bundle
                        q.availability[c] = "available"
                applied["bundle"] = {"id": br["id"], "name": bd["name"], "covers": bd["covers"]}
        for cover in inp.selected_addons:
            if cover in covered:
                continue
            if q.availability.get(cover) == "not_available":
                reasons.append(f"{cover} is not available with {inp.insurer} — not charged")
                continue
            if cover in inp.addon_premiums:
                b.addon_lines[cover] = _f(_m(inp.addon_premiums[cover]))
                if b.addon_lines[cover] > 0:  # a portal premium entered for a cover = insurer offers it
                    q.availability[cover] = "available"
                continue
            mr = next((r for r in ins_addons if r["data"]["cover"] == cover), None)
            if mr and (mr["data"].get("rate_percent_idv") is not None or mr["data"].get("flat_amount") is not None):
                d = mr["data"]
                b.addon_lines[cover] = _f(_m(idv * D(str(d["rate_percent_idv"])) / 100 if d.get("rate_percent_idv") is not None else d["flat_amount"]))
                applied.setdefault("addon_rates", {})[cover] = mr["id"]
            else:
                incomplete.append(f"Enter the {cover} premium from the insurer portal")
        if inp.imt23:  # IMT 23 — commercial vehicles only; never Two Wheeler / Private Car / PCV up to 7 seats (6+1)
            na = imt23_block(v)
            if na:
                reasons.append(f"IMT 23 not applicable — {na}; not charged")
            elif any(r["data"]["cover"] == "IMT 23" and r["data"].get("availability") == "not_available" for r in ins_addons):
                reasons.append(f"IMT 23 is not offered by {inp.insurer} — not charged")
            elif "IMT 23" in inp.addon_premiums:
                b.imt23 = _f(_m(inp.addon_premiums["IMT 23"]))
                applied["imt23"] = {"source": "insurer portal", "amount": b.imt23}
            elif basic > 0:
                base_od = basic - D(str(b.gvw_loading))  # IMT 23 base: Basic OD incl. carrying-capacity loading, excl. GVW loading
                basis = next((b_ for k_, b_ in s.imt23_basis_by_insurer.items() if same_family(k_, inp.insurer)), s.imt23_basis)
                if basis == "gross_od":  # 15% of the gross Basic OD before any discount
                    b.imt23 = _f(_m((basic + post) * D(str(s.imt23_percent)) / 100))
                    applied["imt23"] = {"source": "rule", "basis": "gross_od", "percent": s.imt23_percent, "on": _f(basic)}
                else:  # insurer calculator: base OD (excl. GVW loading) × 15% × (1 − OD discount %)
                    b.imt23 = _f(_m(base_od * D(str(s.imt23_percent)) / 100 * (1 - D(str(disc_pct or 0)) / 100) + post * D(str(s.imt23_percent)) / 100))
                    applied["imt23"] = {"source": "rule", "basis": "base_od_after_discount", "percent": s.imt23_percent, "on": _f(base_od), "od_discount_percent": disc_pct or 0}
            else:
                incomplete.append("IMT 23 selected but there is no Basic OD to apply 15% on — enter the Basic OD or turn IMT 23 off")
        ncb = _m((basic - disc + post + D(str(b.imt23))) * D(str(ncb_pct)) / 100)  # NCB on net OD before NCB (incl. IMT 23 / after-discount kit loading)
        b.ncb, b.net_od = _f(ncb), _f(basic - disc + post + D(str(b.imt23)) - ncb)  # IMT 23 is part of OD (Net OD includes it)
        b.addons = float(sum(D(str(x)) for x in b.addon_lines.values()))  # add-on covers only — IMT 23 is not counted here

    if has_tp:
        tr = tp_rate_row(m.get("tp_rates", []), v, tp_years)
        if not tr and v.electric and v.product_type == "PCV":  # never borrow another category's rates
            pool = [r for r in m.get("tp_rates", []) if (d := r["data"])["product_type"] == "PCV" and bool(d.get("electric")) and _seg_ok(d, v)
                    and int(d.get("term_years") or 1) == tp_years]
            if not pool:
                incomplete.append(f"No electric TP tariff configured for PCV {v.pcv_kind} — an Admin must add it in Calculator Masters → TP Rates before quoting")
            elif v.pcv_kind == "Taxi" and v.cc is None:
                incomplete.append("Select the Battery (kW) band")
            else:
                cap = max(r["data"]["max_seats"] for r in pool)
                incomplete.append(f"Licensed passengers {passengers_of(v)} (seating {v.seating or 0} incl. driver) exceed the electric tariff limit of {cap} passengers"
                                  if passengers_of(v) > cap else ("No electric TP tariff row matches this Battery (kW) band / passenger count" if v.pcv_kind == "Taxi"
                                  else f"No electric TP tariff row for PCV {v.pcv_kind} with {passengers_of(v)} licensed passenger(s) — an Admin must add it in Calculator Masters → TP Rates"))
        elif not tr:
            incomplete.append(f"No {tp_years}-year TP rate in the TP / statutory master for this vehicle" if tp_years > 1 else "No TP rate in the TP / statutory master for this vehicle")
        else:
            d = tr["data"]
            tp = D(str(d["premium"])) + D(str(d.get("per_passenger") or 0)) * D(passengers_of(v))  # PCV: driver not counted as a passenger
            b.tp = _f(_m(tp))
            applied["tp_rate"] = {"id": tr["id"], "label": d["label"], "premium": d["premium"], "per_passenger": d.get("per_passenger"), "passengers": passengers_of(v), "term_years": tp_years, "version": tr.get("version")}
        if kit_applies(v) or kit_ext_applies(v):  # compulsory CNG/LPG kit TP liability — common rule, every insurer, exactly once per policy year
            b.kit_tp = _f(_m(D(str(s.kit_tp_liability)) * tp_years))
            applied["kit_tp"] = {"amount": b.kit_tp, "per_year": s.kit_tp_liability, "settings_version": ctx.get("settings_version")}
        tp_rule = _pick(m.get("tppd_discounts", []), inp.insurer, v, optional_insurer=True)
        applied["tppd_available"] = bool(tp_rule)
        if inp.tppd_restricted:
            if tp_rule:
                b.tppd_discount = _f(_m(tp_rule["data"]["discount"]))
                applied["tppd_rule"] = {"id": tp_rule["id"], "discount": tp_rule["data"]["discount"], "version": tp_rule.get("version")}
            else:
                reasons.append("Restricted TPPD (Rs 6,000) is not configured for this insurer / product — no deduction applied")
        if inp.pa_owner and v.customer_type == "Corporate":
            reasons.append("PA to Owner Cover is not allowed for Corporate customers — not charged")
        elif inp.pa_owner:
            pr = _pick(m.get("pa_owner_rates", []), inp.insurer, v)
            if pr:
                b.pa_owner = _f(_m(pr["data"]["premium"]))
                applied["pa_owner_rule"] = {"id": pr["id"], "premium": pr["data"]["premium"], "version": pr.get("version")}
            else:
                incomplete.append(f"PA to Owner premium is not set for {inp.insurer} ({v.product_type} or All) — add it in Calculator Masters → PA to Owner")
        if inp.unnamed_pa and v.product_type == "GCV":
            reasons.append("Unnamed Passenger PA is not applicable to GCV — not charged")
        elif inp.unnamed_pa:  # global rule (Calculator settings) — same rate for every insurer
            ur = s.unnamed_pa_per_lakh
            seats = inp.unnamed_pa_seats or v.seating or (2 if v.product_type == "Two Wheeler" else 5)
            if not ur:
                incomplete.append("Unnamed PA global rate is not set — add it in Calculator Masters → Settings")
            elif inp.unnamed_pa_si <= 0:
                incomplete.append("Enter the Unnamed PA sum insured per seat")
            else:  # ₹1 lakh SI → ₹50 per seat; ₹2 lakh → ₹100 per seat; × covered seats
                b.unnamed_pa = _f(_m(D(str(inp.unnamed_pa_si)) / 100000 * D(str(ur)) * seats))
                applied["unnamed_pa_rule"] = {"source": "global", "per_lakh": ur, "seats": seats, "si": inp.unnamed_pa_si, "settings_version": ctx.get("settings_version")}
        if v.product_type == "GCV" and inp.ll_paid_driver:  # GCV: compulsory LL to the paid driver (insurer calculator), coolies / cleaners counted separately
            b.paid_driver = _f(_m(s.ll_paid_driver))
        elif v.product_type not in ("GCV", "Two Wheeler") and inp.ll_paid_driver:  # Two Wheelers: no driver cover
            b.paid_driver = _f(_m(s.ll_paid_driver))
        if v.product_type == "GCV" and inp.ll_employees:
            b.ll_employees = _f(_m(D(str(s.ll_employee_per_person)) * inp.ll_employees))
            applied["ll_employees"] = {"persons": inp.ll_employees, "per_person": s.ll_employee_per_person}

    od_side = D(str(b.net_od)) + D(str(b.addons))
    basic_tp = D(str(b.tp)) - D(str(b.tppd_discount))
    extras = D(str(b.pa_owner)) + D(str(b.unnamed_pa)) + D(str(b.paid_driver)) + D(str(b.ll_employees)) + D(str(b.kit_tp))
    gst_od = _m(od_side * D(str(s.gst_od_percent)) / 100)
    tp_pct = s.gst_tp_gcv_percent if v.product_type == "GCV" else s.gst_tp_other_percent
    gst_tp = _m(basic_tp * D(str(tp_pct)) / 100 + extras * D(str(s.gst_tp_other_percent)) / 100)
    b.gst_od, b.gst_tp, b.gst = _f(gst_od), _f(gst_tp), _f(gst_od + gst_tp)
    b.final_premium = _f(od_side + basic_tp + extras + gst_od + gst_tp)
    q.breakdown, q.applied = b, applied
    if v.product_type == "GCV" and not is_gcv_3w(v):  # insurer-specific GCV rule — this insurer's own rows only; no premium effect
        from lib.gcv_rules import match as gcv_match
        _, info = gcv_match(m.get("gcv_insurer_rules", []), inp.insurer, v, age, float(applied.get("ncb_percent") or 0))
        applied["gcv_rule"] = info
    q.reasons = incomplete + reasons
    q.status = "incomplete" if incomplete else "ok"
    if incomplete:  # never present a partial total as a final premium
        b.final_premium = 0
    return q


def rank(quotes: List[InsurerQuote]) -> None:
    """Lowest verified final premium and highest expected commission among eligible (ok) quotes — ties all flagged."""
    ok = [q for q in quotes if q.status == "ok" and q.breakdown.final_premium > 0]
    for q in quotes:
        q.lowest_premium = q.highest_commission = False
    if ok:
        lo = min(q.breakdown.final_premium for q in ok)
        for q in ok:
            q.lowest_premium = abs(q.breakdown.final_premium - lo) < 0.5
        comm = [q for q in ok if q.commission is not None and q.commission > 0]
        if comm:
            hi = max(q.commission for q in comm)
            for q in comm:
                q.highest_commission = abs(q.commission - hi) < 0.5
