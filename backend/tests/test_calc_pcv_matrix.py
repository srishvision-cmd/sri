"""3-zone PCV OD matrix: RTO-wise zone, calendar vehicle age slabs, passenger slabs."""
from datetime import date
from types import SimpleNamespace

from lib.calc_engine import PCV_AGE_SLABS, _pax_ok, vehicle_age, zone_of
from models.calculator import CalcSettings

S = CalcSettings()


def v(rto, seats, pt="PCV"):
    return SimpleNamespace(product_type=pt, zone=None, rto_code=rto, reg_no=None, seating=seats)


def test_zone_by_passengers_and_rto():
    assert [zone_of(v(r, 22), S) for r in ("TN01", "DL01", "KA01", "TN73")] == ["A", "A", "B", "C"]
    assert [zone_of(v(r, 7), S) for r in ("KA01", "MH12", "TN73")] == ["A", "A", "B"]  # ≤6 passengers: metros A, rest B
    assert zone_of(v("TN73", 5, "Private Car"), S) == "B"


def slab(age):
    return next(l for a, b, l in PCV_AGE_SLABS if a <= age < b)


def test_age_slab_boundaries():
    t = date(2026, 10, 30)
    age = lambda d: vehicle_age(SimpleNamespace(registration_date=d, manufacture_year=None), t)
    assert slab(age("2021-10-31")) == "Less than 5 years"
    assert slab(age("2021-10-30")) == "5–7 years"  # exactly 5
    assert slab(age("2019-10-30")) == "5–7 years"  # exactly 7
    assert slab(age("2019-10-29")) == "Above 7 years"


def test_passenger_slabs():
    row = lambda lo, hi: {"min_passengers": lo, "max_passengers": hi}
    pcv = lambda pax: SimpleNamespace(product_type="PCV", seating=pax + 1)
    assert _pax_ok(row(0, 18), pcv(18)) and not _pax_ok(row(0, 18), pcv(19)) and _pax_ok(row(18, 36), pcv(21))
    assert _pax_ok(row(60, 9999), pcv(65)) and _pax_ok(row(0, 9999), pcv(3))
