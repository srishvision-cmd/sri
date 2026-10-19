"""Criterion: group margins and partner rules stay consistent.

- A partner's own payable rule overrides the group only for its own company / product: the partner stays in the group
  (no whole-group removal, no frozen copies) and other companies still follow the group margin.
- The payable (to partners) grid marks manual group rules the payout engine ignores (a group margin line covers them).
- The margin grid exposes OD / TP overrides, and derive_payable uses them (OD −21 on OD 27 → 6%, not 21%).
"""
from ._commission_helpers import (
    admin_client, create_agent, create_group, delete_group, delete_rule, delete_user, rule_body, uniq,
)

PC = "Private Car"
PKG = "Private Car Package"


def _line(insurer: str, margin: float, **kw) -> dict:
    return {"insurer": insurer, "product_type": PC, "margin": margin, **kw}


def _rule(admin, rule_ids: list, kind: str, insurer: str, **kw) -> dict:
    r = admin.post("/commission/rules", json=rule_body(kind, uniq(kind), insurer=insurer, products=[PKG], **kw))
    assert r.status_code == 200, r.text
    rule_ids.append(r.json()["id"])
    return r.json()


def test_partner_rule_overrides_only_its_scope_and_keeps_group():
    admin = admin_client()
    group = create_group(admin, uniq("grp")[:30])
    agent = create_agent(admin, agent_group=group["name"])
    co_x, co_y = uniq("cox"), uniq("coy")
    rule_ids = []
    try:
        r = admin.put(f"/agent-groups/{group['id']}/margins", json={"margins": [_line(co_x, 6), _line(co_y, 6)]})
        assert r.status_code == 200, r.text
        for co in (co_x, co_y):
            _rule(admin, rule_ids, "receivable", co, od_percent=27)
        # the partner gets an own rule for company X only
        _rule(admin, rule_ids, "payable", co_x, agent_id=agent["id"], od_percent=20)

        me = next(u for u in admin.get("/users").json() if u["id"] == agent["id"])
        assert me["agent_group"] == group["name"], "partner must stay in the group"

        rows = {x["insurer"]: x for x in admin.get(f"/commission/agent-payables/{agent['id']}").json()["rows"] if x["insurer"] in (co_x, co_y)}
        assert rows[co_x]["source"] == "agent_rule" and rows[co_x]["payable"]["od_percent"] == 20, rows[co_x]
        assert rows[co_y]["source"] == "group_margin" and rows[co_y]["payable"]["od_percent"] == 21, rows[co_y]
    finally:
        for rid in rule_ids:
            delete_rule(rid)
        delete_user(agent["username"])
        delete_group(group["id"])


def test_compare_marks_manual_group_rule_overridden_by_margin_line():
    admin = admin_client()
    group = create_group(admin, uniq("grp")[:30])
    co = uniq("co")
    rule_ids = []
    try:
        assert admin.put(f"/agent-groups/{group['id']}/margins", json={"margins": [_line(co, 6)]}).status_code == 200
        _rule(admin, rule_ids, "receivable", co, od_percent=27)
        _rule(admin, rule_ids, "payable", co, agent_group=group["name"], od_percent=6)  # stale manual rule

        row = next(x for x in admin.get("/commission/compare").json() if x["insurer"] == co)
        manual = [p for p in row["payables"] if p["source"] == "rule" and p["label"].startswith(f"Group {group['name']}")]
        derived = [p for p in row["payables"] if p["source"] == "group_margin"]
        assert len(manual) == 1 and "not used" in manual[0]["label"], manual
        assert len(derived) == 1 and derived[0]["rates"]["od_percent"] == 21, derived
    finally:
        for rid in rule_ids:
            delete_rule(rid)
        delete_group(group["id"])


def test_margin_grid_exposes_od_override_and_engine_uses_it():
    admin = admin_client()
    group = create_group(admin, uniq("grp")[:30])
    co = uniq("co")
    try:
        assert admin.put(f"/agent-groups/{group['id']}/margins", json={"margins": [_line(co, 6, od_margin=21)]}).status_code == 200
        row = next(x for x in admin.get("/commission/margin-grid").json()["rows"] if x["insurer"] == co)
        assert row["margins"][group["name"]] == 6
        assert row["od_margin"][group["name"]] == 21, row  # the page must show what the payout will use
    finally:
        delete_group(group["id"])


def test_derive_payable_od_margin_is_points_kept():
    from lib.commission import derive_payable
    rec = {"od_percent": 27, "tp_percent": None, "net_percent": None, "odtp_percent": None, "flat_amount": None}
    assert derive_payable(rec, 6)["od_percent"] == 21  # plain margin
    assert derive_payable(rec, {"margin": 6, "od_margin": 21})["od_percent"] == 6  # OD override = points kept, not the payable
    assert derive_payable(rec, {"margin": 6, "od_margin": None})["od_percent"] == 21
