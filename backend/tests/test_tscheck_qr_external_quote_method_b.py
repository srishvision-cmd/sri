"""Method B external insurer quote: POST /quote-requests/{id}/quotes (multipart) with file + insurer, ref no.,
quote date, validity, OD/TP/add-on/GST/total, remarks -> row 'External Insurer Quote' / 'External Quote Received'."""
from .conftest import admin_client, agent_user_id, make_pdf, new_qr, unique_suffix


def test_external_insurer_quote_upload_creates_external_row():
    admin = admin_client()
    try:
        agent_id = agent_user_id(admin)
        suf = unique_suffix()
        qr = new_qr(admin, agent_id, suf, preferred_insurers=["Tata AIG"])
        qr_id = qr["id"]
        pdf = make_pdf("/tmp/tscheck_quote_fixture.pdf")
        with open(pdf, "rb") as fh:
            r = admin.post(f"/quote-requests/{qr_id}/quotes", data={
                "insurer": "Tata AIG", "total_premium": "18500", "idv": "500000", "od_premium": "12000",
                "tp_premium": "3400", "addon_premium": "600", "gst": "2500", "covers": "Zero Dep, RSA",
                "policy_type": "Package", "valid_until": "2026-12-31", "insurer_ref": "TATA-REF-001",
                "quote_date": "2026-12-19", "remarks": "tscheck external quote",
            }, files={"file": ("quote.pdf", fh, "application/pdf")})
        assert r.status_code == 200, r.text
        d = r.json()
        row = next(q for q in d["quotes"] if q["insurer"] == "Tata AIG")
        assert row["method"] == "external"
        assert row["qstatus"] == "external_received"
        assert row["has_file"] is True
        assert row["file_name"] == "quote.pdf"
        assert row["total_premium"] == 18500
        assert row["insurer_ref"] == "TATA-REF-001"
        assert d["status"] == "working"

        # missing total premium -> 400
        bad = admin.post(f"/quote-requests/{qr_id}/quotes", data={"insurer": "Tata AIG", "total_premium": "0"})
        assert bad.status_code == 400, bad.text

        # the uploaded file is retrievable inline (preview)
        fr = admin.get(f"/quote-requests/{qr_id}/quotes/{row['id']}/file")
        assert fr.status_code == 200
        assert fr.headers["content-type"] == "application/pdf"
    finally:
        admin.close()
