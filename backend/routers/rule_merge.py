"""Commission Grid → "Find mergeable rules": rules that differ only in vehicle age bands / business types, with the
same company, product, broker / partner scope, GVW & every other condition and exactly the same rate, become one rule
with All ages + All business types. A merge is offered only when a dry run over all policies shows no commission change."""
import json
import uuid
from datetime import datetime, timezone
from typing import List, Literal

from fastapi import APIRouter, Depends, HTTPException, Query

from lib.auth import require_roles
from lib.commission import _commissions, insurer_matches, load_context, load_holds, rate_text
from lib.db import db
from lib.payable_dedup import payable_key
from models.common import now_utc
from models.policy import AGE_BANDS, BUSINESS_TYPES
from models.rule_merge import MergeAllResult, MergeGroup, MergeIn, MergeLogEntry, MergeResult, MergeRuleRef
from models.user import User

router = APIRouter()
admin_only = require_roles("admin")
MERGE_DIMS = ("vehicle_ages", "business_types")
# bookkeeping that never decides a match
_META = {"id", "name", "created_at", "updated_at", "dedup_key", "created_by", "updated_by", *MERGE_DIMS}
_COND_WORDS = {"gvw_min": "GVW from", "gvw_max": "GVW to", "cc_min": "CC from", "cc_max": "CC to", "seating_min": "Seats from",
               "seating_max": "Seats to", "rtos": "RTOs", "makes": "Makes", "model": "Model", "fuel_types": "Fuel", "tw_segments": "Segment",
               "ncb": "NCB", "cover": "Cover", "valid_from": "From", "valid_to": "To"}


def _norm(v):
    if isinstance(v, list) and not v:
        return None
    if isinstance(v, list):
        return sorted(json.dumps(x, sort_keys=True, default=str) for x in v)
    return None if v in ("", [], "any") else v


def _key(r: dict) -> str:
    return json.dumps({k: _norm(v) for k, v in sorted(r.items()) if k not in _META}, sort_keys=True, default=str)


_RATES = {"od_percent", "tp_percent", "net_percent", "odtp_percent", "flat_amount"}


def _cond_key(r: dict) -> str:
    """Conditions only (no rates) — two rules with equal conditions and different rates would tie."""
    return json.dumps({k: _norm(v) for k, v in sorted(r.items()) if k not in _META and k not in _RATES}, sort_keys=True, default=str)


def _merged(r: dict) -> dict:
    return {**r, "vehicle_ages": [], "business_types": []}


async def _groups(kind: str) -> tuple[list[MergeGroup], dict]:
    rules, agents = await load_context()
    current = [r for r in rules if not r.get("superseded_by")]
    cands = [r for r in current if r["kind"] == kind and not r.get("version_of")]
    by: dict[str, list[dict]] = {}
    for r in cands:
        by.setdefault(_key(r), []).append(r)
    groups = [g for g in by.values() if len(g) > 1 and len({json.dumps([sorted(r.get(d) or []) for d in MERGE_DIMS]) for r in g}) > 1]
    if not groups:
        return [], {}
    holds, declined = await load_holds(), await db.declined_rtos.find({}, {"_id": 0}).to_list(1000)
    docs = await db.policies.find({"is_deleted": {"$ne": True}}, {"_id": 0, "history": 0}).to_list(20000)
    now = now_utc().isoformat()
    sim = lambda ds, rs: _commissions(ds, rs, agents, holds, declined, False, now)[0]  # noqa: E731 — dry run, no writes
    brokers = {b["id"]: b["name"] for b in await db.brokers.find({}, {"_id": 0, "id": 1, "name": 1}).to_list(500)}
    codes = {a["id"]: a.get("username", "").upper() for a in await db.users.find({"role": "agent"}, {"_id": 0, "id": 1, "username": 1}).to_list(5000)}
    out, by_ids = [], {}
    for g in groups:
        first, ids = g[0], {r["id"] for r in g}
        mine = [d for d in docs if not first.get("insurer") or insurer_matches(first["insurer"], (d.get("fields") or {}).get("insurer"))]
        before = sim(mine, current)
        after = sim(mine, [r for r in current if r["id"] not in ids] + [_merged(first)])
        side = "receivable" if kind == "receivable" else "payable"
        changed = sum(1 for d in mine if getattr(before.get(d["id"]), side, None) != getattr(after.get(d["id"]), side, None))
        mk = _cond_key(_merged(first))
        clash = next((r for r in current if r["kind"] == kind and r["id"] not in ids and _cond_key(r) == mk), None)  # same conditions, other rate
        ages = {a for r in g for a in r.get("vehicle_ages") or []}
        biz = {b for r in g for b in r.get("business_types") or []}
        all_ages = any(not r.get("vehicle_ages") for r in g)
        all_biz = any(not r.get("business_types") for r in g)
        scope = (f"Partner {codes.get(first['agent_id'], first['agent_id'])}" if first.get("agent_id") else f"Group {first['agent_group']}" if first.get("agent_group")
                 else "Brokers " + ", ".join(brokers.get(b, b) for b in first.get("broker_ids") or []) if first.get("broker_ids") else "All brokers" if kind == "receivable" else "All partners")
        conds = ", ".join(f"{w} {', '.join(map(str, first[k])) if isinstance(first[k], list) else first[k]}" for k, w in _COND_WORDS.items() if _norm(first.get(k)) is not None) or "no other conditions"
        out.append(MergeGroup(
            kind=kind, insurer=first.get("insurer"), products=first.get("products") or [], scope=scope, conditions=conds, rate=rate_text(first) or "—",
            rules=[MergeRuleRef(id=r["id"], name=r.get("name"), vehicle_ages=r.get("vehicle_ages") or [], business_types=r.get("business_types") or []) for r in g],
            ages_added=[] if all_ages else [a for a in AGE_BANDS if a not in ages], business_added=[] if all_biz else [b for b in BUSINESS_TYPES if b not in biz],
            safe=changed == 0 and not clash, changed_policies=changed,
            reason=(f"Another rule ({clash.get('name') or 'unnamed'}, {rate_text(clash) or '—'}) already covers all ages / business with these conditions — not merged" if clash
                    else "No policy's commission changes — safe to merge" if not changed
                    else f"{changed} polic{'y' if changed == 1 else 'ies'} would get a different commission — not merged")))
        by_ids[frozenset(ids)] = (out[-1], first, g)
    out.sort(key=lambda x: (not x.safe, x.insurer or "", x.scope))
    return out, by_ids


@router.get("/commission/rules/mergeable", response_model=List[MergeGroup])
async def find_mergeable(kind: Literal["receivable", "payable"] = Query(...), _: User = Depends(admin_only)):
    return (await _groups(kind))[0]


async def _do_merge(kind: str, rule_ids: list[str], user: User, by_ids: dict) -> MergeResult:
    hit = by_ids.get(frozenset(rule_ids))
    if not hit:
        raise HTTPException(status_code=409, detail="These rules are no longer a mergeable group — refresh the list")
    group, first, _rules = hit
    if not group.safe:
        raise HTTPException(status_code=409, detail=group.reason)
    now = datetime.now(timezone.utc)
    merged = {**_merged(first), "id": str(uuid.uuid4()), "created_at": now, "updated_at": now}
    merged.pop("dedup_key", None)
    if key := payable_key(merged):
        merged["dedup_key"] = key
    originals = await db.commission_rules.find({"id": {"$in": rule_ids}}, {"_id": 0}).to_list(len(rule_ids))
    deleted = (await db.commission_rules.delete_many({"id": {"$in": rule_ids}})).deleted_count
    try:
        await db.commission_rules.insert_one({**merged})
    except Exception:
        if originals:
            await db.commission_rules.insert_many(originals)  # put everything back as it was
        raise
    # merge history: full original rules kept for audit
    await db.rule_merge_log.insert_one({
        "id": str(uuid.uuid4()), "kind": kind, "at": now.isoformat(), "by": user.full_name or user.username, "merged_rule_id": merged["id"],
        "merged_name": merged.get("name"), "insurer": merged.get("insurer"), "products": merged.get("products") or [], "rate": group.rate,
        "originals": [r.model_dump() for r in group.rules], "original_docs": originals})
    return MergeResult(merged_rule_id=merged["id"], deleted=deleted)


@router.post("/commission/rules/merge", response_model=MergeResult)
async def merge_rules(body: MergeIn, kind: Literal["receivable", "payable"] = Query(...), user: User = Depends(admin_only)):
    """Re-checks the group now, then replaces its rules with one All ages / All business rule (same rate)."""
    return await _do_merge(kind, body.rule_ids, user, (await _groups(kind))[1])


@router.post("/commission/rules/merge-all-safe", response_model=MergeAllResult)
async def merge_all_safe(kind: Literal["receivable", "payable"] = Query(...), user: User = Depends(admin_only)):
    """Merge every safe group, re-checking after each merge (one merge can change whether another is safe)."""
    res, tried = MergeAllResult(merged_groups=0, deleted=0, skipped=0), set()
    for _ in range(200):
        groups, by_ids = await _groups(kind)
        nxt = next((g for g in groups if g.safe and frozenset(r.id for r in g.rules) not in tried), None)
        if not nxt:
            res.skipped = sum(1 for g in groups if not g.safe)
            break
        ids = [r.id for r in nxt.rules]
        tried.add(frozenset(ids))
        r = await _do_merge(kind, ids, user, by_ids)
        res.merged_groups += 1
        res.deleted += r.deleted
    return res


@router.get("/commission/rules/merge-log", response_model=List[MergeLogEntry])
async def merge_log(kind: Literal["receivable", "payable"] = Query(...), _: User = Depends(admin_only)):
    return [MergeLogEntry(**d) for d in await db.rule_merge_log.find({"kind": kind}, {"_id": 0, "original_docs": 0}).sort("at", -1).to_list(200)]


@router.get("/commission/rules/merge-log/excel")
async def merge_log_excel(kind: Literal["receivable", "payable"] = Query(...), _: User = Depends(admin_only)):
    """Merge history as an Excel file — one row per original rule that was combined."""
    import io
    from fastapi.responses import StreamingResponse
    from openpyxl import Workbook
    from openpyxl.styles import Font
    from lib.excel_safe import neutralise_formulas

    entries = await db.rule_merge_log.find({"kind": kind}, {"_id": 0, "original_docs": 0}).sort("at", -1).to_list(5000)
    wb = Workbook()
    ws = wb.active
    ws.title = "Merge history"
    head = ["Merged at", "Merged by", "Company", "Products", "Rate", "Merged rule", "Original rule", "Original ages", "Original business types", "Status", "Undone at", "Undone by"]
    ws.append(head)
    for c in ws[1]:
        c.font = Font(bold=True)
    j = lambda v, empty: ", ".join(v) if v else empty  # noqa: E731
    for e in entries:
        for o in e.get("originals") or [{}]:
            ws.append([e.get("at"), e.get("by"), e.get("insurer") or "All companies", j(e.get("products"), "All products"), e.get("rate"),
                       e.get("merged_name") or "Rule", o.get("name") or "Rule", j(o.get("vehicle_ages"), "All"), j(o.get("business_types"), "All"),
                       "Undone" if e.get("undone_at") else "Merged", e.get("undone_at") or "", e.get("undone_by") or ""])
    for i, w in enumerate([22, 18, 26, 26, 14, 30, 30, 20, 24, 10, 22, 18]):
        ws.column_dimensions[chr(65 + i)].width = w
    ws.freeze_panes = "A2"
    buf = io.BytesIO()
    neutralise_formulas(wb)
    wb.save(buf)
    buf.seek(0)
    name = f"merge_history_{kind}_{now_utc().date().isoformat()}.xlsx"
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.post("/commission/rules/merge-log/{id}/undo", response_model=MergeLogEntry)
async def undo_merge(id: str, user: User = Depends(admin_only)):
    """Put the original rules back and remove the merged rule — only while the merged rule is unchanged since the merge."""
    e = await db.rule_merge_log.find_one({"id": id}, {"_id": 0})
    if not e:
        raise HTTPException(status_code=404, detail="Merge not found")
    if e.get("undone_at"):
        raise HTTPException(status_code=409, detail="This merge was already undone")
    merged = await db.commission_rules.find_one({"id": e["merged_rule_id"]}, {"_id": 0})
    if not merged:
        raise HTTPException(status_code=409, detail="The merged rule no longer exists — nothing to undo")
    if merged.get("superseded_by") or await db.commission_rules.find_one({"version_of": merged["id"]}, {"_id": 1}):
        raise HTTPException(status_code=409, detail="The merged rule was edited or stopped after the merge — undo is not possible; change the rule instead")
    originals = e.get("original_docs") or []
    if not originals:
        raise HTTPException(status_code=409, detail="Original rules were not stored for this merge")
    if await db.commission_rules.find_one({"id": {"$in": [o["id"] for o in originals]}}, {"_id": 1}):
        raise HTTPException(status_code=409, detail="An original rule already exists again — nothing to undo")
    await db.commission_rules.delete_one({"id": merged["id"]})
    try:
        await db.commission_rules.insert_many(originals)
    except Exception:
        await db.commission_rules.delete_many({"id": {"$in": [o["id"] for o in originals]}})
        await db.commission_rules.insert_one(merged)  # back to the merged state
        raise HTTPException(status_code=409, detail="Could not restore the original rules (a matching rule was added since) — nothing changed")
    stamp = {"undone_at": now_utc().isoformat(), "undone_by": user.full_name or user.username}
    await db.rule_merge_log.update_one({"id": id}, {"$set": stamp})
    e.pop("original_docs", None)
    return MergeLogEntry(**{**e, **stamp})
