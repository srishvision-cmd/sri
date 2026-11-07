"""Sample insurer grid (.xlsx) in the exact layout the Receivables Update reader understands best.
Branches fill it in and send it back; every heading below is a recognised synonym (lib/insurer_upload.SYNONYMS)."""
import io

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

HEAD = PatternFill("solid", fgColor="0F2747")
TITLE = Font(bold=True, size=13, color="0F2747")
WHITE = Font(bold=True, color="FFFFFF")

RATE_HEAD = ["Product", "GVW (kg)", "Vehicle Age", "Policy Type", "OD %", "TP %", "% PO", "UW Remarks"]
RATE_ROWS = [
    ["GCV", "0-2500", "1-5 Years", "Package", None, None, 30, "Metro RTO codes"],
    ["GCV", "0-2500", "1-5 Years", "Package", None, None, 25, "Non-Metro RTO codes"],
    ["GCV", "2501-3500", "6-10 Years", "SATP", None, None, 20, "Only TATA make"],
    ["GCV", "3501-7500", "Above 10 Years", "Package", None, None, 15, "Hazardous goods less 5%"],
    ["Private Car", None, "New Vehicle", "Package", 40, 0, None, "Except new Mahindra"],
    ["Two Wheeler", None, "1-5 Years", "Package", 35, 0, None, None],
    ["PCV - Taxi", None, "1-5 Years", "SATP", None, None, 18, "Excluding RTO TN01, TN02"],
]
NOTES = [
    "How to fill this sample insurer grid",
    "",
    "1. One sheet per product family is fine; keep the heading row exactly as given (Product, GVW (kg), Vehicle Age, Policy Type, OD %, TP %, % PO, UW Remarks).",
    "2. Product: write the product name (GCV, Private Car, Two Wheeler, PCV - Taxi, Misc D - Tractor…). Never leave it blank — a blank product with a GVW slab is only GUESSED as GCV and must be confirmed.",
    "3. GVW (kg): one slab per row, e.g. 0-2500, 2501-3500 (slabs must join up: next slab starts 1 kg after the previous one ends). Leave blank for non-goods vehicles.",
    "4. Vehicle Age: New Vehicle, 1-5 Years, 6-10 Years, Above 10 Years, or 'upto 25 Years for SATP'.",
    "5. Policy Type: Package, SATP, or leave blank for both.",
    "6. Rate: % PO = payout on net premium; OR fill OD % and TP % separately. Do not fill both.",
    "7. UW Remarks (one condition per row, plain words): 'Metro RTO codes', 'Non-Metro RTO codes', 'Only TATA make', 'Except new Mahindra', 'Excluding RTO TN01, TN02', 'Hazardous goods less 5%'. Metro groups come from Commission Grid → RTO groups.",
    "8. 'RTO Group' sheet: the heading row is 'RTO Code' + 'RTO Name'; the title above it is the group name (e.g. Madurai Metro).",
    "9. 'Declined RTOs' sheet: RTO codes the insurer does not accept — the policy is blocked for these.",
    "10. Do not merge cells across different values, do not add totals or blank columns inside the table, and save as .xlsx.",
]


def _table(ws, title: str, head: list[str], rows: list[list]) -> None:
    ws.append([title])
    ws["A1"].font = TITLE
    ws.append(head)
    for c in ws[2]:
        c.fill, c.font, c.alignment = HEAD, WHITE, Alignment(horizontal="center")
    for r in rows:
        ws.append(r)
    for i, h in enumerate(head, start=1):
        ws.column_dimensions[ws.cell(2, i).column_letter].width = max(14, len(h) + 4) if h != "UW Remarks" else 34
    ws.freeze_panes = "A3"


def sample_grid_xlsx(insurer: str = "") -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Rate Grid"
    label = insurer or "<Insurance company>"
    _table(ws, f"{label} — commission grid", RATE_HEAD, RATE_ROWS)
    dv = DataValidation(type="list", formula1='"Package,SATP"', allow_blank=True)
    ws.add_data_validation(dv)
    dv.add("D3:D500")
    _table(wb.create_sheet("RTO Group"), "Madurai Metro", ["RTO Code", "RTO Name"], [["TN58", "Madurai South"], ["TN59", "Madurai North"], ["TN64", "Madurai Central"]])
    _table(wb.create_sheet("Declined RTOs"), "Declined RTOs", ["RTO Code", "RTO Name"], [["TN72", "Tirunelveli"], ["TN69", "Thoothukudi"]])
    rd = wb.create_sheet("README")
    for line in NOTES:
        rd.append([line])
    rd["A1"].font = TITLE
    rd.column_dimensions["A"].width = 140
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
