"""On-Spot (Net of Commission) deposits: excess over the net payable and its automatic adjustment against the SAME partner's shortfalls.

Only cases with at least one recorded deposit take part (older On-Spot cases stay settled as before). The whole partner position is
recomputed from the deposits every time (never appended), so editing / deleting a deposit can never leave duplicate adjustments.
"""
from typing import Dict, List, Tuple

from lib.commission import commissions_for
from lib.db import db
from models.policy import NET_OF_COMMISSION, OnSpotLedger, OnSpotLink


def _r(x: float) -> float:
    return round(x + 0.0, 2)


def allocate(cases: List[dict]) -> Dict[str, OnSpotLedger]:
    """cases (one partner, oldest first): {id, policy_number, net, deposited}. Oldest excess clears the oldest shortfall first."""
    led: Dict[str, OnSpotLedger] = {}
    for c in cases:
        net, dep = float(c["net"]), float(c["deposited"])
        over = _r(max(dep - net, 0))
        led[c["id"]] = OnSpotLedger(net_payable=_r(net), deposited=_r(dep), excess=over, excess_balance=over, outstanding=_r(max(net - dep, 0)),
                                    gross_premium=c.get("gross"), commission=c.get("commission"), last_paid_on=c.get("last_paid_on"), deposit_count=c.get("count", 0))
    nums = {c["id"]: c.get("policy_number") for c in cases}
    donors = [c["id"] for c in cases if led[c["id"]].excess > 0]
    for c in cases:
        short = led[c["id"]]
        for d in donors:
            if short.outstanding <= 0:
                break
            src = led[d]
            amt = _r(min(src.excess_balance, short.outstanding))
            if amt <= 0:
                continue
            src.excess_balance = _r(src.excess_balance - amt)
            short.outstanding = _r(short.outstanding - amt)
            src.adjusted_to.append(OnSpotLink(policy_id=c["id"], policy_number=nums[c["id"]], amount=amt))
            short.adjusted_from.append(OnSpotLink(policy_id=d, policy_number=nums[d], amount=amt))
    for l in led.values():
        l.recon_status = recon_status(l)
    return led


def recon_status(l: OnSpotLedger) -> str:
    """Deposited = net → FULLY SETTLED · above → OVERPAID · nothing → UNPAID · short → PARTIALLY PAID (FULLY SETTLED once cleared by own excess elsewhere)."""
    if l.excess > 0:
        return "OVERPAID"
    if l.outstanding <= 0:
        return "FULLY SETTLED"
    return "UNPAID" if l.deposited <= 0 and not l.adjusted_from else "PARTIALLY PAID"


def _tracked_query(agent_id: str) -> dict:
    return {"agent_id": agent_id, "payment_mode": NET_OF_COMMISSION, "is_deleted": {"$ne": True}, "status": {"$ne": "duplicate"},
            "onspot_deposits.0": {"$exists": True}}


async def agent_ledgers(agent_id: str) -> Tuple[List[dict], Dict[str, OnSpotLedger]]:
    docs = await db.policies.find(_tracked_query(agent_id), {"_id": 0}).sort("created_at", 1).to_list(5000)
    comm = await commissions_for(docs) if docs else {}
    cases = []
    for d in docs:
        gross = (d.get("fields") or {}).get("gross_premium")
        if gross is None:
            continue
        c = comm.get(d["id"])
        kept = round(float((c.payable if c else None) or 0), 2)  # actual On-Spot commission recorded against the policy
        deps = d.get("onspot_deposits") or []
        cases.append({"id": d["id"], "policy_number": (d.get("fields") or {}).get("policy_number"), "net": float(gross) - kept,
                      "deposited": sum(float(p["amount"]) for p in deps), "gross": round(float(gross), 2), "commission": kept,
                      "last_paid_on": max((p.get("paid_on") or "" for p in deps), default="") or None, "count": len(deps)})
    return docs, allocate(cases)


async def refresh_agent(agent_id: str) -> Dict[str, OnSpotLedger]:
    """Recompute and store the partner's On-Spot positions (idempotent $set)."""
    from pymongo import UpdateOne
    _, led = await agent_ledgers(agent_id)
    ops = [UpdateOne({"id": pid}, {"$set": {"onspot_ledger": l.model_dump()}}) for pid, l in led.items()]
    if ops:
        await db.policies.bulk_write(ops, ordered=False)
    # cases that left the ledger (deposits removed, mode changed, premium unknown) drop their stale position
    await db.policies.update_many({"agent_id": agent_id, "onspot_ledger": {"$ne": None}, "id": {"$nin": list(led)}}, {"$set": {"onspot_ledger": None}})
    return led


async def tracked_agents(query: dict) -> List[str]:
    q = {"$and": [query, {"payment_mode": NET_OF_COMMISSION, "onspot_deposits.0": {"$exists": True}}]} if query else {"payment_mode": NET_OF_COMMISSION, "onspot_deposits.0": {"$exists": True}}
    return await db.policies.distinct("agent_id", q)


def describe(l: OnSpotLedger) -> str:
    parts = [l.recon_status, f"net payable ₹{l.net_payable:,.2f}", f"deposited ₹{l.deposited:,.2f}", f"outstanding ₹{l.outstanding:,.2f}"]
    if l.excess:
        parts.append(f"excess ₹{l.excess:,.2f} (balance ₹{l.excess_balance:,.2f})")
    parts += [f"₹{a.amount:,.2f} adjusted from excess of {a.policy_number or a.policy_id[:8]}" for a in l.adjusted_from]
    return " · ".join(parts)
