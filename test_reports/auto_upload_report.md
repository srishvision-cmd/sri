# Receivables auto upload — developer test report (preview, 2026-11-07)
Test data was rolled back after each run; the preview database is back to its starting state (plus the 2 standard Metro RTO groups).

| Test | Result |
|---|---|
| (a) Shriram.xlsx | 20 rules from 11 source rows (reconciliation below). Metro / Non-Metro decode automatically (0 left unticked for Metro). Product not stated anywhere → 1 banner "GVW slabs suggest GCV — Confirm" (rules unticked until confirmed). Save: 20 created, 0 errors |
| (b) Test fixture | Unchanged: 11 rules, 2 RTO groups (25 codes), 13 declined RTOs, 2 declined models, 2 declined vehicles, 1 adjustment, 3 confirmations |
| (c) PDF of the Shriram grid (ruled table) | Read directly without AI → 20 rules, identical to the Excel read (every condition and rate compared). Heading "…GCV Commission Grid" gives the product, so nothing needs confirmation. Scanned PDFs / images still use the AI reader (marked "Read by AI — check") |
| (d1) No GVW column, "Commission %" header, Private Car | 3 rules: Package up to 5 yrs Only Maruti 22%, Package 6–10 yrs 18%, SATP 2% (product narrowed to Package / SATP) |
| (d2) "Payout %", product text with GVW | 2 rules; "Other than TATA" decoded; "Hilly area RTOs only" → Needs confirmation (unticked); no insurer in file → admin picks the company |
| (d3) Merged cells + title + section row | 2 rules; merged Product / Policy type / Age carried down; product from the merged title |
| (e) Re-upload same file | 0 new · 0 changed · 20 unchanged |
| (f) Premium Quotation resolver | Metro TN01 LCV ≤2805 age 10 → 51%; Non-Metro TN30 → 47.5%; Only TATA → 27.5%; other than TATA → 12%; TN28 HCV 30000 → 15%; TN01 HCV 30000 → 17.5%; hazardous HCV 15000 → 12.5% (17.5 − 5); SATP age 20 → 17.5%; SATP age 28 → no rule; Package age 20 → no rule; TN29 LCV 5000 → Declined RTO block |
| (g) Saved policies | 111 policies byte-identical before / after save |
| Existing rules | Upload batches show 0 changed existing rules; 120 commission / calculator tests pass (2 old failures exist without these changes too) |

## Shriram.xlsx — rule ↔ source row reconciliation
SATP split: the AGE cell "upto 15 years & upto 25 Years for STP" has two age limits for two policy types, so each source row gives a **Package** rule (ages New–15) and a **SATP** rule (ages New–25, capped at 25 years). The engine's existing cover condition makes them mutually exclusive: a Package policy can only match the Package rule and a SATP policy only the SATP rule, so nothing can apply twice. Rows 8 and 9 (0–2805, "upto 5 years") have no STP age, so they give one rule each for all policy types.

| # | Row | GVW kg | Policy type | Age | % PO | Conditions |
|---|---|---|---|---|---|---|
| 1 | 2 | 12001–20000 | Package | New–15 | 17.5 | Excl. new Mahindra; Hazardous −5% |
| 2 | 2 | 12001–20000 | SATP | New–25 | 17.5 | same |
| 3 | 3 | 42501–50000 | Package | New–15 | 12.5 | Excl. new Mahindra; Hazardous −5% |
| 4 | 3 | 42501–50000 | SATP | New–25 | 12.5 | same |
| 5 | 4 | above 50000 | Package | New–15 | 12.5 | Excl. new Mahindra; Only NCB; Hazardous −5% |
| 6 | 4 | above 50000 | SATP | New–25 | 12.5 | same |
| 7 | 5 | 20001–42500 | Package | New–15 | 15 | RTO TN18/28/52/69; Excl. new Mahindra; Hazardous −5% |
| 8 | 5 | 20001–42500 | SATP | New–25 | 15 | same |
| 9 | 6 | 20001–42500 | Package | New–15 | 17.5 | RTO NOT TN18/28/52/69; Excl. new Mahindra; Hazardous −5% |
| 10 | 6 | 20001–42500 | SATP | New–25 | 17.5 | same |
| 11 | 7 | 3501–7500 | Package | New–15 | 25 | Excl. new Mahindra |
| 12 | 7 | 3501–7500 | SATP | New–25 | 25 | same |
| 13 | 8 | 0–2805 | All | New–5 | 12 | Make NOT Tata; Excl. new Mahindra |
| 14 | 9 | 0–2805 | All | New–5 | 27.5 | Only Tata |
| 15 | 10 | 0–2805 | Package | 6–15 | 47.5 | Non-Metro (Chennai + Coimbatore Metro, 25 codes); Excl. new Mahindra |
| 16 | 10 | 0–2805 | SATP | 6–25 | 47.5 | same |
| 17 | 11 | 0–2805 | Package | 6–15 | 51 | Metro (25 codes); Excl. new Mahindra |
| 18 | 11 | 0–2805 | SATP | 6–25 | 51 | same |
| 19 | 12 | 7501–12000 | Package | New–15 | 15 | Excl. new Mahindra; Hazardous −5% |
| 20 | 12 | 7501–12000 | SATP | New–25 | 15 | same |
