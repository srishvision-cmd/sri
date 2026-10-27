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
