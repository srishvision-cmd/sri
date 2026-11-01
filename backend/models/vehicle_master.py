from typing import List, Optional

from pydantic import BaseModel, Field

from models.common import UtcDatetime


class VehicleMasterRow(BaseModel):
    """Make / Model / Fuel with the approximate ex-showroom price range (TN) — feeds the calculator dropdowns and IDV."""
    id: str
    product_type: str
    make: str
    model: str
    fuel: Optional[str] = None
    price_min: Optional[float] = None
    price_max: Optional[float] = None
    manual_ex_showroom: Optional[float] = None  # last price typed by a user for this vehicle (memory)
    era: Optional[str] = None
    source: str  # "TN master list" | "Manual entry"
    updated_by_name: Optional[str] = None
    updated_at: Optional[UtcDatetime] = None


class VehicleRememberIn(BaseModel):
    product_type: str = Field(min_length=1)
    make: str = Field(min_length=1)
    model: str = Field(min_length=1)
    fuel: Optional[str] = None
    ex_showroom: Optional[float] = Field(default=None, gt=0)


class VehicleImportOut(BaseModel):
    added: int
    updated: int
    skipped: List[str] = []
