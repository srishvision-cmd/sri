"""CNG/LPG kit rules for Private Car, PCV Taxi and GCV Truck (PCV 3W Auto unchanged)."""
from types import SimpleNamespace as NS

from lib.calc_engine import kit_applies, kit_ext_applies, kit_ext_product


def v(pt, fuel="CNG", kit=False, kind=None, code="", electric=False):
    return NS(product_type=pt, fuel=fuel, cng_kit=kit, pcv_kind=kind, product_code=code, electric=electric)


def test_products():
    assert kit_ext_product(v("Private Car")) and kit_ext_product(v("PCV", kind="Taxi")) and kit_ext_product(v("GCV", code="GCV - Truck"))
    assert not kit_ext_product(v("PCV", kind="3W")) and not kit_ext_product(v("GCV", code="GCV 3W")) and not kit_ext_product(v("PCV", kind="Bus"))


def test_liability_fuel_or_kit():
    assert kit_ext_applies(v("Private Car", "CNG", False))  # CNG with kit No still pays ₹60
    assert kit_ext_applies(v("Private Car", "Petrol", True))  # fitted kit on petrol
    assert not kit_ext_applies(v("Private Car", "Petrol", False))
    assert not kit_ext_applies(v("PCV", "CNG", False, kind="3W"))  # 3W keeps its own rule
    assert kit_applies(v("PCV", "CNG", True, kind="3W")) and not kit_applies(v("PCV", "CNG", False, kind="3W"))
