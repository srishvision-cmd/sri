"""Quotation workflow Phase 2 — Confirm Quote → Policy Issuance Request (PIR) + insurer-specific inspection.
The confirmed quotation is copied (locked) into the PIR; the original quotation / calculator / commission logic is never changed.
Inspection comes ONLY from the admin Inspection Rules (insurer + product): always / only on break-in (previous policy expired) / never, done by
self photos (6–14) or the insurer's own app link. No rule, or a break-in rule without the previous expiry → Backoffice decides (never assumed).
Submitting a PIR does not issue a policy (Phase 3: queue, insurer approval, policy upload)."""
import uuid
from datetime import date
from pathlib import Path
from typing import List

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from lib.auth import current_user, require_roles
from lib.db import db
from lib.notify import notify
from lib.storage import get_object, object_path, put_object
from models.issuance import (ConfirmIn, CustomerIn, InspDecideIn, InspectionRule, InspectionRuleIn, IssuanceRequest, IssuanceRow, LinkIn, Payment, RemarksIn)
from models.user import User
from routers.quote_flow import _backoffice_for, _ev, _load_qr, _now, qr_scope

router = APIRouter(tags=["issuance"])
workers = require_roles("admin", "agent", "backoffice")
staff = require_roles("admin", "backoffice")
admin = require_roles("admin")
IMG = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic"}
INSP_OK = ("not_required", "photos_submitted", "completed")


# ---------------- inspection rules (admin) ----------------
@router.get("/inspection-rules", response_model=List[InspectionRule])
async def list_rules(_: User = Depends(workers)):
    return [InspectionRule(**d) for d in await db.inspection_rules.find({"deleted": {"$ne": True}}, {"_id": 0}).sort([("insurer", 1), ("product_type", 1)]).to_list(2000)]


@router.post("/inspection-rules", response_model=InspectionRule)
async def save_rule(body: InspectionRuleIn, id: str = "", user: User = Depends(admin)):
    if body.min_photos > body.max_photos:
        raise HTTPException(status_code=400, detail="Minimum photos cannot be more than the maximum")
    clash = await db.inspection_rules.find_one({"insurer": body.insurer, "product_type": body.product_type, "id": {"$ne": id}, "deleted": {"$ne": True}}, {"_id": 0, "id": 1})
    if clash:
        raise HTTPException(status_code=409, detail=f"A rule for {body.insurer} · {body.product_type} already exists — edit that one")
    doc = {**body.model_dump(), "views": [v.strip() for v in body.views if v.strip()][:14] or ["Front"], "updated_by_name": user.full_name, "updated_at": _now()}
    if id:
        if not (await db.inspection_rules.update_one({"id": id, "deleted": {"$ne": True}}, {"$set": doc})).matched_count:
            raise HTTPException(status_code=404, detail="Rule not found")
    else:
        id = str(uuid.uuid4())
        await db.inspection_rules.insert_one({**doc, "id": id})
    await db.inspection_rule_log.insert_one({"rule_id": id, **doc})
    return InspectionRule(**{**doc, "id": id})


@router.delete("/inspection-rules/{id}")
async def delete_rule(id: str, user: User = Depends(admin)):
    d = await db.inspection_rules.find_one({"id": id, "deleted": {"$ne": True}}, {"_id": 0})
    if not d:
        raise HTTPException(status_code=404, detail="Rule not found")
    await db.inspection_rule_log.insert_one({"rule_id": id, "deleted": True, "by_name": user.full_name, "at": _now(), "rule": d})
    await db.inspection_rules.update_one({"id": id}, {"$set": {"deleted": True, "updated_by_name": user.full_name, "updated_at": _now()}})  # soft delete
    return {"ok": True}


async def decide_inspection(insurer: str, vehicle: dict) -> dict:
    pt = vehicle.get("product_type") or "All"
    live = {"deleted": {"$ne": True}}
    rule = await db.inspection_rules.find_one({"insurer": insurer, "product_type": pt, **live}, {"_id": 0}) or \
        await db.inspection_rules.find_one({"insurer": insurer, "product_type": "All", **live}, {"_id": 0})
    base = {"photos": [], "link": None}
    if not rule:
        return {**base, "method": None, "status": "undecided", "reason": f"No inspection rule is set for {insurer} · {pt} — Backoffice confirms with the insurer"}
    keep = {"rule_id": rule["id"], "min_photos": rule["min_photos"], "max_photos": rule["max_photos"], "views": rule["views"]}
    how = "self-inspection photos" if rule["method"] == "self" else "the insurer's own inspection app / link"
    need = rule["condition"] == "always"
    if rule["condition"] == "never":
        return {**base, **keep, "method": None, "status": "not_required", "reason": f"{insurer} rule: no inspection for {pt}"}
    if rule["condition"] == "break_in":
        if vehicle.get("vehicle_status") == "New":
            return {**base, **keep, "method": None, "status": "not_required", "reason": f"New vehicle — {insurer} needs inspection only on break-in"}
        exp = vehicle.get("previous_policy_expiry")
        if not exp and vehicle.get("policy_expired") is not None:  # Yes/No on the quote form
            if not vehicle["policy_expired"]:
                return {**base, **keep, "method": None, "status": "not_required", "reason": f"Previous policy not expired — {insurer} needs no inspection"}
        elif not exp:
            return {**base, **keep, "method": None, "status": "undecided", "reason": f"{insurer} needs inspection only on break-in, but the previous policy expiry is not entered — Backoffice to confirm"}
        elif not str(exp)[:10] < str(vehicle.get("policy_start") or date.today().isoformat())[:10]:
            return {**base, **keep, "method": None, "status": "not_required", "reason": f"Previous policy not expired (expiry {str(exp)[:10]}) — {insurer} needs no inspection"}
    return {**base, **keep, "method": rule["method"], "status": "photos_pending" if rule["method"] == "self" else "link_requested",
            "reason": f"{insurer} requires inspection ({'always' if rule['condition'] == 'always' else 'previous policy expired — break-in'}) by {how}"}


# ---------------- confirm quote → PIR ----------------
async def _number() -> str:
    from models.common import now_utc
    c = await db.counters.find_one_and_update({"_id": "issuance_request"}, {"$inc": {"seq": 1}}, upsert=True, return_document=True)
    return f"PIR-{now_utc().strftime('%y%m%d')}-{c['seq']:05d}"


def pir_scope(user: User) -> dict:
    """Admin: all · Partner: own · Backoffice: all requests, or — when Admin assigned partners to them in Users & Access — only those partners'."""
    if user.role == "admin":
        return {}
    if user.role == "agent":
        return {"agent_id": user.id}
    if user.role == "backoffice":
        return {"agent_id": {"$in": user.assigned_agent_ids}} if user.assigned_agent_ids else {}
    return {"_id": None}


async def _load(id: str, user: User) -> dict:
    d = await db.issuance_requests.find_one({"$and": [{"id": id}, pir_scope(user)]}, {"_id": 0})
    if not d:
        raise HTTPException(status_code=404, detail="Policy issuance request not found")
    return d


@router.post("/issuance", response_model=IssuanceRequest)
async def confirm_quote(body: ConfirmIn, user: User = Depends(workers)):
    """Confirm Selected Quote & Initiate Policy Issuance — the selected quotation is locked into a new PIR."""
    if body.source == "app":
        if not body.calc_quote_id or not body.insurer:
            raise HTTPException(status_code=400, detail="Save the quotation and select an insurer first")
        doc = await db.calc_quotes.find_one({"id": body.calc_quote_id}, {"_id": 0})
        if not doc or (user.role == "agent" and user.id not in (doc.get("created_by_id"), doc.get("agent_id"))):
            raise HTTPException(status_code=404, detail="Quotation not found")
        q = next((x for x in doc["quotes"] if x["insurer"] == body.insurer), None)
        if not q or q.get("status") != "ok":
            raise HTTPException(status_code=400, detail=f"{body.insurer} has no complete premium in the saved quotation — recalculate and save first")
        if not doc.get("agent_id"):
            raise HTTPException(status_code=400, detail="Select the partner (Quote Issued for Partner) and save the quotation first")
        b, v, inp = q["breakdown"], doc["vehicle"], q.get("inputs") or {}
        locked = {"insurer": q["insurer"], "policy_type": v.get("policy_type"), "idv": v.get("idv"), "od_premium": b.get("net_od"), "tp_premium": b.get("tp"),
                  "addon_premium": b.get("addons"), "gst": b.get("gst"), "total_premium": b["final_premium"], "covers": inp.get("selected_addons") or [], "valid_until": None}
        agent_id, ref, extra = doc["agent_id"], doc["number"], {"calc_quote_id": doc["id"], "calc_revision": doc.get("revision")}
        customer = {"name": v.get("customer_name"), "mobile": v.get("mobile"), "email": v.get("email"), "address": v.get("address")}
        vehicle, bundle_id = v, None
        dup = {"calc_quote_id": doc["id"], "quote.insurer": q["insurer"], "calc_revision": doc.get("revision")}
    else:
        qr = await _load_qr(body.quote_request_id or "", user)
        q = next((x for x in qr.get("quotes", []) if x["id"] == body.quote_id), None)
        if not q or qr.get("selected_quote_id") != body.quote_id:
            raise HTTPException(status_code=400, detail="Select this quotation in the Quote Request first")
        locked = {k: q.get(k) for k in ("insurer", "policy_type", "idv", "od_premium", "tp_premium", "addon_premium", "gst", "total_premium", "covers", "valid_until")}
        locked["policy_type"] = locked["policy_type"] or qr["vehicle"].get("policy_type")
        agent_id, ref, extra = qr["agent_id"], qr["number"], {"quote_request_id": qr["id"]}
        customer = {**{"address": None}, **qr["customer"]}
        vehicle, bundle_id = qr["vehicle"], qr.get("bundle_id")
        dup = {"quote_request_id": qr["id"], "quote.insurer": q["insurer"]}
    if user.role == "agent" and agent_id != user.id:
        raise HTTPException(status_code=404, detail="Quotation not found")
    if (old := await db.issuance_requests.find_one(dup, {"_id": 0, "id": 1, "number": 1})):
        raise HTTPException(status_code=409, detail=f"Already confirmed as {old['number']} — open that request")
    agent = await db.users.find_one({"id": agent_id}, {"_id": 0, "full_name": 1, "branch": 1}) or {}
    now = _now()
    insp = await decide_inspection(locked["insurer"], vehicle)
    pir = {"id": str(uuid.uuid4()), "number": await _number(), "source": body.source, "quote_ref": ref, "calc_quote_id": None, "calc_revision": None, "quote_request_id": None,
           **extra, "agent_id": agent_id, "agent_name": agent.get("full_name"), "branch": agent.get("branch"), "bundle_id": bundle_id, "customer": customer, "vehicle": vehicle,
           "quote": locked, "confirmed_by_name": user.full_name, "confirmed_at": now, "inspection": insp, "payment": {}, "status": "confirmed", "submitted_at": None,
           "submitted_by_name": None, "assigned_to_id": None, "assigned_to_name": None,
           "timeline": [_ev(user, f"Quote confirmed · {locked['insurer']} ₹{locked['total_premium']:,.0f}", None, "confirmed", f"From {ref}"),
                        _ev(user, "Inspection: " + insp["reason"])], "created_at": now, "updated_at": now}
    await db.issuance_requests.insert_one(dict(pir))
    to = await _backoffice_for(pir)
    await notify(to, "pir_confirmed", pir["id"], f"Quote confirmed {pir['number']}", f"{agent.get('full_name')} · {customer.get('name')} · {locked['insurer']}", f"/issuance/{pir['id']}", skip=user.id)
    if insp["status"] == "link_requested":
        await notify(to, "pir_link_needed", pir["id"], f"{pir['number']}: request the insurer inspection link", f"{locked['insurer']} inspects only through its own app", f"/issuance/{pir['id']}", skip=user.id)
    return IssuanceRequest(**pir)


@router.get("/issuance", response_model=List[IssuanceRow])
async def list_pir(user: User = Depends(current_user)):
    docs = await db.issuance_requests.find(pir_scope(user), {"_id": 0, "timeline": 0}).sort("updated_at", -1).limit(100).to_list(100)
    return [IssuanceRow(id=d["id"], number=d["number"], quote_ref=d["quote_ref"], customer_name=d["customer"].get("name"), reg_no=d["vehicle"].get("reg_no") or d["vehicle"].get("rto_code"),
                        insurer=d["quote"]["insurer"], total_premium=d["quote"]["total_premium"], agent_name=d.get("agent_name"), inspection_status=d["inspection"]["status"],
                        status=d["status"], updated_at=d["updated_at"]) for d in docs]


@router.get("/issuance/{id}", response_model=IssuanceRequest)
async def get_pir(id: str, user: User = Depends(current_user)):
    return IssuanceRequest(**await _load(id, user))


async def _save(id: str, user: User, sets: dict, event: str, remarks: str = None, frm: str = None, to: str = None) -> IssuanceRequest:
    await db.issuance_requests.update_one({"id": id}, {"$set": {**sets, "updated_at": _now()}, "$push": {"timeline": _ev(user, event, frm, to, remarks)}})
    return IssuanceRequest(**await _load(id, user))


def _editable(d: dict) -> None:
    if d["status"] != "confirmed":
        raise HTTPException(status_code=409, detail="Already submitted to Backoffice — changes go through Backoffice")


@router.put("/issuance/{id}/customer", response_model=IssuanceRequest)
async def edit_customer(id: str, body: CustomerIn, user: User = Depends(workers)):
    d = await _load(id, user)
    _editable(d)
    c = {**d["customer"], **{k: (v.strip() or None) for k, v in body.model_dump(exclude_none=True).items()}}
    return await _save(id, user, {"customer": c}, "Customer contact updated")


@router.put("/issuance/{id}/payment", response_model=IssuanceRequest)
async def edit_payment(id: str, body: Payment, user: User = Depends(workers)):
    d = await _load(id, user)
    _editable(d)
    return await _save(id, user, {"payment": body.model_dump()}, "Payment details updated", f"{body.mode or ''} {body.reference or ''}".strip() or None)


# ---------------- inspection ----------------
@router.post("/issuance/{id}/inspection/decide", response_model=IssuanceRequest)
async def decide(id: str, body: InspDecideIn, user: User = Depends(staff)):
    """Backoffice sets the inspection after confirming with the insurer (only while undecided / not yet done)."""
    d = await _load(id, user)
    i = d["inspection"]
    if i["status"] in ("photos_submitted", "link_sent", "completed") or d["status"] != "confirmed":
        raise HTTPException(status_code=409, detail="Inspection is already under way — it cannot be changed now")
    st = "not_required" if not body.method else "photos_pending" if body.method == "self" else "link_requested"
    i.update(method=body.method, status=st, reason=f"Backoffice ({user.full_name}): {body.reason}")
    res = await _save(id, user, {"inspection": i}, "Inspection decided by Backoffice", body.reason, None, None)
    await notify([d["agent_id"]], "pir_insp_decided", id, f"{d['number']}: inspection {'not required' if not body.method else 'by self photos' if body.method == 'self' else 'through the insurer app'}",
                 body.reason, f"/issuance/{id}", skip=user.id)
    return res


@router.post("/issuance/{id}/photos", response_model=IssuanceRequest)
async def add_photo(id: str, view: str = Form(...), file: UploadFile = File(...), user: User = Depends(workers)):
    d = await _load(id, user)
    _editable(d)
    i = d["inspection"]
    if i.get("method") != "self":
        raise HTTPException(status_code=400, detail="This insurer does not allow self-inspection photos")
    if i["status"] != "photos_pending":
        raise HTTPException(status_code=409, detail="Inspection photos are already submitted")
    if len(i["photos"]) >= i["max_photos"]:
        raise HTTPException(status_code=400, detail=f"Maximum {i['max_photos']} photos — remove one to add another")
    mime = file.content_type if file.content_type in IMG else {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}.get(Path(file.filename or "").suffix.lower())
    if mime not in IMG:
        raise HTTPException(status_code=415, detail="Inspection photos must be JPG, PNG or WEBP images")
    data = await file.read()
    if len(data) < 5 * 1024:
        raise HTTPException(status_code=400, detail="This photo is too small to be a valid inspection photo")
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Photo is larger than 15 MB")
    pid = str(uuid.uuid4())
    path = object_path(d["agent_id"], f"inspection/{pid}", IMG[mime])
    await put_object(path, data, mime)
    row = {"id": pid, "view": view.strip()[:40] or "Other", "file_name": (file.filename or "photo")[:120], "uploaded_at": _now(), "storage_path": path, "mime": mime}
    res = await db.issuance_requests.update_one({"id": id, f"inspection.photos.{i['max_photos'] - 1}": {"$exists": False}, "inspection.status": "photos_pending"},
                                                {"$push": {"inspection.photos": row}, "$set": {"updated_at": _now()}})
    if not res.modified_count:
        raise HTTPException(status_code=400, detail=f"Maximum {i['max_photos']} photos")
    return IssuanceRequest(**await _load(id, user))


@router.delete("/issuance/{id}/photos/{pid}", response_model=IssuanceRequest)
async def remove_photo(id: str, pid: str, user: User = Depends(workers)):
    d = await _load(id, user)
    if d["inspection"]["status"] != "photos_pending":
        raise HTTPException(status_code=409, detail="Photos are already submitted")
    await db.issuance_requests.update_one({"id": id}, {"$pull": {"inspection.photos": {"id": pid}}, "$set": {"updated_at": _now()}})
    return IssuanceRequest(**await _load(id, user))


@router.get("/issuance/{id}/photos/{pid}")
async def photo(id: str, pid: str, user: User = Depends(current_user)):
    d = await _load(id, user)
    p = next((x for x in d["inspection"]["photos"] if x["id"] == pid), None)
    if not p:
        raise HTTPException(status_code=404, detail="Photo not found")
    data, _ = await get_object(p["storage_path"])
    return Response(content=data, media_type=p.get("mime") or "image/jpeg", headers={"Cache-Control": "private, max-age=600"})


@router.post("/issuance/{id}/photos/submit", response_model=IssuanceRequest)
async def submit_photos(id: str, user: User = Depends(workers)):
    d = await _load(id, user)
    i = d["inspection"]
    if i.get("method") != "self" or i["status"] != "photos_pending":
        raise HTTPException(status_code=409, detail="No self-inspection photos are pending")
    n = len(i["photos"])
    if n < i["min_photos"]:
        raise HTTPException(status_code=400, detail=f"Upload at least {i['min_photos']} photos ({n} uploaded)")
    if n > i["max_photos"]:
        raise HTTPException(status_code=400, detail=f"No more than {i['max_photos']} photos ({n} uploaded)")
    res = await _save(id, user, {"inspection.status": "photos_submitted"}, f"Inspection photos submitted ({n})")
    await notify(await _backoffice_for(d), "pir_photos", id, f"{d['number']}: inspection photos submitted", f"{n} photos · {d['quote']['insurer']}", f"/issuance/{id}", skip=user.id)
    return res


@router.post("/issuance/{id}/inspection/link", response_model=IssuanceRequest)
async def record_link(id: str, body: LinkIn, user: User = Depends(staff)):
    """Backoffice records the inspection link / reference obtained FROM THE INSURER and how it reached the customer (no link is generated here)."""
    d = await _load(id, user)
    i = d["inspection"]
    if i.get("method") != "app" or i["status"] not in ("link_requested", "link_sent"):
        raise HTTPException(status_code=409, detail="This request does not need an insurer inspection link")
    if not (body.link_url or body.reference):
        raise HTTPException(status_code=400, detail="Enter the insurer's inspection link or reference number")
    if body.link_url and not body.link_url.startswith(("https://", "http://")):
        raise HTTPException(status_code=400, detail="The inspection link must start with https://")
    link = {**body.model_dump(), "delivery": f"Sent by {body.sent_via}" + (f" to {body.sent_to}" if body.sent_to else ""), "by_name": user.full_name, "at": _now()}
    res = await _save(id, user, {"inspection.link": link, "inspection.status": "link_sent"}, "Insurer inspection link sent to customer", link["delivery"] + (f" · ref {body.reference}" if body.reference else ""))
    await notify([d["agent_id"], *([] if d["agent_id"] == user.id else [])], "pir_link_sent", id, f"{d['number']}: insurer inspection link sent", link["delivery"], f"/issuance/{id}", skip=user.id)
    return res


@router.post("/issuance/{id}/inspection/complete", response_model=IssuanceRequest)
async def complete_inspection(id: str, body: RemarksIn, user: User = Depends(staff)):
    """After the INSURER confirms the inspection (app inspection, or photos accepted)."""
    d = await _load(id, user)
    if d["inspection"]["status"] not in ("link_sent", "photos_submitted"):
        raise HTTPException(status_code=409, detail="Nothing to complete — the inspection link is not sent / photos are not submitted")
    res = await _save(id, user, {"inspection.status": "completed", "inspection.completed_by_name": user.full_name, "inspection.completed_at": _now(),
                                 "inspection.remarks": body.remarks}, "Inspection completed (insurer confirmed)", body.remarks)
    await notify([d["agent_id"]], "pir_insp_done", id, f"{d['number']}: inspection completed", body.remarks or "", f"/issuance/{id}", skip=user.id)
    return res


# ---------------- submit ----------------
@router.post("/issuance/{id}/submit", response_model=IssuanceRequest)
async def submit(id: str, user: User = Depends(workers)):
    d = await _load(id, user)
    _editable(d)
    miss = []
    c, v, i = d["customer"], d["vehicle"], d["inspection"]
    if not (c.get("name") or "").strip():
        miss.append("customer name")
    if not (c.get("mobile") or "").strip():
        miss.append("customer mobile")
    if not (v.get("reg_no") or v.get("rto_code")):
        miss.append("registration no. / RTO")
    if i["status"] == "undecided":
        miss.append("inspection decision (Backoffice to confirm with the insurer)")
    elif i["status"] not in INSP_OK and i["status"] != "photos_submitted":
        miss.append({"photos_pending": f"inspection photos ({i['min_photos']}–{i['max_photos']})", "link_requested": "insurer inspection (link not sent yet)",
                     "link_sent": "insurer inspection completion"}.get(i["status"], "inspection"))
    if miss:
        raise HTTPException(status_code=400, detail="Complete before sending: " + ", ".join(miss))
    now = _now()
    res = await _save(id, user, {"status": "open", "submitted_at": now, "submitted_by_name": user.full_name}, "Policy Issuance Request submitted — Open", None, "confirmed", "open")
    await notify(await _backoffice_for(d), "pir_submitted", id, f"Policy issuance request {d['number']}", f"{d.get('agent_name')} · {c.get('name')} · {d['quote']['insurer']} ₹{d['quote']['total_premium']:,.0f}",
                 f"/issuance/{id}", skip=user.id)
    return res
