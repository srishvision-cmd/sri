"""Month Extension — admin-controlled accounting-month attribution for policies uploaded after month-end.
Accounting month = month of the Policy Issued Date (printed on the policy), approved by Admin. Upload time is kept separately for audit."""
from datetime import datetime
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field

# pending = issued last month, uploaded within the extension cutoff · late_entry = uploaded after the cutoff (exception queue)
ExtStatus = Literal["pending", "late_entry", "needs_verification", "not_eligible", "approved", "rejected"]
PeriodStatus = Literal["open", "extension_active", "closed"]
MONTH = r"^\d{4}-(0[1-9]|1[0-2])$"


class MonthExtConfigIn(BaseModel):
    accounting_month: str = Field(pattern=MONTH)  # YYYY-MM
    cutoff_day: Literal[1, 2, 3]  # extension cutoff: 1st / 2nd / 3rd of the following month (until 23:59 IST)
    active: bool = True


class MonthExtConfig(BaseModel):
    """The extension whose upload window is current (banner / reminders)."""
    accounting_month: str
    deadline: str  # IST local YYYY-MM-DDTHH:MM
    active: bool = True
    cutoff_day: Optional[int] = None
    updated_by_name: Optional[str] = None
    updated_at: Optional[datetime] = None


class MonthExtAudit(BaseModel):
    action: str
    by_name: str
    at: datetime
    reason: Optional[str] = None


class MonthPeriod(BaseModel):
    """One accounting month (collection month_periods)."""
    accounting_month: str
    cutoff_day: Optional[int] = None  # None = legacy custom deadline
    cutoff_date: Optional[str] = None  # YYYY-MM-DD
    deadline: Optional[str] = None  # IST local YYYY-MM-DDTHH:MM
    extension_on: bool = False
    closed: bool = False
    status: PeriodStatus = "open"
    configured_at: Optional[datetime] = None
    configured_by_id: Optional[str] = None
    configured_by_name: Optional[str] = None
    closed_at: Optional[datetime] = None
    closed_by_name: Optional[str] = None
    history: List[MonthExtAudit] = []


class MonthExtInfo(BaseModel):
    """Stored on the policy (policies.month_ext) — the policy-linked allocation record."""
    accounting_month: str
    issue_date: Optional[str] = None  # policy issued date (never changed)
    issue_source: Optional[str] = None
    uploaded_at: datetime  # actual upload timestamp (= created_at)
    original_month: str  # month the upload falls in
    status: ExtStatus
    historical: bool = False  # found by the older-uploads review scan
    approved_month: Optional[str] = None
    approved_by_name: Optional[str] = None
    approved_at: Optional[datetime] = None
    reason: Optional[str] = None
    history: List[MonthExtAudit] = []


class MonthExtRow(BaseModel):
    policy_id: str
    policy_number: Optional[str] = None
    vehicle_reg_no: Optional[str] = None
    agent_name: Optional[str] = None
    agent_code: Optional[str] = None
    issue_date: Optional[str] = None
    uploaded_at: datetime
    mis_month: Optional[str] = None
    in_statement: bool = False
    ext: MonthExtInfo


class MonthExtStats(BaseModel):
    uploaded: int = 0
    approved: int = 0
    pending: int = 0
    late_entry: int = 0
    needs_verification: int = 0
    not_eligible: int = 0
    rejected: int = 0


class MonthExtOverview(BaseModel):
    month: Optional[str] = None
    period: Optional[MonthPeriod] = None
    periods: List[MonthPeriod] = []
    undecided_by_month: Dict[str, int] = {}  # accounting month → uploads awaiting a decision (extension + late entries + verification)
    config: Optional[MonthExtConfig] = None
    window_open: bool = False
    issue_from: Optional[str] = None
    issue_to: Optional[str] = None
    stats: MonthExtStats = MonthExtStats()
    rows: List[MonthExtRow] = []


class MonthExtBanner(BaseModel):
    """What partners / back office see while the upload window is open (no counts, no other users' data)."""
    open: bool = False
    accounting_month: Optional[str] = None
    deadline: Optional[str] = None  # IST local
    deadline_at: Optional[datetime] = None  # aware instant for the countdown
    issue_from: Optional[str] = None
    issue_to: Optional[str] = None


class MonthExtActionIn(BaseModel):
    policy_ids: List[str] = Field(min_length=1, max_length=500)
    reason: str = Field(min_length=3, max_length=300)


class MonthExtActionOut(BaseModel):
    done: int
    skipped: List[str] = []


class ReasonIn(BaseModel):
    reason: str = Field(min_length=3, max_length=300)


class IssueDateIn(BaseModel):
    """Admin verifies the issued date of a policy whose PDF has none printed."""
    policy_id: str
    issue_date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    reason: str = Field(min_length=3, max_length=300)


class ManualMoveIn(BaseModel):
    """Admin override: put specific policies (by policy number) in an accounting month, outside the extension window / issue-date rule."""
    policy_numbers: List[str] = Field(min_length=1, max_length=200)
    month: str = Field(pattern=MONTH)
    reason: str = Field(min_length=3, max_length=300)
