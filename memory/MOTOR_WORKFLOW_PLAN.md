# Motor Insurance Quotation, Payment & Policy Issuance — Phase 0 audit and plan (18 Dec 2026)

## 1. What already exists (reuse — do not rebuild)
| Spec area | Existing module (backend → frontend) | Status vs spec |
|---|---|---|
| Option 1 Quick Quote Request | routers/quote_flow.py (`quote_requests`, QR-numbers, `quote_docs` bundles) → pages/QuickQuote.tsx, QuoteDocsPanel | Built: customer name, product, sub-type, insurers, policy expired, docs RC/Prev/KYC/Other, any filename, PDF/JPG/PNG ≤15 MB, preview/replace/remove, notify Backoffice. Missing: mobile/email/reg no/remarks on the quick form, Staff Bus Permit + PAN/Aadhaar slots, product-wise configurable document rules, magic-byte check, configurable size limit |
| Backoffice QR bucket | pages/QuoteRequests.tsx + QuoteRequestDetail.tsx, User & Access assignment (Backoffice ↔ partners) | Built: list/search/status, detail, add insurer quotes, missing-doc request, chat. Missing: the 9 status cards, age/next follow-up columns, 3-panel layout with inline viewer (zoom/rotate/next) |
| Multi-insurer quotes | `quote_requests.quotes[]` (one record per insurer: premiums, file, validity, covers) + QuoteCompare side-by-side | Missing: independent per-insurer status (Not Submitted → Customer Selected/Expired), insurer reference, approval ref, responsible user |
| Inspection | routers/issuance.py on PIR (self / app link / vendor+TAT / waiver), Admin Inspection Rules per insurer+product, Recommended / Not Recommended + re-inspection | Missing: reasons list (Name Transfer, Add-on n/a, Age…), waiver evidence upload, per-insurer inspection on the QR before selection |
| Approvals / reminders | notifications (lib/notify), vendor-TAT cron, quote follow-up cron, users.reports_to_id (mapped manager) | Missing: approval-pending reminders + escalation interval config |
| Customer selection | QR select → Confirm → PIR (`issuance_requests`) keeps the selected quote snapshot | Built (selection user/time stored). Missing: only Approved quotes selectable |
| Option 2 Motor Insurance Quotation | pages/Calculator.tsx + lib/calc_engine (premium engine) → PIR source "app" | Built — reuse as is (engine untouched) |
| Common Issuance bucket | `issuance_requests` + pages/PolicyQueue.tsx (buckets new/working/waiting_approval/with_partner/mis_pending), IssuanceDetail | Built for both sources. Missing: the 15 named statuses, delay reasons + expected date, customer-friendly delay text |
| Payment | PIR payment-proof (Cheque copy / On-spot screenshot / Cash amount-date-receiver) — **capture only, no accounting** | Accounting lives on the Policy: payment_mode Cash/Online/Cheque/Partial Payment/Net of Commission, routers/partner_payments.py (partial payments, oldest-first allocation, outstanding), routers/cheques.py (Pending Clearance → Cleared/Bounced + reversals), routers/onspot.py (Net of Commission proof + bank confirmation + ledger) |
| Final policy → MIS | routers/issuance_final.py: upload PDF/image, OCR, verify, submit to Policy MIS with payment_mode + cheque → existing commission engine, partner payable, cheque module; duplicate prevention | Built and idempotent. Missing: carry the PIR payment entries into the policy's existing payment ledger automatically |
| Product Master | product_master collection + Admin page | Add document-requirement settings per product here |

## 2. Data flow (target)
Quick Quote Request (QR) ──┐                                ┌─ Cash / Partial → policy.payment_mode + existing settlement ledger → Partner Outstanding / Premium Recon
                           ├─ selected quote → PIR ─ payment ─┤─ Cheque → policy.payment_mode=Cheque + cheques module (Received/Cleared/Bounced, reversals)
Motor Insurance Calculator ┘   (one bucket: Policy Queue)     └─ On-spot → payment_mode=Net of Commission + onspot module (proof, bank check, ledger)
PIR → Backoffice issues → final policy upload → Policy MIS record (existing, de-duplicated) → existing commission + partner payable.
Payment entries stay on the PIR until the MIS policy exists, then post ONCE into the policy's existing fields (idempotent key = PIR id).

## 3. Necessary database changes (additive only, no migration of existing records)
- quote_requests: customer mobile/email/reg no/remarks (already partly), per-quote `status`, `insurer_ref`, `approval_ref`, `owner`, `inspection{}`; `follow_up_at`.
- quote_docs: new slots `staff_bus_permit`, `pan`, `aadhaar` (Aadhaar shown masked).
- product_master / settings: `doc_rules` per product (required / optional slots), upload size limit.
- issuance_requests: `status_detail` (15 statuses), `delay{reason, remarks, team, user, expected, next_follow_up}`, `payments[]` (mode, amount, cheque no/date/bank, proof, posted_policy_id).
- workflow settings: reminder + escalation intervals.

## 4. Phases (one at a time, screenshots + tests after each)
1. Quick Quote form fields + product-wise configurable document rules + new slots + file-signature check.
2. Backoffice QR bucket status cards + 3-panel detail with inline viewer.
3. Per-insurer quote status, approval + reminders, per-insurer inspection with waiver evidence.
4. Selection limited to approved quotes, customer details + KYC enforcement before issuance.
5. Payment → existing accounting posting at MIS creation (cash, cheque incl. partial balance, on-spot, partial).
6. Calculator direct issuance with payment + KYC (same PIR).
7. Issuance bucket statuses + delay management + customer timeline.
8. MIS auto-posting checks (commission / payable untouched) + dashboard.
9. Permissions / audit / regression.
