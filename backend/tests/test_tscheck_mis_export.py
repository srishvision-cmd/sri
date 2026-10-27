import pytest
"""MIS export criterion: CSV/XLSX export respects role scoping and filters.
agt1001 export contains only AGT1001 rows; admin export with agent filter restricts to that agent."""
import csv
import io

import httpx
from openpyxl import load_workbook

from .conftest import API_URL


def _login(username, password):
    c = httpx.Client(base_url=API_URL, timeout=30.0)
    r = c.post("/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return c


@pytest.fixture(scope="module", autouse=True)
def _own_policy():
    """The legacy-mapped test partner needs at least one policy of its own (old demo data is gone)."""
    from ._commission_helpers import DB, delete_policy, insert_policy
    u = DB.users.find_one({"username": "tscagt1001"}, {"_id": 0})
    pid = insert_policy({"id": u["id"], "full_name": u["full_name"], "agent_code": u["agent_code"], "branch": u["branch"]}, "TATA AIG")
    yield
    delete_policy(pid)


def test_agent_csv_export_scoped_to_own_policies():
    c = _login("agt1001", "Agent@123")
    resp = c.get("/mis/export", params={"format": "csv"})
    assert resp.status_code == 200, resp.text
    assert "csv" in resp.headers.get("content-type", "").lower() or resp.text.count(",") > 0
    rows = list(csv.reader(io.StringIO(resp.content.decode("utf-8-sig"))))
    assert len(rows) > 1  # header + at least one data row
    header = rows[0]
    agent_col = next((i for i, h in enumerate(header) if h in ("Partner Name", "Agent Name")), None)
    assert agent_col is not None, header
    for row in rows[1:]:
        assert row[agent_col] == "TsCheck Agent 1001", row  # legacy agt1001 login → test partner
    c.close()


def test_admin_xlsx_export_with_agent_filter_is_valid_xlsx():
    c = _login("admin", "Admin@123")
    agents_resp = c.get("/agents")
    assert agents_resp.status_code == 200, agents_resp.text
    agt1002 = next(a for a in agents_resp.json() if a["username"] == "agt1002")
    resp = c.get("/mis/export", params={"format": "xlsx", "agent_id": agt1002["id"]})
    assert resp.status_code == 200, resp.text
    content_type = resp.headers.get("content-type", "")
    assert "spreadsheet" in content_type or "octet-stream" in content_type, content_type
    wb = load_workbook(io.BytesIO(resp.content))
    ws = wb.active
    rows = list(ws.iter_rows(values_only=True))
    assert len(rows) > 1
    header = [str(h) for h in rows[0]]
    agent_col = next((i for i, h in enumerate(header) if h in ("Partner Name", "Agent Name")), None)
    assert agent_col is not None, header
    for row in rows[1:]:
        assert row[agent_col] == agt1002["full_name"], row
    c.close()
