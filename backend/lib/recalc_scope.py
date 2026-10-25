"""Recalculation scope of one commission rule (grid line): a policy is in scope only when EVERY condition of that rule matches
it (insurer, broker ids, partner / group, product, RTO, age, fuel, business type, NCB, cover, GVW / CC / seats, make / model,
effective dates) AND today's grid actually picks that rule for the policy. Shared by the range list and by the recalculation
preview + execution, so what is shown is exactly what can be recalculated."""
from typing import Optional

from fastapi import HTTPException

from lib.commission import CONDITIONS, policy_context, rate_text
from lib.db import db
from models.commission import CommissionResult
from models.recalc import ExcludedReason, RecalcScope


async def load_rule(rule_id: str) -> dict:
    r = await db.commission_rules.find_one({"id": rule_id}, {"_id": 0})
    if not r:
        raise HTTPException(status_code=404, detail="Rule not found")
    return r


async def broker_names() -> dict:
    return {b["id"]: b["name"] for b in await db.brokers.find({}, {"_id": 0, "id": 1, "name": 1}).to_list(1000)}


def condition_miss(rule: dict, doc: dict, agents: dict, brokers: dict) -> Optional[str]:
    """First rule condition the policy fails (AND of all conditions), else None. Matching uses stable ids (broker_id, agent_id)."""
    ctx = policy_context(doc, agents.get(doc.get("agent_id")))
    for check, why, _ in CONDITIONS:
        if check(rule, ctx) is False:
            return why(rule, ctx, brokers)
    return None


def grid_miss(rule: dict, fresh: Optional[CommissionResult]) -> Optional[str]:
    """The policy matches the rule's conditions, but today's grid uses another (more specific) rule on that side."""
    side = rule["kind"]
    rid = getattr(fresh, f"{side}_rule_id", None) if fresh else None
    if rid == rule["id"]:
        return None
    other = getattr(fresh, f"{side}_rule_name", None) if fresh else None
    return f"Another {side} rule applies ({other})" if other else f"No {side} rule applies"


def tally(reasons: list[str]) -> list[ExcludedReason]:
    out: dict[str, int] = {}
    for r in reasons:
        key = r.split(", rule needs")[0] if ", rule needs" in r else r
        out[key] = out.get(key, 0) + 1
    return [ExcludedReason(reason=k, count=v) for k, v in sorted(out.items(), key=lambda x: -x[1])]


async def scope_of(rule: dict, brokers: Optional[dict] = None) -> RecalcScope:
    brokers = brokers if brokers is not None else await broker_names()
    partner = None
    if rule.get("agent_id"):
        a = await db.users.find_one({"id": rule["agent_id"]}, {"_id": 0, "username": 1, "full_name": 1})
        partner = f"{(a or {}).get('username', '').upper()} · {(a or {}).get('full_name', '')}".strip(" ·") or rule["agent_id"]
    elif rule.get("agent_group"):
        partner = f"Group {rule['agent_group']}"
    return RecalcScope(
        rule_id=rule["id"], rule_name=rule.get("name"), kind=rule["kind"], insurer=rule.get("insurer"),
        brokers=[brokers.get(b, b) for b in rule.get("broker_ids") or []], partner=partner, products=rule.get("products") or [],
        valid_from=rule.get("valid_from"), valid_to=rule.get("valid_to"), rate=rate_text(rule) or None,
    )
