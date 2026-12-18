"""Motor Insurance Calculator models (collections: calc_masters, calc_settings, calc_insurers, calc_quotes, calc_audit, calc_pdf_log)."""
import uuid
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

from models.common import UtcDatetime, now_utc

CalcProduct = Literal["Two Wheeler", "Private Car", "PCV", "GCV", "Misc D"]
CALC_PRODUCTS = ["Two Wheeler", "Private Car", "PCV", "GCV", "Misc D"]
CalcPolicyType = Literal["Package", "SAOD", "SATP"]
Availability = Literal["available", "not_available", "unknown"]
ADDON_COVERS = ["Nil Depreciation", "Consumables", "Engine Protector", "Tyre Cover", "Return to Invoice", "Key Replacement", "Roadside Assistance"]
QuoteStatus = Literal["ok", "declined", "incomplete", "ineligible", "restricted"]
MASTER_KINDS = ["od_rates", "tp_rates", "od_discounts", "addon_rates", "addon_bundles", "rto_declines", "make_models", "eligibility", "pa_owner_rates", "unnamed_pa_rates", "tppd_discounts", "gvw_loadings", "pcv_capacity_loadings", "rto_zones", "gcv_insurer_rules"]
MasterKind = Literal["od_rates", "tp_rates", "od_discounts", "addon_rates", "addon_bundles", "rto_declines", "make_models", "eligibility", "pa_owner_rates", "unnamed_pa_rates", "tppd_discounts", "gvw_loadings", "pcv_capacity_loadings", "rto_zones", "gcv_insurer_rules"]
RtoProduct = Literal["Private Car", "Two Wheeler", "GCV", "GCV 3W", "PCV", "Misc D", "Tractor"]
RTO_PRODUCTS = ["Private Car", "Two Wheeler", "GCV", "GCV 3W", "PCV", "Misc D", "Tractor"]


class RtoZoneRow(BaseModel):
    """Product-wise RTO → geographical zone. The same RTO may sit in different zones for different products."""
    products: List[RtoProduct] = Field(min_length=1)
    state: str = Field(min_length=2)
    rto_code: str = Field(min_length=2)  # e.g. TN01, DL (Delhi series)
    rto_name: Optional[str] = None
    city: Optional[str] = None
    zone: Literal["A", "B", "C"]

    @field_validator("rto_code")
    @classmethod
    def _code(cls, v):
        return v.strip().upper().replace(" ", "").replace("-", "")

    @model_validator(mode="after")
    def _zone_allowed(self):
        two_zone = [p for p in self.products if p in TWO_ZONE_PRODUCTS]
        if self.zone == "C" and two_zone:
            raise ValueError(f"Zone C is not applicable to {', '.join(two_zone)} — only Zone A or B")
        return self


TWO_ZONE_PRODUCTS = ("Private Car", "Two Wheeler")  # Zone A / B only; every other product uses A / B / C


class PcvCapacityLoadingRow(BaseModel):
    """PCV OD loading by carrying capacity (passengers excl. driver): min_passengers < pax ≤ max_passengers → amount ₹, added to Basic OD before discount."""
    insurer: Optional[str] = None  # blank = all insurers; an insurer-specific row wins
    segments: List[str] = ["Bus", "School Bus"]  # PCV kinds it applies to (blank = all)
    min_passengers: int = Field(ge=0)
    max_passengers: int = Field(ge=1)
    amount: float = Field(ge=0)
    note: Optional[str] = None


class GcvInsurerRuleRow(BaseModel):
    """Insurer-specific GCV rule (from the insurer's worksheet) — matched on actual GVW + conditions; display / review only.
    Ranges inclusive as written. source_percent / remarks are preserved verbatim and NOT applied to any premium."""
    insurer: str = Field(min_length=1)
    rto_condition: List[str] = []  # state codes (TN) or RTO codes (TN01); blank = any
    gcv_class: Optional[Literal["LCV", "MCV", "HCV"]] = None
    min_gvw: float = Field(default=0, ge=0)
    max_gvw: Optional[float] = Field(default=None, ge=0)  # None = no upper limit ("above 50,000")
    min_age: Optional[float] = Field(default=None, ge=0)
    max_age: Optional[float] = Field(default=None, ge=0)
    makes: List[str] = []
    ncb: Literal["any", "with", "without"] = "any"
    hazardous: Literal["any", "yes", "no"] = "any"
    source_percent: Optional[str] = None  # e.g. "DIS % 35" — preserved, not applied
    remarks: Optional[str] = None  # e.g. "PO will be 5% less" — preserved, not applied
    source: Optional[str] = None  # sheet name / version

    @model_validator(mode="after")
    def _range(self):
        if self.max_gvw is not None and self.max_gvw < self.min_gvw:
            raise ValueError("GVW max must be ≥ GVW min")
        if self.min_age is not None and self.max_age is not None and self.max_age < self.min_age:
            raise ValueError("Age max must be ≥ age min")
        return self


class GvwLoadingRow(BaseModel):
    """GCV OD loading: amount_per_step ₹ for every step_kg (or part) of GVW above threshold_kg, added to the tariff Basic OD before discount / NCB.
    insurer None = default for every insurer; an insurer-specific row wins."""
    insurer: Optional[str] = None
    threshold_kg: float = Field(default=12000, ge=0)
    step_kg: float = Field(default=100, gt=0)
    amount_per_step: float = Field(default=27, ge=0)
    note: Optional[str] = None


# ---------- master rows (validated per kind; stored in calc_masters with kind + data) ----------
class OdRateRow(BaseModel):
    product_type: CalcProduct
    zone: Literal["A", "B", "C"]
    segment: Optional[str] = None  # GCV carrier (Public / Private) or PCV kind (Taxi / Bus / 3W); blank = any
    min_cc: float = 0  # CC (or kW for electric) band, inclusive lower / exclusive upper
    max_cc: float = 999999
    min_age: float = 0  # vehicle age in years band
    max_age: float = 99
    min_gvw: float = 0
    max_gvw: float = 9999999
    rate_percent: float = Field(ge=0, le=100)
    term_years: int = Field(default=1, ge=1, le=5)  # OD term; 3/5 = an approved long-term OD tariff (never derived from the 1-year rate)
    insurer: Optional[str] = None  # long-term rows: the insurer that approved it (blank = any insurer)
    min_passengers: int = Field(default=0, ge=0)  # PCV passenger slab (excl. driver): min < passengers ≤ max; 0 / 9999 = any
    max_passengers: int = Field(default=9999, ge=1)
    gcv_3w: Optional[bool] = None  # GCV only: True = 3-Wheeler goods, False = other GCV, blank = any
    electric: Optional[bool] = None  # True = electric only (e.g. E-Rickshaw), False = non-electric only, blank = any


class TpRateRow(BaseModel):
    product_type: CalcProduct
    label: str
    segment: Optional[str] = None
    electric: bool = False
    min_cc: float = 0
    max_cc: float = 999999
    min_gvw: float = 0
    max_gvw: float = 9999999
    min_seats: int = 0
    max_seats: int = 999
    premium: float = Field(ge=0)
    per_passenger: float = 0
    term_years: int = Field(default=1, ge=1, le=5)  # 1 = annual; 3 / 5 = long-term (bundled) TP


class OdDiscountRow(BaseModel):
    """Same condition fields as a Commission Grid rule — matched with the grid's own matcher (lib.commission.best_rule)."""
    insurer: str
    product_type: Optional[CalcProduct] = None
    name: Optional[str] = None
    products: List[str] = []
    rtos: List[str] = []
    ncb: Literal["any", "with", "without"] = "any"
    ncb_exact: Optional[float] = None  # optional exact CURRENT eligible NCB % (e.g. only 25%); None = any % within the NCB class
    cover: Literal["any", "package", "satp", "saod"] = "any"
    makes: List[str] = []
    model: Optional[str] = None
    fuel_types: List[str] = []
    vehicle_ages: List[str] = []
    business_types: List[str] = []
    cc_min: Optional[float] = None
    cc_max: Optional[float] = None
    gvw_min: Optional[float] = None
    gvw_max: Optional[float] = None
    seating_min: Optional[float] = None
    seating_max: Optional[float] = None
    discount_percent: float = Field(ge=0, le=95)
    source: str = "Insurer supplied"

    @field_validator("products", "rtos", "makes", "fuel_types", "vehicle_ages", "business_types", mode="before")
    @classmethod
    def _drop_all(cls, v):  # "All" in a condition list = no restriction (blank)
        return [x for x in (v or []) if str(x).strip() and str(x).strip().lower() != "all"]

    @field_validator("vehicle_ages")
    @classmethod
    def _age_bands(cls, v):
        from models.policy import AGE_BANDS
        bad = [a for a in v if a not in AGE_BANDS]
        if bad:
            raise ValueError(f"{', '.join(bad)} is not an age band — pick from: {', '.join(AGE_BANDS)}")
        return v

    @field_validator("ncb_exact", mode="before")
    @classmethod
    def _ncb_exact(cls, v):
        if v in (None, "", "any"):
            return None
        if float(v) not in (20, 25, 35, 45, 50):
            raise ValueError("Exact NCB % must be one of 20, 25, 35, 45 or 50")
        return float(v)

    @model_validator(mode="after")
    def _ncb_exact_class(self):
        if self.ncb_exact is not None and self.ncb == "without":
            raise ValueError("Exact NCB % cannot be combined with 'Without NCB' — choose NCB = with or any")
        return self


class PaOwnerRateRow(BaseModel):
    """Fixed ₹ PA to Owner premium per insurer; product_type None = All motor categories (a specific category wins over All)."""
    insurer: str
    product_type: Optional[CalcProduct] = None
    premium: float = Field(ge=0)


class UnnamedPaRateRow(BaseModel):
    insurer: str
    product_type: CalcProduct
    rate_per_10000: float = Field(ge=0)  # Rs per Rs 10,000 sum insured per seat


class TppdDiscountRow(BaseModel):
    insurer: Optional[str] = None  # blank = every insurer
    product_type: CalcProduct
    segment: Optional[str] = None  # PCV kind / GCV carrier; blank = any
    tppd_limit: str = "6000"
    discount: float = Field(ge=0)


class AddonRateRow(BaseModel):
    insurer: str
    product_type: CalcProduct
    cover: str = Field(min_length=2)  # built-in name or a custom add-on name typed by Admin (e.g. "EV Secure")
    availability: Availability = "available"
    rate_percent_idv: Optional[float] = Field(default=None, ge=0, le=100)
    flat_amount: Optional[float] = Field(default=None, ge=0)
    max_age: Optional[float] = None


class AddonBundleRow(BaseModel):
    insurer: str
    product_type: CalcProduct = "Private Car"
    name: str = Field(min_length=2)
    covers: List[str] = Field(min_length=1)
    rate_percent_idv: Optional[float] = Field(default=None, ge=0, le=100)
    flat_amount: Optional[float] = Field(default=None, ge=0)


class RtoDeclineRow(BaseModel):
    rto_code: str = Field(min_length=2)
    location: Optional[str] = None
    insurer: str  # one insurer — a decline never spreads to other companies
    product_type: CalcProduct
    policy_type: Optional[CalcPolicyType] = None  # None = all policy types of that product
    reason: str = Field(min_length=3)
    source: str = "Insurer circular"
    approval: Literal["pending", "approved", "rejected"] = "pending"


class MakeModelRow(BaseModel):
    product_type: CalcProduct
    make: str = Field(min_length=1)
    model: str = Field(min_length=1)
    variant: Optional[str] = None
    cc: Optional[float] = Field(default=None, ge=0)
    fuel: Optional[str] = None
    gvw: Optional[float] = Field(default=None, ge=0)  # GCV only
    seating: Optional[int] = Field(default=None, ge=1)  # PCV
    default_idv: Optional[float] = None

    @model_validator(mode="after")
    def _required_by_product(self):
        miss = [lbl for ok, lbl in [(bool((self.fuel or "").strip()), "Fuel type"),
                                    (self.product_type not in ("Private Car", "Two Wheeler", "PCV") or self.cc is not None, "CC / kW"),
                                    (self.product_type != "GCV" or self.gvw is not None, "GVW"),
                                    (self.product_type != "PCV" or self.seating is not None, "Seating capacity")] if not ok]
        if miss:
            raise ValueError(f"{', '.join(miss)} required for {self.product_type}")
        if self.product_type != "GCV":
            self.gvw = None
        return self


class EligibilityRow(BaseModel):
    insurer: Optional[str] = None  # None = every insurer
    product_type: CalcProduct
    max_age: Optional[float] = None
    min_cc: Optional[float] = None
    max_cc: Optional[float] = None
    max_gvw: Optional[float] = None
    note: Optional[str] = None


MASTER_MODELS = {"od_rates": OdRateRow, "tp_rates": TpRateRow, "od_discounts": OdDiscountRow, "addon_rates": AddonRateRow,
                 "addon_bundles": AddonBundleRow, "rto_declines": RtoDeclineRow, "make_models": MakeModelRow, "eligibility": EligibilityRow,
                 "pa_owner_rates": PaOwnerRateRow, "unnamed_pa_rates": UnnamedPaRateRow, "tppd_discounts": TppdDiscountRow, "gvw_loadings": GvwLoadingRow, "pcv_capacity_loadings": PcvCapacityLoadingRow, "rto_zones": RtoZoneRow, "gcv_insurer_rules": GcvInsurerRuleRow}


class MasterIn(BaseModel):
    data: dict
    effective_from: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    effective_to: Optional[str] = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    active: bool = True


class MasterRow(MasterIn):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    kind: MasterKind
    version: int = 1
    updated_by_name: Optional[str] = None
    updated_at: UtcDatetime = Field(default_factory=now_utc)


class CalcSettings(BaseModel):
    """Effective-dated tax / PA / liability rules (every save is a new version; quotes keep the version they used)."""

    @model_validator(mode="after")
    def _irda_kit_fixed(self):
        for k, val in IRDA_KIT.items():
            object.__setattr__(self, k, val)
        return self

    gst_od_percent: float = 18  # on net OD + add-ons
    gst_tp_gcv_percent: float = 5  # basic TP of GCV only
    gst_tp_other_percent: float = 18  # TP of every other product + PA / LL
    ncb_slabs: List[float] = [0, 20, 25, 35, 45, 50]
    pa_owner_premium: Dict[str, float] = {"Two Wheeler": 375, "Private Car": 375, "PCV": 375, "GCV": 375, "Misc D": 375}
    pa_owner_si: float = 1500000
    unnamed_pa_rate_per_10000: Dict[str, float] = {"Two Wheeler": 7, "Private Car": 5, "PCV": 6, "GCV": 6, "Misc D": 6}  # legacy (kept for old versions)
    unnamed_pa_per_lakh: float = 50  # GLOBAL Unnamed PA: ₹ per ₹1,00,000 SI per covered seat (all products except GCV)
    tw_pa_paid_driver: float = 50  # compulsory, Two Wheelers only
    ll_paid_driver: float = 50  # every product except GCV
    ll_employee_per_person: float = 50  # GCV legal liability to coolies / cleaners / employees, per person
    imt23_percent: float = 15  # IMT 23 rate
    kit_internal_od_loading_percent: float = 5  # PCV 3W internal (factory-fitted) CNG/LPG kit: % of vehicle Basic OD
    kit_external_od_rate_percent: float = 4  # PCV 3W external (retrofitted) kit: % of the declared kit IDV
    kit_undeclared_od_loading_percent: float = 5  # PCV 3W external kit with no declared kit IDV: % of vehicle Basic OD
    kit_loading_basis: Literal["before_discount", "after_discount"] = "before_discount"  # 5% internal / undeclared kit loading: on Basic OD before the OD discount (then discounted) or after it
    kit_loading_basis_by_insurer: Dict[str, Literal["before_discount", "after_discount"]] = {}  # per-insurer override of kit_loading_basis
    kit_tp_liability: float = 60  # PCV 3W CNG/LPG kit TP liability ₹ per year — compulsory, all insurers
    imt23_basis: Literal["base_od_after_discount", "gross_od"] = "base_od_after_discount"  # insurer calculator: base OD × 15% × (1 − OD discount %); gross_od = 15% of gross Basic OD
    imt23_basis_by_insurer: Dict[str, Literal["base_od_after_discount", "gross_od"]] = {}  # per-insurer override of imt23_basis
    tppd_restricted_discount: Dict[str, float] = {"Two Wheeler": 50, "Private Car": 100, "PCV": 150, "GCV": 200, "Misc D": 100}
    tppd_default_limit: str = "7.5 Lakh"
    zone_a_rtos: List[str] = ["TN01", "TN02", "TN03", "TN04", "TN05", "TN06", "TN07", "TN09", "TN10", "TN11", "TN12", "TN13", "TN14", "TN18", "TN22", "TN85",
                              "MH01", "MH02", "MH03", "MH04", "MH05", "MH12", "MH14", "DL", "KA01", "KA02", "KA03", "KA04", "KA05", "KA41", "KA50", "KA51", "KA53",
                              "TS07", "TS08", "TS09", "TS10", "TS11", "TS12", "TS13", "WB01", "WB02", "WB03", "WB04", "WB05", "WB06", "WB07", "WB08", "GJ01", "GJ27"]
    # PCV carrying more than 6 passengers has its own geography: A = Chennai, Delhi, Kolkata, Mumbai; B = other State Capitals; C = rest of India
    pcv_large_zone_a_rtos: List[str] = ["TN01", "TN02", "TN03", "TN04", "TN05", "TN06", "TN07", "TN09", "TN10", "TN11", "TN12", "TN13", "TN14", "TN18", "TN22", "TN85",
                                        "DL", "WB01", "WB02", "WB03", "WB04", "WB05", "WB06", "WB07", "WB08", "MH01", "MH02", "MH03", "MH47"]
    pcv_large_zone_b_rtos: List[str] = ["KA01", "KA02", "KA03", "KA04", "KA05", "KA41", "KA50", "KA51", "KA53", "TS07", "TS08", "TS09", "TS10", "TS11", "TS12", "TS13",
                                        "AP39", "AP16", "GJ18", "RJ14", "UP32", "MP04", "BR01", "OD02", "KL01", "CH01", "JH01", "CG04", "UK07", "HP03", "AS01",
                                        "GA01", "PY01", "JK01", "JK02", "AR01", "MN01", "ML05", "MZ01", "NL01", "SK01", "TR01"]
    pdf_footer: str = "Premium is indicative, subject to insurer underwriting and final policy terms."
    tax_verified: bool = False  # admin confirms current tax treatment before production use


# IRDA tariff — global CNG/LPG kit values, never editable (any value sent on save or stored in an old version is replaced)
IRDA_KIT = {"kit_internal_od_loading_percent": 5.0, "kit_external_od_rate_percent": 4.0, "kit_undeclared_od_loading_percent": 5.0, "kit_tp_liability": 60.0}


class SettingsDoc(CalcSettings):
    version: int = 1
    effective_from: str
    updated_by_name: Optional[str] = None
    updated_at: UtcDatetime = Field(default_factory=now_utc)


class Restriction(BaseModel):
    scope: Literal["global", "product"] = "global"
    product_types: List[CalcProduct] = []
    reason: str = Field(min_length=3)
    effective_from: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")


class CalcInsurerIn(BaseModel):
    status: Literal["active", "restricted"] = "active"
    restriction: Optional[Restriction] = None


class CalcInsurer(BaseModel):
    name: str
    status: Literal["active", "restricted"] = "active"
    restriction: Optional[Restriction] = None
    has_logo: bool = False
    modified_by_name: Optional[str] = None
    modified_at: Optional[UtcDatetime] = None


# ---------- quotation ----------
class VehicleDetails(BaseModel):
    product_type: CalcProduct
    product_code: Optional[str] = None  # Product Sub Category = existing Product Master code (same as Policy MIS product_category)
    policy_type: CalcPolicyType = "Package"
    customer_type: Literal["Individual", "Corporate"] = "Individual"
    customer_name: str = Field(min_length=2)
    mobile: Optional[str] = None
    email: Optional[str] = None
    address: Optional[str] = None
    reg_no: Optional[str] = None
    rto_code: Optional[str] = None
    rto_location: Optional[str] = None
    zone: Optional[Literal["A", "B", "C"]] = None  # derived from the RTO when blank
    make: Optional[str] = None
    model: Optional[str] = None
    variant: Optional[str] = None
    fuel: Optional[str] = None
    electric: bool = False
    cc: Optional[float] = None  # CC, or kW for electric
    seating: Optional[int] = None
    gvw: Optional[float] = None
    gvw_actual: Optional[float] = Field(default=None, ge=0)  # GCV: actual GVW (kg) from RC — insurer-specific GCV rule matching only
    gcv_class: Optional[Literal["LCV", "MCV", "HCV"]] = None  # GCV: as per RC / insurer sheet (never inferred)
    hazardous: Optional[bool] = None  # GCV: hazardous goods carrier
    pcv_kind: Literal["Taxi", "Bus", "School Bus", "3W"] = "Taxi"
    gcv_carrier: Literal["Public", "Private"] = "Public"
    manufacture_year: Optional[int] = None
    registration_date: Optional[str] = None  # YYYY-MM-DD; vehicle age uses it when given, else the manufacture year
    misc_class: Optional[Literal["Tractor", "Other Than Tractor"]] = None  # Misc D vehicle classification
    idv: Optional[float] = Field(default=None, ge=0)
    previous_ncb: float = 0
    claim_last_year: bool = False
    name_transfer: bool = False  # ownership transferred within the last 12 months → previous owner's NCB not carried
    engine_no: Optional[str] = None
    chassis_no: Optional[str] = None
    existing_tp_insurer: Optional[str] = None
    existing_tp_expiry: Optional[str] = None
    policy_start: Optional[str] = None
    policy_expired: Optional[bool] = None  # Yes/No on the form; replaces the expiry / start dates (kept for older quotes)
    expired_over_90: Optional[bool] = None  # asked when policy_expired: Yes → NCB lapsed (0%)
    previous_policy_expiry: Optional[str] = None  # YYYY-MM-DD; NCB 90-day renewal rule (gap to policy_start, blank start = today)
    cng_kit: bool = False  # PCV 3W Auto (non-electric): CNG / LPG kit fitted
    kit_type: Optional[Literal["Internal", "External"]] = None  # Internal = factory-fitted, External = retrofitted
    kit_idv: Optional[float] = Field(default=None, ge=0)  # External kit only: separately declared kit IDV (added to the total IDV)
    # New Vehicle: RTO Code required (Reg. No. optional) · Registered Vehicle: Reg. No. or RTO Code. None = quotes saved before this field (unchecked)
    vehicle_status: Optional[Literal["New", "Registered"]] = None
    ex_showroom: Optional[float] = Field(default=None, ge=0)  # ex-showroom price → IDV after IRDAI depreciation (IDV stays editable)

    @model_validator(mode="after")
    def _vehicle_id(self):
        rto, reg = (self.rto_code or "").strip(), (self.reg_no or "").strip()
        if self.vehicle_status == "New" and not rto:
            raise ValueError("New Vehicle: RTO Code is required")
        if self.vehicle_status == "Registered" and not rto and not reg:
            raise ValueError("Registered Vehicle: enter the Registration No. or the RTO Code")
        return self


class AddonPriceLine(BaseModel):
    """One insurer's pricing for one cover (or exact bundle): % of IDV keeps the held rate; Flat keeps the amount as entered."""
    basis: Literal["percent", "flat"] = "percent"
    portal_premium: Optional[float] = Field(default=None, ge=0)  # portal add-on premium (% basis) or the flat amount
    rate_percent: Optional[float] = Field(default=None, ge=0)  # held % of IDV (from portal premium ÷ portal IDV, or from memory)
    source: Literal["manual", "memory"] = "manual"
    memory_id: Optional[str] = None
    saved_at: Optional[str] = None
    saved_by_name: Optional[str] = None
    saved: bool = False  # matches what is in Insurer Quote Memory


class AddonPricing(BaseModel):
    """Display / entry state of the add-on pricing card — never used in rating; the estimates reach the quote via addon_premiums."""
    portal_idv: Optional[float] = Field(default=None, ge=0)
    calc_idv: Optional[float] = None  # customer IDV at the last Recalculate
    lines: Dict[str, AddonPriceLine] = {}


class InsurerInputs(BaseModel):
    insurer: str
    od_discount_percent: Optional[float] = Field(default=None, ge=0, le=95)  # Private Car: from the insurer portal / quote
    basic_od_override: Optional[float] = Field(default=None, ge=0)  # premium from the portal, when it differs from the tariff
    portal_final_premium: Optional[float] = Field(default=None, ge=0)  # typed from the insurer portal — only compared with the quote (match check), never used in rating
    # Internal quotation-level commercial concession (₹) typed by back office / admin — never used in rating, GST, NCB, commission or accounting;
    # only shown as Final Premium − Customer Discount = Total Payable by Customer when > 0
    customer_discount: Optional[float] = Field(default=None, ge=0)
    addon_premiums: Dict[str, float] = {}  # portal-derived add-on premium for THIS insurer quote
    addon_availability: Dict[str, Availability] = {}  # stored separately — never inferred from a premium
    selected_addons: List[str] = []
    bundle_id: Optional[str] = None
    pa_owner: bool = True
    pa_owner_si: Optional[float] = None
    unnamed_pa: bool = False
    unnamed_pa_si: float = 100000
    unnamed_pa_seats: Optional[int] = Field(default=None, ge=1, le=100)  # blank = vehicle seating
    tppd_restricted: bool = False
    ll_paid_driver: bool = True
    imt23: bool = False  # IMT 23 (GCV / PCV 3W Auto / PCV above 7 seats / Misc D only) — premium from the add-on master (cover "IMT 23") or portal
    ll_employees: int = Field(default=0, ge=0, le=50)  # GCV: legal liability to coolies / cleaners / employees (persons)
    override_decline: bool = False
    override_reason: Optional[str] = None
    addon_pricing: Optional[AddonPricing] = None


class Breakdown(BaseModel):
    base_od: float = 0  # tariff / portal Basic OD before GVW loading
    gvw_loading: float = 0  # GCV only, tariff-rated (never on a portal Basic OD, never on TP)
    capacity_loading: float = 0  # PCV carrying-capacity loading, tariff-rated only
    basic_od: float = 0  # adjusted Basic OD = base_od + gvw_loading
    od_discount: float = 0
    ncb: float = 0
    net_od: float = 0
    tp: float = 0
    tppd_discount: float = 0
    pa_owner: float = 0
    unnamed_pa: float = 0
    paid_driver: float = 0
    ll_employees: float = 0
    imt23: float = 0
    kit_od: float = 0  # PCV 3W CNG/LPG kit OD: internal loading / external declared-kit 4% / undeclared 5% (one of them, part of Adjusted Basic OD)
    kit_tp: float = 0  # PCV 3W CNG/LPG kit TP liability (common for every insurer)
    addons: float = 0
    addon_lines: Dict[str, float] = {}
    gst_od: float = 0
    gst_tp: float = 0
    gst: float = 0
    final_premium: float = 0


class InsurerQuote(BaseModel):
    insurer: str
    inputs: InsurerInputs
    status: QuoteStatus = "ok"
    reasons: List[str] = []
    breakdown: Breakdown = Field(default_factory=Breakdown)
    availability: Dict[str, Availability] = {}
    applied: dict = {}  # master rows / settings version used (frozen with the quote)
    commission: Optional[float] = None  # expected agent payable (existing payable grid) — stripped for unauthorised roles
    commission_rule: Optional[str] = None
    grid_rule: Optional[str] = None  # admin only: winning receivable rule (name · rate · from · source) or the declined reason
    lowest_premium: bool = False
    highest_commission: bool = False


class QuoteIn(BaseModel):
    vehicle: VehicleDetails
    insurers: List[InsurerInputs] = Field(min_length=1, max_length=20)
    agent_id: Optional[str] = None  # admin / back office quoting for a partner


class Revision(BaseModel):
    revision: int
    at: UtcDatetime = Field(default_factory=now_utc)
    by_name: str
    vehicle: dict
    quotes: List[dict]


class Conversion(BaseModel):
    status: Literal["not_checked", "not_found", "converted", "review"] = "not_checked"
    policy_id: Optional[str] = None
    policy_number: Optional[str] = None
    candidates: List[dict] = []
    checked_at: Optional[UtcDatetime] = None
    note: Optional[str] = None


class Quotation(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    number: str
    status: Literal["draft", "finalised"] = "draft"
    vehicle: VehicleDetails
    quotes: List[InsurerQuote]
    agent_id: Optional[str] = None
    agent_name: Optional[str] = None
    created_by_id: str
    created_by_name: str
    created_at: UtcDatetime = Field(default_factory=now_utc)
    updated_at: UtcDatetime = Field(default_factory=now_utc)
    revision: int = 1
    revisions: List[Revision] = []
    settings_version: int = 1
    conversion: Conversion = Field(default_factory=Conversion)
    verified_by_name: Optional[str] = None
    finalised_insurer: Optional[str] = None


class QuotePage(BaseModel):
    items: List[Quotation]
    total: int
    page: int
    size: int


class FinaliseIn(BaseModel):
    insurer: str


class PreviewOut(BaseModel):
    quotes: List[InsurerQuote]
    zone: str
    vehicle_age: Optional[float] = None


class CalcMeta(BaseModel):
    products: List[str] = CALC_PRODUCTS
    product_subcategories: Dict[str, List[str]] = {}  # category → existing Product Master codes
    pcv_kind_of: Dict[str, str] = {}  # PCV sub category → PCV Type (same map the server applies to every calculation / save)
    unmapped_products: List[str] = []  # Product Master codes with no verified calculator category (Admin review)
    tp_bands: List[dict] = []  # 1-year TP master rows in force (CC / GVW / seating dropdowns are built from these)
    rto_locations: Dict[str, str] = {}  # RTO code → location (from the existing RTO master)
    rto_states: Dict[str, str] = {}  # state prefix → state name (fallback location)
    addon_covers: List[str] = ADDON_COVERS
    insurers: List[CalcInsurer]
    settings: SettingsDoc
    can_see_commission: bool
    can_manage_masters: bool
    future_workflows_enabled: bool = False
    # Admin product → eligible insurers. Key "GCV" (whole category) or "GCV|<sub category>" (overrides the category).
    # No key for a product = every insurer not restricted (existing behaviour).
    eligibility: Dict[str, List[str]] = {}


class EligibilityIn(BaseModel):
    product_type: str
    product_code: Optional[str] = None  # None = whole category
    insurers: List[str] = []  # may be empty = nobody may quote this product (contact Admin)


class EligibilityRow(BaseModel):
    key: str
    product_type: str
    product_code: Optional[str] = None
    insurers: List[str] = []
    updated_by_name: Optional[str] = None
    updated_at: Optional[UtcDatetime] = None


class BulkRateError(BaseModel):
    sheet: str
    row: int
    column: Optional[str] = None
    error: str


class BulkRateAccepted(BaseModel):
    sheet: str
    row: int
    summary: str  # normalised values, e.g. "Go Digit · Private Car · ₹320 · from 2026-10-28"
    note: Optional[str] = None  # e.g. 'insurer "Digit" → Go Digit'


class BulkRateResult(BaseModel):
    committed: bool = False  # False = preview only (or rejected)
    imported: Dict[str, int] = {}  # master kind → rows added
    accepted: List[BulkRateAccepted] = []
    errors: List[BulkRateError] = []  # any error → nothing is imported


class CoverageCell(BaseModel):
    product_type: str
    od_rules: int = 0
    pa_owner: Optional[float] = None  # premium that would apply today (specific beats All); None = missing


class CoverageRow(BaseModel):
    insurer: str
    cells: List[CoverageCell]
    missing: int = 0


class RuleTestIn(BaseModel):
    vehicle: VehicleDetails
    insurer: Optional[str] = None  # defaults to the rule's insurer


class NcbProof(BaseModel):
    """Read-only check of the entered Previous Year NCB against the latest Policy MIS policy for the same registration number."""
    status: Literal["match", "mismatch", "not_found", "not_verifiable"]
    message: str
    policy_id: Optional[str] = None
    policy_number: Optional[str] = None
    insurer: Optional[str] = None
    end_date: Optional[str] = None
    policy_ncb: Optional[float] = None
    claim_noted: Optional[bool] = None
    expiry_mismatch: bool = False
    policy_fuel: Optional[str] = None  # fuel read from the uploaded previous policy (CNG / LPG = kit fitted) — kit proof check


class RuleTestOut(BaseModel):
    matched: bool
    failures: List[str] = []  # each failed condition, e.g. "GVW is 12000, rule needs 0–2000"
    discount_percent: Optional[float] = None
    ncb_percent: float = 0
    ncb_note: Optional[str] = None
    vehicle_age: float = 0
    product_code: Optional[str] = None
    policy_type: Optional[str] = None
    winning_rule: Optional[str] = None  # the rule a real quote would use for this vehicle (most specific / newest)


class AuditEntry(BaseModel):
    at: UtcDatetime = Field(default_factory=now_utc)
    by_name: str
    by_role: str
    entity: str
    entity_id: str
    action: str
    note: Optional[str] = None


class AnalysisMonth(BaseModel):
    month: str  # YYYY-MM (IST, by quotation date)
    quotes: int
    converted: int
    conversion_percent: float


class PartnerAnalysis(BaseModel):
    agent_id: Optional[str] = None
    agent_name: str
    quotes: int
    converted: int
    conversion_percent: float


class QuoteAnalysis(BaseModel):
    months: List[AnalysisMonth]
    partners: List[PartnerAnalysis] = []  # admin / back office only
    total_quotes: int
    total_converted: int
    conversion_percent: float
    unchecked: int  # quotes never matched against Policy MIS yet


class RefreshResult(BaseModel):
    checked: int
    converted: int
