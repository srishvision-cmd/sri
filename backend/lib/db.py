"""Shared Mongo handle — import `client`/`db` from here (server.py, routers, seed.py)."""

import logging
import os
from pathlib import Path

from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import ASCENDING, DESCENDING, IndexModel

load_dotenv(Path(__file__).parent.parent / ".env")

mongo_url = os.environ["MONGO_URL"]
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ["DB_NAME"]]

logger = logging.getLogger(__name__)

# One entry per collection: every field a route filters, sorts, or dedupes on. Applied by ensure_indexes() at startup.
INDEXES: dict[str, list[IndexModel]] = {
    "users": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("username", ASCENDING)], name="username", unique=True),
        IndexModel([("role", ASCENDING), ("branch", ASCENDING)], name="role_branch"),
    ],
    "policies": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("agent_id", ASCENDING), ("created_at", DESCENDING)], name="agent_created"),
        IndexModel([("branch", ASCENDING), ("created_at", DESCENDING)], name="branch_created"),
        IndexModel([("status", ASCENDING), ("created_at", DESCENDING)], name="status_created"),
        IndexModel([("created_at", DESCENDING)], name="created_desc"),
        # retry-safe uploads: one policy per browser file id (only records that have one)
        IndexModel([("client_upload_id", ASCENDING)], name="client_upload_id", unique=True,
                   partialFilterExpression={"client_upload_id": {"$type": "string"}}),
    ],
    "login_attempts": [
        IndexModel([("at", ASCENDING)], name="ttl_180d", expireAfterSeconds=180 * 86400),
        IndexModel([("username", ASCENDING), ("ok", ASCENDING), ("at", DESCENDING)], name="user_ok_at"),
        IndexModel([("ip", ASCENDING), ("ok", ASCENDING), ("at", DESCENDING)], name="ip_ok_at"),
    ],
    "ai_sessions": [IndexModel([("user_id", ASCENDING), ("updated_at", DESCENDING)], name="user_updated")],
    "ai_messages": [IndexModel([("session_id", ASCENDING), ("at", ASCENDING)], name="session_at")],
    "rate_memory": [IndexModel([("product_type", ASCENDING), ("policy_type", ASCENDING), ("zone", ASCENDING)], name="match_keys"),
                    IndexModel([("id", ASCENDING)], name="id", unique=True)],
    "calc_quotes": [
        IndexModel([("created_at", DESCENDING)], name="created_desc"),
        IndexModel([("reg_norm", ASCENDING)], name="reg_norm"),
        IndexModel([("agent_id", ASCENDING), ("created_at", DESCENDING)], name="agent_created"),
        IndexModel([("conversion.status", ASCENDING), ("created_at", DESCENDING)], name="conv_created"),
    ],
}


async def ensure_indexes() -> None:
    for collection, models in INDEXES.items():
        for model in models:  # one at a time so a bad spec skips only itself
            try:
                await db[collection].create_indexes([model])
            except Exception as exc:  # never block boot on an index; the log line names what to fix
                logger.error("ensure_indexes(%s.%s): %s", collection, model.document["name"], exc)
