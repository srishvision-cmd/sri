"""Insurer Quote Memory: OCR of insurer quotations / RC / previous policy → human verification → approved structured rate memory → strict matching.
Separate from official Masters (never writes them). Uploaded files are processed from a temp file and deleted — never stored."""
import logging
import os
import re
import tempfile
import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile

from lib.rto_base import RtoBaseResolver, rto_resolver
from lib.auth import require_roles
from lib.db import db
from lib.ocr import extract_motor_doc
from models.common import now_utc
from models.rate_memory import ExtractOut, MatchIn, MatchOut, RateMemory, RateMemoryHistory, RateMemoryIn, RateMemoryPage
from models.user import User

router = APIRouter(prefix="/rate-memory", tags=["rate-memory"])
verifier = require_roles("admin", "backoffice")
admin = require_roles("admin")
log = logging.getLogger(__name__)
MIME = {"application/pdf", "image/jpeg", "image/png", "image/webp"}
MATCH_KEYS = ["insurer", "product_type", "product_code", "policy_type", "vehicle_age", "ncb_applicable", "zone", "make", "model", "fuel"]
INSUFFICIENT = "INSUFFICIENT MATCHING DATA – MANUAL VERIFICATION REQUIRED"


def _n(s: Optional[str]) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


@router.post("/extract", response_model=ExtractOut)
async def extract(file: UploadFile = File(...), _: User = Depends(verifier)):
    """OCR only — returns the draft for the verification screen. Nothing is saved; the file is deleted right away."""
    if (file.content_type or "") not in MIME:
        raise HTTPException(status_code=400, detail="Upload a PDF, JPG, PNG or WEBP file")
    data = await file.read()
    if not data or len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File is empty or larger than 15 MB")
    fd, path = tempfile.mkstemp(suffix=os.path.splitext(file.filename or "")[1] or ".pdf")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        raw = await extract_motor_doc(path, file.content_type, f"ratemem-{uuid.uuid4().hex[:8]}")
    except Exception as e:
        log.exception("Quote OCR failed")
        raise HTTPException(status_code=502, detail=f"Could not read the document — enter the values manually ({type(e).__name__})")
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    dicts = {k: raw.get(k) if isinstance(raw.get(k), dict) else {} for k in ("vehicle", "previous_policy", "quote")}
    return ExtractOut(doc_kind=str(raw.get("doc_kind") or "other"), **dicts, addons=[a for a in raw.get("addons") or [] if isinstance(a, dict) and a.get("name")],
                      file_name=file.filename or "")


@router.post("", response_model=RateMemory)
async def approve(body: RateMemoryIn, user: User = Depends(verifier)):
    """Only verified, approved data enters the memory (official Masters are never touched)."""
    if body.age_slab_max <= body.age_slab_min:
        raise HTTPException(status_code=400, detail="Vehicle age slab 'to' must be greater than 'from'")
    if not body.ncb_applicable and body.ncb_percent:
        raise HTTPException(status_code=400, detail="NCB % must be 0 when 'Without NCB' is selected")
    body.rto_base = (await rto_resolver()).base(body.rto_code or body.reg_no, body.insurer)
    m = RateMemory(**body.model_dump(), verified_by_name=user.full_name,
                   history=[RateMemoryHistory(at=now_utc(), by_name=user.full_name, action="approved")])
    await db.rate_memory.insert_one(m.model_dump())
    return m


@router.get("", response_model=RateMemoryPage)
async def list_memory(q: Optional[str] = None, product_type: Optional[str] = None, product_code: Optional[str] = None, age: Optional[float] = None,
                      ncb: Optional[str] = None, zone: Optional[str] = None, fuel: Optional[str] = None, _: User = Depends(verifier)):
    f: dict = {"deleted": {"$ne": True}}
    if q and q.strip():
        t = re.escape(q.strip())
        f["$or"] = [{k: {"$regex": t, "$options": "i"}} for k in ("insurer", "make", "model", "source_ref", "reg_no")]
    for k, v in (("product_type", product_type), ("product_code", product_code), ("zone", zone), ("fuel", fuel)):
        if v:
            f[k] = v
    if age is not None:
        f["age_slab_min"], f["age_slab_max"] = {"$lte": age}, {"$gt": age}
    if ncb == "without":
        f["ncb_applicable"] = False
    elif ncb:
        f["ncb_applicable"], f["ncb_percent"] = True, float(ncb)
    docs = await db.rate_memory.find(f, {"_id": 0}).sort("verified_at", -1).limit(500).to_list(500)
    return RateMemoryPage(items=[RateMemory(**d) for d in docs], total=await db.rate_memory.count_documents(f))


@router.put("/{id}", response_model=RateMemory)
async def edit(id: str, body: RateMemoryIn, user: User = Depends(verifier)):
    old = await db.rate_memory.find_one({"id": id, "deleted": {"$ne": True}}, {"_id": 0})
    if not old:
        raise HTTPException(status_code=404, detail="Memory record not found")
    body.rto_base = (await rto_resolver()).base(body.rto_code or body.reg_no, body.insurer)
    new = body.model_dump(exclude={"original_extracted"})
    changes = {k: {"from": old.get(k), "to": v} for k, v in new.items() if old.get(k) != v}
    hist = RateMemoryHistory(at=now_utc(), by_name=user.full_name, action="edited", changes=changes).model_dump()
    await db.rate_memory.update_one({"id": id}, {"$set": new, "$push": {"history": hist}})
    return RateMemory(**await db.rate_memory.find_one({"id": id}, {"_id": 0}))


def _del_set(user: User) -> dict:
    return {"$set": {"deleted": True, "deleted_at": now_utc(), "deleted_by": user.full_name},
            "$push": {"history": RateMemoryHistory(at=now_utc(), by_name=user.full_name, action="deleted").model_dump()}}


@router.delete("/{id}")
async def delete(id: str, user: User = Depends(verifier)):
    """Soft-deletes only this memory record (hidden from lists and matching, kept for audit) — quotations, policies and financial records are untouched."""
    r = await db.rate_memory.update_one({"id": id, "deleted": {"$ne": True}}, _del_set(user))
    if not r.matched_count:
        raise HTTPException(status_code=404, detail="Memory record not found")
    return {"ok": True}


@router.post("/bulk-delete")
async def bulk_delete(ids: List[str], user: User = Depends(admin)):
    r = await db.rate_memory.update_many({"id": {"$in": ids[:1000]}, "deleted": {"$ne": True}}, _del_set(user))
    return {"deleted": r.modified_count}


def strict_match(rec: dict, m: MatchIn, rto: Optional[RtoBaseResolver] = None) -> bool:
    """Every condition must be equal; age must fall inside the record's own insurer slab; IDV is never compared."""
    if not (_n(rec["insurer"]) == _n(m.insurer) and rec["product_type"] == m.product_type and _n(rec["product_code"]) == _n(m.product_code)
            and rec["policy_type"] == m.policy_type and rec["zone"] == m.zone and _n(rec["make"]) == _n(m.make) and _n(rec["model"]) == _n(m.model)
            and _n(rec["fuel"]) == _n(m.fuel) and rec["age_slab_min"] <= (m.vehicle_age or 0) < rec["age_slab_max"] and rec["ncb_applicable"] == m.ncb_applicable):
        return False
    if m.ncb_applicable and float(rec.get("ncb_percent") or 0) != float(m.ncb_percent or 0):
        return False
    if rec.get("variant") and m.variant and _n(rec["variant"]) != _n(m.variant):
        return False
    if rto is not None:  # RTO Base (App Master) must be the same — raw RTO codes may differ
        rec_base = rec.get("rto_base") or rto.base(rec.get("rto_code") or rec.get("reg_no"), rec["insurer"])
        if _n(rec_base) != _n(rto.base(m.rto_code or m.reg_no, m.insurer)):
            return False
    return True


@router.post("/match", response_model=MatchOut)
async def match(body: MatchIn, _: User = Depends(require_roles("admin", "backoffice", "agent"))):
    missing = [k for k in MATCH_KEYS if getattr(body, k) in (None, "")] + (["ncb_percent"] if body.ncb_applicable and body.ncb_percent is None else [])
    if missing:
        return MatchOut(status="insufficient", message=INSUFFICIENT, missing=missing)
    cands = await db.rate_memory.find({"product_type": body.product_type, "policy_type": body.policy_type, "zone": body.zone, "deleted": {"$ne": True}}, {"_id": 0}).to_list(2000)
    rto = await rto_resolver()
    base = rto.base(body.rto_code or body.reg_no, body.insurer)
    hits = [RateMemory(**c) for c in cands if strict_match(c, body, rto)]
    hits.sort(key=lambda r: r.verified_at, reverse=True)
    if not hits:
        return MatchOut(status="no_match", message="No verified historical rate matches all conditions", rto_base=base)
    return MatchOut(status="match", message=f"Verified historical rate found{f' · RTO Base {base}' if base else ''} — suggestion only, confirm before use", matches=hits[:5], rto_base=base)
