import pytest
"""On-Spot excess allocation (pure): AT-05 / AT-05b / AT-05c."""
from lib.onspot_ledger import allocate


def test_at05_overpaid_case_holds_excess():
    led = allocate([{"id": "a", "policy_number": "P1", "net": 10000 - 4000, "deposited": 7000}])
    assert led["a"].outstanding == 0 and led["a"].excess == 1000 and led["a"].excess_balance == 1000


def test_at05b_same_partner_shortfall_uses_excess():
    led = allocate([{"id": "a", "policy_number": "P1", "net": 6000, "deposited": 7000}, {"id": "b", "policy_number": "P2", "net": 6000, "deposited": 5000}])
    assert led["b"].outstanding == 0 and led["a"].excess_balance == 0
    assert led["a"].adjusted_to[0].policy_id == "b" and led["b"].adjusted_from[0].amount == 1000


def test_at05c_partners_are_separate():
    # allocation is called per partner: a different partner's shortfall is never in the same list
    other = allocate([{"id": "c", "policy_number": "P3", "net": 6000, "deposited": 5000}])
    assert other["c"].outstanding == 1000 and not other["c"].adjusted_from


def test_older_shortfall_cleared_and_oldest_excess_first():
    led = allocate([
        {"id": "s", "policy_number": "S", "net": 5000, "deposited": 4500},
        {"id": "x1", "policy_number": "X1", "net": 1000, "deposited": 1300},
        {"id": "x2", "policy_number": "X2", "net": 1000, "deposited": 1400},
    ])
    assert led["s"].outstanding == 0
    assert led["x1"].excess_balance == 0 and led["x2"].excess_balance == 200


def test_recompute_is_idempotent_never_negative():
    cases = [{"id": "a", "policy_number": "P1", "net": 6000, "deposited": 9000}, {"id": "b", "policy_number": "P2", "net": 6000, "deposited": 5000}]
    one, two = allocate(cases), allocate(cases)
    assert one == two and len(one["a"].adjusted_to) == 1
    assert all(l.outstanding >= 0 and l.excess_balance >= 0 for l in one.values())


# ---- On-Spot partial reconciliation (policy 0108003126P111883443: 16,969 − 9,366 = 7,603 net payable) ----
from lib.onspot_ledger import allocate as _alloc


def _one(dep):
    return _alloc([{"id": "p", "policy_number": "0108003126P111883443", "net": 7603, "deposited": dep, "gross": 16969, "commission": 9366}])["p"]


@pytest.mark.parametrize("dep,out,excess,status", [
    (7000, 603, 0, "PARTIALLY PAID"), (7603, 0, 0, "FULLY SETTLED"), (0, 7603, 0, "UNPAID"),
    (7000 + 603, 0, 0, "FULLY SETTLED"), (4000 + 3000, 603, 0, "PARTIALLY PAID"), (8000, 0, 397, "OVERPAID")])
def test_onspot_partial_recon(dep, out, excess, status):
    l = _one(dep)
    assert (l.outstanding, l.excess, l.recon_status) == (out, excess, status)
    assert l.commission == 9366 and l.gross_premium == 16969 and l.net_payable == 7603  # commission expense never changes with the deposit
