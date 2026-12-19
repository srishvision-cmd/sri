"""Manager gets approval reminders: hourly reminder creates an unread bell for the Backoffice user's
manager (Admin), named with the Backoffice user's full name; re-running marks the previous one read
instead of stacking a new one (routers.qr_workspace.remind_pending via POST /cron/qr-pending)."""
import os

from .conftest import admin_client, agent_user_id, calc_internal, new_qr, unique_suffix, verify_vehicle


def _cron_secret() -> str:
    v = os.environ.get("WEBHOOK_CRON_SECRET", "")
    if v:
        return v
    env_path = os.path.join(os.path.dirname(__file__), "..", ".env")
    if os.path.exists(env_path):
        for line in open(env_path):
            if line.strip().startswith("WEBHOOK_CRON_SECRET"):
                return line.split("=", 1)[1].strip().strip('"')
    return ""


CRON_SECRET = _cron_secret()


def test_manager_gets_unread_bell_for_pending_approval_and_does_not_stack():
    ac = admin_client()
    try:
        me = ac.get("/auth/me").json()
        qaadmin_id = me["id"]

        # tscheck backoffice user whose manager is the admin running the reminder
        suffix = unique_suffix()
        r = ac.post("/users", json={"username": f"tscheck_bo_{suffix}", "full_name": f"TSCHECK BO Remind {suffix}",
                                     "role": "backoffice", "branch": "Chennai", "password": "TsCheck@123"})
        assert r.status_code == 200, r.text
        created = r.json()
        bo = created["user"]
        temp_password = created["temp_password"]
        r = ac.patch(f"/users/{bo['id']}", json={"manager_id": qaadmin_id})
        assert r.status_code == 200, r.text
        assert r.json()["manager_id"] == qaadmin_id

        from .conftest import login
        boc = login(bo["username"], temp_password)
        try:
            aid = agent_user_id()
            qr = new_qr(boc, aid, f"RM{suffix}")
            vehicle = {**qr["vehicle"], "make": "Maruti", "model": "Swift", "fuel": "Petrol", "cc": 1197,
                       "manufacture_year": 2022, "idv": 500000, "previous_ncb": 20, "policy_expired": False,
                       "vehicle_status": "Registered", "policy_type": "Package"}
            verify_vehicle(boc, qr["id"], vehicle)
            r = calc_internal(boc, qr["id"], [{"insurer": "ICICI Lombard", "od_discount_percent": 20, "pa_owner": False}])
            assert r.status_code == 200, r.text
            saved = r.json()
            assert saved["saved"], saved
            d = boc.get(f"/quote-requests/{qr['id']}").json()
            assert d["assigned_to_id"] == bo["id"], "calculation should auto-assign the QR to the backoffice user"
            qid = next(q["id"] for q in d["quotes"] if q["insurer"] == "ICICI Lombard")
            r = boc.post(f"/quote-requests/{qr['id']}/quotes/{qid}/status", json={"status": "approval_pending"})
            assert r.status_code == 200, r.text
        finally:
            boc.close()

        # run the hourly reminder twice: Bearer WEBHOOK_CRON_SECRET
        assert CRON_SECRET, "WEBHOOK_CRON_SECRET not set in backend/.env"
        headers = {"Authorization": f"Bearer {CRON_SECRET}"}
        r1 = ac.post("/cron/qr-pending", headers=headers)
        assert r1.status_code == 200, r1.text
        notes = ac.get("/notifications").json()["items"]
        team = [n for n in notes if n["kind"] == "qr_team_approval_digest"]
        assert team, "expected a qr_team_approval_digest notification for the manager"
        latest = team[0]
        assert latest["title"] == "Your team: insurer approvals pending"
        assert bo["full_name"] in latest["body"], latest["body"]
        assert latest["read_at"] is None

        r2 = ac.post("/cron/qr-pending", headers=headers)
        assert r2.status_code == 200, r2.text
        notes2 = ac.get("/notifications").json()["items"]
        team2 = [n for n in notes2 if n["kind"] == "qr_team_approval_digest"]
        newest = team2[0]
        assert newest["id"] != latest["id"], "re-running should create a new notification, not reuse the old id"
        assert bo["full_name"] in newest["body"]
        assert newest["read_at"] is None
        prev = next(n for n in team2 if n["id"] == latest["id"])
        assert prev["read_at"] is not None, "the previous reminder should be marked read instead of stacking"
    finally:
        # deactivate the tscheck fixture user (never delete/alter seed accounts)
        try:
            ac.patch(f"/users/{bo['id']}", json={"active": False})
        except Exception:
            pass
        ac.close()


def test_cron_requires_bearer_secret():
    import httpx
    from .conftest import API_URL
    with httpx.Client(base_url=API_URL, timeout=30.0) as c:
        r = c.post("/cron/qr-pending")
        assert r.status_code == 401, r.text
        r = c.post("/cron/qr-pending", headers={"Authorization": "Bearer wrong-secret"})
        assert r.status_code == 401, r.text
