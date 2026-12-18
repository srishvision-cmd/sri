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
    kind: Literal["query", "reply", "note"]
    text: str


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
    kind: Literal["query", "reply", "note"]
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
