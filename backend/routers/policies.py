import asyncio
import csv
import os
import io
import logging
import re
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from models.export import ExportInfo
from models.policy_page import PolicyPage
from lib.broker_match import match_policy_broker
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
import tempfile
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

from lib.auth import current_user, require_roles
from lib.dates import today_iso
from lib.db import db
from lib.compress import TARGET_BYTES, compress_document
from lib.commission import commissions_for
from lib.excel_safe import neutralise_formulas, safe_text
from lib.snapshot import refresh_after_correction, snapshot_new
from lib.ocr import MODEL_NAME, extract_policy
from lib.storage import delete_object, get_object, is_throttled, object_path, put_object
from models.common import now_utc
from models.masters import PRODUCT_TYPES
from lib.product_names import display_product
from models.policy import (ChequeEvent, ChequeInfo, 
    UploadPayment,
    AGE_BUCKETS,
    RecompressResult,
    BRANCHES,
    BROKER_PAY_MODES,
    BrokerPayModeIn,
    broker_totals,
    new_vehicle_code,
    is_placeholder_reg,
    is_partial,
    partial_label,
    effective_broker_mode,
    NET_OF_COMMISSION,
    onspot_tracked,
    OUTSTANDING_MODES,
    PAYMENT_MODES,
    PRODUCT_CATEGORIES,
    AgentOutstanding,
    PaymentEntry,
    PaymentIn,
    PaymentModeIn,
    BrokerSetIn,
    BulkBrokerIn,
    ReassignAgentIn,
    ReassignResult,
    payment_totals,
    COVER_TYPES,
    GVW_NA_CLASSES,
    VEHICLE_CLASSES,
    DERIVED_FIELDS,
    derive_fields,
    LOBS,
    FlagIn,
    GroupStat,
    HistoryEntry,
    Meta,
    Policy,
    RENEWAL_GAP_MONTHS,
    PolicyFields,
    PolicyUpdate,
    Stats,
    Usage,
    UsageGroup,
    UsageMonth,
    VerifyIn,
)
from models.user import User
from lib.business_type import CLASSIFY_INPUTS, REVIEW_REQUIRED, classify, manual_info
from routers.users import agent_options_for
from routers.insurers import master_name

logger = logging.getLogger(__name__)
router = APIRouter(tags=["policies"])
reviewers = require_roles("admin", "backoffice")

MAX_BYTES = 15 * 1024 * 1024
ALLOWED = {"application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
EXT_TO_MIME = {".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}
_tasks: set = set()
# OCR jobs run concurrently on worker threads; cap them so a big batch can't exhaust the pod
OCR_CONCURRENCY = int(os.environ.get("OCR_CONCURRENCY") or 2)  # Launch pod is 0.5 CPU / 2Gi: keep parallel OCR low so big batches leave room for page requests
_ocr_slots = asyncio.Semaphore(OCR_CONCURRENCY)
PENDING_OCR = ("uploaded", "processing")  # stored file waiting for / inside OCR — not reviewable yet
OCR_MAX_ATTEMPTS = 3  # a file that crashes OCR this many times is marked failed (Retry re-queues it)
OCR_STALE_MINUTES = 10  # a 'processing' claim older than this was lost (crash / restart) → claimed again
COMPRESS_MIN_BYTES = 1024 * 1024  # smaller files are stored as uploaded — no second write to storage
UPLOAD_ID_RX = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


# ---------- scoping ----------
NOT_DELETED = {"is_deleted": {"$ne": True}}


def scope_filter(user: User) -> dict:
    if user.role == "admin":
        return {}
    if user.role == "agent":
        return {"agent_id": user.id}
    ors: list = [{"branch": user.branch}, {"uploaded_by_id": user.id}]
    if user.assigned_agent_ids:
        ors.append({"agent_id": {"$in": user.assigned_agent_ids}})
    # OCR-failed records: a back-office user sees only those assigned to them (uploaded by them / their assigned partners)
    mine: list = [{"uploaded_by_id": user.id}, *([{"agent_id": {"$in": user.assigned_agent_ids}}] if user.assigned_agent_ids else [])]
    failed_gate = {"$or": [{"status": {"$ne": "failed"}}, *mine]}
    if user.allowed_broker_ids:  # broker-restricted backoffice: only their brokers' policies (no-broker ones only if they uploaded them)
        return {"$and": [{"$or": ors}, failed_gate, {"$or": [{"broker_id": {"$in": user.allowed_broker_ids}}, {"broker_id": None, "uploaded_by_id": user.id}]}]}
    return {"$and": [{"$or": ors}, failed_gate]}


async def read_proof(f: Optional[UploadFile]) -> Optional[tuple[bytes, str]]:
    if not f or not f.filename:
        return None
    ext = Path(f.filename).suffix.lower()
    mime = f.content_type if f.content_type in ALLOWED else EXT_TO_MIME.get(ext)
    if mime not in ALLOWED:
        raise HTTPException(status_code=415, detail="Payment proof must be a PDF, JPG, PNG or WEBP")
    data = await f.read()
    if not data or len(data) > MAX_BYTES:
        raise HTTPException(status_code=400, detail="Payment proof is empty or larger than 15 MB")
    return data, mime


async def store_proof(owner_id: str, policy_id: str, proof: tuple[bytes, str]) -> str:
    data, mime = await asyncio.to_thread(compress_document, *proof)
    stored = await put_object(object_path(owner_id, f"{policy_id}-onspot-proof", ALLOWED[mime]), data, mime)
    return stored["path"]


def check_broker_allowed(user: User, broker_id: Optional[str]) -> None:
    if broker_id and user.role == "backoffice" and user.allowed_broker_ids and broker_id not in user.allowed_broker_ids:
        raise HTTPException(status_code=403, detail="You are not allowed to use this broker")


class PolicyFilters:
    def __init__(
        self,
        status: Optional[str] = None,
        lob: Optional[str] = None,
        agent_id: Optional[str] = None,
        branch: Optional[str] = None,
        q: Optional[str] = None,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        age_bucket: Optional[str] = None,
        business_type: Optional[str] = None,
        payment_mode: Optional[str] = None,
        broker_id: Optional[str] = None,  # broker id, or "none" = not assigned yet
        policy_broker_id: Optional[str] = None,  # Broker Master id (printed broker), "none" = not linked, "review" = to verify
        insurer: Optional[str] = None,
        product: Optional[str] = None,  # Product Master name (fields.product_category)
    ):
        self.insurer = insurer
        self.product = product
        self.payment_mode = payment_mode
        self.broker_id = broker_id
        self.policy_broker_id = policy_broker_id
        self.status, self.lob, self.agent_id, self.branch = status, lob, agent_id, branch
        self.age_bucket = age_bucket
        self.business_type = business_type
        self.q, self.date_from, self.date_to = q, date_from, date_to

    def _equality_clauses(self) -> list:
        pairs = (
            ("status", self.status),
            ("fields.lob", self.lob),
            ("agent_id", self.agent_id),
            ("fields.vehicle_age_bucket", self.age_bucket),
            ("fields.business_type", self.business_type if self.business_type != REVIEW_REQUIRED else None),
            ("business_type_info.status", REVIEW_REQUIRED if self.business_type == REVIEW_REQUIRED else None),
            ("branch", self.branch),
            ("payment_mode", self.payment_mode),
            ("fields.insurer", self.insurer),
            ("fields.product_category", self.product),
        )
        out = [{field: value} for field, value in pairs if value]
        if self.broker_id:
            out.append({"broker_id": None if self.broker_id == "none" else self.broker_id})
        if self.policy_broker_id:
            out.append({"policy_broker_review": True} if self.policy_broker_id == "review" else {"policy_broker_id": None if self.policy_broker_id == "none" else self.policy_broker_id})
        return out

    def _search_clause(self) -> Optional[dict]:
        if not self.q:
            return None
        rx = {"$regex": re.escape(self.q.strip()), "$options": "i"}
        keys = ("fields.policy_number", "fields.insured_name", "fields.vehicle_reg_no", "fields.chassis_no", "fields.engine_no", "fields.insurer", "agent_name", "agent_code", "file_name", "fields.intermediary_name", "policy_broker_name", "policy_broker_code")
        return {"$or": [{k: rx} for k in keys]}

    def _date_clause(self) -> Optional[dict]:
        rng: dict = {}
        try:
            if self.date_from:
                rng["$gte"] = datetime.fromisoformat(self.date_from).replace(tzinfo=timezone.utc)
            if self.date_to:
                rng["$lt"] = datetime.fromisoformat(self.date_to).replace(tzinfo=timezone.utc) + timedelta(days=1)
        except ValueError:
            raise HTTPException(status_code=400, detail="Dates must be YYYY-MM-DD")
        return {"$or": [{"mis_at": rng}, {"mis_at": None, "created_at": rng}]} if rng else None  # Month Extension allocation wins over upload time

    def query(self, user: User) -> dict:
        # rejected duplicates never count in MIS, stats or outstanding — shown only when filtered explicitly
        hide_dupes = None if self.status else {"status": {"$ne": "duplicate"}}
        clauses = [NOT_DELETED, hide_dupes, scope_filter(user), *self._equality_clauses(), self._search_clause(), self._date_clause()]
        clauses = [c for c in clauses if c]
        return {"$and": clauses} if clauses else {}


async def load_scoped(policy_id: str, user: User) -> dict:
    query = {"$and": [{"id": policy_id}, NOT_DELETED, scope_filter(user)]}
    doc = await db.policies.find_one(query, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="Policy not found")
    return doc


from lib.history import history  # noqa: E402,F401  (re-exported: other modules import it from here)


# ---------- duplicate check ----------
def _add_months(d: date, months: int) -> date:
    y, m = divmod(d.month - 1 + months, 12)
    y, m = d.year + y, m + 1
    days = [31, 29 if (y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)) else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
    return date(y, m, min(d.day, days))


def _parse_date(v) -> Optional[date]:
    try:
        return date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None


def _is_renewal(a, b) -> bool:
    """True when the two risk start dates are at least RENEWAL_GAP_MONTHS apart (e.g. 25-10-2025 vs 25-08-2026)."""
    da, db_ = _parse_date(a), _parse_date(b)
    if not da or not db_:
        return False
    early, late = sorted((da, db_))
    return late >= _add_months(early, RENEWAL_GAP_MONTHS)


def _dup_label(d: dict) -> str:
    created = d.get("created_at")
    when = created.strftime("%d-%m-%Y") if isinstance(created, datetime) else ""
    return f"{d.get('agent_name')} ({d.get('agent_code')}) on {when}".strip()


def _vid(v) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(v or "").upper())


def _ins(v) -> str:
    return re.sub(r"\b(THE|GENERAL|INSURANCE|COMPANY|CO|LIMITED|LTD|INDIA)\b|[^A-Z0-9 ]", " ", str(v or "").upper()).replace(" ", "")


def _real_reg(v) -> str:
    """Verified-looking registration only — generated NEW… codes and placeholders never identify a vehicle."""
    r = _vid(v)
    return "" if not r or r.startswith("NEW") or is_placeholder_reg(r) else r


def _dup_detail(d: dict) -> str:
    f = d.get("fields") or {}
    st = {"verified": "Verified in Policy MIS", "extracted": "Pending review in Policy MIS", "failed": "OCR failed — needs manual entry"}.get(d.get("status"), d.get("status") or "")
    return (f"policy {f.get('policy_number') or '—'} · {f.get('insurer') or '—'} · chassis {f.get('chassis_no') or '—'} · "
            f"{f.get('start_date') or '?'} → {f.get('end_date') or '?'} · {st} · uploaded by {d.get('uploaded_by_name') or '—'} for {_dup_label(d)} · ref {d['id'][:8]}")


async def find_duplicate(fields: dict, exclude_id: str) -> Optional[tuple[str, str]]:
    """(existing_id, reason) for a genuine duplicate among live records (verified, pending review or failed):
    1. same policy no. (+ same insurer when both are known);
    2. same vehicle — full chassis no. (primary, always for unregistered vehicles) or a real registration no. — when the engine no. does not
       contradict it, the insurer matches and the start dates are within the renewal gap (overlapping cover).
    Generated NEW… codes are never used to match a vehicle."""
    pn = (fields.get("policy_number") or "").strip()
    ch, en, reg, ins = _vid(fields.get("chassis_no")), _vid(fields.get("engine_no")), _real_reg(fields.get("vehicle_reg_no")), _ins(fields.get("insurer"))
    ch = ch if len(ch) >= 6 else ""
    ors = ([{"fields.policy_number": pn}] if pn else []) + ([{"fields.vehicle_reg_no": reg}] if reg else [])
    if ch:
        ors.append({"fields.chassis_no": {"$regex": f"{re.escape(ch[-6:])}$", "$options": "i"}})
    if not ors:
        return None
    base = {"id": {"$ne": exclude_id}, "is_deleted": {"$ne": True}, "status": {"$nin": ["duplicate", *PENDING_OCR]}, "$or": ors}
    proj = {"_id": 0, "id": 1, "status": 1, "fields.policy_number": 1, "fields.insurer": 1, "fields.vehicle_reg_no": 1, "fields.chassis_no": 1, "fields.engine_no": 1,
            "fields.start_date": 1, "fields.end_date": 1, "agent_name": 1, "agent_code": 1, "uploaded_by_name": 1, "created_at": 1}
    docs = await db.policies.find(base, proj).to_list(100)
    for d in docs:
        f = d.get("fields") or {}
        if pn and f.get("policy_number") == pn and (not ins or not _ins(f.get("insurer")) or _ins(f.get("insurer")) == ins):
            return d["id"], f"Policy no. {pn} is already in Policy MIS — {_dup_detail(d)}"
    for d in docs:
        f = d.get("fields") or {}
        och, oen, oreg = _vid(f.get("chassis_no")), _vid(f.get("engine_no")), _real_reg(f.get("vehicle_reg_no"))
        if ch and len(och) >= 6:
            same = och == ch  # both chassis known → they decide
        else:
            same = bool(reg) and oreg == reg  # no chassis on one side → only a real registration can match
        if not same or (en and oen and en != oen):  # engine no. as supporting check
            continue
        if ins and _ins(f.get("insurer")) and _ins(f.get("insurer")) != ins:
            continue  # different insurer → not a duplicate upload (the cover overlap is the insurer's concern)
        if not _is_renewal(f.get("start_date"), fields.get("start_date")):
            vid = f"chassis {f.get('chassis_no')}" if ch and och == ch else f"vehicle {reg}"
            return d["id"], (f"Same {vid} already has a policy with overlapping cover — {_dup_detail(d)}; "
                             f"a new policy for this vehicle is accepted only if its start date is {RENEWAL_GAP_MONTHS}+ months apart")
    return None


# ---------- brokers ----------
def _bnorm(s) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).strip()


async def match_broker(printed: Optional[str]) -> Optional[dict]:
    text = _bnorm(printed)
    if not text:
        return None
    for b in await db.brokers.find({"active": True}, {"_id": 0, "id": 1, "name": 1, "aliases": 1}).to_list(1000):
        if any(n and (n in text or text in n) for n in map(_bnorm, [b["name"], *b.get("aliases", [])])):
            return b
    return None


async def _resolve_broker(broker_id: Optional[str], agent_id: str) -> Optional[dict]:
    """Explicit pick at upload > the agent's default broker > (later) OCR name match."""
    if broker_id:
        b = await db.brokers.find_one({"id": broker_id}, {"_id": 0, "id": 1, "name": 1})
        if not b:
            raise HTTPException(status_code=400, detail="Broker not found")
        return b
    agent = await db.users.find_one({"id": agent_id}, {"_id": 0, "broker_id": 1})
    if agent and agent.get("broker_id"):
        return await db.brokers.find_one({"id": agent["broker_id"]}, {"_id": 0, "id": 1, "name": 1})
    return None


# ---------- OCR (durable queue: the policy record IS the queue entry) ----------
# upload → status "uploaded" (file already in storage) → worker claims it → "processing" → extracted / failed / duplicate.
# Claims carry ocr_started_at, so a claim lost in a crash or restart goes stale and is picked up again — nothing is lost.
_kick = asyncio.Event()  # wakes the worker the moment a file is queued (it also polls every few seconds)
_running: set[str] = set()  # policy ids being OCR'd by this process (never re-claimed while running)
_fresh: dict[str, bytes] = {}  # just-uploaded originals kept in memory so OCR need not download them again
_FRESH_MAX = 60
_BOOT = now_utc()  # claims older than this process start belong to a previous process


def queue_ocr() -> None:
    _kick.set()


async def _claim() -> Optional[dict]:
    now = now_utc()
    stale = now - timedelta(minutes=OCR_STALE_MINUTES)
    return await db.policies.find_one_and_update(
        {"id": {"$nin": list(_running)}, "is_deleted": {"$ne": True}, "storage_path": {"$nin": [None, ""]},
         "$or": [{"status": "uploaded"},
                 {"status": "processing", "$or": [{"ocr_started_at": {"$lt": stale}}, {"ocr_started_at": None, "updated_at": {"$lt": stale}}]}]},
        {"$set": {"status": "processing", "ocr_started_at": now, "updated_at": now}, "$inc": {"ocr_attempts": 1}},
        sort=[("created_at", 1)],
        projection={"_id": 0, "id": 1, "storage_path": 1, "file_mime": 1, "ocr_attempts": 1, "agent_id": 1},
        return_document=ReturnDocument.AFTER,
    )


async def ocr_worker() -> None:
    """Runs for the life of the process: claim → OCR, at most OCR_CONCURRENCY at once."""
    while True:
        await _ocr_slots.acquire()
        try:
            doc = await _claim()
        except Exception:
            logger.exception("OCR queue claim failed")
            doc = None
        if not doc:
            _ocr_slots.release()
            _kick.clear()
            try:
                await asyncio.wait_for(_kick.wait(), timeout=5)
            except asyncio.TimeoutError:
                pass
            continue
        _running.add(doc["id"])
        task = asyncio.create_task(_ocr_claimed(doc))
        _tasks.add(task)
        task.add_done_callback(_tasks.discard)


async def _ocr_claimed(doc: dict) -> None:
    pid, path, mime = doc["id"], doc["storage_path"], doc.get("file_mime") or "application/pdf"
    original = _fresh.pop(pid, None)
    try:
        if doc.get("ocr_attempts", 1) > OCR_MAX_ATTEMPTS:
            msg = f"OCR stopped after {OCR_MAX_ATTEMPTS} attempts — press Retry or enter the details manually"
            await db.policies.update_one({"id": pid, "status": "processing"}, {"$set": {"status": "failed", "ocr_error": msg, "updated_at": now_utc()},
                                                                               "$push": {"history": history(None, "OCR failed", msg)}})
            return
        await _run_ocr_job(pid, path, mime, original)
    finally:
        _running.discard(pid)
        _ocr_slots.release()
    if original is not None and len(original) >= COMPRESS_MIN_BYTES:  # only big fresh uploads are worth a second write
        t = asyncio.create_task(_compress_later(pid, doc["agent_id"], path, original, mime))
        _BG_TASKS.add(t)
        t.add_done_callback(_BG_TASKS.discard)


async def _run_ocr_job(policy_id: str, storage_path: str, mime: str, original: Optional[bytes]) -> None:
    update: dict = {"updated_at": now_utc()}
    try:
        data = original if original is not None else (await get_object(storage_path))[0]
        suffix = ALLOWED.get(mime, ".bin")
        with tempfile.NamedTemporaryFile(suffix=suffix) as tmp:  # OCR SDK reads from a local path
            tmp.write(data)
            tmp.flush()
            fields, confidence = await extract_policy(tmp.name, mime, f"ocr-{policy_id}")
        if fields.get("insurer"):  # an existing master company read with other case / punctuation → its master name
            fields["insurer"] = await master_name(fields["insurer"])
        fields["business_type"], bt_info = classify(fields)
        update["business_type_info"] = bt_info
        filled = sum(1 for v in fields.values() if v is not None)
        update.update(status="extracted", fields=fields, confidence=confidence, ocr_error=None, updated_at=now_utc())
        entry = history(None, "OCR extracted", f"{filled} fields captured")
        update.update(await match_policy_broker(fields.get("intermediary_name")))  # Broker Master link / verify flag
        current = await db.policies.find_one({"id": policy_id}, {"_id": 0, "broker_id": 1})
        if current and not current.get("broker_id"):  # no broker chosen → match the name printed on the policy
            b = await match_broker(fields.get("intermediary_name"))
            if b:
                update.update(broker_id=b["id"], broker_name=b["name"])
        dup = await find_duplicate(fields, policy_id)
        if dup:
            update.update(status="duplicate", duplicate_of_id=dup[0], duplicate_reason=dup[1], storage_path=None, has_file=False)
            await delete_object(storage_path)  # rejected duplicates keep only their record + status, never the PDF
            await db.policies.update_one({"id": policy_id, "status": "processing"}, {"$push": {"history": entry}})
            entry = history(None, "Rejected as duplicate", dup[1])
    except Exception as exc:  # surface any engine failure as a failed record for manual entry
        logger.exception("OCR failed for %s", policy_id)
        update.update(status="failed", ocr_error=str(exc)[:300] or "OCR failed")
        entry = history(None, "OCR failed", update["ocr_error"])
    await db.policies.update_one({"id": policy_id, "status": "processing"}, {"$set": update, "$push": {"history": entry}})
    if update.get("status") == "extracted":
        await snapshot_new(policy_id)  # permanent commission snapshot from the moment the policy is in MIS
        from lib.quote_match import auto_match_reg
        await auto_match_reg((update.get("fields") or {}).get("vehicle_reg_no"))  # quotations for this vehicle → Converted / Pending Match
    try:  # a batch partial payment waits until every policy in the batch has its premium read
        from routers.recon import allocate_pending_batches
        from routers.partner_payments import apply_upload_payment
        await apply_upload_payment(policy_id)
        await allocate_pending_batches(policy_id)
        from routers.month_ext import evaluate as month_ext_evaluate
        await month_ext_evaluate(policy_id)  # issue date read → previous-month MIS eligibility (if extension active & uploaded in window)
    except Exception:
        logger.exception("Batch payment allocation failed for %s", policy_id)


async def fix_new_vehicle_regs() -> int:
    """Idempotent: re-derive placeholder regs on stored policies and re-check duplicates raised only by the placeholder."""
    rx = {"$regex": r"^(NEW(VEHICLE|VEH|REG|REGN|REGISTRATION)?\d{0,6}|NA|NIL|NONE|TBA|TBD|APPLIED(FOR)?|AF|FORREGISTRATION|X+|0+)$"}
    fixed = 0
    async for d in db.policies.find({"fields.vehicle_reg_no": rx}, {"_id": 0, "id": 1, "fields": 1, "status": 1, "duplicate_reason": 1}):
        f = dict(d["fields"])
        old = f.get("vehicle_reg_no")
        code = new_vehicle_code(f)
        if not code or code == old:
            continue
        f["vehicle_reg_no"] = code
        upd: dict = {"fields.vehicle_reg_no": code}
        if d.get("status") == "duplicate" and str(d.get("duplicate_reason") or "").startswith(f"Vehicle {old} "):
            dup = await find_duplicate(f, d["id"])
            upd.update({"status": "duplicate", "duplicate_of_id": dup[0], "duplicate_reason": dup[1]} if dup else
                       {"status": "extracted", "duplicate_of_id": None, "duplicate_reason": None})
        await db.policies.update_one({"id": d["id"]}, {"$set": upd, "$push": {"history": history(None, "New vehicle code", f"{old} → {code}")}})
        fixed += 1
    return fixed


async def fix_rto_names() -> int:
    """Idempotent: stored RTO office names (e.g. MARTHANDAM) → RTO code (TN75) so commission rules match."""
    from models.rto import rto_code

    fixed = 0
    async for d in db.policies.find({"fields.rto": {"$nin": [None, ""], "$not": {"$regex": r"^[A-Z]{2}\d{2}$"}}}, {"_id": 0, "id": 1, "fields.rto": 1}):
        old = d["fields"]["rto"]
        code = rto_code(old)
        if code and code != old:
            await db.policies.update_one({"id": d["id"]}, {"$set": {"fields.rto": code}, "$push": {"history": history(None, "RTO code", f"{old} → {code}")}})
            fixed += 1
    return fixed


async def requeue_stuck_ocr() -> None:
    """On boot: this process runs the only OCR worker, so every 'processing' claim is from a previous process → back in the queue."""
    res = await db.policies.update_many({"status": "processing", "is_deleted": {"$ne": True}, "storage_path": {"$nin": [None, ""]},
                                         "ocr_started_at": {"$not": {"$gte": _BOOT}}},  # claims made by THIS process are live
                                        {"$set": {"status": "uploaded"}})
    if res.modified_count:
        logger.info("Re-queued OCR for %d policies", res.modified_count)
    queue_ocr()


# ---------- routes ----------
@router.get("/meta", response_model=Meta)
async def meta(_: User = Depends(current_user)):
    insurers = sorted(i for i in await db.policies.distinct("fields.insurer", NOT_DELETED) if i)
    products = [p for ps in PRODUCT_TYPES.values() for p in ps]  # Product Master names only — never raw OCR text
    custom = [d["name"] async for d in db.product_master.find({"merged_into": None, "active": True}, {"_id": 0, "name": 1}).sort("name", 1)]
    products += custom
    return Meta(branches=BRANCHES, lobs=LOBS, age_buckets=AGE_BUCKETS, cover_types=COVER_TYPES, vehicle_classes=VEHICLE_CLASSES, payment_modes=PAYMENT_MODES,
                product_categories=[*PRODUCT_CATEGORIES, *custom], insurers=insurers, products=products)


@router.post("/policies/upload", response_model=Policy)
async def upload_policy(
    file: UploadFile = File(...),
    agent_id: Optional[str] = Form(None),
    broker_id: Optional[str] = Form(None),
    payment_mode: str = Form(...),
    amount_paid: Optional[float] = Form(None),
    payment_reference: Optional[str] = Form(None),
    broker_payment_mode: Optional[str] = Form(None),
    broker_amount_paid: Optional[float] = Form(None),
    broker_payment_reference: Optional[str] = Form(None),
    cheque_number: Optional[str] = Form(None),
    cheque_date: Optional[str] = Form(None),
    cheque_bank: Optional[str] = Form(None),
    onspot_proof: Optional[UploadFile] = File(None),
    client_upload_id: Optional[str] = Form(None),
    user: User = Depends(current_user),
):
    if client_upload_id is not None and not UPLOAD_ID_RX.match(client_upload_id):
        raise HTTPException(status_code=400, detail="Invalid upload id")
    if client_upload_id:  # a retry of a file that already reached the server → same policy, never a duplicate
        prev = await db.policies.find_one({"client_upload_id": client_upload_id}, {"_id": 0})
        if prev:
            if prev.get("uploaded_by_id") != user.id:
                raise HTTPException(status_code=409, detail="This upload id belongs to another upload")
            return Policy(**prev)
    if payment_mode not in PAYMENT_MODES:
        raise HTTPException(status_code=400, detail=f"Payment mode must be one of: {', '.join(PAYMENT_MODES)}")
    partial = payment_mode == "Partial Payment"  # amount paid now is optional — balance is settled in Premium Recon
    if amount_paid is not None and amount_paid < 0:
        raise HTTPException(status_code=400, detail="Amount paid cannot be negative")
    if user.role == "agent":  # agents upload Online policies only; broker is set by admin/backoffice at review
        if payment_mode != "Online":
            raise HTTPException(status_code=400, detail="Partners can upload Online-paid policies only")
        broker_id, broker_payment_mode, broker_amount_paid, broker_payment_reference, amount_paid = None, None, None, None, None
    if broker_payment_mode is not None and broker_payment_mode not in BROKER_PAY_MODES:
        raise HTTPException(status_code=400, detail=f"Broker payment must be one of: {', '.join(BROKER_PAY_MODES)}")
    b_partial = broker_payment_mode == "Partial Payment"
    cheque = None
    if payment_mode == "Cheque":
        if not (cheque_number or "").strip():
            raise HTTPException(status_code=400, detail="Enter the cheque number for a Cheque payment")
        cheque = ChequeInfo(number=cheque_number.strip().upper(), date=(cheque_date or "").strip() or today_iso(), bank=(cheque_bank or "").strip() or None,
                            history=[ChequeEvent(to_status="Pending Clearance", by_name=user.full_name, by_role=user.role, reason="Cheque recorded at upload")])
    ext = Path(file.filename or "").suffix.lower()
    mime = file.content_type if file.content_type in ALLOWED else EXT_TO_MIME.get(ext)
    if mime not in ALLOWED:
        raise HTTPException(status_code=415, detail="Only PDF, JPG, PNG or WEBP files are supported")
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="File is empty")
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds 15 MB")

    if user.role == "agent":  # agents always upload into their own MIS
        owner = {"id": user.id, "full_name": user.full_name, "username": user.username, "branch": user.branch}
    elif not agent_id:
        raise HTTPException(status_code=400, detail="Select the partner this policy belongs to")
    else:
        allowed = {a.id: a for a in await agent_options_for(user)}
        if agent_id not in allowed:
            raise HTTPException(status_code=403, detail="Partner is outside your assigned scope")
        a = allowed[agent_id]
        owner = {"id": a.id, "full_name": a.full_name, "username": a.username, "branch": a.branch}

    proof = None
    if payment_mode == NET_OF_COMMISSION:  # on-spot cases need bank proof for admin recon
        proof = await read_proof(onspot_proof)
        if not (payment_reference or "").strip() and not proof:
            raise HTTPException(status_code=400, detail="On-Spot cases need the UTR / receipt no. or a payment screenshot")
    check_broker_allowed(user, broker_id)
    broker = await _resolve_broker(broker_id, owner["id"])
    if broker_id and broker and not broker_payment_mode:
        raise HTTPException(status_code=400, detail="Select how the premium was paid to the broker")
    stored_data, stored_mime = data, mime  # stored as-is; files ≥ 1 MB are shrunk in the background after OCR
    policy = Policy(
        status="uploaded",
        client_upload_id=client_upload_id or None,
        file_name=file.filename or f"document{ALLOWED[mime]}",
        file_mime=stored_mime,
        file_size=len(stored_data),
        original_size=len(data),
        has_file=True,
        agent_id=owner["id"],
        broker_id=broker["id"] if broker else None,
        broker_name=broker["name"] if broker else None,
        agent_name=owner["full_name"],
        agent_code=owner["username"].upper(),
        branch=owner["branch"],
        uploaded_by_id=user.id,
        uploaded_by_name=user.full_name,
        history=[HistoryEntry(**history(user, "Uploaded", f"{file.filename} · {payment_mode}" + (f" · broker: {broker_payment_mode}" if broker and broker_payment_mode else "")))],
        broker_payment_mode=broker_payment_mode if broker else None,
        broker_payments=(
            [PaymentEntry(amount=round(broker_amount_paid, 2), reference=broker_payment_reference or None, paid_on=today_iso(), recorded_by_name=user.full_name)]
            if broker and b_partial and broker_amount_paid
            else []
        ),
        payment_mode=payment_mode,
        onspot_reference=(payment_reference or "").strip().upper() or None if payment_mode == NET_OF_COMMISSION else None,
        onspot_status="pending" if payment_mode == NET_OF_COMMISSION else None,
        cheque=cheque,
        # On-Spot: the amount the partner actually deposited is a structured deposit (never only free text) → ledger once the premium is read
        onspot_deposits=([PaymentEntry(amount=round(amount_paid, 2), reference=(payment_reference or "").strip().upper() or None, paid_on=today_iso(), recorded_by_name=user.full_name)]
                         if payment_mode == NET_OF_COMMISSION and amount_paid is not None else []),
        has_onspot_proof=bool(proof),
        # held until OCR reads the premium — applied then, or sent for admin approval if it is above the premium
        upload_payment=(
            UploadPayment(amount=round(amount_paid, 2), reference=payment_reference or None, paid_on=today_iso(), recorded_by_name=user.full_name)
            if partial and amount_paid
            else None
        ),
    )
    try:
        stored = await put_object(object_path(owner["id"], policy.id, ALLOWED[stored_mime]), stored_data, stored_mime)
    except Exception as exc:
        logger.exception("Object storage upload failed")
        if is_throttled(exc):
            raise HTTPException(status_code=503, detail="Document storage is busy — please retry in a few seconds", headers={"Retry-After": "5"})
        raise HTTPException(status_code=502, detail="Could not store the document. Please retry.")
    extra = {}
    if proof:
        extra["onspot_proof_path"] = await store_proof(owner["id"], policy.id, proof)
    doc = {**policy.to_doc(), "storage_path": stored["path"], "is_deleted": False, **extra}
    if not client_upload_id:
        doc.pop("client_upload_id", None)  # unique index covers only records that have an id
    try:
        await db.policies.insert_one(doc)
    except DuplicateKeyError:  # the same file id raced in on two requests → keep the first, drop this copy
        await delete_object(stored["path"])
        prev = await db.policies.find_one({"client_upload_id": client_upload_id}, {"_id": 0})
        if not prev:
            raise HTTPException(status_code=409, detail="Upload conflict — please retry")
        return Policy(**prev)
    # file + record are durable now; OCR runs from the queue (a crash before or during OCR never loses the upload)
    if len(_fresh) < _FRESH_MAX:
        _fresh[policy.id] = data
    queue_ocr()
    return policy


_BG_TASKS: set = set()


async def recover_stuck_ocr(minutes: int = 10) -> int:
    """Kept for the startup hook: the queue worker now re-claims stale 'processing' records itself — just wake it."""
    queue_ocr()
    return 0


async def _compress_later(policy_id: str, owner_id: str, path: str, data: bytes, mime: str) -> None:
    """Shrink the stored file after upload (one at a time) and swap it in if smaller."""
    try:
        out, out_mime = await asyncio.to_thread(compress_document, data, mime)
        if len(out) >= len(data) * 0.95:
            return
        new_path = path if out_mime == mime else object_path(owner_id, policy_id, ALLOWED[out_mime])
        stored = await put_object(new_path, out, out_mime)
        res = await db.policies.update_one({"id": policy_id, "status": {"$ne": "duplicate"}}, {"$set": {"storage_path": stored["path"], "file_mime": out_mime, "file_size": len(out)}})
        if not res.modified_count:  # rejected as duplicate meanwhile → do not keep the compressed copy either
            await delete_object(stored["path"])
    except Exception:
        logger.exception("Background compression failed for %s — original kept", policy_id)


@router.get("/policies", response_model=List[Policy])
async def list_policies(
    filters: PolicyFilters = Depends(), outstanding_only: bool = False, user: User = Depends(current_user),
    limit: Optional[int] = Query(None, ge=1, le=1000),  # newest N only (dashboard card)
    with_commission: bool = True,  # False when only the rows / count are needed (no commission work)
):
    docs = await db.policies.find(filters.query(user), {"_id": 0, "history": 0}).sort("created_at", -1).to_list(limit or 1000)
    comm = await commissions_for(docs) if user.role == "admin" and with_commission else {}
    policies = [Policy(**d, commission=comm.get(d["id"])) for d in docs]
    return [p for p in policies if (p.outstanding or 0) > 0] if outstanding_only else policies


_PAGE_SORT = {"uploaded": "created_at", "risk-start": "fields.start_date", "agent": "agent_name", "net-premium": "fields.net_premium",
              "od-premium": "fields.od_premium", "tp-premium": "fields.tp_premium", "total-premium": "fields.gross_premium"}


@router.get("/policies/page", response_model=PolicyPage)
async def list_policies_page(
    filters: PolicyFilters = Depends(), user: User = Depends(current_user),
    page: int = Query(1, ge=1), page_size: int = 20,  # 20 / 50 / 100, 0 = All
    sort: Optional[str] = None, dir: Literal["asc", "desc"] = "desc",  # sort column id (see _PAGE_SORT); default newest upload first
):
    """Policy MIS registry: only the current page's rows (newest first); count and premium total over every match."""
    if page_size not in (0, 20, 50, 100):
        raise HTTPException(status_code=422, detail="page_size must be 20, 50, 100 or 0 (All)")
    if sort and sort not in _PAGE_SORT:
        raise HTTPException(status_code=422, detail="Unknown sort column")
    q = filters.query(user)
    total = await db.policies.count_documents(q)
    agg = await db.policies.aggregate([{"$match": {"$and": [q, {"cancellation": None}]}}, {"$group": {"_id": None, "s": {"$sum": {"$ifNull": ["$fields.gross_premium", 0]}}}}]).to_list(1)
    pages = max(1, -(-total // page_size)) if page_size else 1
    page = min(page, pages)
    d = 1 if dir == "asc" else -1
    order = [(_PAGE_SORT[sort], d), ("created_at", -1), ("id", -1)] if sort else [("created_at", d), ("id", d)]
    cur = db.policies.find(q, {"_id": 0, "history": 0}).sort(order)
    docs = await (cur.skip((page - 1) * page_size).limit(page_size) if page_size else cur).to_list(None)
    comm = await commissions_for(docs) if user.role == "admin" else {}
    return PolicyPage(items=[Policy(**d, commission=comm.get(d["id"])) for d in docs], total=total,
                      total_premium=round(agg[0]["s"] if agg else 0, 2), page=page, page_size=page_size, pages=pages)


@router.get("/policies/statuses")
async def policy_statuses(ids: str = "", user: User = Depends(current_user)) -> List[dict]:
    """Light poll while uploads are being read: id + status of the given policies (comma separated, max 200)."""
    wanted = [i for i in ids.split(",") if i][:200]
    if not wanted:
        return []
    q = {"$and": [{"id": {"$in": wanted}}, NOT_DELETED, scope_filter(user)]}
    return await db.policies.find(q, {"_id": 0, "id": 1, "status": 1}).to_list(len(wanted))


@router.get("/policies/{id}", response_model=Policy)
async def get_policy(id: str, user: User = Depends(current_user)):
    return Policy(**await load_scoped(id, user))


@router.get("/policies/{id}/file")
async def get_policy_file(id: str, download: bool = False, user: User = Depends(current_user)):
    doc = await load_scoped(id, user)
    path = doc.get("storage_path")
    if not path:
        raise HTTPException(status_code=404, detail="No source document for this policy")
    try:
        data, content_type = await get_object(path)
    except Exception as exc:
        logger.exception("Object storage download failed")
        if is_throttled(exc):
            raise HTTPException(status_code=503, detail="Document storage is busy — try again in a few seconds", headers={"Retry-After": "5"})
        raise HTTPException(status_code=502, detail="Could not load the document from storage")
    mime = doc.get("file_mime") or content_type
    stem = Path(doc.get("file_name") or "policy").stem
    label = (doc.get("fields") or {}).get("policy_number") or stem
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", str(label)) + ALLOWED.get(mime, Path(doc.get("file_name") or "").suffix)
    return Response(
        content=data,
        media_type=mime,
        headers={"Content-Disposition": f'{"attachment" if download else "inline"}; filename="{safe}"', "Cache-Control": "private, max-age=300"},
    )


@router.patch("/policies/{id}", response_model=Policy)
async def update_policy(id: str, body: PolicyUpdate, user: User = Depends(current_user)):
    doc = await load_scoped(id, user)
    if doc["status"] in PENDING_OCR:
        raise HTTPException(status_code=409, detail="OCR is still running for this document")
    if user.role == "agent":
        raise HTTPException(status_code=403, detail="Only Back Office / Admin can review or correct policies. Raise a flag to request a correction.")
    old = PolicyFields(**doc.get("fields", {})).model_dump()
    new = derive_fields(body.fields.model_dump())
    changed = [k for k in new if k not in DERIVED_FIELDS and new[k] != old.get(k)]
    dup = await find_duplicate(new, id)
    if dup and doc["status"] != "duplicate":
        raise HTTPException(status_code=409, detail=f"Duplicate — {dup[1]}")
    bt_set: dict = {}
    bt_note = ""
    if "business_type" in changed:  # reviewer chose the type → manual, kept until a reviewer changes it again
        bt_set = {"business_type_info": manual_info(new.get("business_type"), user.full_name)}
    elif any(k in changed for k in CLASSIFY_INPUTS) and (doc.get("business_type_info") or {}).get("source") != "manual":
        bt, info = classify({**new, "business_type": None if (doc.get("business_type_info") or {}).get("source") == "rule" else new.get("business_type")})
        if info and bt != new.get("business_type"):
            bt_note = f" · Business type {new.get('business_type') or 'blank'} → {bt or 'review required'} ({info['reason']})"
        new["business_type"] = bt if info else new.get("business_type")
        bt_set = {"business_type_info": info} if info else {}
    status = "extracted" if doc["status"] in ("failed", "duplicate") and not dup else doc["status"]
    note = (body.note + " · " if body.note else "") + (f"Changed: {', '.join(changed)}" if changed else "No field changes")
    dup_set = {"duplicate_reason": dup[1], "duplicate_of_id": dup[0]} if dup else {"duplicate_reason": None, "duplicate_of_id": None}
    await db.policies.update_one(
        {"id": id},
        {"$set": {"fields": new, "status": status, "updated_at": now_utc(), **dup_set, **bt_set}, "$push": {"history": history(user, "Corrected", note + bt_note)}},
    )
    if changed:
        await refresh_after_correction([id], user, ", ".join(changed[:5]))
    from lib.quote_match import auto_match_reg
    for r in {(doc.get("fields") or {}).get("vehicle_reg_no"), new.get("vehicle_reg_no")}:
        await auto_match_reg(r)  # corrected reg / insurer / product → re-match the quotations
    from routers.partner_payments import apply_upload_payment
    from routers.month_ext import evaluate as month_ext_evaluate
    await month_ext_evaluate(id)  # corrected issue date → re-check Month Extension eligibility (decided ones untouched)
    await apply_upload_payment(id)  # premium typed / corrected by hand → the payment held from upload can now be checked
    return Policy(**await load_scoped(id, user))


@router.post("/policies/{id}/verify", response_model=Policy)
async def verify_policy(id: str, body: VerifyIn, user: User = Depends(reviewers)):
    doc = await load_scoped(id, user)
    if doc["status"] in PENDING_OCR:
        raise HTTPException(status_code=409, detail="OCR is still running for this document")
    f = doc.get("fields", {})
    if doc.get("payment_mode") == "Cheque" and not (doc.get("cheque") or {}).get("number"):
        raise HTTPException(status_code=400, detail="Enter the cheque number (Cheque payment) before verification")
    if doc.get("cancellation"):
        raise HTTPException(status_code=409, detail="Policy is cancelled (cheque bounced) — it cannot be verified")
    if not f.get("policy_number") or not f.get("gross_premium"):
        raise HTTPException(status_code=400, detail="Policy number and gross premium are required before verification")
    if not doc.get("broker_id") and await db.brokers.count_documents({"active": {"$ne": False}}):
        raise HTTPException(status_code=400, detail="Select the broker before approving")
    bti = doc.get("business_type_info") or {}
    if bti.get("status") == REVIEW_REQUIRED and not f.get("business_type"):
        raise HTTPException(status_code=400, detail=f"Business type needs review — {bti.get('reason')}. Select it before approving")
    dup = await find_duplicate(f, id)
    if dup or doc["status"] == "duplicate":
        raise HTTPException(status_code=409, detail=f"Duplicate — {dup[1] if dup else doc.get('duplicate_reason')}")
    now = now_utc()
    await db.policies.update_one(
        {"id": id},
        {
            "$set": {"status": "verified", "verified_by_name": user.full_name, "verified_at": now, "flag_reason": None, "updated_at": now},
            "$push": {"history": history(user, "Verified", body.note)},
        },
    )
    fresh = await load_scoped(id, user)
    await commissions_for([fresh])  # freeze commission at verification (later rule edits do not change it)
    from lib.commission_offset import sweep_agent
    await sweep_agent(fresh.get("agent_id"), user.full_name, f"policy {f.get('policy_number')} verified")  # real-time commission offset
    return Policy(**await load_scoped(id, user))


@router.post("/policies/{id}/flag", response_model=Policy)
async def flag_policy(id: str, body: FlagIn, user: User = Depends(current_user)):
    doc = await load_scoped(id, user)
    if doc["status"] in PENDING_OCR:
        raise HTTPException(status_code=409, detail="OCR is still running for this document")
    await db.policies.update_one(
        {"id": id},
        {"$set": {"status": "flagged", "flag_reason": body.reason, "updated_at": now_utc()},
         "$push": {"history": history(user, "Flagged", body.reason)}},
    )
    return Policy(**await load_scoped(id, user))


@router.post("/policies/{id}/reextract", response_model=Policy)
async def reextract_policy(id: str, user: User = Depends(current_user)):
    doc = await load_scoped(id, user)
    if doc["status"] == "failed" and user.role != "admin":  # OCR-failed records are reprocessed by Admin only
        raise HTTPException(status_code=403, detail="Only Admin can reprocess an OCR-failed policy")
    if user.role == "agent":
        raise HTTPException(status_code=403, detail="Only Back Office / Admin can re-run OCR on this policy")
    if doc["status"] == "duplicate":
        raise HTTPException(status_code=409, detail="Rejected duplicates keep no document")
    path = doc.get("storage_path")
    if not path:
        raise HTTPException(status_code=400, detail="No source document to re-extract")
    await db.policies.update_one(
        {"id": id},
        {"$set": {"status": "uploaded", "ocr_error": None, "ocr_attempts": 0, "updated_at": now_utc()}, "$push": {"history": history(user, "Re-extraction requested")}},
    )
    queue_ocr()  # same stored file, same record — back in the OCR queue
    return Policy(**await load_scoped(id, user))


@router.delete("/policies/{id}")
async def delete_policy(id: str, user: User = Depends(require_roles("admin"))):
    await load_scoped(id, user)
    # storage has no delete API — soft-delete the record; the object stays orphaned but unreachable
    doc = await db.policies.find_one({"id": id}, {"_id": 0, "agent_id": 1})
    await db.policies.update_one(
        {"id": id}, {"$set": {"is_deleted": True, "updated_at": now_utc()}, "$push": {"history": history(user, "Deleted")}}
    )
    from lib.commission_offset import on_policy_removed
    await on_policy_removed(id, (doc or {}).get("agent_id"), user.full_name)
    return {"ok": True}


@router.post("/policies/reassign-agent", response_model=ReassignResult)
async def reassign_agent(body: ReassignAgentIn, user: User = Depends(reviewers)):
    """Correct the agent a policy belongs to (bulk). MIS + outstanding follow the new agent automatically."""
    allowed = {a.id: a for a in await agent_options_for(user)}
    a = allowed.get(body.agent_id)
    if not a:
        raise HTTPException(status_code=403, detail="Partner is outside your assigned scope")
    code = a.username.upper()
    updated = 0
    for pid in dict.fromkeys(body.policy_ids):
        doc = await load_scoped(pid, user)
        if doc.get("agent_id") == a.id:
            continue
        note = f"{doc.get('agent_name')} ({doc.get('agent_code')}) → {a.full_name} ({code})"
        await db.policies.update_one(
            {"id": pid},
            {"$set": {"agent_id": a.id, "agent_name": a.full_name, "agent_code": code, "branch": a.branch, "updated_at": now_utc()},
             "$push": {"history": history(user, "Partner changed", note)}},
        )
        updated += 1
        await refresh_after_correction([pid], user, "partner changed")
    return ReassignResult(updated=updated, agent_name=a.full_name, agent_code=code)


@router.post("/policies/set-broker", response_model=ReassignResult)
async def bulk_set_broker(body: BulkBrokerIn, user: User = Depends(reviewers)):
    check_broker_allowed(user, body.broker_id)
    b = await db.brokers.find_one({"id": body.broker_id}, {"_id": 0, "id": 1, "name": 1}) if body.broker_id else None
    if body.broker_id and not b:
        raise HTTPException(status_code=404, detail="Broker not found")
    updated = 0
    for pid in dict.fromkeys(body.policy_ids):
        doc = await load_scoped(pid, user)
        if doc.get("broker_id") == (b["id"] if b else None):
            continue
        await db.policies.update_one(
            {"id": pid},
            {"$set": {"broker_id": b["id"] if b else None, "broker_name": b["name"] if b else None, "updated_at": now_utc()},
             "$push": {"history": history(user, "Broker changed", f"{doc.get('broker_name') or 'None'} → {b['name'] if b else 'None'}")}},
        )
        updated += 1
        await refresh_after_correction([pid], user, "broker changed")
    return ReassignResult(updated=updated, agent_name=b["name"] if b else "No broker", agent_code="")


@router.put("/policies/{id}/broker", response_model=Policy)
async def set_broker(id: str, body: BrokerSetIn, user: User = Depends(reviewers)):
    check_broker_allowed(user, body.broker_id)
    doc = await load_scoped(id, user)
    b = await db.brokers.find_one({"id": body.broker_id}, {"_id": 0, "id": 1, "name": 1}) if body.broker_id else None
    if body.broker_id and not b:
        raise HTTPException(status_code=404, detail="Broker not found")
    await db.policies.update_one(
        {"id": id},
        {"$set": {"broker_id": b["id"] if b else None, "broker_name": b["name"] if b else None, "updated_at": now_utc()},
         "$push": {"history": history(user, "Broker changed", f"{doc.get('broker_name') or 'None'} → {b['name'] if b else 'None'}")}},
    )
    if doc.get("broker_id") != (b["id"] if b else None):
        await refresh_after_correction([id], user, "broker changed")
    return Policy(**await load_scoped(id, user))


@router.put("/policies/{id}/payment-mode", response_model=Policy)
async def set_payment_mode(id: str, body: PaymentModeIn, user: User = Depends(reviewers)):
    doc = await load_scoped(id, user)
    if doc.get("payment_mode") == body.payment_mode:
        return Policy(**doc)
    await db.policies.update_one(
        {"id": id},
        {"$set": {"payment_mode": body.payment_mode, "updated_at": now_utc(),
                  **({"onspot_status": doc.get("onspot_status") or "pending"} if body.payment_mode == NET_OF_COMMISSION else {})},
         "$push": {"history": history(user, "Payment mode changed", f"{doc.get('payment_mode') or 'Not set'} → {body.payment_mode}")}},
    )
    if doc.get("onspot_deposits"):  # leaving / re-entering On-Spot changes the partner's excess position
        from lib.onspot_ledger import refresh_agent
        await refresh_agent(doc["agent_id"])
    return Policy(**await load_scoped(id, user))


@router.put("/policies/{id}/broker-payment-mode", response_model=Policy)
async def set_broker_payment_mode(id: str, body: BrokerPayModeIn, user: User = Depends(reviewers)):
    doc = await load_scoped(id, user)
    if not doc.get("broker_id"):
        raise HTTPException(status_code=400, detail="Set the broker first")
    old = doc.get("broker_payment_mode")
    if old == body.broker_payment_mode:
        return Policy(**doc)
    await db.policies.update_one(
        {"id": id},
        {"$set": {"broker_payment_mode": body.broker_payment_mode, "updated_at": now_utc()},
         "$push": {"history": history(user, "Broker payment changed", f"{old or 'Not set'} → {body.broker_payment_mode}")}},
    )
    return Policy(**await load_scoped(id, user))


@router.post("/policies/{id}/broker-payments", response_model=Policy)
async def record_broker_payment(id: str, body: PaymentIn, user: User = Depends(reviewers)):
    """Single-case payment to the broker (multi-case lump sums go through Premium Recon)."""
    policy = Policy(**await load_scoped(id, user))
    if policy.broker_outstanding is None:
        raise HTTPException(status_code=400, detail="Broker or total premium not set yet")
    if body.amount > policy.broker_outstanding + 0.5:
        raise HTTPException(status_code=400, detail=f"Amount exceeds the broker outstanding of {policy.broker_outstanding:,.2f}")
    entry = PaymentEntry(amount=round(body.amount, 2), reference=body.reference or None, paid_on=body.paid_on or today_iso(), recorded_by_name=user.full_name)
    await db.policies.update_one(
        {"id": id},
        {"$push": {"broker_payments": entry.model_dump(), "history": history(user, "Premium paid to broker", f"₹{entry.amount:,.2f}" + (f" · {entry.reference}" if entry.reference else ""))},
         "$set": {"updated_at": now_utc()}},
    )
    return Policy(**await load_scoped(id, user))


@router.post("/policies/{id}/payments", response_model=Policy)
async def record_payment(id: str, body: PaymentIn, user: User = Depends(reviewers)):
    policy = Policy(**await load_scoped(id, user))
    if policy.payment_mode not in OUTSTANDING_MODES:
        raise HTTPException(status_code=400, detail="Payments can only be recorded on Cash or Partial Payment policies")
    if policy.outstanding is None:
        raise HTTPException(status_code=400, detail="Total premium is not captured yet — save it before recording payments")
    if body.amount > policy.outstanding + 0.5:
        raise HTTPException(status_code=400, detail=f"Amount exceeds the outstanding balance of {policy.outstanding:,.2f}")
    entry = PaymentEntry(amount=round(body.amount, 2), reference=body.reference or None, paid_on=body.paid_on or today_iso(), recorded_by_name=user.full_name)
    await db.policies.update_one(
        {"id": id},
        {"$push": {"payments": entry.model_dump(), "history": history(user, "Payment recorded", f"₹{entry.amount:,.2f}" + (f" · {entry.reference}" if entry.reference else ""))},
         "$set": {"updated_at": now_utc()}},
    )
    return Policy(**await load_scoped(id, user))


@router.delete("/policies/{id}/payments/{entry_id}", response_model=Policy)
async def delete_payment(id: str, entry_id: str, user: User = Depends(require_roles("admin"))):
    await load_scoped(id, user)
    res = await db.policies.update_one(
        {"id": id, "payments.id": entry_id},
        {"$pull": {"payments": {"id": entry_id}}, "$push": {"history": history(user, "Payment removed")}, "$set": {"updated_at": now_utc()}},
    )
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Payment entry not found")
    from lib.commission_offset import reverse_offset, sweep_agent
    d = await load_scoped(id, user)
    async for o in db.commission_offsets.find({"status": "active", "allocations.policy_id": id}, {"_id": 0, "id": 1}):
        if not any(e.get("settlement_id") == o["id"] for e in d.get("payments") or []):  # an offset entry was removed → reverse the whole offset
            await reverse_offset(o["id"], user.full_name, "offset payment entry removed")
    await sweep_agent(d.get("agent_id"), user.full_name, "payment removed")
    return Policy(**await load_scoped(id, user))


@router.get("/outstanding", response_model=List[AgentOutstanding])
async def agent_outstanding(filters: PolicyFilters = Depends(), user: User = Depends(current_user)):
    query = filters.query(user)
    modes = {"payment_mode": {"$in": OUTSTANDING_MODES}}
    query = {"$and": [query, modes]} if query else modes
    docs = await db.policies.find(query, {"_id": 0, "history": 0}).to_list(20000)
    agg: dict = {}
    for p in (Policy(**d) for d in docs):
        a = agg.setdefault(p.agent_id, AgentOutstanding(agent_id=p.agent_id, agent_name=p.agent_name, agent_code=p.agent_code, branch=p.branch, policies=0, total_premium=0, paid=0, outstanding=0))
        a.policies += 1
        a.total_premium = round(a.total_premium + (p.fields.gross_premium or 0), 2)
        a.paid = round(a.paid + (p.amount_paid or 0), 2)
        a.outstanding = round(a.outstanding + (p.outstanding or 0), 2)
        off = round(sum(e.amount for e in p.payments if (e.reference or "").startswith("Commission offset")), 2)
        a.commission_offset = round(a.commission_offset + off, 2)
        a.gross_outstanding = round(a.gross_outstanding + (p.outstanding or 0) + off, 2)
    # On-Spot cases with recorded deposits: shortfall adds to the outstanding, overpayment shows as Excess (never negative)
    from lib.onspot_ledger import agent_ledgers, tracked_agents
    for agent_id in await tracked_agents(query_base := filters.query(user)):
        docs, led = await agent_ledgers(agent_id)
        visible = {d["id"] for d in await db.policies.find({"$and": [query_base, {"agent_id": agent_id}]} if query_base else {"agent_id": agent_id}, {"_id": 0, "id": 1}).to_list(20000)}
        for d in docs:
            l = led.get(d["id"])
            if not l or d["id"] not in visible or (l.outstanding <= 0 and l.excess_balance <= 0):
                continue
            a = agg.setdefault(agent_id, AgentOutstanding(agent_id=agent_id, agent_name=d["agent_name"], agent_code=d["agent_code"], branch=d.get("branch"), policies=0, total_premium=0, paid=0, outstanding=0))
            a.outstanding = round(a.outstanding + l.outstanding, 2)
            a.gross_outstanding = round(a.gross_outstanding + l.outstanding, 2)
            a.excess = round(a.excess + l.excess_balance, 2)
            a.policies += 1 if l.outstanding > 0 else 0
    return sorted(agg.values(), key=lambda a: a.outstanding, reverse=True)


STATS_PROJECTION = {"_id": 0, "status": 1, "fields": 1, "agent_name": 1, "payment_mode": 1, "payments": 1, "cancellation": 1}


@router.get("/stats", response_model=Stats)
async def stats(filters: PolicyFilters = Depends(), user: User = Depends(current_user)):
    docs = await db.policies.find(filters.query(user), STATS_PROJECTION).to_list(20000)
    return aggregate_stats(docs)


def aggregate_stats(docs: list) -> Stats:
    """Dashboard totals for a list of policy docs (same figures /stats has always returned)."""
    counts: dict = defaultdict(int)
    groups: dict = {k: defaultdict(lambda: [0, 0.0]) for k in ("lob", "insurer", "agent", "age", "product")}
    gross = net = owed = 0.0
    for d in docs:
        if d.get("cancellation"):  # Cancelled – Cheque Bounced: no business, never in totals or charts
            continue
        counts[d["status"]] += 1
        f = d.get("fields") or {}
        g = float(f.get("gross_premium") or 0)
        n_p = float(f.get("net_premium") or 0)  # dashboard charts are on net premium
        owed += payment_totals(d.get("payment_mode"), d.get("payments") or [], f.get("gross_premium"))[1] or 0
        gross += g
        net += n_p
        for key, label in (("lob", f.get("lob")), ("insurer", f.get("insurer")), ("agent", d.get("agent_name")), ("product", f.get("product_category"))):
            bucket = groups[key][label or "Unclassified"]
            bucket[0] += 1
            bucket[1] += n_p
        if f.get("vehicle_age_bucket"):
            groups["age"][f["vehicle_age_bucket"]][0] += 1
            groups["age"][f["vehicle_age_bucket"]][1] += n_p

    def top(key: str, n: Optional[int]) -> List[GroupStat]:
        items = sorted(groups[key].items(), key=lambda kv: kv[1][1], reverse=True)[:n]
        return [GroupStat(label=k, count=v[0], premium=round(v[1], 2)) for k, v in items]

    return Stats(
        total=sum(1 for d in docs if not d.get("cancellation")),
        processing=counts["processing"] + counts["uploaded"],
        extracted=counts["extracted"],
        flagged=counts["flagged"],
        verified=counts["verified"],
        failed=counts["failed"],
        gross_premium=round(gross, 2),
        net_premium=round(net, 2),
        by_lob=top("lob", 8),
        by_insurer=top("insurer", None),
        by_product=top("product", None),
        by_agent=top("agent", None),  # every agent (low net premium highlighted on the dashboard)
        outstanding=round(owed, 2),
        by_age=[GroupStat(label=b, count=groups["age"][b][0], premium=round(groups["age"][b][1], 2)) for b in AGE_BUCKETS],
    )


# ---------- re-compress already stored files (admin) ----------
@router.post("/usage/recompress", response_model=RecompressResult)
async def recompress_files(limit: int = 5, user: User = Depends(require_roles("admin"))):
    """Shrink up to `limit` stored files above the target size. Files that cannot get smaller are marked so they are not retried."""
    q = {"has_file": True, "is_deleted": {"$ne": True}, "file_size": {"$gt": TARGET_BYTES}, "storage_path": {"$ne": None}, "recompressed": {"$ne": True}}
    docs = await db.policies.find(q, {"_id": 0, "id": 1, "agent_id": 1, "storage_path": 1, "file_mime": 1, "file_size": 1}).to_list(max(1, min(limit, 50)))
    done, saved = 0, 0
    for d in docs:
        upd: dict = {"recompressed": True}
        try:
            data, _ = await get_object(d["storage_path"])
            mime = d.get("file_mime") or "application/pdf"
            out, out_mime = await asyncio.to_thread(compress_document, data, mime)
            if len(out) < len(data) * 0.95:
                path = d["storage_path"] if out_mime == mime else object_path(d["agent_id"], d["id"], ALLOWED[out_mime])
                stored = await put_object(path, out, out_mime)
                upd.update(storage_path=stored["path"], file_mime=out_mime, file_size=len(out))
                saved += len(data) - len(out)
                done += 1
        except Exception:
            logger.exception("Re-compress failed for %s", d["id"])
        await db.policies.update_one({"id": d["id"]}, {"$set": upd})
    remaining = await db.policies.count_documents(q)
    return RecompressResult(checked=len(docs), compressed=done, saved_bytes=saved, remaining=remaining)


# ---------- storage & OCR usage (admin) ----------
OCR_COST_PER_POLICY_INR = float(os.environ.get("OCR_COST_PER_POLICY_INR") or 0.85)  # est. Gemini Flash tokens per document


def _ocr_events(doc: dict) -> list:
    return [h for h in doc.get("history") or [] if h.get("by_role") == "system" and h.get("action") in ("OCR extracted", "OCR failed")]


@router.get("/usage", response_model=Usage)
async def usage(user: User = Depends(require_roles("admin"))):
    docs = await db.policies.find(
        {"seeded": {"$ne": True}, "has_file": True},
        {"_id": 0, "branch": 1, "agent_name": 1, "agent_code": 1, "file_size": 1, "original_size": 1, "created_at": 1, "history": 1},
    ).to_list(100000)
    month_key = today_iso()[:7]
    groups: dict = {"branch": {}, "agent": {}}
    months: dict = defaultdict(lambda: [0, 0])  # ocr_runs, files
    tot = {"stored": 0, "orig": 0, "small": 0, "runs": 0, "ok": 0, "fail": 0, "month": 0}
    for d in docs:
        stored = int(d.get("file_size") or 0)
        orig = int(d.get("original_size") or stored)
        events = _ocr_events(d)
        tot["stored"] += stored
        tot["orig"] += orig
        tot["small"] += 1 if 0 < stored <= TARGET_BYTES else 0
        tot["ok"] += sum(1 for e in events if e["action"] == "OCR extracted")
        tot["runs"] += len(events)
        if isinstance(d.get("created_at"), datetime):
            months[d["created_at"].strftime("%Y-%m")][1] += 1
        for e in events:
            m = e["at"].strftime("%Y-%m") if isinstance(e.get("at"), datetime) else month_key
            months[m][0] += 1
            tot["month"] += 1 if m == month_key else 0
        for key, label in (("branch", d.get("branch") or "Unassigned"), ("agent", f'{d.get("agent_name")} ({d.get("agent_code")})')):
            g = groups[key].setdefault(label, [0, 0, 0, 0])
            g[0] += 1
            g[1] += stored
            g[2] += orig
            g[3] += len(events)
    tot["fail"] = tot["runs"] - tot["ok"]
    cost = lambda runs: round(runs * OCR_COST_PER_POLICY_INR, 2)  # noqa: E731

    def group_list(key: str) -> List[UsageGroup]:
        items = sorted(groups[key].items(), key=lambda kv: kv[1][0], reverse=True)
        return [UsageGroup(label=k, files=v[0], stored_bytes=v[1], original_bytes=v[2], ocr_runs=v[3], est_cost_inr=cost(v[3])) for k, v in items]

    return Usage(
        total_files=len(docs),
        stored_bytes=tot["stored"],
        original_bytes=tot["orig"],
        avg_file_bytes=tot["stored"] // len(docs) if docs else 0,
        under_target_files=tot["small"],
        target_bytes=TARGET_BYTES,
        ocr_runs=tot["runs"],
        ocr_success=tot["ok"],
        ocr_failed=tot["fail"],
        ocr_runs_this_month=tot["month"],
        est_cost_per_policy_inr=OCR_COST_PER_POLICY_INR,
        est_cost_total_inr=cost(tot["runs"]),
        est_cost_this_month_inr=cost(tot["month"]),
        model_name=MODEL_NAME,
        by_month=[UsageMonth(month=m, ocr_runs=v[0], files=v[1], est_cost_inr=cost(v[0])) for m, v in sorted(months.items())[-12:]],
        by_branch=group_list("branch"),
        by_agent=group_list("agent"),
    )


# ---------- MIS export ----------
# Column order from the business "MIS order.xlsx": policy details, payment block, then review/audit columns
MIS_COLUMNS = [
    ("Partner Name", "agent_name"), ("Broker /Partner/POS Name", "x.policy_broker"), ("Insurer", "f.insurer"), ("LOB", "f.lob"),
    ("Risk Start Date", "f.start_date"), ("Customer Name", "f.insured_name"), ("Policy No", "f.policy_number"),
    ("Registration No", "f.vehicle_reg_no"), ("Year of Mfg", "f.mfg_year"), ("Product", "f.product_name"), ("Policy Type", "x.policy_type"), ("Business Type", "f.business_type"),
    ("Make", "f.make"), ("Model", "f.model"), ("Two Wheeler Segment", "f.tw_segment"), ("IDV /Sum Insured", "x.idv_si"), ("OD Premium (incl. Add-ons)", "f.od_premium"),
    ("Add-on Premium", "f.addon_premium"), ("TP Premium (Liability)", "f.tp_premium"), ("NCB %", "f.ncb_percent"), ("Net Premium", "f.net_premium"), ("GST", "f.gst"), ("Total Premium", "f.gross_premium"),
    ("GVW (kg)", "f.gvw"), ("CC", "f.cc"), ("Seating Capacity", "f.seating_capacity"),
    ("Year of Mfg", "f.mfg_year"), ("RTO", "f.rto"), ("Vehicle Age (Yrs)", "f.vehicle_age_years"), ("Vehicle Age Band", "f.vehicle_age_bucket"),
    ("Partner Premium Paid By Cash /Online/Cheque/Partial Payment", "payment_mode"),
    ("Amount Paid", "x.amount_paid"), ("Partner Outstanding Premium", "x.outstanding"), ("Partner Payment Details", "x.agent_pay_details"),
    ("Premium Paid to Broker By", "x.broker_mode"), ("Premium Paid to Broker", "x.broker_paid"), ("Broker Outstanding Premium", "x.broker_outstanding"), ("Broker Payment Details", "x.broker_pay_details"),
    ("Partial Payment Batch", "x.partial_label"),
    # review / audit columns after the payment block
    ("Status", "status"), ("Flag Reason", "flag_reason"), ("Verified By", "verified_by_name"), ("Verified At", "verified_at"),
    ("Uploaded By", "uploaded_by_name"), ("Uploaded At", "created_at"), ("Source File", "file_name"),
]
COMMISSION_HEADERS = ["Broker (Commission)", "Product Category", "Commission Receivable", "Commission Payable", "Commission Margin", "Commission Statement", "Commission Paid", "Commission Paid Date", "Commission UTR"]
TEXT_COLS = {"Policy No", "Registration No", "Year of Mfg", "RTO"}  # long numeric ids must stay text in Excel
MONEY_COLS = {"Commission Receivable", "Commission Payable", "Commission Margin", "IDV /Sum Insured", "OD Premium (incl. Add-ons)", "Add-on Premium", "TP Premium (Liability)", "Net Premium", "GST", "Total Premium", "Amount Paid", "Partner Outstanding Premium", "Premium Paid to Broker", "Broker Outstanding Premium"}



def policy_type(fields: dict) -> Optional[str]:
    """Package / Liability / SAOD from the product name or cover type printed on the policy (motor only)."""
    if fields.get("lob") not in (None, "Motor"):
        return None
    text = f"{fields.get('product_name') or ''} {fields.get('cover_type') or ''}".lower()
    if "standalone" in text or "stand alone" in text or "saod" in text or "own damage only" in text:
        return "SAOD"
    if "package" in text or "comprehensive" in text or "bundled" in text:
        return "Package"
    if "liability" in text or "third party" in text or "satp" in text or "act only" in text:
        return "Liability"
    return {"Package": "Package", "Liability Only": "Liability", "Standalone OD": "SAOD"}.get(fields.get("cover_type") or "")


def _extras(doc: dict, fields: dict) -> dict:
    paid, owed = payment_totals(doc.get("payment_mode"), doc.get("payments") or [], fields.get("gross_premium"))
    idv_si = fields.get("idv") if fields.get("lob") == "Motor" else fields.get("sum_insured")
    bp = doc.get("broker_payments") or []
    gross = fields.get("gross_premium")
    b_paid = broker_totals(doc.get("broker_payment_mode"), bp, gross, doc.get("payment_mode"))
    has_broker = bool(doc.get("broker_id"))
    details = lambda es: "; ".join(f"{e.get('paid_on') or ''} Rs.{e.get('amount', 0):,.2f} {e.get('reference') or ''}".strip() for e in es) or None  # noqa: E731
    return {"idv_si": idv_si if idv_si is not None else fields.get("sum_insured"), "amount_paid": paid, "outstanding": owed, "policy_type": policy_type(fields),
            "agent_pay_details": details(doc.get("payments") or []),
            "broker_mode": effective_broker_mode(doc.get("broker_payment_mode"), None if bp else doc.get("payment_mode")) if has_broker else None,
            "broker_paid": b_paid if has_broker else None,
            "broker_outstanding": round(max(gross - b_paid, 0), 2) if has_broker and gross is not None else None,
            "broker_pay_details": details(bp), "partial_label": partial_label(doc),
            "policy_broker": doc.get("policy_broker_name") or fields.get("intermediary_name")}  # canonical Broker Master name when linked


def _cell(doc: dict, fields: dict, key: str, extras: dict):
    if key.startswith("x."):
        return extras.get(key[2:])
    if key == "f.gvw" and fields.get("vehicle_class") in GVW_NA_CLASSES:
        return "NA"
    if key.startswith("f."):
        return fields.get(key[2:])
    v = doc.get(key)
    if isinstance(v, datetime):
        return v.replace(tzinfo=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return v


HEADER_FONT = Font(bold=True, color="FFFFFF")
HEADER_FILL = PatternFill("solid", fgColor="1E293B")


def _style_header(ws) -> None:
    for c in ws[1]:
        c.font, c.fill = HEADER_FONT, HEADER_FILL
        c.alignment = Alignment(vertical="center")


def _money_format(ws, col: str) -> None:
    for cell in ws[col][1:]:
        cell.number_format = "#,##0.00"


def _csv_bytes(headers: list, rows: list) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(headers)
    text_idx = {i for i, h in enumerate(headers) if h in TEXT_COLS}

    def csv_value(i: int, v):
        if v is None:
            return ""
        v = safe_text(v)
        if i in text_idx and str(v).isdigit() and len(str(v)) > 11:
            return f'="{v}"'  # stops Excel turning long policy numbers into 5.005E+17
        return v

    w.writerows([[csv_value(i, v) for i, v in enumerate(r)] for r in rows])
    return buf.getvalue().encode("utf-8-sig")  # BOM so Excel opens UTF-8 correctly


def _age_summary(derived: list) -> dict:
    agg = {b: [0, 0.0, 0.0, 0.0] for b in AGE_BUCKETS}
    for f in derived:
        bucket = f.get("vehicle_age_bucket")
        if bucket:
            a = agg[bucket]
            a[0] += 1
            a[1] += f.get("gross_premium") or 0
            a[2] += f.get("od_premium") or 0
            a[3] += f.get("tp_premium") or 0
    return agg


AGENT_HIDDEN_COLS = {"Broker /Partner/POS Name", "Premium Paid to Broker By", "Premium Paid to Broker", "Broker Outstanding Premium", "Broker Payment Details", "Partial Payment Batch"}
PARTIAL_FILL = PatternFill("solid", fgColor="FFF3C4")  # amber highlight for Partial Payment rows


def _write_mis_sheet(ws, headers: list, rows: list, flags: Optional[list] = None) -> None:
    ws.title = "Policy MIS"
    ws.append(headers)
    _style_header(ws)
    for i, r in enumerate(rows):
        ws.append(r)
        if flags and flags[i]:
            for c in ws[ws.max_row]:
                c.fill = PARTIAL_FILL
    for idx, h in enumerate(headers, start=1):
        col = ws.cell(row=1, column=idx).column_letter
        longest = max([len(h)] + [len(str(c.value)) for c in ws[col][1:] if c.value is not None])
        ws.column_dimensions[col].width = max(12, min(48, longest + 3))
        if h in MONEY_COLS:
            _money_format(ws, col)
        if h in TEXT_COLS:
            for cell in ws[col][1:]:
                cell.number_format = "@"
                if cell.value is not None:
                    cell.value = str(cell.value)
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions


def _write_age_sheet(ws, derived: list) -> None:
    ws.append(["Vehicle Age Band", "Policies", "Total Premium", "OD Premium", "TP Premium"])
    _style_header(ws)
    for bucket, values in _age_summary(derived).items():
        ws.append([bucket, *values])
    for col, width in zip("ABCDE", (22, 12, 18, 16, 16)):
        ws.column_dimensions[col].width = width
        if col in "CDE":
            _money_format(ws, col)


def _xlsx_bytes(headers: list, rows: list, derived: list, flags: Optional[list] = None) -> io.BytesIO:
    wb = Workbook()
    _write_mis_sheet(wb.active, headers, rows, flags)
    _write_age_sheet(wb.create_sheet("Vehicle Age Summary"), derived)
    neutralise_formulas(wb)
    out = io.BytesIO()
    wb.save(out)
    out.seek(0)
    return out


def _export_filename(user: User, filters: PolicyFilters, fmt: str) -> str:
    scope = user.username.upper() if user.role != "admin" else ("AGENT" if filters.agent_id else "ALL")
    return f"MIS_{scope}_{today_iso()}.{fmt}"


EXPORT_CAP = 10_000  # rows per export file; bigger registries download in parts (?part=2, 3 …)


def _export_rows(docs: list, user_role: str, comm: dict) -> tuple[list, list, list]:
    """CPU-heavy part of the export (field derivation + cell formatting) — runs in a worker thread."""
    derived = [derive_fields(d.get("fields") or {}) for d in docs]
    rows = [[_cell(d, f, key, _extras(d, f)) for _, key in MIS_COLUMNS] for d, f in zip(docs, derived)]
    headers = [h for h, _ in MIS_COLUMNS]
    if user_role == "agent":  # agents never see broker data
        hidden = {i for i, h in enumerate(headers) if h in AGENT_HIDDEN_COLS}
        headers = [h for i, h in enumerate(headers) if i not in hidden]
        rows = [[c for i, c in enumerate(r) if i not in hidden] for r in rows]
    if user_role == "admin":  # commission columns appended after the standard MIS — admin only
        headers += COMMISSION_HEADERS
        for r, d, f in zip(rows, docs, derived):
            c = comm.get(d["id"])
            r += [d.get("broker_name"), display_product(f.get("product_category")), c and c.receivable, c and c.payable, c and c.margin,
                  d.get("commission_statement_no"), "Deducted on spot" if d.get("payment_mode") == NET_OF_COMMISSION else "Paid" if d.get("commission_paid") else "Unpaid", d.get("commission_paid_date"), d.get("commission_utr")]
    return headers, rows, derived


@router.get("/mis/export/info", response_model=ExportInfo)
async def export_info(filters: PolicyFilters = Depends(), user: User = Depends(current_user)):
    """Number of files the export needs for these filters (EXPORT_CAP rows each)."""
    total = await db.policies.count_documents(filters.query(user))
    return ExportInfo(total=total, cap=EXPORT_CAP, parts=max(1, -(-total // EXPORT_CAP)))


@router.get("/mis/export")
async def export_mis(
    format: Literal["csv", "xlsx"] = Query("xlsx"),
    filters: PolicyFilters = Depends(),
    outstanding_only: bool = False,
    part: int = Query(1, ge=1),
    user: User = Depends(current_user),
):
    q = filters.query(user)
    total = await db.policies.count_documents(q)
    parts = max(1, -(-total // EXPORT_CAP))
    if part > parts:
        raise HTTPException(status_code=404, detail=f"This export has {parts} part{'s' if parts > 1 else ''}")
    docs = await db.policies.find(q, {"_id": 0, "history": 0}).sort("created_at", -1).skip((part - 1) * EXPORT_CAP).to_list(EXPORT_CAP)
    if outstanding_only:
        docs = [d for d in docs if ((d["onspot_ledger"].get("outstanding") or 0) if onspot_tracked(d)  # On-Spot shortfall = same ledger as the Outstanding report
                                    else (payment_totals(d.get("payment_mode"), d.get("payments") or [], (d.get("fields") or {}).get("gross_premium"))[1] or 0)) > 0]
    # read-only: no commission lock write-back from an export
    comm = await commissions_for(docs, lock=False) if user.role == "admin" else {}
    headers, rows, derived = await run_in_threadpool(_export_rows, docs, user.role, comm)
    name = _export_filename(user, filters, format)
    if parts > 1:
        name = name.replace(f".{format}", f"_part{part}of{parts}.{format}")
    meta = {"Content-Disposition": f'attachment; filename="{name}"', "X-Export-Total": str(total), "X-Export-Part": str(part), "X-Export-Parts": str(parts),
            "Access-Control-Expose-Headers": "X-Export-Total, X-Export-Part, X-Export-Parts"}
    if format == "csv":
        body = await run_in_threadpool(_csv_bytes, headers, rows)
        return Response(body, media_type="text/csv", headers=meta)
    buf = await run_in_threadpool(_xlsx_bytes, headers, rows, derived, [is_partial(d) for d in docs])
    return Response(buf.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", headers=meta)
