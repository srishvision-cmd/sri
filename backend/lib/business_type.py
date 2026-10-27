"""Business type of a policy: New / Renewal / Rollover / Used, or REVIEW_REQUIRED (left blank for a reviewer).

Classification rules (Motor, not a new vehicle):
  NCB > 0%                                               → Rollover
  NCB = 0%, previous policy available, insurer matches   → Renewal
  NCB = 0%, previous policy unavailable                  → Used
  NCB = 0% with insurer mismatch, NCB missing, or incomplete / conflicting data → REVIEW_REQUIRED
A business type printed on the policy is kept when it agrees with the rule (or the rule cannot decide); a printed type that
contradicts the rule → REVIEW_REQUIRED. The reason and the source data are stored on the policy (business_type_info)."""
from datetime import date
from typing import Optional

from lib.commission import insurer_matches
from models.common import now_utc
from models.policy import BUSINESS_TYPES, normalise_business_type

REVIEW_REQUIRED = "review_required"
# fields whose change re-runs the classification (subject to the reviewer's edit)
CLASSIFY_INPUTS = ("ncb_percent", "previous_insurer", "previous_policy_number", "insurer", "registration_date", "start_date", "vehicle_reg_no", "lob")


def _d(v) -> Optional[date]:
    try:
        return date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None


def is_new_vehicle(f: dict) -> bool:
    """First policy of a new vehicle: placeholder reg no (NEW…) or registered within 60 days before risk start."""
    if str(f.get("vehicle_reg_no") or "").upper().startswith("NEW"):
        return True
    reg, start = _d(f.get("registration_date")), _d(f.get("start_date"))
    return bool(reg and start and 0 <= (start - reg).days <= 60)


def _same_insurer(a, b) -> bool:
    return bool(a and b and (insurer_matches(a, b) or insurer_matches(b, a)))


def _rule(f: dict) -> tuple[Optional[str], str]:
    """(type or None = review required, reason) from the NCB / previous-policy rules alone."""
    if is_new_vehicle(f):
        return "New", "New vehicle (NEW registration or registered within 60 days of risk start)"
    ncb, prev, prev_no, cur = f.get("ncb_percent"), f.get("previous_insurer"), f.get("previous_policy_number"), f.get("insurer")
    if ncb is None:
        return None, "NCB % not read — cannot classify"
    if ncb > 0:
        return "Rollover", f"NCB {ncb:g}% > 0"
    if prev or prev_no:
        if not prev or not cur:
            return None, "NCB 0% with a previous policy but the previous / current insurer is missing"
        if _same_insurer(prev, cur):
            return "Renewal", f"NCB 0%, previous policy with the same insurer ({prev})"
        return None, f"NCB 0% but previous insurer ({prev}) differs from the issuing insurer ({cur})"
    return "Used", "NCB 0% and no previous policy details"


def classify(f: dict) -> tuple[Optional[str], Optional[dict]]:
    """(business_type, business_type_info). Non-motor policies → (None, None)."""
    if f.get("lob") not in (None, "Motor") and not f.get("vehicle_reg_no"):
        return None, None
    printed = normalise_business_type(f.get("business_type"))
    printed = printed if printed in BUSINESS_TYPES else None
    bt, reason = _rule(f)
    source = "rule"
    if printed and bt and printed != bt:
        bt, reason = None, f"Printed '{printed}' conflicts with the rule ({reason} → {bt})"
    elif printed and not bt:
        bt, reason, source = printed, f"Printed on the policy ({reason})", "printed"
    elif printed:
        source = "printed"
    info = {"status": "classified" if bt else REVIEW_REQUIRED, "reason": reason, "source": source, "at": now_utc().isoformat(),
            "inputs": {k: f.get(k) for k in ("ncb_percent", "previous_insurer", "previous_policy_number", "insurer", "registration_date", "start_date")} | {"printed": printed}}
    return bt, info


def manual_info(bt: Optional[str], by: str) -> dict:
    return {"status": "manual" if bt else REVIEW_REQUIRED, "reason": f"Set by {by}" if bt else "Cleared by reviewer", "source": "manual",
            "at": now_utc().isoformat(), "inputs": {}}


def infer_business_type(f: dict, allow_used: bool = True) -> Optional[str]:
    """Type only (kept for older callers / the one-off backfill)."""
    bt, _ = classify(f)
    return None if bt == "Used" and not allow_used else bt
