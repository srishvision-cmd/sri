"""Product Master admin: built-in commission products (read-only) + custom products (add, rename, change type, deactivate, merge)."""
import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from lib import product_master as pm
from lib.auth import require_roles
from lib.db import db
from lib.history import history
from models.common import now_utc
from models.masters import PRODUCT_TYPES
from models.user import User

router = APIRouter(tags=["product-master"])
admin_only = require_roles("admin")
LIVE = {"is_deleted": {"$ne": True}}


class ProductMasterRow(BaseModel):
    id: Optional[str] = None  # None = built-in commission product (cannot be edited here)
    name: str
    product_type: str
    active: bool = True
    builtin: bool = False
    source: str = "builtin"  # builtin | auto | admin
    aliases: int = 0  # document spellings mapped to it
    policies: int = 0
    created_by: Optional[str] = None


class ProductMasterList(BaseModel):
    rows: List[ProductMasterRow]
    types: List[str]


class ProductIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    product_type: str = Field(min_length=2, max_length=60)


class ProductPatch(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=120)
    product_type: Optional[str] = Field(None, min_length=2, max_length=60)
    active: Optional[bool] = None


class MergeIn(BaseModel):
    target: str = Field(min_length=1)  # id of a custom product, or the name of a built-in one


class MergeOut(BaseModel):
    moved: int


class DuplicatePair(BaseModel):
    a: ProductMasterRow  # always a custom product (the one that can be merged away)
    b: ProductMasterRow  # custom or built-in
    score: int  # % similarity


class DismissIn(BaseModel):
    a: str  # product ids / built-in names of the pair
    b: str


SUGGEST = 0.72  # looser than the auto-match threshold: shown to Admin, never merged automatically


def _similar(x: str, y: str) -> float:
    kx, ky = pm.key(x), pm.key(y)
    tx, ty = set(kx.split()), set(ky.split())
    return max(pm.SequenceMatcher(None, kx, ky).ratio(), len(tx & ty) / len(tx | ty) if tx | ty else 0.0)


async def _types() -> list[str]:
    extra = sorted({t for t in await db.product_master.distinct("product_type") if t})
    return list(dict.fromkeys([*[t for t in PRODUCT_TYPES if t != "Others"], *pm.EXTRA_TYPES, *extra, "Others"]))


async def _name_taken(name: str, exclude: Optional[str] = None) -> bool:
    k = pm.key(name)
    if any(pm.key(b) == k for b in pm.builtin()):
        return True
    async for d in db.product_master.find({"merged_into": None, "id": {"$ne": exclude}}, {"_id": 0, "name": 1}):
        if pm.key(d["name"]) == k:
            return True
    return False


async def _move(old: str, new: str, user: User, why: str) -> int:
    """Re-point policies from product `old` to `new` (only the product field changes)."""
    n = 0
    async for d in db.policies.find({**LIVE, "fields.product_category": old}, {"_id": 0, "id": 1}):
        await db.policies.update_one({"id": d["id"]}, {"$set": {"fields.product_category": new, "updated_at": now_utc()},
                                                     "$push": {"history": history(user, "Product mapped", f"{why}: {old} → {new}")}})
        n += 1
    return n


@router.get("/product-master", response_model=ProductMasterList)
async def list_products(_: User = Depends(admin_only)):
    counts = {r["_id"]: r["n"] async for r in db.policies.aggregate([{"$match": LIVE}, {"$group": {"_id": "$fields.product_category", "n": {"$sum": 1}}}])}
    rows = [ProductMasterRow(name=p, product_type=t, builtin=True, policies=counts.get(p, 0)) for p, t in pm.builtin().items()]
    async for d in db.product_master.find({"merged_into": None}, {"_id": 0}).sort("name", 1):
        rows.append(ProductMasterRow(id=d["id"], name=d["name"], product_type=d["product_type"], active=d.get("active", True), source=d.get("source", "admin"),
                                     aliases=len(d.get("aliases", [])), policies=counts.get(d["name"], 0), created_by=d.get("created_by")))
    return ProductMasterList(rows=rows, types=await _types())


@router.post("/product-master", response_model=ProductMasterRow)
async def add_product(body: ProductIn, user: User = Depends(admin_only)):
    name = " ".join(body.name.split())
    if await _name_taken(name):
        raise HTTPException(status_code=409, detail=f'"{name}" is already in the Product Master')
    doc = {"id": str(uuid.uuid4()), "name": name, "product_type": body.product_type.strip(), "active": True, "source": "admin",
           "aliases": [pm.key(name)], "merged_into": None, "created_by": user.full_name, "created_at": now_utc().isoformat()}
    await db.product_master.insert_one(dict(doc))
    await pm.refresh()
    return ProductMasterRow(id=doc["id"], name=name, product_type=doc["product_type"], source="admin", aliases=1, created_by=user.full_name)


async def _get(id: str) -> dict:
    d = await db.product_master.find_one({"id": id, "merged_into": None}, {"_id": 0})
    if not d:
        raise HTTPException(status_code=404, detail="Product not found (built-in products cannot be edited here)")
    return d


@router.patch("/product-master/{id}", response_model=ProductMasterRow)
async def update_product(id: str, body: ProductPatch, user: User = Depends(admin_only)):
    d = await _get(id)
    upd: dict = {}
    if body.product_type:
        upd["product_type"] = body.product_type.strip()
    if body.active is not None:
        upd["active"] = body.active
    if body.name and " ".join(body.name.split()) != d["name"]:
        new = " ".join(body.name.split())
        if await _name_taken(new, exclude=id):
            raise HTTPException(status_code=409, detail=f'"{new}" is already in the Product Master — merge instead')
        upd["name"] = new
        await db.product_master.update_one({"id": id}, {"$addToSet": {"aliases": pm.key(new)}})
        await _move(d["name"], new, user, "Product renamed in Product Master")
    if upd:
        await db.product_master.update_one({"id": id}, {"$set": {**upd, "updated_at": now_utc().isoformat()}})
        await pm.refresh()
    d = await _get(id)
    n = await db.policies.count_documents({**LIVE, "fields.product_category": d["name"]})
    return ProductMasterRow(id=id, name=d["name"], product_type=d["product_type"], active=d.get("active", True), source=d.get("source", "admin"),
                            aliases=len(d.get("aliases", [])), policies=n, created_by=d.get("created_by"))


@router.post("/product-master/{id}/merge", response_model=MergeOut)
async def merge_product(id: str, body: MergeIn, user: User = Depends(admin_only)):
    """Merge a duplicate custom product into another product: its policies and document spellings move to the target."""
    src = await _get(id)
    if body.target in pm.builtin():
        target_name, target_id = body.target, None
    else:
        t = await _get(body.target)
        target_name, target_id = t["name"], t["id"]
    if target_id == id:
        raise HTTPException(status_code=400, detail="Pick a different product to merge into")
    moved = await _move(src["name"], target_name, user, "Duplicate product merged")
    if target_id:
        await db.product_master.update_one({"id": target_id}, {"$addToSet": {"aliases": {"$each": src.get("aliases", [])}}})
    await db.product_master.update_one({"id": id}, {"$set": {"merged_into": target_id or target_name, "active": False, "updated_at": now_utc().isoformat()}})
    if not target_id:  # spellings of the merged product now resolve to the built-in name
        await db.product_master.update_one({"id": id}, {"$set": {"alias_target": target_name}})
    await pm.refresh()
    return MergeOut(moved=moved)


@router.get("/product-master/duplicates", response_model=List[DuplicatePair])
async def duplicate_suggestions(_: User = Depends(admin_only)):
    """Likely duplicate pairs (similar names) for one-tap merge; pairs Admin marked "not a duplicate" are skipped."""
    rows = (await list_products(_)).rows
    custom = [r for r in rows if not r.builtin and r.active]
    others = [r for r in rows if r.active and r.name != "Others"]
    dismissed = {tuple(sorted(d["pair"])) async for d in db.product_master_dismissed.find({}, {"_id": 0, "pair": 1})}
    out, seen = [], set()
    for a in custom:
        for b in others:
            ida, idb = a.id or a.name, b.id or b.name
            pair = tuple(sorted((ida, idb)))
            if ida == idb or pair in seen or pair in dismissed:
                continue
            sc = _similar(a.name, b.name)
            if sc >= SUGGEST:
                seen.add(pair)
                x, y = (a, b) if b.builtin or (a.policies <= b.policies) else (b, a)  # suggest merging the smaller into the bigger
                out.append(DuplicatePair(a=x, b=y, score=round(sc * 100)))
    return sorted(out, key=lambda p: -p.score)[:50]


@router.post("/product-master/duplicates/dismiss")
async def dismiss_duplicate(body: DismissIn, user: User = Depends(admin_only)):
    pair = sorted((body.a, body.b))
    await db.product_master_dismissed.update_one({"pair": pair}, {"$set": {"pair": pair, "by": user.full_name, "at": now_utc().isoformat()}}, upsert=True)
    return {"ok": True}
