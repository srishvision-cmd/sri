from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field

from models.common import UtcDatetime

AddonBasis = Literal["percent", "flat"]  # % of IDV | Flat Amount
COND_KEYS = ["product_type", "product_code", "make", "model", "fuel", "age_band", "zone", "rto_base"]  # + insurer + cover → the memory key


class AddonCond(BaseModel):
    """Vehicle / eligibility conditions a saved add-on rate belongs to. Every one must match for auto-apply."""
    product_type: str
    product_code: Optional[str] = None
    make: Optional[str] = None
    model: Optional[str] = None
    fuel: Optional[str] = None
    age_band: Optional[str] = None
    zone: Optional[str] = None
    rto_code: Optional[str] = None  # quote RTO → RTO Base via App Master (raw codes need not be equal)
    rto_base: Optional[str] = None  # set by the server — never trusted from the client


class AddonHoldLine(BaseModel):
    cover: str = Field(min_length=1)  # cover name, or "Bundle: <name>" for an insurer's bundled add-on premium
    basis: AddonBasis
    portal_premium: float = Field(gt=0)  # % of IDV: portal add-on premium · Flat: the flat amount
    rate_percent: Optional[float] = Field(default=None, gt=0)  # % of IDV re-held from memory (no portal premium re-typed)


class AddonHoldIn(BaseModel):
    insurer: str = Field(min_length=1)
    cond: AddonCond
    portal_idv: Optional[float] = Field(default=None, gt=0)  # required for % of IDV lines
    lines: List[AddonHoldLine] = Field(min_length=1, max_length=40)
    quote_id: Optional[str] = None  # source quotation (rate data only — no document is stored)


class AddonMemory(BaseModel):
    id: str
    insurer: str
    cover: str
    basis: AddonBasis
    rate_percent: Optional[float] = None  # % of IDV only
    flat_amount: Optional[float] = None  # Flat only
    portal_idv: Optional[float] = None
    portal_premium: float
    product_type: str
    product_code: Optional[str] = None
    make: Optional[str] = None
    model: Optional[str] = None
    fuel: Optional[str] = None
    age_band: Optional[str] = None
    zone: Optional[str] = None
    rto_code: Optional[str] = None
    rto_base: Optional[str] = None
    source: str
    saved_by_name: str
    saved_at: UtcDatetime
    expires_on: Optional[str] = None  # YYYY-MM-DD — not applied after this date


class AddonMemoryEdit(BaseModel):
    """Admin edit in the Memory Manager (conditions stay — they are the key)."""
    basis: AddonBasis
    rate_percent: Optional[float] = Field(default=None, gt=0)
    flat_amount: Optional[float] = Field(default=None, gt=0)
    expires_on: Optional[str] = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")


class AddonMatchIn(BaseModel):
    cond: AddonCond
    insurers: List[str] = Field(min_length=1, max_length=20)


class AddonMatchLine(BaseModel):
    cover: str
    status: Literal["matched", "partial"]
    memory: AddonMemory
    differs: List[str] = []  # partial only: "Fuel (saved: Petrol)"
    rto_base: Optional[str] = None  # RTO Base compared for this insurer


class AddonMatchOut(BaseModel):
    by_insurer: Dict[str, List[AddonMatchLine]] = {}
    rto_base: Dict[str, Optional[str]] = {}  # insurer → the quote's RTO Base


class ExtractedCover(BaseModel):
    name: str
    premium: float


class ExtractedInsurer(BaseModel):
    insurer: str  # as printed
    matched_insurer: Optional[str] = None  # calculator insurer it maps to (None = not in the insurer list)
    idv: Optional[float] = None
    covers: List[ExtractedCover] = []  # covers priced separately
    addon_total: Optional[float] = None
    bundled_covers: List[str] = []  # only in the total → kept as one bundle, never split


class AddonExtractOut(BaseModel):
    file_name: str
    insurers: List[ExtractedInsurer] = []
