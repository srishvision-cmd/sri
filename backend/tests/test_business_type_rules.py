"""Business-type classification (NCB rules), backoffice OCR-failed scoping, admin-only reprocess of failed OCR,
and explicit historical reclassification (preview → confirm) that never touches saved commission."""
import uuid

import httpx
import pytest

from lib.business_type import classify
from models.user import User
from routers.policies import scope_filter

from .conftest import API_URL as API
from ._commission_helpers import DB, admin_client, create_agent, delete_policy, delete_user, insert_policy, uniq

M = {"lob": "Motor", "vehicle_reg_no": "TN10AB1234", "insurer": "TATA AIG General Insurance Company Limited", "start_date": "2026-10-10", "registration_date": "2019-01-01"}


@pytest.mark.parametrize("extra,expected,status", [
    ({"ncb_percent": 25}, "Used", "classified"),  # NCB is ignored; no previous insurer → Used
    ({"ncb_percent": 0}, "Used", "classified"),
    ({"previous_insurer": "TATA AIG"}, "Renewal", "classified"),
    ({"previous_insurer": "TATA AIG GENERAL INSURANCE CO. LTD.", "ncb_percent": 50}, "Renewal", "classified"),  # NCB does not matter
    ({"insurer": "Liberty General Insurance Company Ltd.", "previous_insurer": "Liberty General Insurance Limited"}, "Renewal", "classified"),
    ({"previous_insurer": "ICICI Lombard", "ncb_percent": 0}, "Rollover", "classified"),
    ({"previous_insurer": "HDFC ERGO Health", "insurer": "HDFC ERGO General Insurance"}, "Rollover", "classified"),
    ({"previous_policy_number": "X1"}, "Used", "classified"),  # previous insurer not read → no previous insurance
    ({"insurer": None, "previous_insurer": "TATA AIG"}, None, "review_required"),  # only a missing current insurer needs review
    ({"previous_insurer": "ICICI Lombard", "business_type": "Renewal"}, None, "review_required"),  # printed type conflicts with the rule
    ({"previous_insurer": "ICICI Lombard", "business_type": "Rollover"}, "Rollover", "classified"),
    ({"vehicle_reg_no": "NEW", "registration_date": None, "previous_insurer": "ICICI Lombard"}, "New", "classified"),
])
def test_classification_rules(extra, expected, status):
    bt, info = classify({**M, **extra})
    assert bt == expected and info["status"] == status and info["reason"]
    assert "previous_insurer" in info["inputs"]  # source data stored


def test_backoffice_sees_only_assigned_failed_ocr():
    if DB is None:
        pytest.skip("Mongo not reachable")
    admin = admin_client()
    a1, a2 = create_agent(admin), create_agent(admin)
    p1, p2 = insert_policy(a1, "TATA AIG"), insert_policy(a2, "TATA AIG")
    DB.policies.update_many({"id": {"$in": [p1, p2]}}, {"$set": {"status": "failed"}})
    bo = User(id=str(uuid.uuid4()), username=uniq("bo"), full_name="QA BO", role="backoffice", branch=a1["branch"], assigned_agent_ids=[a1["id"]])
    try:
        seen = {d["id"] for d in DB.policies.find({"$and": [{"id": {"$in": [p1, p2]}}, scope_filter(bo)]}, {"id": 1})}
        assert seen == {p1}  # same branch, but only the assigned partner's failed record
        agent = User(id=a2["id"], username=a2["username"], full_name=a2["full_name"], role="agent")
        assert {d["id"] for d in DB.policies.find({"$and": [{"id": {"$in": [p1, p2]}}, scope_filter(agent)]}, {"id": 1})} == {p2}
    finally:
        for p in (p1, p2):
            delete_policy(p)
        for a in (a1, a2):
            delete_user(a["username"])


def test_reprocess_failed_is_admin_only():
    if DB is None:
        pytest.skip("Mongo not reachable")
    admin = admin_client()
    a = create_agent(admin)
    pid = insert_policy(a, "TATA AIG")
    DB.policies.update_one({"id": pid}, {"$set": {"status": "failed", "has_file": True, "storage_path": "qa/none.pdf"}})
    try:
        c = httpx.Client(base_url=API, timeout=30)
        r = c.post("/auth/login", json={"username": a["username"], "password": a["temp_password"]})
        assert r.status_code == 200, r.text
        assert c.post(f"/policies/{pid}/reextract").status_code == 403
        assert admin.post(f"/policies/{pid}/reextract").status_code == 200
    finally:
        delete_policy(pid)
        delete_user(a["username"])


def test_historical_reclassify_preview_confirm_keeps_commission():
    if DB is None:
        pytest.skip("Mongo not reachable")
    admin = admin_client()
    a = create_agent(admin)
    pid = insert_policy(a, "TATA AIG General Insurance Company Limited")
    lock = {"locked_at": "2026-01-01T00:00:00+00:00", "receivable": {"receivable": 123.0, "receivable_rule_id": "old"}}
    DB.policies.update_one({"id": pid}, {"$set": {"fields.previous_insurer": "ICICI Lombard General Insurance", "fields.business_type": "Renewal", "commission_lock": lock,
                                                  "business_type_info": {"status": "classified", "reason": "old", "source": "rule", "inputs": {}}}})
    try:
        pre = admin.get("/policies/business-type/reclassify/preview")
        assert pre.status_code == 200, pre.text
        row = next(r for r in pre.json()["rows"] if r["policy_id"] == pid)
        assert row["current"] == "Renewal" and row["proposed"] == "Rollover" and row["commission_saved"]
        assert DB.policies.find_one({"id": pid})["fields"]["business_type"] == "Renewal"  # preview writes nothing
        assert admin.post("/policies/business-type/reclassify", json={"policy_ids": [pid], "reason": ""}).status_code == 422
        r = admin.post("/policies/business-type/reclassify", json={"policy_ids": [pid], "reason": "QA NCB rules"})
        assert r.status_code == 200 and r.json()["updated"] == 1
        d = DB.policies.find_one({"id": pid})
        assert d["fields"]["business_type"] == "Rollover" and d["commission_lock"] == lock
        assert d["history"][-1]["action"] == "Business type reclassified"
        assert DB.business_type_audit.count_documents({"policy_id": pid}) == 1
        assert admin.post("/policies/business-type/reclassify", json={"policy_ids": [pid], "reason": "again"}).json()["updated"] == 0  # idempotent
        # reviewer-set types are never overridden
        DB.policies.update_one({"id": pid}, {"$set": {"fields.business_type": "Used", "business_type_info.source": "manual"}})
        assert pid not in {r["policy_id"] for r in admin.get("/policies/business-type/reclassify/preview").json()["rows"]}
    finally:
        DB.business_type_audit.delete_many({"policy_id": pid})
        delete_policy(pid)
        delete_user(a["username"])


def test_edit_reclassifies_and_manual_sticks():
    if DB is None:
        pytest.skip("Mongo not reachable")
    admin = admin_client()
    a = create_agent(admin)
    pid = insert_policy(a, "TATA AIG General Insurance Company Limited")
    try:
        f = admin.get(f"/policies/{pid}").json()["fields"]
        r = admin.patch(f"/policies/{pid}", json={"fields": {**f, "previous_insurer": "ICICI Lombard", "business_type": f.get("business_type")}})
        assert r.status_code == 200, r.text
        assert r.json()["fields"]["business_type"] == "Rollover" and r.json()["business_type_info"]["source"] == "rule"
        r = admin.patch(f"/policies/{pid}", json={"fields": {**r.json()["fields"], "business_type": "Used"}})
        assert r.json()["business_type_info"]["source"] == "manual"
        r = admin.patch(f"/policies/{pid}", json={"fields": {**r.json()["fields"], "previous_insurer": "TATA AIG"}})
        assert r.json()["fields"]["business_type"] == "Used"  # manual choice is not overwritten by later edits
    finally:
        delete_policy(pid)
        delete_user(a["username"])
