"""Receivables Update — upload ANY insurer's grid once: receivable rules, RTO groups and declined RTO / model / vehicle
entries are generated automatically, reviewed on one screen, saved through the existing rule services (versioning,
effective dates, payable ≤ receivable checks) and can be rolled back as one batch. Saved policy commissions never change."""
import os
import re
import tempfile
import uuid
from datetime import date
from typing import List

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile

from lib.auth import require_roles
from lib.db import db
from lib.rate_change_alerts import record as record_alerts, snapshot as rate_snapshot
from lib.insurer_upload import FIELDS, counts, decode_remarks, norm_head, read_workbook
from models.auto_upload import (AutoAction, AutoApplyIn, AutoApplyOut, AutoBatch, AutoConfirm, AutoDeclined, AutoRead, AutoRule,
                                AutoSynonyms)
from models.commission import Broker, CompanyZone, DeclinedRto
from models.common import now_utc
from models.user import User
from routers.commission import _today
from routers.declined_rtos import _codes, _words

router = APIRouter(prefix="/commission/auto-upload", tags=["auto-upload"])
admin_only = require_roles("admin")
SNAP = ("commission_rules", "declined_rtos", "company_zones", "brokers")
AI_EXT = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}


async def _synonyms() -> dict:
    doc = await db.app_settings.find_one({"key": "auto_upload_synonyms"}, {"_id": 0}) or {}
    return doc.get("extra") or {}


@router.get("/synonyms", response_model=AutoSynonyms)
async def get_synonyms(_: User = Depends(admin_only)):
    return AutoSynonyms(extra=await _synonyms(), fields=FIELDS)


@router.put("/synonyms", response_model=AutoSynonyms)
async def put_synonyms(body: AutoSynonyms, _: User = Depends(admin_only)):
    bad = [f"{k} → {v}" for k, v in body.extra.items() if v not in FIELDS or not norm_head(k)]
    if bad:
        raise HTTPException(status_code=400, detail=f"Unknown field in: {', '.join(bad[:3])} — use one of {', '.join(FIELDS)}")
    await db.app_settings.update_one({"key": "auto_upload_synonyms"}, {"$set": {"extra": body.extra}}, upsert=True)
    return AutoSynonyms(extra=body.extra, fields=FIELDS)


@router.post("/read", response_model=AutoRead)
async def read_file(file: UploadFile = File(...), insurer: str = Form(""), _: User = Depends(admin_only)):
    """Parse only — nothing is saved."""
    from routers.commission_grid import _lookups
    name = file.filename or "grid"
    ext = os.path.splitext(name.lower())[1]
    data = await file.read()
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File is larger than 15 MB")
    await ensure_standard_groups()
    lk = await _lookups()
    insurers = lk["insurers"]
    if insurer and insurer not in insurers:
        raise HTTPException(status_code=400, detail=f"Unknown insurance company '{insurer}'")
    if ext in (".xlsx", ".xlsm", ".csv"):
        try:
            out = read_workbook(data, name, insurer or None, insurers, lk["zones"], await _synonyms())
        except Exception:
            raise HTTPException(status_code=400, detail="Could not read this file — save it as .xlsx and try again")
    elif ext in AI_EXT:
        out = None
        if ext == ".pdf":  # ruled tables → deterministic reader (same as Excel); otherwise AI
            try:
                out = read_workbook(data, name, insurer or None, insurers, lk["zones"], await _synonyms())
            except Exception:
                out = None
            if out and not (out["rules"] or out["zones"] or out["declined"]):
                out = None
            if out:
                out["notes"].insert(0, "PDF tables read directly (no AI) — same rules as the Excel reader")
        if out is None:
            out = await _ai_read(data, name, ext, insurer, lk)
    else:
        raise HTTPException(status_code=400, detail="Upload an Excel (.xlsx), CSV, PDF or image (PNG / JPG / WEBP) — old .xls files: save as .xlsx first")
    if not (out["rules"] or out["zones"] or out["declined"]):
        raise HTTPException(status_code=422, detail="No commission grid, RTO list or declined list found in this file")
    known = {b["name"].lower() for b in lk["brokers"]} | {(b.get("code") or "").lower() for b in lk["brokers"]}
    today = _today()
    return AutoRead(file_name=name, insurer=out["insurer"], insurers=insurers, new_brokers=[b for b in out["brokers"] if b.lower() not in known],
                    rules=out["rules"], zones=out["zones"], declined=out["declined"], confirmations=out["confirmations"], notes=out["notes"],
                    counts=counts(out["rules"], out["zones"], out["declined"], out["confirmations"]), default_from=f"{today[:7]}-01")


async def _ai_read(data: bytes, name: str, ext: str, insurer: str, lk: dict) -> dict:
    """PDF / image: the existing AI grid reader, then the same remark decoding as Excel."""
    from lib.grid_ai import read_grid
    from models.masters import PRODUCT_TYPES
    from models.policy import AGE_BANDS
    from routers.commission_grid import ALL_PRODUCTS
    hints = {"insurers": [insurer] if insurer else lk["insurers"], "brokers": [b["name"] for b in lk["brokers"]], "ptypes": list(PRODUCT_TYPES),
             "products": ALL_PRODUCTS, "ages": AGE_BANDS}
    with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
        tmp.write(data)
        path = tmp.name
    try:
        rows, _note, dec = await read_grid(path, AI_EXT[ext], name, "receivable", hints, f"auto-{uuid.uuid4()}")
    except Exception:
        raise HTTPException(status_code=502, detail="The AI could not read this file — try a clearer scan or the Excel version")
    finally:
        os.unlink(path)
    ins = insurer or next((r.insurer for r in rows if r.insurer), None)
    metro = [(z["name"], z["rtos"]) for z in lk["zones"] if "metro" in z["name"].lower() and z.get("insurer") in (None, ins)]
    split = lambda v: [x.strip() for x in str(v or "").split(",") if x.strip()]  # noqa: E731
    rules, confirms = [], []
    for i, r in enumerate(rows, start=1):
        ref = f"{name} · AI row {i}"
        cond, labels, unparsed = decode_remarks(r.remarks or "", metro)
        confirms += [AutoConfirm(source_ref=ref, text=u, reason="UW remark could not be converted — rule left unticked") for u in unparsed]
        products = split(r.products)
        rules.append(AutoRule(include=not unparsed and not r.needs_review, name=(r.name or f"{(ins or '').split()[0] if ins else ''} {r.products or r.ptype or ''}").strip()[:120] or f"Rule {i}",
                              product_text=r.products or r.ptype or "", ptype=r.ptype, products=products, broker=r.broker, gvw_min=r.gvw_min, gvw_max=r.gvw_max,
                              vehicle_ages=split(r.vehicle_ages), cover=(r.cover or "").lower() if (r.cover or "").lower() in ("package", "satp") else "any",
                              ncb=cond.get("ncb") or (r.ncb if r.ncb in ("with", "without") else "any"), rtos=cond.get("rtos") or split(r.rtos), rto_label=cond.get("rto_label"),
                              exclude_rtos=cond.get("exclude_rtos", []), exclude_rto_label=cond.get("exclude_rto_label"), makes=cond.get("makes") or split(r.makes),
                              exclude_makes=cond.get("exclude_makes", []), exclude_new_makes=cond.get("exclude_new_makes", []), hazardous_less=cond.get("hazardous_less"),
                              od_percent=r.od_percent, tp_percent=r.tp_percent, net_percent=r.net_percent, odtp_percent=r.odtp_percent, uw_remarks=r.remarks,
                              conditions=labels, unparsed=unparsed, source_ref=ref))
    declined = [AutoDeclined(kind="model" if d.models else "rto", summary=d.note or ", ".join([*d.rtos, *d.makes, *d.models])[:80], product_type=d.ptype,
                             products=split(d.products), rtos=split(d.rtos), makes=split(d.makes), models=split(d.models), gvw_min=d.gvw_min, gvw_max=d.gvw_max,
                             note=d.note, source_ref=f"{name} · AI declined") for d in dec]
    return {"insurer": ins, "rules": rules, "zones": [], "declined": declined, "confirmations": confirms, "notes": ["Read by AI — check every rate against the file"],
            "brokers": sorted({r.broker for r in rows if r.broker})}


async def ensure_standard_groups() -> None:
    """Standard Metro RTO groups for all companies (insurer None) — created ONCE. After that the admin owns them in
    Commission Grid → RTO groups (edit / rename / delete / add e.g. Madurai Metro); they are never re-created or overwritten."""
    from lib.insurer_upload import STANDARD_RTO_GROUPS
    if await db.app_settings.find_one({"key": "standard_rto_groups_seeded"}, {"_id": 1}):
        return
    for name, codes in STANDARD_RTO_GROUPS:
        if not await db.company_zones.find_one({"insurer": None, "name": name}, {"_id": 1}):
            await db.company_zones.insert_one(CompanyZone(insurer=None, name=name, rtos=codes).model_dump())
    await db.app_settings.update_one({"key": "standard_rto_groups_seeded"}, {"$set": {"at": now_utc().isoformat()}}, upsert=True)


def _raw(r: AutoRule, insurer: str, batch: str | None) -> dict:
    return {"kind": "Receivable", "name": r.name, "insurer": insurer, "broker": r.broker or "", "ptype": r.ptype or "", "products": ", ".join(r.products),
            "rtos": ", ".join(r.rtos), "vehicle_ages": ", ".join(r.vehicle_ages), "makes": ", ".join(r.makes), "ncb": r.ncb if r.ncb != "any" else "",
            "cover": r.cover if r.cover != "any" else "", "gvw_min": r.gvw_min, "gvw_max": r.gvw_max, "od_percent": r.od_percent, "tp_percent": r.tp_percent,
            "net_percent": r.net_percent, "odtp_percent": r.odtp_percent, "exclude_makes": r.exclude_makes, "exclude_rtos": r.exclude_rtos,
            "exclude_new_makes": r.exclude_new_makes, "hazardous_less": r.hazardous_less, "age_max_years": r.age_max_years, "dis_percent": r.dis_percent, "uw_remarks": r.uw_remarks,
            "source_ref": r.source_ref, "import_batch": batch}


async def _snapshot() -> dict:
    return {c: {d["id"]: d for d in await db[c].find({}, {"_id": 0}).to_list(20000) if d.get("id")} for c in SNAP}


def _decl_key(d: dict) -> tuple:
    return (d.get("product_type"), tuple(sorted(d.get("products") or [])), d.get("gvw_min"), d.get("gvw_max"), d.get("age_min"), d.get("age_max"),
            tuple(sorted(d.get("makes") or [])))


async def _apply_declined(items: List[AutoDeclined], insurer: str, preview: bool, user: User, batch: str | None) -> List[AutoAction]:
    existing = await db.declined_rtos.find({"insurer": insurer}, {"_id": 0}).to_list(2000)
    out = []
    for it in items:
        if not it.include:
            continue
        label = f"Declined {'RTO' if it.kind == 'rto' else it.kind} · {it.summary}"
        try:
            body = {"insurer": insurer, "product_type": it.product_type, "products": it.products, "rtos": _codes(it.rtos), "makes": _words(it.makes),
                    "models": _words(it.models), "gvw_min": it.gvw_min, "gvw_max": it.gvw_max, "age_min": it.age_min, "age_max": it.age_max,
                    "note": (it.note or "")[:200] or None, "source_ref": it.source_ref, "import_batch": batch}
            if not (body["rtos"] or body["makes"] or body["models"] or any(body[k] is not None for k in ("gvw_min", "gvw_max", "age_min", "age_max"))):
                raise ValueError("no RTO / make / model / GVW / age criterion")
            same = next((e for e in existing if _decl_key(e) == _decl_key(body) and bool(e.get("rtos")) == bool(body["rtos"])
                         and bool(e.get("models")) == bool(body["models"])), None)
            if same:
                add_r, add_m = set(body["rtos"]) - set(same.get("rtos") or []), set(body["models"]) - set(same.get("models") or [])
                if not add_r and not add_m:
                    out.append(AutoAction(label=label, action="unchanged"))
                    continue
                if not preview:
                    await db.declined_rtos.update_one({"id": same["id"]}, {"$set": {"rtos": sorted({*same.get("rtos", []), *add_r}),
                                                                                    "models": sorted({*same.get("models", []), *add_m}), "import_batch": batch}})
                out.append(AutoAction(label=label, action="update", detail=f"adds {', '.join(sorted(add_r | add_m))}"))
                continue
            if not preview:
                await db.declined_rtos.insert_one(DeclinedRto(**body, created_by_name=user.full_name).model_dump())
            out.append(AutoAction(label=label, action="create", detail=", ".join(body["rtos"][:6] or body["models"][:4] or body["makes"]) or None))
        except (ValueError, HTTPException) as e:
            out.append(AutoAction(label=label, action="error", detail=str(getattr(e, "detail", e))))
    return out


async def _apply_zones(zones, insurer: str, preview: bool) -> List[AutoAction]:
    out = []
    for z in zones:
        if not z.include:
            continue
        codes = sorted(set(z.rtos))
        old = await db.company_zones.find_one({"insurer": insurer, "name": {"$regex": f"^{re.escape(z.name)}$", "$options": "i"}}, {"_id": 0})
        label = f"RTO group · {z.name} ({len(codes)} codes)"
        if not codes:
            out.append(AutoAction(label=label, action="error", detail="no RTO codes"))
        elif old and sorted(old.get("rtos") or []) == codes:
            out.append(AutoAction(label=label, action="unchanged"))
        elif old:
            if not preview:
                await db.company_zones.update_one({"id": old["id"]}, {"$set": {"rtos": codes}})
            out.append(AutoAction(label=label, action="update", detail=f"{len(old.get('rtos') or [])} → {len(codes)} codes"))
        else:
            if not preview:
                await db.company_zones.insert_one(CompanyZone(insurer=insurer, name=z.name, rtos=codes).model_dump())
            out.append(AutoAction(label=label, action="create"))
    return out


@router.post("/apply", response_model=AutoApplyOut)
async def apply(body: AutoApplyIn, background: BackgroundTasks, user: User = Depends(admin_only)):
    """preview=true → what would be created / updated / unchanged (nothing saved). preview=false → save + one rollback batch."""
    from routers.commission_grid import _lookups, process_rows
    try:
        date.fromisoformat(body.valid_from)
    except ValueError:
        raise HTTPException(status_code=400, detail="Effective from must be a date (YYYY-MM-DD)")
    if body.valid_from[:7] != _today()[:7]:
        raise HTTPException(status_code=400, detail="Rate effective date must be within the current month")
    lk = await _lookups()
    if body.insurer not in lk["insurers"]:
        raise HTTPException(status_code=400, detail=f"Unknown insurance company '{body.insurer}'")
    known = {b["name"].lower() for b in lk["brokers"]} | {(b.get("code") or "").lower() for b in lk["brokers"] if b.get("code")}
    new_brokers = sorted({r.broker for r in body.rules if r.include and r.broker and r.broker.lower() not in known})
    batch = None if body.preview else str(uuid.uuid4())
    before = None if body.preview else await _snapshot()
    on = max(body.valid_from, _today())
    rates_before = None if body.preview else await rate_snapshot(user, body.insurer, on)
    broker_acts = [AutoAction(label=f"Broker · {b}", action="create", detail="new broker from the file") for b in new_brokers]
    if not body.preview:
        for b in new_brokers:
            await db.brokers.insert_one(Broker(name=b).model_dump())
    zones = await _apply_zones(body.zones, body.insurer, body.preview)
    declined = await _apply_declined(body.declined, body.insurer, body.preview, user, batch)
    parsed = [(i, _raw(r, body.insurer, batch), "Rules") for i, r in enumerate(body.rules, start=1) if r.include]
    extra = tuple({"id": f"new-{b}", "name": b, "code": None} for b in new_brokers) if body.preview else ()
    res = await process_rows(parsed, body.preview, body.valid_from, None, False, extra)
    if body.preview:
        return AutoApplyOut(preview=True, rules=res, zones=zones, declined=declined, brokers=broker_acts)
    after = await _snapshot()
    created = {c: [i for i in after[c] if i not in before[c]] for c in SNAP}
    changed = {c: [d for i, d in before[c].items() if i in after[c] and after[c][i] != d] for c in SNAP}
    summary = (f"{res.created} new · {res.updated} updated · {res.unchanged} unchanged rules · "
               f"{sum(a.action != 'unchanged' and a.action != 'error' for a in zones)} RTO groups · {sum(a.action in ('create', 'update') for a in declined)} declined entries")
    await db.rule_upload_batches.insert_one({"id": batch, "file_name": body.file_name, "insurer": body.insurer, "valid_from": body.valid_from,
                                             "by_name": user.full_name, "at": now_utc().isoformat(), "summary": summary, "created": created, "changed": changed,
                                             "rolled_back_at": None})
    n_alerts, n_partners = await record_alerts(rates_before, await rate_snapshot(user, body.insurer, on), on, f"Grid upload · {body.file_name}", batch, background)
    return AutoApplyOut(preview=False, batch_id=batch, rules=res, zones=zones, declined=declined, brokers=broker_acts, rate_alerts=n_alerts, alert_partners=n_partners)


@router.get("/batches", response_model=List[AutoBatch])
async def batches(_: User = Depends(admin_only)):
    docs = await db.rule_upload_batches.find({}, {"_id": 0, "created": 0, "changed": 0}).sort("at", -1).to_list(50)
    latest = next((d["id"] for d in docs if not d.get("rolled_back_at")), None)
    return [AutoBatch(**d, can_rollback=d["id"] == latest) for d in docs]


@router.post("/batches/{id}/rollback", response_model=AutoBatch)
async def rollback(id: str, _: User = Depends(admin_only)):
    """Exact pre-upload state of the rules / declined / RTO groups / brokers this upload touched. Only the latest upload
    can be rolled back (an older one may have been built on by a later upload). Saved policy commissions are not touched."""
    b = await db.rule_upload_batches.find_one({"id": id}, {"_id": 0})
    if not b:
        raise HTTPException(status_code=404, detail="Upload not found")
    latest = await db.rule_upload_batches.find_one({"rolled_back_at": None}, {"_id": 0, "id": 1}, sort=[("at", -1)])
    if b.get("rolled_back_at") or not latest or latest["id"] != id:
        raise HTTPException(status_code=409, detail="Only the latest upload that is not rolled back can be rolled back")
    for c in SNAP:
        if b["created"].get(c):
            await db[c].delete_many({"id": {"$in": b["created"][c]}})
        for d in b["changed"].get(c) or []:
            await db[c].replace_one({"id": d["id"]}, d, upsert=True)
    at = now_utc().isoformat()
    await db.rule_upload_batches.update_one({"id": id}, {"$set": {"rolled_back_at": at}})
    await db.partner_rate_alerts.update_many({"batch_id": id}, {"$set": {"withdrawn": True}})  # the rates went back → alerts no longer true
    b.update(rolled_back_at=at)
    return AutoBatch(**{k: v for k, v in b.items() if k not in ("created", "changed")}, can_rollback=False)
