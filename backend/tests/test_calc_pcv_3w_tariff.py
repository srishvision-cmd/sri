"""PCV 3W Auto / E-Rickshaw tariff + CNG/LPG kit (engine-level, master-driven rows as seeded)."""
from types import SimpleNamespace

from lib.calc_engine import kit_applies, od_rate_row, passengers_of, tp_rate_row
from routers.calculator import W3_TP, W3_ZONE_RATES
from lib.calc_engine import PCV_AGE_SLABS

OD = [{"id": f"{el}{z}{i}", "data": {"product_type": "PCV", "zone": z, "segment": "3W", "electric": el, "min_cc": 0, "max_cc": 999999, "min_age": a0, "max_age": a1,
                                     "rate_percent": r[i], "term_years": 1}}
      for el in (False, True) for z, r in W3_ZONE_RATES.items() for i, (a0, a1, _) in enumerate(PCV_AGE_SLABS)]
TP = [{"id": str(el), "data": {"product_type": "PCV", "label": lb, "segment": "3W", "electric": el, "min_cc": 0, "max_cc": 999999, "min_gvw": 0, "max_gvw": 9999999,
                               "min_seats": 0, "max_seats": 6, "premium": p, "per_passenger": per, "term_years": 1}} for el, (lb, p, per) in W3_TP.items()]


def v3(**kw):
    d = dict(product_type="PCV", pcv_kind="3W", product_code="PCV - 3W Auto", seating=4, electric=False, fuel="Petrol", cc=None, gvw=None, cng_kit=False, kit_type=None,
             kit_idv=None, gcv_carrier="Public", misc_class=None)
    d.update(kw)
    return SimpleNamespace(**d)


def rate(v, z, age):
    return od_rate_row(OD, v, z, age)["data"]["rate_percent"]


def test_od_matrix_non_electric_and_electric():
    assert rate(v3(), "A", 6) == 1.310 and rate(v3(), "C", 2) == 1.260 and rate(v3(), "B", 9) == 1.336
    ev = v3(electric=True, fuel="Electric")
    assert rate(ev, "A", 6) == 1.310 and rate(ev, "C", 2) == 1.260
    assert od_rate_row(OD, v3(), "A", 6)["data"]["electric"] is False and od_rate_row(OD, ev, "A", 6)["data"]["electric"] is True  # never cross-applied


def test_tp_licensed_passengers():
    assert passengers_of(v3()) == 3
    d = tp_rate_row(TP, v3())["data"]
    assert d["premium"] + 3 * d["per_passenger"] == 5773
    e = tp_rate_row(TP, v3(electric=True, fuel="Electric"))["data"]
    assert (e["premium"], e["per_passenger"]) == (1648, 789)


def test_kit_applicability():
    for f in ("CNG", "LPG"):
        for t in ("Internal", "External"):
            assert kit_applies(v3(fuel=f, cng_kit=True, kit_type=t))
    assert not kit_applies(v3(fuel="Petrol")) and not kit_applies(v3(fuel="Diesel"))
    assert not kit_applies(v3(fuel="CNG", cng_kit=False))
    assert not kit_applies(v3(fuel="Electric", electric=True, cng_kit=True))
