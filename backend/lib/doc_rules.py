"""Product-wise document requirements for the Quick Quote Request (Admin-configurable, db.settings id="doc_rules").
Rule key = product sub-category (e.g. "PCV - Staff Bus") or product category ("PCV"); the sub-category rule wins.
Token "rc" = RC Front or RC Back. Optional documents never block submission; missing ones are shown to Backoffice."""
from typing import Optional

from lib.db import db

SLOTS = {"rc": "RC (front or back)", "rc_front": "RC Front", "rc_back": "RC Back", "previous_policy": "Previous Insurance", "staff_bus_permit": "Staff Bus Permit",
         "pan": "PAN", "aadhaar": "Aadhaar", "kyc": "KYC", "fitness": "Fitness Certificate", "permit": "Permit", "puc": "PUC", "invoice": "Invoice", "other": "Other Documents"}
DEFAULT_RULES: dict[str, dict] = {
    "Two Wheeler": {"required": ["rc"], "optional": ["previous_policy"]},
    "Private Car": {"required": ["rc"], "optional": ["previous_policy"]},
    "PCV": {"required": ["rc"], "optional": ["previous_policy", "permit", "fitness"]},
    "PCV - Staff Bus": {"required": ["rc", "staff_bus_permit"], "optional": ["previous_policy", "fitness"]},
    "GCV": {"required": ["rc"], "optional": ["previous_policy", "permit", "fitness"]},
    "Misc D": {"required": ["rc"], "optional": ["previous_policy"]},
}
DEFAULT_MAX_MB = 15


async def load() -> dict:
    d = await db.settings.find_one({"id": "doc_rules"}, {"_id": 0}) or {}
    return {"rules": {**DEFAULT_RULES, **(d.get("rules") or {})}, "max_upload_mb": d.get("max_upload_mb") or DEFAULT_MAX_MB}


def rule_for(rules: dict, product_type: Optional[str], product_code: Optional[str]) -> dict:
    return rules.get(product_code or "") or rules.get(product_type or "") or {"required": [], "optional": []}


def _has(slot: str, have: set) -> bool:
    return bool(have & {"rc_front", "rc_back"}) if slot == "rc" else slot in have


def check(rule: dict, have: set) -> tuple[list[str], list[str]]:
    """(missing required, missing optional) as labels."""
    return ([SLOTS.get(s, s) for s in rule.get("required", []) if not _has(s, have)],
            [SLOTS.get(s, s) for s in rule.get("optional", []) if not _has(s, have)])
