"""PA to Owner in preview: POST /api/calculator/preview for Private Car with ICICI Lombard and
pa_owner=true gives status ok with breakdown.pa_owner 599 (the preview-only PA rate added for ICICI);
HDFC ERGO stays "incomplete" (no PA rate configured for it) — expected, Admin enters the rest."""
from .conftest import admin_client


def _vehicle(reg_suffix: str) -> dict:
    return {
        "product_type": "Private Car", "product_code": "Private Car Package", "policy_type": "Package",
        "customer_name": f"TEST_ PA Owner {reg_suffix}", "reg_no": f"TN09PA{reg_suffix}",
        "make": "Maruti", "model": "Swift", "fuel": "Petrol", "cc": 1197, "manufacture_year": 2021,
        "idv": 450000, "previous_ncb": 25, "vehicle_status": "Registered",
    }


def test_icici_pa_owner_599_hdfc_incomplete():
    ac = admin_client()
    try:
        body = {"vehicle": _vehicle("599"), "insurers": [
            {"insurer": "ICICI Lombard", "od_discount_percent": 20, "pa_owner": True},
            {"insurer": "HDFC ERGO", "od_discount_percent": 20, "pa_owner": True},
        ]}
        r = ac.post("/calculator/preview", json=body)
        assert r.status_code == 200, r.text
        quotes = {q["insurer"]: q for q in r.json()["quotes"]}
        icici = quotes["ICICI Lombard"]
        assert icici["status"] == "ok", icici
        assert icici["breakdown"]["pa_owner"] == 599

        hdfc = quotes["HDFC ERGO"]
        assert hdfc["status"] == "incomplete", hdfc
        assert any("PA to Owner" in reason for reason in hdfc["reasons"]), hdfc["reasons"]
    finally:
        ac.close()
