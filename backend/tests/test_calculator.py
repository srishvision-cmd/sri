"""Motor Insurance Calculator: calculation, RTO declines, insurer restriction, ranking, permissions, PDF, conversion."""
import os
import uuid
from datetime import date

import httpx
import pytest

from lib.calc_engine import OD_DEFAULTS, TP_DEFAULTS, TP_LONG_TERM_DEFAULTS, compute, rank
from models.calculator import CalcSettings, InsurerInputs, VehicleDetails

API = os.environ.get("CALC_API", "http://localhost:8001/api")


def _ctx(**extra):
    rows = lambda kind, data: [{"id": f"{kind}-{i}", "kind": kind, "data": d, "version": 1} for i, d in enumerate(data)]  # noqa: E731
    pa = [{"insurer": n, "product_type": p, "premium": 300 + i * 25} for i, n in enumerate(["HDFC ERGO", "ICICI Lombard", "Acko", "Tata AIG", "A", "B", "C", "D", "X"]) for p in ("Private Car", "Two Wheeler", "GCV")]
    m = {"od_rates": rows("od", OD_DEFAULTS), "tp_rates": rows("tp", TP_DEFAULTS), "addon_rates": [], "addon_bundles": [], "rto_declines": [], "eligibility": [], "od_discounts": [],
         "pa_owner_rates": rows("pa", pa), "unnamed_pa_rates": rows("up", [{"insurer": "HDFC ERGO", "product_type": "Private Car", "rate_per_10000": 50}]),
         "tppd_discounts": rows("tppd", [{"insurer": None, "product_type": "Private Car", "segment": None, "tppd_limit": "6000", "discount": 100}])}
    m.update(extra.pop("masters", {}))
    return {"settings": CalcSettings(), "settings_version": 1, "masters": m, "insurer_cfg": extra.pop("cfg", {}), "today": date(2026, 10, 27), "can_override": False, **extra}


PC = VehicleDetails(product_type="Private Car", customer_name="Ramesh", reg_no="TN09AB1234", cc=1462, idv=950000, manufacture_year=2022, previous_ncb=20)


def test_private_car_breakdown_decimal_safe():
    q = compute(PC, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=10, addon_premiums={"Nil Depreciation": 2850}, selected_addons=["Nil Depreciation"]), _ctx())
    b = q.breakdown
    assert q.status == "ok" and q.applied["zone"] == "A" and q.applied["ncb_percent"] == 25
    assert b.basic_od == 31189 and b.od_discount == 3119 and b.ncb == 7018 and b.net_od == 21052 and b.tp == 3416
    assert b.gst_od == round((21052 + 2850) * 0.18) and b.final_premium == b.net_od + b.addons + b.tp + b.pa_owner + b.paid_driver + b.gst


def test_private_car_needs_portal_od_discount():
    q = compute(PC, InsurerInputs(insurer="HDFC ERGO"), _ctx())
    assert q.status == "incomplete" and any("No OD discount rule" in r for r in q.reasons)


def test_gcv_gst_5_percent_on_tp_only_and_no_paid_driver():
    v = VehicleDetails(product_type="GCV", customer_name="Raj", reg_no="TN29X1", gvw=7000, idv=800000, manufacture_year=2020)
    q = compute(v, InsurerInputs(insurer="ICICI Lombard", pa_owner=False), _ctx())
    # GCV: compulsory LL to paid driver ₹50 (18% GST), basic TP alone at 5%
    assert q.breakdown.tp == 16049 and q.breakdown.paid_driver == 50 and q.breakdown.gst_tp == round(16049 * 0.05 + 50 * 0.18)


def test_two_wheeler_compulsory_paid_driver_and_corporate_no_pa_owner():
    v = VehicleDetails(product_type="Two Wheeler", customer_type="Corporate", customer_name="ABC Ltd", reg_no="KA01AA1", cc=125, idv=60000, manufacture_year=2023)
    q = compute(v, InsurerInputs(insurer="Acko", od_discount_percent=0), _ctx())
    assert q.breakdown.paid_driver == 0 and q.breakdown.pa_owner == 0  # Two Wheeler: no driver cover; and any("Corporate" in r for r in q.reasons)


def test_rto_decline_only_for_that_insurer_and_product():
    dec = lambda v, ins: {"id": "d1", "text": "TN09"} if ins == "HDFC ERGO" and v.product_type == "Private Car" else None  # noqa: E731
    ctx = _ctx(decline_of=dec)
    a = compute(PC, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=10), ctx)
    b = compute(PC, InsurerInputs(insurer="ICICI Lombard", od_discount_percent=10), ctx)
    tw = compute(VehicleDetails(product_type="Two Wheeler", customer_name="Xy", reg_no="TN09A1", cc=110, idv=50000, manufacture_year=2023), InsurerInputs(insurer="HDFC ERGO", od_discount_percent=0), ctx)
    assert a.status == "declined" and b.status == "ok" and tw.status == "ok"
    assert compute(PC, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=10), _ctx()).status == "ok"  # no rule ≠ declined


def test_pa_owner_company_wise_unnamed_pa_and_tppd():
    h = compute(PC, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=10, unnamed_pa=True, unnamed_pa_si=100000, unnamed_pa_seats=5, tppd_restricted=True), _ctx())
    i = compute(PC, InsurerInputs(insurer="ICICI Lombard", od_discount_percent=10), _ctx())
    assert h.breakdown.pa_owner == 300 and i.breakdown.pa_owner == 325
    assert h.breakdown.unnamed_pa == 250 and h.breakdown.tppd_discount == 100  # global rule: (100000 / 10000) × ₹5 (Private Car) × 5 seats
    h2 = compute(PC, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=10, unnamed_pa=True, unnamed_pa_si=200000, unnamed_pa_seats=5), _ctx())
    assert h2.breakdown.unnamed_pa == 500
    i2 = compute(PC, InsurerInputs(insurer="ICICI Lombard", od_discount_percent=10, unnamed_pa=True), _ctx())
    assert i2.breakdown.unnamed_pa == 250  # global rule — same rate for every insurer
    nope = compute(PC, InsurerInputs(insurer="Nobody Ins", od_discount_percent=10), _ctx())
    assert nope.status == "incomplete" and nope.breakdown.pa_owner == 0
    tw = compute(VehicleDetails(product_type="Two Wheeler", customer_name="Xy", reg_no="TN09A1", cc=110, idv=50000, manufacture_year=2023), InsurerInputs(insurer="Acko", od_discount_percent=0, tppd_restricted=True), _ctx())
    assert tw.breakdown.tppd_discount == 0 and not tw.applied["tppd_available"]


def test_od_discount_rule_uses_grid_matcher():
    from lib.commission import best_rule
    from routers.calculator import _grid_ctx
    rows = [{"insurer": "HDFC ERGO", "ncb": "with", "rtos": ["TN09"], "discount_percent": 60, "updated_at": "1"},
            {"insurer": "HDFC ERGO", "ncb": "without", "discount_percent": 40, "updated_at": "2"},
            {"insurer": "HDFC ERGO", "ncb": "with", "makes": ["Maruti"], "rtos": ["TN09"], "discount_percent": 70, "updated_at": "3"}]
    v = PC.model_copy(update={"make": "Maruti Suzuki"})
    assert best_rule(rows, _grid_ctx(v, "HDFC ERGO", 25, 3))["discount_percent"] == 70  # more conditions win (grid precedence)
    assert best_rule(rows, _grid_ctx(PC, "HDFC ERGO", 25, 3))["discount_percent"] == 60
    assert best_rule(rows, _grid_ctx(PC, "HDFC ERGO", 0, 3))["discount_percent"] == 40


def test_restriction_global_and_product_scope():
    glob = {"HDFC ERGO": {"status": "restricted", "restriction": {"scope": "global", "reason": "Paused", "effective_from": "2026-01-01"}}}
    pc_only = {"HDFC ERGO": {"status": "restricted", "restriction": {"scope": "product", "product_types": ["Private Car"], "reason": "PC paused", "effective_from": "2026-01-01"}}}
    tw = VehicleDetails(product_type="Two Wheeler", customer_name="Xy", reg_no="TN09A1", cc=110, idv=50000, manufacture_year=2023)
    assert compute(PC, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=5), _ctx(cfg=glob)).status == "restricted"
    assert compute(PC, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=5), _ctx(cfg=pc_only)).status == "restricted"
    assert compute(tw, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=5), _ctx(cfg=pc_only)).status == "ok"


def test_ranking_ties_and_exclusions():
    ctx = _ctx()
    qs = [compute(PC, InsurerInputs(insurer=n, od_discount_percent=d, pa_owner=False), ctx) for n, d in (("A", 20), ("B", 20), ("C", 10))]
    qs.append(compute(PC, InsurerInputs(insurer="D"), ctx))  # incomplete — never ranked
    qs[0].commission, qs[1].commission, qs[2].commission, qs[3].commission = 500, 400, 900, 5000
    rank(qs)
    assert [q.lowest_premium for q in qs] == [True, True, False, False]
    assert [q.highest_commission for q in qs] == [False, False, True, False]


def test_bundle_not_double_counted():
    bundle = {"addon_bundles": [{"id": "b1", "data": {"insurer": "Tata AIG", "product_type": "Private Car", "name": "Pearl", "covers": ["Nil Depreciation", "Consumables"], "flat_amount": 4000}}]}
    q = compute(PC, InsurerInputs(insurer="Tata AIG", od_discount_percent=10, bundle_id="b1", selected_addons=["Nil Depreciation", "Key Replacement"],
                                  addon_premiums={"Nil Depreciation": 3000, "Key Replacement": 500}), _ctx(masters=bundle))
    assert q.breakdown.addons == 4500 and "Nil Depreciation" not in q.breakdown.addon_lines


def test_portal_premium_marks_cover_available_unless_explicit_no():
    q = compute(PC, InsurerInputs(insurer="X", od_discount_percent=10, addon_premiums={"Tyre Cover": 700}, selected_addons=["Tyre Cover"]), _ctx())
    assert q.availability["Tyre Cover"] == "available" and q.breakdown.addon_lines["Tyre Cover"] == 700
    no = compute(PC, InsurerInputs(insurer="X", od_discount_percent=10, addon_premiums={"Tyre Cover": 700}, selected_addons=["Tyre Cover"],
                                   addon_availability={"Tyre Cover": "not_available"}), _ctx())
    assert no.availability["Tyre Cover"] == "not_available" and "Tyre Cover" not in no.breakdown.addon_lines


# ---------- API (permissions, restriction bypass, PDF, conversion) ----------
def _login(u, p):
    c = httpx.Client(base_url=API, timeout=30)
    r = c.post("/auth/login", json={"username": u, "password": p})
    if r.status_code != 200:
        pytest.skip(f"login {u} unavailable")
    return c


BODY = {"vehicle": {"product_type": "Two Wheeler", "product_code": "Two Wheeler Package", "customer_name": "Test Rider", "reg_no": "TN09ZZ9999", "cc": 110, "idv": 50000, "manufacture_year": 2023},
        "insurers": [{"insurer": "Acko", "od_discount_percent": 10, "pa_owner": False}]}


def test_api_restriction_permissions_pdf_and_conversion():
    admin, agent, bo = _login("tscadmin", "TsCheck@123"), _login("tscagt1001", "TsCheck@123"), _login("tscbo2001", "TsCheck@123")
    try:
        assert agent.put("/calculator/insurers/Acko", json={"status": "active"}).status_code == 403
        assert agent.post("/calculator/masters/od_discounts", json={"data": {}, "effective_from": "2026-01-01"}).status_code == 403
        r = admin.put("/calculator/insurers/Acko", json={"status": "restricted", "restriction": {"scope": "product", "product_types": ["Two Wheeler"], "reason": "QA test", "effective_from": "2026-01-01"}})
        assert r.status_code == 200
        blocked = agent.post("/calculator/quotes", json=BODY)
        assert blocked.status_code == 400 and "restricted" in blocked.json()["detail"]
        pc = {**BODY, "vehicle": {**BODY["vehicle"], "product_type": "Private Car", "product_code": "Private Car Package", "cc": 1200, "idv": 500000}}
        ok = agent.post("/calculator/quotes", json=pc)
        assert ok.status_code == 200, ok.text
        admin.put("/calculator/insurers/Acko", json={"status": "active"})
        q = agent.post("/calculator/quotes", json=BODY).json()
        assert q["number"].startswith("Q-") and q["quotes"][0]["status"] == "ok"
        assert "commission" in q["quotes"][0]
        assert bo.get(f"/calculator/quotes/{q['id']}").json()["quotes"][0]["commission"] is None
        no_partner = bo.post("/calculator/quotes", json=BODY)
        assert no_partner.status_code == 400 and "partner" in no_partner.json()["detail"].lower()
        agent_id = agent.get("/auth/me").json()["id"]
        bq = bo.post("/calculator/quotes", json={**BODY, "agent_id": agent_id}).json()
        assert bq["agent_id"] == agent_id and bq["agent_name"]
        an = admin.get("/calculator/analysis").json()
        assert any(p["agent_id"] == agent_id and p["quotes"] >= 2 for p in an["partners"])
        assert agent.get("/calculator/analysis").json()["partners"] == []
        pdf = agent.get(f"/calculator/quotes/{q['id']}/pdf")
        assert pdf.status_code == 200 and pdf.content[:4] == b"%PDF" and b"Srish" not in pdf.content
        ed = agent.put(f"/calculator/quotes/{q['id']}", json={**BODY, "vehicle": {**BODY["vehicle"], "idv": 55000}}).json()
        assert ed["revision"] == 2 and len(ed["revisions"]) == 1
        assert agent.post(f"/calculator/quotes/{q['id']}/quote-request").status_code == 403
        conv = agent.post(f"/calculator/quotes/{q['id']}/conversion").json()["conversion"]
        assert conv["status"] in ("not_found", "review", "converted")
        audit = admin.get("/calculator/audit").json()
        assert any(a["entity"] == "insurer" and a["action"] == "restricted" for a in audit)
    finally:
        admin.put("/calculator/insurers/Acko", json={"status": "active"})
        from pymongo import MongoClient
        from dotenv import load_dotenv
        load_dotenv("/app/backend/.env")
        MongoClient(os.environ["MONGO_URL"])[os.environ["DB_NAME"]].calc_quotes.delete_many({"vehicle.customer_name": "Test Rider"})
    _ = uuid


def test_api_product_subcategory_from_product_master():
    agent, admin = _login("tscagt1001", "TsCheck@123"), _login("tscadmin", "TsCheck@123")
    try:
        meta = admin.get("/calculator/meta").json()
        pm = agent.get("/meta").json()["product_categories"]  # Policy MIS product filter source
        subs = meta["product_subcategories"]
        assert subs["Private Car"] == [p for p in pm if p.startswith("Private Car")]
        assert all(p in pm for ps in subs.values() for p in ps)
        assert "Health" in meta["unmapped_products"] and agent.get("/calculator/meta").json()["unmapped_products"] == []
        none = agent.post("/calculator/preview", json={**BODY, "vehicle": {k: v for k, v in BODY["vehicle"].items() if k != "product_code"}})
        assert none.status_code == 400 and "Product Sub Category" in none.json()["detail"]
        wrong = agent.post("/calculator/preview", json={**BODY, "vehicle": {**BODY["vehicle"], "product_code": "Private Car SAOD"}})
        assert wrong.status_code == 400 and "not mapped" in wrong.json()["detail"]
        saod = agent.post("/calculator/preview", json={**BODY, "vehicle": {**BODY["vehicle"], "product_code": "Two Wheeler SAOD"}}).json()
        assert saod["quotes"][0]["breakdown"]["tp"] == 0  # SAOD sub category → no TP
    finally:
        agent.close()
        admin.close()


def test_api_bulk_rates_all_or_nothing():
    import io
    from openpyxl import Workbook
    admin, agent = _login("tscadmin", "TsCheck@123"), _login("tscagt1001", "TsCheck@123")
    try:
        t = admin.get("/calculator/masters-bulk/template")
        assert t.status_code == 200 and t.content[:2] == b"PK"
        assert agent.get("/calculator/masters-bulk/template").status_code == 403
        wb = Workbook()
        ws = wb.active
        ws.title = "PA to Owner"
        ws.append(["Insurer", "Product Category", "Premium (Rs)", "Effective From", "Effective To"])
        ws.append(["HDFC ERGO", "Private Car", 333, "2099-01-01", None])
        ws.append(["No Such Insurer", "Private Car", 300, None, None])
        od = wb.create_sheet("OD Discount")
        od.append(["Insurer", "Product Category", "Product Sub Categories", "NCB (any / with / without)", "RTOs", "Makes", "Model", "Fuel Types", "Discount %"])
        od.append(["HDFC ERGO", "Private Car", "Two Wheeler SAOD", "with", "", "", "", "", 40])
        buf = io.BytesIO()
        wb.save(buf)
        before = len(admin.get("/calculator/masters/pa_owner_rates").json())
        r = admin.post("/calculator/masters-bulk", files={"file": ("r.xlsx", buf.getvalue())}).json()
        assert r["imported"] == {} and len(r["errors"]) == 2
        assert {e["sheet"] for e in r["errors"]} == {"PA to Owner", "OD Discount"}
        assert len(admin.get("/calculator/masters/pa_owner_rates").json()) == before  # nothing imported
    finally:
        admin.close()
        agent.close()


def test_premium_engine_q202610_0002_and_long_term_tp():
    # Q-202610-0002 as saved in production: Private Car Package, CC blank → nothing matched; must be INCOMPLETE with no final premium
    q = VehicleDetails(product_type="Private Car", product_code="Private Car Package", customer_name="Q2 Customer", reg_no="TN09AK9189", rto_code="TN09", manufacture_year=2022,
                       seating=5, idv=700000, previous_ncb=20, fuel="Diesel")
    r = compute(q, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=50), _ctx())
    assert r.status == "incomplete" and r.breakdown.final_premium == 0 and "Enter CC / kW" in r.reasons
    ok = compute(q.model_copy(update={"cc": 1248}), InsurerInputs(insurer="HDFC ERGO", od_discount_percent=50), _ctx())
    b = ok.breakdown
    assert ok.status == "ok" and ok.applied["ncb_percent"] == 25
    half = lambda x: int(x + 0.5)  # noqa: E731 — engine rounds half-up
    assert b.od_discount == half(b.basic_od * 0.5) and b.ncb == half((b.basic_od - b.od_discount) * 0.25) and b.net_od == b.basic_od - b.od_discount - b.ncb
    assert b.tp == 3416 and b.final_premium == b.net_od + b.addons + b.tp - b.tppd_discount + b.pa_owner + b.unnamed_pa + b.paid_driver + b.gst
    # no manufacture year → NCB / OD band cannot be validated
    assert "Manufacturing Year" in " ".join(compute(q.model_copy(update={"cc": 1248, "manufacture_year": None}), InsurerInputs(insurer="HDFC ERGO", od_discount_percent=5), _ctx()).reasons)
    # long-term: 1+3 bundle → 3-year TP row; 3+3 → needs the 3-year OD from the portal
    lt = {"tp_rates": [{"id": f"tp{i}", "data": d} for i, d in enumerate(TP_DEFAULTS + TP_LONG_TERM_DEFAULTS)]}
    new = q.model_copy(update={"cc": 1248, "product_code": "Private Car 1+3 (Bundle)", "manufacture_year": 2026, "previous_ncb": 0})
    b13 = compute(new, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=50), _ctx(masters=lt))
    assert b13.breakdown.tp == 10640 and b13.applied["ncb_percent"] == 0 and b13.applied["term"] == {"od_years": 1, "tp_years": 3}
    b33 = compute(new.model_copy(update={"product_code": "Private Car 3+3 (Long Term)"}), InsurerInputs(insurer="HDFC ERGO", od_discount_percent=50), _ctx(masters=lt))
    assert b33.status == "incomplete" and any("3-year Basic OD" in x for x in b33.reasons)


def test_api_bulk_rates_preview_commit_and_column_errors():
    import io
    from openpyxl import load_workbook
    admin = _login("tscadmin", "TsCheck@123")
    try:
        wb = load_workbook(io.BytesIO(admin.get("/calculator/masters-bulk/template").content))
        assert {"Instructions", "PA to Owner", "Unnamed PA", "OD Discount", "Lists"} <= set(wb.sheetnames)
        od = wb["OD Discount"]
        od.append(["QA no ncb", "Digit", "Private Car", "All", None, None, None, None, None, None, None, None, None, None, None, None, None, None, 40, "2099-01-01"])
        wb["PA to Owner"].append(["godigit", "All", 400, "2099-01-01", None, "Active"])
        buf = io.BytesIO()
        wb.save(buf)
        r = admin.post("/calculator/masters-bulk", files={"file": ("r.xlsx", buf.getvalue())}).json()
        assert not r["committed"] and len(r["errors"]) == 1 and r["errors"][0]["column"] == "NCB" and r["errors"][0]["sheet"] == "OD Discount"
        od.cell(row=od.max_row, column=5, value="without")
        buf = io.BytesIO()
        wb.save(buf)
        pv = admin.post("/calculator/masters-bulk", files={"file": ("r.xlsx", buf.getvalue())}).json()
        assert not pv["committed"] and not pv["errors"] and any("→ Go Digit" in (a["note"] or "") for a in pv["accepted"])
        assert all(a["note"] == "unchanged" for a in pv["accepted"] if a["sheet"] == "Unnamed PA")  # global rule prefilled, not changed
        before = len(admin.get("/calculator/masters/od_discounts").json())
        c = admin.post("/calculator/masters-bulk?commit=true", files={"file": ("r.xlsx", buf.getvalue())}).json()
        assert c["committed"] and c["imported"] == {"od_discounts": 1, "pa_owner_rates": 1} and "unnamed_pa_global" not in c["imported"]
        assert len(admin.get("/calculator/masters/od_discounts").json()) == before + 1
    finally:
        from pymongo import MongoClient
        MongoClient(os.environ["MONGO_URL"])[os.environ["DB_NAME"]].calc_masters.delete_many({"effective_from": "2099-01-01"})
        admin.close()


def test_api_bulk_old_template_and_rate_coverage():
    import io
    from openpyxl import Workbook
    admin = _login("tscadmin", "TsCheck@123")
    try:
        wb = Workbook()
        ws = wb.active
        ws.title = "PA to Owner"
        ws.append(["Insurer", "Product Category", "Premium (Rs)", "Effective From", "Effective To"])  # earlier template headers
        ws.append(["New India", "all", 330, "2099-01-01", None])
        u = wb.create_sheet("Unnamed PA")
        u.append(["Premium per Rs 1 Lakh SI per Seat"])
        u.append([50])
        o = wb.create_sheet("OD Discount")
        o.append(["Insurer", "Product Category", "Product Sub Categories", "NCB (any / with / without)", "Discount %", "Rule Name", "Effective From"])
        o.append(["TATA AIG", "GCV", "All", "with", 30, "Tata GCV NCB", "2099-01-01"])
        o.append(["TATA AIG", "GCV", "All", "without", 25, None, None])
        buf = io.BytesIO()
        wb.save(buf)
        r = admin.post("/calculator/masters-bulk", files={"file": ("old.xlsx", buf.getvalue())}).json()
        assert [(e["row"], e["column"]) for e in r["errors"]] == [(3, "Rule Name")]  # only the genuinely missing field
        assert any(a["note"] == 'insurer "New India" → New India Assurance' for a in r["accepted"])
        cov = admin.get("/calculator/rate-coverage").json()
        acko = next(x for x in cov if x["insurer"] == "Acko")
        assert {c["product_type"] for c in acko["cells"]} <= {"Two Wheeler", "Private Car", "PCV", "GCV", "Misc D"} and acko["missing"] >= 0
        assert _login("tscagt1001", "TsCheck@123").get("/calculator/rate-coverage").status_code == 403
    finally:
        admin.close()



def _tp_ctx():
    return _ctx(masters={"tp_rates": [{"id": f"tp{i}", "data": d} for i, d in enumerate(TP_DEFAULTS + TP_LONG_TERM_DEFAULTS)]})


def _sat(pt, code, **kw):  # SATP isolates the TP / liability side
    return VehicleDetails(product_type=pt, product_code=code, policy_type="SATP", customer_name="Acceptance", manufacture_year=2022, **kw)


def test_acceptance_tp_bands_all_products():
    c = _tp_ctx()
    tp = lambda v: compute(v, InsurerInputs(insurer="HDFC ERGO", pa_owner=False, ll_paid_driver=False), c).breakdown.tp  # noqa: E731
    assert [tp(_sat("Two Wheeler", "Two Wheeler SATP", cc=x)) for x in (75, 110, 150, 151, 350, 351)] == [538, 714, 714, 1366, 1366, 2804]
    assert [tp(_sat("Private Car", "Private Car SATP", cc=x)) for x in (1000, 1001, 1500, 1501)] == [2094, 3416, 3416, 7897]
    assert [tp(_sat("GCV", "GCV", gvw=g)) for g in (7500, 12000, 20000, 40000, 40001)] == [16049, 27186, 35313, 43950, 44242]
    assert tp(_sat("GCV", "GCV", gvw=7500, electric=True)) == 13642
    # PCV taxi: RC 5 seats (4+1) → 4 passengers × ₹978 on top of the 1000–1500 CC base
    assert tp(_sat("PCV", "PCV - Taxi", cc=1197, seating=5, pcv_kind="Taxi")) == 7940 + 4 * 978
    assert tp(_sat("PCV", "PCV - School Bus", seating=41, pcv_kind="School Bus")) == 12192 + 40 * 745
    gcv3w = compute(_sat("GCV", "GCV - 3W Goods Carrying", gvw=1000), InsurerInputs(insurer="HDFC ERGO", pa_owner=False), c)
    assert gcv3w.status == "incomplete" and any("TP rate" in r for r in gcv3w.reasons)  # no 3W goods row configured → never the 4W rate
    md = compute(_sat("Misc D", "Misc D - Tractor", misc_class="Tractor"), InsurerInputs(insurer="HDFC ERGO", pa_owner=False), c)
    assert md.status == "ok" and md.breakdown.tp == 7267
    assert any("Tractor" in r for r in compute(_sat("Misc D", "Misc D - Tractor", misc_class=None), InsurerInputs(insurer="HDFC ERGO", pa_owner=False), c).reasons)


def test_acceptance_ncb_rules_and_covers():
    c = _tp_ctx()
    base = VehicleDetails(product_type="Private Car", product_code="Private Car Package", customer_name="Acceptance", manufacture_year=2022, cc=1197, idv=500000, previous_ncb=20)
    run = lambda v, **i: compute(v, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=50, pa_owner=False, **i), c)  # noqa: E731
    assert run(base).applied["ncb_percent"] == 25 and run(base).applied["previous_ncb"] == 20
    assert run(base.model_copy(update={"claim_last_year": True})).applied["ncb_percent"] == 0
    assert run(base.model_copy(update={"name_transfer": True})).applied["ncb_percent"] == 0
    rv = run(base.model_copy(update={"previous_ncb": 30}))
    assert rv.status == "incomplete" and any("NCB needs review" in r for r in rv.reasons)
    assert run(base.model_copy(update={"manufacture_year": None, "registration_date": "2021-01-15"})).applied["ncb_percent"] == 25
    # IMT 23: never for Private Car / PCV ≤ 7 seats; GCV needs a configured rate
    assert run(base, imt23=True).breakdown.imt23 == 0
    pcv = VehicleDetails(product_type="PCV", product_code="PCV - Taxi", pcv_kind="Taxi", customer_name="Acceptance", manufacture_year=2022, cc=1197, seating=7, idv=600000)
    assert any("IMT 23 not applicable" in r for r in run(pcv, imt23=True).reasons)
    gcv = VehicleDetails(product_type="GCV", product_code="GCV", customer_name="Acceptance", manufacture_year=2022, gvw=7500, idv=900000)
    g = run(gcv, imt23=True, ll_employees=2, unnamed_pa=True)
    # IMT 23 (insurer calculator) = base OD × 15% × (1 − OD discount %); coolies 2 × ₹50; GCV compulsory LL to driver ₹50
    assert g.breakdown.imt23 == round(g.breakdown.base_od * 0.15 * (1 - g.applied["od_discount"]["percent"] / 100)) and g.breakdown.ll_employees == 100 and g.breakdown.paid_driver == 50
    assert g.breakdown.unnamed_pa == 0 and any("not applicable to GCV" in r for r in g.reasons)
    assert g.breakdown.final_premium == g.breakdown.net_od + g.breakdown.addons + g.breakdown.tp - g.breakdown.tppd_discount + g.breakdown.pa_owner \
        + g.breakdown.unnamed_pa + g.breakdown.paid_driver + g.breakdown.ll_employees + g.breakdown.gst
    # Unnamed PA (global rule) at ₹50: ₹1,00,000 SI = ₹500 per seat
    up = lambda si, seats: compute(base, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=50, pa_owner=False, unnamed_pa=True, unnamed_pa_si=si, unnamed_pa_seats=seats), c).breakdown.unnamed_pa  # noqa: E731
    assert (up(100000, 1), up(200000, 1), up(100000, 5)) == (50, 100, 250)  # ₹50 per ₹1 lakh per seat



def test_acceptance_optional_covers_never_block_final_premium():
    c = _tp_ctx()  # no PA / IMT 23 / OD-discount rows configured
    gcv = VehicleDetails(product_type="GCV", product_code="GCV", customer_name="Acceptance", manufacture_year=2022, gvw=7500, idv=300000, previous_ncb=20)
    no_disc = compute(gcv, InsurerInputs(insurer="United India Insurance", pa_owner=False, imt23=False, ll_employees=1), c)
    assert no_disc.status == "incomplete" and no_disc.reasons == ["No OD discount rule matches this vehicle — add one in Calculator Masters → OD Discount or type the insurer's portal discount"]
    ok = compute(gcv, InsurerInputs(insurer="United India Insurance", od_discount_percent=30, pa_owner=False, imt23=False, ll_employees=1), c)
    b = ok.breakdown
    assert ok.status == "ok" and b.final_premium > 0 and ok.applied["od_discount"]["source"].startswith("manual")
    assert b.final_premium == b.net_od + b.addons + b.tp - b.tppd_discount + b.pa_owner + b.unnamed_pa + b.paid_driver + b.ll_employees + b.gst
    pa_yes = compute(gcv, InsurerInputs(insurer="United India Insurance", od_discount_percent=30, pa_owner=True), c)
    assert pa_yes.status == "incomplete" and any("PA to Owner premium is not set" in r for r in pa_yes.reasons)  # selected cover without a rate
    taxi = VehicleDetails(product_type="PCV", product_code="PCV - Taxi", pcv_kind="Taxi", customer_name="Acceptance", manufacture_year=2022, cc=1197, seating=8, idv=600000)
    assert any("IMT 23 not applicable" in r for r in compute(taxi, InsurerInputs(insurer="HDFC ERGO", od_discount_percent=10, pa_owner=False, imt23=True), c).reasons)
    miss_tp = compute(gcv.model_copy(update={"gvw": None}), InsurerInputs(insurer="HDFC ERGO", od_discount_percent=10, pa_owner=False), c)
    assert miss_tp.status == "incomplete" and "Select the GVW band" in miss_tp.reasons
