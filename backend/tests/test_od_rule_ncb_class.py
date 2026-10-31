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
