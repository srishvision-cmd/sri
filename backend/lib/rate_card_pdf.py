"""Partner rate card → branded A4 PDF (same rows as My Commission Rates; payable only — never receivable or margin)."""
import io
from typing import Optional

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from lib.calc_pdf import NAVY, LINE, SOFT, _s
from lib.commission import product_type_of
from lib.product_names import display_product
from models.commission import AgentRateCard, AgentRate

ORDER = {"Private Car": 0, "Two Wheeler": 1, "PCV": 2, "GCV": 3, "Misc D": 4}
P = _s("rp", fontSize=7.4, leading=9)
PB = _s("rpb", fontSize=7.4, leading=9, fontName="Helvetica-Bold")
H = _s("rh", fontSize=7.4, leading=9, fontName="Helvetica-Bold", textColor=colors.white)
SEC = _s("rs", fontSize=9.5, leading=12, fontName="Helvetica-Bold", textColor=NAVY)
G = _s("rg", fontSize=7, leading=9, textColor=colors.HexColor("#64748B"))


def _rng(lo, hi, unit: str) -> Optional[str]:
    if lo is None and hi is None:
        return None
    if hi is None:
        return f"{unit} ≥ {lo:g}"
    return f"{unit} {lo or 0:g}–{hi:g}"


def _conds(r: AgentRate) -> str:
    parts = [_rng(r.gvw_min, r.gvw_max, "GVW kg"), _rng(r.cc_min, r.cc_max, "CC"), _rng(r.seating_min, r.seating_max, "Seats"),
             f"Age {', '.join(r.vehicle_ages)}" if r.vehicle_ages else None, f"Fuel {', '.join(r.fuel_types)}" if r.fuel_types else None,
             f"Business {', '.join(r.business_types)}" if r.business_types else None, f"Make {', '.join(r.makes)}" if r.makes else None,
             f"Model {r.model}" if r.model else None, {"with": "With NCB only", "without": "Without NCB only"}.get(r.ncb),
             {"package": "Package only", "satp": "SATP only"}.get(r.cover),
             (f"RTO {', '.join(r.rtos[:8])}{'…' if len(r.rtos) > 8 else ''}") if r.rtos else None,
             f"Not {', '.join(r.exclude_makes)}" if r.exclude_makes else None,
             f"Not new {', '.join(r.exclude_new_makes)}" if r.exclude_new_makes else None,
             (f"RTO not {', '.join(r.exclude_rtos[:6])}{'…' if len(r.exclude_rtos) > 6 else ''}") if r.exclude_rtos else None,
             f"Hazardous cargo −{r.hazardous_less:g}%" if r.hazardous_less else None,
             (f"Excluded RTOs {', '.join(r.declined_rtos[:6])}{'…' if len(r.declined_rtos) > 6 else ''}") if r.declined_rtos else None]
    return " · ".join(p for p in parts if p) or "All vehicles"


def _rate(r: AgentRate) -> str:
    out = [f"{k} {v:g}%" for k, v in (("OD", r.od_percent), ("TP", r.tp_percent), ("Net", r.net_percent), ("OD+TP", r.odtp_percent)) if v is not None]
    if r.flat_amount is not None:
        out.append(f"Rs {r.flat_amount:,.0f} flat")
    return " · ".join(out) or "-"


def rate_card_pdf(card: AgentRateCard, card_name: Optional[str]) -> bytes:
    W = 273 * mm
    head = Table([[Paragraph("<b>GI·MIS</b> <font size=8>General Insurance</font>", _s("b1", fontSize=14, leading=17, textColor=colors.white)),
                   Paragraph(f"<b>Partner Rate Card</b><br/><font size=7.5>as on {card.as_of}</font>", _s("b2", fontSize=11, leading=13, textColor=colors.white, alignment=2))]],
                 colWidths=[W * 0.6, W * 0.4])
    head.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), NAVY), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("TOPPADDING", (0, 0), (-1, -1), 5),
                              ("BOTTOMPADDING", (0, 0), (-1, -1), 5), ("LEFTPADDING", (0, 0), (-1, -1), 6), ("RIGHTPADDING", (0, 0), (-1, -1), 6)]))
    who = Paragraph(f"<b>{card.agent_name or 'All partners (common rates)'}</b>" + (f" &nbsp;·&nbsp; Partner ID {card.agent_code}" if card.agent_code else "")
                    + (f" &nbsp;·&nbsp; Rate card: <b>{card_name}</b>" if card_name else ""), _s("who", fontSize=9, leading=12))
    story = [head, Spacer(1, 3 * mm), who, Spacer(1, 3 * mm)]
    groups: dict[str, list[AgentRate]] = {}
    for r in card.rates:
        groups.setdefault(product_type_of(r.products) or "All products", []).append(r)
    if not groups:
        story.append(Paragraph("No payable rates are set for this partner yet.", P))
    for pt in sorted(groups, key=lambda k: ORDER.get(k, 9)):
        rows = sorted(groups[pt], key=lambda r: (r.insurer or "", ", ".join(r.products), r.gvw_min or 0, r.valid_from or ""))
        body = [[Paragraph(h, H) for h in ("Company", "Product", "Conditions", "Payable", "Effective")]] + [
            [Paragraph(r.insurer or "All companies", P), Paragraph(", ".join(display_product(p) or p for p in r.products) or pt, P), Paragraph(_conds(r), P),
             Paragraph(_rate(r), PB), Paragraph(f"{r.valid_from or '-'}{' → ' + r.valid_to if r.valid_to else ''}{' (upcoming)' if r.upcoming else ''}", P)] for r in rows]
        t = Table(body, colWidths=[42 * mm, 42 * mm, 121 * mm, 38 * mm, 30 * mm], repeatRows=1)
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), NAVY), ("GRID", (0, 0), (-1, -1), 0.4, LINE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                               ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, SOFT]), ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]))
        story += [Paragraph(f"{pt} <font size=7 color='#64748B'>({len(rows)} rate{'s' if len(rows) != 1 else ''})</font>", SEC), Spacer(1, 1.2 * mm), t, Spacer(1, 3 * mm)]
    story.append(Paragraph("Payable commission on net premium as per the conditions shown; subject to policy verification, cheque clearance and the insurer's "
                           "declined RTO / model lists. Rates may change from the effective date communicated. Generated on demand — not a contract.", G))
    out = io.BytesIO()
    SimpleDocTemplate(out, pagesize=landscape(A4), leftMargin=12 * mm, rightMargin=12 * mm, topMargin=10 * mm, bottomMargin=10 * mm,
                      title=f"Partner rate card {card.agent_code or ''}").build(story)
    return out.getvalue()
