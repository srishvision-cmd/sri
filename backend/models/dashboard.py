from typing import List, Literal, Optional

from pydantic import BaseModel

from models.policy import Stats

DashView = Literal["day", "month", "quarter"]


class PeriodSpan(BaseModel):
    label: str  # "November 2026", "1–15 Nov 2026", "Q3 2026 (Jul–Sep)", "All Time"
    date_from: Optional[str] = None  # YYYY-MM-DD (None = All Time)
    date_to: Optional[str] = None


class TrendPoint(BaseModel):
    key: str  # day number, YYYY-MM or YYYY-Qn
    label: str
    policies: Optional[int] = None  # None = date not reached yet (future day)
    net_premium: Optional[float] = None
    prev_label: Optional[str] = None
    prev_policies: Optional[int] = None  # None = no matching date / period (e.g. 31st vs a 30-day month)
    prev_net_premium: Optional[float] = None


class DashboardCompare(BaseModel):
    view: DashView
    all_time: bool
    today: str  # server anchor (IST) — the "current month" the screen defaults to
    month: str  # YYYY-MM the period is anchored on
    in_progress: bool  # the period has not ended yet (month / quarter to date)
    period: PeriodSpan
    compare: Optional[PeriodSpan] = None
    current: Stats
    previous: Optional[Stats] = None
    notes: List[str] = []
    series: List[TrendPoint] = []
