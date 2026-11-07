"""Payables Update — partner Rate Cards. A card holds one payable % (or points below the receivable) per product; saving it
writes ordinary payable rules for every partner on it — one per matching receivable rule, with that rule's conditions."""
import uuid
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field

from models.commission import GridUploadResult
from models.common import now_utc


class CardRow(BaseModel):
    product_type: str = Field(min_length=1)
    product: Optional[str] = None  # None = every product of the type
    mode: Literal["rate", "margin"] = "rate"  # rate = payable % · margin = points below each receivable rule
    od_percent: Optional[float] = Field(default=None, ge=0, le=100)
    tp_percent: Optional[float] = Field(default=None, ge=0, le=100)
    net_percent: Optional[float] = Field(default=None, ge=0, le=100)
    margin: Optional[float] = Field(default=None, ge=0, le=100)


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


class RateCard(RateCardIn):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    created_at: str = Field(default_factory=lambda: now_utc().isoformat())
    updated_at: str = Field(default_factory=lambda: now_utc().isoformat())


class CardCeiling(BaseModel):
    product_type: str
    product: Optional[str] = None
    rules: int = 0  # receivable rules this row applies to
    text: str = "no receivable rule"  # e.g. "Net 12–51%"
    od_max: Optional[float] = None
    tp_max: Optional[float] = None
    net_max: Optional[float] = None


class RateCardView(RateCard):
    members: int = 0  # incl. default-card partners
    ceilings: List[CardCeiling] = []


class CardApplyOut(BaseModel):
    preview: bool
    batch_id: Optional[str] = None
    partners: int = 0
    rules: GridUploadResult
    ended: List[str] = []  # card rules stopped (partner moved off / product removed)
