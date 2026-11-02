from typing import List, Literal, Optional

from pydantic import BaseModel, Field

from models.common import UtcDatetime


class PartnerUserIdIn(BaseModel):
    """Which insurer-portal User ID to issue a partner's policies under. User ID only — never a password / OTP."""
    partner_id: str = Field(min_length=1)
    user_id: str = Field(min_length=1, max_length=120)


class PartnerUserId(BaseModel):
    id: str
    portal_id: str
    insurer: str
    partner_id: str
    partner_name: str
    partner_username: Optional[str] = None
    user_id: str
    updated_by_name: str
    updated_at: UtcDatetime


class PartnerOption(BaseModel):
    id: str
    full_name: str
    username: str


class PartnerUserIdAudit(BaseModel):
    action: str  # added | changed | removed
    partner_name: str
    old_user_id: Optional[str] = None
    new_user_id: Optional[str] = None
    by_name: str
    by_role: str
    at: UtcDatetime


class PartnerUserIdList(BaseModel):
    rows: List[PartnerUserId] = []
    audit: List[PartnerUserIdAudit] = []  # admin only (empty for Back Office)
    can_manage: bool = False  # admin


class PartnerUserIdLookup(BaseModel):
    status: Literal["ok", "missing", "ambiguous"]
    insurer: str
    partner_name: str
    user_id: Optional[str] = None  # only when exactly one is assigned
    message: Optional[str] = None
