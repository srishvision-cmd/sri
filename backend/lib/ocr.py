"""AI OCR: Gemini reads a policy PDF/image and returns structured PolicyFields + confidences."""

import asyncio
import json
import os
import re

from emergentintegrations.llm.chat import FileContentWithMimeType, LlmChat, UserMessage

OCR_TIMEOUT_S = 60  # a normal extraction takes ~10-20s; Gemini calls occasionally hang
OCR_ATTEMPTS = 2

from models.masters import norm_tw_segment
from models.policy import DERIVED_FIELDS, LOBS, NUMERIC_FIELDS, PolicyFields, derive_fields

MODEL_PROVIDER = "gemini"
MODEL_NAME = "gemini-3-flash-preview"

SYSTEM = (
    "You are a precise OCR and data-extraction engine for Indian general insurance policy documents "
    "(policy schedules, certificates of insurance, cover notes). You only output strict JSON."
)

_FIELD_KEYS = [k for k in PolicyFields.model_fields if k not in DERIVED_FIELDS]

PROMPT = f"""Read the attached insurance policy document carefully and extract the data.
Return ONLY a JSON object (no markdown) of the form:
{{"fields": {{...}}, "confidence": {{...}}}}

"fields" must contain exactly these keys: {", ".join(_FIELD_KEYS)}.
Rules:
- Use null for anything not present in the document. Never invent values.
- Dates as YYYY-MM-DD (start_date = risk start / policy from, end_date = expiry / policy to).
- Monetary and numeric values as plain numbers (no commas, no currency symbols). ncb_percent as a number like 20.
- gst = total tax (IGST or CGST+SGST). net_premium = premium before tax. gross_premium = total premium payable incl. tax.
- lob must be one of: {", ".join(LOBS)}.
- policy_number, vehicle_reg_no, chassis_no, engine_no, mfg_year must be JSON STRINGS copied character-for-character (never numbers; keep every digit of long numeric policy numbers).
- intermediary_name = the Broker / Agent / POS (point of sales) / intermediary name printed on the policy.
- insurer = insurance company name (e.g. "ICICI Lombard General Insurance").
- product_name = product / policy type (e.g. "Private Car Package Policy").
- members_covered (health only) = comma separated list like "Self (34), Spouse (31), Son (5)".
- vehicle_reg_no without spaces in upper case, e.g. MH02AB1234. rto = RTO code like MH02 (from the RTO / registering authority, else from the reg no).
- cover_type (motor) must be one of: Package, Liability Only, Standalone OD. "Liability Only" = Act / Third-Party-only policy with no Own Damage section.
- vehicle_class (motor) must be one of: Private Car, Two Wheeler, Passenger Carrying, Goods Carrying, Miscellaneous.
- product_category for Passenger Carrying (PCV) vehicles — read the seating capacity, body type, usage / permit (taxi, maxi cab, contract carriage, stage carriage, educational institution, staff / employee transport) and insured name:
  "PCV - 3W Auto" = three-wheeler auto rickshaw; "PCV - School Bus" = owned by / used for a school, college or educational institution (any seats);
  "PCV - Staff Bus" = staff / employee transport (any seats); "PCV - Taxi" = car / cab up to 7 seats incl. driver; "PCV - Maxi Cab" = 8 to 12 seats;
  "PCV - Bus" = 13+ seats (tourist / contract / stage carriage bus). Use "PCV - Others" ONLY when neither seats nor usage is printed.
- addon_premium = total premium of add-on covers only (also included inside od_premium); 0 if none.
- registration_date = vehicle date of registration (YYYY-MM-DD), mfg_year = 4-digit year of manufacture.
- make = manufacturer only (e.g. "Hyundai"); model = model + variant (e.g. "i20 Asta 1.2").
- fuel_type (motor) = one of Petrol, Diesel, CNG, LPG, Electric, Hybrid (as printed, e.g. "Petrol+CNG" → CNG).
- tw_segment (Two Wheeler ONLY, else null) = one of Motorcycle, Scooter, Moped, Moped/Motorcycle from the printed vehicle sub-class / body type / segment (e.g. "Motor Cycle" → Motorcycle, "Scooter" / gearless → Scooter, "Moped" → Moped, "Moped/Motorcycle" as printed). null when not printed.
- tp_end_date = Third Party / liability cover expiry (YYYY-MM-DD) when it differs from end_date (bundled 1+3 / 1+5 long-term policies).
- cc = cubic capacity / engine displacement; seating_capacity = number of seats incl. driver; gvw = gross vehicle weight in kg (commercial vehicles).
- od_premium = total Own Damage premium INCLUDING all add-on cover premiums (zero dep, RSA, engine protect, consumables, etc.) net of NCB/discounts.
- previous_insurer = the PREVIOUS policy's insurance company (section like "Previous Policy Details" / "Previous Insurer"); previous_policy_number = previous policy no. as a string. null when not printed.
- business_type = one of New, Renewal, Rollover, Used ONLY when printed (e.g. "Business Type: Roll Over", "Type of business: Renewal"; "Transfer of ownership" / "Used vehicle" → Used); else null.
- tp_premium = total Third Party / Liability premium (incl. PA owner-driver and legal liability covers).
"confidence" maps each non-null field key to your confidence between 0 and 1.
"""


def _parse_json(text: str) -> dict:
    text = text.strip()
    text = re.sub(r"^```(?:json)?|```$", "", text, flags=re.MULTILINE).strip()
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end == -1:
        raise ValueError("OCR engine returned no JSON")
    return json.loads(text[start : end + 1])


def _coerce(key: str, value):
    if value is None or value == "":
        return None
    if key in NUMERIC_FIELDS:
        if isinstance(value, (int, float)):
            return float(value)
        cleaned = re.sub(r"[^0-9.\-]", "", str(value))
        try:
            return float(cleaned) if cleaned else None
        except ValueError:
            return None
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):  # long ids returned as numbers must not become 5.0e+17
        return str(int(value)) if value.is_integer() else repr(value)
    s = str(value).strip()
    return s or None


async def extract_policy(file_path: str, mime: str, session_id: str) -> tuple[dict, dict]:
    """Run OCR on a worker thread with its own event loop.

    The LLM SDK does blocking work (file encoding, sync HTTP inside LiteLLM) that would otherwise
    freeze the server's event loop for the whole extraction — starving /health probes and every
    other request in production.
    """
    last_error: Exception | None = None
    for attempt in range(1, OCR_ATTEMPTS + 1):
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(_extract_in_thread, file_path, mime, f"{session_id}-a{attempt}"), timeout=OCR_TIMEOUT_S + 15
            )
        except asyncio.TimeoutError:
            last_error = RuntimeError(f"OCR timed out after {OCR_TIMEOUT_S}s")
        except RuntimeError as exc:  # inner timeout surfaces as RuntimeError — retry once
            if "timed out" not in str(exc):
                raise
            last_error = exc
    raise RuntimeError(f"{last_error} ({OCR_ATTEMPTS} attempts)")


def _extract_in_thread(file_path: str, mime: str, session_id: str) -> tuple[dict, dict]:
    return asyncio.run(_extract(file_path, mime, session_id))


async def _extract(file_path: str, mime: str, session_id: str) -> tuple[dict, dict]:
    chat = LlmChat(
        api_key=os.environ["EMERGENT_LLM_KEY"],
        session_id=session_id,
        system_message=SYSTEM,
    ).with_model(MODEL_PROVIDER, MODEL_NAME)

    # Backend-only structured extraction (never shown token-by-token), so a single non-streaming call
    # with a hard timeout is used — a hung stream must never leave a record stuck in "processing".
    message = UserMessage(text=PROMPT, file_contents=[FileContentWithMimeType(mime_type=mime, file_path=file_path)])
    try:
        text = await asyncio.wait_for(chat.send_message(message), timeout=OCR_TIMEOUT_S)
    except asyncio.TimeoutError:
        raise RuntimeError(f"OCR timed out after {OCR_TIMEOUT_S}s")

    data = _parse_json(text)
    raw = data.get("fields") if isinstance(data.get("fields"), dict) else data
    fields = PolicyFields(**derive_fields({k: _coerce(k, raw.get(k)) for k in _FIELD_KEYS}))
    is_tw = fields.vehicle_class == "Two Wheeler" or (fields.product_category or "").startswith("Two Wheeler")
    fields.tw_segment = norm_tw_segment(fields.tw_segment) if is_tw else None  # segment only for Two Wheelers
    if fields.lob and fields.lob not in LOBS:
        fields.lob = "Other"
    conf_raw = data.get("confidence") or {}
    confidence = {
        k: max(0.0, min(1.0, float(v)))
        for k, v in conf_raw.items()
        if k in PolicyFields.model_fields and isinstance(v, (int, float)) and getattr(fields, k) is not None
    }
    return fields.model_dump(), confidence
