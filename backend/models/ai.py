import uuid
from typing import Literal, Optional

from pydantic import BaseModel, Field

from models.common import UtcDatetime


class AiSession(BaseModel):
    id: str
    user_id: str
    title: str
    updated_at: UtcDatetime


class AiMessage(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    session_id: str
    role: Literal["user", "assistant"]
    text: str
    at: UtcDatetime


class AiChatIn(BaseModel):
    session_id: Optional[str] = None
    message: str = Field(min_length=1, max_length=2000)


class AiMismatchIn(BaseModel):
    insurer: str
    od_basic: Optional[float] = None
    od_total: Optional[float] = None
    tp_total: Optional[float] = None
    gst: Optional[float] = None
    final_premium: Optional[float] = None
    notes: Optional[str] = Field(default=None, max_length=1000)  # any other portal lines, e.g. "CNG kit 20.96, IMT 66.02"
