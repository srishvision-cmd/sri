"""Insurer-specific GCV rules: own insurer only, inclusive ranges, conditions, ambiguity, no fallback."""
from types import SimpleNamespace as NS

from lib.gcv_rules import match, review


def row(i, ins, lo, hi, **kw):
    return {"id": i, "data": {"insurer": ins, "min_gvw": lo, "max_gvw": hi, "gcv_class": kw.get("cls", "HCV"), "rto_condition": kw.get("rto", ["TN"]),
                              "ncb": kw.get("ncb", "any"), "hazardous": kw.get("hz", "any"), "makes": kw.get("makes", []), "min_age": None, "max_age": None}}


R = [row("a", "A Ins", 12001, 20000), row("b", "A Ins", 20001, 42500), row("c", "A Ins", 50001, None), row("d", "B Ins", 12001, 20000, rto=["KA"])]


def v(g, rto="TN22", cls="HCV", hz=None, make=None):
    return NS(gvw_actual=g, rto_code=rto, gcv_class=cls, hazardous=hz, make=make)


def test_inclusive_bounds_and_own_insurer():
    assert match(R, "A Ins", v(20000), 3, 0)[0]["max_gvw"] == 20000
    assert match(R, "A Ins", v(20001), 3, 0)[0]["min_gvw"] == 20001
    assert match(R, "B Ins", v(16000), 3, 0)[1]["status"] == "none"  # B's rule is KA only — A's TN rule never used
    assert match(R, "C Ins", v(16000), 3, 0)[1]["status"] == "none"


def test_gap_missing_gvw_and_conditions():
    assert match(R, "A Ins", v(45000), 3, 0)[1]["status"] == "none"  # 42,501–50,000 not configured → no guess
    assert match(R, "A Ins", v(None), 3, 0)[1]["status"] == "need_gvw"
    assert "GCV class" in match(R, "A Ins", v(16000, cls=None), 3, 0)[1]["message"]
    hz = [row("h", "A Ins", 0, 99999, hz="yes")]
    assert match(hz, "A Ins", v(5000, hz=True), 3, 0)[1]["status"] == "matched" and match(hz, "A Ins", v(5000, hz=False), 3, 0)[1]["status"] == "none"


def test_ambiguous_and_review_flags():
    rr = R + [row("e", "A Ins", 19000, 30000)]
    assert match(rr, "A Ins", v(19500), 3, 0)[1]["status"] == "ambiguous"
    types = {f["type"] for f in review(rr)}
    assert "overlap" in types and "gap" in types
