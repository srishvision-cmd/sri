"""Quotation A4 PDF — insurer branding only (no Srishvision logo / name), no commission or internal ranking colours.
Single insurer → one detailed page. Several insurers → comparison page + one detailed page per insurer. Streamed, never stored."""
import io
from datetime import timedelta
from typing import Dict, List, Optional

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Flowable, Image, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from models.calculator import ADDON_COVERS, InsurerQuote, Quotation

NAVY = colors.HexColor("#1F4E8C")
BLUE = colors.HexColor("#1D4ED8")
LINE = colors.HexColor("#D6DEEB")
SOFT = colors.HexColor("#F5F8FD")
GOLD = colors.HexColor("#FDF3D6")
STATUS_TEXT = {"declined": "DECLINED", "restricted": "RESTRICTED", "ineligible": "NOT ELIGIBLE", "incomplete": "INCOMPLETE"}
W = 181 * mm  # frame width (A4 − 2×12 mm margins − frame padding)
COVER = {"Package": "Comprehensive (OD + TP)", "SAOD": "Standalone Own Damage", "SATP": "Liability Only (TP)"}
POLICY = {"Package": "Package Policy", "SAOD": "Standalone OD Policy", "SATP": "Liability Only Policy"}
BENEFITS = [("Cashless Network", "Insurer's network garages"), ("24x7 Roadside Assistance", "If opted / included"), ("Quick Claim Settlement", "As per policy terms"),
            ("Digital Policy Issuance", None), ("Wide Add-on Options", None), ("Dedicated Customer Support", None)]
TERMS = ["Premium is indicative and subject to final insurer acceptance.", "Coverage, exclusions and limits are as per the insurer's policy wordings.",
         "Add-on covers are subject to insurer availability and eligibility.", "This is a quotation and not a confirmation of cover or policy issuance.",
         "Applicable taxes, rates and benefits are as per current insurer guidelines and may change.",
         "Please refer to the insurer's policy document for complete terms, conditions and exclusions."]


def _s(name, **kw) -> ParagraphStyle:
    base = dict(fontName="Helvetica", fontSize=8, leading=10, textColor=colors.HexColor("#1E293B"))
    base.update(kw)
    return ParagraphStyle(name, **base)


P8, P8B, P7G = _s("p8"), _s("p8b", fontName="Helvetica-Bold"), _s("p7g", fontSize=7, leading=9, textColor=colors.HexColor("#64748B"))
WHITE = _s("w", fontName="Helvetica-Bold", fontSize=9, textColor=colors.white)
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
    rows = [("Quotation Number", q.number), ("Quotation Date", q.updated_at.strftime("%d %b %Y")), ("Valid Till", (q.updated_at + timedelta(days=7)).strftime("%d %b %Y"))]
    if product:
        rows.append(("Product", f"{q.vehicle.product_type} – {q.vehicle.product_code or q.vehicle.policy_type}"))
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


def _value(x: InsurerQuote, key: str) -> str:
    return STATUS_TEXT[x.status] if x.status in STATUS_TEXT else _rs(getattr(x.breakdown, key))


def _detail_page(q: Quotation, x: InsurerQuote, logo: Optional[bytes], contact: dict, gst: dict) -> list:
    v, b, i = q.vehicle, x.breakdown, x.inputs
    lg = _logo(logo, 14 * mm, 32 * mm) or Paragraph(f"<b>{x.insurer}</b>", P8B)
    title = [Paragraph(f"<b>{x.insurer}</b>", _s("t", fontName="Helvetica-Bold", fontSize=15, leading=18, textColor=colors.HexColor("#0F2D63"))),
             Paragraph("Motor Insurance Quotation", _s("t2", fontSize=10, leading=13)), Paragraph(f"{v.product_code or v.product_type} – {POLICY[v.policy_type]}", _s("t3", fontSize=9, leading=12))]
    head = Table([[lg, title, _meta(q, True)]], colWidths=[34 * mm, 83 * mm, 64 * mm])
    head.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    half = (W - 4 * mm) / 2
    cust = _box("1.  Customer Details", _kv([("Customer Type", v.customer_type), ("Customer Name", v.customer_name), ("Mobile No.", v.mobile), ("Email ID", v.email),
                                           ("Address", v.address)], [27 * mm, 3 * mm, half - 32 * mm]), half)
    left = [("Reg. No.", v.reg_no), ("Make", v.make), ("Model", v.model), ("Variant", v.variant), ("Mfg. Year", v.manufacture_year)]
    right = [("Fuel Type", v.fuel), ("kW" if v.electric else "CC", _n(v.cc)), ("Seating", v.seating), ("IDV (Rs)", _rs(v.idv)),
             ("RTO", f"{v.rto_code or (v.reg_no or '')[:4]} {v.rto_location or ''}".strip()), ("Prev. NCB", f"{v.previous_ncb:g}%")]
    vrows = [[Paragraph(a[0], P8), ":" if a[0] else "", Paragraph(str(a[1] if a[1] not in (None, "") else "-") if a[0] else "", P8), Paragraph(b_[0], P8), ":", Paragraph(str(b_[1] if b_[1] not in (None, "") else "-"), P8)]
             for a, b_ in zip(left + [("", "")], right)]
    vt = Table(vrows, colWidths=[17 * mm, 2.5 * mm, 27 * mm, 17 * mm, 2.5 * mm, half - 66 * mm])
    vt.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 8), ("TOPPADDING", (0, 0), (-1, -1), 0.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 0.5)]))
    veh = _box("2.  Vehicle Details", vt, half)
    pol = _box("3.  Policy Details", _side(_kv([("Product Category", v.product_type), ("Product", v.product_code or POLICY[v.policy_type])], [30 * mm, 3 * mm, half - 33 * mm]),
                                           _kv([("Policy Tenure", "1 Year"), ("Cover Type", COVER[v.policy_type])], [30 * mm, 3 * mm, half - 33 * mm]), half, half), W)
    lines = [*([("Base OD Premium", b.base_od)] if (b.gvw_loading or b.capacity_loading) else []),
             *([("GVW Loading", b.gvw_loading)] if b.gvw_loading else []), *([("Carrying Capacity Loading", b.capacity_loading)] if b.capacity_loading else []),
             ("Adjusted Basic OD Premium" if (b.gvw_loading or b.capacity_loading) else "Basic Own Damage (OD) Premium", b.basic_od), ("OD Discount (-)", b.od_discount),
             *([("IMT 23 (part of OD)", b.imt23)] if b.imt23 else []),
             (f"No Claim Bonus (-) — previous {x.applied.get('previous_ncb', 0):g}% → applied {x.applied.get('ncb_percent', 0):g}%", b.ncb),
             ("Net OD Premium" + (" (incl. IMT 23)" if b.imt23 else ""), b.net_od),
             ("Third Party (TP) Premium", b.tp)]
    lines += [(l, val) for l, val in (("TPPD Discount (-)", b.tppd_discount), ("PA to Owner (1 year)", b.pa_owner), ("Unnamed PA", b.unnamed_pa), ("PA to Paid Driver / LL", b.paid_driver), ("LL to Coolies / Cleaners / Employees", b.ll_employees)) if val]
    lines += [("Add-on Premium", b.addons), (f"GST @ {gst['od']:g}% (on OD + Add-ons)", b.gst_od), (f"GST @ {gst['tp']:g}% (on TP)", b.gst_tp)]
    ok = x.status not in STATUS_TEXT
    rows = [["S.No.", "Particulars", "Amount (Rs)"]] + [[str(n), Paragraph(l, P8), _rs(val) if ok else ""] for n, (l, val) in enumerate(lines, 1)]
    rows.append(["", Paragraph("<b>Final Premium (Rs)</b>", _s("fp", fontName="Helvetica-Bold", fontSize=11, leading=13)), _rs(b.final_premium) if ok else STATUS_TEXT[x.status]])
    lw = 108 * mm
    prem = _grid(rows, [11 * mm, 67 * mm, 30 * mm], final_row=len(rows) - 1)
    prem.setStyle(TableStyle([("ALIGN", (0, 0), (0, -1), "CENTER"), ("ALIGN", (2, 0), (2, -1), "RIGHT")]))
    ben = Table([[Paragraph(f"<font color='#1D4ED8'>&#9679;</font>&nbsp; <b>{t}</b>" + (f"<br/><font size=7 color='#64748B'>{s}</font>" if s else ""), P8)] for t, s in BENEFITS], colWidths=[W - lw - 4 * mm])
    ben.setStyle(TableStyle([("TOPPADDING", (0, 0), (-1, -1), 1.6), ("BOTTOMPADDING", (0, 0), (-1, -1), 1.6)]))
    rw = W - lw - 4 * mm
    covers = ADDON_COVERS + [c for c in b.addon_lines if c not in ADDON_COVERS]  # custom add-ons charged on this quote too
    addon = _grid([["Add-on Cover", x.insurer], *[[c, Mark(x.availability.get(c, "unknown"))] for c in covers]], [52 * mm, 38 * mm])
    corp = v.customer_type == "Corporate"
    extra = [["Particulars", "Selected Option", "Premium (Rs)"],
             ["PA to Owner Cover", "Not allowed (Corporate)" if corp else (f"Rs {(i.pa_owner_si or 1500000):,.0f}" if i.pa_owner else "Not Selected"), _rs(b.pa_owner)],
             ["Unnamed PA Cover", f"Rs {i.unnamed_pa_si:,.0f} / person" if i.unnamed_pa else "Not Selected", _rs(b.unnamed_pa)],
             [Paragraph("PA to Paid Driver / Legal Liability", P8), "Not applicable" if v.product_type in ("GCV", "Two Wheeler") else ("Selected" if i.ll_paid_driver else "Not Selected"), _rs(b.paid_driver)],
             *([[Paragraph("LL to Coolies / Cleaners", P8), f"{i.ll_employees} person(s)", _rs(b.ll_employees)]] if v.product_type == "GCV" and i.ll_employees else []),
             *([["IMT 23", "Selected — in Net OD", _rs(b.imt23)]] if b.imt23 else []),
             ["TPPD Limit", "Rs 6,000 (restricted)" if i.tppd_restricted else "Rs 7.5 Lakh", f"-{_rs(b.tppd_discount)}" if b.tppd_discount else "Included"],
             ["Other Covers", Paragraph(", ".join(k for k in b.addon_lines) or "Nil", P8), _rs(b.addons) if b.addons else "-"]]
    ew = W - 94 * mm
    ext = _grid(extra, [ew * 0.38, ew * 0.37, ew * 0.25])
    ext.setStyle(TableStyle([("ALIGN", (1, 0), (-1, -1), "CENTER")]))
    legend = Table([[Mark("available", center=False), "Available (Yes)", Mark("not_available", center=False), "Not Available (No)", Mark("unknown", center=False), "Not Confirmed / Not Applicable"]],
                   colWidths=[4 * mm, 22 * mm, 4 * mm, 26 * mm, 4 * mm, 36 * mm], hAlign="LEFT", style=[("FONTSIZE", (0, 0), (-1, -1), 7), ("VALIGN", (0, 0), (-1, -1), "MIDDLE")])
    terms = Table([[Paragraph(f"{n}.&nbsp; {t}", P8)] for n, t in enumerate(TERMS, 1)], colWidths=[118 * mm], style=[("TOPPADDING", (0, 0), (-1, -1), 0.8), ("BOTTOMPADDING", (0, 0), (-1, -1), 0.8)])
    notes = [r for r in x.reasons if "commission" not in r.lower()]
    out = [head, Spacer(1, 2 * mm), _side(cust, veh, half, half), Spacer(1, 1.8 * mm), pol, Spacer(1, 1.8 * mm),
           _side(_box("4.  Premium Breakup", prem, lw), _box(f"5.  Key Benefits ({x.insurer})", ben, rw), lw, rw), Spacer(1, 1.8 * mm),
           _side(_box("6.  Add-on Coverage Availability", Table([[addon], [legend]]), 90 * mm), _box("7.  Additional Details", ext, ew), 90 * mm, ew), Spacer(1, 1.8 * mm),
           _side(_box("8.  Important Terms &amp; Conditions (Summary)", terms, 120 * mm), _assist(contact, W - 124 * mm), 120 * mm, W - 124 * mm)]
    if notes:
        out += [Spacer(1, 1.5 * mm), Paragraph("Note: " + "; ".join(notes), P7G)]
    return out


def _comparison_page(q: Quotation, quotes: List[InsurerQuote], logos: Dict[str, Optional[bytes]], contact: dict) -> list:
    v = q.vehicle
    title = [Paragraph("<b>Motor Insurance Quotation – Comparison</b>", _s("ct", fontName="Helvetica-Bold", fontSize=15, leading=19, textColor=colors.HexColor("#0F2D63"))),
             Paragraph(f"Vehicle: {v.reg_no or '-'} &nbsp;|&nbsp; {' '.join(filter(None, [v.make, v.model, v.variant]))}{f' ({v.manufacture_year})' if v.manufacture_year else ''}", _s("c2", fontSize=10, leading=13)),
             Paragraph(f"Customer: {v.customer_name} &nbsp;|&nbsp; {v.product_code or v.product_type} – {POLICY[v.policy_type]} &nbsp;|&nbsp; IDV: Rs {_rs(v.idv)}", _s("c3", fontSize=9, leading=12))]
    head = Table([[title, _meta(q, False)]], colWidths=[117 * mm, 64 * mm], style=[("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 0)])
    first = 44 * mm
    col = (W - first) / len(quotes)
    hdr = ["Particulars"] + [[x for x in (_logo(logos.get(x.insurer), 9 * mm, col - 4 * mm), Paragraph(f"<b>{x.insurer}</b>", CENB)) if x] for x in quotes]
    imt = any(x.breakdown.imt23 for x in quotes)
    lines = [("Basic OD Premium (Rs)", "basic_od"), ("OD Discount (Rs)", "od_discount"), *([("IMT 23 (Rs) — part of OD", "imt23")] if imt else []), ("No Claim Bonus (Rs)", "ncb"),
             ("Net OD Premium (Rs)" + (" — incl. IMT 23" if imt else ""), "net_od"), ("Third Party Premium (Rs)", "tp")]
    n_top = len(lines)
    extras = [("PA / LL & Other Covers (Rs)", None)]
    lines += [("Add-on Premium (Rs)", "addons"), ("GST (Rs)", "gst")]
    rows = [hdr]
    for l, k in lines[:n_top]:
        rows.append([l, *[_value(x, k) for x in quotes]])
    for l, _ in extras:
        rows.append([l, *[(STATUS_TEXT[x.status] if x.status in STATUS_TEXT else _rs(x.breakdown.pa_owner + x.breakdown.unnamed_pa + x.breakdown.paid_driver + x.breakdown.ll_employees - x.breakdown.tppd_discount)) for x in quotes]])
    for l, k in lines[n_top:]:
        rows.append([l, *[_value(x, k) for x in quotes]])
    rows.append(["Final Premium (Rs)", *[_value(x, "final_premium") for x in quotes]])
    comp = _grid(rows, [first] + [col] * len(quotes), header_bg=colors.white, final_row=len(rows) - 1)
    comp.setStyle(TableStyle([("ALIGN", (1, 0), (-1, -1), "CENTER"), ("BOX", (0, 0), (-1, -1), 0.5, LINE), ("BACKGROUND", (0, n_top - 1), (-1, n_top - 1), SOFT), ("FONTNAME", (0, n_top - 1), (-1, n_top - 1), "Helvetica-Bold"),
                              ("LINEBELOW", (0, 0), (-1, 0), 0.8, NAVY)]))
    ahdr = ["Add-on Coverage Availability"] + [[x for x in (_logo(logos.get(x.insurer), 6 * mm, col - 4 * mm), Paragraph(f"<b>{x.insurer}</b>", _s("ah", fontSize=7, leading=8, alignment=1, fontName="Helvetica-Bold"))) if x] for x in quotes]
    add = _grid([ahdr, *[[c, *[Mark(x.availability.get(c, "unknown")) for x in quotes]] for c in ADDON_COVERS + sorted({c for x in quotes for c in x.breakdown.addon_lines} - set(ADDON_COVERS))]], [first] + [col] * len(quotes))
    add.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.5, LINE)]))
    legend = Table([[Mark("available", center=False), "Available (Yes)", Mark("not_available", center=False), "Not Available (No)", Mark("unknown", center=False), "Not Confirmed / Not Applicable"]],
                   colWidths=[4 * mm, 24 * mm, 4 * mm, 28 * mm, 4 * mm, 40 * mm], hAlign="LEFT", style=[("FONTSIZE", (0, 0), (-1, -1), 7.5), ("VALIGN", (0, 0), (-1, -1), "MIDDLE")])
    notes = [Paragraph(f"<b>{x.insurer}:</b> {'; '.join(r for r in x.reasons if 'commission' not in r.lower())}", P7G) for x in quotes if x.reasons]
    terms = Table([[Paragraph(f"{n}.&nbsp; {t}", P8)] for n, t in enumerate(TERMS[:4], 1)], colWidths=[118 * mm], style=[("TOPPADDING", (0, 0), (-1, -1), 0.8), ("BOTTOMPADDING", (0, 0), (-1, -1), 0.8)])
    return [head, Spacer(1, 4 * mm), comp, Spacer(1, 4 * mm), add, Spacer(1, 1.5 * mm), legend, Spacer(1, 2 * mm), *notes, Spacer(1, 3 * mm),
            KeepTogether(_side(terms, _assist(contact, W - 124 * mm), 120 * mm, W - 124 * mm))]


def quotation_pdf(q: Quotation, quotes: List[InsurerQuote], logos: Dict[str, Optional[bytes]], footer: str, contact: Optional[dict] = None, gst: Optional[dict] = None,
                  single: bool = False) -> bytes:
    """single=True with several insurers → only the one-sheet comparison (used for WhatsApp sharing)."""
    contact = contact or {}
    gst = gst or {"od": 18, "tp": 18}
    buf = io.BytesIO()

    def make_pages() -> list:  # fresh flowables per build pass (reportlab mutates them while laying out)
        pages: list = []
        if len(quotes) > 1:
            pages += _comparison_page(q, quotes, logos, contact)
            for x in ([] if single else quotes):
                if x.status not in ("declined", "restricted", "ineligible"):
                    pages += [PageBreak(), *_detail_page(q, x, logos.get(x.insurer), contact, gst)]
        else:
            pages += _detail_page(q, quotes[0], logos.get(quotes[0].insurer), contact, gst)
        return pages
    total = {"n": 0}

    def foot(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7)
        canvas.setFillColor(colors.HexColor("#64748B"))
        canvas.drawString(12 * mm, 7 * mm, footer[:150])
        canvas.drawRightString(198 * mm, 7 * mm, f"Page {doc.page} of {total['n'] or doc.page}")
        canvas.restoreState()

    def build(target):
        doc = SimpleDocTemplate(target, pagesize=A4, leftMargin=12 * mm, rightMargin=12 * mm, topMargin=8 * mm, bottomMargin=11 * mm, title=f"Motor insurance quotation {q.number}")
        doc.build(make_pages(), onFirstPage=foot, onLaterPages=foot)
        return doc

    total["n"] = build(io.BytesIO()).page  # first pass counts pages for "Page X of N"
    build(buf)
    return buf.getvalue()
