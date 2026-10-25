"""Regression: recalculation for ONE grid rule (Royal Sundaram · broker Fazil) must only ever touch policies that rule covers.
Root cause fixed: GET /commission/rules/{id}/range-policies used to list every policy of the same insurer in the date range
(any broker, Direct, any product); the recalculation preview / execution then trusted that id list blindly."""
import copy
from datetime import datetime, timedelta, timezone

import pytest

from ._commission_helpers import DB, admin_client, create_agent, create_broker, delete_broker, delete_policy, delete_rule, delete_user, insert_policy, rule_body, uniq

RS = "Royal Sundaram General Insurance Co. Limited"
IST = timezone(timedelta(hours=5, minutes=30))
TODAY = datetime.now(IST).date()
MONTH_START = TODAY.replace(day=1).isoformat()
IN_RANGE = TODAY.isoformat()
BEFORE_RANGE = (TODAY.replace(day=1) - timedelta(days=20)).isoformat()
OLD_LOCK = {"locked_at": "2026-01-01T00:00:00+00:00",
            "receivable": {"receivable": 111.0, "receivable_rule_id": "old", "receivable_rule_name": "OLD SNAPSHOT", "receivable_rate": "OD 1%"}}
TRACKED = ("commission_lock", "commission_statement_id", "commission_paid", "fields", "broker_id", "agent_id", "status")


@pytest.fixture(scope="module")
def world():
    if DB is None:
        pytest.skip("Mongo not reachable")
    admin = admin_client()
    fazil, jayapal, murugan = (create_broker(admin, uniq(n)) for n in ("Fazil", "Jayapal", "Murugan"))
    agent = create_agent(admin)
    r = admin.post("/commission/rules", json=rule_body("receivable", uniq("RS-Fazil"), insurer="Royal Sundaram", broker_ids=[fazil["id"]],
                                                       products=["Private Car Package"], od_percent=20.0, valid_from=MONTH_START))
    assert r.status_code == 200, r.text
    rule = r.json()
    P = lambda **kw: insert_policy(agent, kw.pop("insurer", RS), start_date=kw.pop("start", IN_RANGE), **kw)  # noqa: E731
    pol = {
        "fazil_ok": P(broker_id=fazil["id"]),
        "fazil_on_statement": P(broker_id=fazil["id"]),
        "jayapal_rs": P(broker_id=jayapal["id"]),
        "murugan_rs": P(broker_id=murugan["id"]),
        "direct_rs": P(broker_id=None),
        "fazil_tata": P(broker_id=fazil["id"], insurer="TATA AIG General Insurance Company Limited"),
        "fazil_two_wheeler": P(broker_id=fazil["id"], vehicle_class="Two Wheeler", product_category="Two Wheeler Package"),
        "fazil_before_dates": P(broker_id=fazil["id"], start=BEFORE_RANGE),
    }
    DB.policies.update_one({"id": pol["fazil_on_statement"]}, {"$set": {"commission_statement_id": "qa-stmt", "commission_statement_no": "CS-QA", "commission_lock": OLD_LOCK}})
    for k in ("jayapal_rs", "murugan_rs", "direct_rs"):  # other brokers already carry a saved snapshot that must never move
        DB.policies.update_one({"id": pol[k]}, {"$set": {"commission_lock": copy.deepcopy(OLD_LOCK)}})
    yield {"admin": admin, "rule": rule, "pol": pol, "fazil": fazil}
    for pid in pol.values():
        delete_policy(pid)
    DB.commission_audit.delete_many({"policy_id": {"$in": list(pol.values())}})
    delete_rule(rule["id"])
    for b in (fazil, jayapal, murugan):
        delete_broker(b["id"])
    delete_user(agent["username"])


def _snap(ids):
    return {d["id"]: {k: d.get(k) for k in TRACKED} for d in DB.policies.find({"id": {"$in": ids}}, {"_id": 0})}


def test_range_lists_only_fazil_policies_of_this_grid(world):
    """Tests 1-6 + 9: only the Fazil · Royal Sundaram · Private Car policy (in dates) is in scope."""
    r = world["admin"].get(f"/commission/rules/{world['rule']['id']}/range-policies")
    assert r.status_code == 200, r.text
    d, pol = r.json(), world["pol"]
    ids = set(d["policy_ids"])
    assert pol["fazil_ok"] in ids
    assert pol["fazil_on_statement"] in ids  # in scope, but shown as protected in the preview (test 7)
    for k in ("jayapal_rs", "murugan_rs", "direct_rs", "fazil_tata", "fazil_two_wheeler", "fazil_before_dates"):
        assert pol[k] not in ids, f"{k} leaked into the recalculation scope"
    assert d["scope"]["brokers"] == [world["fazil"]["name"]] and d["scope"]["insurer"] == "Royal Sundaram"


def test_preview_revalidates_a_broad_selection(world):
    """Even if a client sends every id, the server keeps only in-scope rows; the rest are excluded with reasons."""
    pol = world["pol"]
    r = world["admin"].post("/commission/recalculate/preview", json={"policy_ids": list(pol.values()), "rule_id": world["rule"]["id"]})
    assert r.status_code == 200, r.text
    d = r.json()
    listed = {x["policy_id"] for x in d["rows"]}
    assert listed == {pol["fazil_ok"], pol["fazil_on_statement"]}
    assert d["excluded"] == 6 and d["excluded_reasons"]
    blocked = {x["policy_id"]: x["blocked"] for x in d["rows"]}
    assert blocked[pol["fazil_on_statement"]] and not blocked[pol["fazil_ok"]]
    assert d["eligible"] == 1 and d["scope"]["rule_id"] == world["rule"]["id"]


def test_execution_matches_preview_and_touches_nothing_else(world):
    """Tests 7, 8, 10: execution re-checks scope; only fazil_ok changes; statement / other brokers stay byte-identical."""
    pol = world["pol"]
    others = [v for k, v in pol.items() if k != "fazil_ok"]
    before = _snap(others)
    r = world["admin"].post("/commission/recalculate", json={"policy_ids": list(pol.values()), "rule_id": world["rule"]["id"], "reason": "QA scope regression"})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["updated"] == 1 and {x["policy_id"] for x in d["rows"]} == {pol["fazil_ok"], pol["fazil_on_statement"]}
    assert _snap(others) == before, "a policy outside the rule's scope was modified"
    lock = DB.policies.find_one({"id": pol["fazil_ok"]}, {"_id": 0, "commission_lock": 1})["commission_lock"]
    assert lock["receivable"]["receivable_rule_id"] == world["rule"]["id"] and lock["receivable"]["receivable"] == 2000.0  # 20% of OD 10,000
    assert DB.commission_audit.count_documents({"policy_id": {"$in": others}}) == 0
    assert DB.commission_audit.count_documents({"policy_id": pol["fazil_ok"], "reason": "QA scope regression"}) == 1


def test_unknown_rule_is_404(world):
    r = world["admin"].post("/commission/recalculate/preview", json={"policy_ids": [world["pol"]["fazil_ok"]], "rule_id": "nope"})
    assert r.status_code == 404
