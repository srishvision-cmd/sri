"""Quotation workflow Phase 2 — Confirm Quote → Policy Issuance Request (PIR) + insurer-specific inspection.
The confirmed quotation is copied (locked) into the PIR; the original quotation / calculator / commission logic is never changed.
Inspection comes ONLY from the admin Inspection Rules (insurer + product): always / only on break-in (previous policy expired) / never, done by
self photos (6–14) or the insurer's own app link. No rule, or a break-in rule without the previous expiry → Backoffice decides (never assumed).
Submitting a PIR does not issue a policy (Phase 3: queue, insurer approval, policy upload)."""
import uuid
from datetime import date, timedelta
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from lib.auth import current_user, require_roles
from lib.db import db
from lib.notify import notify
from lib.storage import get_object, object_path, put_object
from models.issuance import (DEFAULT_VIEWS, PhotoReturnIn, PhotoReviewIn, ConfirmIn, CustomerIn, InspChooseIn, InspDecideIn, InspectionRule, InspectionRuleIn, IssuanceRequest, IssuanceRow, LinkIn, OutcomeIn, Payment,
                             RemarksIn, VendorIn)
from models.common import now_utc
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
    opts = list(dict.fromkeys(body.options))
    doc = {**body.model_dump(), "options": opts, "option_users": {k: list(dict.fromkeys(v)) for k, v in body.option_users.items() if k in opts and v},
           "views": [v.strip() for v in body.views if v.strip()][:14] or ["Front"], "updated_by_name": user.full_name, "updated_at": _now()}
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


async def _rule_for(insurer: str, vehicle: dict):
    live = {"deleted": {"$ne": True}}
    return await db.inspection_rules.find_one({"insurer": insurer, "product_type": vehicle.get("product_type") or "All", **live}, {"_id": 0}) or \
        await db.inspection_rules.find_one({"insurer": insurer, "product_type": "All", **live}, {"_id": 0})


DEFAULT_OPTIONS = ["self", "vendor", "app"]
OPT_LABEL = {"self": "Self Inspection", "vendor": "Vendor Inspection", "app": "Inspection Link", "waiver": "Inspection Waiver"}


def allowed_options(rule, agent_id: str) -> list:
    """Inspection types this partner may pick: the rule's options (no rule → self / vendor / link), each limited to the partners Admin chose (none chosen = all)."""
    if not rule:
        return DEFAULT_OPTIONS
    users = rule.get("option_users") or {}
    return [o for o in (rule.get("options") or DEFAULT_OPTIONS) if not users.get(o) or agent_id in users[o]]


PHOTO_DEFAULTS = {"rule_id": None, "min_photos": 6, "max_photos": 14, "views": DEFAULT_VIEWS}


def _with_limits(i: dict) -> dict:
    """Older inspections saved without an inspection rule had no photo limits — fall back to the standard 6–14 photos / views."""
    return {**PHOTO_DEFAULTS, **{k: v for k, v in i.items() if v is not None or k not in PHOTO_DEFAULTS}}


async def decide_inspection(insurer: str, vehicle: dict) -> dict:
    pt = vehicle.get("product_type") or "All"
    rule = await _rule_for(insurer, vehicle)
    base = {"photos": [], "link": None}
    if vehicle.get("policy_expired") is not None and vehicle.get("vehicle_status") != "New":  # Quick Quote Request: the Policy Expired answer decides
        keep = {"rule_id": rule["id"], "min_photos": rule["min_photos"], "max_photos": rule["max_photos"], "views": rule["views"]} if rule else dict(PHOTO_DEFAULTS)
        if not vehicle["policy_expired"]:
            return {**base, **keep, "method": None, "status": "not_required", "reason": "Previous policy not expired — no inspection needed"}
        return {**base, **keep, "method": None, "status": "choose", "reason": "Previous policy expired — partner to choose the inspection type"}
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
    if not d.get("agent_code"):
        a = await db.users.find_one({"id": d["agent_id"]}, {"_id": 0, "username": 1})
        d["agent_code"] = (a or {}).get("username")
    return d


def _photo_owners(d: dict) -> list[str]:
    """Self Inspection photos belong to the partner and the user who initiated the request — never to Backoffice."""
    return [x for x in dict.fromkeys([d["agent_id"], d.get("confirmed_by_id")]) if x]


def _photo_owner(d: dict, user: User) -> None:
    if user.id not in _photo_owners(d):
        raise HTTPException(status_code=403, detail="Self Inspection photos are uploaded only by the partner / policy initiator — Backoffice verifies them")
    if d["status"] not in ("confirmed", "open"):
        raise HTTPException(status_code=409, detail="This request is closed")


def _missing_views(i: dict) -> list[str]:
    ok = {p["view"] for p in i.get("photos", []) if p.get("review") != "rejected"}
    return [v for v in i.get("views") or [] if v not in ok]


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
        vehicle, bundle_id = qr.get("vehicle_verified") or qr["vehicle"], qr.get("bundle_id")  # Backoffice-verified vehicle data wins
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
           "quote": locked, "confirmed_by_id": user.id, "confirmed_by_name": user.full_name, "confirmed_at": now, "inspection": insp, "payment": {}, "status": "confirmed", "submitted_at": None,
           "submitted_by_name": None, "assigned_to_id": None, "assigned_to_name": None,
           "timeline": [_ev(user, f"Quote confirmed · {locked['insurer']} ₹{locked['total_premium']:,.0f}", None, "confirmed", f"From {ref}"),
                        _ev(user, "Inspection: " + insp["reason"])], "created_at": now, "updated_at": now}
    await db.issuance_requests.insert_one(dict(pir))
    to = await _backoffice_for(pir)
    await notify(to, "pir_confirmed", pir["id"], f"Quote confirmed {pir['number']}", f"{agent.get('full_name')} · {customer.get('name')} · {locked['insurer']}", f"/issuance/{pir['id']}", skip=user.id)
    if insp["status"] == "link_requested":
        await notify(to, "pir_link_needed", pir["id"], f"{pir['number']}: request the insurer inspection link", f"{locked['insurer']} inspects only through its own app", f"/issuance/{pir['id']}", skip=user.id)
    return IssuanceRequest(**pir)


@router.get("/issuance/by-quote-request/{qr_id}", response_model=Optional[IssuanceRow])
async def pir_for_quote_request(qr_id: str, user: User = Depends(current_user)):
    """The Policy Issuance Request (locked quotation) raised from a Quote Request — the latest one when re-initiated."""
    d = await db.issuance_requests.find_one({"$and": [{"quote_request_id": qr_id}, pir_scope(user)]}, {"_id": 0, "timeline": 0}, sort=[("created_at", -1)])
    if not d:
        return None
    return IssuanceRow(id=d["id"], number=d["number"], quote_ref=d["quote_ref"], customer_name=d["customer"].get("name"), reg_no=d["vehicle"].get("reg_no") or d["vehicle"].get("rto_code"),
                       insurer=d["quote"]["insurer"], total_premium=d["quote"]["total_premium"], agent_name=d.get("agent_name"), inspection_status=d["inspection"]["status"],
                       status=d["status"], updated_at=d["updated_at"])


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
    i = _with_limits(d["inspection"])
    if i["status"] in ("photos_submitted", "link_sent", "completed") or d["status"] != "confirmed":
        raise HTTPException(status_code=409, detail="Inspection is already under way — it cannot be changed now")
    st = "not_required" if not body.method else "photos_pending" if body.method == "self" else "link_requested"
    i.update(method=body.method, status=st, reason=f"Backoffice ({user.full_name}): {body.reason}")
    res = await _save(id, user, {"inspection": i}, "Inspection decided by Backoffice", body.reason, None, None)
    await notify([d["agent_id"]], "pir_insp_decided", id, f"{d['number']}: inspection {'not required' if not body.method else 'by self photos' if body.method == 'self' else 'through the insurer app'}",
                 body.reason, f"/issuance/{id}", skip=user.id)
    return res


@router.post("/issuance/{id}/photos", response_model=IssuanceRequest)
async def add_photo(id: str, view: str = Form(...), file: UploadFile = File(...), replace_id: str = Form(""), user: User = Depends(workers)):
    d = await _load(id, user)
    _photo_owner(d, user)
    i = _with_limits(d["inspection"])
    old = next((p for p in i["photos"] if p["id"] == replace_id), None) if replace_id else None
    if replace_id and not old:
        raise HTTPException(status_code=404, detail="The photo to replace was not found")
    if i.get("method") != "self":
        raise HTTPException(status_code=400, detail="This insurer does not allow self-inspection photos")
    if i["status"] != "photos_pending":
        raise HTTPException(status_code=409, detail="Inspection photos are already submitted")
    if not old and len(i["photos"]) >= i["max_photos"]:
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
    row = {"id": pid, "view": (old["view"] if old else view.strip()[:40]) or "Other", "file_name": (file.filename or "photo")[:120], "uploaded_at": _now(), "storage_path": path, "mime": mime,
           "uploaded_by_id": user.id, "uploaded_by_name": user.full_name}
    if old:  # replacement: the old photo goes to the audit history (file kept), the new one takes its place
        await db.issuance_requests.update_one({"id": id}, {"$pull": {"inspection.photos": {"id": old["id"]}},
                                                           "$push": {"inspection.photo_history": {**old, "action": "replaced", "replaced_by": pid, "at": row["uploaded_at"], "by_name": user.full_name},
                                                                     "timeline": _ev(user, f"Inspection photo replaced · {old['view']}", None, None, old.get("review_reason"))}})
    res = await db.issuance_requests.update_one({"id": id, f"inspection.photos.{i['max_photos'] - 1}": {"$exists": False}, "inspection.status": "photos_pending"},
                                                {"$push": {"inspection.photos": row}, "$set": {"updated_at": _now()}})
    if not res.modified_count:
        raise HTTPException(status_code=400, detail=f"Maximum {i['max_photos']} photos")
    return IssuanceRequest(**await _load(id, user))


@router.delete("/issuance/{id}/photos/{pid}", response_model=IssuanceRequest)
async def remove_photo(id: str, pid: str, user: User = Depends(workers)):
    d = await _load(id, user)
    _photo_owner(d, user)
    if d["inspection"]["status"] != "photos_pending":
        raise HTTPException(status_code=409, detail="Photos are already submitted")
    old = next((p for p in d["inspection"]["photos"] if p["id"] == pid), None)
    if not old:
        raise HTTPException(status_code=404, detail="Photo not found")
    await db.issuance_requests.update_one({"id": id}, {"$pull": {"inspection.photos": {"id": pid}}, "$set": {"updated_at": _now()},
                                                       "$push": {"inspection.photo_history": {**old, "action": "removed", "at": _now(), "by_name": user.full_name}}})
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
    _photo_owner(d, user)
    i = _with_limits(d["inspection"])
    if i.get("method") != "self" or i["status"] != "photos_pending":
        raise HTTPException(status_code=409, detail="No self-inspection photos are pending")
    n = len(i["photos"])
    if n < i["min_photos"]:
        raise HTTPException(status_code=400, detail=f"Upload at least {i['min_photos']} photos ({n} uploaded)")
    if n > i["max_photos"]:
        raise HTTPException(status_code=400, detail=f"No more than {i['max_photos']} photos ({n} uploaded)")
    rej = [p["view"] for p in i["photos"] if p.get("review") == "rejected"]
    if rej:
        raise HTTPException(status_code=400, detail=f"Replace the rejected photo(s) first: {', '.join(rej)}")
    miss = _missing_views(i)
    if miss:
        raise HTTPException(status_code=400, detail=f"Missing photo categories: {', '.join(miss)}")
    res = await _save(id, user, {"inspection.status": "photos_submitted", "inspection.photo_request": None}, f"Inspection photos submitted ({n})")
    await notify(list(dict.fromkeys([*([d["assigned_to_id"]] if d.get("assigned_to_id") else []), *await _backoffice_for(d)])), "pir_photos", id, f"{d['number']}: inspection photos submitted", f"{n} photos · {d['quote']['insurer']}", f"/issuance/{id}", skip=user.id)
    return res


def _reviewable(d: dict) -> dict:
    i = _with_limits(d["inspection"])
    if i.get("method") != "self" or i["status"] != "photos_submitted":
        raise HTTPException(status_code=409, detail="Photos can be verified only after the partner submits them")
    return i


@router.post("/issuance/{id}/photos/{pid}/review", response_model=IssuanceRequest)
async def review_photo(id: str, pid: str, body: PhotoReviewIn, user: User = Depends(staff)):
    d = await _load(id, user)
    i = _reviewable(d)
    p = next((x for x in i["photos"] if x["id"] == pid), None)
    if not p:
        raise HTTPException(status_code=404, detail="Photo not found")
    why = (body.reason or "").strip()
    if body.status == "rejected" and len(why) < 3:
        raise HTTPException(status_code=400, detail="Enter the rejection reason")
    now = _now()
    await db.issuance_requests.update_one({"id": id, "inspection.photos.id": pid}, {"$set": {"inspection.photos.$.review": body.status, "inspection.photos.$.review_reason": why or None,
                                                                                          "inspection.photos.$.reviewed_by_name": user.full_name, "inspection.photos.$.reviewed_at": now}})
    return IssuanceRequest(**await _load(id, user)) if body.status == "accepted" else await _save(id, user, {"updated_at": now}, f"Inspection photo rejected · {p['view']}", why)


@router.post("/issuance/{id}/photos/review-all", response_model=IssuanceRequest)
async def review_all(id: str, body: PhotoReviewIn, user: User = Depends(staff)):
    """Whole set at once: Accept all, or Reject all (reason) — a rejected set goes straight back to the partner for replacement."""
    d = await _load(id, user)
    i = _reviewable(d)
    why = (body.reason or "").strip()
    if body.status == "rejected" and len(why) < 3:
        raise HTTPException(status_code=400, detail="Enter the rejection reason")
    now = _now()
    photos = [{**p, "review": body.status, "review_reason": why or None, "reviewed_by_name": user.full_name, "reviewed_at": now} for p in i["photos"]]
    if body.status == "accepted":
        return await _save(id, user, {"inspection.photos": photos}, f"Inspection photos accepted ({len(photos)})")
    return await _return_photos(d, user, {"inspection.photos": photos}, f"All inspection photos rejected — {why}")


async def _return_photos(d: dict, user: User, sets: dict, text: str) -> IssuanceRequest:
    now = _now()
    res = await _save(d["id"], user, {**sets, "inspection.status": "photos_pending", "inspection.photo_request": text, "inspection.photo_request_by_name": user.full_name,
                                      "inspection.photo_request_at": now}, "Inspection photos sent back to partner", text)
    await notify(_photo_owners(d), "pir_photos_returned", f"{d['id']}:{now}", f"{d['number']}: inspection photos needed again", text[:200], f"/issuance/{d['id']}", skip=user.id)
    return res


@router.post("/issuance/{id}/photos/return", response_model=IssuanceRequest)
async def return_photos(id: str, body: PhotoReturnIn, user: User = Depends(staff)):
    """Send rejected photos back for replacement and/or request additional photo categories from the partner / initiator."""
    d = await _load(id, user)
    i = _reviewable(d)
    rej = [p["view"] for p in i["photos"] if p.get("review") == "rejected"]
    extra = [v.strip()[:40] for v in body.views if v.strip() and v.strip() not in (i.get("views") or [])]
    if not rej and not extra and not body.reason.strip():
        raise HTTPException(status_code=400, detail="Reject a photo or name the additional photos needed")
    sets: dict = {}
    if extra:
        sets["inspection.views"] = [*(i.get("views") or []), *extra]
        sets["inspection.max_photos"] = max(i["max_photos"], len(i["photos"]) + len(extra))
    text = body.reason.strip() + (f" · Replace: {', '.join(rej)}" if rej else "") + (f" · Additional: {', '.join(extra)}" if extra else "")
    return await _return_photos(d, user, sets, text)


@router.post("/issuance/{id}/inspection/link", response_model=IssuanceRequest)
async def record_link(id: str, body: LinkIn, user: User = Depends(staff)):
    """Backoffice records the inspection link / reference obtained FROM THE INSURER and how it reached the customer (no link is generated here)."""
    d = await _load(id, user)
    i = _with_limits(d["inspection"])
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
    if d["inspection"].get("method") == "self" and any(p.get("review") != "accepted" for p in d["inspection"].get("photos", [])):
        raise HTTPException(status_code=409, detail="Accept every inspection photo first (or send the rejected ones back to the partner)")
    res = await _save(id, user, {"inspection.status": "completed", "inspection.completed_by_name": user.full_name, "inspection.completed_at": _now(),
                                 "inspection.remarks": body.remarks}, "Inspection completed (insurer confirmed)", body.remarks)
    await notify([d["agent_id"]], "pir_insp_done", id, f"{d['number']}: inspection completed", body.remarks or "", f"/issuance/{id}", skip=user.id)
    return res


# ---------------- Quick Quote inspection types (partner chooses) · vendor · Recommended / Not Recommended ----------------
@router.get("/issuance/{id}/inspection/options")
async def inspection_options(id: str, user: User = Depends(current_user)):
    d = await _load(id, user)
    opts = allowed_options(await _rule_for(d["quote"]["insurer"], d["vehicle"]), d["agent_id"])
    return {"options": [{"method": o, "label": OPT_LABEL[o]} for o in opts]}


@router.post("/issuance/{id}/inspection/choose", response_model=IssuanceRequest)
async def choose_inspection(id: str, body: InspChooseIn, user: User = Depends(workers)):
    d = await _load(id, user)
    _editable(d)
    i = _with_limits(d["inspection"])
    if i["status"] not in ("choose", "not_recommended"):
        raise HTTPException(status_code=409, detail="The inspection type is already chosen")
    rule = await _rule_for(d["quote"]["insurer"], d["vehicle"])
    if body.method not in allowed_options(rule, d["agent_id"]):
        raise HTTPException(status_code=403, detail=f"{OPT_LABEL[body.method]} is not available for {d['quote']['insurer']} · {d['vehicle'].get('product_type')}")
    hist = list(i.get("history") or [])
    if i["status"] == "not_recommended":
        hist.append({k: i.get(k) for k in ("method", "outcome", "outcome_reason", "outcome_by_name", "outcome_at")} | {"photos": len(i.get("photos") or [])})
    st = {"self": "photos_pending", "app": "link_requested", "vendor": "vendor_pending", "waiver": "completed"}[body.method]
    now = _now()
    i.update(method=body.method, status=st, photos=[], link=None, vendor=None, outcome=None, outcome_reason=None, outcome_by_name=None, outcome_at=None, history=hist,
             reason=f"{OPT_LABEL[body.method]} chosen by {user.full_name}" + (" — approved automatically (Recommended)" if body.method == "waiver" else ""))
    if body.method == "waiver":
        i.update(outcome="recommended", outcome_reason="Inspection waiver — approved automatically", outcome_by_name="System", outcome_at=now, completed_by_name="System", completed_at=now)
    res = await _save(id, user, {"inspection": i}, f"{'Re-inspection' if hist and len(hist) > len(d['inspection'].get('history') or []) else 'Inspection type'}: {OPT_LABEL[body.method]}",
                      "Recommended automatically" if body.method == "waiver" else None)
    if body.method != "self":
        await notify(await _backoffice_for(d), "pir_insp_chosen", id, f"{d['number']}: {OPT_LABEL[body.method]}" + (" (auto-approved)" if body.method == "waiver" else " — action needed"),
                     f"{d.get('agent_name')} · {d['quote']['insurer']}", f"/issuance/{id}", skip=user.id)
    return res


@router.post("/issuance/{id}/inspection/vendor", response_model=IssuanceRequest)
async def vendor_update(id: str, body: VendorIn, user: User = Depends(staff)):
    d = await _load(id, user)
    i = _with_limits(d["inspection"])
    if i.get("method") != "vendor" or i["status"] not in ("vendor_pending", "vendor_arranged"):
        raise HTTPException(status_code=409, detail="This request is not waiting for a vendor inspection")
    now = now_utc()
    due = (now + timedelta(hours=body.tat_hours)).isoformat() if body.tat_hours else None
    vendor = {**body.model_dump(), "tat_due": due, "by_name": user.full_name, "at": now.isoformat()}
    res = await _save(id, user, {"inspection.vendor": vendor, "inspection.status": "vendor_arranged"}, f"Vendor inspection: {body.status_text}",
                      " · ".join(x for x in [body.vendor_name, f"TAT {body.tat_hours:g} h" if body.tat_hours else None] if x) or None)
    await notify([d["agent_id"]], "pir_vendor", id, f"{d['number']}: vendor inspection — {body.status_text}", f"TAT {body.tat_hours:g} h" if body.tat_hours else "", f"/issuance/{id}", skip=user.id)
    return res


@router.post("/issuance/{id}/inspection/outcome", response_model=IssuanceRequest)
async def inspection_outcome(id: str, body: OutcomeIn, user: User = Depends(staff)):
    d = await _load(id, user)
    i = _with_limits(d["inspection"])
    if i["status"] not in ("photos_submitted", "link_sent", "vendor_arranged", "vendor_pending"):
        raise HTTPException(status_code=409, detail="The inspection is not done yet — nothing to recommend")
    if body.recommended and i.get("method") == "self" and any(p.get("review") != "accepted" for p in i["photos"]):
        raise HTTPException(status_code=409, detail="Accept every inspection photo first (or send the rejected ones back to the partner)")
    why = (body.reason or "").strip()
    if not body.recommended and len(why) < 3:
        raise HTTPException(status_code=400, detail="Enter the reason it is Not Recommended")
    now = _now()
    sets = {"inspection.outcome": "recommended" if body.recommended else "not_recommended", "inspection.outcome_reason": why or None, "inspection.outcome_by_name": user.full_name,
            "inspection.outcome_at": now, "inspection.status": "completed" if body.recommended else "not_recommended"}
    if body.recommended:
        sets |= {"inspection.completed_by_name": user.full_name, "inspection.completed_at": now, "inspection.remarks": why or None}
    res = await _save(id, user, sets, f"Inspection {'Recommended' if body.recommended else 'Not Recommended'}", why or None)
    await notify([d["agent_id"]], "pir_insp_outcome", id, f"{d['number']}: inspection {'Recommended — record the payment' if body.recommended else 'Not Recommended'}",
                 why, f"/issuance/{id}", skip=user.id)
    return res


PROOF = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "application/pdf": ".pdf"}


@router.post("/issuance/{id}/payment-proof", response_model=IssuanceRequest)
async def record_payment(id: str, mode: str = Form(...), amount: Optional[float] = Form(None), date_: Optional[str] = Form(None, alias="date"),
                         received_by: Optional[str] = Form(None), reference: Optional[str] = Form(None), file: Optional[UploadFile] = File(None), user: User = Depends(workers)):
    """Partner → Backoffice payment: Cheque (cheque copy) · On-spot (payment screenshot) · Cash (amount, date, received by)."""
    d = await _load(id, user)
    _editable(d)
    if mode not in ("Cheque", "On-spot", "Cash"):
        raise HTTPException(status_code=400, detail="Payment mode must be Cheque, On-spot or Cash")
    if amount is not None and amount <= 0:
        raise HTTPException(status_code=400, detail="Enter a valid amount")
    pay = {"mode": mode, "amount": amount, "date": (date_ or "")[:10] or None, "received_by": (received_by or "").strip() or None, "reference": (reference or "").strip() or None,
           "recorded_by_name": user.full_name, "recorded_at": _now(), "proof_name": None}
    if mode == "Cash":
        if not (amount and pay["date"] and pay["received_by"]):
            raise HTTPException(status_code=400, detail="For Cash enter the amount, date and who received it")
    else:
        if not file:
            raise HTTPException(status_code=400, detail="Upload the cheque copy" if mode == "Cheque" else "Upload the on-spot payment screenshot")
        mime = file.content_type if file.content_type in PROOF else {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".pdf": "application/pdf"}.get(Path(file.filename or "").suffix.lower())
        if mime not in PROOF:
            raise HTTPException(status_code=415, detail="Upload a PDF, JPG or PNG")
        data = await file.read()
        if not data or len(data) > 15 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="File is empty or larger than 15 MB")
        path = object_path(d["agent_id"], f"payment/{uuid.uuid4()}", PROOF[mime])
        await put_object(path, data, mime)
        pay |= {"proof_name": (file.filename or "proof")[:120], "proof_path": path, "proof_mime": mime}
    res = await _save(id, user, {"payment": pay}, f"Payment recorded · {mode}", " · ".join(x for x in [f"₹{amount:,.0f}" if amount else None, pay["date"], pay["received_by"], pay["proof_name"]] if x) or None)
    await notify(await _backoffice_for(d), "pir_payment", id, f"{d['number']}: payment recorded ({mode})", f"{d.get('agent_name')} · {d['quote']['insurer']}", f"/issuance/{id}", skip=user.id)
    return res


@router.get("/issuance/{id}/payment-proof")
async def payment_proof(id: str, user: User = Depends(current_user)):
    p = (await _load(id, user)).get("payment") or {}
    if not p.get("proof_path"):
        raise HTTPException(status_code=404, detail="No payment proof uploaded")
    data, _ = await get_object(p["proof_path"])
    return Response(content=data, media_type=p.get("proof_mime") or "application/octet-stream",
                    headers={"Content-Disposition": f'inline; filename="{"".join(c for c in p.get("proof_name") or "proof" if c.isalnum() or c in "._- ")}"'})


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
    if not (v.get("reg_no") or v.get("rto_code") or v.get("source") == "quick"):  # Quick Quote: Backoffice reads the vehicle from the RC / final policy
        miss.append("registration no. / RTO")
    if i["status"] in ("choose", "not_recommended"):
        miss.append("inspection type (choose one)" if i["status"] == "choose" else "re-inspection (inspection was Not Recommended)")
    elif i["status"] in ("vendor_pending", "vendor_arranged"):
        miss.append("vendor inspection result from Backoffice")
    elif i["status"] in ("photos_submitted", "link_sent") and v.get("policy_expired") is not None:
        miss.append("inspection result (Recommended) from Backoffice")
    elif i.get("outcome") == "recommended" and not (d.get("payment") or {}).get("mode"):
        miss.append("payment to Backoffice (Cheque copy / On-spot screenshot / Cash)")
    elif i["status"] == "undecided":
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
