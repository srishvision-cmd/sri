"""Product Master: the built-in commission products (models.masters.PRODUCT_TYPES) plus admin / auto-created products in
db.product_master. A product read on a policy document with no confident built-in match is matched here by a normalised key
(case, punctuation and spacing ignored; small spelling differences tolerated) or created automatically.
Custom names are cached in memory so the sync derive_fields() keeps them (refresh() after every write)."""
import re
import uuid
from difflib import SequenceMatcher
from typing import Optional

from lib.db import db
from models.common import now_utc

_builtin: dict[str, str] = {}


def builtin() -> dict[str, str]:
    """Built-in commission products → product type (lazy: models.masters imports models.policy, which imports this module)."""
    if not _builtin:
        from models.masters import PRODUCT_TYPES
        _builtin.update({p: t for t, ps in PRODUCT_TYPES.items() for p in ps})
    return _builtin
EXTRA_TYPES = ["Fire", "Marine", "Engineering", "Travel", "Personal Accident", "Liability"]
FUZZY = 0.9  # SequenceMatcher ratio on normalised keys for "same product, different spelling"
_custom: set[str] = set()


def key(s: Optional[str]) -> str:
    s = str(s or "").lower().replace("&", " and ")
    return " ".join(re.sub(r"[^a-z0-9+]+", " ", s).split())


def pretty(raw: str) -> str:
    """Readable master name: ALL-CAPS document text → Title Case; mixed case kept as printed."""
    s = " ".join(raw.split())
    if s.upper() != s:
        return s
    return " ".join(w if len(w) <= 3 and w.isalpha() and w in {"PA", "GMC", "GPA", "WC", "SME", "CPM", "EAR", "CAR"} else w.capitalize() for w in s.split())


def infer_type(name: str, lob: Optional[str]) -> str:
    k = key(name)
    for rx, t in [(r"marine|cargo|transit|voyage|hull", "Marine"), (r"machinery|contractor|erection|engineering|boiler|electronic equipment", "Engineering"),
                  (r"trip|travel", "Travel"), (r"personal accident|\bpa\b", "Personal Accident"), (r"liability|indemnity|workmen|compensation", "Liability"),
                  (r"health|medi|hospital", "Health"), (r"fire|udyam|sookshma|laghu|griha|shop|burglary|home|property|sfsp", "Fire")]:
        if re.search(rx, k):
            return t
    if lob in ("Health", "Fire", "Marine", "Travel", "Personal Accident", "Liability"):
        return lob
    return "Others"


def custom_names() -> set[str]:
    return _custom


async def refresh() -> None:
    global _custom
    _custom = {d["name"] async for d in db.product_master.find({"merged_into": None}, {"_id": 0, "name": 1})}


async def _candidates() -> list[dict]:
    rows = [{"id": None, "name": p, "keys": [key(p)], "builtin": True} for p in builtin() if p != "Others"]
    async for d in db.product_master.find({}, {"_id": 0, "id": 1, "name": 1, "aliases": 1, "merged_into": 1, "alias_target": 1}):
        if d.get("merged_into") is None:
            rows.append({"id": d["id"], "name": d["name"], "keys": [key(d["name"]), *d.get("aliases", [])], "builtin": False})
        elif d.get("alias_target") in builtin():  # duplicate merged into a built-in product: its spellings resolve there
            rows.append({"id": None, "name": d["alias_target"], "keys": [key(d["name"]), *d.get("aliases", [])], "builtin": True})
    return rows


async def match(raw: Optional[str]) -> Optional[dict]:
    """Existing product for this document text (exact normalised key first, then close spelling), or None."""
    k = key(raw)
    if not k:
        return None
    cands = await _candidates()
    for c in cands:
        if k in c["keys"]:
            return c
    best, score = None, 0.0
    for c in cands:
        for ck in c["keys"]:
            r = SequenceMatcher(None, k, ck).ratio()
            if r > score:
                best, score = c, r
    return best if score >= FUZZY else None


async def resolve(raw: Optional[str], lob: Optional[str], by: str = "Auto (OCR)") -> Optional[str]:
    """Product Master name for document text; creates the product when nothing matches. None when there is no text."""
    if not key(raw):
        return None
    m = await match(raw)
    if m:
        if m["id"] and key(raw) not in m["keys"]:
            await db.product_master.update_one({"id": m["id"]}, {"$addToSet": {"aliases": key(raw)}})
        return m["name"]
    name = pretty(str(raw))
    doc = {"id": str(uuid.uuid4()), "name": name, "product_type": infer_type(name, lob), "active": True, "source": "auto",
           "aliases": [key(raw)], "merged_into": None, "created_by": by, "created_at": now_utc().isoformat()}
    await db.product_master.insert_one(dict(doc))
    _custom.add(name)
    return name


def needs_master(product: Optional[str]) -> bool:
    return product in (None, "", "Others") or (product not in builtin() and product not in _custom)
