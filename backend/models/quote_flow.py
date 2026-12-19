"""Quotation workflow (Phase 1): document upload + AI OCR verification, Quote Request to Backoffice, in-app notifications."""
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

DocSlot = Literal["rc_front", "rc_back", "previous_policy", "kyc", "pan", "aadhaar", "staff_bus_permit", "fitness", "permit", "puc", "invoice", "inspection", "other"]
QRStatus = Literal["open", "working", "info_needed", "completed", "cancelled"]


class DocFile(BaseModel):
    id: str
    slot: DocSlot
    file_name: str
    size: int
    mime: str
    ocr_status: Literal["none", "pending", "done", "failed"] = "pending"  # "none" = normal upload, no AI reading (Quotation page)
    ocr_error: Optional[str] = None
    doc_type: Optional[str] = None  # what the AI says the document is
    uploaded_at: str
    uploaded_by_name: Optional[str] = None


class OcrField(BaseModel):
    key: str
    label: str
    group: Literal["vehicle", "previous", "other"]
    value: Optional[str] = None  # current value (correction wins over the AI value)
    original: Optional[str] = None  # value read by the AI
    confidence: Optional[float] = None
    source: Optional[str] = None  # file name the AI value came from
    corrected: bool = False
    missing: bool = False
    uncertain: bool = False  # confidence < 0.7


class DocBundle(BaseModel):
    id: str
    owner_id: str
    agent_id: Optional[str] = None
    files: List[DocFile] = []
    fields: List[OcrField] = []
    processing: bool = False
    verified: bool = False
    verified_at: Optional[str] = None
    verified_by_name: Optional[str] = None
    created_at: str


class BundleIn(BaseModel):
    agent_id: Optional[str] = None


class FieldsIn(BaseModel):
    values: Dict[str, Optional[str]]  # key → corrected value ("" / null = clear the correction)


class TimelineEvent(BaseModel):
    at: str
    by_name: str
    role: str
    event: str
    from_status: Optional[str] = None
    to_status: Optional[str] = None
    remarks: Optional[str] = None
    ref: Optional[str] = None


class QRMessage(BaseModel):
    id: str
    at: str
    by_id: str
    by_name: str
    role: str
    kind: Literal["query", "reply", "note", "internal"]  # internal = Backoffice-only note, never shown to the partner
    text: str


class EvidenceFile(BaseModel):
    id: str
    file_name: str
    mime: str
    uploaded_at: str
    uploaded_by_name: str


class QInspection(BaseModel):
    required: bool = False
    reasons: List[str] = []  # policy_expired / name_transfer / addon_unavailable / vehicle_age / underwriting / other
    other_reason: Optional[str] = None
    mode: Optional[Literal["self", "insurer_app", "vendor", "waiver"]] = None
    status: Literal["not_required", "pending", "in_progress", "completed", "recommended", "not_recommended", "waived"] = "not_required"
    remarks: Optional[str] = None
    evidence: List[EvidenceFile] = []
    updated_at: Optional[str] = None
    updated_by_name: Optional[str] = None


QQuoteStatus = Literal["calculated", "submitted_to_insurer", "response_pending", "external_received", "approval_pending", "approved", "rejected",
                       "ready_to_share", "shared", "partner_selected", "expired"]


class InsurerQuoteFile(BaseModel):
    id: str
    insurer: str
    idv: Optional[float] = None
    od_premium: Optional[float] = None
    tp_premium: Optional[float] = None
    addon_premium: Optional[float] = None
    gst: Optional[float] = None
    total_premium: float
    covers: List[str] = []
    policy_type: Optional[str] = None
    valid_until: Optional[str] = None
    file_name: Optional[str] = None
    has_file: bool = False
    uploaded_by_name: str
    uploaded_at: str
    method: Literal["external", "internal"] = "external"  # internal = calculated with the GI-MIS calculator; external = insurer's own quotation
    qstatus: QQuoteStatus = "external_received"  # per-insurer status (never one status for all insurers)
    product: Optional[str] = None
    calc_id: Optional[str] = None
    calc_number: Optional[str] = None
    breakdown: Optional[Dict[str, Any]] = None
    vehicle_snapshot: Optional[Dict[str, Any]] = None
    settings_version: Optional[int] = None
    insurer_ref: Optional[str] = None
    quote_date: Optional[str] = None
    remarks: Optional[str] = None
    inspection: QInspection = Field(default_factory=QInspection)
    approval_requested_at: Optional[str] = None
    shared_at: Optional[str] = None
    shared_by_name: Optional[str] = None


class QRCustomer(BaseModel):
    name: str = Field(min_length=2)
    mobile: Optional[str] = None
    email: Optional[str] = None
    customer_type: Literal["Individual", "Corporate"] = "Individual"


class QuoteRequestIn(BaseModel):
    agent_id: Optional[str] = None  # staff raising for a partner; partners = themselves
    bundle_id: Optional[str] = None
    customer: QRCustomer
    vehicle: Dict[str, Any]  # product_type, product_code, vehicle_status, reg_no, rto_code, registration_date, manufacture_year, make, model, fuel, cc, seating, gvw, policy_type, previous_ncb, claim_last_year, previous_policy_expiry …
    preferred_insurers: List[str] = []
    addons: List[str] = []
    remarks: Optional[str] = None
    priority: Literal["Normal", "High"] = "Normal"


class QRDetailsIn(BaseModel):
    customer: Optional[QRCustomer] = None
    vehicle: Optional[Dict[str, Any]] = None
    preferred_insurers: Optional[List[str]] = None
    addons: Optional[List[str]] = None
    remarks: Optional[str] = None
    priority: Optional[Literal["Normal", "High"]] = None


class QRMessageIn(BaseModel):
    kind: Literal["query", "reply", "note", "internal"]
    text: str = Field(min_length=1, max_length=2000)


class QRSelectIn(BaseModel):
    quote_id: str


class QRStatusIn(BaseModel):
    remarks: Optional[str] = None


class DocsRequestIn(BaseModel):
    slots: List[DocSlot]
    note: Optional[str] = None


class QuoteRequest(BaseModel):
    id: str
    number: str
    requested_docs: List[DocSlot] = []  # documents Backoffice asked the partner for (cleared as each is uploaded)
    missing_docs: List[str] = []  # optional documents for the product not uploaded at submission (shown to Backoffice)
    duplicate_of: List[str] = []  # open request numbers for the same Reg. No. when this one was submitted
    vehicle_verified: Optional[Dict[str, Any]] = None  # Backoffice-verified vehicle data (the original submitted `vehicle` is never changed)
    vehicle_verified_by_name: Optional[str] = None
    vehicle_verified_at: Optional[str] = None
    vehicle_history: List[Dict[str, Any]] = []  # [{at, by_name, changes: {field: [old, new]}}]
    doc_checks: Dict[str, "DocCheck"] = {}  # file id → verification
    shares: List["QRShare"] = []
    track_token: Optional[str] = None  # customer tracking link token (None = no link / turned off)
    agent_id: str
    agent_name: Optional[str] = None
    branch: Optional[str] = None
    created_by_id: str
    created_by_name: str
    bundle_id: Optional[str] = None
    customer: QRCustomer
    vehicle: Dict[str, Any]
    preferred_insurers: List[str] = []
    addons: List[str] = []
    remarks: Optional[str] = None
    priority: Literal["Normal", "High"] = "Normal"
    status: QRStatus
    assigned_to_id: Optional[str] = None
    assigned_to_name: Optional[str] = None
    assigned_at: Optional[str] = None
    quotes: List[InsurerQuoteFile] = []
    selected_quote_id: Optional[str] = None
    selected_at: Optional[str] = None
    selected_by_name: Optional[str] = None
    messages: List[QRMessage] = []
    timeline: List[TimelineEvent] = []
    created_at: str
    updated_at: str


class QRRow(BaseModel):
    id: str
    number: str
    customer_name: str
    reg_no: Optional[str] = None
    product: Optional[str] = None
    agent_name: Optional[str] = None
    assigned_to_name: Optional[str] = None
    priority: str
    status: QRStatus
    quotes: int
    selected_insurer: Optional[str] = None
    docs_pending: int = 0
    duplicate: bool = False
    created_at: str
    updated_at: str


class QRPage(BaseModel):
    items: List[QRRow]
    total: int
    counts: Dict[str, int]
    extra: Dict[str, int] = {}  # high / mine / unassigned / docs_pending among in-progress requests


class DupItem(BaseModel):
    id: Optional[str] = None  # hidden when the request belongs to another partner
    number: str
    status: str
    agent_name: Optional[str] = None
    created_at: str
    visible: bool


class DupList(BaseModel):
    items: List[DupItem]


class QuoteReadOut(BaseModel):
    insurer: Optional[str] = None
    idv: Optional[float] = None
    od_premium: Optional[float] = None
    tp_premium: Optional[float] = None
    addon_premium: Optional[float] = None
    gst: Optional[float] = None
    total_premium: Optional[float] = None
    covers: List[str] = []
    policy_type: Optional[str] = None


class Notification(BaseModel):
    id: str
    title: str
    body: Optional[str] = None
    link: Optional[str] = None
    kind: str
    read_at: Optional[str] = None
    created_at: str


class NotificationList(BaseModel):
    items: List[Notification]
    unread: int


class NotifReadIn(BaseModel):
    ids: List[str] = []  # empty = all mine


class DocRule(BaseModel):
    required: List[str] = []
    optional: List[str] = []


class DocRules(BaseModel):
    rules: dict[str, DocRule]
    slots: dict[str, str] = {}
    max_upload_mb: int = Field(15, ge=1, le=50)


class DocCheck(BaseModel):
    status: Literal["verified", "rejected"]
    remarks: Optional[str] = None
    by_name: str
    at: str


class QRShare(BaseModel):
    id: str
    at: str
    by_name: str
    quote_ids: List[str]
    insurers: List[str]
    documents: List[str] = []
    message: Optional[str] = None
    delivery: str = "Delivered in-app"


QuoteRequest.model_rebuild()


class VehicleVerifyIn(BaseModel):
    vehicle: Dict[str, Any]


class DocCheckIn(BaseModel):
    status: Literal["verified", "rejected"]
    remarks: Optional[str] = None


class CalcSaveIn(BaseModel):
    insurers: List[Dict[str, Any]] = Field(min_length=1, max_length=20)  # calculator InsurerInputs (validated by the calculator itself)


class CalcSkipped(BaseModel):
    insurer: str
    status: str
    reasons: List[str] = []


class CalcSaveOut(BaseModel):
    request: QuoteRequest
    calc_number: str
    saved: List[str]
    skipped: List[CalcSkipped]


class QStatusIn(BaseModel):
    status: Literal["submitted_to_insurer", "response_pending", "approval_pending", "approved", "rejected", "ready_to_share"]
    remarks: Optional[str] = None


class InspectionIn(BaseModel):
    required: bool
    reasons: List[Literal["policy_expired", "name_transfer", "addon_unavailable", "vehicle_age", "underwriting", "other"]] = []
    other_reason: Optional[str] = None
    mode: Optional[Literal["self", "insurer_app", "vendor", "waiver"]] = None
    status: Literal["not_required", "pending", "in_progress", "completed", "recommended", "not_recommended", "waived"] = "not_required"
    remarks: Optional[str] = None


class ShareIn(BaseModel):
    quote_ids: List[str] = Field(min_length=1)
    message: Optional[str] = Field(default=None, max_length=2000)


class TrackLinkOut(BaseModel):
    token: str
    path: str  # /track/<token> — the frontend builds the full URL from its own origin


class TrackStep(BaseModel):
    label: str
    done: bool
    at: Optional[str] = None


class TrackQuote(BaseModel):
    id: str
    insurer: str
    total_premium: float
    od_premium: Optional[float] = None
    tp_premium: Optional[float] = None
    addon_premium: Optional[float] = None
    gst: Optional[float] = None
    idv: Optional[float] = None
    covers: List[str] = []
    policy_type: Optional[str] = None
    valid_until: Optional[str] = None
    selected: bool = False


class TrackOut(BaseModel):
    number: str
    customer_name: str
    product: Optional[str] = None
    reg_no: Optional[str] = None
    status: str  # customer-friendly
    cancelled: bool = False
    steps: List[TrackStep]
    quotes: List[TrackQuote]
    can_select: bool = False  # customer may pick / change until policy issuance starts
    selected_by_customer: bool = False
    updated_at: str


class TrackSelectIn(BaseModel):
    quote_id: str
    note: Optional[str] = Field(default=None, max_length=500)
