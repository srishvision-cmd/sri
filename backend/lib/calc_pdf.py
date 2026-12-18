"""Quotation A4 PDF — insurer branding only (no Srishvision logo / name), no commission, internal rules or remarks.
Always one page: single insurer → detailed quotation; several insurers → complete comparison quotation. Streamed, never stored."""
import io
from contextvars import ContextVar
from datetime import date
from typing import Dict, List, Optional

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus.doctemplate import LayoutError
from reportlab.platypus import KeepTogether
from reportlab.platypus import Flowable, Image, KeepInFrame, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from lib.calc_engine import NCB_CLAIM, NCB_LAPSED, NCB_RETAINED, imt23_block
from models.calculator import ADDON_COVERS, InsurerQuote, Quotation
from lib.product_names import display_product

NAVY = colors.HexColor("#1F4E8C")
BLUE = colors.HexColor("#1D4ED8")
LINE = colors.HexColor("#D6DEEB")
SOFT = colors.HexColor("#F5F8FD")
GOLD = colors.HexColor("#FDF3D6")
STATUS_TEXT = {"declined": "DECLINED", "restricted": "RESTRICTED", "ineligible": "NOT ELIGIBLE", "incomplete": "INCOMPLETE"}
FRAME_H = 297 * mm - 8 * mm - 11 * mm - 12  # A4 − top / bottom margins − frame padding
TOP_M, BOT_M = 8 * mm, 11 * mm
MIN_PAGE_H, MAX_PAGE_H = 120 * mm, 420 * mm  # compact short quotations · beyond A3 height the quotation continues on another page
W = 181 * mm  # frame width (A4 − 2×12 mm margins − frame padding)
COVER = {"Package": "Comprehensive (OD + TP)", "SAOD": "Standalone Own Damage", "SATP": "Liability Only (TP)"}
POLICY = {"Package": "Package Policy", "SAOD": "Standalone OD Policy", "SATP": "Liability Only Policy"}
TERMS = ["Coverage, exclusions and limits are as per the insurer's policy wordings.", "This is a quotation and not a confirmation of cover or policy issuance.",
         "Please refer to the insurer's policy document for complete terms, conditions and exclusions."]
NCB_TERMS = ["NCB is not applicable if any claim has been made during the previous policy year.",
             "If renewal is not completed within 90 days from expiry, accumulated NCB will lapse and reset to 0%.",
             "The insurer may require physical vehicle inspection before accepting renewal after policy expiry."]


def _s(name, **kw) -> ParagraphStyle:
    base = dict(fontName="Helvetica", fontSize=8, leading=10, textColor=colors.HexColor("#1E293B"))
    base.update(kw)
    return ParagraphStyle(name, **base)


P8, P8B, P7G = _s("p8"), _s("p8b", fontName="Helvetica-Bold"), _s("p7g", fontSize=7, leading=9, textColor=colors.HexColor("#64748B"))
WHITE = _s("w", fontName="Helvetica-Bold", fontSize=9, textColor=colors.white)
P7 = _s("p7", fontSize=7, leading=8.6)
CEN = _s("c", alignment=1)
CENB = _s("cb", alignment=1, fontName="Helvetica-Bold")


def _rs(v: Optional[float]) -> str:
    return "-" if v is None else f"{v:,.0f}"


def _n(v) -> str:
    return "-" if v is None else f"{v:g}"


class Mark(Flowable):
    """Vector green tick / red cross / grey dash — no symbol font needed."""

    def __init__(self, a: str, size: float = 8.5, center: bool = True):
        super().__init__()
        self.a, self.size, self.center = a, size, center
        self._aw = size

    def wrap(self, aw, ah):
        self._aw = aw if self.center else self.size
        return self._aw, self.size

    def draw(self):
        c, r = self.canv, self.size / 2
        c.translate((self._aw - self.size) / 2, 0)
        c.setFillColor(colors.HexColor("#16A34A" if self.a == "available" else "#DC2626" if self.a == "not_available" else "#9CA3AF"))
        c.circle(r, r, r, stroke=0, fill=1)
        c.setStrokeColor(colors.white)
        c.setLineWidth(1.3)
        if self.a == "available":
            c.lines([(r * 0.5, r * 1.0, r * 0.85, r * 0.6), (r * 0.85, r * 0.6, r * 1.5, r * 1.4)])
        elif self.a == "not_available":
            c.lines([(r * 0.6, r * 0.6, r * 1.4, r * 1.4), (r * 0.6, r * 1.4, r * 1.4, r * 0.6)])
        else:
            c.line(r * 0.55, r, r * 1.45, r)


def _logo(data: Optional[bytes], h: float, maxw: float):
    if not data:
        return None
    try:
        img = Image(io.BytesIO(data))
        ratio = img.imageWidth / float(img.imageHeight or 1)
        img.drawHeight, img.drawWidth = h, min(h * ratio, maxw)
        if img.drawWidth < h * ratio:
            img.drawHeight = img.drawWidth / ratio
        img.hAlign = "CENTER"
        return img
    except Exception:
        return None


def _bar(title: str, width: float) -> Table:
    t = Table([[Paragraph(title, WHITE)]], colWidths=[width])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), NAVY), ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)]))
    return t


HI = "#1D4ED8"  # accent for Eligible NCB / IDV


def _hi(text: str) -> str:
    return f"<b><font color='{HI}'>{text}</font></b>"


def _cd(x: InsurerQuote) -> Optional[float]:
    """Internal Customer Discount (₹) — shown only when > 0 and within the Final Premium of a completed quote."""
    cd = x.inputs.customer_discount
    return cd if cd and cd > 0 and x.status not in STATUS_TEXT and cd <= x.breakdown.final_premium else None


def _tp_label(x: InsurerQuote) -> str:
    """Electric PCV: show the battery band row and Basic TP + per-passenger calculation."""
    t = (x.applied or {}).get("tp_rate") or {}
    if "EV" in (t.get("label") or "") or "E-Rickshaw" in (t.get("label") or ""):
        return f"Third Party Premium – {t['label']}: Rs {t['premium']:,.0f} + Rs {t.get('per_passenger') or 0:,.0f} x {t.get('passengers', 0)} passenger(s)"
    return "Third Party (TP) Premium"


def _net_premium(b) -> float:
    return b.final_premium - b.gst  # = Net OD (incl. add-ons & IMT) + Net TP (TP + PA / LL + kit TP − TPPD), existing values


def SATP_NOTE() -> Paragraph:  # noqa: N802 — fresh flowable per build pass
    return Paragraph("<b>Note:</b> Own Damage (OD) to the insured vehicle is <b>NOT covered</b> under this Liability Only (SATP) policy — it covers third-party liability "
                     "and the selected PA / legal liability covers only.", _s("satp", fontSize=8, leading=10, textColor=colors.HexColor("#9A3412")))


def tariff_card_pdf(tp_rows: List[dict], kit: dict, as_of: str) -> bytes:
    """One-page reference: active IRDAI TP rates (Calculator Masters → TP Rates) + fixed CNG/LPG kit values. Read-only, generated on demand."""
    def band(d):
        parts = []
        if d.get("min_cc") or (d.get("max_cc") or 999999) < 999999:
            parts.append(f"{'kW' if d.get('electric') else 'CC'} {d['min_cc']:g}–{d['max_cc']:g}" if d["max_cc"] < 999999 else f"{'kW' if d.get('electric') else 'CC'} > {d['min_cc']:g}")
        if d.get("min_gvw") or (d.get("max_gvw") or 9999999) < 9999999:
            parts.append(f"GVW {d['min_gvw']:g}–{d['max_gvw']:g} kg" if d["max_gvw"] < 9999999 else f"GVW > {d['min_gvw']:g} kg")
        if d.get("min_seats") or (d.get("max_seats") or 999) < 999:
            parts.append(f"{d['min_seats']}–{d['max_seats']} pax" if d["max_seats"] < 999 else f"> {d['min_seats'] - 1} pax")
        return ", ".join(parts) or "All"
    order = {"Private Car": 0, "Two Wheeler": 1, "PCV": 2, "GCV": 3, "Misc D": 4}
    rows = sorted(tp_rows, key=lambda d: (order.get(d["product_type"], 9), int(d.get("term_years") or 1), bool(d.get("electric")), d.get("segment") or "",
                                          d.get("min_cc") or 0, d.get("min_gvw") or 0, d.get("min_seats") or 0))
    S7 = _s("t7", fontSize=6.6, leading=7.6)
    body = [["Product", "Type", "Fuel", "Band", "Term", "Basic TP (Rs)", "Per passenger (Rs)"]] + [
        [d["product_type"], Paragraph(d.get("segment") or d.get("label") or "-", S7), "Electric" if d.get("electric") else "Non-EV", Paragraph(band(d), S7),
         f"{int(d.get('term_years') or 1)} yr", _rs(d["premium"]), _rs(d["per_passenger"]) if d.get("per_passenger") else "-"] for d in rows]
    t = _grid(body, [22 * mm, 34 * mm, 15 * mm, 46 * mm, 12 * mm, 26 * mm, 26 * mm], zebra=True)
    t.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 6.6), ("TOPPADDING", (0, 0), (-1, -1), 0.6), ("BOTTOMPADDING", (0, 0), (-1, -1), 0.6),
                           ("ALIGN", (4, 0), (-1, -1), "RIGHT")]))
    kt = _grid([["CNG / LPG kit (IRDA tariff — fixed, not editable)", "Value"],
                ["Kit OD — % of declared kit IDV / value", f"{kit['kit_external_od_rate_percent']:g}%"],
                ["Kit OD loading — % of vehicle Basic OD (no kit value; PCV 3W internal kit)", f"{kit['kit_undeclared_od_loading_percent']:g}%"],
                ["CNG/LPG kit TP liability per year (compulsory, all insurers)", f"Rs {kit['kit_tp_liability']:g}"]], [W - 30 * mm, 30 * mm])
    head = Paragraph(f"<b>IRDAI Motor TP Tariff — Reference Card</b> <font size=8 color='#64748B'>&nbsp; active rates as on {as_of} · PCV TP = Basic + per passenger × licensed passengers (seating − driver)</font>",
                     _s("tc", fontSize=12, leading=15, textColor=colors.HexColor("#0B2A5B")))
    out = io.BytesIO()
    SimpleDocTemplate(out, pagesize=A4, leftMargin=12 * mm, rightMargin=12 * mm, topMargin=8 * mm, bottomMargin=8 * mm, title="IRDAI TP tariff reference card").build(
        [head, Spacer(1, 2 * mm), KeepInFrame(W, 222 * mm, [t], mode="shrink"), Spacer(1, 2 * mm), kt,
         Spacer(1, 1.5 * mm), Paragraph("Internal reference for back office — figures come from Calculator Masters → TP Rates; GST extra.", P7G)])
    return out.getvalue()


def _kv(rows, widths) -> Table:
    t = Table([[Paragraph(k, P8), ":", Paragraph(str(v if v not in (None, "") else "-"), P8)] for k, v in rows], colWidths=widths)
    t.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 8), ("TOPPADDING", (0, 0), (-1, -1), 0.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 0.5)]))
    return t


def _box(title: str, body, width: float) -> Table:
    t = Table([[_bar(title, width)], [body]], colWidths=[width])
    t.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.5, LINE), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                           ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 1), (-1, 1), 3), ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    return t


def _side(a, b, wa: float, wb: float, gap: float = 4 * mm) -> Table:
    t = Table([[a, "", b]], colWidths=[wa, gap, wb])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0)]))
    return t


def _grid(rows, widths, header_bg=SOFT, final_row: Optional[int] = None, zebra: bool = False) -> Table:
    t = Table(rows, colWidths=widths, repeatRows=1)
    st = [("FONTSIZE", (0, 0), (-1, -1), 8), ("BACKGROUND", (0, 0), (-1, 0), header_bg), ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
          ("LINEBELOW", (0, 0), (-1, -1), 0.3, LINE), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("TOPPADDING", (0, 0), (-1, -1), 0.7), ("BOTTOMPADDING", (0, 0), (-1, -1), 0.7)]
    if final_row is not None:
        st += [("BACKGROUND", (0, final_row), (-1, final_row), GOLD), ("FONTNAME", (0, final_row), (-1, final_row), "Helvetica-Bold"),
               ("FONTSIZE", (0, final_row), (-1, final_row), 11), ("TOPPADDING", (0, final_row), (-1, final_row), 4), ("BOTTOMPADDING", (0, final_row), (-1, final_row), 4)]
    t.setStyle(TableStyle(st))
    return t


def _meta(q: Quotation, product: bool) -> Table:
    rows = [("Quotation No.", q.number), ("Quotation Date", q.updated_at.strftime("%d %b %Y"))]
    if product:
        rows.append(("Product", f"{q.vehicle.product_type} – {display_product(q.vehicle.product_code) or q.vehicle.policy_type}"))
    t = _kv(rows, [27 * mm, 3 * mm, 32 * mm])
    box = Table([[t]], colWidths=[64 * mm])
    box.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), SOFT), ("BOX", (0, 0), (-1, -1), 0.5, LINE)]))
    return box


def _assist(contact: dict, width: float) -> Table:
    rows = [[Paragraph("<b>For Assistance</b>", _s("fa", fontSize=10, leading=12, textColor=NAVY))],
            [Paragraph(f"<b>{contact.get('name') or '-'}</b>{' (' + contact['code'] + ')' if contact.get('code') else ''}", P8)]]
    if contact.get("mobile"):
        rows.append([Paragraph(f"Mobile: {contact['mobile']}", P8)])
    if contact.get("email"):
        rows.append([Paragraph(f"Email: {contact['email']}", P8)])
    t = Table(rows, colWidths=[width])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), SOFT), ("BOX", (0, 0), (-1, -1), 0.5, LINE), ("TOPPADDING", (0, 0), (-1, -1), 1.5)]))
    return t


def _assist_line(contact: dict, width: float) -> Table:
    bits = [f"<b>{contact.get('name') or '-'}</b>{' (' + contact['code'] + ')' if contact.get('code') else ''}"]
    if contact.get("mobile"):
        bits.append(f"Mobile: {contact['mobile']}")
    if contact.get("email"):
        bits.append(f"Email: {contact['email']}")
    t = Table([[Paragraph("<font color='#1D4ED8'><b>For Assistance:</b></font>&nbsp; " + " &nbsp;·&nbsp; ".join(bits), P8)]], colWidths=[width])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), SOFT), ("BOX", (0, 0), (-1, -1), 0.5, LINE), ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)]))
    return t


def _value(x: InsurerQuote, key: str) -> str:
    if x.status in STATUS_TEXT:
        return STATUS_TEXT[x.status]
    return _rs(x.breakdown.net_od + x.breakdown.addons) if key == "net_od_incl" else _rs(getattr(x.breakdown, key))


def _d(iso: Optional[str]) -> Optional[str]:
    try:
        return date.fromisoformat(iso[:10]).strftime("%d %b %Y") if iso else None
    except ValueError:
        return iso


def _ncb_rows(q: Quotation, x: Optional[InsurerQuote]) -> list:
    """Customer-facing NCB / renewal-gap facts (no internal rule text)."""
    v, a = q.vehicle, (x.applied if x else {}) or {}
    rows = [("Previous NCB", f"{v.previous_ncb:g}%"), ("Claim in Previous Year", "Yes" if v.claim_last_year else "No")]
    if "ncb_percent" in a:
        rows.append(("<b>Eligible NCB</b>", _hi(f"{a['ncb_percent']:g}%")))
    g = a.get("renewal_gap")
    if v.previous_policy_expiry:
        rows.append(("Previous Policy Expiry", _d(v.previous_policy_expiry)))
    if g and g.get("policy_start"):
        rows.append(("Proposed Policy Start", _d(g["policy_start"])))
    elif v.policy_expired is not None:
        rows.append(("Policy Expired", ("Yes — more than 90 days ago" if v.expired_over_90 else "Yes — within 90 days") if v.policy_expired else "No"))
    if g:
        if g["expired"]:
            rows.append(("Coverage Gap", f"{g['days']} day(s) after expiry — vehicle NOT insured until the new policy starts" if g.get("days") is not None
                         else "Previous policy expired — vehicle NOT insured until the new policy starts"))
            if a.get("inspection_note"):
                rows.append(("Inspection", "Vehicle inspection may be required by the insurer before the policy is issued"))
    note = a.get("ncb_note")
    if note in (NCB_RETAINED, NCB_LAPSED, NCB_CLAIM):
        rows.append(("NCB Status", note))
    return rows


def _addon_label(b) -> str:
    names = ", ".join(b.addon_lines)
    return "Selected Add-on Premiums" + (f"<br/><font size=6.5 color='#64748B'>{names}</font>" if names else "")


def _extra_rows(q: Quotation, x: InsurerQuote) -> list:
    """Section 7 — customer-relevant rows only, applicable to this product (no rules / remarks)."""
    v, b, i = q.vehicle, x.breakdown, x.inputs
    rows = []
    if v.policy_type != "SAOD":
        corp = v.customer_type == "Corporate"
        rows.append(["PA to Owner Cover", "Not applicable (Corporate)" if corp else ("Selected" if i.pa_owner else "Not Selected"), _rs(b.pa_owner)])
        if v.product_type != "GCV":
            rows.append(["Unnamed PA Cover", f"Selected (Rs {i.unnamed_pa_si:,.0f})" if i.unnamed_pa else "Not Selected", _rs(b.unnamed_pa)])
        if v.product_type != "Two Wheeler":
            rows.append([Paragraph("PA to Paid Driver / Legal Liability", P8), "Selected" if i.ll_paid_driver else "Not Selected", _rs(b.paid_driver)])
        if v.product_type == "GCV":
            rows.append([Paragraph("LL to Coolies / Cleaners", P8), f"{i.ll_employees} person(s)" if i.ll_employees else "Not Selected", _rs(b.ll_employees)])
    if v.policy_type != "SATP" and imt23_block(v) is None:
        rows.append(["IMT Covers (IMT 23)", "Selected" if b.imt23 else "Not Selected", _rs(b.imt23)])
    if v.policy_type != "SAOD":
        rows.append(["TPPD Limit", "Rs 6,000 (restricted)" if i.tppd_restricted else "Rs 7.5 Lakh", f"-{_rs(b.tppd_discount)}" if b.tppd_discount else "Included"])
    if v.policy_type != "SATP":
        rows.append(["Other Covers (Add-ons)", ", ".join(b.addon_lines) or "Not Selected", _rs(b.addons) if b.addons else "-"])
    return rows


def _terms(width: float) -> Table:
    allt = TERMS + NCB_TERMS
    half = (len(allt) + 1) // 2
    pad = [("TOPPADDING", (0, 0), (-1, -1), 0.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 0.5)]
    colt = lambda a, b: Table([[Paragraph(f"{n + 1}.&nbsp; {allt[n]}", P7)] for n in range(a, b)], colWidths=[width / 2 - 1], style=pad)
    t = Table([[colt(0, half), colt(half, len(allt))]], colWidths=[width / 2] * 2)
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0)]))
    return t


VEHICLE_IMG: ContextVar[Optional[bytes]] = ContextVar("VEHICLE_IMG", default=None)  # AI vehicle picture (lib/vehicle_image) or None


def _vehicle_boxes(q: Quotation, x: Optional[InsurerQuote], half: float) -> tuple:
    v = q.vehicle
    cust = _box("1.  Customer Details", _kv([("Customer Type", v.customer_type), ("Customer Name", v.customer_name), ("Mobile No.", v.mobile), ("Email ID", v.email),
                                           ("Address", v.address)], [27 * mm, 3 * mm, half - 32 * mm]), half)
    left = [("Reg. No.", v.reg_no), ("Make", v.make), ("Model", v.model), ("Variant", v.variant), ("Mfg. Year", v.manufacture_year)]
    kit = f"CNG/LPG kit – {v.kit_type or '-'}" if v.cng_kit and not v.electric else None
    right = [("Fuel Type", v.fuel + (f" ({kit})" if kit else "") if v.fuel else v.fuel), ("kW" if v.electric else "CC", _n(v.cc)), ("Seating", v.seating),
             ("<b>IDV (Rs)</b>", _hi(_rs(v.idv) + (f" + kit {_rs(v.kit_idv)} = {_rs((v.idv or 0) + v.kit_idv)}" if kit and v.kit_type == "External" and v.kit_idv else ""))),
             ("RTO", f"{v.rto_code or (v.reg_no or '')[:4]} {v.rto_location or ''}".strip())]
    vrows = [[Paragraph(a[0], P8), ":", Paragraph(str(a[1] if a[1] not in (None, "") else "-"), P8), Paragraph(b_[0], P8), ":", Paragraph(str(b_[1] if b_[1] not in (None, "") else "-"), P8)]
             for a, b_ in zip(left, right)]
    vt = Table(vrows, colWidths=[17 * mm, 2.5 * mm, 27 * mm, 17 * mm, 2.5 * mm, half - 66 * mm])
    vt.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 8), ("TOPPADDING", (0, 0), (-1, -1), 0.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 0.5)]))
    veh = _box("2.  Vehicle Details", vt, half)
    pl = [("Product Category", v.product_type), ("Product", display_product(v.product_code) or POLICY[v.policy_type]), ("Policy Tenure", "1 Year"), ("Cover Type", COVER[v.policy_type])]
    nr = _ncb_rows(q, x) if v.policy_type != "SATP" else []
    pol = _box("3.  Policy Details", _side(_kv(pl, [27 * mm, 3 * mm, half - 30 * mm]), _kv(nr, [32 * mm, 3 * mm, half - 35 * mm]) if nr else "", half, half), W)
    return cust, veh, pol


def _ins_head(logo: Optional[bytes], name: str, col: float, h: float, font: float = 8) -> Table:
    """Insurer column header: logo (aspect kept, centred, fixed box height) above the centred name — same height for every insurer."""
    lg = _logo(logo, h, col - 6 * mm) or Spacer(1, h)
    t = Table([[lg], [Paragraph(f"<b>{name}</b>", _s(f"ih{font}", fontSize=font, leading=font + 1.5, alignment=1, fontName="Helvetica-Bold"))]],
              colWidths=[col - 2], rowHeights=[h + 1.5 * mm, None])
    t.setStyle(TableStyle([("ALIGN", (0, 0), (-1, -1), "CENTER"), ("VALIGN", (0, 0), (-1, 0), "MIDDLE"), ("VALIGN", (0, 1), (-1, 1), "TOP"),
                           ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0), ("TOPPADDING", (0, 0), (-1, -1), 0.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 0.5)]))
    return t


def _legend(narrow: bool = False) -> Table:
    a, n, u = [Mark("available", center=False), "Available (Yes)"], [Mark("not_available", center=False), "Not Available (No)"], [Mark("unknown", center=False), "Not Confirmed / Not Applicable"]
    rows, w = ([a + n, u + ["", ""]], [4 * mm, 24 * mm, 4 * mm, 26 * mm]) if narrow else ([a + n + u], [4 * mm, 22 * mm, 4 * mm, 26 * mm, 4 * mm, 40 * mm])
    return Table(rows, colWidths=w, hAlign="LEFT", style=[("FONTSIZE", (0, 0), (-1, -1), 7), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("SPAN", (1, 1), (3, 1)) if narrow else ("FONTSIZE", (0, 0), (-1, -1), 7),
                                                           ("TOPPADDING", (0, 0), (-1, -1), 0.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 0.5)])


def _detail_page(q: Quotation, x: InsurerQuote, logo: Optional[bytes], contact: dict, gst: dict) -> list:
    v, b = q.vehicle, x.breakdown
    lg = _logo(logo, 14 * mm, 32 * mm) or Paragraph(f"<b>{x.insurer}</b>", P8B)
    title = [Paragraph(f"<b>{x.insurer}</b>", _s("t", fontName="Helvetica-Bold", fontSize=15, leading=18, textColor=colors.HexColor("#0F2D63"))),
             Paragraph("Motor Insurance Quotation", _s("t2", fontSize=10, leading=13)), Paragraph(f"{display_product(v.product_code) or v.product_type} – {POLICY[v.policy_type]}", _s("t3", fontSize=9, leading=12))]
    vp = _logo(VEHICLE_IMG.get(), 16 * mm, 28 * mm)  # AI vehicle picture (none → layout unchanged)
    head = Table([[lg, title, vp, _meta(q, True)]], colWidths=[34 * mm, 55 * mm, 28 * mm, 64 * mm]) if vp else Table([[lg, title, _meta(q, True)]], colWidths=[34 * mm, 83 * mm, 64 * mm])
    head.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                              ("LINEBELOW", (0, 0), (-1, 0), 1.6, NAVY)]))
    half = (W - 4 * mm) / 2
    cust, veh, pol = _vehicle_boxes(q, x, half)
    kit_after = (x.applied or {}).get("kit", {}).get("basis") == "after_discount"
    load = b.gvw_loading or b.capacity_loading or (b.kit_od and not kit_after)
    km = ((x.applied or {}).get("kit") or {}).get("method")
    kit_lbl = ("CNG/LPG Kit OD Premium (4% of kit IDV)" if km == "declared_kit_value" else "CNG/LPG Kit OD Loading (5% of Basic OD)" if km == "loading"
               else ("External CNG/LPG Kit OD Premium" if v.kit_idv else "Undeclared CNG/LPG Kit OD Loading") if v.kit_type == "External" else "Internal CNG/LPG Kit OD Loading")
    lines = []
    if v.policy_type != "SATP":
        lines += [("Basic OD Premium", b.base_od if load else b.basic_od),
                  *([("GVW Loading", b.gvw_loading)] if b.gvw_loading else []), *([("Carrying Capacity Loading", b.capacity_loading)] if b.capacity_loading else []), *([(kit_lbl, b.kit_od)] if b.kit_od and not kit_after else []),
                  *([("Adjusted Basic OD Premium", b.basic_od)] if load else []), ("OD Discount (-)", b.od_discount), *([(kit_lbl + " (after OD discount)", b.kit_od)] if b.kit_od and kit_after else []),
                  (f"No Claim Bonus (-) @ {x.applied.get('ncb_percent', 0):g}%", b.ncb),
                  *([("IMT 23 (IMT Covers)", b.imt23)] if b.imt23 else []), (_addon_label(b), b.addons),
                  ("<b>Net OD Premium (incl. Add-ons" + (" &amp; IMT Covers" if b.imt23 else "") + ")</b>", b.net_od + b.addons)]
    if v.policy_type != "SAOD":
        lines += [(_tp_label(x), b.tp)]
        lines += [(l, val) for l, val in (("TPPD Discount (-)", b.tppd_discount), ("PA to Owner", b.pa_owner), ("Unnamed PA", b.unnamed_pa),
                                          ("PA to Paid Driver / Legal Liability", b.paid_driver), ("LL to Coolies / Cleaners", b.ll_employees),
                                          ("CNG/LPG Kit TP Liability", b.kit_tp)) if val]
    lines += [("<b>Net Premium (Net OD + Net TP)</b>", _net_premium(b))]
    lines += [(f"GST @ {gst['od']:g}% (on Net OD incl. Add-ons)", b.gst_od)] if v.policy_type != "SATP" else []
    lines += [(f"GST @ {gst['tp']:g}% (on TP)", b.gst_tp)] if v.policy_type != "SAOD" else []
    ok = x.status not in STATUS_TEXT
    rows = [["S.No.", "Particulars", "Amount (Rs)"]] + [[str(n), Paragraph(l, P8), _rs(val) if ok else ""] for n, (l, val) in enumerate(lines, 1)]
    rows.append(["", Paragraph("<b>Final Premium (Rs)</b>", _s("fp", fontName="Helvetica-Bold", fontSize=11, leading=13)), _rs(b.final_premium) if ok else STATUS_TEXT[x.status]])
    final_at = len(rows) - 1
    cd = _cd(x)
    if cd:  # internal concession — insurer's Final Premium stays as is
        rows += [["", Paragraph("Customer Discount (-)", P8), _rs(cd)], ["", Paragraph("<b>Total Payable by Customer (Rs)</b>", P8B), _rs(b.final_premium - cd)]]
    lw = 100 * mm
    rw = W - lw - 4 * mm
    prem = _grid(rows, [10 * mm, 62 * mm, 28 * mm], final_row=final_at)
    net_at = next((n for n, (l, _) in enumerate(lines, 1) if l.startswith("<b>Net OD")), None)
    np_at = next(n for n, (l, _) in enumerate(lines, 1) if l.startswith("<b>Net Premium"))
    prem.setStyle(TableStyle([("ALIGN", (0, 0), (0, -1), "CENTER"), ("ALIGN", (2, 0), (2, -1), "RIGHT"),
                              ("BACKGROUND", (0, np_at), (-1, np_at), SOFT), ("FONTNAME", (2, np_at), (2, np_at), "Helvetica-Bold")]
                             + ([("BACKGROUND", (0, net_at), (-1, net_at), SOFT), ("FONTNAME", (2, net_at), (2, net_at), "Helvetica-Bold")] if net_at else [])
                             + ([("FONTNAME", (2, final_at + 1), (2, -1), "Helvetica-Bold"), ("BACKGROUND", (0, final_at + 2), (-1, final_at + 2), SOFT)] if cd else [])))
    covers = ADDON_COVERS + [c for c in b.addon_lines if c not in ADDON_COVERS]
    addon = _grid([["Add-on Cover", "Availability"], *[[Paragraph(c, P8), Mark(x.availability.get(c, "unknown"))] for c in covers]], [rw - 24 * mm, 24 * mm])
    satp = q.vehicle.policy_type == "SATP"  # TP-only sheet: no Add-on Availability or OD / NCB terms
    ew = lw if satp else rw
    ext = _grid([["Particulars", "Selected Option", "Premium (Rs)"],
                 *[[Paragraph(r[0], P7) if isinstance(r[0], str) else r[0], Paragraph(r[1], CEN) if isinstance(r[1], str) else r[1], r[2]] for r in _extra_rows(q, x)]],
                [ew * 0.44, ew * 0.34, ew * 0.22])
    ext.setStyle(TableStyle([("ALIGN", (1, 0), (-1, -1), "CENTER")]))
    flat = [("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0), ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0)]
    if satp:
        left = Table([[_box("4.  Premium Breakup", prem, lw)], [Spacer(1, 1.5 * mm)], [_box("5.  Additional Details", ext, lw)]], colWidths=[lw], style=flat)
        return [head, Spacer(1, 2 * mm), _side(cust, veh, half, half), Spacer(1, 1.5 * mm), pol, Spacer(1, 1.5 * mm), _side(left, _assist(contact, 54 * mm), lw, rw),
                Spacer(1, 2 * mm), SATP_NOTE()]
    right = Table([[_box("5.  Add-on Coverage Availability", Table([[addon], [_legend(True)]], colWidths=[rw], style=[("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0)]), rw)],
                   [Spacer(1, 1.5 * mm)], [_box("6.  Additional Details", ext, rw)]], colWidths=[rw], style=flat)
    return [head, Spacer(1, 2 * mm), _side(cust, veh, half, half), Spacer(1, 1.5 * mm), pol, Spacer(1, 1.5 * mm), _side(_box("4.  Premium Breakup", prem, lw), right, lw, rw),
            Spacer(1, 1.5 * mm), _box("7.  Important Terms &amp; Conditions (incl. NCB)", _terms(W), W), Spacer(1, 1.5 * mm), _assist_line(contact, W)]


def _comparison_page(q: Quotation, quotes: List[InsurerQuote], logos: Dict[str, Optional[bytes]], contact: dict, gst: Optional[dict] = None) -> list:
    v = q.vehicle
    title = [Paragraph("<b>Motor Insurance Quotation – Comparison</b>", _s("ct", fontName="Helvetica-Bold", fontSize=15, leading=19, textColor=colors.HexColor("#0F2D63"))),
             Paragraph(f"{display_product(v.product_code) or v.product_type} – {POLICY[v.policy_type]}", _s("c3", fontSize=9, leading=12))]
    vp = _logo(VEHICLE_IMG.get(), 16 * mm, 28 * mm)
    head = Table([[title, vp, _meta(q, False)]] if vp else [[title, _meta(q, False)]], colWidths=[89 * mm, 28 * mm, 64 * mm] if vp else [117 * mm, 64 * mm],
                 style=[("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 4), ("LINEBELOW", (0, 0), (-1, 0), 1.6, NAVY)])
    half = (W - 4 * mm) / 2
    first_ok = next((x for x in quotes if x.applied.get("ncb_percent") is not None), quotes[0])
    cust, veh, pol = _vehicle_boxes(q, first_ok, half)
    first = 52 * mm
    col = (W - first) / len(quotes)
    hdr = [Paragraph("<b>Particulars</b>", P8)] + [_ins_head(logos.get(x.insurer), x.insurer, col, 8 * mm) for x in quotes]
    od, tp = v.policy_type != "SATP", v.policy_type != "SAOD"
    imt = any(x.breakdown.imt23 for x in quotes)
    kit_after = lambda x: (x.applied or {}).get("kit", {}).get("basis") == "after_discount"
    kit_pre = lambda x: 0 if kit_after(x) else x.breakdown.kit_od  # after-discount kit is NOT part of Basic OD — shown on its own line
    load = any(x.breakdown.gvw_loading or x.breakdown.capacity_loading or kit_pre(x) for x in quotes)
    any_kit_after = any(kit_after(x) and x.breakdown.kit_od for x in quotes)
    kit_tp = any(x.breakdown.kit_tp for x in quotes)
    lines = []
    if od:
        lines += [*([("Basic OD Premium", "base_od"), ("OD Loading (GVW / Capacity / CNG-LPG Kit)", "_load"), ("Adjusted Basic OD Premium", "basic_od")] if load else [("Basic OD Premium", "basic_od")]),
                  ("OD Discount (-)", "od_discount"), *([("CNG/LPG Kit OD Loading (after OD discount)", "_kit_after")] if any_kit_after else []), ("No Claim Bonus (-)", "ncb"), *([("IMT 23 (IMT Covers)", "imt23")] if imt else []), ("Selected Add-on Premiums", "addons"),
                  ("Net OD Premium (incl. Add-ons" + (" & IMT" if imt else "") + ")", "net_od_incl")]
    if tp:
        lines += [(_tp_label(quotes[0]) if quotes else "Third Party Premium", "tp"), *([("CNG/LPG Kit TP Liability", "kit_tp")] if kit_tp else []), ("PA / Legal Liability & TPPD", "_pa")]
    lines += [("Net Premium (Net OD + Net TP)", "_net"), ("GST", "gst")]
    rows = [hdr]
    for l, k in lines:
        cells = []
        for x in quotes:
            bb = x.breakdown
            if x.status in STATUS_TEXT:
                cells.append(STATUS_TEXT[x.status])
            elif k == "_load":
                cells.append(_rs(bb.gvw_loading + bb.capacity_loading + kit_pre(x)))
            elif k == "_kit_after":
                cells.append(_rs(bb.kit_od if kit_after(x) else 0))
            elif k == "_net":
                cells.append(_rs(_net_premium(bb)))
            elif k == "_pa":
                cells.append(_rs(bb.pa_owner + bb.unnamed_pa + bb.paid_driver + bb.ll_employees - bb.tppd_discount))
            else:
                cells.append(_value(x, k))
        rows.append([Paragraph(l, P8), *cells])
    rows.append([Paragraph("<b>Final Premium (Rs)</b>", P8B), *[_value(x, "final_premium") for x in quotes]])
    final_at = len(rows) - 1
    cds = [_cd(x) for x in quotes]
    if any(cds):  # internal concession rows only when a discount was entered
        rows += [[Paragraph("Customer Discount (-)", P8), *[_rs(c) if c else "-" for c in cds]],
                 [Paragraph("<b>Total Payable by Customer (Rs)</b>", P8B), *[_rs(x.breakdown.final_premium - c) if c else "-" for x, c in zip(quotes, cds)]]]
    comp = _grid(rows, [first] + [col] * len(quotes), header_bg=colors.white, final_row=final_at)
    net_at = next((n for n, (_, k) in enumerate(lines, 1) if k == "net_od_incl"), None)
    np_at = next(n for n, (_, k) in enumerate(lines, 1) if k == "_net")
    comp.setStyle(TableStyle([("BACKGROUND", (0, np_at), (-1, np_at), SOFT), ("FONTNAME", (1, np_at), (-1, np_at), "Helvetica-Bold")]
                             + ([("FONTNAME", (1, final_at + 1), (-1, -1), "Helvetica-Bold"), ("BACKGROUND", (0, final_at + 2), (-1, final_at + 2), SOFT)] if any(cds) else [])))
    comp.setStyle(TableStyle([("ALIGN", (1, 0), (-1, -1), "CENTER"), ("ALIGN", (0, 0), (0, -1), "LEFT"), ("VALIGN", (0, 0), (-1, 0), "BOTTOM"), ("BOX", (0, 0), (-1, -1), 0.5, LINE),
                              ("LINEBELOW", (0, 0), (-1, 0), 0.8, NAVY), ("LINEBEFORE", (1, 0), (-1, -1), 0.3, LINE)]
                             + ([("BACKGROUND", (0, net_at), (-1, net_at), SOFT), ("FONTNAME", (1, net_at), (-1, net_at), "Helvetica-Bold")] if net_at else [])))
    covers = ADDON_COVERS + sorted({c for x in quotes for c in x.breakdown.addon_lines} - set(ADDON_COVERS))
    ahdr = [Paragraph("<b>Add-on Cover</b>", P8)] + [_ins_head(logos.get(x.insurer), x.insurer, col, 5 * mm, 7) for x in quotes]
    add = _grid([ahdr, *[[Paragraph(c, P8), *[Mark(x.availability.get(c, "unknown")) for x in quotes]] for c in covers]], [first] + [col] * len(quotes))
    add.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.5, LINE), ("VALIGN", (0, 0), (-1, 0), "BOTTOM"), ("LINEBEFORE", (1, 0), (-1, -1), 0.3, LINE)]))
    # 7. Additional details: selected option (same for every insurer) + premium per insurer
    base = _extra_rows(q, quotes[0])
    ext_rows = [[Paragraph("<b>Particulars</b>", P8), Paragraph("<b>Selected Option</b>", P8)] + [Paragraph(f"<b>{x.insurer}</b>", _s("eh", fontSize=7, leading=8.5, alignment=1, fontName="Helvetica-Bold")) for x in quotes]]
    for n, r in enumerate(base):
        ext_rows.append([Paragraph(r[0], P8) if isinstance(r[0], str) else r[0], Paragraph(r[1], P7) if isinstance(r[1], str) else r[1], *[(STATUS_TEXT[x.status] if x.status in STATUS_TEXT else _extra_rows(q, x)[n][2]) for x in quotes]])
    ecol = (W - 60 * mm) / len(quotes)
    ext = _grid(ext_rows, [34 * mm, 26 * mm] + [ecol] * len(quotes))
    ext.setStyle(TableStyle([("ALIGN", (1, 0), (-1, -1), "CENTER"), ("BOX", (0, 0), (-1, -1), 0.5, LINE), ("LINEBEFORE", (2, 0), (-1, -1), 0.3, LINE), ("FONTSIZE", (1, 1), (1, -1), 7)]))
    if q.vehicle.policy_type == "SATP":  # TP-only sheet: no Add-on Availability or OD / NCB terms
        return [head, Spacer(1, 1.5 * mm), _side(cust, veh, half, half), Spacer(1, 1.5 * mm), pol, Spacer(1, 1.5 * mm),
                _box("4.  Premium Breakup (Rs)", comp, W), Spacer(1, 1.5 * mm), _box("5.  Additional Details", ext, W), Spacer(1, 1.5 * mm), _assist(contact, 54 * mm),
                Spacer(1, 2 * mm), SATP_NOTE()]
    return [head, Spacer(1, 1.5 * mm), _side(cust, veh, half, half), Spacer(1, 1.5 * mm), pol, Spacer(1, 1.5 * mm),
            _box("4.  Premium Breakup (Rs)", comp, W), Spacer(1, 1.5 * mm),
            _box("5.  Add-on Coverage Availability", Table([[add], [_legend()]], colWidths=[W], style=[("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0)]), W),
            Spacer(1, 1.5 * mm), _box("6.  Additional Details", ext, W), Spacer(1, 1.5 * mm),
            _box("7.  Important Terms &amp; Conditions (incl. NCB)", _terms(W), W), Spacer(1, 1.5 * mm), _assist_line(contact, W)]


def quotation_pdf(q: Quotation, quotes: List[InsurerQuote], logos: Dict[str, Optional[bytes]], footer: str, contact: Optional[dict] = None, gst: Optional[dict] = None,
                  single: bool = False) -> bytes:
    """Content-sized page(s): a single insurer → the detailed quotation; several insurers → the comparison quotation (single kept for callers)."""
    contact = contact or {}
    gst = gst or {"od": 18, "tp": 18}
    buf = io.BytesIO()

    def flows() -> list:  # fresh flowables per build pass (reportlab mutates them while laying out)
        return _comparison_page(q, quotes, logos, contact, gst) if len(quotes) > 1 else _detail_page(q, quotes[0], logos.get(quotes[0].insurer), contact, gst)

    # Content-measured page: A4 width, height = what the quotation needs (no forced A4, no shrinking). Longer than MAX_PAGE_H → continues on more pages.
    content_h = sum(f.wrap(W, 10_000)[1] + f.getSpaceBefore() + f.getSpaceAfter() for f in flows())
    page_h = min(max(content_h + TOP_M + BOT_M + 12 + 3 * mm, MIN_PAGE_H), MAX_PAGE_H)

    def make_pages() -> list:  # each section kept whole — when a quotation runs onto another page, a box moves together with its heading
        return [KeepTogether([f]) for f in flows()]
    total = {"n": 0}

    def foot(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7)
        canvas.setFillColor(colors.HexColor("#64748B"))
        canvas.drawString(12 * mm, 7 * mm, footer[:150])
        canvas.drawRightString(198 * mm, 7 * mm, f"Page {doc.page} of {total['n'] or doc.page}")
        canvas.restoreState()

    def build(target):
        doc = SimpleDocTemplate(target, pagesize=(A4[0], page_h), leftMargin=12 * mm, rightMargin=12 * mm, topMargin=TOP_M, bottomMargin=BOT_M,
                                title=f"Motor insurance quotation {q.number}")
        try:
            doc.build(make_pages(), onFirstPage=foot, onLaterPages=foot)
        except LayoutError:  # a single block taller than the maximum page — last resort: fit it (previous behaviour)
            doc = SimpleDocTemplate(target, pagesize=(A4[0], page_h), leftMargin=12 * mm, rightMargin=12 * mm, topMargin=TOP_M, bottomMargin=BOT_M,
                                    title=f"Motor insurance quotation {q.number}")
            doc.build([KeepInFrame(W + 1, page_h - TOP_M - BOT_M - 12, make_pages(), mode="shrink")], onFirstPage=foot, onLaterPages=foot)
        return doc

    total["n"] = build(io.BytesIO()).page  # first pass counts pages for "Page X of N"
    build(buf)
    return buf.getvalue()
