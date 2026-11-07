"""Read ANY insurer's grid workbook (or AI-read PDF / image) into receivable rules, RTO groups and declined entries.

Pure parsing — nothing is saved here. Sections are found by heading synonyms (case / spacing insensitive), never by
insurer name; UW remarks are decoded into the rule's optional conditions; anything not understood is kept verbatim and
listed in "Needs confirmation".
"""
import csv
import io
import re
from typing import Optional

from openpyxl import load_workbook

from lib.commission import insurer_matches, make_matches
from models.auto_upload import AutoConfirm, AutoCounts, AutoDeclined, AutoRule, AutoZone
from models.masters import MAKES, PRODUCT_TYPES, RTO_STATES
from models.rto import TN_RTO

TN_CODES = set(TN_RTO.values())


def in_rto_master(code: str) -> bool:
    """TN codes are checked against the VAHAN TN RTO master; other states by state code + number format."""
    return code in TN_CODES if code.startswith("TN") else code[:2] in STATE_CODES

# normalised heading → field. Extended at runtime by the admin's saved synonyms (AutoSynonyms.extra).
SYNONYMS: dict[str, str] = {}
for field, names in {
    "insurer": ["insurer", "insurance company", "company", "insurer name", "insurance co"],
    "broker": ["broker", "channel partner", "intermediary", "broker name"],
    "state": ["state", "region", "states"],
    "product": ["products", "product", "vehicle type", "product name", "product / segment", "segment / gvw", "class of vehicle"],
    "dis": ["dis %", "dis", "discount %", "od discount %", "od disc %", "disc %"],
    "po": ["% po", "po %", "po", "payout %", "payout", "commission %", "commission", "grid %", "rate %", "receivable %", "brokerage %", "% payout"],
    "od": ["od %", "od commission %", "od payout %", "on od %"],
    "tp": ["tp %", "tp commission %", "tp payout %", "on tp %"],
    "net": ["net %", "on net %", "net payout %"],
    "odtp": ["od+tp %", "od + tp %", "total %", "on total %"],
    "policy_type": ["policy type", "cover", "plan", "package / satp", "cover type"],
    "age": ["age", "vehicle age", "age band", "age of vehicle"],
    "remarks": ["uw remarks", "remarks", "underwriting remarks", "uw remark", "remark", "conditions / remarks", "notes"],
    "rto_code": ["rto code", "rto", "rto no", "rto codes", "code"],
    "rto_name": ["rto name", "location", "place", "rto location"],
    "rto_state": ["rto state"],
    "make": ["make", "manufacturer", "oem", "vehicle make"],
    "model": ["model", "model name", "vehicle model"],
    "vehicle_condition": ["vehicle condition", "condition", "new / used"],
    "product_scope": ["product scope", "scope", "applicable product"],
    "status": ["status"],
    "segment": ["vehicle segment / class", "vehicle segment", "segment", "vehicle class"],
    "make_condition": ["make condition"],
    "age_condition": ["age condition"],
    "gvw_condition": ["gvw condition (kg)", "gvw condition", "gvw (kg)", "gvw"],
}.items():
    for n in names:
        SYNONYMS[re.sub(r"[^a-z0-9%+]", "", n.lower())] = field
FIELDS = sorted(set(SYNONYMS.values()))

AGE_BANDS = [("New Vehicle", 0, 0), ("1-5 Years", 1, 5), ("6-7 Years", 6, 7), ("8-10 Years", 8, 10), ("11-12 Years", 11, 12),
             ("13-15 Years", 13, 15), ("Above 15 Years", 16, 999)]
STATE_ALIASES = {"tamilnadu": "TN", "pondicherry": "PY", "puducherry": "PY", "orissa": "OD", "odisha": "OD", "delhi": "DL", "ncr": "DL"}
STATE_CODES = {c for c, _, _ in RTO_STATES}
ALL_MAKES = list(dict.fromkeys(m for v in MAKES.values() for m in v))  # master order: main OEM first (TATA → Tata Motors)
# Standard RTO groups (VAHAN codes, shared reference lists) — saved once for all companies, so "Metro RTO codes" /
# "Non-Metro RTO Codes" remarks resolve for every insurer without uploading a Metro sheet. A file's own list wins.
STANDARD_RTO_GROUPS = [
    ("Chennai Metro RTOs", ["TN01", "TN02", "TN03", "TN04", "TN05", "TN06", "TN07", "TN09", "TN10", "TN11", "TN13", "TN14", "TN18", "TN19", "TN20", "TN22", "TN85", "TN87"]),
    ("Coimbatore Metro RTOs", ["TN37", "TN38", "TN39", "TN40", "TN42", "TN66", "TN99"]),
]
DECLINED_WORDS = re.compile(r"declin|exclu|negative|not allowed|blocked", re.I)
SPLIT = re.compile(r"[.;]|,(?=\s*[a-zA-Z])(?!\s*[A-Za-z]{2}\s*[-_ ]?\d)|\s&\s|\band\b", re.I)


def norm_head(v) -> str:
    return re.sub(r"[^a-z0-9%+]", "", str(v or "").lower())


def norm_rto(v) -> Optional[str]:
    """TN-01 / TN 01 / TN_85 / tn85 → TN01 (the system's VAHAN format); None when it is not an RTO code."""
    m = re.fullmatch(r"([A-Za-z]{2})\s*[-_ ]?\s*(\d{1,3})", str(v or "").strip())
    if not m or m.group(1).upper() not in STATE_CODES:
        return None
    return f"{m.group(1).upper()}{m.group(2).zfill(2)}"


def _num(v) -> Optional[float]:
    if v in (None, ""):
        return None
    try:
        return float(str(v).replace("%", "").replace(",", "").strip())
    except ValueError:
        return None


def _kg(v: float, text: str) -> float:
    return v * 1000 if v < 100 and re.search(r"\d\s*(t|ton|tonne)s?\b", text) else v


def parse_gvw(text) -> tuple[Optional[float], Optional[float]]:
    """'12001 T TO 20000T', '20001 T tTp 42500 T', 'ABOVE 3501 TO 7500', 'UPTO 2805', 'Above 50000' → (min, max) kg."""
    t = str(text or "").lower().replace(",", "")
    num = r"(\d+(?:\.\d+)?)"
    m = re.search(num + r"\s*(?:t|kg|tons?|tonnes?)?\s*(?:to|ttp|tto|-|–|upto)\s*" + num, t)
    if m:
        a, b = float(m.group(1)), float(m.group(2))
        return _kg(a, t), _kg(b, t)
    m = re.search(r"(?:upto|up to|below|<=|less than|max|not exceeding)\s*" + num, t)
    if m:
        return None, _kg(float(m.group(1)), t)
    m = re.search(r"(?:above|>|more than|over|exceeding)\s*" + num, t)
    if m:
        return _kg(float(m.group(1)), t) + 1, None
    return None, None


def _bands(lo: float, hi: float) -> list[str]:
    return [n for n, a, b in AGE_BANDS if a >= lo and (b <= hi or (b == 999 and hi > 15))]


def _age_clause(c: str) -> Optional[tuple[float, float]]:
    m = re.search(r"(\d+)\s*(?:to|-|–)\s*(\d+)", c)
    if m:
        return float(m.group(1)), float(m.group(2))
    m = re.search(r"(?:upto|up to|below|<=|less than|within)\s*(\d+)", c)
    if m:
        return 0, float(m.group(1))
    m = re.search(r"(?:above|>|more than|over)\s*(\d+)", c)
    if m:
        return float(m.group(1)) + 1, 999
    if re.search(r"\bnew\b", c):
        return 0, 0
    return None


def parse_age(text) -> tuple[list[str], Optional[list[str]], bool]:
    """'upto 15 years & upto 25 Years for STP' → (package ages, SATP ages or None, understood)."""
    t = str(text or "").lower().strip()
    if not t or t in ("all", "any", "-"):
        return [], None, True
    main, stp, ok = [], None, True
    for c in re.split(r"&|\band\b|;", t):
        r = _age_clause(c)
        if r is None:
            ok = ok and not c.strip()
            continue
        if re.search(r"\b(stp|satp|tp|liability|act)\b", c):
            stp = _bands(*r)
        else:
            main = _bands(*r)
    return main, stp, ok


def detect_product(text) -> tuple[Optional[str], list[str]]:
    t = f" {str(text or '').lower()} "
    if re.search(r"\b(3w|three wheeler)\b", t) and re.search(r"goods|gcv|gccv|carrier", t):
        return "GCV", ["GCV - 3W Goods Carrying"]
    if re.search(r"\b(g?ccv|gcv|goods|lcv|mcv|hcv|truck|tipper|tanker)\b", t):
        return "GCV", ["GCV"]
    if re.search(r"\b(pcv|taxi|bus|passenger|cab)\b", t):
        for key, prod in (("school bus", "PCV - School Bus"), ("bus", "PCV - Bus"), ("3w", "PCV - 3W Auto"), ("auto", "PCV - 3W Auto"), ("taxi", "PCV - Taxi"), ("cab", "PCV - Taxi")):
            if key in t and prod in PRODUCT_TYPES.get("PCV", []):
                return "PCV", [prod]
        return "PCV", []
    for ptype, rx in (("Two Wheeler", r"\b(two wheeler|2w|tw|bike|scooter|motorcycle)\b"), ("Private Car", r"\b(private car|pvt car|car|pc)\b")):
        if re.search(rx, t):
            # a named cover narrows to that product (Package / SAOD / SATP / bundle); otherwise every product of the type
            for key, suffix in ((r"\b(saod|own damage|stand ?alone od)\b", "SAOD"), (r"\b(satp|liability|tp only|act only)\b", "SATP"),
                                (r"\b(1\+3|1\+5|bundle)\b", "Bundle"), (r"\b(3\+3|long term)\b", "Long Term"), (r"\b(package|comprehensive|comp)\b", "Package")):
                if re.search(key, t):
                    hit = [p for p in PRODUCT_TYPES[ptype] if suffix.lower() in p.lower()]
                    if hit:
                        return ptype, hit
            return ptype, list(PRODUCT_TYPES[ptype])
    if re.search(r"\b(tractor|misc|harvester|crane)\b", t):
        return "Misc D", list(PRODUCT_TYPES.get("Misc D", []))
    return None, []


def parse_cover(text) -> str:
    t = str(text or "").lower().replace(" ", "")
    if not t or re.search(r"p&l|p/l|package&liability|both|all|comp&tp", t):
        return "any"
    if re.search(r"satp|stp|liab|^tp$|act", t):
        return "satp"
    if re.search(r"pack|comp|^od$|saod", t):
        return "package"
    return "any"


def canonical_make(s: str) -> Optional[str]:
    s = re.sub(r"\b(make|makes|vehicles?|only|brand)\b", " ", s, flags=re.I).strip(" .,-")
    if not s:
        return None
    hits = [m for m in ALL_MAKES if make_matches(m, s)]
    return next((m for m in hits if m.lower() == s.lower()), None) or next((m for m in hits if m.lower().startswith(s.lower())), None) or (hits[0] if hits else None)


def _rto_codes(s: str) -> list[str]:
    """'TN-18, 28, 52, 69' → TN18, TN28, TN52, TN69 (bare numbers take the last state code)."""
    out, state = [], None
    for m in re.finditer(r"\b([A-Za-z]{2})?\s*[-_ ]?\s*(\d{1,3})\b", s):
        if m.group(1) and m.group(1).upper() in STATE_CODES:
            state = m.group(1).upper()
        if state:
            out.append(f"{state}{m.group(2).zfill(2)}")
    return list(dict.fromkeys(out))


def _has_rto(s: str) -> bool:
    return any(m.group(1).upper() in STATE_CODES for m in re.finditer(r"\b([A-Za-z]{2})\s*[-_ ]?\s*\d{1,3}\b", s)) and not re.search(r"%|years?|yrs|gvw|kg", s, re.I)


def state_codes(text) -> list[str]:
    out = []
    for part in re.split(r"&|,|/|\band\b", str(text or ""), flags=re.I):
        k = re.sub(r"[^a-z]", "", part.lower())
        if not k:
            continue
        code = STATE_ALIASES.get(k) or next((c for c, n, _ in RTO_STATES if re.sub(r"[^a-z]", "", n.lower()) == k), None)
        if code:
            out.append(code)
    return list(dict.fromkeys(out))


def decode_remarks(remark: str, metro: list[tuple[str, list[str]]]) -> tuple[dict, list[str], list[str]]:
    """UW remark → (conditions, plain-language labels, unparsed clauses verbatim)."""
    cond: dict = {}
    labels: list[str] = []
    unparsed: list[str] = []
    metro_codes = sorted({c for _, codes in metro for c in codes})
    metro_label = " + ".join(n for n, _ in metro)
    for raw in SPLIT.split(remark or ""):
        c = raw.strip(" ,.-")
        lc = c.lower()
        if not c:
            continue
        if "hazard" in lc:
            m = re.search(r"(\d+(?:\.\d+)?)\s*%?\s*(?:less|lower|reduc|minus|deduct)", lc) or re.search(r"(?:less|minus|reduce[d]?)\s*(?:by)?\s*(\d+(?:\.\d+)?)", lc)
            if m:
                cond["hazardous_less"] = float(m.group(1))
                labels.append(f"Hazardous cargo: −{float(m.group(1)):g}% (adjustment)")
                continue
        if re.search(r"only ncb|ncb cases|with ncb|ncb only", lc):
            cond["ncb"] = "with"
            labels.append("Only NCB cases")
            continue
        if re.search(r"without ncb|no ncb|zero ncb|nil ncb", lc):
            cond["ncb"] = "without"
            labels.append("Only without-NCB cases")
            continue
        if re.search(r"\bnon[\s-]*metro\b", lc):
            if metro_codes:
                cond["exclude_rtos"] = sorted({*cond.get("exclude_rtos", []), *metro_codes})
                cond["exclude_rto_label"] = f"Metro ({metro_label})"
                labels.append(f"RTO NOT in Metro group ({metro_label}, {len(metro_codes)} codes)")
            else:
                unparsed.append(c)
            continue
        if re.search(r"\bmetro\b", lc):
            if metro_codes:
                cond["rtos"] = metro_codes
                cond["rto_label"] = metro_label
                labels.append(f"RTO in Metro group ({metro_label}, {len(metro_codes)} codes)")
            else:
                unparsed.append(c)
            continue
        neg = re.match(r"^(?:other than|except|excluding|excl\.?|not for|non)\s+(.+)$", lc)
        pos = re.match(r"^(?:only|for|applicable for|applicable to|valid for)\s+(.+)$", lc)
        subj_txt = (neg or pos).group(1) if (neg or pos) else lc
        if _has_rto(subj_txt):
            codes = _rto_codes(subj_txt)
            key = "exclude_rtos" if neg else "rtos"
            cond[key] = sorted({*cond.get(key, []), *codes})
            cond[f"{'exclude_' if neg else ''}rto_label"] = ", ".join(codes)
            labels.append(f"RTO {'NOT ' if neg else ''}in {{{', '.join(codes)}}}")
            continue
        new = re.match(r"^new\s+(.+)$", subj_txt)
        if neg and new and (mk := canonical_make(new.group(1))):
            cond.setdefault("exclude_new_makes", []).append(mk)
            labels.append(f"Exclude new {mk}")
            continue
        mk = canonical_make(subj_txt) if (neg or pos or re.search(r"\bmake\b", lc)) else None
        if mk:
            key = "exclude_makes" if neg else "makes"
            cond.setdefault(key, []).append(mk)
            labels.append(f"Make {'NOT ' if neg else '= '}{mk}{'' if neg else ' only'}")
            continue
        unparsed.append(c)
    return cond, labels, unparsed


# ---------------- workbook → sections ----------------
def _sheets(data: bytes, file_name: str) -> list[tuple[str, list[list]]]:
    if file_name.lower().endswith(".pdf"):
        # a PDF exported from Excel / printed grid with ruled tables → the same deterministic reader; scans go to the AI reader
        import pymupdf
        doc = pymupdf.open(stream=data, filetype="pdf")
        out = []
        for i, page in enumerate(doc, start=1):
            title = [[ln] for ln in (page.get_text().split("\n")[:2])]
            for j, t in enumerate(page.find_tables().tables, start=1):
                rows = [[(c or "").replace("\n", " ").strip() or None for c in r] for r in t.extract()]
                if rows:
                    out.append((f"Page {i} table {j}", title + rows))
        return out
    if file_name.lower().endswith(".csv"):
        text = data.decode("utf-8-sig", errors="replace")
        return [("CSV", [list(r) for r in csv.reader(io.StringIO(text))])]
    wb = load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    return [(ws.title, [list(r) for r in ws.iter_rows(values_only=True)]) for ws in wb.worksheets]


def _header(rows: list[list], extra: dict[str, str]) -> tuple[int, dict[int, str]]:
    """Best heading row in the first 12 rows → (index, {column: field}); (-1, {}) when none has 2+ known headings."""
    best = (-1, {})
    syn = {**SYNONYMS, **{norm_head(k): v for k, v in extra.items()}}
    for i, row in enumerate(rows[:12]):
        cols = {j: syn[norm_head(v)] for j, v in enumerate(row) if norm_head(v) in syn}
        if len(set(cols.values())) >= 2 and len(cols) > len(best[1]):
            best = (i, cols)
    return best


def _title(rows: list[list], upto: int) -> str:
    for row in rows[:max(upto, 1)]:
        for v in row:
            if v not in (None, "") and len(str(v).strip()) > 2:
                return str(v).strip()
    return ""


def _zone_name(title: str, sheet: str) -> str:
    base = re.sub(r"[_\d]+", " ", title or sheet)
    base = re.sub(r"\b(rto|rtos|codes?|list|lists)\b", " ", base, flags=re.I)
    base = " ".join(w.capitalize() if w.isupper() or w.islower() else w for w in base.split())
    return (base.strip() + " RTOs")[:40] if base.strip() else sheet[:40]


def read_workbook(data: bytes, file_name: str, insurer: Optional[str], insurers: list[str], existing_zones: list[dict],
                  extra_syn: dict[str, str]) -> dict:
    """Returns {insurer, rules, zones, declined, confirmations, notes, brokers_in_file}."""
    sections = []
    for name, rows in _sheets(data, file_name):
        h, cols = _header(rows, extra_syn)
        if h < 0:
            if any(any(v not in (None, "") for v in r) for r in rows):
                sections.append(("skip", name, rows, -1, {}, ""))
            continue
        title = _title(rows, h)
        f = set(cols.values())
        declined = bool(DECLINED_WORDS.search(f"{name} {title}"))
        if f & {"po", "od", "tp", "net", "odtp"} and f & {"product", "gvw_condition", "age", "policy_type"}:  # a rate grid may have only a GVW column
            kind = "rates"
        elif "rto_code" in f:
            kind = "declined_rto" if declined else "zone"
        elif "segment" in f:
            kind = "declined_vehicle"
        elif {"make", "model"} <= f:
            kind = "declined_model"
        else:
            kind = "skip"
        sections.append((kind, name, rows, h, cols, title))

    def rec(rows, h, cols):
        """Data rows as {field: value}. Merged cells (blank under a merged Product / Policy type / Age cell) take the value
        above; a row with a single text cell and no rate (e.g. "GCCV – LCV") is a section heading → '_section' of later rows."""
        prev: dict = {}
        section = None
        for n, row in enumerate(rows[h + 1:], start=h + 2):
            d = {fld: row[j] for j, fld in cols.items() if j < len(row) and row[j] not in (None, "")}
            cells = [v for v in row if v not in (None, "")]
            if len(cells) == 1 and isinstance(cells[0], str) and not (set(d) & {"po", "od", "tp", "net", "odtp", "rto_code", "make", "model"}):
                section = cells[0].strip()
                prev = {}
                continue
            if not d:
                continue
            if set(d) & {"po", "od", "tp", "net", "odtp"}:
                for k in ("product", "policy_type", "age", "state", "insurer", "broker"):
                    if k not in d and k in prev:
                        d[k] = prev[k]
                prev = {k: d[k] for k in ("product", "policy_type", "age", "state", "insurer", "broker") if k in d}
            out = {k: str(v).strip() if not isinstance(v, (int, float)) else v for k, v in d.items()}
            if section:
                out["_section"] = section
            yield n, out

    notes: list[str] = []
    zones: list[AutoZone] = []
    zone_bad: list[tuple[str, str]] = []
    for kind, name, rows, h, cols, title in sections:
        if kind == "skip":
            notes.append(f"Sheet '{name}' skipped — no commission / RTO / declined table recognised")
        if kind != "zone":
            continue
        codes, bad = [], []
        for n, d in rec(rows, h, cols):
            c = norm_rto(d.get("rto_code"))
            codes.append(c) if c and in_rto_master(c) else bad.append((n, d.get("rto_code")))
        zones.append(AutoZone(name=_zone_name(title, name), rtos=sorted(set(codes)), source_ref=f"{file_name} · {name}"))
        notes += [f"{name} row {n}: '{v}' is not in the RTO master — not added to the group" for n, v in bad if v]
        zone_bad.extend((f"{file_name} · {name} · row {n}", str(v)) for n, v in bad if v)

    # insurer: admin's pick > insurer column > file name / titles
    texts = [str(d.get("insurer")) for kind, _, rows, h, cols, _ in sections if kind != "skip" for _, d in rec(rows, h, cols) if d.get("insurer")]
    texts += [file_name, *[t for *_, t in sections]]
    if not insurer:
        insurer = next((i for t in texts for i in insurers if insurer_matches(i, t)), None)

    metro = [(z.name, z.rtos) for z in zones if "metro" in z.name.lower()]
    # saved groups (admin-managed; standard ones are seeded there once) — every group with "Metro" in its name counts
    for nm, codes in [(z["name"], z["rtos"]) for z in existing_zones if z.get("insurer") in (None, insurer)]:
        if "metro" in nm.lower() and not any(n.lower() == nm.lower() for n, _ in metro):
            metro.append((nm, codes))
    rules: list[AutoRule] = []
    confirms: list[AutoConfirm] = [AutoConfirm(source_ref=ref, text=v, reason="RTO code not found in the RTO master — not added") for ref, v in zone_bad]
    declined: list[AutoDeclined] = []
    brokers: set[str] = set()
    ins_short = (insurer or "Company").split(" /")[0].split()[0]
    for kind, name, rows, h, cols, title in sections:
        for n, d in rec(rows, h, cols) if kind in ("rates", "declined_rto", "declined_model", "declined_vehicle") else []:
            ref = f"{file_name} · {name} · row {n}"
            if kind == "rates":
                rules += _rate_rules(d, ref, ins_short, metro, confirms, [d.get("_section") or "", " ".join(str(v) for v in d.values()), _heading(rows, h), name, file_name])
                if d.get("broker"):
                    brokers.add(str(d["broker"]))
            elif kind == "declined_rto":
                _declined_rto(d, ref, declined, confirms)
            elif kind == "declined_model":
                _declined_model(d, ref, declined, confirms, rules)
            else:
                _declined_vehicle(d, ref, declined, confirms, notes)
    return {"insurer": insurer, "rules": rules, "zones": zones, "declined": declined, "confirmations": confirms, "notes": notes, "brokers": sorted(brokers)}


def _heading(rows: list[list], h: int) -> str:
    """Title / merged heading rows above the table header."""
    return " ".join(str(v) for r in rows[:h] for v in r if v not in (None, ""))


def _rate_rules(d: dict, ref: str, ins: str, metro: list, confirms: list[AutoConfirm], context: list[str]) -> list[AutoRule]:
    gvw_txt = str(d.get("gvw_condition") or "").strip()
    product_text = str(d.get("product") or "")
    ptype, products = detect_product(product_text)
    guess = None
    if not ptype:
        # no product in the row: section heading → other row text (HCV / LCV / goods…) → heading rows above the table → sheet name → file name
        for ctx in context:
            ptype, products = detect_product(ctx)
            if ptype:
                break
        if not ptype and gvw_txt and any(v is not None for v in parse_gvw(gvw_txt)):
            ptype, products, guess = "GCV", ["GCV"], "GCV"  # last resort — flagged, never auto-ticked
            confirms.append(AutoConfirm(source_ref=ref, text=gvw_txt, reason="Product not stated anywhere in the file — GVW slab suggests GCV (goods carrying). Rule left unticked: confirm the product",
                                        suggestions=["GCV", "GCV - 3W Goods Carrying"]))
        if ptype and not product_text:
            product_text = f"{ptype}{' GVW ' + gvw_txt if gvw_txt else ''}"
    gmin, gmax = parse_gvw(gvw_txt or product_text)
    ages, stp_ages, age_ok = parse_age(d.get("age"))
    cond, labels, unparsed = decode_remarks(str(d.get("remarks") or ""), metro)
    rates = {"od_percent": _num(d.get("od")), "tp_percent": _num(d.get("tp")), "net_percent": _num(d.get("net")), "odtp_percent": _num(d.get("odtp"))}
    if rates["net_percent"] is None and _num(d.get("po")) is not None:
        rates["net_percent"] = _num(d["po"])  # % PO / payout % = receivable rate on net premium
    if not ptype:
        confirms.append(AutoConfirm(source_ref=ref, text=product_text, reason="Product not recognised", suggestions=list(PRODUCT_TYPES)))
    if not age_ok:
        confirms.append(AutoConfirm(source_ref=ref, text=str(d.get("age")), reason="Vehicle age not understood — rule has no age condition"))
    if ptype == "GCV" and gmin is None and gmax is None:
        confirms.append(AutoConfirm(source_ref=ref, text=product_text, reason="GVW slab not found (GCV rules need one)"))
    for u in unparsed:
        confirms.append(AutoConfirm(source_ref=ref, text=u, reason="UW remark could not be converted to a condition — kept verbatim on the rule; rule left unticked",
                                    suggestions=["Only <Make> Make", "Other than <Make>", "Except New <Make>", "For TN-18, 28", "Metro / Non-Metro RTO codes", "Only NCB cases"]))
    if all(v is None for v in rates.values()):
        confirms.append(AutoConfirm(source_ref=ref, text=str(d.get("po") or ""), reason="No commission % in this row"))
    states = state_codes(d.get("state"))
    base_rtos = cond.get("rtos") or states
    rto_label = cond.get("rto_label") or (f"{', '.join(states)} (state)" if states and not cond.get("rtos") else None)
    cover = parse_cover(d.get("policy_type"))
    stp_max = _age_upper(d.get("age"))
    variants = [(cover, ages, None)] if stp_ages is None else [("package", ages, None), ("satp", stp_ages, stp_max if stp_max and stp_max > 15 else None)]
    out = []
    for cv, ag, amax in variants:
        suffix = [s for s in (
            f"Only {cond['makes'][0]}" if cond.get("makes") else None,
            f"Other than {cond['exclude_makes'][0]}" if cond.get("exclude_makes") else None,
            f"RTO {cond['rto_label']}" if cond.get("rtos") else None,
            f"Not {cond['exclude_rto_label']}" if cond.get("exclude_rtos") else None,
            "NCB only" if cond.get("ncb") == "with" else None,
            {"package": "Package", "satp": "SATP"}.get(cv) if stp_ages is not None else None,
        ) if s]
        age_txt = str(d.get("age") or "").strip()
        name = " · ".join([f"{ins} {product_text}".strip(), *([age_txt] if age_txt else []), *suffix])[:120]
        conds = [*(["GVW " + f"{gmin or 0:g}–{gmax:g} kg" if gmax is not None else f"GVW ≥ {gmin:g} kg"] if gmin is not None or gmax is not None else []),
                 *([f"Age: {', '.join(ag)}" + (f" (max {amax:g} yrs)" if amax else "")] if ag else []), *([f"State: {', '.join(states)}"] if states and not cond.get("rtos") else []),
                 *([f"Cover: {cv.upper()}"] if cv != "any" else []), *labels]
        out.append(AutoRule(
            include=not unparsed and bool(ptype) and not guess and any(v is not None for v in rates.values()), product_guess=guess, age_max_years=amax,
            name=name, product_text=product_text, ptype=ptype, products=products, broker=str(d["broker"]) if d.get("broker") else None,
            gvw_min=gmin, gvw_max=gmax, vehicle_ages=ag, cover=cv, ncb=cond.get("ncb", "any"), rtos=base_rtos, rto_label=rto_label,
            exclude_rtos=cond.get("exclude_rtos", []), exclude_rto_label=cond.get("exclude_rto_label"), makes=cond.get("makes", []),
            exclude_makes=cond.get("exclude_makes", []), exclude_new_makes=cond.get("exclude_new_makes", []), hazardous_less=cond.get("hazardous_less"),
            dis_percent=_num(d.get("dis")), **rates, sheet=ref.split(" · ")[1] if ref.count(" · ") >= 2 else "", uw_remarks=str(d.get("remarks") or "")[:600] or None, conditions=conds, unparsed=unparsed, source_ref=ref))
    return out


def _age_upper(text) -> Optional[float]:
    """Upper age of the SATP clause ('… & upto 25 Years for STP' → 25)."""
    for c in re.split(r"&|\band\b|;", str(text or "").lower()):
        if re.search(r"\b(stp|satp|tp|liability|act)\b", c) and (r := _age_clause(c)) and r[1] != 999:
            return r[1]
    return None


def _scope(text) -> tuple[Optional[str], list[str], Optional[float], Optional[float]]:
    ptype, products = detect_product(text)
    lo, hi = parse_gvw(text) if ptype == "GCV" else (None, None)
    return ptype, products, lo, hi


def _declined_rto(d: dict, ref: str, out: list[AutoDeclined], confirms: list[AutoConfirm]) -> None:
    code = norm_rto(d.get("rto_code"))
    if not code:
        confirms.append(AutoConfirm(source_ref=ref, text=str(d.get("rto_code") or ""), reason="Declined RTO code not recognised"))
        return
    ptype, products, lo, hi = _scope(d.get("product") or d.get("product_scope"))
    note = str(d.get("remarks") or "Declined")[:120]
    for e in out:
        if e.kind == "rto" and (e.product_type, e.products, e.gvw_min, e.gvw_max, e.note) == (ptype, products, lo, hi, note):
            e.rtos = sorted({*e.rtos, code})
            e.summary = f"{len(e.rtos)} RTOs · {d.get('product') or 'all products'}"
            e.source_ref = e.source_ref.split(" · row")[0] + " · several rows"
            return
    out.append(AutoDeclined(kind="rto", summary=f"1 RTO · {d.get('product') or 'all products'}", product_type=ptype, products=products, rtos=[code],
                            gvw_min=lo, gvw_max=hi, note=note, source_ref=ref))


def _all_models(v) -> bool:
    return not v or re.fullmatch(r"(all|any)( models?)?", str(v).strip().lower()) is not None


def _declined_model(d: dict, ref: str, out: list[AutoDeclined], confirms: list[AutoConfirm], rules: list[AutoRule]) -> None:
    make_txt, model = str(d.get("make") or "").strip(), str(d.get("model") or "").strip()
    cond = str(d.get("vehicle_condition") or "").lower()
    mk = canonical_make(make_txt)
    if _all_models(model) and "new" in cond:
        # one mechanism only: "Except New <Make>" is a rule-level condition (exclude_new_makes) — never also a declined entry
        if mk and any(mk in r.exclude_new_makes for r in rules):
            return
        confirms.append(AutoConfirm(source_ref=ref, text=f"{make_txt} {model} ({d.get('vehicle_condition')})",
                                    reason="New-vehicle make block has no matching rule remark — add 'Except New <Make>' to the grid rows"))
        return
    ptype, products, lo, hi = _scope(d.get("product_scope") or d.get("product"))
    if not mk:
        confirms.append(AutoConfirm(source_ref=ref, text=make_txt, reason="Make not in the make master — saved as printed", suggestions=ALL_MAKES[:8]))
    make = mk or make_txt.upper()
    models = [] if _all_models(model) else [model]
    for e in out:
        if e.kind == "model" and e.makes == [make] and (e.product_type, e.products, e.gvw_min, e.gvw_max) == (ptype, products, lo, hi):
            e.models = sorted({*e.models, *models})
            e.summary = f"{make} · {', '.join(e.models) or 'all models'}"
            return
    out.append(AutoDeclined(kind="model", summary=f"{make} · {', '.join(models) or 'all models'}", product_type=ptype, products=products, makes=[make],
                            models=models, gvw_min=lo, gvw_max=hi, note=str(d.get("status") or "Declined model")[:120], source_ref=ref))


def _declined_vehicle(d: dict, ref: str, out: list[AutoDeclined], confirms: list[AutoConfirm], notes: list[str]) -> None:
    status, make_cond = str(d.get("status") or "").lower(), str(d.get("make_condition") or "")
    if "not applicable" in status or re.search(r"\bat\b.*\brate\b", make_cond, re.I):
        notes.append(f"{ref}: '{make_cond or status}' is already a make condition on the rules — not a declined vehicle")
        return
    seg_type, seg_products = detect_product(d.get("segment"))
    ptype, products, _, _ = _scope(d.get("product_scope") or d.get("segment"))
    lo, hi = parse_gvw(d.get("gvw_condition")) if str(d.get("gvw_condition") or "").strip().lower() not in ("", "all", "any") else (None, None)
    a = _age_clause(re.sub(r"\(.*?\)", "", str(d.get("age_condition") or "")).lower())
    amin, amax = (None, None) if not a else (a[0] - 1 + 0.01 if a[1] == 999 else a[0], None if a[1] == 999 else a[1])
    mk = None if str(make_cond).strip().lower() in ("", "any", "all") else canonical_make(make_cond)
    item = AutoDeclined(kind="vehicle", include=bool(seg_type), product_type=ptype or seg_type, products=products or seg_products,
                        makes=[mk] if mk else [], gvw_min=lo, gvw_max=hi, age_min=amin, age_max=amax,
                        summary=" · ".join(x for x in (str(d.get("segment") or ""), f"age {d.get('age_condition')}" if a else "",
                                                       f"GVW {d.get('gvw_condition')}" if lo is not None or hi is not None else "", mk or "") if x),
                        note=str(d.get("status") or "Declined vehicle")[:120], source_ref=ref)
    if not seg_type:
        confirms.append(AutoConfirm(source_ref=ref, text=str(d.get("segment")), reason="Vehicle segment not recognised — entry left unticked", suggestions=list(PRODUCT_TYPES)))
    if not (item.makes or item.gvw_min is not None or item.gvw_max is not None or item.age_min is not None or item.age_max is not None):
        confirms.append(AutoConfirm(source_ref=ref, text=item.summary, reason="Declined vehicle has no make / GVW / age criterion"))
        item.include = False
    out.append(item)


def counts(rules: list[AutoRule], zones: list[AutoZone], declined: list[AutoDeclined], confirms: list[AutoConfirm]) -> AutoCounts:
    return AutoCounts(receivable=len(rules), rto_groups=len(zones), rto_group_codes=sum(len(z.rtos) for z in zones),
                      declined_rtos=sum(len(d.rtos) for d in declined if d.kind == "rto"),
                      declined_models=sum(max(1, len(d.models)) for d in declined if d.kind == "model"),
                      declined_vehicles=sum(1 for d in declined if d.kind == "vehicle"),
                      adjustments=len({r.hazardous_less for r in rules if r.hazardous_less}), needs_confirmation=len(confirms))
