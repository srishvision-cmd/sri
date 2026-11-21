"""Quotation workflow Phase 2: quote confirmation → Policy Issuance Request, insurer-specific inspection (self photos 6–14 / insurer app link / none)."""
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field

InspMethod = Literal["self", "app"]
InspCondition = Literal["always", "break_in", "never"]
InspStatus = Literal["not_required", "undecided", "photos_pending", "photos_submitted", "link_requested", "link_sent", "completed"]
DEFAULT_VIEWS = ["Front", "Rear", "Left side", "Right side", "Dashboard / Odometer", "Chassis / Engine No."]


class InspectionRuleIn(BaseModel):
    insurer: str = Field(min_length=2)
    product_type: str = "All"  # All / Two Wheeler / Private Car / PCV / GCV / Misc D
    condition: InspCondition = "break_in"  # always · only when the previous policy has expired (break-in) · never
    method: InspMethod = "self"  # how the inspection is done when it is required
    min_photos: int = Field(6, ge=6, le=14)
    max_photos: int = Field(14, ge=6, le=14)
    views: List[str] = DEFAULT_VIEWS
    notes: Optional[str] = None


class InspectionRule(InspectionRuleIn):
    id: str
    updated_by_name: Optional[str] = None
    updated_at: Optional[str] = None


class LockedQuote(BaseModel):
    insurer: str
    policy_type: Optional[str] = None
    idv: Optional[float] = None
    od_premium: Optional[float] = None
    tp_premium: Optional[float] = None
    addon_premium: Optional[float] = None
    gst: Optional[float] = None
    total_premium: float
    covers: List[str] = []
    valid_until: Optional[str] = None


class InspPhoto(BaseModel):
    id: str
    view: str
    file_name: str
    uploaded_at: str


class InspLink(BaseModel):
    link_url: Optional[str] = None
    reference: Optional[str] = None
    sent_via: Optional[str] = None
    sent_to: Optional[str] = None
    delivery: Optional[str] = None
    by_name: Optional[str] = None
    at: Optional[str] = None


class Inspection(BaseModel):
    method: Optional[InspMethod] = None  # None = not required / not decided
    status: InspStatus
    reason: str
    rule_id: Optional[str] = None
    min_photos: int = 6
    max_photos: int = 14
    views: List[str] = DEFAULT_VIEWS
    photos: List[InspPhoto] = []
    link: Optional[InspLink] = None
    completed_by_name: Optional[str] = None
    completed_at: Optional[str] = None
    remarks: Optional[str] = None


class Payment(BaseModel):
    mode: Optional[str] = None  # Online / Cheque / Cash / Customer pays insurer link …
    reference: Optional[str] = None
    amount: Optional[float] = None


class ConfirmIn(BaseModel):
    source: Literal["app", "qr"]
    calc_quote_id: Optional[str] = None  # App Quote: saved quotation + insurer
    insurer: Optional[str] = None
    quote_request_id: Optional[str] = None  # Quote Request: request + selected insurer quotation
    quote_id: Optional[str] = None


class IssuanceRequest(BaseModel):
    id: str
    number: str
    source: Literal["app", "qr"]
    quote_ref: str  # quotation number / quote request number
    calc_quote_id: Optional[str] = None
    calc_revision: Optional[int] = None
    quote_request_id: Optional[str] = None
    agent_id: str
    agent_name: Optional[str] = None
    branch: Optional[str] = None
    bundle_id: Optional[str] = None
    customer: Dict[str, Optional[str]]
    vehicle: Dict[str, object]
    quote: LockedQuote
    confirmed_by_name: str
    confirmed_at: str
    inspection: Inspection
    payment: Payment = Payment()
    status: Literal["confirmed", "open"]
    submitted_at: Optional[str] = None
    submitted_by_name: Optional[str] = None
    assigned_to_id: Optional[str] = None
    assigned_to_name: Optional[str] = None
    timeline: List[Dict[str, Optional[str]]] = []
    created_at: str
    updated_at: str


class IssuanceRow(BaseModel):
    id: str
    number: str
    quote_ref: str
    customer_name: Optional[str] = None
    reg_no: Optional[str] = None
    insurer: str
    total_premium: float
    agent_name: Optional[str] = None
    inspection_status: InspStatus
    status: str
    updated_at: str


class CustomerIn(BaseModel):
    name: Optional[str] = None
    mobile: Optional[str] = None
    email: Optional[str] = None
    address: Optional[str] = None


class LinkIn(BaseModel):
    link_url: Optional[str] = None
    reference: Optional[str] = None
    sent_via: Literal["WhatsApp", "SMS", "Email", "Phone call", "Insurer sent directly"]
    sent_to: Optional[str] = None


class InspDecideIn(BaseModel):
    method: Optional[InspMethod] = None  # None = not required
    reason: str = Field(min_length=3)


class RemarksIn(BaseModel):
    remarks: Optional[str] = None
