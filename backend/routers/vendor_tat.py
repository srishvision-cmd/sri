"""Vendor TAT alerts: hourly platform cron. When a vendor inspection's TAT due time passes and Backoffice has not updated it since,
the Backoffice team covering that partner (or Admins) get one bell alert per TAT due time. A new vendor update with a new TAT re-arms it."""
import hmac
import logging
import os
from datetime import datetime, timedelta

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request

from lib.db import db
from lib.notify import notify
from models.common import now_utc
from routers.quote_flow import _backoffice_for

logger = logging.getLogger(__name__)
cron_router = APIRouter(tags=["cron"])
IST = timedelta(hours=5, minutes=30)


async def alert_overdue() -> dict:
    now = now_utc().isoformat()
    q = {"status": {"$nin": ["issued", "cancelled", "rejected"]}, "inspection.status": "vendor_arranged",
         "inspection.vendor.tat_due": {"$ne": None, "$lte": now}}
    sent = 0
    async for d in db.issuance_requests.find(q, {"_id": 0, "id": 1, "number": 1, "agent_id": 1, "agent_name": 1, "quote": 1, "inspection.vendor": 1}):
        v = d["inspection"]["vendor"]
        if v.get("tat_alerted") == v["tat_due"]:  # already alerted for this TAT; a fresh vendor update sets a new due time
            continue
        due = (datetime.fromisoformat(v["tat_due"]) + IST).strftime("%d %b %I:%M %p")
        tat = f"{v['tat_hours']:g}h" if v.get("tat_hours") else ""
        sent += await notify(await _backoffice_for(d), "pir_vendor_tat", f"{d['id']}:{v['tat_due']}", f"{d['number']}: vendor inspection TAT passed",
                             f"{v.get('vendor_name') or 'Vendor'} · last status \"{v.get('status_text')}\" · TAT {tat} was due {due} IST — "
                             f"{d.get('agent_name')} · {(d.get('quote') or {}).get('insurer')}", f"/issuance/{d['id']}")
        await db.issuance_requests.update_one({"id": d["id"]}, {"$set": {"inspection.vendor.tat_alerted": v["tat_due"]}})
    return {"alerts": sent}


async def _run_safe() -> None:
    try:
        logger.info("vendor TAT alerts: %s", await alert_overdue())
    except Exception:  # noqa: BLE001
        logger.exception("vendor TAT alerts failed")


@cron_router.post("/cron/vendor-tat")
async def cron_vendor_tat(request: Request, background: BackgroundTasks):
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
    key = f"vendor-tat:{run_id}"
    if await db.cron_runs.find_one({"id": key}, {"_id": 1}):
        return {"ok": True, "duplicate": True}
    await db.cron_runs.insert_one({"id": key, "at": now_utc().isoformat()})
    background.add_task(_run_safe)
    return {"ok": True}
