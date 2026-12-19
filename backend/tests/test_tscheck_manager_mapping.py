"""Manager mapping for Backoffice users: PATCH /api/users/{id} persists manager_id (must be an active
Admin user); a non-admin manager id is rejected with 400; "" clears it. The dropdown/field itself is
admin-only UI for backoffice users (covered by the browser check users-manager-mapping-persists)."""
from .conftest import admin_client, unique_suffix


def test_manager_id_persists_and_rejects_non_admin():
    ac = admin_client()
    try:
        me = ac.get("/auth/me").json()
        qaadmin_id = me["id"]

        suffix = unique_suffix()
        r = ac.post("/users", json={"username": f"tscheck_mgr_{suffix}", "full_name": f"TSCHECK Mgr Test {suffix}",
                                     "role": "backoffice", "branch": "Chennai", "password": "TsCheck@123"})
        assert r.status_code == 200, r.text
        bo = r.json()["user"]

        # valid: active Admin user
        r = ac.patch(f"/users/{bo['id']}", json={"manager_id": qaadmin_id})
        assert r.status_code == 200, r.text
        assert r.json()["manager_id"] == qaadmin_id

        # invalid: non-admin user (an agent) -> 400
        agents = ac.get("/users").json()
        agent = next(u for u in agents if u["role"] == "agent" and u["active"])
        r = ac.patch(f"/users/{bo['id']}", json={"manager_id": agent["id"]})
        assert r.status_code == 400, r.text
        assert "Manager must be an active Admin user" in r.json()["detail"]
        # rejection must not have overwritten the previously-persisted value
        fresh = next(u for u in ac.get("/users").json() if u["id"] == bo["id"])
        assert fresh["manager_id"] == qaadmin_id

        # clearing with "" removes it
        r = ac.patch(f"/users/{bo['id']}", json={"manager_id": ""})
        assert r.status_code == 200, r.text
        assert r.json()["manager_id"] is None
    finally:
        try:
            ac.patch(f"/users/{bo['id']}", json={"active": False})
        except Exception:
            pass
        ac.close()
