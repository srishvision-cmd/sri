"""Statement Register — Insurer / Broker commission statements (Excel / CSV) matched line-by-line to Policy MIS.
Statement date, declared period, accounting month and upload time are kept as separate fields; the original file is retained."""
from datetime import datetime
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

PartyType = Literal["insurer", "broker"]
LineResult = Literal["matched", "amount_differs", "not_in_mis", "duplicate_line", "no_policy_no"]
RegStatus = Literal["needs_mapping", "needs_period", "matched", "posted"]
MONTH = r"^\d{4}-(0[1-9]|1[0-2])$"


class StmtMapping(BaseModel):
    policy_number: str  # column header in the statement
    premium: Optional[str] = None
    commission: Optional[str] = None


class StmtMapIn(StmtMapping):
    accounting_month: str = Field(pattern=MONTH)


class StmtLine(BaseModel):
    row: int  # 1-based data row in the file
    policy_number: Optional[str] = None
    premium: Optional[float] = None
    commission: Optional[float] = None
    result: LineResult = "not_in_mis"
    policy_id: Optional[str] = None
    mis_premium: Optional[float] = None
    mis_commission: Optional[float] = None  # commission receivable as per Policy MIS
    mis_month: Optional[str] = None  # accounting month of the matched policy
    note: Optional[str] = None
    posted: bool = False


class StmtMissing(BaseModel):
    """In Policy MIS for this party and accounting month, but not on the statement."""
    policy_id: str
    policy_number: Optional[str] = None
    agent_name: Optional[str] = None
    gross_premium: Optional[float] = None
    mis_commission: Optional[float] = None


class StmtSummary(BaseModel):
    lines: int = 0
    matched: int = 0
    amount_differs: int = 0
    not_in_mis: int = 0
    duplicate_line: int = 0
    no_policy_no: int = 0
    missing_from_statement: int = 0
    statement_commission: float = 0.0
    mis_commission: float = 0.0
    posted_lines: int = 0
    received_total: float = 0.0


class StmtAudit(BaseModel):
    action: str
    by_name: str
    at: datetime


class StmtRegister(BaseModel):
    id: str
    number: str
    party_type: PartyType
    party_name: str
    statement_no: Optional[str] = None
    statement_date: Optional[str] = None  # YYYY-MM-DD, as printed
    period_from: Optional[str] = None  # declared statement period
    period_to: Optional[str] = None
    accounting_month: Optional[str] = None  # YYYY-MM (declared / chosen by Admin — never the upload date)
    status: RegStatus
    file_name: str
    uploaded_at: datetime
    uploaded_by_name: str
    headers: List[str] = []
    mapping: Optional[StmtMapping] = None
    summary: StmtSummary = StmtSummary()
    lines: List[StmtLine] = []
    missing: List[StmtMissing] = []
    history: List[StmtAudit] = []


class StmtRow(BaseModel):
    """List view (no lines)."""
    id: str
    number: str
    party_type: PartyType
    party_name: str
    statement_no: Optional[str] = None
    statement_date: Optional[str] = None
    period_from: Optional[str] = None
    period_to: Optional[str] = None
    accounting_month: Optional[str] = None
    status: RegStatus
    file_name: str
    uploaded_at: datetime
    uploaded_by_name: str
    summary: StmtSummary = StmtSummary()


class StmtPostIn(BaseModel):
    """Record commission received on the policies of these lines (default: every matched line)."""
    rows: List[int] = []
    received_on: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
