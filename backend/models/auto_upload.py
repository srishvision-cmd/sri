"""Receivables auto upload: one insurer file → receivable rules + RTO groups + declined RTO / model / vehicle entries."""
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

from models.commission import GridUploadResult


class AutoRule(BaseModel):
    """One generated receivable rule (same fields the rule form / Excel upload writes)."""
    include: bool = True
    name: str
    product_text: str = ""  # as printed in the file
    ptype: Optional[str] = None
    products: List[str] = []
    broker: Optional[str] = None  # broker name (existing, or created on save)
    gvw_min: Optional[float] = None
    gvw_max: Optional[float] = None
    vehicle_ages: List[str] = []
    age_max_years: Optional[float] = None  # SATP "upto 25 years": bands reach "Above 15 Years", this caps it at 25
    product_guess: Optional[str] = None  # product only inferred from the GVW slab → admin must confirm (rule unticked)
    cover: Literal["any", "package", "satp"] = "any"
    ncb: Literal["any", "with", "without"] = "any"
    rtos: List[str] = []
    rto_label: Optional[str] = None  # "Chennai Metro RTOs + Coimbatore Metro RTOs" / "TN, PY (state)"
    exclude_rtos: List[str] = []
    exclude_rto_label: Optional[str] = None
    makes: List[str] = []
    exclude_makes: List[str] = []
    exclude_new_makes: List[str] = []
    hazardous_less: Optional[float] = None
    dis_percent: Optional[float] = None
    od_percent: Optional[float] = None
    tp_percent: Optional[float] = None
    net_percent: Optional[float] = None
    odtp_percent: Optional[float] = None
    uw_remarks: Optional[str] = None
    conditions: List[str] = []  # decoded conditions in plain words
    unparsed: List[str] = []  # remark parts that could not be converted (also in Needs confirmation)
    source_ref: str = ""
    sheet: str = ""  # sheet / PDF table the rule came from — the upload screen's product picker works per sheet


class AutoZone(BaseModel):
    include: bool = True
    name: str = Field(min_length=1, max_length=40)
    rtos: List[str]
    source_ref: str = ""


class AutoDeclined(BaseModel):
    include: bool = True
    kind: Literal["rto", "model", "vehicle"]
    summary: str = ""
    product_type: Optional[str] = None
    products: List[str] = []
    rtos: List[str] = []
    makes: List[str] = []
    models: List[str] = []
    gvw_min: Optional[float] = None
    gvw_max: Optional[float] = None
    age_min: Optional[float] = None
    age_max: Optional[float] = None
    note: Optional[str] = None
    source_ref: str = ""


class AutoConfirm(BaseModel):
    source_ref: str
    text: str  # original text, verbatim
    reason: str
    suggestions: List[str] = []


class AutoCounts(BaseModel):
    receivable: int = 0
    payable: int = 0
    rto_groups: int = 0
    rto_group_codes: int = 0
    declined_rtos: int = 0
    declined_models: int = 0
    declined_vehicles: int = 0
    adjustments: int = 0
    needs_confirmation: int = 0


class AutoRead(BaseModel):
    file_name: str
    insurer: Optional[str] = None  # detected (admin can change)
    insurers: List[str] = []  # choices
    new_brokers: List[str] = []  # brokers in the file that do not exist yet → created on save
    rules: List[AutoRule] = []
    zones: List[AutoZone] = []
    declined: List[AutoDeclined] = []
    confirmations: List[AutoConfirm] = []
    notes: List[str] = []  # sections skipped / handled elsewhere
    counts: AutoCounts = AutoCounts()
    default_from: str  # 1st of the current month (IST)


class AutoApplyIn(BaseModel):
    file_name: str
    insurer: str = Field(min_length=1)
    valid_from: str
    preview: bool = True
    rules: List[AutoRule] = []
    zones: List[AutoZone] = []
    declined: List[AutoDeclined] = []


class AutoAction(BaseModel):
    label: str
    action: Literal["create", "update", "unchanged", "error"]
    detail: Optional[str] = None


class AutoApplyOut(BaseModel):
    preview: bool
    batch_id: Optional[str] = None
    rules: GridUploadResult
    zones: List[AutoAction] = []
    declined: List[AutoAction] = []
    brokers: List[AutoAction] = []
    rate_alerts: int = 0  # partner rate-change alerts created by this save
    alert_partners: int = 0


class AutoBatch(BaseModel):
    id: str
    file_name: str
    insurer: str
    valid_from: str
    by_name: str
    at: str
    summary: str
    rolled_back_at: Optional[str] = None
    can_rollback: bool = False


class AutoSynonyms(BaseModel):
    """Extra column headings → field (e.g. "Payout Grid %": "po"). Built-in synonyms always apply."""
    extra: dict[str, str] = {}
    fields: List[str] = []  # valid field names (read only)
