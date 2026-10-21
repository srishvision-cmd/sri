from typing import List, Literal, Optional

from pydantic import BaseModel, Field

from models.common import UtcDatetime, now_utc


class PolicyBroker(BaseModel):
    """Broker Master: one canonical name per broker / POS printed on policies (separate from commission brokers)."""
    id: str
    code: str  # BRK0001, BRK0002 …
    name: str  # canonical name shown in MIS, filters and exports
    aliases: List[str] = []  # spellings seen on policies that belong to this broker
    policy_count: int = 0
    created_at: UtcDatetime = Field(default_factory=now_utc)


class PolicyBrokerIn(BaseModel):
    name: str = Field(min_length=2)
    aliases: List[str] = []


class BrokerMapText(BaseModel):
    text: str  # exactly as printed on the policies (never changed)
    count: int


class BrokerMapCandidate(BaseModel):
    broker_id: Optional[str] = None  # master record, or None = another unlinked spelling in this list
    code: Optional[str] = None
    name: str
    reason: str


class BrokerMapProposal(BaseModel):
    """Unlinked spellings that are the same broker after normalising case / spacing / Pvt Ltd ↔ Private Limited."""
    key: str
    texts: List[BrokerMapText]
    policy_count: int
    suggested_name: str
    status: Literal["match", "new", "uncertain"]  # match = equals a master record; uncertain = only similar → admin decides
    broker_id: Optional[str] = None  # exact master match
    broker_code: Optional[str] = None
    broker_name: Optional[str] = None
    candidates: List[BrokerMapCandidate] = []
    branch: Optional[str] = None  # "HO" etc. — branches stay separate records


class BrokerMapItem(BaseModel):
    key: str
    texts: List[str] = Field(min_length=1)
    action: Literal["link", "create", "flag", "skip"]  # flag = leave unlinked but mark the policies "verify"
    broker_id: Optional[str] = None  # link
    name: Optional[str] = None  # create: canonical name
    note: Optional[str] = None  # flag: why it needs review (shown on the policy)


class BrokerMapApplyIn(BaseModel):
    items: List[BrokerMapItem]


class BrokerMapResult(BaseModel):
    created: int
    linked_groups: int
    policies_linked: int
    flagged: int = 0  # policies marked "verify" (uncertain groups)
    skipped: int


class RematchRow(BaseModel):
    """Unlinked printed name that now equals a Broker Master name / alias after cleaning."""
    text: str  # as printed (unchanged)
    cleaned: str  # what is compared
    count: int
    broker_id: str
    code: str
    name: str
    via: str  # the master name / alias it matched


class RematchApplyIn(BaseModel):
    texts: List[str] = Field(min_length=1)  # printed names the admin confirmed in the preview
