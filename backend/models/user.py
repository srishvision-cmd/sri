import uuid
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

from models.common import UtcDatetime, now_utc

Role = Literal["admin", "agent", "backoffice", "accounts"]


class User(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    username: str
    full_name: str
    role: Role
    branch: Optional[str] = None
    email: Optional[str] = None
    mobile: Optional[str] = None
    assigned_agent_ids: List[str] = []
    agent_group: Optional[str] = None  # payable commission group (A / B / C …)
    broker_id: Optional[str] = None  # default broker for this agent's policies
    allowed_broker_ids: List[str] = []  # backoffice: brokers they may use / see (empty = all brokers)
    portal_access: bool = True  # backoffice: may open Insurer Portals & OTP
    # accounts: rights given by Admin (accounts users see nothing else)
    can_partner_statements: bool = False
    can_premium_recon: bool = False
    team_title: Optional[str] = None  # staff: e.g. "Motor Team Lead" (label only — no extra permissions)
    reports_to_id: Optional[str] = None  # staff: who this person reports to (gets team notifications)
    manager_id: Optional[str] = None  # backoffice: Admin manager who also gets this user's Quote Request approval reminders
    active: bool = True
    must_change_password: bool = False  # set for temp passwords; cleared after the user picks their own
    created_at: UtcDatetime = Field(default_factory=now_utc)


class UserCreate(BaseModel):
    full_name: str = Field(min_length=2)
    role: Literal["agent", "backoffice", "accounts"]
    branch: str = Field(min_length=1)
    email: Optional[str] = None
    mobile: Optional[str] = None
    assigned_agent_ids: List[str] = []
    agent_group: Optional[str] = None
    broker_id: Optional[str] = None
    allowed_broker_ids: List[str] = []
    portal_access: bool = True
    can_partner_statements: bool = False  # accounts only
    can_premium_recon: bool = False  # accounts only


class UserUpdate(BaseModel):
    full_name: Optional[str] = None
    branch: Optional[str] = None
    email: Optional[str] = None
    mobile: Optional[str] = None
    assigned_agent_ids: Optional[List[str]] = None
    agent_group: Optional[str] = None  # "" clears
    broker_id: Optional[str] = None  # "" clears
    allowed_broker_ids: Optional[List[str]] = None
    portal_access: Optional[bool] = None
    can_partner_statements: Optional[bool] = None  # accounts only
    can_premium_recon: Optional[bool] = None  # accounts only
    team_title: Optional[str] = None  # "" clears
    reports_to_id: Optional[str] = None  # "" clears
    manager_id: Optional[str] = None  # "" clears; Admins only
    active: Optional[bool] = None


class Credentials(BaseModel):
    user: User
    username: str
    temp_password: str


class ChangePasswordIn(BaseModel):
    current_password: str = Field(min_length=1)
    new_password: str = Field(min_length=8, max_length=128)


class LoginIn(BaseModel):
    username: str = Field(min_length=1)
    password: str = Field(min_length=1)


class AgentOption(BaseModel):
    id: str
    full_name: str
    username: str
    branch: Optional[str] = None
    broker_id: Optional[str] = None  # default broker — pre-fills the upload broker
    agent_group: Optional[str] = None  # payable group (A / B / C …) — "copy to whole group"


class LoginAttempt(BaseModel):
    id: str
    username: str
    user_id: Optional[str] = None
    full_name: Optional[str] = None
    role: Optional[str] = None
    ok: bool
    reason: str  # success | wrong_password | unknown_user | deactivated | locked
    ip: str = ""
    user_agent: str = ""
    at: UtcDatetime


class LoginActivityPage(BaseModel):
    items: List[LoginAttempt]
    total: int
    page: int
    size: int
    failed_24h: int
    success_24h: int
