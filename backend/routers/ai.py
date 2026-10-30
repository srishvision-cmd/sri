"""ChatGPT features (user's own OpenAI key): ask-anything assistant, quotation explainer, portal mismatch helper, Policy MIS insights.
Every prompt is built ONLY from data the signed-in user may already see (same scope rules as the Quote List / Policy MIS);
commission / broker / internal rule data is never sent to the model. Answers stream as Server-Sent Events."""
import json
import logging
import os
import uuid
from datetime import timedelta
from typing import AsyncIterator, List

from emergentintegrations.llm.chat import LlmChat, StreamDone, TextDelta, UserMessage
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse

from lib.auth import require_roles
from lib.db import db
from models.ai import AiChatIn, AiMessage, AiMismatchIn, AiSession
from models.common import now_utc
from models.user import User
from routers.calculator import _load, _scope as quote_scope
from routers.policies import scope_filter

router = APIRouter(prefix="/ai", tags=["ai"])
staff = require_roles("admin", "backoffice", "agent")
MODEL = ("openai", "gpt-5.4")
log = logging.getLogger(__name__)

BASE_RULES = ("You are the GI-MIS assistant for an Indian general (motor) insurance intermediary. Answer in clear, short English (Indian ₹ format, lakh/crore). "
              "Use ONLY the JSON data provided; if something is not in the data, say you don't have it — never invent policy numbers, premiums or rates. "
              "Never reveal or guess commission, payout, broker or internal underwriting rules. The current user's role is {role}"
              "{agent_note}.")


def _key() -> str:
    k = os.environ.get("OPENAI_API_KEY")
    if not k:
        raise HTTPException(status_code=503, detail="AI is not configured — the OpenAI API key is missing")
    return k


def _rules(user: User) -> str:
    return BASE_RULES.format(role=user.role, agent_note=" (a partner: the data covers only their own quotations and policies)" if user.role == "agent" else "")


CONV_LABEL = {"converted": "Converted", "review": "Pending Match", "not_found": "Not Matched", "not_checked": "Pending Match (auto check not run yet)"}


def _quote_brief(d: dict) -> dict:
    """Customer-safe view of a saved quotation (no commission / rule ids)."""
    v = d.get("vehicle") or {}
    out = {"number": d.get("number"), "date": str(d.get("created_at"))[:10], "status": d.get("status"), "partner": d.get("agent_name"),
           "customer": v.get("customer_name"), "reg_no": v.get("reg_no"), "product": v.get("product_code") or v.get("product_type"), "policy_type": v.get("policy_type"),
           "vehicle": " ".join(str(x) for x in (v.get("make"), v.get("model"), v.get("variant")) if x), "fuel": v.get("fuel"), "idv": v.get("idv"),
           "previous_ncb": v.get("previous_ncb"), "claim_last_year": v.get("claim_last_year"), "mis_conversion": CONV_LABEL.get((d.get("conversion") or {}).get("status") or "not_checked"),
           "policy_number": (d.get("conversion") or {}).get("policy_number"), "insurers": []}
    for q in d.get("quotes") or []:
        b = q.get("breakdown") or {}
        out["insurers"].append({"insurer": q.get("insurer"), "status": q.get("status"), "final_premium": b.get("final_premium"),
                                **({k: b.get(k) for k in ("base_od", "gvw_loading", "capacity_loading", "kit_od", "basic_od", "od_discount", "ncb", "imt23", "addons",
                                                          "net_od", "tp", "kit_tp", "pa_owner", "unnamed_pa", "paid_driver", "ll_employees", "tppd_discount", "gst_od",
                                                          "gst_tp", "gst") if b.get(k)} if q.get("status") == "ok" else {}),
                                "addon_names": b.get("addon_lines") or [], "od_discount_percent": (q.get("inputs") or {}).get("od_discount_percent"),
                                "ncb_percent": (q.get("applied") or {}).get("ncb_percent"), "notes": (q.get("reasons") or [])[:3]})
    return out


async def _mis_snapshot(user: User, days: int = 90) -> dict:
    """Scoped aggregates for insights / the assistant (no commission)."""
    since = now_utc() - timedelta(days=days)
    qs = quote_scope(user)
    qmatch = {"$and": [qs, {"created_at": {"$gte": since}}]} if qs else {"created_at": {"$gte": since}}
    conv = {CONV_LABEL.get(r["_id"] or "not_checked", r["_id"]): r["n"] async for r in db.calc_quotes.aggregate([{"$match": qmatch}, {"$group": {"_id": "$conversion.status", "n": {"$sum": 1}}}])}
    by_partner = [r async for r in db.calc_quotes.aggregate([{"$match": qmatch}, {"$group": {"_id": "$agent_name", "quotes": {"$sum": 1},
                  "converted": {"$sum": {"$cond": [{"$eq": ["$conversion.status", "converted"]}, 1, 0]}}}}, {"$sort": {"quotes": -1}}, {"$limit": 15}])]
    by_product = [r async for r in db.calc_quotes.aggregate([{"$match": qmatch}, {"$group": {"_id": "$vehicle.product_type", "quotes": {"$sum": 1}}}, {"$sort": {"quotes": -1}}])]
    ps = scope_filter(user)
    pmatch = {"$and": [ps, {"created_at": {"$gte": since}}, {"is_deleted": {"$ne": True}}]}
    pol = [r async for r in db.policies.aggregate([{"$match": pmatch}, {"$group": {"_id": {"insurer": "$fields.insurer", "product": "$fields.product_category"},
           "policies": {"$sum": 1}, "net_premium": {"$sum": {"$ifNull": ["$fields.net_premium", 0]}}}}, {"$sort": {"policies": -1}}, {"$limit": 25}])]
    by_month = [r async for r in db.policies.aggregate([{"$match": pmatch}, {"$group": {"_id": {"$dateToString": {"format": "%Y-%m", "date": "$created_at"}},
                "policies": {"$sum": 1}, "net_premium": {"$sum": {"$ifNull": ["$fields.net_premium", 0]}}}}, {"$sort": {"_id": 1}}])]
    recent = [_quote_brief(d) async for d in db.calc_quotes.find(qs or {}, {"_id": 0, "revisions": 0}).sort("created_at", -1).limit(15)]
    return {"period_days": days, "as_of": str(now_utc())[:16], "quotes_by_conversion_status": conv, "quotes_by_partner": by_partner, "quotes_by_product": by_product,
            "policies_by_insurer_product": pol, "policies_by_month": by_month, "recent_quotations": recent}


def _sse(chat: LlmChat, text: str, on_done=None) -> StreamingResponse:
    async def gen() -> AsyncIterator[str]:
        full: List[str] = []
        try:
            async for ev in chat.stream_message(UserMessage(text=text)):
                if isinstance(ev, TextDelta):
                    full.append(ev.content)
                    yield f"data: {json.dumps({'t': ev.content})}\n\n"
                elif isinstance(ev, StreamDone):
                    break
            if on_done:
                await on_done("".join(full))
            yield "data: {\"done\": true}\n\n"
        except Exception as e:  # key / quota / network problems → readable message in the stream
            log.exception("AI stream failed")
            chain, x = [], e
            while x is not None and len(chain) < 5:  # the provider error is often wrapped — read the whole cause chain
                chain.append(f"{type(x).__name__} {x}")
                x = x.__cause__ or x.__context__
            msg = " ".join(chain).lower()
            friendly = "Your OpenAI account has no credits left — add credits at platform.openai.com (Billing) and try again" \
                if "insufficient_quota" in msg or "credit" in msg else \
                "The OpenAI key was rejected — please update it" if "401" in msg or "authentication" in msg or "invalid api key" in msg else \
                "OpenAI rate limit reached — try again in a minute" if "429" in msg or "rate" in msg else "The AI service is unavailable right now — please try again"
            yield f"data: {json.dumps({'error': friendly})}\n\n"
    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def _chat(system: str, session: str) -> LlmChat:
    return LlmChat(api_key=_key(), session_id=session, system_message=system).with_model(*MODEL)


@router.get("/sessions", response_model=List[AiSession])
async def sessions(user: User = Depends(staff)):
    return [AiSession(**d) for d in await db.ai_sessions.find({"user_id": user.id}, {"_id": 0}).sort("updated_at", -1).limit(30).to_list(30)]


@router.get("/sessions/{id}", response_model=List[AiMessage])
async def session_messages(id: str, user: User = Depends(staff)):
    if not await db.ai_sessions.find_one({"id": id, "user_id": user.id}):
        raise HTTPException(status_code=404, detail="Conversation not found")
    return [AiMessage(**d) for d in await db.ai_messages.find({"session_id": id}, {"_id": 0}).sort("at", 1).to_list(500)]


@router.post("/chat")
async def chat(body: AiChatIn, user: User = Depends(staff)):
    """Ask-anything assistant over the user's own scoped quotations / Policy MIS summary. History is replayed from the database."""
    sid = body.session_id
    if sid and not await db.ai_sessions.find_one({"id": sid, "user_id": user.id}):
        raise HTTPException(status_code=404, detail="Conversation not found")
    if not sid:
        sid = str(uuid.uuid4())
        await db.ai_sessions.insert_one(AiSession(id=sid, user_id=user.id, title=body.message[:70], updated_at=now_utc()).model_dump())
    history = await db.ai_messages.find({"session_id": sid}, {"_id": 0}).sort("at", -1).limit(12).to_list(12)
    data = await _mis_snapshot(user)
    convo = "\n".join(f"{m['role'].upper()}: {m['text'][:1500]}" for m in reversed(history))
    system = _rules(user) + "\nDATA (last 90 days, scoped to this user):\n" + json.dumps(data, default=str)[:60000]
    prompt = (f"Conversation so far:\n{convo}\n\n" if convo else "") + f"USER: {body.message}"
    await db.ai_messages.insert_one(AiMessage(session_id=sid, role="user", text=body.message, at=now_utc()).model_dump())

    async def done(answer: str) -> None:
        await db.ai_messages.insert_one(AiMessage(session_id=sid, role="assistant", text=answer, at=now_utc()).model_dump())
        await db.ai_sessions.update_one({"id": sid}, {"$set": {"updated_at": now_utc()}})
    res = _sse(_chat(system, sid), prompt, done)
    res.headers["X-Session-Id"] = sid
    return res


@router.post("/quotes/{id}/explain")
async def explain_quote(id: str, user: User = Depends(staff)):
    q = _quote_brief(await _load(id, user))
    system = _rules(user) + " Write for the CUSTOMER (they will read it on WhatsApp)."
    text = ("Explain this motor insurance quotation to the customer in under 170 words: which insurer is cheapest and by how much, what the premium includes "
            "(OD, add-ons, third party, GST), NCB applied, and 2-3 short tips. Plain text with short lines, no markdown tables, no internal notes.\n"
            + json.dumps(q, default=str))
    return _sse(_chat(system, f"explain-{id}-{uuid.uuid4().hex[:6]}"), text)


@router.post("/quotes/{id}/mismatch")
async def mismatch(id: str, body: AiMismatchIn, user: User = Depends(staff)):
    q = _quote_brief(await _load(id, user))
    ins = next((x for x in q["insurers"] if x["insurer"] == body.insurer), None)
    if not ins:
        raise HTTPException(status_code=400, detail="That insurer is not on this quotation")
    system = _rules(user) + " You are helping staff reconcile the app's premium with the insurer portal."
    text = ("Compare the calculator premium with the insurer portal figures below. Line by line (OD basic, loadings/kit, OD discount, NCB, IMT 23, add-ons, TP, "
            "kit TP, PA/LL, GST, final): show calculator vs portal and the difference, then list the most likely reasons (wrong IDV, discount %, NCB, zone/age slab, "
            "missing add-on, GST basis, rounding) and what to change in the calculator inputs. Be concise; use a simple aligned list.\n"
            f"CALCULATOR: {json.dumps({**{k: v for k, v in q.items() if k != 'insurers'}, 'insurer': ins}, default=str)}\n"
            f"PORTAL: {json.dumps(body.model_dump(exclude={'insurer'}), default=str)}")
    return _sse(_chat(system, f"mismatch-{id}-{uuid.uuid4().hex[:6]}"), text)


@router.post("/insights")
async def insights(days: int = 30, user: User = Depends(staff)):
    days = min(max(days, 7), 365)
    data = await _mis_snapshot(user, days)
    data.pop("recent_quotations", None)
    system = _rules(user)
    text = (f"Write a Policy MIS insights summary for the last {days} days: headline numbers, quote→policy conversion, top and lagging partners, insurer/product mix, "
            "month trend, pending matches to follow up, and 3 concrete actions. Use short headings and bullet points.\n" + json.dumps(data, default=str)[:60000])
    return _sse(_chat(system, f"insights-{user.id}-{uuid.uuid4().hex[:6]}"), text)
