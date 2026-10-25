"""Admin-only commission recalculation with preview + audit trail, and the missing-payables dashboard alert."""
import asyncio
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException

from lib.auth import require_roles
from lib.db import db
from lib.snapshot import blocked_reason, fresh_values, resnapshot, values_of
from lib.commission import _overlap_text, commissions_for, load_full_context
from lib.recalc_scope import broker_names, condition_miss, grid_miss, load_rule, scope_of, tally
from models.recalc import CommissionAudit, MissingPayableAgent, MissingPayables, RecalcApplyIn, RecalcPreview, RecalcPreviewIn, RecalcResult, RecalcRow
from models.user import User
from routers.commission import _today
from routers.commission_grid import agent_label
from routers.rule_tools import _current, payable_source

router = APIRouter()
admin_only = require_roles("admin")
LIVE = {"is_deleted": {"$ne": True}}
# bulk recalculation runs strictly one policy at a time with a short pause between each, so big batches never spike the CPU
RECALC_PAUSE = 0.05  # seconds


async def _load(ids: list[str]) -> list[dict]:
    ids = list(dict.fromkeys(ids))
    docs = await db.policies.find({"id": {"$in": ids}, **LIVE}, {"_id": 0, "history": 0}).to_list(len(ids))
    if len(docs) != len(ids):
        raise HTTPException(status_code=404, detail="Some selected policies were not found — refresh and try again")
    order = {pid: i for i, pid in enumerate(ids)}
    return sorted(docs, key=lambda d: order[d["id"]])


async def _preview(docs: list[dict], ctx: tuple | None = None, rule_id: Optional[str] = None) -> RecalcPreview:
    """With rule_id, every policy is re-validated on the server against that rule's full scope; policies outside it are
    excluded (counted with a reason, never listed, never recalculated) — the same check for preview and execution."""
    ctx = ctx or await load_full_context()  # grid, partners, holds read once for the whole batch, not once per policy
    out = RecalcPreview()
    fresh_by_id: dict = {}
    if rule_id:
        rule, brokers = await load_rule(rule_id), await broker_names()
        out.scope = await scope_of(rule, brokers)
        agents, keep, reasons = ctx[1], [], []
        for d in docs:
            miss = condition_miss(rule, d, agents, brokers)
            if not miss:
                fresh_by_id[d["id"]] = await fresh_values(d, ctx)
                miss = grid_miss(rule, fresh_by_id[d["id"]])
            (reasons.append(miss) if miss else keep.append(d))
        docs, out.excluded, out.excluded_reasons = keep, len(reasons), tally(reasons)
    current = await commissions_for(docs, ctx=ctx) if docs else {}  # the stored snapshot (frozen now if it was not yet)
    for i, d in enumerate(docs):
        if i:
            await asyncio.sleep(RECALC_PAUSE)
        before, after = values_of(current.get(d["id"])), values_of(fresh_by_id.get(d["id"]) or await fresh_values(d, ctx))
        f = d.get("fields") or {}
        row = RecalcRow(policy_id=d["id"], policy_number=f.get("policy_number"), customer_name=f.get("customer_name"), agent_name=d.get("agent_name"),
                        status=d.get("status") or "", before=before, after=after, changed=before != after, blocked=blocked_reason(d))
        out.rows.append(row)
        if row.blocked:
            out.blocked += 1
        else:
            out.eligible += 1
            out.changed += int(row.changed)
    return out


@router.post("/commission/recalculate/preview", response_model=RecalcPreview)
async def recalc_preview(body: RecalcPreviewIn, _: User = Depends(admin_only)):
    """Existing (snapshot) vs revised commission for the selected policies — nothing is saved."""
    return await _preview(await _load(body.policy_ids), rule_id=body.rule_id)


@router.post("/commission/recalculate", response_model=RecalcResult)
async def recalc_apply(body: RecalcApplyIn, user: User = Depends(admin_only)):
    """Replace the snapshot of exactly the selected, unsettled policies with today's grid; every change is audited."""
    docs = await _load(body.policy_ids)
    ctx = await load_full_context()
    pre = await _preview(docs, ctx, body.rule_id)  # execution re-validates scope + protection; stale selections are dropped
    res = RecalcResult(batch_id=str(uuid.uuid4()), rows=pre.rows, eligible=pre.eligible, changed=pre.changed, blocked=pre.blocked,
                       scope=pre.scope, excluded=pre.excluded, excluded_reasons=pre.excluded_reasons)
    by_id = {d["id"]: d for d in docs}
    for row in res.rows:
        if row.blocked:
            continue
        if res.updated:
            await asyncio.sleep(RECALC_PAUSE)
        doc = await db.policies.find_one({"id": row.policy_id}, {"_id": 0, "history": 0}) or by_id[row.policy_id]
        if blocked_reason(doc):  # settled between preview and now (statement / confirmed deduction) → never touched
            row.blocked = blocked_reason(doc)
            res.blocked += 1
            res.eligible -= 1
            continue
        row.before, row.after = await resnapshot(doc, user, "admin_recalculate", body.reason.strip(), res.batch_id, ctx)
        row.changed = row.before != row.after
        res.updated += 1
    return res


@router.get("/commission/recalc-log", response_model=list[CommissionAudit])
async def recalc_log(policy_id: Optional[str] = None, _: User = Depends(admin_only)):
    q = {"policy_id": policy_id} if policy_id else {}
    return await db.commission_audit.find(q, {"_id": 0}).sort("at", -1).to_list(500)


# ---------- missing payables alert ----------
async def _watched() -> tuple[list[dict], list[dict]]:
    """Alert docs + the current live version of each watched receivable rule (old ids follow superseded_by)."""
    alerts = await db.payable_alerts.find({"dismissed": False}, {"_id": 0}).to_list(2000)
    if not alerts:
        return [], []
    today = _today()
    rules = {r["id"]: r for r in await db.commission_rules.find({"kind": "receivable"}, {"_id": 0}).to_list(10000)}
    live, seen = [], set()
    for a in alerts:
        r = rules.get(a["rule_id"])
        for _ in range(50):
            if not r or r.get("superseded_by") in (None, "ended"):
                break
            r = rules.get(r["superseded_by"])
        if r and not r.get("superseded_by") and r.get("active", True) and (not r.get("valid_to") or r["valid_to"] >= today) and r["id"] not in seen:
            seen.add(r["id"])
            live.append(r)
    return alerts, live


@router.get("/commission/missing-payables", response_model=MissingPayables)
async def missing_payables(_: User = Depends(admin_only)):
    """Agents with no payable (own rule, group margin / rule or common rule) on recently uploaded receivables. Rules that every
    agent is now covered on stop being watched, so the alert clears by itself."""
    alerts, recs = await _watched()
    if not recs:
        return MissingPayables()
    today = _today()
    pays = [r for r in await _current("payable") if r.get("active", True) and (not r.get("valid_to") or r["valid_to"] >= today)]
    agents = await db.users.find({"role": "agent", "active": {"$ne": False}}, {"_id": 0}).sort("username", 1).to_list(5000)
    groups = {g["name"]: g for g in await db.agent_groups.find({}, {"_id": 0}).to_list(500)}
    out = MissingPayables(rule_count=len(recs), since=min(a["created_at"] for a in alerts))
    # agents x watched receivables x payable rules is pure CPU: worker thread, so it never freezes the server for other users
    rows, missing = await asyncio.to_thread(_missing_by_agent, agents, groups, recs, pays, today)
    for a, names in rows:
        out.agents.append(MissingPayableAgent(agent_id=a["id"], agent_label=agent_label(a), missing_count=len(names), receivables=names))
    covered = {r["id"] for r in recs} - missing
    if covered:  # every agent has a payable now → stop watching these rules
        await db.payable_alerts.update_many({"rule_id": {"$in": list(covered)}}, {"$set": {"dismissed": True, "resolved": True}})
    out.rule_count = len(recs) - len(covered)
    return out


def _missing_by_agent(agents: list, groups: dict, recs: list, pays: list, today: str) -> tuple[list, set]:
    """[(agent, receivable names with no payable for them)] + ids of receivables that some agent is still missing."""
    rows, missing = [], set()
    # a payable applies to a receivable only when their insurers overlap (first check in overlaps(); an exact-signature
    # payable has the same insurer), so filter once per receivable, in order, instead of rescanning every payable per agent
    cands = {r["id"]: [p for p in pays if _overlap_text(p.get("insurer"), r.get("insurer"))] for r in recs}
    for a in agents:
        g = groups.get(a.get("agent_group")) if a.get("agent_group") else None
        names = []
        for rec in recs:
            if payable_source(rec, a["id"], a.get("agent_group"), g, cands[rec["id"]], today)[0] == "missing":
                names.append(rec["name"])
                missing.add(rec["id"])
        if names:
            rows.append((a, names))
    return rows, missing


@router.post("/commission/missing-payables/dismiss", response_model=MissingPayables)
async def dismiss_missing_payables(_: User = Depends(admin_only)):
    await db.payable_alerts.update_many({"dismissed": False}, {"$set": {"dismissed": True}})
    return MissingPayables()
