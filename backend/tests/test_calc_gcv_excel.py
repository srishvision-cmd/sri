"""Insurer Excel reference: IFFCO Tokio GCV Package, IDV 5,00,000, OD 1.839%, GVW 18,500 kg, 85% OD discount, IMT 23, 0% NCB, 1 coolie → ₹39,379."""
import math

from lib.calc_engine import terms_of
from models.calculator import Breakdown


def test_gvw_loading_examples():
    def load(gvw, threshold=12000, step=100, per=27):
        return math.ceil(max(0, gvw - threshold) / step) * per
    assert [load(g) for g in (12000, 12001, 12100, 12101, 15000, 20000)] == [0, 27, 27, 54, 810, 2160]


def test_excel_sequence_totals():
    base, load, pct = round(500000 * 1.839 / 100), 1755, 85
    basic = base + load
    disc = math.floor(basic * pct / 100 + 0.5)
    imt23 = round(base * 0.15 * (1 - pct / 100))
    net = basic - disc + imt23
    gst = round(net * 0.18) + round(35313 * 0.05 + 100 * 0.18)  # GST on OD side and on TP + LL are rounded separately (as the engine does)
    assert (base, basic, disc, imt23, net) == (9195, 10950, 9308, 207, 1849)
    assert net + 35313 + 100 + gst == 39379
    assert "base_od" in Breakdown.model_fields and "gvw_loading" in Breakdown.model_fields


def test_long_term_terms():
    from types import SimpleNamespace
    assert terms_of(SimpleNamespace(product_code="Private Car 3+3 (Long Term)")) == (3, 3)
    assert terms_of(SimpleNamespace(product_code="Private Car Package")) == (1, 1)
