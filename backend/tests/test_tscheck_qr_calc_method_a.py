"""Method A internal calculation: /quote-requests/{id}/calculations reuses the existing calculator engine
(/api/calculator/preview) and only saves insurers with a complete premium (Q- quotation + 'Internally Calculated' rows)."""
from .conftest import admin_client, agent_user_id, new_qr, unique_suffix


def test_internal_calculation_saves_complete_insurers_and_rejects_when_none_complete():
    admin = admin_client()
    try:
        agent_id = agent_user_id(admin)
        suf = unique_suffix()
        qr = new_qr(admin, agent_id, suf)
        qr_id = qr["id"]
        vehicle = {**qr["vehicle"]}
        vehicle.pop("source", None)
        v = admin.put(f"/quote-requests/{qr_id}/vehicle", json={"vehicle": vehicle})
        assert v.status_code == 200, v.text

        # With PA to Owner ticked (default True) and no PA-to-Owner master in this preview DB, insurers are
        # Incomplete and nothing should be saved -> 400, no quotes added.
        r_incomplete = admin.post(f"/quote-requests/{qr_id}/calculations",
                                   json={"insurers": [{"insurer": "ICICI Lombard", "pa_owner": True, "od_discount_percent": 20}]})
        assert r_incomplete.status_code == 400, r_incomplete.text
        assert "PA to Owner" in r_incomplete.json()["detail"]
        after_incomplete = admin.get(f"/quote-requests/{qr_id}")
        assert after_incomplete.json()["quotes"] == [], "a 400 save must not write any quote row"

        # Untick PA to Owner -> complete premium, saved as internal / calculated
        r_ok = admin.post(f"/quote-requests/{qr_id}/calculations",
                          json={"insurers": [{"insurer": "ICICI Lombard", "pa_owner": False, "od_discount_percent": 20},
                                              {"insurer": "HDFC ERGO", "pa_owner": False, "od_discount_percent": 20}]})
        assert r_ok.status_code == 200, r_ok.text
        out = r_ok.json()
        assert sorted(out["saved"]) == ["HDFC ERGO", "ICICI Lombard"]
        assert out["calc_number"].startswith("Q-")
        d = out["request"]
        rows = {q["insurer"]: q for q in d["quotes"]}
        assert set(rows) == {"ICICI Lombard", "HDFC ERGO"}
        for ins, row in rows.items():
            assert row["method"] == "internal"
            assert row["qstatus"] == "calculated"
            assert row["total_premium"] > 0
            assert row["calc_number"] == out["calc_number"]
        assert d["status"] == "working"
    finally:
        admin.close()
