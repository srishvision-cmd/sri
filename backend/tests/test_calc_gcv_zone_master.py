"""GCV / 3W GCV 3-zone OD matrix and the product-wise RTO Zone Master."""
from types import SimpleNamespace

from lib.calc_engine import master_zone, rto_product


def veh(pt, code, rto):
    return SimpleNamespace(product_type=pt, product_code=code, rto_code=rto, reg_no=None, seating=22)


ROWS = [{"id": "1", "data": {"products": ["GCV", "GCV 3W"], "rto_code": "TN01", "zone": "A"}},
        {"id": "2", "data": {"products": ["GCV", "GCV 3W"], "rto_code": "KA01", "zone": "B"}},
        {"id": "3", "data": {"products": ["Private Car"], "rto_code": "TN01", "zone": "B"}}]


def test_product_keys():
    assert rto_product(veh("GCV", "GCV - 3W Goods Carrying", "TN01")) == "GCV 3W"
    assert rto_product(veh("GCV", "GCV", "TN01")) == "GCV"
    assert rto_product(veh("Misc D", "Misc D - Agricultural Tractor", "TN01")) == "Tractor"


def test_same_rto_different_zone_per_product():
    assert master_zone(veh("GCV", "GCV", "TN01"), ROWS)[0] == "A"
    assert master_zone(veh("Private Car", "Private Car Package", "TN01"), ROWS)[0] == "B"
    assert master_zone(veh("GCV", "GCV", "KA01"), ROWS)[0] == "B"


def test_missing_mapping_is_not_guessed():
    zone, row, uses = master_zone(veh("GCV", "GCV", "TN73"), ROWS)
    assert (zone, row, uses) == (None, None, True)  # engine turns this into REVIEW_REQUIRED
    assert master_zone(veh("PCV", "PCV - Bus", "TN73"), ROWS)[2] is False  # product without master rows keeps its zone rules


def test_gcv_matrix_values():
    from routers.calculator import GCV_ZONE_RATES
    assert GCV_ZONE_RATES[False]["A"] == (1.751, 1.795, 1.839) and GCV_ZONE_RATES[False]["C"] == (1.730, 1.770, 1.812)
    assert GCV_ZONE_RATES[True]["B"] == (1.656, 1.697, 1.739) and GCV_ZONE_RATES[True]["C"][2] == 1.722


def test_zone_c_rejected_for_private_car_and_two_wheeler():
    import pytest
    from models.calculator import RtoZoneRow
    for p in ("Private Car", "Two Wheeler"):
        with pytest.raises(ValueError):
            RtoZoneRow(products=[p], state="TN", rto_code="TN73", zone="C")
    for p in ("GCV", "GCV 3W", "PCV", "Misc D", "Tractor"):
        assert RtoZoneRow(products=[p], state="TN", rto_code="TN73", zone="C").zone == "C"


def test_small_pcv_keeps_metro_rule():
    v = SimpleNamespace(product_type="PCV", product_code="PCV - Taxi", rto_code="TN73", reg_no=None, seating=5)
    assert master_zone(v, [{"id": "x", "data": {"products": ["PCV"], "rto_code": "TN73", "zone": "C"}}])[2] is False


def test_misc_d_matrix_zone_c_own_rates():
    from lib.calc_engine import od_rate_row
    from routers.calculator import MISC_ZONE_RATES
    assert MISC_ZONE_RATES == {"A": (1.208, 1.238, 1.268), "B": (1.202, 1.232, 1.262), "C": (1.190, 1.220, 1.250)}
    rows = [{"data": {"product_type": "Misc D", "zone": z, "segment": None, "min_cc": 0, "max_cc": 999999, "min_age": a0, "max_age": a1, "rate_percent": r}}
            for z, rs in MISC_ZONE_RATES.items() for (a0, a1), r in zip([(0, 5), (5, 7.001), (7.001, 99)], rs) if z != "C" or a0 != 7.001]
    v = SimpleNamespace(product_type="Misc D", product_code="Misc D - Others", misc_class="Other Than Tractor", rto_code="TN73", reg_no=None,
                        seating=1, cc=None, gvw=None, electric=False, gcv_carrier=None, pcv_kind=None)
    assert od_rate_row(rows, v, "C", 2)["data"]["rate_percent"] == 1.19
    assert od_rate_row(rows, v, "C", 6)["data"]["rate_percent"] == 1.22
    assert od_rate_row(rows, v, "A", 9)["data"]["rate_percent"] == 1.268
    assert od_rate_row(rows, v, "C", 9) is None  # Zone C never borrows Zone B
