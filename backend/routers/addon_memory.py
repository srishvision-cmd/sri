"""Insurer Quote Memory for add-on pricing: confirmed % of IDV rates / flat amounts per insurer + cover (or exact bundle)
+ vehicle conditions. Rate data and source details only — no uploaded document is stored. Each insurer has its own rows."""
import uuid
from typing import Dict, List

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from typing import Optional

from lib.auth import current_user, require_roles
from lib.dates import today_iso
from lib.db import db
from lib.rto_base import rto_resolver
from models.addon_memory import COND_KEYS, AddonExtractOut, AddonHoldIn, ExtractedCover, ExtractedInsurer, AddonMemoryEdit, AddonMatchIn, AddonMatchLine, AddonMatchOut, AddonMemory
from models.common import now_utc
from models.user import User

router = APIRouter(prefix="/calculator/addon-memory", tags=["addon-memory"])
LABEL = {"product_type": "Product", "product_code": "Sub category", "make": "Make", "model": "Model", "fuel": "Fuel", "age_band": "Vehicle age", "zone": "Zone", "rto_base": "RTO Base"}


def _n(s) -> str:
    return " ".join(str(s or "").lower().split())


def _key(insurer: str, cover: str, cond: dict) -> dict:
    return {"insurer_n": _n(insurer), "cover_n": _n(cover), **{f"{k}_n": _n(cond.get(k)) for k in COND_KEYS}}


@router.post("/hold", response_model=List[AddonMemory])
async def hold(body: AddonHoldIn, user: User = Depends(current_user)):
    """Hold & Save for ONE insurer: upserts only that insurer's lines (same insurer + cover + conditions) — never another insurer's."""
    body.cond.rto_base = (await rto_resolver()).base(body.cond.rto_code, body.insurer)
    cond = body.cond.model_dump()
    out: List[AddonMemory] = []
    for ln in body.lines:
        if ln.basis == "percent":
            if ln.rate_percent is not None:  # a held rate (e.g. confirmed from memory) is saved as it is
                rate = round(ln.rate_percent, 6)
                prem, idv = ln.portal_premium, None
            else:
                if not body.portal_idv:
                    raise HTTPException(status_code=400, detail=f"{ln.cover}: enter the insurer portal IDV to hold a % of IDV rate")
                rate, prem, idv = round(ln.portal_premium / body.portal_idv * 100, 6), ln.portal_premium, body.portal_idv
            data = {"basis": "percent", "rate_percent": rate, "flat_amount": None, "portal_idv": idv, "portal_premium": prem}
        else:
            data = {"basis": "flat", "rate_percent": None, "flat_amount": round(ln.portal_premium, 2), "portal_idv": body.portal_idv, "portal_premium": ln.portal_premium}
        key = _key(body.insurer, ln.cover, cond)
        doc = {**key, "insurer": body.insurer.strip(), "cover": ln.cover.strip(), **cond, **data,
               "source": f"Quotation {body.quote_id}" if body.quote_id else "Calculator entry", "saved_by": user.id, "saved_by_name": user.full_name, "saved_at": now_utc(), "deleted": False}
        prev = await db.addon_memory.find_one(key, {"_id": 0, "id": 1})
        doc["id"] = prev["id"] if prev else str(uuid.uuid4())
        await db.addon_memory.update_one(key, {"$set": doc}, upsert=True)
        out.append(AddonMemory(**doc))
    return out


@router.post("/match", response_model=AddonMatchOut)
async def match(body: AddonMatchIn, _: User = Depends(current_user)):
    """Per insurer + cover: 'matched' only when EVERY condition is equal; otherwise the closest row for the same insurer,
    product and sub category is offered as 'partial' (for confirmation, never auto-applied)."""
    cond = body.cond.model_dump()
    rto = await rto_resolver()
    res: Dict[str, List[AddonMatchLine]] = {}
    bases: Dict[str, Optional[str]] = {}
    today = today_iso()
    for ins in body.insurers:
        bases[ins] = rto.base(cond.get("rto_code"), ins)  # insurer-specific RTO groups first
        want = {k: _n(cond.get(k)) for k in COND_KEYS} | {"rto_base": _n(bases[ins])}
        live = {"deleted": {"$ne": True}, "$or": [{"expires_on": None}, {"expires_on": {"$exists": False}}, {"expires_on": {"$gte": today}}]}
        rows = await db.addon_memory.find({"insurer_n": _n(ins), "product_type_n": want["product_type"], "product_code_n": want["product_code"], **live}, {"_id": 0}).sort("saved_at", -1).to_list(2000)
        best: Dict[str, tuple] = {}
        for r in rows:
            if "rto_base_n" not in r:  # saved before RTO Base: read it from the saved RTO via App Master
                r["rto_base"] = rto.base(r.get("rto_code"), r["insurer"])
                r["rto_base_n"] = _n(r["rto_base"])
            diff = [k for k in COND_KEYS if r.get(f"{k}_n", "") != want[k]]
            if r["cover"] not in best or len(diff) < len(best[r["cover"]][1]):
                best[r["cover"]] = (r, diff)
        res[ins] = [AddonMatchLine(cover=c, status="partial" if diff else "matched", memory=AddonMemory(**r),
                                   differs=[f"{LABEL[k]} (saved: {r.get(k) or '—'})" for k in diff], rto_base=bases[ins]) for c, (r, diff) in best.items()]
    return AddonMatchOut(by_insurer=res, rto_base=bases)


admin = require_roles("admin")


@router.get("", response_model=List[AddonMemory])
async def list_memory(insurer: Optional[str] = None, _: User = Depends(admin)):
    q = {"deleted": {"$ne": True}, **({"insurer_n": _n(insurer)} if insurer else {})}
    return await db.addon_memory.find(q, {"_id": 0}).sort([("insurer_n", 1), ("saved_at", -1)]).to_list(5000)


@router.put("/{id}", response_model=AddonMemory)
async def edit_memory(id: str, body: AddonMemoryEdit, user: User = Depends(admin)):
    if body.basis == "percent" and body.rate_percent is None:
        raise HTTPException(status_code=400, detail="Enter the rate (% of IDV)")
    if body.basis == "flat" and body.flat_amount is None:
        raise HTTPException(status_code=400, detail="Enter the flat amount")
    patch = {"basis": body.basis, "rate_percent": body.rate_percent if body.basis == "percent" else None,
             "flat_amount": body.flat_amount if body.basis == "flat" else None, "expires_on": body.expires_on,
             "saved_by_name": user.full_name, "saved_at": now_utc(), "source": "Memory Manager edit"}
    if body.basis == "flat":
        patch["portal_premium"] = body.flat_amount
    doc = await db.addon_memory.find_one_and_update({"id": id, "deleted": {"$ne": True}}, {"$set": patch}, projection={"_id": 0}, return_document=True)
    if not doc:
        raise HTTPException(status_code=404, detail="Saved rate not found")
    return AddonMemory(**doc)


@router.delete("/{id}")
async def delete_memory(id: str, user: User = Depends(admin)):
    """Soft delete — the rate stops being applied; the row is kept for audit."""
    r = await db.addon_memory.update_one({"id": id, "deleted": {"$ne": True}}, {"$set": {"deleted": True, "deleted_by_name": user.full_name, "deleted_at": now_utc()}})
    if not r.matched_count:
        raise HTTPException(status_code=404, detail="Saved rate not found")
    return {"ok": True}


MIME = {"application/pdf", "image/jpeg", "image/png", "image/webp"}


def _num(x):
    try:
        v = float(str(x).replace(",", "").replace("₹", "").strip())
        return v if v > 0 else None
    except (TypeError, ValueError):
        return None


@router.post("/extract", response_model=AddonExtractOut)
async def extract(file: UploadFile = File(...), _: User = Depends(current_user)):
    """Insurer quotation PDF → each insurer's portal IDV + add-on premiums for the pricing cards. Read only:
    nothing is saved (Hold & Save does that) and the uploaded file is deleted straight away."""
    import logging, os, tempfile
    from lib.insurer_names import same_family
    from lib.ocr import extract_addon_quote
    if (file.content_type or "") not in MIME:
        raise HTTPException(status_code=400, detail="Upload a PDF, JPG, PNG or WEBP insurer quotation")
    data = await file.read()
    if not data or len(data) > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File is empty or larger than 15 MB")
    fd, path = tempfile.mkstemp(suffix=os.path.splitext(file.filename or "")[1] or ".pdf")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        raw = await extract_addon_quote(path, file.content_type, f"addonq-{uuid.uuid4().hex[:8]}")
    except Exception as e:
        logging.getLogger(__name__).exception("Add-on quote OCR failed")
        raise HTTPException(status_code=502, detail=f"Could not read the quotation — enter the portal values manually ({type(e).__name__})")
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    known = [d["name"] for d in await db.calc_insurers.find({"status": {"$ne": "inactive"}}, {"_id": 0, "name": 1}).to_list(500)]
    out: List[ExtractedInsurer] = []
    for it in (raw.get("insurers") or []) if isinstance(raw, dict) else []:
        if not isinstance(it, dict) or not str(it.get("insurer") or "").strip():
            continue
        name = str(it["insurer"]).strip()
        covers = [ExtractedCover(name=str(c["name"]).strip(), premium=_num(c.get("premium"))) for c in it.get("covers") or []
                  if isinstance(c, dict) and str(c.get("name") or "").strip() and _num(c.get("premium"))]
        out.append(ExtractedInsurer(insurer=name, matched_insurer=next((k for k in known if same_family(k, name)), None), idv=_num(it.get("idv")),
                                    covers=covers, addon_total=_num(it.get("addon_total")),
                                    bundled_covers=[str(b).strip() for b in it.get("bundled_covers") or [] if str(b).strip()]))
    return AddonExtractOut(file_name=file.filename or "", insurers=out)
