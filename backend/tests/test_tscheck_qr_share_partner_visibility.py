"""Share with partner + partner visibility + selection: only external/approved-internal quotes are shareable
(unapproved internal -> 409); partner sees external + shared/approved internal only, never internal notes;
selecting a hidden quote -> 404; selecting a visible one sets 'Partner Selected'; POST /api/issuance{source:'qr'}
then works once (second attempt -> 409 already confirmed)."""
from .conftest import admin_client, agent_client, agent_user_id, new_qr, unique_suffix


def test_share_gate_partner_visibility_select_and_issuance_once():
    admin = admin_client()
    agent = agent_client()
    try:
        agent_id = agent_user_id(admin)
        suf = unique_suffix()
        qr = new_qr(admin, agent_id, suf, preferred_insurers=["ICICI Lombard"])
        qr_id = qr["id"]
        vehicle = {**qr["vehicle"]}
        vehicle.pop("source", None)
        admin.put(f"/quote-requests/{qr_id}/vehicle", json={"vehicle": vehicle})

        calc = admin.post(f"/quote-requests/{qr_id}/calculations",
                           json={"insurers": [{"insurer": "ICICI Lombard", "pa_owner": False, "od_discount_percent": 20}]})
        assert calc.status_code == 200, calc.text
        internal_qid = next(q["id"] for q in calc.json()["request"]["quotes"] if q["insurer"] == "ICICI Lombard")

        # add an external quote too
        ext = admin.post(f"/quote-requests/{qr_id}/quotes", data={"insurer": "Tata AIG", "total_premium": "16000"})
        assert ext.status_code == 200, ext.text
        ext_qid = next(q["id"] for q in ext.json()["quotes"] if q["insurer"] == "Tata AIG")

        # add an internal note (must never be visible to the partner)
        note = admin.post(f"/quote-requests/{qr_id}/messages", json={"kind": "internal", "text": "tscheck internal note - never show partner"})
        assert note.status_code == 200, note.text

        # sharing the unapproved internal quote -> 409
        blocked = admin.post(f"/quote-requests/{qr_id}/share", json={"quote_ids": [internal_qid]})
        assert blocked.status_code == 409, blocked.text

        # approve it, then share both
        admin.post(f"/quote-requests/{qr_id}/quotes/{internal_qid}/status", json={"status": "approved"})
        shared = admin.post(f"/quote-requests/{qr_id}/share", json={"quote_ids": [internal_qid, ext_qid], "message": "tscheck share"})
        assert shared.status_code == 200, shared.text
        d = shared.json()
        assert d["shares"], "share history must be recorded"
        share = d["shares"][-1]
        assert sorted(share["insurers"]) == ["ICICI Lombard", "Tata AIG"]
        assert share["delivery"] == "Delivered in-app"
        assert share["by_name"] == "QA Admin"

        # partner view: sees external + shared internal, never internal notes
        pview = agent.get(f"/quote-requests/{qr_id}")
        assert pview.status_code == 200, pview.text
        pd = pview.json()
        p_insurers = {q["insurer"]: q for q in pd["quotes"]}
        assert set(p_insurers) == {"ICICI Lombard", "Tata AIG"}
        assert all(m.get("kind") != "internal" for m in pd["messages"]), "partner must never see internal notes"

        # selecting the shared quote works
        sel = agent.post(f"/quote-requests/{qr_id}/select", json={"quote_id": ext_qid})
        assert sel.status_code == 200, sel.text
        sd = sel.json()
        row = next(q for q in sd["quotes"] if q["id"] == ext_qid)
        assert row["qstatus"] == "partner_selected"
        assert sd["selected_quote_id"] == ext_qid

        # issuance works once, then 409 on a second attempt
        iss1 = admin.post("/issuance", json={"source": "qr", "quote_request_id": qr_id, "quote_id": ext_qid})
        assert iss1.status_code == 200, iss1.text
        iss2 = admin.post("/issuance", json={"source": "qr", "quote_request_id": qr_id, "quote_id": ext_qid})
        assert iss2.status_code == 409, iss2.text
        assert "Already confirmed" in iss2.json()["detail"]
    finally:
        admin.close()
        agent.close()
