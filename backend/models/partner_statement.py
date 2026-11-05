"""Partner Premium Statement — premium the partner owes Srishvision (Cash / Partial policies), carried across periods.

Completely separate from commission receivable / payable and from the Srishvision → broker/insurer remittance ledger.
Saved statements are immutable snapshots (later payments never rewrite them)."""

import uuid
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

from models.common import UtcDatetime, now_utc

AdjStatus = Literal["pending", "approved", "rejected"]


class PartnerStatementIn(BaseModel):
    partner_id: str
    period_from: str  # YYYY-MM-DD
    period_to: str
    as_of: Optional[str] = None  # default = period_to


class PolicyLine(BaseModel):
    policy_id: str
    policy_number: Optional[str] = None
    reg_no: Optional[str] = None
    insured_name: Optional[str] = None
    insurer: Optional[str] = None
    policy_date: str  # issue date printed on the policy (upload date when it is missing) — never changed by later payments
    date_source: Literal["issue", "upload"] = "issue"
    payment_mode: Optional[str] = None
    premium: float
    paid: float = 0  # paid up to the line's cut-off (opening: before the period; closing: up to as-of)
    outstanding: float


class ReceiptAllocation(BaseModel):
    policy_id: str
    policy_number: Optional[str] = None
    reg_no: Optional[str] = None
    policy_date: str
    amount: float


class Receipt(BaseModel):
    key: str  # settlement id or payment entry id
    paid_on: str
    mode: str
    reference: Optional[str] = None
    received_by: Optional[str] = None
    amount: float  # allocated to this partner's policies in this statement
    receipt_total: Optional[float] = None  # whole receipt incl. any on-account (unallocated) part
    on_account: float = 0
    allocations: List[ReceiptAllocation] = []


class OffsetAllocation(BaseModel):
    policy_id: str
    policy_number: Optional[str] = None
    policy_date: str
    before: float  # premium outstanding before the offset
    amount: float
    after: float


class OffsetLine(BaseModel):
    """Commission offset applied in the period: commission of one policy settled against open premium (oldest first)."""
    id: str
    ref: str
    offset_on: str
    source_policy_id: str
    source_policy_number: Optional[str] = None
    source_policy_date: str
    eligible_commission: float
    offset_amount: float  # counted in this statement
    commission_remaining: float  # still payable to the partner
    outstanding_before: float
    outstanding_after: float
    status: str = "active"
    allocations: List[OffsetAllocation] = []


class OffsetEvent(BaseModel):
    at: UtcDatetime
    action: Literal["applied", "reversed"]
    by_name: str
    reason: Optional[str] = None
    offset_id: str
    ref: str
    source_policy_number: Optional[str] = None
    amount: float
    applied_to: List[str] = []  # policy numbers settled


class OffsetAlert(BaseModel):
    id: str
    offset_id: str
    ref: str
    agent_id: str
    agent_name: Optional[str] = None
    source_policy_number: Optional[str] = None
    cleared_policy_number: Optional[str] = None
    cleared_policy_date: str
    cleared_amount: float
    offset_amount: float
    created_at: UtcDatetime
    read: bool = False


class PremiumAdjustmentIn(BaseModel):
    partner_id: str
    policy_id: Optional[str] = None
    date: str  # YYYY-MM-DD
    amount: float  # + increases outstanding, − reduces it
    reason: str = Field(min_length=5, max_length=500)


class PremiumAdjustment(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    partner_id: str
    partner_name: str
    policy_id: Optional[str] = None
    policy_number: Optional[str] = None
    date: str
    amount: float
    reason: str
    status: AdjStatus
    created_by_id: str
    created_by_name: str
    created_by_role: str
    created_at: UtcDatetime = Field(default_factory=now_utc)
    decided_by_name: Optional[str] = None
    decided_at: Optional[UtcDatetime] = None
    decision_note: Optional[str] = None


class AdjustmentDecision(BaseModel):
    note: Optional[str] = None


class PartnerStatement(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    number: Optional[str] = None  # set when saved (PS-YYYYMM-0001)
    saved: bool = False
    partner_id: str
    partner_name: str
    partner_code: str
    period_from: str
    period_to: str
    as_of: str
    opening_lines: List[PolicyLine] = []
    opening_adjustments: float = 0  # approved adjustments dated before the period
    opening_total: float = 0
    issued_lines: List[PolicyLine] = []
    issued_total: float = 0
    receipts: List[Receipt] = []
    payments_total: float = 0
    offsets: List[OffsetLine] = []  # commission offsets applied in the period (separate from cash receipts)
    offsets_total: float = 0
    adjustments: List[PremiumAdjustment] = []  # approved, dated in the period … as-of
    adjustments_total: float = 0
    closing_lines: List[PolicyLine] = []
    closing_adjustments: float = 0  # all approved adjustments up to as-of (opening + period)
    closing_total: float = 0
    pending_adjustments: int = 0  # awaiting Admin approval — NOT counted
    generated_by_name: Optional[str] = None
    generated_at: UtcDatetime = Field(default_factory=now_utc)
    emails: List["StatementEmail"] = []  # every send of this saved statement


class StatementEmail(BaseModel):
    to: str
    sent_by_name: str
    sent_at: UtcDatetime = Field(default_factory=now_utc)
    email_id: Optional[str] = None


class PartnerStatementSummary(BaseModel):
    id: str
    number: str
    partner_id: str
    partner_name: str
    partner_code: str
    period_from: str
    period_to: str
    as_of: str
    opening_total: float
    issued_total: float
    payments_total: float
    offsets_total: float = 0
    adjustments_total: float
    closing_total: float
    generated_by_name: Optional[str] = None
    generated_at: UtcDatetime
    last_emailed_at: Optional[UtcDatetime] = None
    last_emailed_to: Optional[str] = None


class AllPartnerRow(BaseModel):
    partner_id: str
    partner_name: str
    partner_code: str
    partner_email: Optional[str] = None
    opening_total: float
    issued_total: float
    payments_total: float
    offsets_total: float = 0
    adjustments_total: float
    closing_total: float
    pending_adjustments: int = 0


class AllPartnerSummary(BaseModel):
    period_from: str
    period_to: str
    as_of: str
    rows: List[AllPartnerRow] = []  # partners with any activity or balance
    totals: AllPartnerRow


class PartnerStatementMeta(BaseModel):
    today: str
    month_start: str
    prev_month_start: str
    prev_month_end: str
    can_approve: bool  # admin


PartnerStatement.model_rebuild()
