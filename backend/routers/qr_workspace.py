"""Backoffice Quotation Processing workspace on the Quote Request page (same request, same page):
vehicle data verification (original submitted data kept, corrections audited) · per-document verification · internal premium calculation through the
EXISTING calculator (/calculator create_quote → saved Q- quotation, same engine / masters / PDF) · per-insurer quote status, inspection and approval ·
sharing selected quotations with the partner · hourly pending-work reminders (platform cron).
No premium / commission / payment logic lives here; partner selection continues into the existing common Policy Issuance workflow."""
import hmac
import secrets
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import Response

from lib.db import db
from lib.notify import notify
from lib.storage import get_object, object_path, put_object
from models.common import now_utc
from models.quote_flow import TrackSelectIn, TrackLinkOut, TrackOut, TrackQuote, TrackStep, CalcSaveIn, CalcSaveOut, CalcSkipped, DocCheckIn, InspectionIn, QStatusIn, QuoteRequest, ShareIn, VehicleVerifyIn
from models.user import User
from routers.quote_flow import DOC_LABEL, MIME, OPEN_STATES, _backoffice_for, _ev, _load_qr, _now, _qr_out, _read_upload, staff, workers

router = APIRouter(tags=["quote-workspace"])
cron_router = APIRouter(tags=["cron"])
public_router = APIRouter(tags=["public-tracking"])  # no login: customers open /track/<token>
log = logging.getLogger(__name__)

# vehicle fields Backoffice may verify / correct (the calculator's VehicleDetails fields)
VEHICLE_KEYS = {"product_type", "product_code", "vehicle_status", "policy_type", "reg_no", "rto_code", "make", "model", "variant", "fuel", "electric", "cc", "seating",
                "gvw", "gvw_actual", "gcv_class", "gcv_carrier", "hazardous", "pcv_kind", "manufacture_year", "registration_date", "misc_class", "idv", "ex_showroom",
                "previous_ncb", "claim_last_year", "name_transfer", "policy_expired", "expired_over_90", "engine_no", "chassis_no", "zone", "cng_kit", "kit_type", "kit_idv"}
STATUS_EVENT = {"submitted_to_insurer": "Submitted to insurer", "response_pending": "Insurer response pending", "approval_pending": "Insurer approval requested",
                "approved": "Insurer approved", "rejected": "Insurer rejected", "ready_to_share": "Ready to share"}
SHAREABLE_INTERNAL = {"approved", "ready_to_share", "shared", "partner_selected"}


def _effective(d: dict) -> dict:
    return d.get("vehicle_verified") or d["vehicle"]


def _open_for_work(d: dict) -> None:
    if d["status"] in ("cancelled",):
        raise HTTPException(status_code=409, detail="This request is cancelled")


def _quote(d: dict, qid: str) -> dict:
    q = next((x for x in d.get("quotes", []) if x["id"] == qid), None)
    if not q:
        raise HTTPException(status_code=404, detail="Quotation not found")
    return q


# ---------------- vehicle data + documents ----------------
@router.put("/quote-requests/{id}/vehicle", response_model=QuoteRequest)
async def verify_vehicle(id: str, body: VehicleVerifyIn, user: User = Depends(staff)):
    d = await _load_qr(id, user)
    _open_for_work(d)
    cur = _effective(d)
    clean = {k: (None if v == "" else v) for k, v in body.vehicle.items() if k in VEHICLE_KEYS}
    if not clean.get("product_type", cur.get("product_type")):
        raise HTTPException(status_code=400, detail="Select the product")
    new = {**cur, **clean}
    changes = {k: [cur.get(k), new.get(k)] for k in clean if cur.get(k) != new.get(k)}
    now = _now()
    sets = {"vehicle_verified": new, "vehicle_verified_by_name": user.full_name, "vehicle_verified_at": now, "updated_at": now}
    ev = _ev(user, "Vehicle data verified", remarks=", ".join(f"{k}: {o if o is not None else '—'} → {n if n is not None else '—'}" for k, (o, n) in changes.items())[:500] or "no changes")
    await db.quote_requests.update_one({"id": id}, {"$set": sets, "$push": {"timeline": ev, "vehicle_history": {"at": now, "by_name": user.full_name, "changes": changes}}})
    return _qr_out(await _load_qr(id, user), user)


@router.post("/quote-requests/{id}/docs/{fid}/check", response_model=QuoteRequest)
async def check_doc(id: str, fid: str, body: DocCheckIn, user: User = Depends(staff)):
    d = await _load_qr(id, user)
    b = await db.quote_docs.find_one({"id": d.get("bundle_id")}, {"_id": 0, "files": 1}) or {}
    f = next((x for x in b.get("files", []) if x["id"] == fid), None)
    if not f:
        raise HTTPException(status_code=404, detail="Document not found")
    if body.status == "rejected" and not (body.remarks or "").strip():
        raise HTTPException(status_code=400, detail="Enter why the document is not acceptable")
    now = _now()
    word = "Document verified" if body.status == "verified" else "Document rejected"
    await db.quote_requests.update_one({"id": id}, {"$set": {f"doc_checks.{fid}": {"status": body.status, "remarks": (body.remarks or "").strip() or None, "by_name": user.full_name, "at": now},
                                                             "updated_at": now},
                                                    "$push": {"timeline": _ev(user, f"{word} · {DOC_LABEL.get(f['slot'], f['slot'])}", remarks=body.remarks, ref=f["file_name"])}})
    return _qr_out(await _load_qr(id, user), user)


# ---------------- Method A: internal calculation via the existing calculator ----------------
@router.post("/quote-requests/{id}/calculations", response_model=CalcSaveOut)
async def save_calculation(id: str, body: CalcSaveIn, user: User = Depends(staff)):
    """Saves a normal calculator quotation (Q- number, same engine, masters, eligibility and PDF) for the verified vehicle, then adds one
    Internally Calculated record per insurer with a complete premium. Never marked insurer-approved automatically."""
    from models.calculator import QuoteIn
    from routers.calculator import create_quote
    d = await _load_qr(id, user)
    if d["status"] in ("completed", "cancelled"):
        raise HTTPException(status_code=409, detail="This request is closed")
    if not d.get("vehicle_verified"):
        raise HTTPException(status_code=400, detail="Verify the vehicle data first (Request Details tab)")
    v = {k: val for k, val in _effective(d).items() if k in VEHICLE_KEYS}
    c = d["customer"]
    try:
        qin = QuoteIn(vehicle={**v, "customer_name": c["name"], "mobile": c.get("mobile"), "email": c.get("email"), "customer_type": c.get("customer_type") or "Individual"},
                      insurers=body.insurers, agent_id=d["agent_id"])
    except Exception as e:  # noqa: BLE001 — pydantic message → readable 400
        raise HTTPException(status_code=400, detail=f"Calculator inputs are not complete: {str(e).splitlines()[1] if len(str(e).splitlines()) > 1 else e}"[:300])
    from routers.calculator import preview
    pre = await preview(qin, user)  # same engine; nothing is saved unless at least one insurer has a complete premium
    if not any(x.status == "ok" for x in pre.quotes):
        raise HTTPException(status_code=400, detail="No insurer has a complete premium — " + "; ".join(f"{x.insurer}: {(x.reasons or [x.status])[0]}" for x in pre.quotes)[:600])
    q = await create_quote(qin, user)
    await db.calc_quotes.update_one({"id": q.id}, {"$set": {"quote_request_id": id, "quote_request_number": d["number"]}})
    now = _now()
    locked = {x["insurer"] for x in d.get("quotes", []) if x.get("method") == "internal" and x.get("qstatus") in ("shared", "partner_selected")}
    saved, skipped, rows = [], [], []
    for x in q.quotes:
        if x.status != "ok":
            skipped.append(CalcSkipped(insurer=x.insurer, status=x.status, reasons=x.reasons))
            continue
        if x.insurer in locked:
            skipped.append(CalcSkipped(insurer=x.insurer, status="locked", reasons=["Already shared with the partner — the shared calculation is kept"]))
            continue
        b = x.breakdown
        rows.append({"id": str(uuid.uuid4()), "insurer": x.insurer, "idv": q.vehicle.idv, "od_premium": b.net_od, "tp_premium": b.tp, "addon_premium": b.addons, "gst": b.gst,
                     "total_premium": b.final_premium, "covers": list(x.inputs.selected_addons), "policy_type": q.vehicle.policy_type, "valid_until": None,
                     "file_name": None, "has_file": False, "uploaded_by_name": user.full_name, "uploaded_at": now, "method": "internal", "qstatus": "calculated",
                     "product": q.vehicle.product_code or q.vehicle.product_type, "calc_id": q.id, "calc_number": q.number, "breakdown": b.model_dump(),
                     "vehicle_snapshot": q.vehicle.model_dump(), "settings_version": q.settings_version})
        saved.append(x.insurer)
    pull = {"quotes": {"method": "internal", "insurer": {"$in": saved}, "qstatus": {"$nin": ["shared", "partner_selected"]}}}
    if saved:
        await db.quote_requests.update_one({"id": id}, {"$pull": pull})
    sets = {"updated_at": now}
    if not d.get("assigned_to_id"):
        sets.update(assigned_to_id=user.id, assigned_to_name=user.full_name, assigned_at=now)
    if d["status"] == "open":
        sets["status"] = "working"
    evs = [_ev(user, f"Premium calculated · {q.number}", remarks=", ".join(f"{x.insurer} {'₹' + format(round(x.breakdown.final_premium), ',') if x.status == 'ok' else x.status}" for x in q.quotes))]
    if saved:
        evs.append(_ev(user, "Quotation saved · internally calculated", remarks=", ".join(saved), ref=q.number))
    await db.quote_requests.update_one({"id": id}, {"$set": sets, "$push": {"quotes": {"$each": rows}, "timeline": {"$each": evs}}})
    return CalcSaveOut(request=_qr_out(await _load_qr(id, user), user), calc_number=q.number, saved=saved, skipped=skipped)


# ---------------- per-insurer status / inspection ----------------
@router.post("/quote-requests/{id}/quotes/{qid}/status", response_model=QuoteRequest)
async def set_quote_status(id: str, qid: str, body: QStatusIn, user: User = Depends(staff)):
    d = await _load_qr(id, user)
    _open_for_work(d)
    q = _qr_out(d).quotes
    q = next((x for x in q if x.id == qid), None)
    if not q:
        raise HTTPException(status_code=404, detail="Quotation not found")
    if q.qstatus in ("shared", "partner_selected", "expired"):
        raise HTTPException(status_code=409, detail=f"This quotation is {q.qstatus.replace('_', ' ')} — its status can no longer be changed")
    if body.status == "ready_to_share" and q.method == "internal" and q.qstatus != "approved":
        raise HTTPException(status_code=409, detail="An internal calculation can be shared only after the insurer approves it — mark it Approved first")
    if body.status == "rejected" and not (body.remarks or "").strip():
        raise HTTPException(status_code=400, detail="Enter the insurer's rejection reason")
    now = _now()
    sets = {"quotes.$.qstatus": body.status, "updated_at": now}
    if body.status in ("approval_pending", "submitted_to_insurer", "response_pending"):
        sets["quotes.$.approval_requested_at"] = q.approval_requested_at or now
    await db.quote_requests.update_one({"id": id, "quotes.id": qid}, {"$set": sets, "$push": {"timeline": _ev(user, f"{STATUS_EVENT[body.status]} · {q.insurer}", remarks=body.remarks)}})
    return _qr_out(await _load_qr(id, user), user)


@router.put("/quote-requests/{id}/quotes/{qid}/inspection", response_model=QuoteRequest)
async def set_inspection(id: str, qid: str, body: InspectionIn, user: User = Depends(staff)):
    d = await _load_qr(id, user)
    _open_for_work(d)
    q = _quote(d, qid)
    if body.required and not body.reasons:
        raise HTTPException(status_code=400, detail="Select why the inspection is required")
    if "other" in body.reasons and not (body.other_reason or "").strip():
        raise HTTPException(status_code=400, detail="Enter the other reason")
    if body.required and body.status != "not_required" and not body.mode:
        raise HTTPException(status_code=400, detail="Select the inspection mode")
    if body.status == "not_recommended" and not (body.remarks or "").strip():
        raise HTTPException(status_code=400, detail="Enter the reason the vehicle was not recommended")
    old = q.get("inspection") or {}
    ins = {**body.model_dump(), "required": body.required, "status": body.status if body.required else "not_required",
           "evidence": old.get("evidence") or [], "updated_at": _now(), "updated_by_name": user.full_name}
    if body.mode == "waiver" and ins["status"] in ("pending", "in_progress"):
        ins["status"] = "waived"  # waiver is approved automatically
    word = "Inspection initiated" if body.required and not old.get("mode") and body.mode else "Inspection updated"
    await db.quote_requests.update_one({"id": id, "quotes.id": qid}, {"$set": {"quotes.$.inspection": ins, "updated_at": ins["updated_at"]},
                                                                      "$push": {"timeline": _ev(user, f"{word} · {q['insurer']}", remarks=f"{body.mode or '—'} · {ins['status'].replace('_', ' ')}" + (f" · {body.remarks}" if body.remarks else ""))}})
    return _qr_out(await _load_qr(id, user), user)


@router.post("/quote-requests/{id}/quotes/{qid}/inspection/evidence", response_model=QuoteRequest)
async def add_evidence(id: str, qid: str, file: UploadFile = File(...), user: User = Depends(staff)):
    d = await _load_qr(id, user)
    _open_for_work(d)
    q = _quote(d, qid)
    data, mime = await _read_upload(file)
    eid = str(uuid.uuid4())
    path = object_path(d["agent_id"], f"qr-inspection/{eid}", MIME[mime])
    await put_object(path, data, mime)
    ev = {"id": eid, "file_name": (file.filename or "evidence")[:120], "mime": mime, "uploaded_at": _now(), "uploaded_by_name": user.full_name, "storage_path": path}
    await db.quote_requests.update_one({"id": id, "quotes.id": qid}, {"$push": {"quotes.$.inspection.evidence": ev, "timeline": _ev(user, f"Inspection evidence uploaded · {q['insurer']}", ref=ev["file_name"])},
                                                                      "$set": {"updated_at": ev["uploaded_at"]}})
    return _qr_out(await _load_qr(id, user), user)


@router.get("/quote-requests/{id}/quotes/{qid}/inspection/evidence/{eid}")
async def get_evidence(id: str, qid: str, eid: str, user: User = Depends(staff)):
    d = await _load_qr(id, user)
    e = next((x for x in (_quote(d, qid).get("inspection") or {}).get("evidence", []) if x["id"] == eid), None)
    if not e:
        raise HTTPException(status_code=404, detail="Evidence not found")
    data, _ = await get_object(e["storage_path"])
    return Response(content=data, media_type=e["mime"], headers={"Content-Disposition": 'inline; filename="evidence"'})


# ---------------- share with partner ----------------
@router.post("/quote-requests/{id}/share", response_model=QuoteRequest)
async def share_quotes(id: str, body: ShareIn, user: User = Depends(staff)):
    d = await _load_qr(id, user)
    _open_for_work(d)
    by_id = {q.id: q for q in _qr_out(d).quotes}
    picked = []
    for qid in dict.fromkeys(body.quote_ids):
        q = by_id.get(qid)
        if not q:
            raise HTTPException(status_code=404, detail="Quotation not found")
        if q.qstatus in ("rejected", "expired"):
            raise HTTPException(status_code=409, detail=f"{q.insurer}: a {q.qstatus} quotation cannot be shared")
        if q.method == "internal" and q.qstatus not in SHAREABLE_INTERNAL:
            raise HTTPException(status_code=409, detail=f"{q.insurer}: internal calculation is not insurer-approved yet — only approved or external quotes can be shared")
        picked.append(q)
    now = _now()
    docs = [f"{q.insurer} — {'Quotation PDF ' + (q.calc_number or '') if q.method == 'internal' else (q.file_name or 'premium details')}" for q in picked]
    share = {"id": str(uuid.uuid4()), "at": now, "by_name": user.full_name, "quote_ids": [q.id for q in picked], "insurers": [q.insurer for q in picked],
             "documents": docs, "message": (body.message or "").strip() or None, "delivery": "Delivered in-app"}
    for q in picked:
        if q.qstatus != "partner_selected":
            await db.quote_requests.update_one({"id": id, "quotes.id": q.id}, {"$set": {"quotes.$.qstatus": "shared", "quotes.$.shared_at": now, "quotes.$.shared_by_name": user.full_name}})
    text = f"Quotations shared: {', '.join(share['insurers'])}." + (f" {share['message']}" if share["message"] else "")
    msg = {"id": str(uuid.uuid4()), "at": now, "by_id": user.id, "by_name": user.full_name, "role": user.role, "kind": "note", "text": text}
    await db.quote_requests.update_one({"id": id}, {"$set": {"updated_at": now}, "$push": {"shares": share, "messages": msg,
                                                                                         "timeline": _ev(user, "Quote shared with partner", remarks=", ".join(share["insurers"]), ref=share["message"])}})
    await notify([d["agent_id"], d["created_by_id"]], "qr_shared", share["id"], f"{d['number']}: {len(picked)} quotation(s) shared",
                 f"{', '.join(share['insurers'])} for {d['customer']['name']} — open to compare and select", f"/quote-requests/{id}", skip=user.id)
    return _qr_out(await _load_qr(id, user), user)


# ---------------- hourly pending-work reminders ----------------
PENDING_Q = ("submitted_to_insurer", "response_pending", "approval_pending")


async def remind_pending() -> dict:
    """Every hour: each Backoffice user (assigned, else everyone covering the partner) gets ONE refreshed bell reminder summarising their
    unfinished Quote Request work; Admins get the insurer-approval-pending summary. The previous unread reminder is marked read (superseded), never stacked."""
    per_user: dict[str, dict] = {}
    admins = [a["id"] for a in await db.users.find({"role": "admin", "active": {"$ne": False}}, {"_id": 0, "id": 1}).to_list(100)]
    admin_pending: list[str] = []
    cutoff = (now_utc() - timedelta(hours=1)).isoformat()
    async for d in db.quote_requests.find({"status": {"$in": OPEN_STATES}}, {"_id": 0, "id": 1, "number": 1, "status": 1, "agent_id": 1, "branch": 1, "assigned_to_id": 1,
                                                                             "quotes.qstatus": 1, "quotes.approval_requested_at": 1, "created_at": 1}):
        qs = d.get("quotes") or []
        approvals = sum(1 for q in qs if q.get("qstatus") in PENDING_Q)
        kind = "approval" if approvals else "no_quotes" if not qs and d["created_at"] <= cutoff else "unshared" if any(q.get("qstatus") in ("calculated", "external_received", "approved", "ready_to_share") for q in qs) and d["status"] != "info_needed" else None
        if not kind:
            continue
        to = [d["assigned_to_id"]] if d.get("assigned_to_id") else await _backoffice_for(d)
        for u in to:
            c = per_user.setdefault(u, {"approval": 0, "no_quotes": 0, "unshared": 0})
            c[kind] += 1
        if approvals:
            admin_pending.append(d["number"])
    sent = 0
    stamp = now_utc().strftime("%Y%m%d%H")
    # managers (Admin, set per Backoffice user in Users & Access) get their team's pending approvals
    team: dict[str, list[str]] = {}
    for b in await db.users.find({"id": {"$in": list(per_user)}, "role": "backoffice", "manager_id": {"$nin": [None, ""]}}, {"_id": 0, "id": 1, "full_name": 1, "manager_id": 1}).to_list(2000):
        if per_user[b["id"]]["approval"]:
            team.setdefault(b["manager_id"], []).append(f"{b['full_name']} ({per_user[b['id']]['approval']})")
    for mid, names in team.items():
        await db.notifications.update_many({"user_id": mid, "kind": "qr_team_approval_digest", "read_at": None}, {"$set": {"read_at": now_utc().isoformat()}})  # superseded
        sent += await notify([mid], "qr_team_approval_digest", stamp, "Your team: insurer approvals pending", " · ".join(names), "/quote-requests")
    for uid, c in per_user.items():
        parts = [f"{c['approval']} insurer approval(s) pending" if c["approval"] else "", f"{c['no_quotes']} request(s) with no quote yet" if c["no_quotes"] else "",
                 f"{c['unshared']} request(s) with quotes not shared" if c["unshared"] else ""]
        await db.notifications.update_many({"user_id": uid, "kind": "qr_pending_digest", "read_at": None}, {"$set": {"read_at": now_utc().isoformat()}})  # superseded
        sent += await notify([uid], "qr_pending_digest", stamp, "Pending Quote Request work", " · ".join(p for p in parts if p), "/quote-requests?assigned=mine")
    if admin_pending:
        for a in admins:
            await db.notifications.update_many({"user_id": a, "kind": "qr_approval_digest", "read_at": None}, {"$set": {"read_at": now_utc().isoformat()}})  # superseded
        sent += await notify(admins, "qr_approval_digest", stamp, f"{len(admin_pending)} quote request(s) awaiting insurer approval",
                             ", ".join(admin_pending[:8]) + (" …" if len(admin_pending) > 8 else ""), "/quote-requests")
    return {"users": len(per_user), "sent": sent}


async def remind_pir_photos() -> dict:
    """Every hour: Self Inspection photos still pending → ONE refreshed bell per partner / policy initiator (never Backoffice).
    After 24 h pending, the partner's 'Reports to' person is told too."""
    from routers.issuance import _photo_owners, _with_limits, _missing_views
    owners: dict[str, list[str]] = {}
    esc: dict[str, list[str]] = {}
    first: dict[str, str] = {}
    day_ago = (now_utc() - timedelta(hours=24)).isoformat()
    async for d in db.issuance_requests.find({"status": {"$in": ["confirmed", "open"]}, "inspection.method": "self", "inspection.status": "photos_pending"},
                                             {"_id": 0, "id": 1, "number": 1, "agent_id": 1, "agent_name": 1, "confirmed_by_id": 1, "confirmed_at": 1, "inspection": 1}):
        i = _with_limits(d["inspection"])
        miss = _missing_views(i)
        line = f"{d['number']} ({len(i['photos'])}/{i['min_photos']}+" + (f", missing {', '.join(miss[:3])}" if miss else "") + ")"
        for u in _photo_owners(d):
            owners.setdefault(u, []).append(line)
            first.setdefault(u, d["id"])
        if (i.get("photo_request_at") or d.get("confirmed_at") or "") <= day_ago:
            a = await db.users.find_one({"id": d["agent_id"]}, {"_id": 0, "reports_to_id": 1})
            if a and a.get("reports_to_id"):
                esc.setdefault(a["reports_to_id"], []).append(f"{d['number']} · {d.get('agent_name')}")
                first.setdefault(a["reports_to_id"], d["id"])
    stamp, sent = now_utc().strftime("%Y%m%d%H"), 0
    for kind, group, title in (("pir_photos_digest", owners, "Inspection photos pending — please upload"), ("pir_photos_escalation", esc, "Partners' inspection photos pending over 24 h")):
        for uid, lines in group.items():
            await db.notifications.update_many({"user_id": uid, "kind": kind, "read_at": None}, {"$set": {"read_at": now_utc().isoformat()}})  # superseded, never stacked
            sent += await notify([uid], kind, stamp, title, " · ".join(lines[:6]) + (" …" if len(lines) > 6 else ""), f"/issuance/{first[uid]}")
    return {"owners": len(owners), "escalations": len(esc), "sent": sent}


async def _run_safe() -> None:
    try:
        log.info("pir self-inspection photo reminders: %s", await remind_pir_photos())
    except Exception:  # noqa: BLE001
        log.exception("pir photo reminders failed")
    try:
        log.info("quote request pending reminders: %s", await remind_pending())
    except Exception:  # noqa: BLE001
        log.exception("quote request pending reminders failed")


@cron_router.post("/cron/qr-pending")
async def cron_qr_pending(request: Request, background: BackgroundTasks):
    # Cron endpoints must ack 2xx immediately; enqueue/background the actual work.
    secret = os.environ.get("WEBHOOK_CRON_SECRET", "")
    auth = request.headers.get("authorization", "")
    if not secret or not auth.startswith("Bearer ") or not hmac.compare_digest(auth[7:], secret):
        raise HTTPException(status_code=401, detail="Unauthorized")
    try:
        env = await request.json()
    except Exception:
        env = {}
    if env is not None and not isinstance(env, dict):
        raise HTTPException(status_code=400, detail="Invalid body")
    run_id = request.headers.get("x-webhook-id") or (env or {}).get("run_id") or datetime.now(timezone.utc).isoformat()
    key = f"qr-pending:{run_id}"
    if await db.cron_runs.find_one({"id": key}, {"_id": 1}):
        return {"ok": True, "duplicate": True}
    await db.cron_runs.insert_one({"id": key, "at": now_utc().isoformat()})
    background.add_task(_run_safe)
    return {"ok": True}


# ---------------- customer tracking link (no customer login) ----------------
@router.post("/quote-requests/{id}/track-link", response_model=TrackLinkOut)
async def track_link(id: str, user: User = Depends(workers)):
    """Partner / Backoffice creates (or re-reads) the request's private tracking link to send to the customer."""
    d = await _load_qr(id, user)
    tok = d.get("track_token")
    if not tok:
        tok = secrets.token_urlsafe(18)
        await db.quote_requests.update_one({"id": id}, {"$set": {"track_token": tok}, "$push": {"timeline": _ev(user, "Customer tracking link created")}})
    return TrackLinkOut(token=tok, path=f"/track/{tok}")


@router.delete("/quote-requests/{id}/track-link")
async def revoke_track_link(id: str, user: User = Depends(workers)):
    await _load_qr(id, user)
    await db.quote_requests.update_one({"id": id}, {"$set": {"track_token": None}, "$push": {"timeline": _ev(user, "Customer tracking link turned off")}})
    return {"ok": True}


async def _by_token(token: str) -> dict:
    if len(token) < 16:
        raise HTTPException(status_code=404, detail="This tracking link is not valid")
    d = await db.quote_requests.find_one({"track_token": token}, {"_id": 0})
    if not d:
        raise HTTPException(status_code=404, detail="This tracking link is not valid or has been turned off")
    return d


@public_router.post("/track/{token}/select", response_model=TrackOut)
async def track_select(token: str, body: TrackSelectIn):
    """Customer picks one of the quotations shared with the partner (or changes the pick) until policy issuance starts.
    Uses the same selection fields as the partner's select; the partner, creator and Backoffice are notified at once."""
    d = await _by_token(token)
    if d["status"] == "cancelled":
        raise HTTPException(status_code=409, detail="This request was cancelled")
    if await db.issuance_requests.find_one({"quote_request_id": d["id"]}, {"_id": 1}):
        raise HTTPException(status_code=409, detail="Policy issuance has already started — please contact your advisor to change the quotation")
    q = next((x for x in _qr_out(d).quotes if x.id == body.quote_id and x.qstatus in ("shared", "partner_selected")), None)
    if not q:
        raise HTTPException(status_code=404, detail="This quotation is not available")
    if d.get("selected_quote_id") == q.id:
        return await track(token)
    now = _now()
    prev = d.get("selected_quote_id")
    if prev:
        await db.quote_requests.update_one({"id": d["id"], "quotes.id": prev, "quotes.qstatus": "partner_selected"}, {"$set": {"quotes.$.qstatus": "shared"}})
    await db.quote_requests.update_one({"id": d["id"], "quotes.id": q.id}, {"$set": {"quotes.$.qstatus": "partner_selected"}})
    note = (body.note or "").strip() or None
    ev = {"at": now, "by_name": f"Customer · {d['customer']['name']}", "role": "customer", "event": f"Customer selected quotation · {q.insurer}",
          "from_status": None, "to_status": None, "remarks": note, "ref": None}
    msg = {"id": str(uuid.uuid4()), "at": now, "by_id": "customer", "by_name": f"Customer · {d['customer']['name']}", "role": "agent", "kind": "note",
           "text": f"Customer selected {q.insurer} (₹{round(q.total_premium):,}) on the tracking link." + (f" Note: {note}" if note else "")}
    await db.quote_requests.update_one({"id": d["id"]}, {"$set": {"selected_quote_id": q.id, "selected_at": now, "selected_by_name": ev["by_name"], "selected_by_customer": True, "updated_at": now},
                                                         "$push": {"timeline": ev, "messages": msg}})
    to = [d["agent_id"], d["created_by_id"], *([d["assigned_to_id"]] if d.get("assigned_to_id") else await _backoffice_for(d))]
    await notify(list(dict.fromkeys(to)), "qr_customer_selected", f"{d['id']}:{q.id}", f"{d['number']}: customer selected {q.insurer}",
                 f"{d['customer']['name']} picked ₹{round(q.total_premium):,} — confirm and initiate policy issuance", f"/quote-requests/{d['id']}")
    return await track(token)


@public_router.get("/track/{token}", response_model=TrackOut)
async def track(token: str):
    """Read-only progress for the customer: steps + quotations already shared with the partner. No documents, partner or internal data."""
    d = await _by_token(token)
    pir = await db.issuance_requests.find_one({"quote_request_id": d["id"]}, {"_id": 0, "created_at": 1, "stage": 1, "final.status": 1, "updated_at": 1})
    quotes = [q for q in _qr_out(d).quotes if q.qstatus in ("shared", "partner_selected")]
    ev = {t["event"]: t["at"] for t in reversed(d.get("timeline", []))}  # earliest time per event
    first = lambda *words: next((at for e, at in sorted(ev.items(), key=lambda x: x[1]) if any(w in e for w in words)), None)  # noqa: E731
    issued = bool(pir and (pir.get("stage") == "issued" or (pir.get("final") or {}).get("status") in ("submitted", "mis_updated", "linked")))
    steps = [TrackStep(label="Request received", done=True, at=d["created_at"]),
             TrackStep(label="Documents checked", done=bool(d.get("doc_checks")) or bool(d.get("vehicle_verified")), at=first("Document verified", "Vehicle data verified")),
             TrackStep(label="Quotations being prepared", done=bool(d.get("quotes")), at=first("Premium calculated", "insurer quotation", "Insurer quotation")),
             TrackStep(label="Quotations ready", done=bool(quotes), at=first("Quote shared with partner")),
             TrackStep(label="Quotation selected", done=bool(d.get("selected_quote_id")), at=d.get("selected_at")),
             TrackStep(label="Policy issuance started", done=bool(pir), at=(pir or {}).get("created_at")),
             TrackStep(label="Policy issued", done=issued)]
    cancelled = d["status"] == "cancelled"
    word = "Cancelled" if cancelled else "Policy issued" if issued else "Policy issuance in progress" if pir else "Quotation selected" if d.get("selected_quote_id") \
        else "Quotations ready" if quotes else "Preparing quotations" if d["status"] in ("working", "info_needed") or d.get("quotes") else "Request received"
    v = d.get("vehicle_verified") or d["vehicle"]
    reg = v.get("reg_no") or v.get("rto_code")
    return TrackOut(number=d["number"], customer_name=d["customer"]["name"], product=v.get("product_code") or v.get("product_type"),
                    reg_no=(reg[:-4] + "••••") if reg and len(reg) > 6 else reg, status=word, cancelled=cancelled, steps=steps,
                    can_select=bool(quotes) and not pir and not cancelled, selected_by_customer=bool(d.get("selected_by_customer")) and bool(d.get("selected_quote_id")),
                    quotes=[TrackQuote(id=q.id, insurer=q.insurer, total_premium=q.total_premium, od_premium=q.od_premium, tp_premium=q.tp_premium, addon_premium=q.addon_premium,
                                       gst=q.gst, idv=q.idv, covers=q.covers, policy_type=q.policy_type, valid_until=q.valid_until, selected=q.id == d.get("selected_quote_id"))
                            for q in sorted(quotes, key=lambda x: x.total_premium)],
                    updated_at=d["updated_at"])
