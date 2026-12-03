"""Quote follow-up: daily (10:00 IST platform cron) bell reminder to each partner for their quotations that are 7+ days old
and still not converted to a Policy MIS record. Each quotation is reminded once; matching is refreshed first (read-only)."""
import hmac
import logging
import os
from datetime import timedelta

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request

from lib.db import db
from lib.notify import notify
from lib.quote_match import apply_match
from models.common import now_utc

logger = logging.getLogger(__name__)
cron_router = APIRouter(tags=["cron"])
AFTER_DAYS, LOOKBACK_DAYS, LIST_MAX = 7, 30, 5


async def remind_partners() -> dict:
    now = now_utc()
    q = {"created_at": {"$lte": now - timedelta(days=AFTER_DAYS), "$gte": now - timedelta(days=LOOKBACK_DAYS)},
         "conversion.status": {"$ne": "converted"}, "follow_up_reminded_at": None, "agent_id": {"$ne": None}}
    by_agent: dict[str, list[dict]] = {}
    async for d in db.calc_quotes.find(q, {"_id": 0, "revisions": 0}):
        try:
            conv = await apply_match(d)  # the policy may have been uploaded since the quote was saved
        except Exception:  # noqa: BLE001
            logger.exception("follow-up match failed for %s", d.get("number"))
            conv = None
        status = conv.status if conv else (d.get("conversion") or {}).get("status")
        if status in ("converted", "review"):  # converted, or a likely match already waiting for manual check
            continue
        by_agent.setdefault(d["agent_id"], []).append(d)
    active = {u["id"] async for u in db.users.find({"id": {"$in": list(by_agent)}, "active": {"$ne": False}}, {"_id": 0, "id": 1})}
    sent = 0
    for aid, quotes in by_agent.items():
        if aid in active:
            lines = [f"{x['number']} · {(x.get('vehicle') or {}).get('reg_no') or 'New vehicle'} · {x['created_at'].strftime('%d %b')}" for x in quotes[:LIST_MAX]]
            more = f" +{len(quotes) - LIST_MAX} more" if len(quotes) > LIST_MAX else ""
            sent += await notify([aid], "quote_follow_up", now.strftime("%Y-%m-%d"),
                                 f"Follow up: {len(quotes)} quotation(s) not yet converted to a policy",
                                 "Quoted 7+ days ago — " + "; ".join(lines) + more, "/calculator/quotes")
        await db.calc_quotes.update_many({"id": {"$in": [x["id"] for x in quotes]}}, {"$set": {"follow_up_reminded_at": now}})
    return {"partners": sent, "quotes": sum(len(v) for k, v in by_agent.items() if k in active)}


async def _run_safe() -> None:
    try:
        logger.info("quote follow-up: %s", await remind_partners())
    except Exception:  # noqa: BLE001
        logger.exception("quote follow-up failed")


@cron_router.post("/cron/quote-follow-up")
async def cron_quote_follow_up(request: Request, background: BackgroundTasks):
    # Cron endpoints must ack 2xx immediately; enqueue/background the actual work.
    secret = os.environ.get("WEBHOOK_CRON_SECRET", "")
    auth = request.headers.get("authorization", "")
    if not secret or not auth.startswith("Bearer ") or not hmac.compare_digest(auth[7:], secret):
        raise HTTPException(status_code=401, detail="Unauthorized")
    try:
        env = await request.json()
    except Exception:
        env = {}
    if env is not None and not isinstance(env, dict):
        raise HTTPException(status_code=400, detail="Invalid body")
    run_id = request.headers.get("x-webhook-id") or (env or {}).get("run_id") or now_utc().isoformat()
    key = f"quote-follow-up:{run_id}"
    if await db.cron_runs.find_one({"id": key}, {"_id": 1}):
        return {"ok": True, "duplicate": True}
    await db.cron_runs.insert_one({"id": key, "at": now_utc().isoformat()})
    background.add_task(_run_safe)
    return {"ok": True}
