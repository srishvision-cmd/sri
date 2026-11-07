"""Payables Update — partner Rate Cards. A card holds one payable % (or points below the receivable) per product; saving it
writes ordinary payable rules for every partner on it — one per matching receivable rule, with that rule's conditions."""
import uuid
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field

from models.commission import GridUploadResult
from models.common import now_utc


class CardRow(BaseModel):
    insurer: Optional[str] = None  # None = the card's company (or all); set = this line only for that company (groups moved to cards)
    product_type: str = Field(min_length=1)
    product: Optional[str] = None  # None = every product of the type
    business_type: Optional[str] = None  # New / Renewal / Rollover / Used (None = all business) — the specific line wins
    mode: Literal["rate", "margin"] = "rate"  # rate = payable % · margin = points below each receivable rule
    od_percent: Optional[float] = Field(default=None, ge=0, le=100)
    tp_percent: Optional[float] = Field(default=None, ge=0, le=100)
    net_percent: Optional[float] = Field(default=None, ge=0, le=100)
    margin: Optional[float] = Field(default=None, ge=0, le=100)
    od_margin: Optional[float] = Field(default=None, ge=0, le=100)  # own points on OD / TP (blank = margin) — kept when a group moves to a card
    tp_margin: Optional[float] = Field(default=None, ge=0, le=100)
    override_reason: Optional[str] = Field(default=None, max_length=300)  # typed reason → payable may exceed the receivable


class RateCardIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    description: Optional[str] = Field(default=None, max_length=120)
    insurer: Optional[str] = None  # None = all companies
    broker_id: Optional[str] = None  # None = all brokers
    valid_from: str
    is_default: bool = False  # partners on no card (and in no partner group) follow this card
    rows: List[CardRow] = []
    partner_ids: List[str] = []
    overrides: Dict[str, List[CardRow]] = {}  # partner id → only the rows that differ from the card


class NextMonth(BaseModel):
    """'Copy to next month' draft: applied automatically on the 1st (daily job) or by the admin once that month starts."""
    valid_from: str
    change: float = 0  # +/− percentage points (rate lines move by it; points-below lines move the opposite way)
    rows: List[CardRow] = []
    overrides: Dict[str, List[CardRow]] = {}
    by_name: str = ""
    at: str = Field(default_factory=lambda: now_utc().isoformat())


class RateCard(RateCardIn):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    next_month: Optional[NextMonth] = None
    created_at: str = Field(default_factory=lambda: now_utc().isoformat())
    updated_at: str = Field(default_factory=lambda: now_utc().isoformat())


class CardCeiling(BaseModel):
    insurer: Optional[str] = None
    product_type: str
    product: Optional[str] = None
    business_type: Optional[str] = None
    rules: int = 0  # receivable rules this row applies to
    text: str = "no receivable rule"  # e.g. "Net 12–51%"
    od_max: Optional[float] = None
    tp_max: Optional[float] = None
    net_max: Optional[float] = None
    od_min: Optional[float] = None  # lowest receivable of the rules this row covers — a payable above it is refused on those rules
    tp_min: Optional[float] = None
    net_min: Optional[float] = None


class RateCardView(RateCard):
    members: int = 0  # incl. default-card partners
    ceilings: List[CardCeiling] = []


class CardApplyOut(BaseModel):
    preview: bool
    batch_id: Optional[str] = None
    partners: int = 0
    rules: GridUploadResult
    ended: List[str] = []  # card rules stopped (partner moved off / product removed)
    overrides: List[str] = []  # above-receivable lines saved with the admin's reason


class GroupMovePlan(BaseModel):
    group: str
    card: str
    partners: int
    rows: int
    skipped: List[str] = []  # margin lines a card cannot hold (business type / separate OD-TP points)
    exists: bool = False  # a card with this name already exists → skipped


class GroupMoveOut(BaseModel):
    preview: bool
    plans: List[GroupMovePlan]
    applied: List[str] = []  # "<card>: N new · M updated payable rules"


class PartnerUploadLine(BaseModel):
    partner: str  # username as in file
    name: Optional[str] = None
    card: Optional[str] = None
    action: Literal["join", "override", "unchanged", "error"]
    detail: str = ""


class PartnerUploadOut(BaseModel):
    preview: bool
    lines: List[PartnerUploadLine]
    applied: List[str] = []


class CopyMonthIn(BaseModel):
    change: float = Field(default=0, ge=-50, le=50)


class CopyMonthOut(BaseModel):
    cards: int
    valid_from: str
    applied: List[str] = []
