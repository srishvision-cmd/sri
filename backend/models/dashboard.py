from typing import List, Literal, Optional

from pydantic import BaseModel

from models.policy import Stats

DashView = Literal["date", "mtd", "month", "quarter"]


class PeriodSpan(BaseModel):
    label: str  # "November 2026", "1–15 Nov 2026", "Q3 2026 (Jul–Sep)", "All Time"
    date_from: Optional[str] = None  # YYYY-MM-DD (None = All Time)
    date_to: Optional[str] = None
    days: int = 0


class TrendPoint(BaseModel):
    key: str  # day number within the period (1, 2, …) — current and comparison days are aligned by position
    label: str
    policies: Optional[int] = None  # None = date not reached yet (future day)
    net_premium: Optional[float] = None
    prev_label: Optional[str] = None
    prev_policies: Optional[int] = None  # None = no matching date / period (e.g. 31st vs a 30-day month)
    prev_net_premium: Optional[float] = None


class DashboardCompare(BaseModel):
    view: DashView
    today: str  # server anchor (IST)
    as_of: str  # selected "as of" date (defaults to today IST)
    equal_length: bool  # both periods cover the same number of days
    period: PeriodSpan
    compare: Optional[PeriodSpan] = None
    chart_period: Optional[PeriodSpan] = None  # daily chart window (Date-wise shows its month-to-date for context)
    chart_compare: Optional[PeriodSpan] = None
    current: Stats
    previous: Optional[Stats] = None
    notes: List[str] = []
    series: List[TrendPoint] = []
