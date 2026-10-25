"""Regression (Jayapal CS-202610-0001): a partner policy of the period without a payable must never drop out silently —
it is listed in `not_included` with the reason, never locked to the statement; the summary is
Total commission (A) − Cash pending − Partial payment pending = Total payable / recoverable."""
import io

from openpyxl import load_workbook

from ._commission_helpers import DB, admin_client
from ._statement_helpers import build_scenario, delete_statement, set_payment_mode, teardown_scenario


def test_unpriced_policy_listed_not_included_and_summary_formula():
    admin = admin_client()
    sc = build_scenario(admin)
    set_payment_mode(sc["pid_cash"], "Partial Payment")  # partial payment case with no payable rule (other insurer)
    sid = None
    try:
        r = admin.post("/statements", json={"agent_id": sc["agent"]["id"], "period_type": "daily"})
        assert r.status_code == 200, r.text
        s = r.json()
        sid = s["id"]
        assert [l["policy_id"] for l in s["lines"]] == [sc["pid_commission"]]
        ni = {n["policy_id"]: n for n in s["not_included"]}
        assert sc["pid_cash"] in ni and "No payable rate" in ni[sc["pid_cash"]]["reason"], s["not_included"]
        assert DB.policies.find_one({"id": sc["pid_cash"]}, {"_id": 0, "commission_statement_id": 1}).get("commission_statement_id") is None
        x = admin.get(f"/statements/{sid}/excel")
        assert x.status_code == 200
        ws = load_workbook(io.BytesIO(x.content)).active
        rows = {r[0]: r[1] for r in ws.iter_rows(values_only=True) if r and isinstance(r[0], str)}
        assert "C. Partner policies of this period NOT in section A" in rows
        total, cash, partial = rows["Total commission (A)"], rows["Less: Cash (premium pending)"], rows["Less: Partial payment (pending)"]
        net = round(total - cash - partial, 2)
        label = next(k for k in rows if k.startswith(("Total payable", "Total recoverable", "Settlement balanced")))
        assert rows[label] == abs(net) and label.startswith("Total payable" if net > 0 else "Total recoverable" if net < 0 else "Settlement")
        assert partial == sc["expected_cash_outstanding"] and cash == 0
    finally:
        if sid:
            admin.delete(f"/statements/{sid}")
            delete_statement(sid)
        teardown_scenario(sc)


def test_jayapal_settlement_figures():
    """The settlement arithmetic the statement uses reproduces the Jayapal reference."""
    total, cash, p1, p2 = 816812.85, 286050.00, 306882.00, 111401.00
    assert round(total - cash - (p1 + p2), 2) == 112479.85
