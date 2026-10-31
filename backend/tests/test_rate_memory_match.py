"""Insurer Quote Memory strict matching — every condition must match; IDV never matters."""
from routers.rate_memory import strict_match
from models.rate_memory import MatchIn

REC = dict(insurer="ICICI Lombard", product_type="Private Car", product_code="Private Car Package", policy_type="Package", zone="A", make="Maruti",
           model="Swift", variant=None, fuel="Petrol", age_slab_min=0, age_slab_max=1, ncb_applicable=True, ncb_percent=25, idv=500000)
BASE = dict(insurer="ICICI Lombard", product_type="Private Car", product_code="Private Car Package", policy_type="Package", zone="A", make="maruti",
            model="SWIFT", fuel="Petrol", vehicle_age=0.5, ncb_applicable=True, ncb_percent=25)


def m(**kw):
    return strict_match(REC, MatchIn(**{**BASE, **kw}))


def test_same_conditions_match_and_idv_ignored():
    assert m() is True  # MatchIn has no IDV — a different IDV can never block a match


def test_every_condition_is_strict():
    assert m(vehicle_age=1.5) is False      # 0–1 vs 1–2 slab
    assert m(ncb_applicable=False, ncb_percent=0) is False
    assert m(ncb_percent=35) is False
    assert m(zone="B") is False
    assert m(fuel="Diesel") is False
    assert m(model="Baleno") is False
    assert m(make="Hyundai") is False
    assert m(product_code="Private Car SAOD") is False
    assert m(insurer="HDFC ERGO") is False
