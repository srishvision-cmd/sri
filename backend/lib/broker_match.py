"""Broker Master matching: printed broker / POS names → one canonical record (BRK0001 …).

Exact = equal after cleaning: legal suffixes (PVT LTD, PRIVATE LIMITED, P LTD, LTD, LIMITED), "- HO" / "HO", branch codes
(_16, _3163) and trailing punctuation are stripped, then case / spacing / common abbreviations are normalised and
Broking / Brokers / Broker (+ "Services") count as one word. Anything only *similar* is never linked automatically —
it is flagged for the admin.
"""
import re
from difflib import SequenceMatcher
from typing import Optional

from lib.db import db

ABBR = {"pvt": "private", "pvtltd": "private limited", "ltd": "limited", "co": "company", "corp": "corporation",
        "svcs": "services", "serv": "services", "ins": "insurance", "insur": "insurance", "brkg": "broking", "&": "and"}
_BRANCH = re.compile(r"(?:\s*[-–,(]\s*|\s+)(h\s*\.?\s*o\.?|head\s*office|regional\s*office|branch\b.*|br\.?)\s*\)?\s*$", re.I)
_GENERIC = {"insurance", "broking", "brokers", "broker", "services", "service", "private", "limited", "company", "and", "the",
            "india", "of", "corporation", "pos", "agency", "agencies", "solutions", "llp"}


def split_branch(name: Optional[str]) -> tuple[str, Optional[str]]:
    s = " ".join((name or "").split())
    m = _BRANCH.search(s)
    if not m or m.start() == 0:
        return s, None
    tag = re.sub(r"[^a-z]+", " ", m.group(1).lower()).strip()
    tag = "HO" if tag.replace(" ", "") in ("ho", "headoffice") else "RO" if tag.startswith("regional") else m.group(1).strip().title()
    return s[: m.start()], tag


_BRANCH_CODE = re.compile(r"_\s*\d+")
_SUFFIX = re.compile(r"(?:[\s.,\-–()]+|^)(?:private\s+limited|pvt\.?\s*ltd\.?|p\.?\s*ltd\.?|ltd\.?|limited|pvt\.?|private|h\.?\s*o\.?)[\s.,\-–()]*$", re.I)
_SAME = {"broking": "broker", "brokers": "broker", "broker": "broker", "brokerage": "broker"}
_DROP = {"services", "service"}


def clean_broker_name(name: Optional[str]) -> str:
    """'ICM INSURANCE BROKERS PVT LTD_16' → 'ICM INSURANCE BROKERS' (suffixes, HO, branch codes, trailing punctuation off)."""
    s = _BRANCH_CODE.sub(" ", " ".join((name or "").split()))
    s = re.sub(r"\s*[-–]\s*h\.?\s*o\.?(?=[\s.,)]|$)", " ", s, flags=re.I)  # "- HO" anywhere
    prev = None
    while prev != s:  # suffixes can stack: "… PVT LTD - HO"
        prev, s = s, _SUFFIX.sub("", s).rstrip(" .,-–()_")
    return s.strip()


def _words(core: str) -> list[str]:
    raw = re.sub(r"[^a-z0-9&]+", " ", core.lower().replace("&", " & ")).split()
    out: list[str] = []
    for w in raw:
        out += ABBR.get(w, w).split()
    return out


def broker_key(name: Optional[str]) -> str:
    """Normalised identity used for exact matching; '' for empty. 'ICM INSURANCE BROKERS PVT LTD_16' → 'icm insurance broker'."""
    w = [_SAME.get(x, x) for x in _words(clean_broker_name(name)) if x not in _DROP]
    return " ".join(w)


def similar(a: str, b: str) -> Optional[str]:
    """Reason two different keys look like the same broker (→ admin review), or None."""
    if not a or not b or a == b:
        return None
    (ca, _, ba), (cb, _, bb) = a.partition("#"), b.partition("#")
    if ba != bb:
        return None  # a branch / head office is a separate record
    da, db_ = [w for w in ca.split() if w not in _GENERIC], [w for w in cb.split() if w not in _GENERIC]
    if da and da == db_:
        return "same name, different legal wording (e.g. Broking vs Brokers)"
    ratio = SequenceMatcher(None, " ".join(da), " ".join(db_)).ratio() if da and db_ else 0.0  # distinctive words only
    if ratio >= 0.86:
        return f"very similar spelling ({round(ratio * 100)}% alike)"
    if da and db_ and (set(da) <= set(db_) or set(db_) <= set(da)):
        return "one name contains the other"
    return None


def canonical(names: list[str]) -> str:
    """Most complete spelling, Title Case preferred over ALL CAPS / lower case."""
    best = max(names, key=lambda n: (len(_words(n)), len(n), not n.isupper() and not n.islower(), n))
    return best if not (best.isupper() or best.islower()) else " ".join(w if len(w) <= 3 and w.isupper() and w not in ("PVT", "LTD") else w.capitalize() for w in best.split())


async def masters() -> list[dict]:
    return await db.policy_brokers.find({}, {"_id": 0}).sort("code", 1).to_list(5000)


async def match_policy_broker(printed: Optional[str]) -> dict:
    """OCR / upload: {} when nothing printed; link fields on an exact master match; review flag when only similar."""
    k = broker_key(printed)
    if not k:
        return {}
    similar_hit = None
    for m in await masters():
        keys = {broker_key(n) for n in [m["name"], *m.get("aliases", [])]}
        if k in keys:
            return {"policy_broker_id": m["id"], "policy_broker_code": m["code"], "policy_broker_name": m["name"], "policy_broker_review": False}
        similar_hit = similar_hit or next((f"{m['code']} {m['name']} — {r}" for x in keys if (r := similar(k, x))), None)
    return {"policy_broker_review": True, "policy_broker_note": f"Looks like {similar_hit}"} if similar_hit else {}


async def next_code() -> str:
    c = await db.counters.find_one_and_update({"_id": "policy_broker"}, {"$inc": {"seq": 1}}, upsert=True, return_document=True)
    return f"BRK{c['seq']:04d}"
