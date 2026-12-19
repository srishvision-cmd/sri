"""Per-insurer approval + inspection: internal calculations cannot go 'Ready to Share' before 'Approved' (409);
'Rejected' needs a reason; inspection required needs reasons + mode; waiver auto-waives; evidence upload works."""
from .conftest import admin_client, agent_user_id, new_qr, unique_suffix


def _calc_one(admin, qr_id):
    r = admin.post(f"/quote-requests/{qr_id}/calculations",
                    json={"insurers": [{"insurer": "ICICI Lombard", "pa_owner": False, "od_discount_percent": 20}]})
    assert r.status_code == 200, r.text
    row = next(q for q in r.json()["request"]["quotes"] if q["insurer"] == "ICICI Lombard")
    return row["id"]


def test_internal_quote_approval_gate_and_rejection_reason():
    admin = admin_client()
    try:
        agent_id = agent_user_id(admin)
        suf = unique_suffix()
        qr = new_qr(admin, agent_id, suf, preferred_insurers=["ICICI Lombard"])
        qr_id = qr["id"]
        vehicle = {**qr["vehicle"]}
        vehicle.pop("source", None)
        admin.put(f"/quote-requests/{qr_id}/vehicle", json={"vehicle": vehicle})
        qid = _calc_one(admin, qr_id)

        # cannot share before approved
        blocked = admin.post(f"/quote-requests/{qr_id}/quotes/{qid}/status", json={"status": "ready_to_share"})
        assert blocked.status_code == 409, blocked.text
        assert "Approved" in blocked.json()["detail"]

        # rejected needs a reason
        no_reason = admin.post(f"/quote-requests/{qr_id}/quotes/{qid}/status", json={"status": "rejected"})
        assert no_reason.status_code == 400, no_reason.text

        # approve, then ready_to_share succeeds
        appr = admin.post(f"/quote-requests/{qr_id}/quotes/{qid}/status", json={"status": "approved"})
        assert appr.status_code == 200, appr.text
        ready = admin.post(f"/quote-requests/{qr_id}/quotes/{qid}/status", json={"status": "ready_to_share"})
        assert ready.status_code == 200, ready.text
        row = next(q for q in ready.json()["quotes"] if q["id"] == qid)
        assert row["qstatus"] == "ready_to_share"
    finally:
        admin.close()


def test_inspection_required_needs_mode_and_waiver_auto_waives():
    admin = admin_client()
    try:
        agent_id = agent_user_id(admin)
        suf = unique_suffix()
        qr = new_qr(admin, agent_id, suf, preferred_insurers=["ICICI Lombard"])
        qr_id = qr["id"]
        vehicle = {**qr["vehicle"]}
        vehicle.pop("source", None)
        admin.put(f"/quote-requests/{qr_id}/vehicle", json={"vehicle": vehicle})
        qid = _calc_one(admin, qr_id)

        # required without reasons -> 400
        bad = admin.put(f"/quote-requests/{qr_id}/quotes/{qid}/inspection", json={"required": True, "status": "pending"})
        assert bad.status_code == 400, bad.text

        # required with reasons but no mode -> 400
        bad2 = admin.put(f"/quote-requests/{qr_id}/quotes/{qid}/inspection",
                          json={"required": True, "reasons": ["policy_expired"], "status": "pending"})
        assert bad2.status_code == 400, bad2.text

        # waiver auto-waives
        ok = admin.put(f"/quote-requests/{qr_id}/quotes/{qid}/inspection",
                        json={"required": True, "reasons": ["policy_expired"], "mode": "waiver", "status": "pending"})
        assert ok.status_code == 200, ok.text
        row = next(q for q in ok.json()["quotes"] if q["id"] == qid)
        assert row["inspection"]["status"] == "waived"
        assert row["inspection"]["mode"] == "waiver"

        # evidence upload
        with open("/tmp/tscheck_qr_fixture.png", "rb") as fh:
            ev = admin.post(f"/quote-requests/{qr_id}/quotes/{qid}/inspection/evidence", files={"file": ("ev.png", fh, "image/png")})
        assert ev.status_code == 200, ev.text
        row2 = next(q for q in ev.json()["quotes"] if q["id"] == qid)
        assert len(row2["inspection"]["evidence"]) == 1
        eid = row2["inspection"]["evidence"][0]["id"]
        fetched = admin.get(f"/quote-requests/{qr_id}/quotes/{qid}/inspection/evidence/{eid}")
        assert fetched.status_code == 200
    finally:
        admin.close()
