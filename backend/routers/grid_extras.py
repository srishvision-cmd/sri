"""Metro Group Sync (re-apply an edited RTO group to already-saved rules, versioned from an effective date),
sample insurer grid download, and partner rate-change alerts."""
from datetime import date
from typing import List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import Response

from lib.auth import current_user, require_roles
from lib.commission import insurer_matches
from lib.db import db
from lib.rate_change_alerts import record, snapshot
from lib.sample_grid import sample_grid_xlsx
from models.commission import CommissionRuleIn
from models.common import now_utc
from models.grid_extras import (AlertReadIn, RateChangeAlert, ZoneSyncIn, ZoneSyncOut, ZoneSyncPreview, ZoneSyncResultRow, ZoneSyncRule)
from models.user import User
from routers.commission import _today, apply_rule_update

router = APIRouter(tags=["grid-extras"])
admin_only = require_roles("admin")
RULE_FIELDS = [k for k in CommissionRuleIn.model_fields if k != "apply_to_past"]


def _ins_ok(zone_ins: Optional[str], rule_ins: Optional[str]) -> bool:
    return not zone_ins or bool(rule_ins and insurer_matches(zone_ins, rule_ins))


async def _plan(zone_id: str) -> ZoneSyncPreview:
    z = await db.company_zones.find_one({"id": zone_id}, {"_id": 0})
    if not z:
        raise HTTPException(status_code=404, detail="RTO group not found")
    new = sorted(set(z["rtos"]))
    old = sorted(set(z["synced_rtos"] if z.get("synced_rtos") is not None else z["rtos"]))
    metro = "metro" in z["name"].lower()
    zones = await db.company_zones.find({"id": {"$ne": zone_id}}, {"_id": 0}).to_list(2000) if metro else []
    today = _today()
    rules = await db.commission_rules.find({"active": True, "superseded_by": None, "$or": [{"valid_to": None}, {"valid_to": {"$gte": today}}]},
                                           {"_id": 0}).to_list(20000)
    out = []
    for r in rules:
        if not _ins_ok(z.get("insurer"), r.get("insurer")):
            continue
        others = set()
        if metro:  # Metro / Non-Metro remarks save the union of every Metro group of that company
            for o in zones:
                if "metro" in o["name"].lower() and (not o.get("insurer") or (r.get("insurer") and insurer_matches(o["insurer"], r["insurer"]))):
                    others |= set(o["rtos"])
        for field in ("rtos", "exclude_rtos"):
            s = set(r.get(field) or [])
            if not s:
                continue
            after = None
            if metro and others and s in (others | set(old), others):
                after = others | set(new)
            elif old and set(old) <= s and set(old) != set(new):
                after = (s - set(old)) | set(new)
            if after is None or after == s:
                continue
            out.append(ZoneSyncRule(rule_id=r["id"], name=r.get("name") or "Rule", kind=r["kind"], insurer=r.get("insurer"), field=field,
                                    valid_from=r.get("valid_from"), before=sorted(s), after=sorted(after), added=sorted(after - s), removed=sorted(s - after)))
    out.sort(key=lambda x: (x.kind != "receivable", x.insurer or "", x.name))
    return ZoneSyncPreview(zone_id=zone_id, zone_name=z["name"], metro=metro, old_codes=old, new_codes=new, effective_from=today, rules=out)


@router.get("/commission/zones/{id}/sync-preview", response_model=ZoneSyncPreview)
async def sync_preview(id: str, _: User = Depends(admin_only)):
    """Saved rules (current versions, both receivable and payable) that still carry this group's old codes → before / after."""
    return await _plan(id)


@router.post("/commission/zones/{id}/sync", response_model=ZoneSyncOut)
async def sync_apply(id: str, body: ZoneSyncIn, background: BackgroundTasks, user: User = Depends(admin_only)):
    """Each ticked rule gets a NEW VERSION from the effective date with the group's new codes — earlier policies keep the old
    version and saved policy commissions never change. Partners whose payable rates change get a rate-change alert."""
    try:
        date.fromisoformat(body.effective_from)
    except ValueError:
        raise HTTPException(status_code=400, detail="Effective from must be a date (YYYY-MM-DD)")
    today = _today()
    if body.effective_from[:7] != today[:7]:
        raise HTTPException(status_code=400, detail="Effective date must be within the current month")
    plan = await _plan(id)
    by_rule: dict = {}
    for p in plan.rules:
        if p.rule_id in body.rule_ids:
            by_rule.setdefault(p.rule_id, []).append(p)
    if not by_rule:
        raise HTTPException(status_code=400, detail="None of the selected rules needs this group's codes any more — refresh the preview")
    on = max(body.effective_from, today)
    before = await snapshot(user, None, on)
    rows = []
    for rid, changes in by_rule.items():
        old = await db.commission_rules.find_one({"id": rid}, {"_id": 0})
        d = {k: old.get(k) for k in RULE_FIELDS}
        for k, f in CommissionRuleIn.model_fields.items():  # fields missing on older rules → model defaults
            if k in d and d[k] is None and f.default is not None and not callable(f.default):
                d[k] = f.default
        for c in changes:
            d[c.field] = c.after
        d["valid_from"] = body.effective_from
        try:
            await apply_rule_update(old, d)
            rows.append(ZoneSyncResultRow(rule_id=rid, name=changes[0].name, ok=True, detail=" · ".join(
                f"{'Not ' if c.field == 'exclude_rtos' else ''}RTO +{len(c.added)} / −{len(c.removed)}" for c in changes)))
        except HTTPException as e:
            rows.append(ZoneSyncResultRow(rule_id=rid, name=changes[0].name, ok=False, detail=str(e.detail)))
    ok = sum(r.ok for r in rows)
    alerts = 0
    if ok:
        if not await _plan_left(id):
            await db.company_zones.update_one({"id": id}, {"$set": {"synced_rtos": plan.new_codes}})
        after = await snapshot(user, None, on)
        alerts, _ = await record(before, after, on, f"RTO group sync · {plan.zone_name}", None, background)
    await db.zone_sync_log.insert_one({"zone_id": id, "zone_name": plan.zone_name, "effective_from": body.effective_from, "by_name": user.full_name,
                                       "at": now_utc().isoformat(), "updated": ok, "errors": len(rows) - ok})
    return ZoneSyncOut(updated=ok, errors=len(rows) - ok, rows=rows, rate_alerts=alerts)


async def _plan_left(id: str) -> int:
    return len((await _plan(id)).rules)


@router.get("/commission/auto-upload/sample")
async def sample_grid(insurer: str = "", _: User = Depends(require_roles("admin", "backoffice"))):
    """A filled-in example insurer grid in the layout the Receivables Update reader reads perfectly (with a README sheet)."""
    return Response(content=sample_grid_xlsx(insurer.strip()[:60]), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="Sample-Insurer-Grid.xlsx"'})


@router.get("/commission/rate-change-alerts", response_model=List[RateChangeAlert])
async def list_alerts(agent_id: str = "", include_read: bool = False, user: User = Depends(current_user)):
    """Partners: their own alerts. Admin: everyone's (or one partner's). Others: none."""
    if user.role == "agent":
        q: dict = {"agent_id": user.id}
    elif user.role == "admin":
        q = {"agent_id": agent_id} if agent_id else {}
    else:
        raise HTTPException(status_code=403, detail="Only partners and admin can see rate change alerts")
    q["withdrawn"] = {"$ne": True}
    if not include_read:
        q["read_at"] = None
    docs = await db.partner_rate_alerts.find(q, {"_id": 0}).sort("created_at", -1).to_list(300)
    return [RateChangeAlert(**d) for d in docs]


@router.post("/commission/rate-change-alerts/read")
async def read_alerts(body: AlertReadIn, user: User = Depends(require_roles("admin", "agent"))):
    q: dict = {"read_at": None}
    if user.role == "agent":
        q["agent_id"] = user.id
    if body.ids:
        q["id"] = {"$in": body.ids}
    elif user.role != "agent":
        raise HTTPException(status_code=400, detail="Pick the alerts to mark as read")
    res = await db.partner_rate_alerts.update_many(q, {"$set": {"read_at": now_utc().isoformat()}})
    return {"ok": True, "updated": res.modified_count}
