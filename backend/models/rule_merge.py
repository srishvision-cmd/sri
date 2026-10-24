from typing import List, Literal, Optional

from pydantic import BaseModel, Field


class MergeRuleRef(BaseModel):
    id: str
    name: Optional[str] = None
    vehicle_ages: List[str] = []
    business_types: List[str] = []


class MergeGroup(BaseModel):
    """Rules equal on every condition and rate except vehicle age / business type → one rule with All ages / All business."""
    kind: Literal["receivable", "payable"]
    insurer: Optional[str] = None
    products: List[str] = []
    scope: str  # "Broker Probus" / "Partner AGT1021" / "Group LIBERTY" / "All brokers"
    conditions: str  # other conditions in words (GVW, RTO, …)
    rate: str
    rules: List[MergeRuleRef]
    ages_added: List[str] = []  # age bands the merged rule covers that none of the rules did
    business_added: List[str] = []
    safe: bool
    changed_policies: int = 0  # unlocked policies whose commission would change (unsafe when > 0)
    reason: str


class MergeIn(BaseModel):
    rule_ids: List[str] = Field(min_length=2)


class MergeResult(BaseModel):
    merged_rule_id: str
    deleted: int
