"""Dashboard period selection + growth comparison. Read-only: it re-uses the Policy MIS filters (role scope, branch,
product, insurer and the MIS date rule — Month Extension allocation month, else upload date) and the existing /stats
aggregation, so every figure equals what /stats returns for the same date range. Nothing is written."""
import calendar
from datetime import date, datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query

from lib.auth import current_user
from lib.db import db
from models.dashboard import DashboardCompare, DashView, PeriodSpan, TrendPoint
from models.policy import OUTSTANDING_MODES
from models.user import User
from routers.policies import STATS_PROJECTION, PolicyFilters, aggregate_stats

router = APIRouter(tags=["dashboard"])
IST = ZoneInfo("Asia/Kolkata")
MON = calendar.month_abbr



def _last(y: int, m: int) -> date:
    return date(y, m, calendar.monthrange(y, m)[1])


def _add_months(y: int, m: int, n: int) -> tuple[int, int]:
    i = y * 12 + (m - 1) + n
    return i // 12, i % 12 + 1


def _q_start(y: int, m: int) -> tuple[int, int]:
    return y, (m - 1) // 3 * 3 + 1


def _q_label(y: int, m: int) -> str:
    qs = (m - 1) // 3 * 3 + 1
    return f"Q{(m - 1) // 3 + 1} {y} ({MON[qs]}–{MON[qs + 2]})"


def _span_label(a: date, b: date) -> str:
    if a.day == 1 and b == _last(a.year, a.month):
        return f"{calendar.month_name[a.month]} {a.year}"
    if a == b:
        return f"{a.day} {MON[a.month]} {a.year}"
    if a.month == b.month and a.year == b.year:
        return f"{a.day}–{b.day} {MON[a.month]} {a.year}"
    return f"{a.day} {MON[a.month]} – {b.day} {MON[b.month]} {b.year}"


def _eff(d: dict) -> date:
    """The MIS date rule (PolicyFilters._date_clause): Month Extension allocation wins over upload time."""
    t: datetime = d.get("mis_at") or d["created_at"]
    return t.date()


def _sum(docs: list, a: date, b: date) -> tuple[int, float]:
    sel = [d for d in docs if a <= _eff(d) <= b and not d.get("cancellation")]  # cancelled (cheque bounced) = no business
    return len(sel), round(sum(float((d.get("fields") or {}).get("net_premium") or 0) for d in sel), 2)


async def _outstanding_as_of(filters: PolicyFilters, user: User, end: date) -> float:
    """Partner outstanding carried forward to the period end: every Cash / Partial policy dated on or before `end`,
    less the payments received by `end` (same payment ledger the Partner Outstanding screen uses)."""
    f = _copy(filters, None, end)
    modes = {"payment_mode": {"$in": OUTSTANDING_MODES}}
    q = f.query(user)
    docs = await db.policies.find({"$and": [q, modes]} if q else modes, {"_id": 0, "fields.gross_premium": 1, "payments": 1}).to_list(100000)
    owed = 0.0
    for d in docs:
        gross = (d.get("fields") or {}).get("gross_premium")
        if gross is None:
            continue
        paid = 0.0
        for p in d.get("payments") or []:
            on = p.get("paid_on") or (p["at"].date().isoformat() if isinstance(p.get("at"), datetime) else None)
            if on is None or on <= end.isoformat():
                paid += float(p.get("amount") or 0)
        owed += max(float(gross) - round(paid, 2), 0.0)
    return round(owed, 2)


def _copy(f: PolicyFilters, a: Optional[date], b: Optional[date]) -> PolicyFilters:
    c = PolicyFilters(status=f.status, lob=f.lob, agent_id=f.agent_id, branch=f.branch, q=f.q, age_bucket=f.age_bucket, business_type=f.business_type,
                      payment_mode=f.payment_mode, broker_id=f.broker_id, policy_broker_id=f.policy_broker_id, insurer=f.insurer, product=f.product)
    c.date_from, c.date_to = (a.isoformat() if a else None), (b.isoformat() if b else None)
    return c


def _clamp(y: int, m: int, d: int) -> date:
    return date(y, m, min(d, _last(y, m).day))


def _span(a: date, b: date) -> PeriodSpan:
    return PeriodSpan(label=_span_label(a, b), date_from=a.isoformat(), date_to=b.isoformat(), days=(b - a).days + 1)


def periods(view: str, d: date) -> tuple[date, date, date, date, list[str]]:
    """Current [a, b] and like-for-like comparison [ca, cb] for the selected as-of date."""
    notes: list[str] = []
    py, pm = _add_months(d.year, d.month, -1)
    pname = calendar.month_name[pm]
    if view == "date":
        cd = _clamp(py, pm, d.day)
        if cd.day != d.day:
            notes.append(f"{pname} has no day {d.day} — compared with its last day, {cd.day} {MON[pm]}.")
        return d, d, cd, cd, notes
    if view == "mtd":
        cb = _clamp(py, pm, d.day)
        if cb.day != d.day:
            notes.append(f"{pname} has only {cb.day} days — 1–{d.day} {MON[d.month]} ({d.day} days) is compared with 1–{cb.day} {MON[pm]} ({cb.day} days).")
        return date(d.year, d.month, 1), d, date(py, pm, 1), cb, notes
    if view == "month":
        y, m = (d.year, d.month) if d == _last(d.year, d.month) else (py, pm)
        if (y, m) != (d.year, d.month):
            notes.append(f"Month-wise compares completed months — {calendar.month_name[d.month]} {d.year} is not complete on {_span_label(d, d)}, so {calendar.month_name[m]} {y} is shown.")
        qy, qm = _add_months(y, m, -1)
        a, b, ca, cb = date(y, m, 1), _last(y, m), date(qy, qm, 1), _last(qy, qm)
        if b.day != cb.day:
            notes.append(f"Full months of unequal length: {calendar.month_name[m]} has {b.day} days, {calendar.month_name[qm]} {cb.day}.")
        return a, b, ca, cb, notes
    # quarter to date vs the same elapsed part of the previous quarter
    sy, sm = _q_start(d.year, d.month)
    k = d.month - sm
    psy, psm = _add_months(sy, sm, -3)
    ey, em = _add_months(psy, psm, k)
    cb = _clamp(ey, em, d.day)
    if cb.day != d.day:
        notes.append(f"{calendar.month_name[em]} has only {cb.day} days — the comparison ends on {cb.day} {MON[em]}.")
    a, ca = date(sy, sm, 1), date(psy, psm, 1)
    return a, d, ca, cb, notes


@router.get("/dashboard/compare", response_model=DashboardCompare)
async def dashboard_compare(
    filters: PolicyFilters = Depends(),
    as_of: Optional[str] = Query(None, description="YYYY-MM-DD, default today (IST)"),
    view: DashView = "mtd",
    user: User = Depends(current_user),
):
    today = datetime.now(IST).date()
    try:
        d = date.fromisoformat(as_of) if as_of else today
    except ValueError:
        raise HTTPException(status_code=400, detail="as_of must be a date (YYYY-MM-DD)")
    if d > today:
        raise HTTPException(status_code=400, detail="As-of date cannot be in the future")
    a, b, ca, cb, notes = periods(view, d)
    # daily chart window: Date-wise shows its month to date for context, others the periods themselves
    xa, xb, xca, xcb = (date(d.year, d.month, 1), d, *periods("mtd", d)[2:4]) if view == "date" else (a, b, ca, cb)

    # one read of the policies in the whole window (role scope + same branch / product / insurer filters), split in memory
    proj = {**STATS_PROJECTION, "created_at": 1, "mis_at": 1}
    win_docs = await db.policies.find(_copy(filters, min(ca, xca), max(b, xb)).query(user), proj).to_list(200000)
    current = aggregate_stats([x for x in win_docs if a <= _eff(x) <= b])
    previous = aggregate_stats([x for x in win_docs if ca <= _eff(x) <= cb])
    current.outstanding = await _outstanding_as_of(filters, user, b)
    previous.outstanding = await _outstanding_as_of(filters, user, cb)

    series: list[TrendPoint] = []
    n = max((xb - xa).days, (xcb - xca).days) + 1
    for i in range(n):
        cd, pd = xa + timedelta(days=i), xca + timedelta(days=i)
        pt = TrendPoint(key=str(i + 1), label=f"{cd.day} {MON[cd.month]}")
        if cd <= xb:
            pt.policies, pt.net_premium = _sum(win_docs, cd, cd)
        if pd <= xcb:
            pt.prev_label = f"{pd.day} {MON[pd.month]}"
            pt.prev_policies, pt.prev_net_premium = _sum(win_docs, pd, pd)
        series.append(pt)
    cur, cmp = _span(a, b), _span(ca, cb)
    return DashboardCompare(view=view, today=today.isoformat(), as_of=d.isoformat(), equal_length=cur.days == cmp.days, period=cur, compare=cmp,
                            chart_period=_span(xa, xb), chart_compare=_span(xca, xcb), current=current, previous=previous, notes=notes, series=series)
