"""Business type of a policy: New / Renewal / Rollover / Used, or REVIEW_REQUIRED (left blank for a reviewer).

Classification rules (Motor; NCB is not used):
  new vehicle                                            → New
  no previous insurer (also when only a previous policy no. is read) → Used
  previous insurer = current insurer (same company, any wording)    → Renewal
  previous insurer ≠ current insurer                     → Rollover
  current insurer missing                                → REVIEW_REQUIRED
A business type printed on the policy is kept when it agrees with the rule (or the rule cannot decide); a printed type that
contradicts the rule → REVIEW_REQUIRED. The reason and the source data are stored on the policy (business_type_info)."""
from datetime import date
from typing import Optional

from lib.insurer_names import same_family
from models.common import now_utc
from models.policy import BUSINESS_TYPES, normalise_business_type

REVIEW_REQUIRED = "review_required"
# fields whose change re-runs the classification (subject to the reviewer's edit)
CLASSIFY_INPUTS = ("previous_insurer", "previous_policy_number", "insurer", "registration_date", "start_date", "vehicle_reg_no", "lob")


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
    return same_family(a, b)  # "Liberty General Insurance Company Ltd." = "Liberty General Insurance Limited"


def _rule(f: dict) -> tuple[Optional[str], str]:
    """(type or None = review required, reason) from the previous-insurer rules alone (NCB is not used)."""
    if is_new_vehicle(f):
        return "New", "New vehicle (NEW registration or registered within 60 days of risk start)"
    prev, prev_no, cur = f.get("previous_insurer"), f.get("previous_policy_number"), f.get("insurer")
    if not cur:
        return None, "Current insurer missing — cannot classify"
    if not prev:
        return "Used", ("Previous policy number present but previous insurer not read — treated as no previous insurance" if prev_no
                        else "No previous insurer")
    if _same_insurer(prev, cur):
        return "Renewal", f"Previous insurer is the same company ({prev})"
    return "Rollover", f"Previous insurer ({prev}) differs from the current insurer ({cur})"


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
            "inputs": {k: f.get(k) for k in ("previous_insurer", "previous_policy_number", "insurer", "registration_date", "start_date")} | {"printed": printed}}
    return bt, info


def manual_info(bt: Optional[str], by: str) -> dict:
    return {"status": "manual" if bt else REVIEW_REQUIRED, "reason": f"Set by {by}" if bt else "Cleared by reviewer", "source": "manual",
            "at": now_utc().isoformat(), "inputs": {}}


def infer_business_type(f: dict, allow_used: bool = True) -> Optional[str]:
    """Type only (kept for older callers / the one-off backfill)."""
    bt, _ = classify(f)
    return None if bt == "Used" and not allow_used else bt
