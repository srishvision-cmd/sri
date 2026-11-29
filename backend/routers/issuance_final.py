"""Policy Issuance Request — Backoffice stage.
1. All documents attached to the request (partner documents bundle, inspection photos, final policy files): list + view / download.
2. Backoffice progress events (working → waiting for insurer approval → issued by insurer). Approval is the insurer's — never internal.
3. Final issued policy upload (PDF / image) → AI OCR (the existing policy OCR, lib.ocr.extract_policy) → editable verification against the request
   → Verify & Submit creates the record in the EXISTING Policy MIS (db.policies, same model, duplicate check and verification as the MIS itself).
   A matching MIS policy is never duplicated: the final file can be attached to it instead, every step goes into both histories.
"""
import asyncio
import logging
import re
import tempfile
import uuid
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from lib.auth import current_user, require_roles
from lib.business_type import classify
from lib.db import db
from lib.history import history
from lib.notify import notify
from lib.storage import get_object, object_path, put_object
from models.common import now_utc
from models.issuance import (AssignIn, BrokerDefault, FinalField, FinalFieldsIn, FinalSubmitIn, FinalSubmitOut, IssuanceRequest, LinkExistingIn, MisMatch, PirDoc,
                             QueuePage, QueueRow, StageIn)
from models.user import User
from routers.issuance import _load, pir_scope
from routers.quote_flow import _backoffice_for, _ev, _now

logger = logging.getLogger(__name__)
router = APIRouter(tags=["issuance-final"])
staff = require_roles("admin", "backoffice")
MIME = {"application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
EXT = {".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}
SLOT = {"rc_front": "RC Front", "rc_back": "RC Back", "previous_policy": "Previous Insurance Policy", "invoice": "Vehicle Invoice", "fitness": "Fitness Certificate",
        "permit": "Permit", "puc": "PUC", "inspection": "Inspection document", "other": "Other Supporting Document"}
_TASKS: set = set()

# key, label, group, required, critical-compare
FIELDS = [
    ("insurer", "Insurance Company", "policy", True, True), ("policy_number", "Policy Number", "policy", True, True),
    ("issue_date", "Policy Issue Date", "policy", False, False), ("start_date", "Policy Start Date", "policy", True, True),
    ("end_date", "Policy Expiry Date", "policy", True, True), ("cover_type", "Policy Type", "policy", False, False),
    ("product_category", "Product Category", "policy", False, False), ("product_name", "Product Subcategory", "policy", False, False),
    ("business_type", "Business Type", "policy", False, False), ("previous_policy_number", "Previous Policy Number", "policy", False, False),
    ("previous_insurer", "Previous Insurer", "policy", False, False), ("ncb_percent", "NCB %", "policy", False, False),
    ("insured_name", "Customer / Insured Name", "customer", True, True), ("mobile", "Mobile Number", "customer", False, False),
    ("email", "Email", "customer", False, False),
    ("vehicle_reg_no", "Registration Number", "vehicle", True, True), ("make", "Make", "vehicle", False, False), ("model", "Model / Variant", "vehicle", False, False),
    ("mfg_year", "Manufacturing Year", "vehicle", False, False), ("registration_date", "Registration Date", "vehicle", False, False),
    ("engine_no", "Engine Number", "vehicle", False, True), ("chassis_no", "Chassis Number", "vehicle", False, True), ("cc", "Engine CC", "vehicle", False, False),
    ("fuel_type", "Fuel Type", "vehicle", False, False), ("seating_capacity", "Seating Capacity", "vehicle", False, False), ("gvw", "GVW (kg)", "vehicle", False, False),
    ("idv", "IDV", "premium", False, False), ("od_premium", "Basic OD Premium (incl. add-ons)", "premium", False, False), ("addon_premium", "Add-on Premium", "premium", False, False),
    ("tp_premium", "Basic TP Premium (incl. PA)", "premium", False, False), ("net_premium", "Net Premium", "premium", False, False), ("gst", "GST", "premium", False, False),
    ("gross_premium", "Total Premium", "premium", True, True),
]
NUMERIC = {"ncb_percent", "cc", "seating_capacity", "gvw", "idv", "od_premium", "addon_premium", "tp_premium", "net_premium", "gst", "gross_premium"}


def _s(v) -> Optional[str]:
    if v is None or str(v).strip() == "":
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return str(v).strip()


def _norm(k: str, v: Optional[str]) -> str:
    if v is None:
        return ""
    if k in NUMERIC:
        try:
            return f"{float(str(v).replace(',', '').replace('₹', '')):.0f}"
        except ValueError:
            return str(v)
    if k in ("start_date", "end_date"):
        return str(v)[:10]
    return re.sub(r"[^A-Z0-9]", "", str(v).upper())


def _request_values(d: dict) -> dict:
    v, c, q = d.get("vehicle") or {}, d.get("customer") or {}, d.get("quote") or {}
    return {"insurer": q.get("insurer"), "insured_name": c.get("name"), "mobile": c.get("mobile"), "email": c.get("email"), "vehicle_reg_no": v.get("reg_no"),
            "engine_no": v.get("engine_no"), "chassis_no": v.get("chassis_no"), "start_date": v.get("policy_start"), "end_date": v.get("policy_end"),
            "idv": q.get("idv"), "od_premium": q.get("od_premium"), "tp_premium": q.get("tp_premium"), "addon_premium": q.get("addon_premium"), "gst": q.get("gst"),
            "gross_premium": q.get("total_premium"), "make": v.get("make"), "model": v.get("model"), "mfg_year": v.get("mfg_year") or v.get("manufacturing_year"),
            "previous_insurer": v.get("previous_insurer"), "previous_policy_number": v.get("previous_policy_number"), "ncb_percent": v.get("previous_ncb")}


_INS_NOISE = re.compile(r"\b(GENERAL|INSURANCE|INSURER|COMPANY|CO|LIMITED|LTD|PVT|PRIVATE|THE|OF|INDIA|AND)\b")
IDENT = {"policy_number", "vehicle_reg_no", "engine_no", "chassis_no", "previous_policy_number", "mobile"}


def _ins_key(v: Optional[str]) -> str:
    return re.sub(r"[^A-Z0-9]", "", _INS_NOISE.sub(" ", re.sub(r"[^A-Z0-9 ]", " ", str(v or "").upper())))


def _same_text(k: str, a: str, b: str) -> bool:
    if k in ("insurer", "previous_insurer"):
        x, y = _ins_key(a), _ins_key(b)
    else:
        x, y = _norm(k, a), _norm(k, b)
    if k in IDENT or k in ("start_date", "end_date", "issue_date", "registration_date"):
        return x == y
    return bool(x and y) and (x == y or x in y or y in x)  # "SWIFT VXI" vs "Swift", "MR. RAVI KUMAR" vs "Ravi Kumar"


def _premium_differs(a: Optional[str], b: Optional[str]) -> bool:
    try:
        return abs(float(a) - float(b)) > 1  # rupee rounding is not a mismatch
    except (TypeError, ValueError):
        return False


def _build_fields(d: dict, values: dict, original: dict, conf: dict, source: Optional[str]) -> List[dict]:
    req = _request_values(d)
    out = []
    for key, label, group, required, crit in FIELDS:
        val, orig, rv = _s(values.get(key)), _s(original.get(key)), _s(req.get(key))
        mismatch = bool(val and rv) and (_premium_differs(val, rv) if key in NUMERIC else not _same_text(key, val, rv))
        out.append(FinalField(key=key, label=label, group=group, value=val, original=orig, confidence=conf.get(key), source=source if orig else None, request_value=rv,
                              mismatch=mismatch, critical=(crit and mismatch) or (required and not val), required=required,
                              corrected=_norm(key, val) != _norm(key, orig)).model_dump())
    return out


async def _get(id: str, user: User) -> dict:
    d = await _load(id, user)
    d.setdefault("final", {})
    return d


def _can_process(d: dict, user: User) -> None:
    """Backoffice and Admin; once the request is assigned, only the assigned Backoffice user (and Admin)."""
    if user.role == "admin":
        return
    if user.role != "backoffice":
        raise HTTPException(status_code=403, detail="Only Backoffice or Admin can process the final policy")
    if d.get("assigned_to_id") and d["assigned_to_id"] != user.id:
        raise HTTPException(status_code=403, detail=f"Assigned to {d.get('assigned_to_name')} — only they or Admin can process it")


async def _save(id: str, user: Optional[User], sets: dict, *events: tuple) -> None:
    evs = [_ev(user, *e) if user else {"at": _now(), "by_name": "AI OCR Engine", "role": "system", "event": e[0], "from_status": None, "to_status": None,
                                         "remarks": e[1] if len(e) > 1 else None, "ref": None} for e in events]
    upd: dict = {"$set": {**sets, "updated_at": _now()}}
    if evs:
        upd["$push"] = {"timeline": {"$each": evs}}
    await db.issuance_requests.update_one({"id": id}, upd)


async def _out(id: str, user: User) -> IssuanceRequest:
    return IssuanceRequest(**await _get(id, user))


async def _bundle_ids(d: dict) -> List[str]:
    ids = [d["bundle_id"]] if d.get("bundle_id") else []
    if d.get("calc_quote_id"):
        cq = await db.calc_quotes.find_one({"id": d["calc_quote_id"]}, {"_id": 0, "quotes.inputs.bundle_id": 1, "bundle_id": 1}) or {}
        ids += [cq.get("bundle_id")] + [(q.get("inputs") or {}).get("bundle_id") for q in cq.get("quotes", [])]
    return list(dict.fromkeys(i for i in ids if i))


# ---------------- documents ----------------
@router.get("/issuance/{id}/documents", response_model=List[PirDoc])
async def documents(id: str, user: User = Depends(current_user)):
    d = await _get(id, user)
    out: List[PirDoc] = []
    for bid in await _bundle_ids(d):
        b = await db.quote_docs.find_one({"id": bid}, {"_id": 0}) or {}
        for f in b.get("files", []):
            out.append(PirDoc(id=f"b:{bid}:{f['id']}", source="partner", doc_type=SLOT.get(f["slot"], f["slot"]), file_name=f["file_name"], mime=f["mime"],
                              uploaded_at=f.get("uploaded_at"), uploaded_by_name=f.get("uploaded_by_name"), ocr_status=f.get("ocr_status"), verified=bool(b.get("verified"))))
    for p in d["inspection"].get("photos", []):
        out.append(PirDoc(id=f"p:{p['id']}", source="inspection", doc_type=f"Inspection photo – {p['view']}", file_name=p["file_name"], mime=p.get("mime") or "image/jpeg",
                          uploaded_at=p["uploaded_at"], uploaded_by_name=d.get("agent_name"), ocr_status=None,
                          verified=d["inspection"]["status"] == "completed"))
    fin = d["final"]
    for f in fin.get("files", []):
        label = ("Final issued policy" + (" (replaced)" if f.get("superseded") else "")) if f["kind"] == "policy" else "Insurer document"
        out.append(PirDoc(id=f"f:{f['id']}", source="final", doc_type=label, file_name=f["file_name"], mime=f["mime"], uploaded_at=f["uploaded_at"],
                          uploaded_by_name=f["uploaded_by_name"], ocr_status=({"done": "done", "failed": "failed", "processing": "pending"}.get(fin.get("ocr_status") or "")
                                                                            if f["kind"] == "policy" and not f.get("superseded") else None),
                          verified=fin.get("status") in ("mis_updated", "linked", "submitted") if f["kind"] == "policy" and not f.get("superseded") else None))
    return out


async def _doc_blob(d: dict, doc_id: str) -> tuple[bytes, str, str]:
    kind, _, rest = doc_id.partition(":")
    if kind == "b":
        bid, _, fid = rest.partition(":")
        if bid not in await _bundle_ids(d):
            raise HTTPException(status_code=404, detail="Document not found")
        b = await db.quote_docs.find_one({"id": bid}, {"_id": 0, "files": 1}) or {}
        f = next((x for x in b.get("files", []) if x["id"] == fid), None)
    elif kind == "p":
        f = next((x for x in d["inspection"].get("photos", []) if x["id"] == rest), None)
    elif kind == "f":
        f = next((x for x in d["final"].get("files", []) if x["id"] == rest), None)
    else:
        f = None
    if not f or not f.get("storage_path"):
        raise HTTPException(status_code=404, detail="Document not found")
    data, ct = await get_object(f["storage_path"])
    return data, f.get("mime") or ct, f["file_name"]


@router.get("/issuance/{id}/documents/{doc_id}")
async def document_content(id: str, doc_id: str, download: bool = False, user: User = Depends(current_user)):
    d = await _get(id, user)
    data, mime, name = await _doc_blob(d, doc_id)
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", name)[:120] or "document"
    return Response(content=data, media_type=mime, headers={"Content-Disposition": f'{"attachment" if download else "inline"}; filename="{safe}"', "Cache-Control": "private, max-age=300"})


# ---------------- Backoffice progress (insurer approval) ----------------
STAGE_EVENT = {"working": "Backoffice working on it", "waiting_approval": "Waiting for insurer approval", "issued": "Policy issued by insurer"}


@router.post("/issuance/{id}/stage", response_model=IssuanceRequest)
async def set_stage(id: str, body: StageIn, user: User = Depends(staff)):
    d = await _get(id, user)
    if d["status"] != "open":
        raise HTTPException(status_code=409, detail="The partner has not sent this request to Backoffice yet")
    _can_process(d, user)
    if d.get("stage") == body.stage:
        return IssuanceRequest(**d)
    sets: dict = {"stage": body.stage}
    if not d.get("assigned_to_id") and user.role == "backoffice":
        sets.update(assigned_to_id=user.id, assigned_to_name=user.full_name)  # first Backoffice user to work on it owns it
    await _save(id, user, sets, (STAGE_EVENT[body.stage], d.get("stage"), body.stage, body.remarks))
    await notify([d["agent_id"]], f"pir_stage_{body.stage}", id, f"{d['number']}: {STAGE_EVENT[body.stage].lower()}", body.remarks or d["quote"]["insurer"], f"/issuance/{id}", skip=user.id)
    return await _out(id, user)


# ---------------- final policy upload + OCR ----------------
async def _run_ocr(id: str, fid: str) -> None:
    from lib.ocr import extract_policy
    from routers.insurers import master_name
    d = await db.issuance_requests.find_one({"id": id}, {"_id": 0})
    f = next((x for x in (d.get("final") or {}).get("files", []) if x["id"] == fid), None) if d else None
    if not f:
        return
    try:
        data, _ = await get_object(f["storage_path"])
        with tempfile.NamedTemporaryFile(suffix=MIME.get(f["mime"], ".bin")) as tmp:
            tmp.write(data)
            tmp.flush()
            fields, conf = await extract_policy(tmp.name, f["mime"], f"pir-final-{fid}")
        if fields.get("insurer"):
            fields["insurer"] = await master_name(fields["insurer"])
            qi = (d.get("quote") or {}).get("insurer")
            if qi and _ins_key(fields["insurer"]) and (_ins_key(fields["insurer"]) in _ins_key(qi) or _ins_key(qi) in _ins_key(fields["insurer"])):
                fields["insurer"] = qi  # printed long name → the insurer master name used on the request
        if not fields.get("business_type"):
            fields["business_type"], _ = classify(fields)
        rows = _build_fields(d, fields, fields, conf or {}, f["file_name"])
        filled = sum(1 for r in rows if r["value"])
        res = await db.issuance_requests.update_one(
            {"id": id, "final.ocr_file_id": fid},
            {"$set": {"final.ocr_status": "done", "final.ocr_error": None, "final.ocr_at": _now(), "final.fields": rows, "final.raw": fields, "final.status": "verification_pending",
                      "updated_at": _now()},
             "$push": {"timeline": {"$each": [{"at": _now(), "by_name": "AI OCR Engine", "role": "system", "event": "OCR verification pending",
                                               "remarks": f"{filled} of {len(rows)} fields read from {f['file_name']} · {sum(1 for r in rows if r['critical'])} to check", "from_status": None,
                                               "to_status": None, "ref": None}]}}})
        if res.modified_count:
            await db.final_policy_ocr_log.insert_one({"pir_id": id, "file_id": fid, "at": _now(), "fields": fields, "confidence": conf})  # audit: AI values as read
    except Exception as exc:  # noqa: BLE001
        logger.exception("Final policy OCR failed for %s", id)
        await db.issuance_requests.update_one({"id": id, "final.ocr_file_id": fid},
                                              {"$set": {"final.ocr_status": "failed", "final.ocr_error": str(exc)[:200] or "OCR failed", "final.status": "ocr_failed", "updated_at": _now()},
                                               "$push": {"timeline": {"at": _now(), "by_name": "AI OCR Engine", "role": "system", "event": "OCR failed",
                                                                      "remarks": "Retry, or enter the details manually — the uploaded file is kept", "from_status": None, "to_status": None, "ref": None}}})


def _start_ocr(id: str, fid: str) -> None:
    t = asyncio.create_task(_run_ocr(id, fid))
    _TASKS.add(t)
    t.add_done_callback(_TASKS.discard)


def _locked(d: dict) -> None:
    if d["final"].get("status") in ("submitted", "mis_updated", "linked"):
        raise HTTPException(status_code=409, detail="Already submitted to Policy MIS — make further corrections in Policy MIS")


@router.post("/issuance/{id}/final/files", response_model=IssuanceRequest)
async def upload_final(id: str, kind: str = Form("policy"), auto_ocr: bool = Form(True), file: UploadFile = File(...), user: User = Depends(staff)):
    d = await _get(id, user)
    _can_process(d, user)
    if d["status"] != "open":
        raise HTTPException(status_code=409, detail="The partner has not sent this request to Backoffice yet")
    if kind not in ("policy", "other"):
        raise HTTPException(status_code=400, detail="kind must be policy or other")
    if kind == "policy":
        _locked(d)
    mime = file.content_type if file.content_type in MIME else EXT.get(Path(file.filename or "").suffix.lower())
    if mime not in MIME:
        raise HTTPException(status_code=415, detail="Upload the policy as PDF, JPG, PNG or WEBP")
    data = await file.read()
    if not data or len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File is empty or larger than 15 MB")
    fid = str(uuid.uuid4())
    path = object_path(d["agent_id"], f"pir-final/{fid}", MIME[mime])
    await put_object(path, data, mime)
    row = {"id": fid, "kind": kind, "file_name": (file.filename or f"policy{MIME[mime]}")[:120], "mime": mime, "size": len(data), "uploaded_at": _now(),
           "uploaded_by_name": user.full_name, "superseded": False, "storage_path": path}
    files = [{**f, "superseded": True} if kind == "policy" and f["kind"] == "policy" else f for f in d["final"].get("files", [])] + [row]  # old copies kept for audit
    sets: dict = {"final.files": files}
    events = [("Final policy PDF uploaded" if kind == "policy" else "Insurer document uploaded", None, None, row["file_name"])]
    if not d.get("assigned_to_id") and user.role == "backoffice":
        sets.update(assigned_to_id=user.id, assigned_to_name=user.full_name)
    if kind == "policy":
        sets.update({"final.status": "uploaded", "final.policy_file_id": fid, "final.ocr_status": "none", "final.fields": [], "final.ocr_error": None})
        if auto_ocr:
            sets.update({"final.status": "ocr_processing", "final.ocr_status": "processing", "final.ocr_file_id": fid})
            events.append(("AI OCR processing", None, None, row["file_name"]))
    await _save(id, user, sets, *events)
    if kind == "policy" and auto_ocr:
        _start_ocr(id, fid)
    return await _out(id, user)


@router.post("/issuance/{id}/final/ocr", response_model=IssuanceRequest)
async def run_ocr(id: str, user: User = Depends(staff)):
    """Process with AI OCR — first run when auto-OCR was off, or retry after a failure."""
    d = await _get(id, user)
    _can_process(d, user)
    _locked(d)
    fid = d["final"].get("policy_file_id")
    if not fid:
        raise HTTPException(status_code=400, detail="Upload the final policy first")
    if d["final"].get("ocr_status") == "processing":
        raise HTTPException(status_code=409, detail="AI OCR is already running")
    await _save(id, user, {"final.status": "ocr_processing", "final.ocr_status": "processing", "final.ocr_file_id": fid, "final.ocr_error": None}, ("AI OCR processing", None, None, "Retry" if d["final"].get("ocr_status") == "failed" else None))
    _start_ocr(id, fid)
    return await _out(id, user)


@router.post("/issuance/{id}/final/manual", response_model=IssuanceRequest)
async def manual_entry(id: str, user: User = Depends(staff)):
    """OCR failed / not usable → open an empty verification screen for authorised manual entry (request values pre-filled where it has them)."""
    d = await _get(id, user)
    _can_process(d, user)
    _locked(d)
    if not d["final"].get("policy_file_id"):
        raise HTTPException(status_code=400, detail="Upload the final policy first")
    if d["final"].get("ocr_status") == "processing":
        raise HTTPException(status_code=409, detail="AI OCR is still running")
    rows = _build_fields(d, {}, {}, {}, None)
    await _save(id, user, {"final.fields": rows, "final.status": "verification_pending"}, ("Manual entry started", None, None, "OCR not used"))
    return await _out(id, user)


@router.put("/issuance/{id}/final/fields", response_model=IssuanceRequest)
async def correct(id: str, body: FinalFieldsIn, user: User = Depends(staff)):
    d = await _get(id, user)
    _can_process(d, user)
    _locked(d)
    fin = d["final"]
    if not fin.get("fields"):
        raise HTTPException(status_code=409, detail="Nothing to verify yet — run AI OCR or start manual entry")
    keys = {k for k, *_ in FIELDS}
    cur = {f["key"]: f["value"] for f in fin["fields"]}
    orig = {f["key"]: f["original"] for f in fin["fields"]}
    conf = {f["key"]: f["confidence"] for f in fin["fields"] if f.get("confidence") is not None}
    changes = []
    for k, v in body.values.items():
        if k not in keys:
            continue
        v = _s(v)
        if k in NUMERIC and v is not None:
            try:
                float(v.replace(",", ""))
                v = v.replace(",", "")
            except ValueError:
                raise HTTPException(status_code=400, detail=f"{dict((a, b) for a, b, *_ in FIELDS)[k]} must be a number")
        if k in ("issue_date", "start_date", "end_date", "registration_date") and v and not re.match(r"^\d{4}-\d{2}-\d{2}$", v):
            raise HTTPException(status_code=400, detail="Dates must be YYYY-MM-DD")
        if v != cur.get(k):
            changes.append(f"{k}: {cur.get(k) or '—'} → {v or '—'}")
            cur[k] = v
    if not changes:
        return IssuanceRequest(**d)
    src = next((f["source"] for f in fin["fields"] if f.get("source")), None)
    rows = _build_fields(d, cur, orig, conf, src)
    await _save(id, user, {"final.fields": rows}, ("OCR values corrected", None, None, "; ".join(changes)[:600]))
    await db.final_policy_ocr_log.insert_one({"pir_id": id, "at": _now(), "by_name": user.full_name, "corrections": changes})
    return await _out(id, user)


# ---------------- Verify & Submit to Policy MIS ----------------
def _to_mis_fields(rows: List[dict]) -> dict:
    out: dict = {}
    for r in rows:
        v = r["value"]
        if r["key"] in NUMERIC:
            out[r["key"]] = float(v) if v not in (None, "") else None
        else:
            out[r["key"]] = v.upper() if v and r["key"] in ("vehicle_reg_no", "engine_no", "chassis_no", "policy_number") else v
    out["vehicle_reg_no"] = re.sub(r"[^A-Z0-9]", "", out.get("vehicle_reg_no") or "") or None
    return out


async def _find_match(fields: dict) -> Optional[MisMatch]:
    """Same policy no. + insurer (or same policy no.), else the existing MIS duplicate rule (same vehicle within the renewal gap)."""
    from routers.policies import find_duplicate
    pn, ins = fields.get("policy_number"), fields.get("insurer")
    doc = None
    reason = ""
    if pn:
        doc = await db.policies.find_one({"fields.policy_number": pn, "fields.insurer": ins, "is_deleted": {"$ne": True}, "status": {"$ne": "duplicate"}}, {"_id": 0}) or \
            await db.policies.find_one({"fields.policy_number": pn, "is_deleted": {"$ne": True}, "status": {"$ne": "duplicate"}}, {"_id": 0})
        reason = f"Policy no. {pn} is already in Policy MIS"
    if not doc:
        dup = await find_duplicate(fields, "")
        if dup:
            doc = await db.policies.find_one({"id": dup[0]}, {"_id": 0})
            reason = dup[1]
    if not doc:
        return None
    f = doc.get("fields") or {}
    return MisMatch(policy_id=doc["id"], policy_number=f.get("policy_number"), insurer=f.get("insurer"), reg_no=f.get("vehicle_reg_no"), insured_name=f.get("insured_name"),
                    agent_name=doc.get("agent_name"), status=doc.get("status") or "", has_file=bool(doc.get("storage_path")), reason=reason)


async def _notify_done(d: dict, user: User, fields: dict, ref: str, status: str) -> None:
    to = {d["agent_id"], *(await _backoffice_for(d))}
    if d.get("assigned_to_id"):
        to.add(d["assigned_to_id"])
    mgr = await db.users.find({"id": {"$in": list(to)}, "reports_to_id": {"$nin": [None, ""]}}, {"_id": 0, "reports_to_id": 1}).to_list(500)
    to |= {m["reports_to_id"] for m in mgr}
    prem = fields.get("gross_premium")
    body = f"Policy {fields.get('policy_number')} · {fields.get('vehicle_reg_no') or '—'} · {fields.get('insurer')} · ₹{prem:,.0f} · MIS {status}" if prem else \
        f"Policy {fields.get('policy_number')} · {fields.get('vehicle_reg_no') or '—'} · {fields.get('insurer')} · MIS {status}"
    await notify(to, "pir_mis_updated", d["id"], f"{d['number']}: Policy MIS updated", body, f"/issuance/{d['id']}", skip=user.id)


@router.post("/issuance/{id}/final/submit", response_model=FinalSubmitOut)
async def submit_to_mis(id: str, body: FinalSubmitIn, user: User = Depends(staff)):
    from models.policy import ChequeEvent, ChequeInfo, HistoryEntry, Policy, VerifyIn, derive_fields
    from routers.policies import verify_policy
    from lib.broker_match import match_policy_broker
    from lib.snapshot import snapshot_new
    from lib.dates import today_iso
    d = await _get(id, user)
    _can_process(d, user)
    fin = d["final"]
    if fin.get("mis_policy_id") and fin.get("status") in ("mis_updated", "linked"):  # retry / double click → same record, never a second one
        return FinalSubmitOut(result="already", pir=IssuanceRequest(**d))
    if not fin.get("fields") or fin.get("status") != "verification_pending":
        raise HTTPException(status_code=409, detail="Upload the final policy and verify the extracted details first")
    rows = fin["fields"]
    missing = [r["label"] for r in rows if r["required"] and not r["value"]]
    if missing:
        raise HTTPException(status_code=400, detail="Enter before submitting: " + ", ".join(missing))
    crit = [r["label"] for r in rows if r["critical"]]
    if crit and not body.confirm_mismatch:
        raise HTTPException(status_code=400, detail="Check and confirm the mismatches first: " + ", ".join(crit))
    if body.payment_mode == "Cheque" and not (body.cheque_number or "").strip():
        raise HTTPException(status_code=400, detail="Enter the cheque number for a Cheque payment")
    await _pick_broker(body.broker_id, d["agent_id"], user)  # fail before anything is written
    fields = derive_fields(_to_mis_fields(rows))
    match = await _find_match(fields)
    if match:
        await _save(id, user, {}, ("Matching policy found in Policy MIS — not duplicated", None, None, match.reason))
        return FinalSubmitOut(result="duplicate", pir=await _out(id, user), match=match)
    # claim the submission atomically (two clicks / two tabs → one MIS record)
    claim = await db.issuance_requests.update_one({"id": id, "final.status": "verification_pending"}, {"$set": {"final.status": "submitted", "updated_at": _now()}})
    if not claim.modified_count:
        return FinalSubmitOut(result="already", pir=await _out(id, user))
    try:
        pf = next(f for f in fin["files"] if f["id"] == fin.get("policy_file_id"))
        agent = await db.users.find_one({"id": d["agent_id"]}, {"_id": 0, "id": 1, "full_name": 1, "username": 1, "branch": 1}) or {}
        broker = await _pick_broker(body.broker_id, d["agent_id"], user)
        bt, bti = classify(fields) if not fields.get("business_type") else (fields["business_type"], None)
        fields["business_type"] = bt
        corrected = [r["label"] for r in rows if r["corrected"]]
        cheque = ChequeInfo(number=body.cheque_number.strip().upper(), date=today_iso(), history=[ChequeEvent(to_status="Pending Clearance", by_name=user.full_name, by_role=user.role, reason="From Policy Issuance Request")]) \
            if body.payment_mode == "Cheque" else None
        pol = Policy(status="extracted", file_name=pf["file_name"], file_mime=pf["mime"], file_size=pf["size"], original_size=pf["size"], has_file=True,
                     agent_id=d["agent_id"], agent_name=agent.get("full_name") or d.get("agent_name"), agent_code=(agent.get("username") or "").upper(), branch=agent.get("branch") or d.get("branch"),
                     broker_id=broker["id"] if broker else None, broker_name=broker["name"] if broker else None, uploaded_by_id=user.id, uploaded_by_name=user.full_name,
                     payment_mode=body.payment_mode, cheque=cheque, fields=fields, confidence={r["key"]: r["confidence"] for r in rows if r.get("confidence") is not None},
                     history=[HistoryEntry(**history(user, "Uploaded", f"{pf['file_name']} · from {d['number']} (quote {d['quote_ref']})")),
                              HistoryEntry(**history(None, "OCR extracted", f"{sum(1 for r in rows if r['original'])} fields captured")),
                              HistoryEntry(**history(user, "OCR verified in Policy Issuance Request", (f"Corrected: {', '.join(corrected)}" if corrected else "No corrections")
                                                     + (f" · mismatches confirmed: {', '.join(crit)}" if crit else "") + (f" · {body.note}" if body.note else "")))])
        doc = {**pol.to_doc(), "storage_path": pf["storage_path"], "is_deleted": False, "pir_id": d["id"], "pir_number": d["number"], "quote_ref": d["quote_ref"],
               "calc_quote_id": d.get("calc_quote_id"), "quote_request_id": d.get("quote_request_id"), "requested_by_id": d["agent_id"],
               "partner_document_refs": await _bundle_ids(d), "ocr_verified_by_name": user.full_name, "ocr_verified_at": _now()}
        doc.pop("client_upload_id", None)
        if bti:
            doc["business_type_info"] = bti
        doc.update(await match_policy_broker(fields.get("intermediary_name")))
        await db.policies.insert_one(doc)
        saved = await db.policies.find_one({"id": pol.id}, {"_id": 0, "id": 1, "status": 1})
        if not saved:
            raise RuntimeError("Policy MIS did not confirm the save")
        await snapshot_new(pol.id)
        from lib.quote_match import auto_match_reg
        await auto_match_reg(fields.get("vehicle_reg_no"))
    except Exception as exc:  # noqa: BLE001 — never leave the request stuck in "submitted"
        logger.exception("Policy MIS capture failed for %s", id)
        await _save(id, user, {"final.status": "verification_pending"}, ("Policy MIS save failed", None, None, str(exc)[:200]))
        raise HTTPException(status_code=502, detail="Policy MIS could not save the record — nothing was created, please retry")
    mis_status, note = "extracted", "Pending MIS review"
    try:  # the MIS's own verification rules (broker, business type, duplicate) decide — if one is not met it stays for MIS review
        await verify_policy(pol.id, VerifyIn(note=f"Verified from {d['number']}"), user)
        mis_status, note = "verified", "Verified in Policy MIS"
    except HTTPException as e:
        note = f"Saved — pending MIS review: {e.detail}"
    await _save(id, user, {"final.status": "mis_updated", "final.mis_policy_id": pol.id, "final.mis_status": mis_status, "final.mis_note": note,
                           "final.submitted_by_name": user.full_name, "final.submitted_at": _now()},
                ("Verified & submitted to Policy MIS", None, None, body.note), ("Policy MIS updated successfully", None, None, f"Policy {fields.get('policy_number')} · {note}"))
    await _notify_done(d, user, fields, pol.id, "verified" if mis_status == "verified" else "pending review")
    return FinalSubmitOut(result="created", pir=await _out(id, user))


@router.post("/issuance/{id}/final/link-existing", response_model=FinalSubmitOut)
async def link_existing(id: str, body: LinkExistingIn, user: User = Depends(staff)):
    """A matching Policy MIS record exists → attach the final policy file to it (no new record). Corrections go through Policy MIS itself."""
    d = await _get(id, user)
    _can_process(d, user)
    fin = d["final"]
    if fin.get("status") in ("mis_updated", "linked"):
        return FinalSubmitOut(result="already", pir=IssuanceRequest(**d))
    if fin.get("status") != "verification_pending":
        raise HTTPException(status_code=409, detail="Verify the extracted details first")
    match = await _find_match(derive_fields_safe(_to_mis_fields(fin["fields"])))
    if not match or match.policy_id != body.policy_id:
        raise HTTPException(status_code=400, detail="This Policy MIS record does not match the final policy")
    pf = next(f for f in fin["files"] if f["id"] == fin.get("policy_file_id"))
    pol = await db.policies.find_one({"id": body.policy_id}, {"_id": 0, "storage_path": 1, "fields.policy_number": 1})
    ref = {"file_name": pf["file_name"], "mime": pf["mime"], "storage_path": pf["storage_path"], "pir_id": d["id"], "pir_number": d["number"], "at": _now(), "by_name": user.full_name}
    sets: dict = {"updated_at": now_utc()}
    if not pol.get("storage_path"):  # record had no document → the final policy becomes its document
        sets.update(storage_path=pf["storage_path"], file_name=pf["file_name"], file_mime=pf["mime"], file_size=pf["size"], has_file=True)
    sets.update(pir_id=d["id"], pir_number=d["number"])
    await db.policies.update_one({"id": body.policy_id}, {"$set": sets, "$push": {"linked_documents": ref, "history": history(user, "Final policy linked from Policy Issuance Request",
                                                                                                                          f"{d['number']} · {pf['file_name']}" + (f" · {body.note}" if body.note else ""))}})
    await _save(id, user, {"final.status": "linked", "final.mis_policy_id": body.policy_id, "final.mis_status": match.status, "final.mis_note": "Linked to the existing Policy MIS record",
                           "final.submitted_by_name": user.full_name, "final.submitted_at": _now()},
                ("Final policy linked to existing Policy MIS record", None, None, f"{match.policy_number} · {match.reason}"),
                ("Policy MIS updated successfully", None, None, "Final policy attached — no duplicate created"))
    await _notify_done(d, user, _to_mis_fields(fin["fields"]), body.policy_id, "linked")
    return FinalSubmitOut(result="created", pir=await _out(id, user))


def derive_fields_safe(f: dict) -> dict:
    from models.policy import derive_fields
    return derive_fields(f)


# ---------------- broker for the Policy MIS record ----------------
async def _partner_broker(agent_id: str) -> Optional[dict]:
    a = await db.users.find_one({"id": agent_id}, {"_id": 0, "broker_id": 1}) or {}
    return await db.brokers.find_one({"id": a["broker_id"]}, {"_id": 0, "id": 1, "name": 1}) if a.get("broker_id") else None


async def _pick_broker(broker_id: Optional[str], agent_id: str, user: User) -> Optional[dict]:
    """Partner's default broker is used automatically; without one, Backoffice must choose (when brokers exist)."""
    from routers.policies import check_broker_allowed
    if broker_id:
        check_broker_allowed(user, broker_id)
        b = await db.brokers.find_one({"id": broker_id, "active": {"$ne": False}}, {"_id": 0, "id": 1, "name": 1})
        if not b:
            raise HTTPException(status_code=400, detail="Broker not found")
        return b
    b = await _partner_broker(agent_id)
    if not b and await db.brokers.count_documents({"active": {"$ne": False}}):
        raise HTTPException(status_code=400, detail="This partner has no default broker — select the broker before submitting")
    return b


@router.get("/issuance/{id}/broker-default", response_model=BrokerDefault)
async def broker_default(id: str, user: User = Depends(staff)):
    d = await _get(id, user)
    b = await _partner_broker(d["agent_id"])
    return BrokerDefault(broker_id=b["id"] if b else None, broker_name=b["name"] if b else None,
                         required=not b and bool(await db.brokers.count_documents({"active": {"$ne": False}})))


# ---------------- central Policy Queue ----------------
DONE = ["mis_updated", "linked"]
BUCKETS = {
    "with_partner": {"status": "confirmed"},
    "new": {"status": "open", "stage": None, "final.status": {"$nin": DONE}},
    "working": {"status": "open", "stage": "working", "final.status": {"$nin": DONE}},
    "waiting_approval": {"status": "open", "stage": "waiting_approval", "final.status": {"$nin": DONE}},
    "issued": {"status": "open", "stage": "issued", "final.status": {"$nin": [*DONE, "verification_pending", "ocr_processing", "ocr_failed", "uploaded", "submitted"]}},
    "mis_pending": {"status": "open", "final.status": {"$in": ["uploaded", "ocr_processing", "ocr_failed", "verification_pending", "submitted"]}},
    "completed": {"final.status": {"$in": DONE}},
}


def _bucket(d: dict) -> str:
    fs = (d.get("final") or {}).get("status") or "none"
    if fs in DONE:
        return "completed"
    if d["status"] == "confirmed":
        return "with_partner"
    if fs in ("uploaded", "ocr_processing", "ocr_failed", "verification_pending", "submitted"):
        return "mis_pending"
    return d.get("stage") or "new"


@router.get("/policy-queue", response_model=QueuePage)
async def queue(bucket: str = "all", q: str = "", insurer: str = "", assigned: str = "", inspection: str = "", page: int = 1, limit: int = 20,
                user: User = Depends(require_roles("admin", "backoffice", "agent"))):
    """Server-side paged queue. assigned: me / unassigned / <user id>. Partners see only their own requests."""
    limit = min(max(limit, 5), 100)
    base: list = [pir_scope(user)]
    if q.strip():
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        base.append({"$or": [{"number": rx}, {"quote_ref": rx}, {"customer.name": rx}, {"customer.mobile": rx}, {"vehicle.reg_no": rx}, {"agent_name": rx},
                             {"final.fields": {"$elemMatch": {"key": "policy_number", "value": rx}}}]})
    if insurer:
        base.append({"quote.insurer": insurer})
    if assigned == "me":
        base.append({"assigned_to_id": user.id})
    elif assigned == "unassigned":
        base.append({"assigned_to_id": None})
    elif assigned:
        base.append({"assigned_to_id": assigned})
    if inspection:
        base.append({"inspection.status": inspection})
    counts = {"all": await db.issuance_requests.count_documents({"$and": base})}
    for k, f in BUCKETS.items():
        counts[k] = await db.issuance_requests.count_documents({"$and": [*base, f]})
    flt = {"$and": [*base, BUCKETS[bucket]]} if bucket in BUCKETS else {"$and": base}
    total = counts.get(bucket, counts["all"]) if bucket in BUCKETS else counts["all"]
    pages = max(1, -(-total // limit))
    page = min(max(page, 1), pages)
    docs = await db.issuance_requests.find(flt, {"_id": 0, "timeline": 0, "final.fields": 0}).sort([("submitted_at", 1), ("updated_at", -1)]).skip((page - 1) * limit).limit(limit).to_list(limit)
    now = now_utc()
    items = []
    for d in docs:
        age = None
        if d.get("submitted_at"):
            try:
                from datetime import datetime
                age = round((now - datetime.fromisoformat(d["submitted_at"])).total_seconds() / 3600, 1)
            except ValueError:
                age = None
        v = d.get("vehicle") or {}
        items.append(QueueRow(id=d["id"], number=d["number"], quote_ref=d["quote_ref"], bucket=_bucket(d), customer_name=(d.get("customer") or {}).get("name"),
                              reg_no=v.get("reg_no") or v.get("rto_code"), insurer=d["quote"]["insurer"], product=v.get("product_code") or v.get("product_type"),
                              total_premium=d["quote"]["total_premium"], agent_id=d.get("agent_id"), agent_name=d.get("agent_name"), branch=d.get("branch"), inspection_status=d["inspection"]["status"],
                              stage=d.get("stage"), final_status=(d.get("final") or {}).get("status") or "none", assigned_to_id=d.get("assigned_to_id"),
                              assigned_to_name=d.get("assigned_to_name"), submitted_at=d.get("submitted_at"), updated_at=d["updated_at"],
                              age_hours=age if _bucket(d) not in ("completed", "with_partner") else None))
    ins = sorted({x for x in await db.issuance_requests.distinct("quote.insurer", pir_scope(user)) if x})
    return QueuePage(items=items, total=total, page=page, pages=pages, counts=counts, insurers=ins)


@router.post("/issuance/{id}/take", response_model=IssuanceRequest)
async def take(id: str, user: User = Depends(require_roles("backoffice"))):
    d = await _get(id, user)
    if d["status"] != "open":
        raise HTTPException(status_code=409, detail="The partner has not sent this request to Backoffice yet")
    res = await db.issuance_requests.update_one({"id": id, "assigned_to_id": None}, {"$set": {"assigned_to_id": user.id, "assigned_to_name": user.full_name, "updated_at": _now()},
                                                                                     "$push": {"timeline": _ev(user, "Taken by Backoffice", None, None, user.full_name)}})
    if not res.modified_count:
        raise HTTPException(status_code=409, detail=f"Already taken by {d.get('assigned_to_name')}")
    return await _out(id, user)


@router.post("/issuance/{id}/assign", response_model=IssuanceRequest)
async def assign(id: str, body: AssignIn, user: User = Depends(require_roles("admin"))):
    d = await _get(id, user)
    if d["final"].get("status") in DONE:
        raise HTTPException(status_code=409, detail="Already completed in Policy MIS")
    to = None
    if body.user_id:
        to = await db.users.find_one({"id": body.user_id, "role": "backoffice", "active": {"$ne": False}}, {"_id": 0, "id": 1, "full_name": 1, "assigned_agent_ids": 1})
        if not to:
            raise HTTPException(status_code=400, detail="Choose an active Backoffice user")
        if to.get("assigned_agent_ids") and d["agent_id"] not in to["assigned_agent_ids"]:
            raise HTTPException(status_code=400, detail=f"{to['full_name']} does not handle partner {d.get('agent_name')} — add the partner to them in Users & Access first")
    if (to or {}).get("id") == d.get("assigned_to_id"):
        return IssuanceRequest(**d)
    ev = f"Reassigned {d.get('assigned_to_name')} → {to['full_name']}" if to and d.get("assigned_to_id") else f"Assigned to {to['full_name']}" if to else f"Unassigned (was {d.get('assigned_to_name')})"
    await _save(id, user, {"assigned_to_id": to["id"] if to else None, "assigned_to_name": to["full_name"] if to else None}, (ev,))
    if to:
        await notify([to["id"]], "pir_assigned", id, f"{d['number']} assigned to you", f"{d.get('agent_name')} · {d['customer'].get('name')} · {d['quote']['insurer']}", f"/issuance/{id}", skip=user.id)
    return await _out(id, user)
