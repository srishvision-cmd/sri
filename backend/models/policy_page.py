from typing import List

from pydantic import BaseModel

from models.policy import Policy


class PolicyPage(BaseModel):
    """One page of the Policy MIS registry; total / total_premium cover every policy matching the filters."""
    items: List[Policy]
    total: int
    total_premium: float
    page: int
    page_size: int  # 0 = All
    pages: int
