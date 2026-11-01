"""Insurer-specific GCV rule matching (GCV Truck only) — display / review only, never changes the premium.
Each selected insurer is matched ONLY against its own rows (calc_masters kind "gcv_insurer_rules"); no fallback to another band or insurer.
Ranges are inclusive exactly as written in the source sheet (e.g. 12,001–20,000 kg)."""
from typing import List, Optional, Tuple

NO_RULE = "No matching insurer rule configured"


def _tokens(v) -> List[str]:
    if isinstance(v, list):
        return [str(x).strip().upper() for x in v if str(x).strip()]
    return [t.strip().upper() for t in str(v or "").replace(";", ",").split(",") if t.strip()]


def describe(d: dict) -> str:
    hi = d.get("max_gvw")
    parts = [f"{d.get('gcv_class') or 'Any class'} GVW {d.get('min_gvw') or 0:,.0f}–{hi:,.0f} kg" if hi is not None else f"{d.get('gcv_class') or 'Any class'} GVW ≥ {d.get('min_gvw') or 0:,.0f} kg"]
    if _tokens(d.get("rto_condition")):
        parts.append("State/RTO " + ", ".join(_tokens(d.get("rto_condition"))))
    if d.get("min_age") is not None or d.get("max_age") is not None:
        parts.append(f"age {d.get('min_age') if d.get('min_age') is not None else 0}–{d.get('max_age') if d.get('max_age') is not None else '∞'} yrs")
    if _tokens(d.get("makes")):
        parts.append("make " + ", ".join(_tokens(d.get("makes"))))
    if (d.get("ncb") or "any") != "any":
        parts.append(f"{d['ncb']} NCB")
    if (d.get("hazardous") or "any") != "any":
        parts.append("hazardous" if d["hazardous"] == "yes" else "non-hazardous")
    return " · ".join(parts)


def _fails(d: dict, v, age: float, ncb: float) -> Optional[str]:
    g = v.gvw_actual
    if g < (d.get("min_gvw") or 0) or (d.get("max_gvw") is not None and g > d["max_gvw"]):
        return "GVW"
    rto = (v.rto_code or "").upper().replace(" ", "")
    toks = _tokens(d.get("rto_condition"))
    if toks and not any(rto.startswith(t.replace(" ", "")) for t in toks):
        return "State/RTO"
    if d.get("gcv_class"):
        if not v.gcv_class:
            return "need:GCV class (LCV / MCV / HCV)"
        if v.gcv_class != d["gcv_class"]:
            return "GCV class"
    if d.get("min_age") is not None and age < d["min_age"] or d.get("max_age") is not None and age > d["max_age"]:
        return "vehicle age"
    makes = _tokens(d.get("makes"))
    if makes:
        if not v.make:
            return "need:Make"
        if (v.make or "").strip().upper() not in makes:
            return "make"
    if (d.get("ncb") or "any") == "with" and not ncb > 0 or (d.get("ncb") or "any") == "without" and ncb > 0:
        return "NCB"
    hz = d.get("hazardous") or "any"
    if hz != "any":
        if v.hazardous is None:
            return "need:Hazardous use (Yes / No)"
        if v.hazardous != (hz == "yes"):
            return "hazardous use"
    return None


def match(rows: List[dict], insurer: str, v, age: float, ncb: float) -> Tuple[Optional[dict], dict]:
    """→ (matched row data | None, info for applied['gcv_rule'])."""
    own = [r for r in rows if (r["data"].get("insurer") or "").strip().lower() == insurer.strip().lower()]
    if v.gvw_actual is None:
        return None, {"status": "need_gvw", "message": "Enter the vehicle's actual GVW (kg) from the RC to match this insurer's GCV rules"}
    if not own:
        return None, {"status": "none", "message": f"{NO_RULE} for {insurer}"}
    hits, needs = [], set()
    for r in own:
        f = _fails(r["data"], v, age, ncb)
        if f is None:
            hits.append(r)
        elif f.startswith("need:"):
            needs.add(f[5:])
    if len(hits) == 1:
        d = hits[0]["data"]
        return d, {"status": "matched", "rule_id": hits[0]["id"], "band": describe(d), "source_percent": d.get("source_percent"),
                   "remarks": d.get("remarks"), "source": d.get("source"), "message": f"Matched {insurer} rule: {describe(d)}"}
    if len(hits) > 1:
        return None, {"status": "ambiguous", "rule_ids": [h["id"] for h in hits], "bands": [describe(h["data"]) for h in hits],
                      "message": f"Ambiguous — {len(hits)} {insurer} rules match GVW {v.gvw_actual:,.0f} kg; Admin review needed"}
    msg = f"{NO_RULE} for {insurer} at GVW {v.gvw_actual:,.0f} kg"
    return None, {"status": "none", "message": msg + (f" (enter {', '.join(sorted(needs))} to check the remaining rules)" if needs else "")}


def review(rows: List[dict]) -> List[dict]:
    """Admin flags per insurer + condition group: overlapping ranges and gaps between consecutive ranges (never auto-filled)."""
    groups: dict = {}
    for r in rows:
        d = r["data"]
        key = (d.get("insurer"), d.get("gcv_class") or "", ",".join(_tokens(d.get("rto_condition"))), ",".join(_tokens(d.get("makes"))),
               d.get("ncb") or "any", d.get("hazardous") or "any", d.get("min_age"), d.get("max_age"))
        groups.setdefault(key, []).append(r)
    flags = []
    for key, rs in groups.items():
        rs = sorted(rs, key=lambda r: (r["data"].get("min_gvw") or 0))
        for a, b in zip(rs, rs[1:]):
            amax, bmin = a["data"].get("max_gvw"), b["data"].get("min_gvw") or 0
            if amax is None or bmin <= amax:
                flags.append({"type": "overlap", "insurer": key[0], "rule_ids": [a["id"], b["id"]], "message": f"{key[0]}: '{describe(a['data'])}' overlaps '{describe(b['data'])}'"})
            elif bmin > amax + 1:
                flags.append({"type": "gap", "insurer": key[0], "rule_ids": [a["id"], b["id"]],
                              "message": f"{key[0]}: no rule for GVW {amax + 1:,.0f}–{bmin - 1:,.0f} kg between '{describe(a['data'])}' and '{describe(b['data'])}'"})
    return flags
