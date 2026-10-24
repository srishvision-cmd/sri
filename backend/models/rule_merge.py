from typing import List, Literal, Optional

from pydantic import BaseModel, Field


class MergeRuleRef(BaseModel):
    id: str
    name: Optional[str] = None
    products: List[str] = []
    vehicle_ages: List[str] = []
    business_types: List[str] = []


class MergeGroup(BaseModel):
    """Rules equal on every condition and rate except vehicle age (GCV / PCV sub-products = one family) → one All-ages rule."""
    kind: Literal["receivable", "payable"]
    insurer: Optional[str] = None
    products: List[str] = []  # products of the merged rule
    scope: str  # "Broker Probus" / "Partner AGT1021" / "Group LIBERTY" / "All brokers"
    conditions: str  # other conditions in words (GVW, RTO, …)
    rate: str
    rules: List[MergeRuleRef]
    merged_rule: str  # the resulting rule in words (preview)
    also_covers: List[str] = []  # product · age combinations the merged rule covers that none of the rules did
    safe: bool
    changed_policies: int = 0  # unlocked policies whose commission would change (unsafe when > 0)
    reason: str


class MergeIn(BaseModel):
    rule_ids: List[str] = Field(min_length=2)


class MergeResult(BaseModel):
    merged_rule_id: str
    deleted: int


class MergeLogEntry(BaseModel):
    """One merge, kept so an admin can see what was combined and when (originals are stored in full in the log)."""
    id: str
    kind: Literal["receivable", "payable"]
    at: str
    by: str
    merged_rule_id: str
    merged_name: Optional[str] = None
    insurer: Optional[str] = None
    products: List[str] = []
    rate: str
    originals: List[MergeRuleRef]
    undone_at: Optional[str] = None  # set when the merge was undone (originals restored)
    undone_by: Optional[str] = None


class MergeAllResult(BaseModel):
    merged_groups: int
    deleted: int
    skipped: int  # groups not safe (left as they are)
