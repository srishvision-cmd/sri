"""Vehicle data verification keeps the original submitted data; PUT /api/quote-requests/{id}/vehicle stores a
verified copy + correction history, and the calculator-blocking 400 fires until it is done."""
from .conftest import admin_client, agent_user_id, new_qr, unique_suffix


def test_vehicle_verify_keeps_original_and_records_history():
    admin = admin_client()
    try:
        agent_id = agent_user_id(admin)
        suf = unique_suffix()
        qr = new_qr(admin, agent_id, suf)
        qr_id = qr["id"]
        original_reg = qr["vehicle"]["reg_no"]
        assert qr["vehicle_verified"] is None

        # calculation is blocked before verification
        r = admin.post(f"/quote-requests/{qr_id}/calculations", json={"insurers": [{"insurer": "ICICI Lombard"}]})
        assert r.status_code == 400, r.text
        assert "Verify the vehicle data" in r.json()["detail"]

        # verify with one corrected field (make) — original submitted vehicle must stay untouched
        vehicle = {**qr["vehicle"]}
        vehicle.pop("source", None)
        vehicle["make"] = "Hyundai"  # correction
        out = admin.put(f"/quote-requests/{qr_id}/vehicle", json={"vehicle": vehicle})
        assert out.status_code == 200, out.text
        d = out.json()
        assert d["vehicle"]["make"] == "Maruti", "original submitted vehicle must be unchanged"
        assert d["vehicle"]["reg_no"] == original_reg
        assert d["vehicle_verified"]["make"] == "Hyundai"
        assert d["vehicle_verified_by_name"] == "QA Admin"
        assert d["vehicle_verified_at"]
        hist = d["vehicle_history"]
        assert hist, "correction history must record the change"
        last = hist[-1]
        assert last["changes"].get("make") == ["Maruti", "Hyundai"], last["changes"]

        # now calculation is allowed (not asserting success here — covered by the calc-method test)
        r2 = admin.post(f"/quote-requests/{qr_id}/calculations", json={"insurers": [{"insurer": "ICICI Lombard"}]})
        assert r2.status_code != 400 or "Verify the vehicle" not in r2.text
    finally:
        admin.close()
