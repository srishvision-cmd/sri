"""Document verification: POST /quote-requests/{id}/docs/{fid}/check sets a per-file 'Verified by'/rejected badge,
rejecting requires a reason, and a 'Document verified · RC Front' timeline entry is recorded."""
from .conftest import admin_client, agent_user_id, new_qr, unique_suffix


def test_document_verify_and_reject_requires_reason():
    admin = admin_client()
    try:
        agent_id = agent_user_id(admin)
        suf = unique_suffix()
        qr = new_qr(admin, agent_id, suf)
        qr_id = qr["id"]
        bundle = admin.get(f"/quote-docs/{qr['bundle_id']}")
        assert bundle.status_code == 200, bundle.text
        fid = bundle.json()["files"][0]["id"]

        # reject without reason -> 400
        bad = admin.post(f"/quote-requests/{qr_id}/docs/{fid}/check", json={"status": "rejected"})
        assert bad.status_code == 400, bad.text
        assert "why" in bad.json()["detail"].lower()

        # verify -> badge + timeline entry
        r = admin.post(f"/quote-requests/{qr_id}/docs/{fid}/check", json={"status": "verified"})
        assert r.status_code == 200, r.text
        d = r.json()
        check = d["doc_checks"][fid]
        assert check["status"] == "verified"
        assert check["by_name"] == "QA Admin"
        assert any("Document verified" in ev["event"] and "RC Front" in ev["event"] for ev in d["timeline"])

        # reject with reason updates the badge
        r2 = admin.post(f"/quote-requests/{qr_id}/docs/{fid}/check", json={"status": "rejected", "remarks": "blurred scan"})
        assert r2.status_code == 200, r2.text
        d2 = r2.json()
        assert d2["doc_checks"][fid]["status"] == "rejected"
        assert d2["doc_checks"][fid]["remarks"] == "blurred scan"
    finally:
        admin.close()
