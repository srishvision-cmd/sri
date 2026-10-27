"""Quotation A4 PDF — insurer branding only (no Srishvision logo / name), no commission or internal ranking. Streamed, never stored."""
import io
from typing import Dict, List, Optional

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Flowable, Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from models.calculator import ADDON_COVERS, InsurerQuote, Quotation

BLUE = colors.HexColor("#1D4ED8")
STATUS_TEXT = {"declined": "DECLINED", "restricted": "RESTRICTED", "ineligible": "NOT ELIGIBLE", "incomplete": "INCOMPLETE"}


def _rs(v: float) -> str:
    return f"Rs {v:,.0f}"


def _n(v) -> str:
    return "-" if v is None else f"{v:g}"


class Mark(Flowable):
    """Vector green tick / red cross / grey '?' — renders in every PDF viewer (no symbol font needed)."""

    def __init__(self, a: str, size: float = 9):
        super().__init__()
        self.a, self.size = a, size
        self.width = self.height = size

    def wrap(self, aw, ah):
        return self.size, self.size

    def draw(self):
        c, r = self.canv, self.size / 2
        c.translate((getattr(self, "_avail", self.size) - self.size) / 2, 0)
        c.setFillColor(colors.HexColor("#16A34A" if self.a == "available" else "#DC2626" if self.a == "not_available" else "#CBD5E1"))
        c.circle(r, r, r, stroke=0, fill=1)
        c.setStrokeColor(colors.white)
        c.setLineWidth(1.4)
        if self.a == "available":
            c.lines([(r * 0.5, r * 1.0, r * 0.85, r * 0.6), (r * 0.85, r * 0.6, r * 1.5, r * 1.4)])
        elif self.a == "not_available":
            c.lines([(r * 0.6, r * 0.6, r * 1.4, r * 1.4), (r * 0.6, r * 1.4, r * 1.4, r * 0.6)])
        else:
            c.setFillColor(colors.HexColor("#475569"))
            c.setFont("Helvetica-Bold", self.size * 0.8)
            c.drawCentredString(r, r * 0.45, "?")


class Centered(Mark):
    def wrap(self, aw, ah):
        self._avail = aw
        return aw, self.size


def quotation_pdf(q: Quotation, quotes: List[InsurerQuote], logos: Dict[str, Optional[bytes]], footer: str) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=12 * mm, rightMargin=12 * mm, topMargin=12 * mm, bottomMargin=12 * mm,
                            title=f"Motor insurance quotation {q.number}")
    st = getSampleStyleSheet()
    small = st["BodyText"].clone("s", fontSize=8, leading=10)
    cell = st["BodyText"].clone("c", fontSize=8, leading=10, alignment=1)
    head = st["BodyText"].clone("h", fontSize=8, leading=10, alignment=1, textColor=colors.white, fontName="Helvetica-Bold")
    n = len(quotes)
    first = 46 * mm
    col = (186 * mm - first) / max(n, 1)

    def brand(x: InsurerQuote, style=None):
        data = logos.get(x.insurer)
        parts = []
        if data:
            try:
                img = Image(io.BytesIO(data))
                ratio = img.imageWidth / float(img.imageHeight or 1)
                h = 10 * mm
                img.drawHeight, img.drawWidth = h, min(h * ratio, col - 4 * mm)
                img.hAlign = "CENTER"
                parts.append(img)
            except Exception:
                pass
        parts.append(Paragraph(f"<b>{x.insurer}</b>", style or cell))
        return parts

    v = q.vehicle
    story = []
    if n == 1:  # single company: that insurer's logo + name as the header
        story += brand(quotes[0])
    story += [Paragraph(f"<b>Motor Insurance Quotation</b> &nbsp; {q.number} · revision {q.revision} · {q.updated_at:%d-%m-%Y}", st["Heading3"])]
    details = [["Customer type", v.customer_type, "Customer name", v.customer_name], ["Mobile", v.mobile or "-", "Registration no.", v.reg_no or "-"],
               ["Product", f"{v.product_type} · {v.policy_type}", "Make / Model", f"{v.make or '-'} {v.model or ''} {v.variant or ''}".strip()],
               ["Year / Fuel", f"{v.manufacture_year or '-'} / {v.fuel or '-'}", "CC / kW · Seats · GVW", f"{_n(v.cc)} · {v.seating or '-'} · {_n(v.gvw)}"],
               ["RTO", f"{v.rto_code or '-'} {v.rto_location or ''}", "IDV", _rs(v.idv or 0)]]
    t = Table(details, colWidths=[30 * mm, 63 * mm, 34 * mm, 59 * mm])
    t.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 8), ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#CBD5E1")),
                           ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"), ("FONTNAME", (2, 0), (2, -1), "Helvetica-Bold")]))
    story += [t, Spacer(1, 4 * mm)]

    def grid(title_row, rows, final_idx=None):
        tb = Table([title_row, *rows], colWidths=[first] + [col] * n, repeatRows=1)
        style = [("BACKGROUND", (0, 0), (-1, 0), BLUE), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white), ("FONTSIZE", (0, 0), (-1, -1), 8),
                 ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#CBD5E1")), ("ALIGN", (1, 0), (-1, -1), "CENTER"), ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]
        if final_idx is not None:
            style += [("BACKGROUND", (0, final_idx), (-1, final_idx), colors.HexColor("#FEF3C7")), ("FONTNAME", (0, final_idx), (-1, final_idx), "Helvetica-Bold"),
                      ("FONTSIZE", (0, final_idx), (-1, final_idx), 10)]
        tb.setStyle(TableStyle(style))
        return tb

    hdr = [Paragraph("<b>Particulars</b>", head)] + [brand(x) if n > 1 else Paragraph(f"<b>{x.insurer}</b>", head) for x in quotes]
    if n > 1:
        hdr = [Paragraph("<b>Particulars</b>", head)] + [brand(x, head) for x in quotes]

    def val(x: InsurerQuote, key: str) -> str:
        if x.status in STATUS_TEXT:  # declined / restricted / ineligible / incomplete never show a premium to the customer
            return STATUS_TEXT[x.status]
        return _rs(getattr(x.breakdown, key))

    lines = [("Basic OD Premium", "basic_od"), ("OD Discount", "od_discount"), ("No Claim Bonus", "ncb"), ("Net OD Premium", "net_od"),
             ("Third Party Premium", "tp"), ("TPPD restriction discount", "tppd_discount"), ("PA to Owner", "pa_owner"), ("Unnamed PA", "unnamed_pa"),
             ("Paid driver (PA / LL)", "paid_driver"), ("Add-on Premium", "addons"), ("GST", "gst")]
    rows = [[l, *[val(x, k) for x in quotes]] for l, k in lines]
    rows.append(["Final Premium", *[val(x, "final_premium") for x in quotes]])
    story += [Paragraph("<b>Premium Comparison</b>", st["Heading4"]), grid(hdr, rows, final_idx=len(rows))]
    # Add-on Coverage Availability — always immediately below the Final Premium row
    avail = [[c, *[Centered(x.availability.get(c, "unknown")) for x in quotes]] for c in ADDON_COVERS]
    story += [Spacer(1, 2 * mm), Paragraph("<b>Add-on Coverage Availability</b>", st["Heading4"]),
              grid([Paragraph("<b>Add-on cover</b>", head), *[Paragraph(f"<b>{x.insurer}</b>", head) for x in quotes]], avail),
              Table([[Mark("available"), "Available", Mark("not_available"), "Not available", Mark("unknown"), "Unknown / unverified"]],
                    colWidths=[5 * mm, 22 * mm, 5 * mm, 26 * mm, 5 * mm, 40 * mm], hAlign="LEFT", style=[("FONTSIZE", (0, 0), (-1, -1), 8), ("VALIGN", (0, 0), (-1, -1), "MIDDLE")])]
    extra = [["PA to Owner Cover", *[("Not allowed (Corporate)" if v.customer_type == "Corporate" else ("Rs " + f"{(x.inputs.pa_owner_si or 1500000):,.0f}" if x.inputs.pa_owner else "Not opted")) for x in quotes]],
             ["Unnamed PA Cover", *[(f"Rs {x.inputs.unnamed_pa_si:,.0f} per person" if x.inputs.unnamed_pa else "Not opted") for x in quotes]],
             ["TPPD Limit", *[("Restricted (Rs 6,000)" if x.inputs.tppd_restricted else "Default (7.5 Lakh)") for x in quotes]],
             ["LL / PA to Paid Driver", *[("PA paid driver (compulsory)" if v.product_type == "Two Wheeler" else "Not applicable (GCV)" if v.product_type == "GCV"
                                          else "LL to paid driver" if x.inputs.ll_paid_driver else "Not opted") for x in quotes]]]
    story += [Spacer(1, 3 * mm), Paragraph("<b>Additional Details</b>", st["Heading4"]),
              grid([Paragraph("<b>Particulars</b>", head), *[Paragraph(f"<b>{x.insurer}</b>", head) for x in quotes]], extra)]
    notes = [f"{x.insurer}: {'; '.join(r for r in x.reasons if 'commission' not in r.lower())}" for x in quotes if x.reasons]
    if notes:
        story += [Spacer(1, 2 * mm), *[Paragraph(nn, small) for nn in notes]]
    story += [Spacer(1, 4 * mm), Paragraph(footer, small)]
    doc.build(story)
    return buf.getvalue()
