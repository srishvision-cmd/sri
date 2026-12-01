"""Month Extension — admin-controlled previous-month MIS / commission-cycle allocation for policies uploaded after month-end."""
from datetime import datetime
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

ExtStatus = Literal["pending", "needs_verification", "not_eligible", "approved", "rejected"]


class MonthExtConfigIn(BaseModel):
    accounting_month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")  # YYYY-MM
    deadline: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")  # IST local date-time
    active: bool = True


class MonthExtConfig(MonthExtConfigIn):
    updated_by_name: Optional[str] = None
    updated_at: Optional[datetime] = None


class MonthExtAudit(BaseModel):
    action: str
    by_name: str
    at: datetime
    reason: Optional[str] = None


class MonthExtInfo(BaseModel):
    """Stored on the policy (policies.month_ext) — the policy-linked allocation record."""
    accounting_month: str
    issue_date: Optional[str] = None  # policy issued date if printed, else risk start date (never changed)
    issue_source: Optional[str] = None  # "Policy issued date" | "Risk start date"
    uploaded_at: datetime  # actual upload timestamp (= created_at)
    original_month: str  # month the upload falls in
    status: ExtStatus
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
    needs_verification: int = 0
    not_eligible: int = 0
    rejected: int = 0


class MonthExtOverview(BaseModel):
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


class ManualMoveIn(BaseModel):
    """Admin override: put specific policies (by policy number) in an accounting month, outside the extension window / issue-date rule."""
    policy_numbers: List[str] = Field(min_length=1, max_length=200)
    month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    reason: str = Field(min_length=3, max_length=300)
