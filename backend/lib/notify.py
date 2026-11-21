"""In-app notifications (bell). One unread notification per (user, kind, ref) — repeats while unread are skipped."""
import uuid
from typing import Iterable, Optional

from lib.db import db
from models.common import now_utc


async def notify(user_ids: Iterable[Optional[str]], kind: str, ref_id: str, title: str, body: str = "", link: str = "", skip: Optional[str] = None) -> int:
    n = 0
    for uid in {u for u in user_ids if u and u != skip}:
        if await db.notifications.find_one({"user_id": uid, "kind": kind, "ref_id": ref_id, "read_at": None}, {"_id": 1}):
            continue
        await db.notifications.insert_one({"id": str(uuid.uuid4()), "user_id": uid, "kind": kind, "ref_id": ref_id, "title": title, "body": body,
                                           "link": link, "read_at": None, "created_at": now_utc().isoformat()})
        n += 1
    return n
