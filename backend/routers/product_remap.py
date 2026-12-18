"""Product Master mapping for policies: the commission product (fields.product_category) must be a Product Master name.
Preview + apply a one-time remap for policies whose product is missing / not in the master / the "Others" catch-all,
using the same import rules (derive_fields reads the product text, vehicle class, seats, GVW …)."""
from typing import List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from lib.auth import require_roles
from lib.db import db
from lib.history import history
from lib.snapshot import refresh_after_correction
from models.common import now_utc
from lib import product_master as pm
from models.masters import PRODUCT_TYPES
from models.policy import derive_fields
from models.user import User

router = APIRouter(tags=["policies"])
admin_only = require_roles("admin")
MASTER = {p for ps in PRODUCT_TYPES.values() for p in ps}
UNMATCHED = {None, "", "Others"}


def needs_mapping(product: Optional[str]) -> bool:
    return product in UNMATCHED or (product not in MASTER and product not in pm.custom_names())


class ProductRemapRow(BaseModel):
    id: str
    policy_number: Optional[str] = None
    insurer: Optional[str] = None
    raw_product: Optional[str] = None  # product text as printed on the document
    current: Optional[str] = None
    suggested: Optional[str] = None  # None = nothing to map from (no product name on the document)
    new_product: bool = False  # suggested product does not exist yet → created in the Product Master on apply
    product_type: Optional[str] = None
    lob: Optional[str] = None


class ProductRemapApply(BaseModel):
    ids: List[str] = Field(min_length=1, max_length=5000)


class ProductRemapResult(BaseModel):
    updated: int


async def _rows() -> list[ProductRemapRow]:
    """Built-in rules first; otherwise the document's product name is matched to the Product Master (same product for case /
    punctuation / close spelling variants) or proposed as a new Product Master product — so no row is left for hand-mapping."""
    q = {"is_deleted": {"$ne": True}, "status": {"$nin": ["uploaded", "processing", "failed", "duplicate"]},
         "$or": [{"fields.product_category": {"$in": [None, "", "Others"]}}, {"fields.product_category": {"$nin": sorted(MASTER | pm.custom_names())}}]}
    out, planned = [], {}  # planned: normalised key → new product name (rows in this preview share one new product)
    async for d in db.policies.find(q, {"_id": 0, "id": 1, "fields": 1}):
        f = d.get("fields") or {}
        guess = derive_fields({**f, "product_category": None}).get("product_category")
        row = ProductRemapRow(id=d["id"], policy_number=f.get("policy_number"), insurer=f.get("insurer"), raw_product=f.get("product_name"), current=f.get("product_category"), lob=f.get("lob"))
        if guess in MASTER and guess != "Others":
            row.suggested, row.product_type = guess, pm.builtin().get(guess)
        elif pm.key(f.get("product_name")):
            m = await pm.match(f["product_name"])
            if m:
                row.suggested = m["name"]
            else:
                k = pm.key(f["product_name"])
                hit = planned.get(k) or next((n for pk, n in planned.items() if pm.SequenceMatcher(None, k, pk).ratio() >= pm.FUZZY), None)
                row.suggested, row.new_product = hit or pm.pretty(f["product_name"]), True
                planned.setdefault(k, row.suggested)
                row.product_type = pm.infer_type(row.suggested, f.get("lob"))
        out.append(row)
    return out


@router.get("/policies/product-remap", response_model=List[ProductRemapRow])
async def product_remap_preview(_: User = Depends(admin_only)):
    return await _rows()


@router.post("/policies/product-remap", response_model=ProductRemapResult)
async def product_remap_apply(body: ProductRemapApply, user: User = Depends(admin_only)):
    want = set(body.ids)
    done = []
    for r in await _rows():
        if r.id in want and r.suggested:
            if r.new_product or r.suggested not in MASTER:  # match / create in the Product Master now (same rule as OCR)
                r.suggested = await pm.resolve(r.raw_product, r.lob, by=f"Auto (mapping by {user.full_name})") or r.suggested
            note = f"Product mapped to Product Master: {r.current or '—'} → {r.suggested} (read as \"{r.raw_product or '—'}\")"
            await db.policies.update_one({"id": r.id}, {"$set": {"fields.product_category": r.suggested, "product_base": r.current, "updated_at": now_utc()},
                                                        "$push": {"history": history(user, "Product mapped", note)}})
            done.append(r.id)
    if done:
        await refresh_after_correction(done, user, "product")
    return ProductRemapResult(updated=len(done))
