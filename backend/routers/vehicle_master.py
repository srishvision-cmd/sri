"""Vehicle price master (Make / Model / Fuel / ex-showroom range) for the calculator dropdowns + IDV, plus the manual-entry memory.
Separate from Calculator Masters → Make & Model (that master keeps its own rules); the calculator merges both lists."""
import io
import re
import uuid
from typing import List, Optional

import pandas as pd
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile

from lib.auth import current_user, require_roles
from lib.db import db
from models.common import now_utc
from models.user import User
from models.vehicle_master import VehicleImportOut, VehicleMasterRow, VehicleRememberIn

router = APIRouter(prefix="/calculator/vehicle-master", tags=["vehicle-master"])
admin = require_roles("admin")
SOURCE = "TN master list"


def _n(s) -> str:
    return " ".join(str(s or "").lower().split())


def _key(product_type: str, make: str, model: str, fuel: Optional[str]) -> dict:
    return {"product_type": product_type, "make_n": _n(make), "model_n": _n(model), "fuel_n": _n(fuel)}


def _price(s: str) -> Optional[float]:
    """'₹ 4.2L' → 420000 · '₹ 1,50,000' → 150000."""
    t = str(s).replace("₹", "").replace(",", "").strip()
    m = re.match(r"^([\d.]+)\s*(L|Lakh|lakh|Cr)?$", t)
    if not m:
        return None
    v = float(m.group(1))
    return v * 1e7 if m.group(2) == "Cr" else v * 1e5 if m.group(2) else v


def _fuel(product: str, raw: str) -> Optional[str]:
    f = _n(raw)
    elec = "electric" in f or f.startswith("ev")
    if product in ("PCV", "GCV"):
        return "Electric" if elec else "Diesel" if f == "diesel" else "CNG/LPG" if ("cng" in f or "lpg" in f) else "Other than Diesel"
    if product == "Two Wheeler":
        return "Electric" if elec else "Petrol"
    for x in ("Petrol", "Diesel", "CNG", "LPG", "Hybrid"):
        if f == x.lower():
            return x
    return "Electric" if elec else "CNG" if "cng" in f else None


def _products(sheet: str, model: str) -> List[str]:
    s, m = sheet.lower(), model.lower()
    if "passenger car" in s:
        return ["Private Car", "PCV"]  # cars are also quoted as taxis
    if "goods" in s:
        return ["GCV"]
    if "three" in s or "3w" in s:
        return ["PCV"] if "passenger" in m else ["GCV"] if "goods" in m else ["PCV", "GCV"]
    if "two" in s or "2w" in s:
        return ["Two Wheeler"]
    return []


async def import_workbook(data: bytes, by_name: str) -> VehicleImportOut:
    try:
        book = pd.read_excel(io.BytesIO(data), sheet_name=None, dtype=str)
    except Exception:
        raise HTTPException(status_code=400, detail="Upload the vehicle master as an .xlsx workbook")
    added = updated = 0
    skipped: List[str] = []
    for sheet, df in book.items():
        df.columns = [str(c).strip() for c in df.columns]
        price_col = next((c for c in df.columns if "ex-showroom" in c.lower() or "price" in c.lower()), None)
        if not {"Make", "Model"} <= set(df.columns) or not price_col:
            skipped.append(f"{sheet}: needs Make, Model and a price column")
            continue
        for i, r in df.iterrows():
            make, model = " ".join(str(r.get("Make") or "").split()), " ".join(str(r.get("Model") or "").split())
            if not make or not model or make == "nan":
                continue
            parts = [p for p in re.split(r"\s+-\s+|\s*–\s*", str(r.get(price_col) or "")) if p.strip()]
            lo, hi = (_price(parts[0]) if parts else None), (_price(parts[-1]) if parts else None)
            if lo is None:
                skipped.append(f"{sheet} row {i + 2}: price '{r.get(price_col)}' not understood")
                continue
            prods = _products(sheet, model)
            if not prods:
                skipped.append(f"{sheet}: unknown segment")
                break
            for p in prods:
                fuel = _fuel(p, r.get("Fuel Type") or "")
                key = _key(p, make, model, fuel)
                doc = {**key, "make": make, "model": model, "fuel": fuel, "price_min": lo, "price_max": hi or lo,
                       "era": None if pd.isna(r.get("Era / Launch Year")) else str(r.get("Era / Launch Year")), "source": SOURCE,
                       "updated_by_name": by_name, "updated_at": now_utc(), "deleted": False}
                prev = await db.vehicle_master.find_one(key, {"_id": 0, "id": 1})
                await db.vehicle_master.update_one(key, {"$set": doc, "$setOnInsert": {"id": str(uuid.uuid4())}}, upsert=True)
                added, updated = (added, updated + 1) if prev else (added + 1, updated)
    return VehicleImportOut(added=added, updated=updated, skipped=skipped)


@router.get("", response_model=List[VehicleMasterRow])
async def list_rows(product_type: Optional[str] = None, _: User = Depends(current_user)):
    q = {"deleted": {"$ne": True}, **({"product_type": product_type} if product_type else {})}
    return await db.vehicle_master.find(q, {"_id": 0}).sort([("make_n", 1), ("model_n", 1)]).to_list(5000)


@router.post("/import", response_model=VehicleImportOut)
async def import_rows(file: UploadFile = File(...), user: User = Depends(admin)):
    data = await file.read()
    if not data or len(data) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File is empty or larger than 10 MB")
    return await import_workbook(data, user.full_name)


@router.post("/remember", response_model=VehicleMasterRow)
async def remember(body: VehicleRememberIn, user: User = Depends(current_user)):
    """Manual Make / Model / price typed in a quotation → kept for the next quote (an imported range is never overwritten)."""
    key = _key(body.product_type, body.make, body.model, body.fuel)
    prev = await db.vehicle_master.find_one(key, {"_id": 0})
    patch = {"manual_ex_showroom": body.ex_showroom, "updated_by_name": user.full_name, "updated_at": now_utc(), "deleted": False}
    if prev:
        await db.vehicle_master.update_one(key, {"$set": patch})
        return VehicleMasterRow(**{**prev, **patch})
    doc = {**key, "id": str(uuid.uuid4()), "make": " ".join(body.make.split()), "model": " ".join(body.model.split()), "fuel": body.fuel,
           "price_min": None, "price_max": None, "era": None, "source": "Manual entry", **patch}
    await db.vehicle_master.insert_one(dict(doc))
    return VehicleMasterRow(**doc)


@router.delete("/{id}")
async def delete_row(id: str, user: User = Depends(admin)):
    """Soft delete (hidden from the dropdowns; an import or a manual entry brings it back)."""
    r = await db.vehicle_master.update_one({"id": id, "deleted": {"$ne": True}}, {"$set": {"deleted": True, "updated_by_name": user.full_name, "updated_at": now_utc()}})
    if not r.matched_count:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    return {"ok": True}


SEED_FILE = __import__("pathlib").Path(__file__).resolve().parent.parent / "seed" / "vehicle_master_tn.xlsx"


async def seed_if_empty() -> None:
    """First boot on a database without the vehicle master (e.g. production): load the bundled TN list once."""
    if await db.vehicle_master.estimated_document_count() == 0 and SEED_FILE.exists():
        await import_workbook(SEED_FILE.read_bytes(), "System import (TN vehicle master list)")
    await db.vehicle_master.create_index([("product_type", 1), ("make_n", 1), ("model_n", 1), ("fuel_n", 1)], unique=True)
