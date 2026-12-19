"""Quotation workflow — Phase 1.
- Document bundles: RC front/back, previous policy, other documents → stored (object storage) + AI OCR → editable verification (AI value kept, correction stored separately).
- Quote Requests: partner (or staff for a partner) → Backoffice queue → queries / replies → insurer quotation PDFs + premiums → completed → partner selects one.
  Nothing here issues a policy, creates customer / policy masters or touches the calculator / commission logic.
- In-app notifications (bell).
Visibility: partner = own requests; backoffice = requests of their branch / assigned partners / assigned to them (all when they have neither branch nor
assigned partners); admin = all; accounts = none. Unseen records → 404."""
import logging
import os
import re
import tempfile
import uuid
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from lib.auth import current_user, require_roles
from lib.dates import today_iso
from lib import doc_rules
from lib.db import db
from lib.notify import notify
from lib.ocr import extract_motor_doc, extract_vehicle_doc
from lib.storage import get_object, object_path, put_object
from models.common import now_utc
from models.quote_flow import (DocsRequestIn, BundleIn, DocRule, DocRules, DocBundle, FieldsIn, InsurerQuoteFile, Notification, NotificationList, NotifReadIn, QRDetailsIn, QRMessageIn,
                               DupItem, DupList, QRPage, QRRow, QRSelectIn, QRStatusIn, QuoteReadOut, QuoteRequest, QuoteRequestIn)
from models.user import User

router = APIRouter(tags=["quote-flow"])
log = logging.getLogger(__name__)
workers = require_roles("admin", "agent", "backoffice")
staff = require_roles("admin", "backoffice")
MIME = {"application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
EXT = {".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}
MAX = 15 * 1024 * 1024
STATUS_WORD = {"open": "Open", "working": "Working on it", "info_needed": "Waiting for partner", "completed": "Quotes ready", "cancelled": "Cancelled"}

FIELDS = [  # key, label, group
    ("reg_no", "Registration No.", "vehicle"), ("owner_name", "Owner Name", "vehicle"), ("registration_date", "Registration Date", "vehicle"),
    ("mfg_year", "Manufacturing Year", "vehicle"), ("make", "Make", "vehicle"), ("model", "Model", "vehicle"), ("variant", "Variant", "vehicle"),
    ("engine_no", "Engine No.", "vehicle"), ("chassis_no", "Chassis No.", "vehicle"), ("cc", "Engine CC", "vehicle"), ("fuel", "Fuel Type", "vehicle"),
    ("seating_capacity", "Seating Capacity", "vehicle"), ("gvw", "GVW (kg)", "vehicle"), ("vehicle_category", "Vehicle Category", "vehicle"),
    ("prev_insurer", "Previous Insurer", "previous"), ("prev_policy_number", "Previous Policy No.", "previous"), ("prev_policy_type", "Previous Policy Type", "previous"),
    ("prev_start_date", "Previous Policy Start", "previous"), ("prev_expiry_date", "Previous Policy Expiry", "previous"), ("prev_ncb", "Previous Year NCB %", "previous"),
    ("prev_claim", "Claim in Previous Year", "previous"), ("prev_idv", "Previous IDV", "previous"), ("prev_addons", "Previous Add-on Covers", "previous"),
    ("fitness_valid_upto", "Fitness Valid Upto", "other"), ("permit_no", "Permit No.", "other"), ("permit_valid_upto", "Permit Valid Upto", "other"),
    ("puc_valid_upto", "PUC Valid Upto", "other"), ("invoice_value", "Invoice Value", "other"),
]
PRIORITY = {"vehicle": ["rc_front", "rc_back", "previous_policy", "invoice", "fitness", "permit", "puc", "inspection", "other"],
            "previous": ["previous_policy", "other"], "other": ["fitness", "permit", "puc", "invoice", "inspection", "other", "rc_front", "rc_back"]}
NEEDED = {"reg_no", "registration_date", "mfg_year", "make", "model", "fuel"}  # highlighted as missing when no document carries them


def _now() -> str:
    return now_utc().isoformat()


def _ev(user: User, event: str, frm: Optional[str] = None, to: Optional[str] = None, remarks: Optional[str] = None, ref: Optional[str] = None) -> dict:
    return {"at": _now(), "by_name": user.full_name, "role": user.role, "event": event, "from_status": frm, "to_status": to, "remarks": remarks, "ref": ref}


SIGNATURE = {"application/pdf": (b"%PDF",), "image/jpeg": (b"\xff\xd8\xff",), "image/png": (b"\x89PNG\r\n\x1a\n",), "image/webp": (b"RIFF",)}


def _sniff(data: bytes) -> Optional[str]:
    """Real file type from its first bytes (any file name is accepted; the category picked + this check decide)."""
    head = data[:1024].lstrip()
    for mime, sigs in SIGNATURE.items():
        if any(head.startswith(s) for s in sigs) and (mime != "image/webp" or data[8:12] == b"WEBP"):
            return mime
    return None


async def _read_upload(f: UploadFile, max_bytes: int = MAX) -> tuple[bytes, str]:
    data = await f.read()
    if not data:
        raise HTTPException(status_code=400, detail="The file is empty")
    if len(data) > max_bytes:
        raise HTTPException(status_code=400, detail=f"File is larger than {max_bytes // (1024 * 1024)} MB")
    mime = _sniff(data)  # content decides, not the file name or the browser's claim
    if mime not in MIME:
        raise HTTPException(status_code=415, detail="This file is not a real PDF, JPG, JPEG or PNG — please upload the original document")
    return data, mime


# ---------------- visibility ----------------
def qr_scope(user: User) -> dict:
    if user.role == "admin":
        return {}
    if user.role == "agent":
        return {"agent_id": user.id}
    if user.role == "backoffice":
        ors: list = [{"assigned_to_id": user.id}]
        if user.branch:
            ors.append({"branch": user.branch})
        if user.assigned_agent_ids:
            ors.append({"agent_id": {"$in": user.assigned_agent_ids}})
        return {} if not user.branch and not user.assigned_agent_ids else {"$or": ors}
    return {"_id": None}  # accounts and anything else: nothing


def _bo_sees(bo: dict, qr: dict) -> bool:
    if not bo.get("branch") and not bo.get("assigned_agent_ids"):
        return True
    return qr.get("assigned_to_id") == bo["id"] or (bo.get("branch") and bo["branch"] == qr.get("branch")) or qr["agent_id"] in (bo.get("assigned_agent_ids") or [])


async def _backoffice_for(qr: dict) -> List[str]:
    bos = await db.users.find({"role": "backoffice", "active": {"$ne": False}}, {"_id": 0, "id": 1, "branch": 1, "assigned_agent_ids": 1}).to_list(2000)
    ids = [b["id"] for b in bos if _bo_sees(b, qr)]
    if not ids:  # nobody in backoffice covers this partner → admins
        ids = [a["id"] for a in await db.users.find({"role": "admin", "active": {"$ne": False}}, {"_id": 0, "id": 1}).to_list(100)]
    return ids


async def _load_qr(id: str, user: User) -> dict:
    d = await db.quote_requests.find_one({"$and": [{"id": id}, qr_scope(user)]}, {"_id": 0})
    if not d:
        raise HTTPException(status_code=404, detail="Quote request not found")
    return d


async def _load_bundle(id: str, user: User) -> dict:
    b = await db.quote_docs.find_one({"id": id}, {"_id": 0})
    if not b:
        raise HTTPException(status_code=404, detail="Documents not found")
    if user.role == "admin" or b["owner_id"] == user.id or (user.role == "agent" and b.get("agent_id") == user.id):
        return b
    if user.role == "backoffice" and await db.quote_requests.find_one({"$and": [{"bundle_id": id}, qr_scope(user)]}, {"_id": 1}):
        return b
    raise HTTPException(status_code=404, detail="Documents not found")


# ---------------- documents + OCR ----------------
def _merge(b: dict) -> list:
    """Per field: correction wins; else the AI value from the highest-priority document that has it."""
    reads = {f["id"]: f for f in b.get("files", []) if f.get("ocr_status") == "done"}
    corr = b.get("corrections", {})
    out = []
    for key, label, group in FIELDS:
        ai = None
        for slot in PRIORITY[group]:
            for f in b.get("files", []):
                if f["slot"] != slot or f["id"] not in reads:
                    continue
                cell = (f.get("extracted") or {}).get(key)
                if cell and cell.get("value") not in (None, ""):
                    ai = {"value": str(cell["value"]), "confidence": cell.get("confidence"), "source": f["file_name"]}
                    break
            if ai:
                break
        val = corr.get(key) if key in corr else (ai or {}).get("value")
        conf = (ai or {}).get("confidence")
        out.append({"key": key, "label": label, "group": group, "value": val, "original": (ai or {}).get("value"), "confidence": conf,
                    "source": (ai or {}).get("source"), "corrected": key in corr, "missing": key in NEEDED and not val,
                    "uncertain": bool(ai) and key not in corr and conf is not None and conf < 0.7})
    return out


def _bundle_out(b: dict) -> DocBundle:
    files = [{k: v for k, v in f.items() if k not in ("extracted", "storage_path")} for f in b.get("files", [])]
    return DocBundle(**{**b, "files": files, "fields": _merge(b), "processing": any(f["ocr_status"] == "pending" for f in files)})


async def _ocr_file(bundle_id: str, fid: str, data: bytes, mime: str) -> None:
    fd, path = tempfile.mkstemp(suffix=MIME[mime])
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        raw = await extract_vehicle_doc(path, mime, f"qdoc-{fid[:8]}")
        fields = raw.get("fields") or {}
        clean = {}
        for k, cell in fields.items():
            if not isinstance(cell, dict):
                cell = {"value": cell, "confidence": None}
            v = cell.get("value")
            if v in (None, "", "null"):
                continue
            if k == "reg_no":
                v = re.sub(r"[^A-Z0-9]", "", str(v).upper())
            try:
                c = float(cell["confidence"]) if cell.get("confidence") is not None else None
            except (TypeError, ValueError):
                c = None
            clean[k] = {"value": v, "confidence": c}
        await db.quote_docs.update_one({"id": bundle_id, "files.id": fid}, {"$set": {"files.$.ocr_status": "done", "files.$.extracted": clean,
                                                                                     "files.$.doc_type": raw.get("doc_type"), "verified": False}})
    except Exception as e:  # noqa: BLE001 — a failed read is shown on the file row; the user can enter details by hand
        log.warning(f"quote doc OCR failed {fid}: {e}")
        await db.quote_docs.update_one({"id": bundle_id, "files.id": fid}, {"$set": {"files.$.ocr_status": "failed", "files.$.ocr_error": str(e)[:200]}})
    finally:
        Path(path).unlink(missing_ok=True)


@router.post("/quote-docs", response_model=DocBundle)
async def create_bundle(body: BundleIn, user: User = Depends(workers)):
    b = {"id": str(uuid.uuid4()), "owner_id": user.id, "agent_id": user.id if user.role == "agent" else body.agent_id, "files": [], "corrections": {},
         "verified": False, "created_at": _now()}
    await db.quote_docs.insert_one(dict(b))
    return _bundle_out(b)


@router.get("/quote-docs/{id}", response_model=DocBundle)
async def get_bundle(id: str, user: User = Depends(current_user)):
    return _bundle_out(await _load_bundle(id, user))


@router.post("/quote-docs/{id}/files", response_model=DocBundle)
async def add_file(id: str, slot: str = Form(...), replace_id: str = Form(""), file: UploadFile = File(...),
                   user: User = Depends(workers)):
    b = await _load_bundle(id, user)
    if slot not in ("rc_front", "rc_back", "previous_policy", "kyc", "pan", "aadhaar", "staff_bus_permit", "fitness", "permit", "puc", "invoice", "inspection", "other"):
        raise HTTPException(status_code=400, detail="Unknown document type")
    if len(b.get("files", [])) >= 20 and not replace_id:
        raise HTTPException(status_code=400, detail="Up to 20 documents per quotation")
    data, mime = await _read_upload(file, (await doc_rules.load())["max_upload_mb"] * 1024 * 1024)
    if mime not in ("application/pdf", "image/jpeg", "image/png"):
        raise HTTPException(status_code=415, detail="Upload a PDF, JPG, JPEG or PNG file")
    fid = str(uuid.uuid4())
    path = object_path(b["owner_id"], f"quote-docs/{fid}", MIME[mime])
    await put_object(path, data, mime)
    row = {"id": fid, "slot": slot, "file_name": (file.filename or "document")[:120], "size": len(data), "mime": mime, "ocr_status": "none",
           "storage_path": path, "uploaded_at": _now(), "uploaded_by_name": user.full_name}
    if replace_id:
        await db.quote_docs.update_one({"id": id}, {"$pull": {"files": {"id": replace_id}}})
    await db.quote_docs.update_one({"id": id}, {"$push": {"files": row}, "$set": {"verified": False}})
    await _requested_doc_arrived(id, slot, row["file_name"], user)
    return _bundle_out(await db.quote_docs.find_one({"id": id}, {"_id": 0}))


@router.delete("/quote-docs/{id}/files/{fid}", response_model=DocBundle)
async def delete_file(id: str, fid: str, user: User = Depends(workers)):
    await _load_bundle(id, user)
    await db.quote_docs.update_one({"id": id}, {"$pull": {"files": {"id": fid}}, "$set": {"verified": False}})  # stored object kept (soft)
    return _bundle_out(await db.quote_docs.find_one({"id": id}, {"_id": 0}))


@router.get("/quote-docs/{id}/files/{fid}/content")
async def file_content(id: str, fid: str, download: bool = False, user: User = Depends(current_user)):
    b = await _load_bundle(id, user)
    f = next((x for x in b.get("files", []) if x["id"] == fid), None)
    if not f:
        raise HTTPException(status_code=404, detail="Document not found")
    data, _ = await get_object(f["storage_path"])
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", f["file_name"])[:120] or "document"
    return Response(content=data, media_type=f["mime"], headers={"Content-Disposition": f'{"attachment" if download else "inline"}; filename="{safe}"'})


@router.put("/quote-docs/{id}/fields", response_model=DocBundle)
async def correct_fields(id: str, body: FieldsIn, user: User = Depends(workers)):
    b = await _load_bundle(id, user)
    keys = {k for k, _, _ in FIELDS}
    corr = dict(b.get("corrections", {}))
    for k, v in body.values.items():
        if k not in keys:
            continue
        v = (v or "").strip()
        if k == "reg_no":
            v = re.sub(r"[^A-Z0-9]", "", v.upper())
        ai = next((f["original"] for f in _merge(b) if f["key"] == k), None)
        if v == (ai or "") or (not v and not ai):
            corr.pop(k, None)  # same as the AI value → no correction
        else:
            corr[k] = v or None
    await db.quote_docs.update_one({"id": id}, {"$set": {"corrections": corr, "verified": False}})
    return _bundle_out(await db.quote_docs.find_one({"id": id}, {"_id": 0}))


@router.post("/quote-docs/{id}/verify", response_model=DocBundle)
async def verify_bundle(id: str, user: User = Depends(workers)):
    b = _bundle_out(await _load_bundle(id, user))
    if b.processing:
        raise HTTPException(status_code=409, detail="AI is still reading a document — wait for it to finish")
    if not b.files:
        raise HTTPException(status_code=400, detail="Upload at least one document first")
    await db.quote_docs.update_one({"id": id}, {"$set": {"verified": True, "verified_at": _now(), "verified_by_name": user.full_name}})
    return _bundle_out(await db.quote_docs.find_one({"id": id}, {"_id": 0}))


# ---------------- quote requests ----------------
async def _number() -> str:
    c = await db.counters.find_one_and_update({"_id": "quote_request"}, {"$inc": {"seq": 1}}, upsert=True, return_document=True)
    return f"QR-{now_utc().strftime('%y%m%d')}-{c['seq']:05d}"


PARTNER_SEES_INTERNAL = {"approved", "ready_to_share", "shared", "partner_selected"}


def _qr_out(d: dict, user: Optional[User] = None) -> QuoteRequest:
    """Per-insurer status: a quote past its validity reads Expired. Partners never see internal notes, Backoffice-only history, or
    internal calculations that are not insurer-approved yet (external insurer quotations are visible as soon as they are added)."""
    today = today_iso()
    quotes = []
    for q in d.get("quotes", []):
        q = dict(q)
        q.setdefault("method", "external")
        q.setdefault("qstatus", "external_received")
        if q.get("valid_until") and q["valid_until"] < today and q["qstatus"] != "partner_selected":
            q["qstatus"] = "expired"
        quotes.append(q)
    d = {**d, "quotes": quotes}
    if user is not None and user.role == "agent":
        d["quotes"] = [q for q in quotes if (q["method"] == "external" and q["qstatus"] != "rejected") or q["qstatus"] in PARTNER_SEES_INTERNAL]
        d["messages"] = [m for m in d.get("messages", []) if m.get("kind") != "internal"]
        d["vehicle_history"], d["doc_checks"] = [], {}
    return QuoteRequest(**d)


OPEN_STATES = ["open", "working", "info_needed"]


def _reg_rx(reg: str) -> Optional[dict]:
    """Match a registration number regardless of spaces / dashes / case (TN 09 AB-1234 == TN09AB1234)."""
    key = re.sub(r"[^A-Za-z0-9]", "", reg or "").upper()
    if len(key) < 6:
        return None
    return {"$regex": "^[^A-Za-z0-9]*" + "[^A-Za-z0-9]*".join(map(re.escape, key)) + "[^A-Za-z0-9]*$", "$options": "i"}


async def _open_duplicates(reg: str, exclude_id: Optional[str] = None) -> list[dict]:
    rx = _reg_rx(reg)
    if not rx:
        return []
    flt: dict = {"vehicle.reg_no": rx, "status": {"$in": OPEN_STATES}}
    if exclude_id:
        flt["id"] = {"$ne": exclude_id}
    return await db.quote_requests.find(flt, {"_id": 0, "id": 1, "number": 1, "status": 1, "agent_id": 1, "agent_name": 1, "created_at": 1}) \
        .sort("created_at", -1).limit(10).to_list(10)


@router.get("/quote-requests/duplicates", response_model=DupList)
async def qr_duplicates(reg_no: str = "", user: User = Depends(workers)):
    """Open requests already raised for this registration number (any partner); other partners' details stay hidden."""
    found = await _open_duplicates(reg_no)
    visible = {d["id"] for d in await db.quote_requests.find({"$and": [qr_scope(user), {"id": {"$in": [x["id"] for x in found]}}]}, {"_id": 0, "id": 1}).to_list(10)}
    items = []
    for d in found:
        see = d["id"] in visible
        items.append(DupItem(id=d["id"] if see else None, number=d["number"], status=d["status"], agent_name=d.get("agent_name") if see else None,
                             created_at=d["created_at"], visible=see))
    return DupList(items=items)


@router.post("/quote-requests", response_model=QuoteRequest)
async def create_qr(body: QuoteRequestIn, user: User = Depends(workers)):
    agent_id = user.id if user.role == "agent" else body.agent_id
    if not agent_id:
        raise HTTPException(status_code=400, detail="Select the partner this quote request is for")
    agent = await db.users.find_one({"id": agent_id, "role": "agent"}, {"_id": 0, "id": 1, "full_name": 1, "branch": 1})
    if not agent:
        raise HTTPException(status_code=400, detail="Partner not found")
    if user.role == "backoffice" and not _bo_sees(user.model_dump(), {"agent_id": agent_id, "branch": agent.get("branch"), "assigned_to_id": None}):
        raise HTTPException(status_code=403, detail="This partner is not assigned to you")
    v = body.vehicle or {}
    if not v.get("product_type"):
        raise HTTPException(status_code=400, detail="Select the Product Category")
    if not (v.get("reg_no") or v.get("rto_code") or v.get("source") == "quick"):  # Quick Quote Request: Backoffice reads the vehicle from the RC
        raise HTTPException(status_code=400, detail="Enter the Registration No. or RTO Code")
    if v.get("source") == "quick" and not body.preferred_insurers:
        raise HTTPException(status_code=400, detail="Select at least one insurance company")
    files = (await _load_bundle(body.bundle_id, user)).get("files") or [] if body.bundle_id else []
    if not files:
        raise HTTPException(status_code=400, detail="Please upload at least one supporting document (RC / Previous Insurance / KYC / Other Documents) before submitting the Quote Request.")
    missing_optional: list[str] = []
    if v.get("source") == "quick":  # product-wise required documents (Admin settings); optional ones never block
        req_missing, missing_optional = doc_rules.check(doc_rules.rule_for((await doc_rules.load())["rules"], v.get("product_type"), v.get("product_code")),
                                                        {f["slot"] for f in files})
        if req_missing:
            raise HTTPException(status_code=400, detail=f"Upload the required document(s) for this product: {', '.join(req_missing)}")
    dups = [x["number"] for x in await _open_duplicates(v.get("reg_no") or "")]
    now = _now()
    doc = {"id": str(uuid.uuid4()), "number": await _number(), "duplicate_of": dups, "agent_id": agent_id, "agent_name": agent["full_name"], "branch": agent.get("branch"),
           "created_by_id": user.id, "created_by_name": user.full_name, "bundle_id": body.bundle_id, "customer": body.customer.model_dump(), "vehicle": v,
           "preferred_insurers": body.preferred_insurers, "addons": body.addons, "remarks": (body.remarks or "").strip() or None, "priority": body.priority, "missing_docs": missing_optional,
           "status": "open", "assigned_to_id": None, "assigned_to_name": None, "assigned_at": None, "quotes": [], "selected_quote_id": None,
           "selected_at": None, "selected_by_name": None, "messages": [], "timeline": [_ev(user, "Quote request submitted", None, "open", body.remarks)],
           "created_at": now, "updated_at": now}
    await db.quote_requests.insert_one(dict(doc))
    await notify(await _backoffice_for(doc), "qr_submitted", doc["id"], f"New quote request {doc['number']}",
                 f"{agent['full_name']} · {body.customer.name} · {v.get('reg_no') or v.get('rto_code')}{' · HIGH priority' if body.priority == 'High' else ''}",
                 f"/quote-requests/{doc['id']}", skip=user.id)
    return _qr_out(doc, user)


@router.get("/quote-requests", response_model=QRPage)
async def list_qr(q: str = "", status: str = "", priority: str = "", assigned: str = "", page: int = 1, limit: int = 20, user: User = Depends(current_user)):
    base = qr_scope(user)
    conds: list = [base]
    if q.strip():
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        conds.append({"$or": [{"number": rx}, {"customer.name": rx}, {"vehicle.reg_no": rx}, {"agent_name": rx}]})
    counts = {s: 0 for s in STATUS_WORD}
    async for r in db.quote_requests.aggregate([{"$match": {"$and": conds}}, {"$group": {"_id": "$status", "n": {"$sum": 1}}}]):
        counts[r["_id"]] = r["n"]
    live = {"$and": [*conds, {"status": {"$in": OPEN_STATES}}]}  # bucket cards count only requests still in progress
    extra = {"high": await db.quote_requests.count_documents({"$and": [live, {"priority": "High"}]}),
             "mine": await db.quote_requests.count_documents({"$and": [live, {"assigned_to_id": user.id}]}),
             "unassigned": await db.quote_requests.count_documents({"$and": [live, {"assigned_to_id": None}]}),
             "docs_pending": await db.quote_requests.count_documents({"$and": [live, {"requested_docs.0": {"$exists": True}}]})}
    if priority in ("Normal", "High"):
        conds.append({"priority": priority})
    if assigned in ("mine", "unassigned", "docs_pending"):
        conds.append({"status": {"$in": OPEN_STATES}})
        conds.append({"assigned_to_id": user.id} if assigned == "mine" else {"assigned_to_id": None} if assigned == "unassigned" else {"requested_docs.0": {"$exists": True}})
    if status in STATUS_WORD:
        conds.append({"status": status})
    flt = {"$and": conds}
    limit = max(1, min(limit, 100))
    total = await db.quote_requests.count_documents(flt)
    docs = await db.quote_requests.find(flt, {"_id": 0, "messages": 0, "timeline": 0}).sort([("priority", 1), ("updated_at", -1)]) \
        .skip((max(page, 1) - 1) * limit).limit(limit).to_list(limit)
    items = []
    for d in docs:
        sel = next((x for x in d.get("quotes", []) if x["id"] == d.get("selected_quote_id")), None)
        items.append(QRRow(id=d["id"], number=d["number"], customer_name=d["customer"]["name"], reg_no=d["vehicle"].get("reg_no") or d["vehicle"].get("rto_code"),
                           product=d["vehicle"].get("product_code") or d["vehicle"].get("product_type"), agent_name=d.get("agent_name"),
                           assigned_to_name=d.get("assigned_to_name"), priority=d["priority"], status=d["status"], quotes=len(d.get("quotes", [])),
                           selected_insurer=sel["insurer"] if sel else None, docs_pending=len(d.get("requested_docs") or []), duplicate=bool(d.get("duplicate_of")),
                           created_at=d["created_at"], updated_at=d["updated_at"]))
    return QRPage(items=items, total=total, counts=counts, extra=extra)


@router.get("/quote-requests/{id}", response_model=QuoteRequest)
async def get_qr(id: str, user: User = Depends(current_user)):
    d = await _load_qr(id, user)
    if user.role == "backoffice" and d["status"] == "open":  # Backoffice opening an Open request → Working on it, assigned to them
        now = _now()
        res = await db.quote_requests.update_one({"id": id, "status": "open"}, {"$set": {"status": "working", "assigned_to_id": user.id, "assigned_to_name": user.full_name,
                                                                                       "assigned_at": now, "updated_at": now},
                                                                              "$push": {"timeline": _ev(user, "Backoffice started working", "open", "working")}})
        if res.modified_count:
            await notify([d["agent_id"], d["created_by_id"]], "qr_working", id, f"{d['number']}: Backoffice is working on it", user.full_name, f"/quote-requests/{id}")
            d = await _load_qr(id, user)
    return _qr_out(d, user)


@router.put("/quote-requests/{id}", response_model=QuoteRequest)
async def edit_qr(id: str, body: QRDetailsIn, user: User = Depends(workers)):
    d = await _load_qr(id, user)
    if d["status"] in ("completed", "cancelled"):
        raise HTTPException(status_code=409, detail="This request is closed — details can no longer be changed")
    upd = {k: (v.model_dump() if hasattr(v, "model_dump") else v) for k, v in body.model_dump(exclude_none=True).items()}
    if body.customer:
        upd["customer"] = body.customer.model_dump()
    if "vehicle" in upd:
        upd["vehicle"] = {**d["vehicle"], **upd["vehicle"]}
    if not upd:
        return _qr_out(d, user)
    changed = ", ".join(k.replace("_", " ") for k in upd)
    await db.quote_requests.update_one({"id": id}, {"$set": {**upd, "updated_at": _now()}, "$push": {"timeline": _ev(user, "Details updated", remarks=changed)}})
    return _qr_out(await _load_qr(id, user), user)


DOC_LABEL = {"rc_front": "RC Front", "rc_back": "RC Back", "previous_policy": "Previous Insurance Policy", "kyc": "KYC", "invoice": "Vehicle Invoice", "fitness": "Fitness Certificate",
             "permit": "Permit", "puc": "PUC", "inspection": "Inspection document", "other": "Other Supporting Document"}


@router.post("/quote-requests/{id}/request-docs", response_model=QuoteRequest)
async def request_docs(id: str, body: DocsRequestIn, user: User = Depends(staff)):
    """Backoffice asks the partner for missing documents — a query message + bell; each one clears when the partner uploads that type."""
    d = await _load_qr(id, user)
    if d["status"] in ("cancelled", "completed"):
        raise HTTPException(status_code=409, detail="This request is already closed")
    slots = list(dict.fromkeys(body.slots))
    if not slots:
        raise HTTPException(status_code=400, detail="Choose at least one document")
    if not d.get("bundle_id"):
        b = {"id": str(uuid.uuid4()), "owner_id": d["created_by_id"], "agent_id": d["agent_id"], "files": [], "corrections": {}, "verified": False, "created_at": _now()}
        await db.quote_docs.insert_one(dict(b))
        await db.quote_requests.update_one({"id": id}, {"$set": {"bundle_id": b["id"]}})
    names = ", ".join(DOC_LABEL[x] for x in slots)
    text = f"Please upload: {names}." + (f" {body.note.strip()}" if (body.note or "").strip() else "")
    msg = {"id": str(uuid.uuid4()), "at": _now(), "by_id": user.id, "by_name": user.full_name, "role": user.role, "kind": "query", "text": text}
    st = d["status"]
    new = "info_needed" if st in ("open", "working") else st
    await db.quote_requests.update_one({"id": id}, {"$set": {"status": new, "updated_at": msg["at"], "requested_docs": list(dict.fromkeys([*(d.get("requested_docs") or []), *slots]))},
                                                   "$push": {"messages": msg, "timeline": _ev(user, "Documents requested from partner", st if new != st else None, new if new != st else None, names)}})
    await notify([d["agent_id"], d["created_by_id"]], "qr_docs_requested", id, f"{d['number']}: Backoffice needs documents", names, f"/quote-requests/{id}", skip=user.id)
    return _qr_out(await _load_qr(id, user), user)


async def _requested_doc_arrived(bundle_id: str, slot: str, file_name: str, user: User) -> None:
    qr = await db.quote_requests.find_one({"bundle_id": bundle_id, "requested_docs": slot}, {"_id": 0})
    if not qr:
        return
    left = [x for x in qr["requested_docs"] if x != slot]
    sets: dict = {"requested_docs": left, "updated_at": _now()}
    if not left and qr["status"] == "info_needed":
        sets["status"] = "working"
    await db.quote_requests.update_one({"id": qr["id"]}, {"$set": sets, "$push": {"timeline": _ev(user, f"Requested document uploaded · {DOC_LABEL.get(slot, slot)}",
                                                                                                    "info_needed" if "status" in sets else None, sets.get("status"), file_name)}})
    to = [qr["assigned_to_id"]] if qr.get("assigned_to_id") else await _backoffice_for(qr)
    await notify(to, "qr_doc_uploaded", qr["id"], f"{qr['number']}: {DOC_LABEL.get(slot, slot)} uploaded" + ("" if left else " — all requested documents received"),
                 file_name, f"/quote-requests/{qr['id']}", skip=user.id)


@router.post("/quote-requests/{id}/messages", response_model=QuoteRequest)
async def add_message(id: str, body: QRMessageIn, user: User = Depends(workers)):
    d = await _load_qr(id, user)
    if d["status"] == "cancelled":
        raise HTTPException(status_code=409, detail="This request is cancelled")
    if body.kind in ("query", "internal") and user.role == "agent":
        raise HTTPException(status_code=403, detail="Only Backoffice can ask the partner for information or add internal notes")
    msg = {"id": str(uuid.uuid4()), "at": _now(), "by_id": user.id, "by_name": user.full_name, "role": user.role, "kind": body.kind, "text": body.text.strip()}
    st = d["status"]
    new = "info_needed" if body.kind == "query" and st in ("open", "working") else "working" if body.kind == "reply" and st == "info_needed" else st
    if body.kind == "internal":
        await db.quote_requests.update_one({"id": id}, {"$set": {"updated_at": msg["at"]}, "$push": {"messages": msg, "timeline": _ev(user, "Internal note added", remarks=body.text.strip()[:300])}})
        return _qr_out(await _load_qr(id, user), user)
    sets = {"updated_at": msg["at"], "status": new}
    if body.kind == "query" and not d.get("assigned_to_id"):
        sets.update(assigned_to_id=user.id, assigned_to_name=user.full_name, assigned_at=msg["at"])
    word = {"query": "Information requested from partner", "reply": "Partner replied", "note": "Note added"}[body.kind]
    await db.quote_requests.update_one({"id": id}, {"$set": sets, "$push": {"messages": msg, "timeline": _ev(user, word, st if new != st else None,
                                                                                                         new if new != st else None, body.text.strip()[:300])}})
    if body.kind == "query":
        await notify([d["agent_id"], d["created_by_id"]], "qr_query", id, f"{d['number']}: Backoffice needs information", body.text[:140], f"/quote-requests/{id}", skip=user.id)
    else:
        to = [d.get("assigned_to_id")] if d.get("assigned_to_id") else await _backoffice_for(d)
        if user.role != "agent":
            to = [d["agent_id"], d["created_by_id"]]
        await notify(to, f"qr_{body.kind}", id, f"{d['number']}: new message from {user.full_name}", body.text[:140], f"/quote-requests/{id}", skip=user.id)
    return _qr_out(await _load_qr(id, user), user)


def _num(v) -> Optional[float]:
    if v in (None, ""):
        return None
    try:
        return float(str(v).replace(",", "").replace("₹", "").strip())
    except ValueError:
        raise HTTPException(status_code=400, detail=f"'{v}' is not a number")


@router.post("/quote-requests/{id}/quotes/read", response_model=QuoteReadOut)
async def read_quote(id: str, file: UploadFile = File(...), user: User = Depends(staff)):
    """AI reads an insurer quotation PDF to pre-fill the form — nothing is saved."""
    await _load_qr(id, user)
    data, mime = await _read_upload(file)
    fd, path = tempfile.mkstemp(suffix=MIME[mime])
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        raw = await extract_motor_doc(path, mime, f"qrq-{uuid.uuid4().hex[:8]}")
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Could not read the quotation — enter the premiums by hand ({str(e)[:80]})")
    finally:
        Path(path).unlink(missing_ok=True)
    q = raw.get("quote") or {}
    addons = [a for a in raw.get("addons") or [] if a.get("name")]
    add_total = sum(float(a["premium"]) for a in addons if isinstance(a.get("premium"), (int, float)))
    return QuoteReadOut(insurer=q.get("insurer"), idv=_safe(q.get("idv")), od_premium=_safe(q.get("basic_od_premium")), tp_premium=_safe(q.get("basic_tp_premium")),
                        addon_premium=add_total or None, total_premium=_safe(q.get("total_premium")), covers=[a["name"] for a in addons], policy_type=q.get("policy_type"))


def _safe(v) -> Optional[float]:
    try:
        return float(v) if v not in (None, "") else None
    except (TypeError, ValueError):
        return None


@router.post("/quote-requests/{id}/quotes", response_model=QuoteRequest)
async def add_quote(id: str, insurer: str = Form(...), total_premium: str = Form(...), idv: str = Form(""), od_premium: str = Form(""), tp_premium: str = Form(""),
                    addon_premium: str = Form(""), gst: str = Form(""), covers: str = Form(""), policy_type: str = Form(""), valid_until: str = Form(""),
                    insurer_ref: str = Form(""), quote_date: str = Form(""), remarks: str = Form(""),
                    file: Optional[UploadFile] = File(None), user: User = Depends(staff)):
    d = await _load_qr(id, user)
    if d["status"] in ("completed", "cancelled"):
        raise HTTPException(status_code=409, detail="This request is closed — reopen is not available; raise a new request")
    if not insurer.strip():
        raise HTTPException(status_code=400, detail="Enter the insurance company")
    total = _num(total_premium)
    if not total or total <= 0:
        raise HTTPException(status_code=400, detail="Enter the total premium")
    qid = str(uuid.uuid4())
    row = {"id": qid, "insurer": insurer.strip()[:80], "idv": _num(idv), "od_premium": _num(od_premium), "tp_premium": _num(tp_premium), "addon_premium": _num(addon_premium),
           "gst": _num(gst), "total_premium": total, "covers": [c.strip() for c in covers.split(",") if c.strip()][:20], "policy_type": policy_type.strip() or None,
           "valid_until": valid_until.strip() or None, "file_name": None, "has_file": False, "uploaded_by_name": user.full_name, "uploaded_at": _now(),
           "method": "external", "qstatus": "external_received", "product": d["vehicle"].get("product_code") or d["vehicle"].get("product_type"),
           "insurer_ref": insurer_ref.strip()[:60] or None, "quote_date": quote_date.strip() or None, "remarks": remarks.strip()[:500] or None}
    if file and file.filename:
        data, mime = await _read_upload(file)
        path = object_path(d["agent_id"], f"quote-requests/{qid}", MIME[mime])
        await put_object(path, data, mime)
        row.update(file_name=file.filename[:120], has_file=True, storage_path=path, mime=mime)
    sets = {"updated_at": row["uploaded_at"]}
    if not d.get("assigned_to_id"):
        sets.update(assigned_to_id=user.id, assigned_to_name=user.full_name, assigned_at=row["uploaded_at"])
    if d["status"] == "open":
        sets["status"] = "working"
    await db.quote_requests.update_one({"id": id}, {"$set": sets, "$push": {"quotes": row, "timeline": _ev(user, f"External insurer quotation uploaded · {row['insurer']}",
                                                                                                          remarks=f"Total ₹{total:,.0f}", ref=row["file_name"])}})
    await notify([d["agent_id"], d["created_by_id"]], "qr_quote_added", f"{id}:{qid}", f"{d['number']}: {row['insurer']} quotation ₹{total:,.0f}",
                 f"For {d['customer']['name']} — open to compare and finalise", f"/quote-requests/{id}", skip=user.id)
    return _qr_out(await _load_qr(id, user), user)


@router.delete("/quote-requests/{id}/quotes/{qid}", response_model=QuoteRequest)
async def remove_quote(id: str, qid: str, user: User = Depends(staff)):
    d = await _load_qr(id, user)
    if d["status"] in ("completed", "cancelled"):
        raise HTTPException(status_code=409, detail="This request is closed")
    q = next((x for x in d.get("quotes", []) if x["id"] == qid), None)
    if not q:
        raise HTTPException(status_code=404, detail="Quotation not found")
    await db.quote_requests.update_one({"id": id}, {"$pull": {"quotes": {"id": qid}}, "$set": {"updated_at": _now()},
                                                    "$push": {"timeline": _ev(user, f"Insurer quotation removed · {q['insurer']}")}})
    return _qr_out(await _load_qr(id, user), user)


@router.get("/quote-requests/{id}/quotes/{qid}/file")
async def quote_file(id: str, qid: str, user: User = Depends(current_user)):
    d = await db.quote_requests.find_one({"$and": [{"id": id}, qr_scope(user)]}, {"_id": 0, "quotes": 1})
    q = next((x for x in (d or {}).get("quotes", []) if x["id"] == qid and x.get("storage_path")), None)
    if not q:
        raise HTTPException(status_code=404, detail="Quotation file not found")
    data, _ = await get_object(q["storage_path"])
    return Response(content=data, media_type=q.get("mime") or "application/pdf", headers={"Content-Disposition": f'inline; filename="{_safe_name(q.get("file_name"), "quote.pdf")}"'})


@router.post("/quote-requests/{id}/complete", response_model=QuoteRequest)
async def complete_qr(id: str, body: QRStatusIn, user: User = Depends(staff)):
    d = await _load_qr(id, user)
    if d["status"] in ("completed", "cancelled"):
        raise HTTPException(status_code=409, detail="This request is already closed")
    if not d.get("quotes"):
        raise HTTPException(status_code=400, detail="Add at least one insurer quotation before marking the request completed")
    await db.quote_requests.update_one({"id": id}, {"$set": {"status": "completed", "updated_at": _now()},
                                                    "$push": {"timeline": _ev(user, "Quotations ready — request completed", d["status"], "completed", body.remarks)}})
    await notify([d["agent_id"], d["created_by_id"]], "qr_completed", id, f"{d['number']}: quotations are ready",
                 f"{len(d['quotes'])} insurer quotation(s) for {d['customer']['name']} — open to compare and select", f"/quote-requests/{id}", skip=user.id)
    return _qr_out(await _load_qr(id, user), user)


@router.post("/quote-requests/{id}/cancel", response_model=QuoteRequest)
async def cancel_qr(id: str, body: QRStatusIn, user: User = Depends(workers)):
    d = await _load_qr(id, user)
    if d["status"] == "cancelled":
        return _qr_out(d, user)
    if d.get("selected_quote_id"):
        raise HTTPException(status_code=409, detail="A quotation is already selected — this request can no longer be cancelled")
    if not (body.remarks or "").strip():
        raise HTTPException(status_code=400, detail="Enter the reason for cancelling")
    await db.quote_requests.update_one({"id": id}, {"$set": {"status": "cancelled", "updated_at": _now()},
                                                    "$push": {"timeline": _ev(user, "Request cancelled", d["status"], "cancelled", body.remarks)}})
    to = [d["agent_id"], d["created_by_id"], d.get("assigned_to_id")]
    await notify(to, "qr_cancelled", id, f"{d['number']} cancelled", body.remarks or "", f"/quote-requests/{id}", skip=user.id)
    return _qr_out(await _load_qr(id, user), user)


@router.post("/quote-requests/{id}/select", response_model=QuoteRequest)
async def select_quote(id: str, body: QRSelectIn, user: User = Depends(workers)):
    """Partner picks the preferred insurer quotation (no policy is issued here)."""
    d = await _load_qr(id, user)
    if user.role != "agent" and user.id != d["created_by_id"] and user.role != "admin":
        raise HTTPException(status_code=403, detail="Only the requesting partner can select the quotation")
    if d["status"] == "cancelled":
        raise HTTPException(status_code=409, detail="This request is cancelled")
    q = next((x for x in _qr_out(d, user).quotes if x.id == body.quote_id), None)
    if not q:
        raise HTTPException(status_code=404, detail="Quotation not found")
    if q.qstatus in ("expired", "rejected"):
        raise HTTPException(status_code=409, detail=f"This {q.insurer} quotation is {q.qstatus} — it cannot be selected")
    if q.method == "internal" and q.qstatus not in PARTNER_SEES_INTERNAL:
        raise HTTPException(status_code=409, detail="An internal calculation can be selected only after the insurer approves it")
    q = q.model_dump()
    now = _now()
    prev = d.get("selected_quote_id")
    if prev and prev != q["id"]:  # the previously selected quote goes back to Shared
        await db.quote_requests.update_one({"id": id, "quotes.id": prev, "quotes.qstatus": "partner_selected"}, {"$set": {"quotes.$.qstatus": "shared"}})
    await db.quote_requests.update_one({"id": id, "quotes.id": q["id"]}, {"$set": {"quotes.$.qstatus": "partner_selected"}})
    await db.quote_requests.update_one({"id": id}, {"$set": {"selected_quote_id": q["id"], "selected_at": now, "selected_by_name": user.full_name, "selected_by_customer": False, "updated_at": now},
                                                    "$push": {"timeline": _ev(user, f"Partner selected quotation · {q['insurer']}", remarks=f"Total ₹{q['total_premium']:,.0f}")}})
    to = [d.get("assigned_to_id")] if d.get("assigned_to_id") else await _backoffice_for(d)
    await notify(to, "qr_selected", id, f"{d['number']}: partner selected {q['insurer']}", f"₹{q['total_premium']:,.0f}", f"/quote-requests/{id}", skip=user.id)
    return _qr_out(await _load_qr(id, user), user)


# ---------------- notifications ----------------
@router.get("/notifications", response_model=NotificationList)
async def my_notifications(user: User = Depends(current_user)):
    docs = await db.notifications.find({"user_id": user.id}, {"_id": 0}).sort("created_at", -1).limit(30).to_list(30)
    unread = await db.notifications.count_documents({"user_id": user.id, "read_at": None})
    return NotificationList(items=[Notification(**d) for d in docs], unread=unread)


@router.post("/notifications/read")
async def read_notifications(body: NotifReadIn, user: User = Depends(current_user)):
    q: dict = {"user_id": user.id, "read_at": None}
    if body.ids:
        q["id"] = {"$in": body.ids}
    res = await db.notifications.update_many(q, {"$set": {"read_at": _now()}})
    return {"ok": True, "updated": res.modified_count}


def _safe_name(name, default: str) -> str:
    n = "".join(c for c in (name or "") if c.isalnum() or c in "._- ").strip()[:120]
    return n or default


VIMG_DAILY = 20  # new AI vehicle pictures per user per day (cached pictures are free)


# ---------------- AI vehicle picture (quotation PDF + calculator preview) ----------------
@router.get("/vehicle-image")
async def vehicle_image(make: str, model: str, product_type: str = "", user: User = Depends(workers)):
    """Flat illustrated picture for a make + model — cached; generated once (~10–30 s) on first request."""
    from lib.vehicle_image import cached, generate, vkey
    if not vkey(make, model):
        raise HTTPException(status_code=400, detail="Make and model are needed")
    data = await cached(make, model)
    if not data:
        day = today_iso()
        if await db.vimg_log.count_documents({"user_id": user.id, "day": day}) >= VIMG_DAILY:
            raise HTTPException(status_code=429, detail="Daily limit for new vehicle pictures reached — try again tomorrow")
        await db.vimg_log.insert_one({"user_id": user.id, "day": day, "key": vkey(make, model), "at": _now()})
        data = await generate(make.strip()[:40], model.strip()[:60], product_type.strip()[:30] or "vehicle")
    if not data:
        raise HTTPException(status_code=404, detail="Vehicle picture is not available right now")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


# ---------------- product-wise document requirements (Admin settings) ----------------
@router.get("/doc-rules", response_model=DocRules)
async def get_doc_rules(_: User = Depends(current_user)):
    d = await doc_rules.load()
    return DocRules(rules=d["rules"], slots=doc_rules.SLOTS, max_upload_mb=d["max_upload_mb"])


@router.put("/doc-rules", response_model=DocRules)
async def put_doc_rules(body: DocRules, user: User = Depends(require_roles("admin"))):
    bad = {s for r in body.rules.values() for s in [*r.required, *r.optional] if s not in doc_rules.SLOTS}
    if bad:
        raise HTTPException(status_code=400, detail=f"Unknown document type: {', '.join(sorted(bad))}")
    await db.settings.update_one({"id": "doc_rules"}, {"$set": {"id": "doc_rules", "rules": {k: r.model_dump() for k, r in body.rules.items()},
                                                               "max_upload_mb": body.max_upload_mb, "updated_by": user.full_name, "updated_at": _now()}}, upsert=True)
    return await get_doc_rules(user)
