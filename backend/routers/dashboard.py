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
TREND_CHOICES = {"month": (6, 12), "quarter": (4, 8)}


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
    sel = [d for d in docs if a <= _eff(d) <= b]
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


@router.get("/dashboard/compare", response_model=DashboardCompare)
async def dashboard_compare(
    filters: PolicyFilters = Depends(),
    month: str = Query("current", description="current | YYYY-MM | all"),
    view: DashView = "month",
    trend: Optional[int] = Query(None, description="months (6/12) or quarters (4/8) in the trend"),
    user: User = Depends(current_user),
):
    today = datetime.now(IST).date()
    all_time = month == "all"
    if month in ("current", "all"):
        y, m = today.year, today.month
    else:
        try:
            y, m = int(month[:4]), int(month[5:7])
            date(y, m, 1)
            assert len(month) == 7 and month[4] == "-"
        except (ValueError, AssertionError):
            raise HTTPException(status_code=400, detail="month must be 'current', 'all' or YYYY-MM")
    choices = TREND_CHOICES.get(view)
    if trend is not None and (not choices or trend not in choices):
        raise HTTPException(status_code=400, detail=f"trend must be one of {choices} for {view}-wise" if choices else "Day-wise has no trend length")
    n = trend or (choices[0] if choices else 0)
    notes: list[str] = []

    # ---- the selected period and its comparison period
    m_first, m_last = date(y, m, 1), _last(y, m)
    py, pm = _add_months(y, m, -1)
    p_first, p_last = date(py, pm, 1), _last(py, pm)
    if view == "quarter":
        qy, qm = _q_start(y, m)
        cur_a, cur_end = date(qy, qm, 1), _last(*_add_months(qy, qm, 2))
        pqy, pqm = _add_months(qy, qm, -3)
        cmp_a, cmp_b = date(pqy, pqm, 1), _last(*_add_months(pqy, pqm, 2))
    else:
        cur_a, cur_end = m_first, m_last
        cmp_a, cmp_b = p_first, p_last
    in_progress = not all_time and cur_a <= today <= cur_end
    cur_b = today if in_progress else cur_end
    if view == "day" and not all_time:
        elapsed = cur_b.day
        cmp_b = date(py, pm, min(elapsed, p_last.day))
        if in_progress:
            notes.append(f"Month to date: {elapsed} day{'s' if elapsed != 1 else ''} of {calendar.month_name[m]} vs the same days of {calendar.month_name[pm]}.")
        if elapsed > p_last.day:
            gap = f"day {elapsed} has" if elapsed == p_last.day + 1 else f"days {p_last.day + 1}–{elapsed} have"
            notes.append(f"{calendar.month_name[pm]} has only {p_last.day} days — {gap} no matching date, so {calendar.month_name[pm]} is compared in full.")
        elif m_last.day != p_last.day and not in_progress:
            longer, shorter = (calendar.month_name[m], calendar.month_name[pm]) if m_last.day > p_last.day else (calendar.month_name[pm], calendar.month_name[m])
            notes.append(f"{longer} has {max(m_last.day, p_last.day)} days and {shorter} {min(m_last.day, p_last.day)} — extra days have no matching date (shown as “—”, not zero).")
    elif in_progress:
        notes.append(f"{'Quarter' if view == 'quarter' else 'Month'} in progress — figures are to date ({_span_label(cur_a, cur_b)}) against the full previous {'quarter' if view == 'quarter' else 'month'}.")

    # ---- trend buckets (month / quarter), each with its own previous bucket for growth
    buckets: list[tuple[str, str, date, date]] = []  # key, label, from, to
    if view in ("month", "quarter"):
        step = 3 if view == "quarter" else 1
        sy, sm = _q_start(y, m) if view == "quarter" else (y, m)
        for i in range(-n, 1):  # n points + one before the first for its growth
            by, bm = _add_months(sy, sm, i * step)
            a = date(by, bm, 1)
            b = _last(*_add_months(by, bm, step - 1))
            key = f"{by}-Q{(bm - 1) // 3 + 1}" if view == "quarter" else f"{by}-{bm:02d}"
            label = f"Q{(bm - 1) // 3 + 1} {str(by)[2:]}" if view == "quarter" else f"{MON[bm]} {str(by)[2:]}"
            buckets.append((key, label, a, min(b, today) if a <= today <= b else b))

    # ---- one read of the policies in the whole window (role scope + MIS filters), then split in memory
    proj = {**STATS_PROJECTION, "created_at": 1, "mis_at": 1}
    if all_time:
        win_docs = await db.policies.find(_copy(filters, None, None).query(user), proj).to_list(200000)
        cur_docs = win_docs
    else:
        lo = min([cmp_a, cur_a, *[b[2] for b in buckets]])
        win_docs = await db.policies.find(_copy(filters, lo, max(cur_end, m_last)).query(user), proj).to_list(200000)
        cur_docs = [d for d in win_docs if cur_a <= _eff(d) <= cur_b]
    current = aggregate_stats(cur_docs)
    previous = None
    if not all_time:
        previous = aggregate_stats([d for d in win_docs if cmp_a <= _eff(d) <= cmp_b])
        current.outstanding = await _outstanding_as_of(filters, user, cur_b)
        previous.outstanding = await _outstanding_as_of(filters, user, cmp_b)

    series: list[TrendPoint] = []
    if view == "day" and not all_time:
        for day in range(1, m_last.day + 1):
            d = date(y, m, day)
            pts = TrendPoint(key=str(day), label=f"{day} {MON[m]}")
            if d <= cur_b:
                pts.policies, pts.net_premium = _sum(win_docs, d, d)
            if day <= p_last.day:
                pd = date(py, pm, day)
                pts.prev_label = f"{day} {MON[pm]}"
                pts.prev_policies, pts.prev_net_premium = _sum(win_docs, pd, pd)
            series.append(pts)
    for i in range(1, len(buckets)):
        key, label, a, b = buckets[i]
        _, plabel, pa, pb = buckets[i - 1]
        c, net = _sum(win_docs, a, b) if a <= today else (None, None)
        pc, pnet = _sum(win_docs, pa, pb)
        series.append(TrendPoint(key=key, label=label, policies=c, net_premium=net, prev_label=plabel, prev_policies=pc, prev_net_premium=pnet))

    if all_time:
        period, cmp = PeriodSpan(label="All Time"), None
    else:
        base = _q_label(*_q_start(y, m)) if view == "quarter" else f"{calendar.month_name[m]} {y}"
        period = PeriodSpan(label=base if not in_progress else f"{base} · to date ({_span_label(cur_a, cur_b)})", date_from=cur_a.isoformat(), date_to=cur_b.isoformat())
        cbase = _q_label(cmp_a.year, cmp_a.month) if view == "quarter" else _span_label(cmp_a, cmp_b)
        cmp = PeriodSpan(label=cbase, date_from=cmp_a.isoformat(), date_to=cmp_b.isoformat())
    return DashboardCompare(view=view, all_time=all_time, today=today.isoformat(), month=f"{y}-{m:02d}", in_progress=in_progress, period=period, compare=cmp,
                            current=current, previous=previous, notes=notes, series=series)
