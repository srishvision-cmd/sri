"""Statement Register — upload Insurer / Broker statements (Excel / CSV), match each line to Policy MIS, record commission received.
Matching never changes premium, commission calculations or payments; posting only appends to policies.commission_receipts."""
import io
import re
import uuid
from datetime import date, datetime
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from lib.auth import require_roles
from lib.commission import commissions_for, insurer_matches
from lib.db import db
from lib.storage import get_object, put_object
from models.common import now_utc
from models.stmt_register import StmtAudit, StmtLine, StmtMapIn, StmtMissing, StmtPostIn, StmtRegister, StmtRow, StmtSummary
from models.user import User
from routers.month_ext import _ist_month, is_closed, month_query

router = APIRouter(prefix="/statement-register", tags=["statement-register"])
admin_only = require_roles("admin")
MAX_BYTES = 15 * 1024 * 1024
MAX_LINES = 10000
TOL = 1.0  # ₹ tolerance when comparing amounts


def _norm(v) -> str:
    return re.sub(r"[\s'\"]", "", str(v or "")).upper()


def _num(v) -> Optional[float]:
    if v is None or (isinstance(v, float) and v != v):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = re.sub(r"[^\d.\-]", "", str(v))
    try:
        return float(s) if s not in ("", "-", ".") else None
    except ValueError:
        return None


def _read_table(raw: bytes, name: str) -> tuple[List[str], List[list]]:
    """Header row = first row (within the first 20) naming a policy number column; everything below it is data."""
    import pandas as pd
    buf = io.BytesIO(raw)
    try:
        df = pd.read_csv(buf, header=None, dtype=str, keep_default_na=False) if name.lower().endswith(".csv") else pd.read_excel(buf, header=None, dtype=str)
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="Could not read the file — upload the insurer / broker statement as Excel (.xlsx / .xls) or CSV")
    grid = df.fillna("").astype(str).values.tolist()
    hi = next((i for i, r in enumerate(grid[:20]) if any(re.search(r"polic(y|ies)", c, re.I) for c in r)), 0)
    headers = [str(c).strip() or f"Column {i + 1}" for i, c in enumerate(grid[hi])] if grid else []
    seen: dict = {}
    for i, h in enumerate(headers):  # unique headers
        seen[h] = seen.get(h, 0) + 1
        if seen[h] > 1:
            headers[i] = f"{h} ({seen[h]})"
    data = [r for r in grid[hi + 1:] if any(str(c).strip() for c in r)]
    return headers, data[:MAX_LINES]


def _guess(headers: List[str]) -> dict:
    low = [h.lower() for h in headers]
    pick = lambda pats, avoid=(): next((headers[i] for p in pats for i, h in enumerate(low) if re.search(p, h) and not any(re.search(a, h) for a in avoid)), None)  # noqa: E731
    return {"policy_number": pick([r"polic.*(no|num)", r"^policy$", r"polic"], (r"type", r"date", r"holder")),
            "premium": pick([r"net\s*prem", r"(total|gross)\s*prem", r"od\s*\+\s*tp", r"prem"], (r"commission", r"brokerage")),
            "commission": pick([r"(total|net)\s*(commission|brokerage|payout)", r"commission\s*amount", r"brokerage\s*amount", r"commission", r"brokerage", r"payout"], (r"%", r"rate", r"percent"))}


def _audit(user: User, action: str) -> dict:
    return StmtAudit(action=action, by_name=user.full_name, at=now_utc()).model_dump()


async def _next_no() -> str:
    c = await db.counters.find_one_and_update({"_id": "statement_register"}, {"$inc": {"seq": 1}}, upsert=True, return_document=True)
    return f"STR-{now_utc().strftime('%y%m')}-{c['seq']:04d}"


async def _load(id: str) -> dict:
    d = await db.statement_register.find_one({"id": id, "is_deleted": {"$ne": True}}, {"_id": 0})
    if not d:
        raise HTTPException(status_code=404, detail="Statement not found")
    return d


def _party_q(d: dict) -> dict:
    return {"broker_name": d["party_name"]} if d["party_type"] == "broker" else {}


async def _match(d: dict, mapping: dict) -> tuple[List[StmtLine], List[StmtMissing], StmtSummary]:
    """Line by line against Policy MIS (by policy number). Amounts compared within ₹1; nothing on the policy is changed."""
    headers, data = d["headers"], d["rows"]
    col = {k: (headers.index(v) if v in headers else None) for k, v in mapping.items()}
    if col["policy_number"] is None:
        raise HTTPException(status_code=400, detail="Choose the column that holds the policy number")
    cell = lambda r, k: r[col[k]] if col.get(k) is not None and col[k] < len(r) else None  # noqa: E731
    lines = [StmtLine(row=i + 1, policy_number=str(cell(r, "policy_number") or "").strip() or None, premium=_num(cell(r, "premium")), commission=_num(cell(r, "commission")))
             for i, r in enumerate(data)]
    keys = {_norm(x.policy_number) for x in lines if x.policy_number}
    raw = list({x.policy_number for x in lines if x.policy_number} | keys)
    docs = await db.policies.find({"is_deleted": {"$ne": True}, "status": {"$nin": ["duplicate", "failed"]}, "fields.policy_number": {"$in": raw}}, {"_id": 0, "history": 0, "confidence": 0}).to_list(len(raw) * 2 + 10)
    by_no: dict = {}
    for p in docs:
        by_no.setdefault(_norm(p["fields"].get("policy_number")), []).append(p)
    month = d.get("accounting_month")
    in_month = [p for p in await db.policies.find({**month_query(month), **_party_q(d)}, {"_id": 0, "history": 0, "confidence": 0}).to_list(20000)
                if d["party_type"] == "broker" or insurer_matches(d["party_name"], p["fields"].get("insurer"))] if month else []
    comm = await commissions_for(docs + in_month, lock=False) if docs or in_month else {}
    seen: set = set()
    for ln in lines:
        k = _norm(ln.policy_number)
        if not k:
            ln.result = "no_policy_no"
            continue
        if k in seen:
            ln.result, ln.note = "duplicate_line", "Same policy number appears earlier in this statement"
            continue
        seen.add(k)
        hits = by_no.get(k) or []
        if not hits:
            ln.result = "not_in_mis"
            continue
        if len(hits) > 1:
            ln.result, ln.note = "not_in_mis", f"{len(hits)} Policy MIS records share this number — fix the duplicate first"
            continue
        p = hits[0]
        f = p.get("fields") or {}
        c = comm.get(p["id"])
        ln.policy_id, ln.mis_commission = p["id"], (round(c.receivable, 2) if c and c.receivable is not None else None)
        prems = [v for v in (_num(f.get("net_premium")), _num(f.get("gross_premium")), (_num(f.get("od_premium")) or 0) + (_num(f.get("tp_premium")) or 0) or None) if v is not None]
        ln.mis_premium = _num(f.get("net_premium")) if _num(f.get("net_premium")) is not None else _num(f.get("gross_premium"))
        ln.mis_month = p.get("mis_month") or (_ist_month(p["created_at"]) if isinstance(p.get("created_at"), datetime) else None)
        notes = []
        if ln.premium is not None and prems and not any(abs(ln.premium - v) <= TOL for v in prems):
            notes.append(f"Premium ₹{ln.premium:,.2f} vs MIS ₹{ln.mis_premium or 0:,.2f}")
        if ln.commission is not None and ln.mis_commission is not None and abs(ln.commission - ln.mis_commission) > TOL:
            notes.append(f"Commission ₹{ln.commission:,.2f} vs MIS receivable ₹{ln.mis_commission:,.2f}")
        ln.result = "amount_differs" if notes else "matched"
        if d["party_type"] == "insurer" and not insurer_matches(d["party_name"], f.get("insurer")):
            notes.append(f"Policy insurer is {f.get('insurer') or '—'}")
        if d["party_type"] == "broker" and p.get("broker_name") and p.get("broker_name") != d["party_name"]:
            notes.append(f"Policy broker is {p.get('broker_name')}")
        if month and ln.mis_month and ln.mis_month != month:
            notes.append(f"Policy is in {ln.mis_month} MIS")
        ln.note = "; ".join(notes) or None
        ln.posted = any(r.get("statement_id") == d["id"] for r in p.get("commission_receipts") or [])
    missing = [StmtMissing(policy_id=p["id"], policy_number=p["fields"].get("policy_number"), agent_name=p.get("agent_name"), gross_premium=_num(p["fields"].get("gross_premium")),
                           mis_commission=(comm.get(p["id"]).receivable if comm.get(p["id"]) else None))
               for p in in_month if _norm(p["fields"].get("policy_number")) not in keys]
    s = StmtSummary(lines=len(lines), missing_from_statement=len(missing))
    for ln in lines:
        setattr(s, ln.result, getattr(s, ln.result) + 1)
        s.statement_commission += ln.commission or 0
        s.mis_commission += ln.mis_commission or 0 if ln.policy_id else 0
        if ln.posted:
            s.posted_lines += 1
            s.received_total += ln.commission or 0
    s.statement_commission, s.mis_commission, s.received_total = round(s.statement_commission, 2), round(s.mis_commission, 2), round(s.received_total, 2)
    return lines, missing, s


def _out(d: dict) -> StmtRegister:
    return StmtRegister(**{k: v for k, v in d.items() if k != "rows"})


@router.get("", response_model=List[StmtRow])
async def list_statements(_: User = Depends(admin_only)):
    docs = await db.statement_register.find({"is_deleted": {"$ne": True}}, {"_id": 0, "rows": 0, "lines": 0, "missing": 0, "history": 0, "headers": 0}).sort("uploaded_at", -1).to_list(500)
    return [StmtRow(**d) for d in docs]


@router.post("", response_model=StmtRegister)
async def upload_statement(file: UploadFile = File(...), party_type: str = Form(...), party_name: str = Form(...), statement_no: str = Form(""), statement_date: str = Form(""),
                           period_from: str = Form(""), period_to: str = Form(""), accounting_month: str = Form(""), user: User = Depends(admin_only)):
    if party_type not in ("insurer", "broker"):
        raise HTTPException(status_code=400, detail="Choose Insurer or Broker statement")
    if not party_name.strip():
        raise HTTPException(status_code=400, detail="Enter the insurer / broker name")
    name = file.filename or "statement.xlsx"
    if not re.search(r"\.(xlsx|xls|csv)$", name, re.I):
        raise HTTPException(status_code=400, detail="Only Excel (.xlsx / .xls) or CSV statements are accepted")
    raw = await file.read()
    if not raw or len(raw) > MAX_BYTES:
        raise HTTPException(status_code=400, detail="File is empty or larger than 15 MB")
    for label, v in (("Statement date", statement_date), ("Period from", period_from), ("Period to", period_to)):
        if v:
            try:
                date.fromisoformat(v)
            except ValueError:
                raise HTTPException(status_code=400, detail=f"{label} must be a valid date")
    if accounting_month and not re.match(r"^\d{4}-(0[1-9]|1[0-2])$", accounting_month):
        raise HTTPException(status_code=400, detail="Accounting month must be YYYY-MM")
    if period_from and period_to and period_from > period_to:
        raise HTTPException(status_code=400, detail="Period from is after Period to")
    headers, data = _read_table(raw, name)
    if not data:
        raise HTTPException(status_code=400, detail="No statement lines found below the header row")
    # declared period → accounting month (never the upload date); a period spanning months needs Admin to choose
    month = accounting_month or (period_from[:7] if period_from and period_to and period_from[:7] == period_to[:7] else None)
    sid = str(uuid.uuid4())
    path = f"gi-mis/statement-register/{sid}/{re.sub(r'[^A-Za-z0-9._-]', '_', name)}"
    await put_object(path, raw, file.content_type or "application/octet-stream")
    guess = _guess(headers)
    d = {"id": sid, "number": await _next_no(), "party_type": party_type, "party_name": party_name.strip(), "statement_no": statement_no.strip() or None,
         "statement_date": statement_date or None, "period_from": period_from or None, "period_to": period_to or None, "accounting_month": month,
         "status": "needs_mapping", "file_name": name, "file_path": path, "uploaded_at": now_utc(), "uploaded_by_id": user.id, "uploaded_by_name": user.full_name,
         "headers": headers, "rows": data, "mapping": guess if guess["policy_number"] else None, "summary": StmtSummary().model_dump(), "lines": [], "missing": [],
         "history": [_audit(user, f"Uploaded {name} ({len(data)} lines)")]}
    if d["mapping"] and month:  # columns recognised and period known → match straight away
        lines, missing, s = await _match(d, d["mapping"])
        d.update(status="matched", lines=[x.model_dump() for x in lines], missing=[x.model_dump() for x in missing], summary=s.model_dump())
        d["history"].append(_audit(user, f"Matched to Policy MIS {month}: {s.matched} matched, {s.amount_differs} differ, {s.not_in_mis} not in MIS"))
    elif d["mapping"]:
        d["status"] = "needs_period"
    await db.statement_register.insert_one(dict(d))
    return _out(d)


@router.get("/{id}", response_model=StmtRegister)
async def get_statement(id: str, _: User = Depends(admin_only)):
    return _out(await _load(id))


@router.get("/{id}/file")
async def download_original(id: str, _: User = Depends(admin_only)):
    d = await _load(id)
    data, ctype = await get_object(d["file_path"])
    return Response(data, media_type=ctype or "application/octet-stream", headers={"Content-Disposition": f'attachment; filename="{d["file_name"]}"'})


@router.post("/{id}/match", response_model=StmtRegister)
async def match_statement(id: str, body: StmtMapIn, user: User = Depends(admin_only)):
    """Set / correct the column mapping and accounting month, then (re-)match. Allowed until receipts are posted."""
    d = await _load(id)
    if d["summary"].get("posted_lines"):
        raise HTTPException(status_code=409, detail="Commission received is already recorded from this statement — it can no longer be re-matched")
    for v in (body.policy_number, body.premium, body.commission):
        if v and v not in d["headers"]:
            raise HTTPException(status_code=400, detail=f"Column '{v}' is not in this statement")
    d["accounting_month"] = body.accounting_month
    mapping = body.model_dump(include={"policy_number", "premium", "commission"})
    lines, missing, s = await _match(d, mapping)
    await db.statement_register.update_one({"id": id}, {"$set": {"mapping": mapping, "accounting_month": body.accounting_month, "status": "matched",
                                                                "lines": [x.model_dump() for x in lines], "missing": [x.model_dump() for x in missing], "summary": s.model_dump()},
                                                       "$push": {"history": _audit(user, f"Matched to Policy MIS {body.accounting_month}: {s.matched} matched, {s.amount_differs} differ, {s.not_in_mis} not in MIS")}})
    return _out(await _load(id))


@router.post("/{id}/post", response_model=StmtRegister)
async def post_receipts(id: str, body: StmtPostIn, user: User = Depends(admin_only)):
    """Record the statement's commission as received on each matched policy (once per statement). Calculated commission is untouched."""
    d = await _load(id)
    if d["status"] not in ("matched", "posted"):
        raise HTTPException(status_code=409, detail="Match the statement to Policy MIS first")
    if await is_closed(d.get("accounting_month")):
        raise HTTPException(status_code=409, detail=f"{d['accounting_month']} is closed — reopen it in Month Extension first")
    want = set(body.rows)
    lines = [StmtLine(**x) for x in d["lines"]]
    pick = [ln for ln in lines if not ln.posted and ln.policy_id and ln.commission is not None
            and ((ln.row in want and ln.result in ("matched", "amount_differs")) or (not want and ln.result == "matched"))]
    if not pick:
        raise HTTPException(status_code=400, detail="No matched lines with a commission amount left to record")
    n = 0
    for ln in pick:
        rec = {"statement_id": id, "statement_no": d.get("statement_no") or d["number"], "register_no": d["number"], "party_type": d["party_type"], "party_name": d["party_name"],
               "amount": ln.commission, "received_on": body.received_on, "accounting_month": d.get("accounting_month"), "at": now_utc(), "by_name": user.full_name}
        res = await db.policies.update_one({"id": ln.policy_id, "commission_receipts.statement_id": {"$ne": id}}, {"$push": {"commission_receipts": rec}})
        ln.posted = True
        n += res.modified_count
    s = StmtSummary(**d["summary"])
    s.posted_lines = sum(1 for x in lines if x.posted)
    s.received_total = round(sum(x.commission or 0 for x in lines if x.posted), 2)
    await db.statement_register.update_one({"id": id}, {"$set": {"lines": [x.model_dump() for x in lines], "summary": s.model_dump(), "status": "posted"},
                                                       "$push": {"history": _audit(user, f"Commission received recorded on {n} polic{'y' if n == 1 else 'ies'} (received on {body.received_on})")}})
    return _out(await _load(id))


@router.delete("/{id}")
async def delete_statement(id: str, user: User = Depends(admin_only)):
    d = await _load(id)
    if d["summary"].get("posted_lines"):
        raise HTTPException(status_code=409, detail="Commission received is already recorded from this statement — it cannot be deleted")
    await db.statement_register.update_one({"id": id}, {"$set": {"is_deleted": True, "deleted_at": now_utc(), "deleted_by_name": user.full_name}})
    return {"ok": True}

