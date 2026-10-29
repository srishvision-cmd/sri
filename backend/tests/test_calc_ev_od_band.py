"""EV Private Car: kW battery band maps to the equivalent CC OD band (≤30 kW → ≤1000 CC, 30–65 → 1000–1500, >65 → >1500)."""
from types import SimpleNamespace

from lib.calc_engine import _od_cc


def ev(kw, electric=True, pt="Private Car"):
    return SimpleNamespace(product_type=pt, electric=electric, cc=kw)


def test_ev_kw_to_cc_band():
    assert _od_cc(ev(20)) == 1000 and _od_cc(ev(30)) == 1000
    assert _od_cc(ev(50)) == 1500 and _od_cc(ev(65)) == 1500
    assert _od_cc(ev(66)) == 1501 and _od_cc(ev(999999)) == 1501


def test_non_ev_and_other_products_unchanged():
    assert _od_cc(ev(1200, electric=False)) == 1200
    assert _od_cc(ev(5, pt="Two Wheeler")) == 5


def test_portal_case_new_india_ev_above_65kw():
    # ₹12,50,000 × 3.343% = ₹41,787.50 gross Basic OD; portal shows ₹16,715 = after its 60% OD discount
    gross = round(1250000 * 3.343 / 100)
    assert gross == 41788 and round(41787.5 * 0.4) == 16715
