from typing import List, Optional

from pydantic import BaseModel, Field


class ReclassifyRow(BaseModel):
    policy_id: str
    policy_number: Optional[str] = None
    insured_name: Optional[str] = None
    agent_name: Optional[str] = None
    current: Optional[str] = None  # business type stored today
    proposed: Optional[str] = None  # None = review required
    reason: str
    commission_saved: bool  # commission snapshot exists — it is NEVER changed by reclassification
    on_statement: Optional[str] = None


class ReclassifyPreview(BaseModel):
    rows: List[ReclassifyRow] = []
    scanned: int = 0
    total_changes: int = 0  # may exceed len(rows) (first 500 listed)


class ReclassifyApplyIn(BaseModel):
    policy_ids: List[str] = Field(min_length=1, max_length=500)
    reason: str = Field(min_length=3, max_length=300)


class ReclassifyResult(BaseModel):
    updated: int
    skipped: int  # no longer differs / set manually since the preview
