"""NCB: previous-year claim → 0%; 90-day renewal grace (day 90 within, day 91 lapsed); calendar days, never months."""
from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from lib.calc_engine import NCB_CLAIM, NCB_LAPSED, NCB_RETAINED, ncb_check, renewal_gap

S = SimpleNamespace(ncb_slabs=[0, 20, 25, 35, 45, 50])
START = date(2026, 11, 1)


def veh(prev, claim=False, gap_days=None, product="Private Car"):
    exp = (START - timedelta(days=gap_days)).isoformat() if gap_days is not None else None
    return SimpleNamespace(product_type=product, policy_type="Package", previous_ncb=prev, claim_last_year=claim, name_transfer=False,
                           previous_policy_expiry=exp, policy_start=START.isoformat())


@pytest.mark.parametrize("product", ["Two Wheeler", "Private Car", "PCV", "GCV", "Misc D"])
def test_claim_yes_zero_and_progression(product):
    assert ncb_check(veh(20, claim=True, product=product), S, 3)[:2] == (0, NCB_CLAIM)
    assert ncb_check(veh(20, product=product), S, 3)[0] == 25  # no expiry entered → existing progression
    assert ncb_check(veh(20, gap_days=0, product=product), S, 3)[0] == 25  # renewed on / before expiry → progression


@pytest.mark.parametrize("prev,claim,days,want,msg", [
    (20, False, 30, 20, NCB_RETAINED), (25, False, 60, 25, NCB_RETAINED), (50, False, 90, 50, NCB_RETAINED),
    (35, False, 120, 0, NCB_LAPSED), (50, True, 30, 0, NCB_CLAIM), (25, True, 120, 0, NCB_CLAIM)])
def test_decision_table(prev, claim, days, want, msg):
    assert ncb_check(veh(prev, claim, days), S, 3)[:2] == (want, msg)


def test_boundary_90_vs_91():
    assert ncb_check(veh(35, gap_days=90), S, 3)[0] == 35
    assert ncb_check(veh(35, gap_days=91), S, 3)[:2] == (0, NCB_LAPSED)


def test_calendar_days_and_gap_not_insured():
    v = SimpleNamespace(previous_policy_expiry="2026-02-01", policy_start="2026-05-02")  # Feb (28) + Mar + Apr = 89 + 1 = 90 days
    g = renewal_gap(v)
    assert g["days"] == 90 and g["within_90"] and g["expired"] and g["uninsured_days"] == 89
    assert renewal_gap(SimpleNamespace(previous_policy_expiry="2026-02-01", policy_start="2026-05-03"))["within_90"] is False
