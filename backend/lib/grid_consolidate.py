"""AI grid import: collapse rows that differ only in RTO / CC range / GVW range and carry exactly the same %.

Runs on the AI's reading before the check screen; nothing about rule matching or commission maths changes —
the admin sees every collapse (and can split it back) before saving.
"""
from models.commission import AiGridMerge, AiGridRow

# the only columns allowed to differ inside a collapsed group → shown as "All …" on the merged rule.
# GVW / CC slabs are never collapsed: two slabs paying the same % (e.g. 7501–12000 and 20001–42500) are separate rules,
# and turning them into "All GVW" would open the range to vehicles the grid does not cover. Rows whose UW remarks differ
# never collapse either (remarks are part of the key).
DIMS = {"RTO": ("rtos",)}
ALL_LABEL = {"RTO": "All RTOs", "CC": "All CC", "GVW": "All GVW"}
LISTS = {"products", "makes", "vehicle_ages", "fuel_types", "tw_segments", "business_types", "rtos"}
RATES = ("od_percent", "tp_percent", "net_percent", "odtp_percent", "flat_amount")
_DIM_KEYS = {k for ks in DIMS.values() for k in ks}
# rule name is free text; review rows are never touched
_SKIP = _DIM_KEYS | {"name", "needs_review", "review_note"}


def _norm(k: str, v):
    if v is None or v == "":
        return None
    if isinstance(v, str):
        if k in LISTS:
            return tuple(sorted({x.strip().lower() for x in v.split(",") if x.strip()})) or None
        return v.strip().lower()
    return v  # numbers compare exactly — 20 and 20.0 are equal, 20 and 20.01 are not


def _key(r: AiGridRow) -> tuple:
    return tuple((k, _norm(k, v)) for k, v in r.model_dump().items() if k not in _SKIP)


def _rate_text(r: AiGridRow) -> str:
    labels = {"od_percent": "OD", "tp_percent": "TP", "net_percent": "Net", "odtp_percent": "OD+TP", "flat_amount": "Flat ₹"}
    return " + ".join(f"{labels[k]} {getattr(r, k):g}{'' if k == 'flat_amount' else '%'}" for k in RATES if getattr(r, k) is not None) or "no rate"


def consolidate(rows: list[AiGridRow]) -> tuple[list[AiGridRow], list[AiGridMerge]]:
    """Same company + product + business type + NCB (+ every other condition) and identical % → one rule."""
    groups: dict[tuple, list[int]] = {}
    for i, r in enumerate(rows):
        if r.needs_review or all(getattr(r, k) is None for k in RATES):
            continue
        groups.setdefault(_key(r), []).append(i)
    merged_at: dict[int, AiGridMerge] = {}
    drop: set[int] = set()
    for idx in groups.values():
        if len(idx) < 2:
            continue
        src = [rows[i] for i in idx]
        dims = [d for d, ks in DIMS.items() if len({tuple(_norm(k, getattr(r, k)) for k in ks) for r in src}) > 1]
        patch = {k: None for d in dims for k in DIMS[d]}
        names = {(r.name or "").strip() for r in src}
        row = src[0].model_copy(update={**patch, "name": names.pop() if len(names) == 1 else None})
        what = " / ".join(ALL_LABEL[d] for d in dims) if dims else "identical rows"
        reason = (f"{len(src)} rows of {row.insurer or 'the company'} · {row.products or row.ptype or 'all products'}"
                  f"{f' · {row.business_types}' if row.business_types else ''}{f' · NCB {row.ncb}' if row.ncb else ''}"
                  f" all pay exactly {_rate_text(row)} and differ only in {', '.join(dims) or 'nothing'} → one rule with {what}")
        merged_at[idx[0]] = AiGridMerge(row=row, sources=src, dims=dims, reason=reason)
        drop.update(idx[1:])
    out: list[AiGridRow] = []
    merges: list[AiGridMerge] = []
    for i, r in enumerate(rows):
        if i in drop:
            continue
        if i in merged_at:
            m = merged_at[i]
            m.row_index = len(out)
            merges.append(m)
            out.append(m.row)
        else:
            out.append(r)
    return out, merges
