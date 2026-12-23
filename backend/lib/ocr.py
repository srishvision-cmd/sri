"""AI OCR: Gemini reads a policy PDF/image and returns structured PolicyFields + confidences."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
import os
import re

from emergentintegrations.llm.chat import FileContentWithMimeType, LlmChat, UserMessage

OCR_TIMEOUT_S = 60  # a normal extraction takes ~10-20s; Gemini calls occasionally hang
OCR_ATTEMPTS = 2
HEDGE_AFTER_S = 30  # start a parallel second read when the first has not answered by then (median read ~20s)
_OCR_POOL = ThreadPoolExecutor(max_workers=16, thread_name_prefix="ocr")  # own pool: abandoned stalled reads never block new ones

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
- Dates as YYYY-MM-DD (start_date = risk start / policy from, end_date = expiry / policy to, issue_date = "Policy issued on" / date of issue / issuance date — NOT the risk start date; null if not printed).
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
    """OCR + Product Master: a product name with no confident built-in match is matched to (or creates) a Product Master product."""
    fields, confidence = await _extract_policy_raw(file_path, mime, session_id)
    if fields.get("product_category") in (None, "", "Others") and fields.get("product_name"):
        from lib.product_master import resolve
        fields["product_category"] = await resolve(fields["product_name"], fields.get("lob")) or fields.get("product_category")
    return fields, confidence


async def _extract_policy_raw(file_path: str, mime: str, session_id: str) -> tuple[dict, dict]:
    """Run OCR on a worker thread with its own event loop.

    The LLM SDK does blocking work (file encoding, sync HTTP inside LiteLLM) that would otherwise
    freeze the server's event loop for the whole extraction — starving /health probes and every
    other request in production.
    """
    # Hedged request: a normal read takes ~20s, but the model occasionally stalls for 90s+ and a blocked
    # SDK call cannot be cancelled. If attempt 1 has not answered after HEDGE_AFTER_S, attempt 2 starts in
    # parallel and the first good answer wins (a stalled thread is simply abandoned and its result ignored).
    loop = asyncio.get_running_loop()
    start = lambda n: asyncio.ensure_future(loop.run_in_executor(_OCR_POOL, _extract_in_thread, file_path, mime, f"{session_id}-a{n}"))  # noqa: E731
    tasks, started, last_error = {start(1)}, 1, None
    deadline = loop.time() + HEDGE_AFTER_S + OCR_TIMEOUT_S + 15
    while tasks:
        wait = HEDGE_AFTER_S if started < OCR_ATTEMPTS else deadline - loop.time()
        done, _ = await asyncio.wait(tasks, timeout=max(0.0, wait), return_when=asyncio.FIRST_COMPLETED)
        if not done:
            if started >= OCR_ATTEMPTS:
                break  # every attempt still hanging past the deadline
            started += 1
            tasks.add(start(started))
            continue
        for t in done:
            tasks.discard(t)
            if t.exception() is None:
                return t.result()
            last_error = t.exception()
        if not tasks and started < OCR_ATTEMPTS:  # attempt 1 failed fast → retry once
            started += 1
            tasks.add(start(started))
    raise RuntimeError(f"{last_error or f'OCR timed out after {OCR_TIMEOUT_S}s'} ({started} attempts)")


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


QUOTE_TIMEOUT_S = 120  # insurer quotations carry more fields than a policy schedule
QUOTE_SYSTEM = "You are a precise OCR and data-extraction engine for Indian motor insurance documents. You only output strict JSON."
QUOTE_PROMPT = """Read the attached document (an insurer-generated motor QUOTATION, an RC / registration certificate, or a previous POLICY) and return ONLY JSON:
{"doc_kind": "insurer_quote" | "rc" | "previous_policy" | "other",
 "vehicle": {"reg_no", "registration_date", "mfg_year", "make", "model", "variant", "product_category", "product_subcategory", "fuel", "seating_capacity", "gvw", "rto", "zone"},
 "previous_policy": {"policy_number", "start_date", "expiry_date", "ncb_percent", "insurer"},
 "quote": {"insurer", "product_category", "product_subcategory", "policy_type", "quote_reference", "quote_date", "idv", "vehicle_age_years",
           "basic_od_rate_percent", "basic_od_premium", "od_discount_percent", "ncb_percent", "loading_details", "other_discounts", "basic_tp_premium", "total_premium"},
 "addons": [{"name", "rate_percent", "premium", "basis"}]}
Rules: null for anything not printed or unclear — never guess. Dates YYYY-MM-DD copied from the document's own printed dates (registration date, policy from / to, quote date) —
NEVER the upload / print / download timestamp unless it is labelled as that field. mfg_year = 4-digit string. reg_no upper case without spaces.
fuel one of Petrol, Diesel, CNG, LPG, Electric, Hybrid. policy_type one of Package, Standalone OD, Liability. product_category one of Private Car, Two Wheeler, PCV, GCV, Misc D.
Numbers plain (no commas / ₹). od_discount_percent / ncb_percent as numbers like 50 / 20. zone only if printed (A / B / C).
addons: one entry PER add-on cover (Nil Depreciation / Zero Dep, Consumables, Engine Protector, Return to Invoice, Tyre Cover, Key Replacement, Roadside Assistance, etc.) —
never one combined total. IMT 23, PA covers, legal liability, CNG/LPG kit loading / kit TP and NCB are NOT add-ons (leave them out of addons).
od_discount_percent only when a % is printed (an OD discount shown only as an amount → put it in other_discounts). basis = "rate" when a % of IDV is printed, "fixed" when only a flat amount is printed, else null."""


async def extract_motor_doc(file_path: str, mime: str, session_id: str) -> dict:
    """Insurer quotation / RC / previous policy extraction (same engine, thread + timeout pattern as policy OCR)."""
    def run() -> dict:
        async def go() -> dict:
            chat = LlmChat(api_key=os.environ["EMERGENT_LLM_KEY"], session_id=session_id, system_message=QUOTE_SYSTEM).with_model(MODEL_PROVIDER, MODEL_NAME)
            msg = UserMessage(text=QUOTE_PROMPT, file_contents=[FileContentWithMimeType(mime_type=mime, file_path=file_path)])
            return _parse_json(await asyncio.wait_for(chat.send_message(msg), timeout=QUOTE_TIMEOUT_S))
        return asyncio.run(go())
    last: Exception = RuntimeError("OCR failed")
    for _ in range(OCR_ATTEMPTS):  # same retry policy as policy OCR — a hung call is retried once
        try:
            return await asyncio.wait_for(asyncio.to_thread(run), timeout=QUOTE_TIMEOUT_S + 10)
        except (asyncio.TimeoutError, TimeoutError) as e:
            last = e
    raise RuntimeError(f"OCR timed out ({OCR_ATTEMPTS} attempts)") from last


ADDON_QUOTE_PROMPT = """Read the attached motor insurance QUOTATION (it may compare several insurers side by side) and return ONLY JSON:
{"insurers": [{"insurer": "<insurer name as printed>", "idv": <insurer IDV in rupees as a number or null>,
  "covers": [{"name": "<add-on cover name as printed>", "premium": <premium in rupees as a number>}],
  "addon_total": <total add-on premium printed for this insurer, number or null>,
  "bundled_covers": ["<cover names that are only included in the total, without their own premium>"]}]}
Rules: one entry per insurer column / page. Only list a cover under "covers" when THAT cover has its OWN premium printed.
If the document shows only one combined add-on premium, leave "covers" empty, put the amount in "addon_total" and the included cover names in "bundled_covers".
NOT add-ons (never list them): PA to owner / unnamed PA / paid driver cover, legal liability, TP / liability premium, OD premium, NCB, GST.
Do not split, guess or compute amounts. Numbers without commas or currency symbols. Use null when not printed."""


async def extract_addon_quote(file_path: str, mime: str, session_id: str) -> dict:
    """Insurer quotation → per-insurer IDV + add-on premiums (same engine / retry pattern as the quote OCR)."""
    def run() -> dict:
        async def go() -> dict:
            chat = LlmChat(api_key=os.environ["EMERGENT_LLM_KEY"], session_id=session_id, system_message=QUOTE_SYSTEM).with_model(MODEL_PROVIDER, MODEL_NAME)
            msg = UserMessage(text=ADDON_QUOTE_PROMPT, file_contents=[FileContentWithMimeType(mime_type=mime, file_path=file_path)])
            return _parse_json(await asyncio.wait_for(chat.send_message(msg), timeout=QUOTE_TIMEOUT_S))
        return asyncio.run(go())
    last: Exception = RuntimeError("OCR failed")
    for _ in range(OCR_ATTEMPTS):
        try:
            return await asyncio.wait_for(asyncio.to_thread(run), timeout=QUOTE_TIMEOUT_S + 10)
        except (asyncio.TimeoutError, TimeoutError) as e:
            last = e
    raise RuntimeError(f"OCR timed out ({OCR_ATTEMPTS} attempts)") from last


DOC_SYSTEM = QUOTE_SYSTEM
DOC_PROMPT = """Read the attached Indian motor-vehicle document (RC front / back, previous insurance policy, fitness certificate, permit, PUC, invoice,
inspection report or other) and return ONLY JSON:
{"doc_type": "rc" | "previous_policy" | "fitness" | "permit" | "puc" | "invoice" | "inspection" | "other",
 "fields": {"<key>": {"value": <value or null>, "confidence": <0..1>}}}
Keys (include only those printed on THIS document; never guess):
reg_no, owner_name, registration_date, mfg_year, make, model, variant, engine_no, chassis_no, cc, fuel, seating_capacity, gvw, vehicle_category,
prev_insurer, prev_policy_number, prev_policy_type, prev_start_date, prev_expiry_date, prev_ncb, prev_claim, prev_idv, prev_addons,
fitness_valid_upto, permit_no, permit_valid_upto, puc_valid_upto, invoice_value.
Rules: dates YYYY-MM-DD as printed (never print / download timestamps). mfg_year 4 digits. reg_no upper case without spaces.
fuel one of Petrol, Diesel, CNG, LPG, Electric, Hybrid. vehicle_category one of Private Car, Two Wheeler, PCV, GCV, Misc D.
prev_policy_type one of Package, Standalone OD, Liability. prev_ncb number (20 for 20%). prev_claim "Yes" / "No" only when printed (NCB > 0 alone is NOT a claim status).
prev_addons = comma-separated add-on cover names. Numbers plain (no commas / ₹). confidence = how clearly the value is printed (1 = certain)."""


async def extract_vehicle_doc(file_path: str, mime: str, session_id: str) -> dict:
    """Quotation workflow documents (RC / previous policy / other) → doc_type + per-field value & confidence."""
    def run() -> dict:
        async def go() -> dict:
            chat = LlmChat(api_key=os.environ["EMERGENT_LLM_KEY"], session_id=session_id, system_message=DOC_SYSTEM).with_model(MODEL_PROVIDER, MODEL_NAME)
            msg = UserMessage(text=DOC_PROMPT, file_contents=[FileContentWithMimeType(mime_type=mime, file_path=file_path)])
            return _parse_json(await asyncio.wait_for(chat.send_message(msg), timeout=QUOTE_TIMEOUT_S))
        return asyncio.run(go())
    last: Exception = RuntimeError("OCR failed")
    for _ in range(OCR_ATTEMPTS):
        try:
            return await asyncio.wait_for(asyncio.to_thread(run), timeout=QUOTE_TIMEOUT_S + 10)
        except (asyncio.TimeoutError, TimeoutError) as e:
            last = e
    raise RuntimeError(f"OCR timed out ({OCR_ATTEMPTS} attempts)") from last
