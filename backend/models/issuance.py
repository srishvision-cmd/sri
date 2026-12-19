"""Quotation workflow Phase 2: quote confirmation → Policy Issuance Request, insurer-specific inspection (self photos 6–14 / insurer app link / none)."""
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

InspMethod = Literal["self", "app", "vendor", "waiver"]  # self photos · insurer link (Backoffice shares in app) · vendor arranged by Backoffice · waiver (auto)
InspCondition = Literal["always", "break_in", "never"]
InspStatus = Literal["not_required", "undecided", "choose", "photos_pending", "photos_submitted", "link_requested", "link_sent", "vendor_pending", "vendor_arranged",
                     "completed", "not_recommended"]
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
    options: List[InspMethod] = ["self", "vendor", "app"]  # inspection types partners may pick when the previous policy has expired
    option_users: Dict[str, List[str]] = {}  # option → partner ids allowed (missing / empty = all partners)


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
    uploaded_by_id: Optional[str] = None
    uploaded_by_name: Optional[str] = None
    review: Optional[Literal["accepted", "rejected"]] = None  # Backoffice verification, per photo
    review_reason: Optional[str] = None
    reviewed_by_name: Optional[str] = None
    reviewed_at: Optional[str] = None


class PhotoReviewIn(BaseModel):
    status: Literal["accepted", "rejected"]
    reason: Optional[str] = Field(default=None, max_length=300)


class PhotoReturnIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)  # what the partner must do (replace rejected / add more photos)
    views: List[str] = []  # additional views requested


class InspLink(BaseModel):
    link_url: Optional[str] = None
    reference: Optional[str] = None
    sent_via: Optional[str] = None
    sent_to: Optional[str] = None
    delivery: Optional[str] = None
    by_name: Optional[str] = None
    at: Optional[str] = None


class VendorInfo(BaseModel):
    vendor_name: Optional[str] = None
    status_text: str
    tat_hours: Optional[float] = None
    tat_due: Optional[str] = None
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
    photo_history: List[Dict[str, Any]] = []  # removed / replaced photos (audit; files are kept)
    photo_request: Optional[str] = None  # Backoffice asked the partner for replacements / more photos
    photo_request_by_name: Optional[str] = None
    photo_request_at: Optional[str] = None
    link: Optional[InspLink] = None
    completed_by_name: Optional[str] = None
    completed_at: Optional[str] = None
    remarks: Optional[str] = None
    vendor: Optional[VendorInfo] = None
    outcome: Optional[Literal["recommended", "not_recommended"]] = None  # Backoffice verdict (waiver = recommended automatically)
    outcome_reason: Optional[str] = None
    outcome_by_name: Optional[str] = None
    outcome_at: Optional[str] = None
    history: List[Dict[str, object]] = []  # earlier attempts (re-inspection after Not Recommended)


class Payment(BaseModel):
    mode: Optional[str] = None  # Cheque / On-spot / Cash (older: Online / Bank transfer …)
    reference: Optional[str] = None
    amount: Optional[float] = None
    date: Optional[str] = None
    received_by: Optional[str] = None
    proof_name: Optional[str] = None  # cheque copy / on-spot screenshot
    recorded_by_name: Optional[str] = None
    recorded_at: Optional[str] = None


class InspChooseIn(BaseModel):
    method: InspMethod


class VendorIn(BaseModel):
    vendor_name: Optional[str] = None
    status_text: str = Field(min_length=2, max_length=200)
    tat_hours: Optional[float] = Field(None, ge=0, le=720)


class OutcomeIn(BaseModel):
    recommended: bool
    reason: Optional[str] = None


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
    agent_code: Optional[str] = None  # partner login code, filled on read
    confirmed_by_id: Optional[str] = None  # policy initiator (with the partner, the only one who uploads Self Inspection photos)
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
    stage: Optional[Literal["working", "waiting_approval", "issued"]] = None  # Backoffice progress after submission (insurer approval, never internal)
    final: "FinalPolicy" = Field(default_factory=lambda: FinalPolicy())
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
    sent_via: Literal["In app", "WhatsApp", "SMS", "Email", "Phone call", "Insurer sent directly"]
    sent_to: Optional[str] = None


class InspDecideIn(BaseModel):
    method: Optional[InspMethod] = None  # None = not required
    reason: str = Field(min_length=3)


class RemarksIn(BaseModel):
    remarks: Optional[str] = None


# ---------------- Phase 3: requester documents · final issued policy → Policy MIS ----------------
PirStage = Literal["working", "waiting_approval", "issued"]


class PirDoc(BaseModel):
    """One document attached to the request (partner documents, inspection photos, final policy files)."""
    id: str
    source: Literal["partner", "inspection", "final"]
    doc_type: str  # RC Front / Previous Insurance Policy / Inspection photo – Front / Final issued policy …
    file_name: str
    mime: str
    uploaded_at: Optional[str] = None
    uploaded_by_name: Optional[str] = None
    ocr_status: Optional[str] = None  # pending / done / failed / not applicable (None)
    verified: Optional[bool] = None
    previewable: bool = True


class FinalFile(BaseModel):
    id: str
    kind: Literal["policy", "other"]
    file_name: str
    mime: str
    size: int
    uploaded_at: str
    uploaded_by_name: str
    superseded: bool = False  # an earlier final policy file replaced by a re-upload (kept for audit)


class FinalField(BaseModel):
    key: str
    label: str
    group: Literal["policy", "customer", "vehicle", "premium"]
    value: Optional[str] = None  # current (correction wins)
    original: Optional[str] = None  # read by AI OCR
    confidence: Optional[float] = None
    source: Optional[str] = None  # file name
    request_value: Optional[str] = None  # value on the Policy Issuance Request (where it has one)
    mismatch: bool = False
    critical: bool = False  # mismatch / missing on a critical field → needs explicit confirmation
    required: bool = False
    corrected: bool = False


class FinalPolicy(BaseModel):
    files: List[FinalFile] = []
    ocr_status: Literal["none", "processing", "done", "failed"] = "none"
    ocr_error: Optional[str] = None
    ocr_at: Optional[str] = None
    fields: List[FinalField] = []
    status: Literal["none", "uploaded", "ocr_processing", "ocr_failed", "verification_pending", "submitted", "mis_updated", "linked"] = "none"
    mis_policy_id: Optional[str] = None
    mis_status: Optional[str] = None  # Policy MIS record status after the save (verified / extracted = pending MIS review)
    mis_note: Optional[str] = None
    submitted_by_name: Optional[str] = None
    submitted_at: Optional[str] = None


class FinalFieldsIn(BaseModel):
    values: Dict[str, Optional[str]]


class FinalSubmitIn(BaseModel):
    payment_mode: Literal["Cash", "Online", "Cheque"] = "Online"
    cheque_number: Optional[str] = None
    broker_id: Optional[str] = None  # required when the partner has no default broker (and brokers exist)
    confirm_mismatch: bool = False  # Backoffice confirms the highlighted mismatches / missing values are correct
    note: Optional[str] = None


class MisMatch(BaseModel):
    policy_id: str
    policy_number: Optional[str] = None
    insurer: Optional[str] = None
    reg_no: Optional[str] = None
    insured_name: Optional[str] = None
    agent_name: Optional[str] = None
    status: str
    has_file: bool = False
    reason: str


class FinalSubmitOut(BaseModel):
    result: Literal["created", "duplicate", "already"]
    pir: IssuanceRequest
    match: Optional[MisMatch] = None


class LinkExistingIn(BaseModel):
    policy_id: str
    note: Optional[str] = None


class StageIn(BaseModel):
    stage: PirStage
    remarks: Optional[str] = None



QueueBucket = Literal["all", "with_partner", "new", "working", "waiting_approval", "issued", "mis_pending", "completed"]


class QueueRow(BaseModel):
    id: str
    number: str
    quote_ref: str
    bucket: str
    customer_name: Optional[str] = None
    reg_no: Optional[str] = None
    insurer: str
    product: Optional[str] = None
    total_premium: float
    agent_id: Optional[str] = None
    agent_name: Optional[str] = None
    branch: Optional[str] = None
    inspection_status: str
    stage: Optional[str] = None
    final_status: str = "none"
    handled_by: List[str] = []  # Backoffice users this partner is assigned to (Users & Access)
    submitted_at: Optional[str] = None
    updated_at: str
    age_hours: Optional[float] = None  # since sent to Backoffice


class QueuePage(BaseModel):
    items: List[QueueRow]
    total: int
    page: int
    pages: int
    counts: Dict[str, int]
    insurers: List[str] = []


class Handlers(BaseModel):
    names: List[str] = []  # Backoffice users handling this request's partner ([] = any Backoffice user)
    can_process: bool = False


class BrokerDefault(BaseModel):
    broker_id: Optional[str] = None
    broker_name: Optional[str] = None
    required: bool = False  # brokers exist → one must be chosen when the partner has no default


IssuanceRequest.model_rebuild()
