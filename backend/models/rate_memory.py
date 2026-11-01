import uuid
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

from models.common import UtcDatetime, now_utc


class MemoryAddon(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    basis: Literal["rate", "fixed", "unknown"] = "unknown"  # rate = % of IDV (reusable on a new IDV); fixed = flat ₹ (never blindly reused)
    rate_percent: Optional[float] = Field(default=None, ge=0, le=100)
    premium: Optional[float] = Field(default=None, ge=0)  # as printed on the source quotation (reference only)


class RateMemoryIn(BaseModel):
    """Verified conditions + rates. Every matching condition is mandatory — IDV is stored for reference only (never matched)."""
    insurer: str = Field(min_length=2, max_length=120)
    product_type: Literal["Private Car", "Two Wheeler", "PCV", "GCV", "Misc D"]
    product_code: str = Field(min_length=2, max_length=80)  # subcategory, e.g. "Private Car Package", "PCV - 3W Auto"
    policy_type: Literal["Package", "SAOD", "SATP"]
    age_slab_min: float = Field(ge=0, le=99)  # insurer-specific year-capping slab, e.g. 0–1, 1–2 … 5–99
    age_slab_max: float = Field(gt=0, le=99)
    mfg_year: Optional[str] = None
    age_calc_date: Optional[str] = None  # date the vehicle age was worked out on (quote date)
    ncb_applicable: bool
    ncb_percent: float = Field(default=0, ge=0, le=65)
    zone: Literal["A", "B", "C"]
    make: str = Field(min_length=1, max_length=60)
    model: str = Field(min_length=1, max_length=80)
    variant: Optional[str] = Field(default=None, max_length=80)
    fuel: Literal["Petrol", "Diesel", "CNG", "LPG", "Electric", "Hybrid"]
    od_discount_percent: Optional[float] = Field(default=None, ge=0, le=95)
    basic_od_rate_percent: Optional[float] = Field(default=None, ge=0, le=20)
    loading_details: Optional[str] = Field(default=None, max_length=300)
    other_discounts: Optional[str] = Field(default=None, max_length=300)
    basic_tp_premium: Optional[float] = Field(default=None, ge=0)
    addons: List[MemoryAddon] = []
    reg_no: Optional[str] = None
    rto_code: Optional[str] = None  # RTO of the source quote (else read from reg_no)
    rto_base: Optional[str] = None  # set by the server from App Master RTO groups / zones (e.g. Chennai, Coimbatore, ROTN)
    idv: Optional[float] = None  # reference only
    source_ref: Optional[str] = Field(default=None, max_length=200)  # insurer quote / tariff reference + file name
    rate_source: Optional[str] = Field(default=None, max_length=120)  # e.g. "Insurer quotation PDF", "Portal screenshot"
    verification_date: Optional[str] = None
    original_extracted: Optional[Dict[str, Any]] = None  # raw OCR output kept for audit


class RateMemoryHistory(BaseModel):
    at: UtcDatetime
    by_name: str
    action: str
    changes: Dict[str, Any] = {}


class RateMemory(RateMemoryIn):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    status: Literal["approved"] = "approved"
    verified_by_name: str
    verified_at: UtcDatetime = Field(default_factory=now_utc)
    history: List[RateMemoryHistory] = []


class RateMemoryPage(BaseModel):
    items: List[RateMemory]
    total: int


class ExtractOut(BaseModel):
    doc_kind: str = "other"
    vehicle: Dict[str, Any] = {}
    previous_policy: Dict[str, Any] = {}
    quote: Dict[str, Any] = {}
    addons: List[Dict[str, Any]] = []
    file_name: str = ""


class MatchIn(BaseModel):
    insurer: Optional[str] = None
    product_type: Optional[str] = None
    product_code: Optional[str] = None
    policy_type: Optional[str] = None
    vehicle_age: Optional[float] = None
    ncb_applicable: Optional[bool] = None
    ncb_percent: Optional[float] = None
    zone: Optional[str] = None
    make: Optional[str] = None
    model: Optional[str] = None
    variant: Optional[str] = None
    fuel: Optional[str] = None
    rto_code: Optional[str] = None  # quote RTO (or reg no) → RTO Base via App Master
    reg_no: Optional[str] = None


class MatchOut(BaseModel):
    status: Literal["match", "no_match", "insufficient"]
    message: str
    rto_base: Optional[str] = None  # the quote's RTO Base that was compared
    missing: List[str] = []
    matches: List[RateMemory] = []
