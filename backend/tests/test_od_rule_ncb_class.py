"""OD Discount rule NCB class uses the CURRENT eligible NCB (after progression / claim), never Previous Year NCB."""
from types import SimpleNamespace as NS

import pytest

from lib.calc_engine import ncb_check
from lib.commission import explain

S = NS(ncb_slabs=[0, 20, 25, 35, 45, 50])


def veh(prev, claim):
    return NS(previous_ncb=prev, claim_last_year=claim, policy_type="Package", previous_policy_expiry=None, policy_start=None,
              name_transfer=False, product_type="Private Car")


@pytest.mark.parametrize("prev,claim,cur,cls", [(0, False, 20, "with"), (20, False, 25, "with"), (25, False, 35, "with"),
                                                (0, True, 0, "without"), (20, True, 0, "without"), (50, False, 50, "with")])
def test_ncb_class(prev, claim, cur, cls):
    ncb = ncb_check(veh(prev, claim), S, 3)[0]
    assert ncb == cur
    ctx = {"ncb": ncb}
    ncb_fail = lambda rule: [f for f in explain(rule, ctx, {}) if "NCB" in f]  # noqa: E731
    assert ncb_fail({"ncb": cls}) == []
    other = "without" if cls == "with" else "with"
    assert ncb_fail({"ncb": other}) and "Current eligible NCB" in ncb_fail({"ncb": other})[0]


@pytest.mark.parametrize("prev,claim,exact,ok", [(20, False, 25, True), (25, False, 25, False), (0, False, 25, False), (20, True, 25, False), (45, False, 50, True)])
def test_exact_ncb(prev, claim, exact, ok):
    ncb = ncb_check(veh(prev, claim), S, 3)[0]
    fails = [f for f in explain({"ncb": "with", "ncb_exact": exact}, {"ncb": ncb}, {}) if "NCB" in f]
    assert (fails == []) is ok
    if not ok:
        assert any("exactly" in f or "rule needs With" in f for f in fails)


def test_exact_ncb_validation():
    from pydantic import ValidationError
    from models.calculator import OdDiscountRow
    assert OdDiscountRow(insurer="X", discount_percent=10, ncb="with", ncb_exact="25").ncb_exact == 25
    assert OdDiscountRow(insurer="X", discount_percent=10, ncb_exact="").ncb_exact is None
    for bad in ({"ncb": "without", "ncb_exact": 25}, {"ncb_exact": 30}):
        with pytest.raises(ValidationError):
            OdDiscountRow(insurer="X", discount_percent=10, **bad)


def test_exact_rule_wins_over_generic():
    from lib.commission import best_rule
    rules = [{"insurer": "", "ncb": "with", "discount_percent": 10, "updated_at": "1"}, {"insurer": "", "ncb": "with", "ncb_exact": 25, "discount_percent": 30, "updated_at": "1"}]
    ctx = lambda n: {"ncb": n, "insurer": "X", "product": None, "rto": None, "age_band": None, "fuel": None, "tw_segment": None, "business_type": None, "cover": "package", "gvw": None, "cc": None, "seating": None, "make": None, "model": None, "date": None}  # noqa: E731
    assert best_rule(rules, ctx(25))["discount_percent"] == 30
    assert best_rule(rules, ctx(35))["discount_percent"] == 10
