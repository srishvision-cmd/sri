"""Metro group sync (re-apply an edited RTO group to saved rules) and partner rate-change alerts."""
from typing import List, Literal, Optional

from pydantic import BaseModel, Field


class ZoneSyncRule(BaseModel):
    rule_id: str
    name: str
    kind: str  # receivable | payable
    insurer: Optional[str] = None
    field: Literal["rtos", "exclude_rtos"]  # RTO in group (Metro) / RTO NOT in group (Non-Metro)
    valid_from: Optional[str] = None
    before: List[str]
    after: List[str]
    added: List[str]
    removed: List[str]


class ZoneSyncPreview(BaseModel):
    zone_id: str
    zone_name: str
    metro: bool
    old_codes: List[str]  # group codes when the saved rules were last in step with it
    new_codes: List[str]
    effective_from: str  # default (today)
    rules: List[ZoneSyncRule]


class ZoneSyncIn(BaseModel):
    rule_ids: List[str] = Field(min_length=1)
    effective_from: str


class ZoneSyncResultRow(BaseModel):
    rule_id: str
    name: str
    ok: bool
    detail: Optional[str] = None


class ZoneSyncOut(BaseModel):
    updated: int
    errors: int
    rows: List[ZoneSyncResultRow]
    rate_alerts: int = 0


class RateValues(BaseModel):
    od_percent: Optional[float] = None
    tp_percent: Optional[float] = None
    net_percent: Optional[float] = None
    odtp_percent: Optional[float] = None


class RateChangeAlert(BaseModel):
    id: str
    agent_id: str
    agent_name: Optional[str] = None
    batch_id: Optional[str] = None
    source: str  # "Grid upload · Shriram.xlsx" / "RTO group sync · Madurai Metro RTOs"
    insurer: Optional[str] = None
    rate_name: str
    conditions: str
    kind: Literal["up", "down", "new", "removed", "changed"]
    old: Optional[RateValues] = None
    new: Optional[RateValues] = None
    effective_from: str
    created_at: str
    read_at: Optional[str] = None


class AlertReadIn(BaseModel):
    ids: List[str] = []  # empty = all of mine
