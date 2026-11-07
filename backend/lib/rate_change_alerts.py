"""Partner rate-change alerts: the partner rate card (same rows as My Commission Rates) is captured before and after a grid
upload / RTO group sync; every payable % that changed is stored as an alert for that partner (and emailed best-effort)."""
import json
import logging
import uuid
from typing import Optional

from lib.commission import insurer_matches
from lib.db import db
from models.common import now_utc

logger = logging.getLogger(__name__)
RATE_KEYS = ("od_percent", "tp_percent", "net_percent", "odtp_percent")
NOT_COND = {"id", "name", "valid_from", "valid_to", *RATE_KEYS, "flat_amount", "personal", "group_rate", "upcoming", "hold_from", "terms", "declined_rtos"}
LABEL = {"od_percent": "OD", "tp_percent": "TP", "net_percent": "Net", "odtp_percent": "OD+TP"}


def _key(r: dict) -> str:
    c = {k: (sorted(v) if isinstance(v, list) else v) for k, v in r.items() if k not in NOT_COND}
    return json.dumps(c, sort_keys=True, default=str)


def _covers(r: dict, on: str) -> bool:
    return (not r.get("valid_from") or r["valid_from"] <= on) and (not r.get("valid_to") or r["valid_to"] >= on)


def cond_text(r: dict) -> str:
    p = r.get("products") or []
    parts = [", ".join(p) if len(p) <= 2 else f"{p[0].split(' ')[0]} ({len(p)} products)" if p else "All products"]
    if r.get("gvw_min") is not None or r.get("gvw_max") is not None:
        parts.append(f"GVW {int(r.get('gvw_min') or 0):,}–{int(r['gvw_max']):,} kg" if r.get("gvw_max") is not None else f"GVW {int(r['gvw_min']):,}+ kg")
    if r.get("vehicle_ages"):
        parts.append(", ".join(r["vehicle_ages"]))
    if (r.get("cover") or "any") != "any":
        parts.append("SATP" if r["cover"] == "satp" else "Package")
    for k, lbl in (("rtos", "RTO"), ("exclude_rtos", "Not RTO")):
        v = r.get(k) or []
        if v:
            parts.append(f"{lbl} {', '.join(v)}" if len(v) <= 4 else f"{lbl} {len(v)} codes")
    if r.get("makes"):
        parts.append("Only " + ", ".join(r["makes"]))
    if r.get("exclude_makes"):
        parts.append("Not " + ", ".join(r["exclude_makes"]))
    if r.get("business_types"):
        parts.append(", ".join(r["business_types"]))
    return " · ".join(parts)


def rate_text(v: Optional[dict]) -> str:
    return " + ".join(f"{v[k]:g}% {LABEL[k]}" for k in RATE_KEYS if v and v.get(k) is not None) or "—"


async def snapshot(user, insurer: Optional[str], on: str) -> dict:
    """{agent_id: {key: rate row}} for every active partner — only the rows in effect on `on` (company filter optional)."""
    from routers.commission import my_rates
    out: dict = {}
    for a in await db.users.find({"role": "agent", "active": {"$ne": False}}, {"_id": 0, "id": 1, "full_name": 1, "email": 1}).to_list(5000):
        try:
            card = await my_rates(agent_id=a["id"], user=user)
        except Exception as e:  # noqa: BLE001 — one partner's card must never block the save
            logger.warning(f"rate snapshot failed for {a['id']}: {e}")
            continue
        rows = {}
        for r in card.rates:
            d = r.model_dump()
            if insurer and not (d.get("insurer") and insurer_matches(insurer, d["insurer"])):
                continue
            if _covers(d, on):
                rows[_key(d)] = d
        out[a["id"]] = {"agent": a, "rows": rows}
    return out


def _vals(r: dict) -> dict:
    return {k: r.get(k) for k in RATE_KEYS}


async def record(before: dict, after: dict, on: str, source: str, batch_id: Optional[str], background=None) -> tuple[int, int]:
    """Stores one alert per changed partner rate. Returns (alerts, partners)."""
    docs, by_agent = [], {}
    now = now_utc().isoformat()
    for aid, b in before.items():
        a = after.get(aid)
        if not a:
            continue
        old_rows, new_rows = b["rows"], a["rows"]
        for k in {*old_rows, *new_rows}:
            o, n = old_rows.get(k), new_rows.get(k)
            if o and n and _vals(o) == _vals(n):
                continue
            ref = n or o
            if o and n:
                so, sn = sum(v or 0 for v in _vals(o).values()), sum(v or 0 for v in _vals(n).values())
                kind = "up" if sn > so else "down" if sn < so else "changed"
            else:
                kind = "new" if n else "removed"
            docs.append({"id": str(uuid.uuid4()), "agent_id": aid, "agent_name": b["agent"].get("full_name"), "batch_id": batch_id, "source": source,
                         "insurer": ref.get("insurer"), "rate_name": ref.get("name") or "Rate", "conditions": cond_text(ref), "kind": kind,
                         "old": _vals(o) if o else None, "new": _vals(n) if n else None, "effective_from": on, "created_at": now, "read_at": None,
                         "withdrawn": False})
            by_agent.setdefault(aid, []).append(docs[-1])
    if docs:
        await db.partner_rate_alerts.insert_many([dict(d) for d in docs])
    if background is not None:
        for aid, items in by_agent.items():
            if email := (before[aid]["agent"].get("email") or "").strip():
                background.add_task(_email, email, before[aid]["agent"].get("full_name") or "Partner", items)
    return len(docs), len(by_agent)


async def _email(to: str, name: str, items: list[dict]) -> None:
    from lib.email import send_email
    word = {"up": "Increased", "down": "Reduced", "new": "New rate", "removed": "Withdrawn", "changed": "Changed"}
    rows = "".join(f"<tr><td style='padding:6px;border-bottom:1px solid #e2e8f0'>{i['insurer'] or ''}<br><small>{i['conditions']}</small></td>"
                   f"<td style='padding:6px;border-bottom:1px solid #e2e8f0'>{rate_text(i['old'])}</td>"
                   f"<td style='padding:6px;border-bottom:1px solid #e2e8f0'><b>{rate_text(i['new'])}</b></td>"
                   f"<td style='padding:6px;border-bottom:1px solid #e2e8f0'>{word[i['kind']]}</td></tr>" for i in items[:25])
    more = f"<p>…and {len(items) - 25} more — see My Commission Rates.</p>" if len(items) > 25 else ""
    html = (f"<div style='font-family:Arial,sans-serif;color:#0F2747'><p>Dear {name},</p><p>Your payable commission rates have changed from "
            f"<b>{items[0]['effective_from']}</b>:</p><table style='border-collapse:collapse;font-size:13px'><tr style='background:#F1F5F9'>"
            f"<th align='left' style='padding:6px'>Company / for</th><th align='left' style='padding:6px'>Old</th><th align='left' style='padding:6px'>New</th>"
            f"<th align='left' style='padding:6px'></th></tr>{rows}</table>{more}<p>Log in and open My Commission Rates for the full rate card.</p></div>")
    try:
        await send_email(to=to, subject="Your commission rates have changed", html=html)
    except Exception as e:  # noqa: BLE001 — email is best-effort; the in-app alert is always saved
        logger.warning(f"rate change email to partner failed: {getattr(e, 'detail', e)}")
