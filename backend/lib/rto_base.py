"""RTO Base for Insurer Quote Memory, read from the existing App Master RTO configuration — nothing is hard-coded here:
1. Commission Grid → RTO groups (collection company_zones): a group for the same insurer first, then an all-company group;
2. the built-in RTO zones of the Masters (models.masters.RTO_ZONES: Chennai RTOs / Coimbatore RTOs / ROTN …).
The group name is normalised for display + matching: "Chennai RTOs" → "Chennai", "ROTN (Rest of Tamil Nadu)" → "ROTN"."""
import re
from typing import Optional

from lib.db import db
from models.masters import RTO_ZONES
from models.rto import rto_code


def _n(s) -> str:
    return " ".join(str(s or "").lower().split())


def base_name(group: str) -> str:
    s = re.sub(r"\s*\(.*\)\s*$", "", str(group)).strip()
    return re.sub(r"\s+RTOs?$", "", s, flags=re.I).strip() or str(group).strip()


def code_of(value) -> Optional[str]:
    """RTO code from an RTO code / RTO name / registration number ('TN09AB1234' → 'TN09')."""
    s = str(value or "").upper().replace(" ", "").replace("-", "")
    m = re.match(r"^([A-Z]{2})(\d{1,2})", s)
    if m and (len(s) <= 4 or not s[len(m.group(0)):len(m.group(0)) + 1].isdigit()):
        return f"{m.group(1)}{int(m.group(2)):02d}"
    return rto_code(value)


class RtoBaseResolver:
    def __init__(self, groups: list[dict]):
        self.groups = groups

    def base(self, value, insurer: Optional[str]) -> Optional[str]:
        code = code_of(value)
        if not code:
            return None
        ins = _n(insurer)
        for want in ("insurer", "all"):
            for g in self.groups:
                same = _n(g.get("insurer")) == ins if want == "insurer" else not g.get("insurer")
                if same and (want == "all" or ins) and code in (g.get("rtos") or []):
                    return base_name(g["name"])
        return next((base_name(n) for n, codes in RTO_ZONES if code in codes), None)


async def rto_resolver() -> RtoBaseResolver:
    return RtoBaseResolver(await db.company_zones.find({}, {"_id": 0, "name": 1, "insurer": 1, "rtos": 1}).to_list(5000))
