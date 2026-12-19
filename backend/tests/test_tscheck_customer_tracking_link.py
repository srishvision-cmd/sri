"""Customer tracking link (public, no login): POST creates a token, GET /track/{token} (no auth)
shows status + 7 progress steps and ONLY quotes shared with the partner — unshared/unapproved internal
quotes, documents, partner details and internal notes never appear. DELETE turns it off -> 404 with a
friendly message. Short/invalid tokens -> 404."""
from .conftest import admin_client, agent_user_id, calc_internal, new_qr, unique_suffix, verify_vehicle


def test_track_link_lifecycle_and_visibility():
    ac = admin_client()
    try:
        aid = agent_user_id()
        suffix = unique_suffix()
        qr = new_qr(ac, aid, f"TK{suffix}")
        vehicle = {**qr["vehicle"], "make": "Maruti", "model": "Swift", "fuel": "Petrol", "cc": 1197,
                   "manufacture_year": 2022, "idv": 500000, "previous_ncb": 20, "policy_expired": False,
                   "vehicle_status": "Registered", "policy_type": "Package"}
        verify_vehicle(ac, qr["id"], vehicle)
        r = calc_internal(ac, qr["id"], [{"insurer": "ICICI Lombard", "od_discount_percent": 20, "pa_owner": False},
                                          {"insurer": "HDFC ERGO", "od_discount_percent": 20, "pa_owner": False}])
        assert r.status_code == 200, r.text
        d = r.json()["request"]
        icici_qid = next(q["id"] for q in d["quotes"] if q["insurer"] == "ICICI Lombard")
        hdfc_qid = next(q["id"] for q in d["quotes"] if q["insurer"] == "HDFC ERGO")

        # approve + share only ICICI; leave HDFC unapproved/unshared
        assert ac.post(f"/quote-requests/{qr['id']}/quotes/{icici_qid}/status", json={"status": "approval_pending"}).status_code == 200
        assert ac.post(f"/quote-requests/{qr['id']}/quotes/{icici_qid}/status", json={"status": "approved"}).status_code == 200
        r = ac.post(f"/quote-requests/{qr['id']}/share", json={"quote_ids": [icici_qid], "message": "internal note should never reach the customer"})
        assert r.status_code == 200, r.text

        # create the tracking link
        r = ac.post(f"/quote-requests/{qr['id']}/track-link")
        assert r.status_code == 200, r.text
        token = r.json()["token"] if "token" in r.json() else r.json().get("url", "").rsplit("/", 1)[-1]
        assert token

        import httpx
        from .conftest import API_URL
        pub = httpx.Client(base_url=API_URL, timeout=30.0)  # no cookies at all -> public
        try:
            r = pub.get(f"/track/{token}")
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["number"] == qr["number"]
            assert len(body["steps"]) == 7, body["steps"]
            insurers_shown = {q["insurer"] for q in body["quotes"]}
            assert insurers_shown == {"ICICI Lombard"}, f"unshared/unapproved HDFC leaked: {insurers_shown}"
            dump = str(body)
            assert "internal note" not in dump
            assert "documents" not in body and "partner" not in dump.lower().replace("partner contact", "")

            # invalid/short token -> 404
            r = pub.get("/track/short")
            assert r.status_code == 404, r.text

            # turn off
            r = ac.delete(f"/quote-requests/{qr['id']}/track-link")
            assert r.status_code == 200, r.text
            r = pub.get(f"/track/{token}")
            assert r.status_code == 404, r.text
            assert "not valid" in r.json()["detail"].lower()
        finally:
            pub.close()
    finally:
        ac.close()
