// Hand-written mirrors of backend Pydantic models (models/user.py, models/policy.py). Keep in sync.

export type Role = "admin" | "agent" | "backoffice" | "accounts";

export interface User {
  id: string;
  username: string;
  full_name: string;
  team_title?: string | null;
  reports_to_id?: string | null;
  manager_id?: string | null;
  role: Role;
  branch: string | null;
  email: string | null;
  mobile: string | null;
  assigned_agent_ids: string[];
  agent_group: string | null;
  broker_id: string | null;
  allowed_broker_ids: string[]; // backoffice: empty = all brokers
  portal_access: boolean; // backoffice: Insurer Portals & OTP
  can_partner_statements: boolean; // accounts: right given by Admin
  can_premium_recon: boolean; // accounts: right given by Admin
  active: boolean;
  must_change_password: boolean;
  created_at: string;
}

export interface ChangePasswordIn {
  current_password: string;
  new_password: string;
}

export interface UserCreate {
  full_name: string;
  role: "agent" | "backoffice" | "accounts";
  branch: string;
  email?: string | null;
  mobile?: string | null;
  assigned_agent_ids: string[];
  agent_group?: string | null;
  broker_id?: string | null;
  allowed_broker_ids?: string[];
  portal_access?: boolean;
  can_partner_statements?: boolean;
  can_premium_recon?: boolean;
}

export interface UserUpdate {
  team_title?: string | null;
  reports_to_id?: string | null;
  manager_id?: string | null;
  full_name?: string;
  branch?: string;
  email?: string | null;
  mobile?: string | null;
  assigned_agent_ids?: string[];
  agent_group?: string | null;
  broker_id?: string | null;
  allowed_broker_ids?: string[];
  portal_access?: boolean;
  active?: boolean;
  can_partner_statements?: boolean;
  can_premium_recon?: boolean;
}

export interface Credentials {
  user: User;
  username: string;
  temp_password: string;
}

export interface AgentOption {
  id: string;
  full_name: string;
  username: string;
  branch: string | null;
  broker_id: string | null;
  agent_group: string | null;
}

export type PolicyStatus = "uploaded" | "processing" | "extracted" | "failed" | "flagged" | "verified" | "duplicate";

export interface PolicyFields {
  policy_number: string | null;
  insurer: string | null;
  intermediary_name: string | null;
  lob: string | null;
  product_name: string | null;
  product_category: string | null;
  insured_name: string | null;
  mobile: string | null;
  email: string | null;
  issue_date: string | null;
  start_date: string | null;
  end_date: string | null;
  tp_end_date: string | null;
  sum_insured: number | null;
  net_premium: number | null;
  gst: number | null;
  gross_premium: number | null;
  cover_type: string | null;
  vehicle_class: string | null;
  vehicle_reg_no: string | null;
  rto: string | null;
  registration_date: string | null;
  make: string | null;
  model: string | null;
  mfg_year: string | null;
  fuel_type: string | null;
  tw_segment: string | null; // Two Wheeler only
  cc: number | null;
  seating_capacity: number | null;
  gvw: number | null;
  chassis_no: string | null;
  engine_no: string | null;
  idv: number | null;
  od_premium: number | null;
  addon_premium: number | null;
  tp_premium: number | null;
  ncb_percent: number | null;
  previous_insurer: string | null;
  previous_policy_number: string | null;
  business_type: string | null;
  vehicle_age_years: number | null;
  vehicle_age_bucket: string | null;
  plan_name: string | null;
  members_covered: string | null;
  deductible: number | null;
}

export interface HistoryEntry {
  at: string;
  by_name: string;
  by_role: string;
  action: string;
  note: string | null;
}

export type PaymentMode = "Cash" | "Online" | "Cheque" | "Partial Payment" | "Net of Commission";
export type BrokerPayMode = "Cash" | "Online" | "Cheque" | "Partial Payment" | "Pay Later";

export interface PaymentEntry {
  id: string;
  amount: number;
  reference: string | null;
  paid_on: string | null;
  recorded_by_name: string;
  settlement_id?: string | null;
  at: string;
}

export interface PaymentIn {
  amount: number;
  reference?: string | null;
  paid_on?: string | null;
}

export interface AgentOutstanding {
  agent_id: string;
  agent_name: string;
  agent_code: string;
  branch: string | null;
  policies: number;
  total_premium: number;
  paid: number;
  outstanding: number;
  excess: number; // On-Spot excess not yet adjusted (payable back to the partner)
  gross_outstanding: number; // before commission offsets
  commission_offset: number; // commission offset applied (still standing)
}

// mirrors backend/models/policy.py OnSpotLink, OnSpotLedger, OnSpotExcessRow
export interface OnSpotLink {
  policy_id: string;
  policy_number: string | null;
  amount: number;
}
export interface OnSpotLedger {
  net_payable: number;
  deposited: number;
  excess: number;
  excess_balance: number;
  outstanding: number;
  adjusted_from: OnSpotLink[];
  adjusted_to: OnSpotLink[];
  gross_premium: number | null;
  commission: number | null;
  last_paid_on: string | null;
  deposit_count: number;
  recon_status: OnSpotReconStatus;
}
export type OnSpotReconStatus = "FULLY SETTLED" | "PARTIALLY PAID" | "UNPAID" | "OVERPAID";
export interface OnSpotDepositIn {
  amount: number;
  reference?: string | null;
  paid_on?: string | null;
}
export interface OnSpotExcessRow {
  policy_id: string;
  policy_number: string | null;
  insured_name: string | null;
  agent_id: string;
  agent_name: string;
  agent_code: string;
  net_payable: number;
  deposited: number;
  excess: number;
  adjusted: number;
  excess_balance: number;
  adjusted_to: OnSpotLink[];
}

export interface Policy {
  id: string;
  file_name: string | null;
  file_mime: string | null;
  has_file: boolean;
  status: PolicyStatus;
  client_upload_id: string | null; // browser per-file id (retry-safe uploads)
  ocr_attempts: number;
  agent_id: string;
  agent_name: string;
  agent_code: string;
  branch: string | null;
  uploaded_by_id: string;
  uploaded_by_name: string;
  fields: PolicyFields;
  confidence: Record<string, number>;
  ocr_error: string | null;
  duplicate_reason: string | null;
  business_type_info: BusinessTypeInfo | null;
  duplicate_of_id: string | null;
  flag_reason: string | null;
  verified_by_name: string | null;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
  history: HistoryEntry[];
  payment_mode: PaymentMode | null;
  payments: PaymentEntry[];
  upload_payment?: UploadPayment | null; // partner payment typed at upload, held until the premium is known / approved
  broker_id: string | null;
  broker_name: string | null;
  policy_broker_id: string | null; // Broker Master link for the broker printed on the policy
  policy_broker_code: string | null;
  policy_broker_name: string | null; // canonical name
  policy_broker_review: boolean; // printed name only looks like a master broker → verify
  policy_broker_note: string | null;
  commission: CommissionResult | null; // admin only
  broker_payments: PaymentEntry[];
  broker_payment_mode: BrokerPayMode | null;
  upload_batch_id: string | null;
  broker_paid: number;
  broker_outstanding: number | null;
  commission_statement_no: string | null;
  commission_paid: boolean;
  commission_paid_date: string | null;
  commission_utr: string | null;
  onspot_reference: string | null;
  has_onspot_proof: boolean;
  onspot_status: OnSpotStatus | null;
  cheque?: ChequeInfo | null;
  cancellation?: { reason: string; at: string; by_name: string; note: string | null } | null;
  reinstatement?: Reinstatement | null;
  onspot_checked_by_name: string | null;
  onspot_checked_at: string | null;
  onspot_note: string | null;
  onspot_deposits: PaymentEntry[];
  onspot_ledger: OnSpotLedger | null;
  file_size: number | null;
  original_size: number | null;
  amount_paid: number | null; // computed by backend
  outstanding: number | null; // computed by backend
}

export interface PolicyUpdate {
  fields: PolicyFields;
  note?: string | null;
}

export interface GroupStat {
  label: string;
  count: number;
  premium: number;
}

export type DashView = "date" | "mtd" | "month" | "quarter";

export interface PeriodSpan {
  label: string;
  date_from: string | null;
  date_to: string | null;
  days: number;
}

export interface TrendPoint {
  key: string;
  label: string;
  policies: number | null; // null = date not reached yet
  net_premium: number | null;
  prev_label: string | null;
  prev_policies: number | null; // null = no matching date / period
  prev_net_premium: number | null;
}

export interface DashboardCompare {
  view: DashView;
  today: string;
  as_of: string;
  equal_length: boolean;
  period: PeriodSpan;
  compare: PeriodSpan | null;
  chart_period: PeriodSpan | null;
  chart_compare: PeriodSpan | null;
  current: Stats;
  previous: Stats | null;
  notes: string[];
  series: TrendPoint[];
}

export interface Stats {
  total: number;
  processing: number;
  extracted: number;
  flagged: number;
  verified: number;
  failed: number;
  gross_premium: number;
  net_premium: number;
  by_lob: GroupStat[];
  by_insurer: GroupStat[];
  by_product: GroupStat[];
  by_agent: GroupStat[];
  by_age: GroupStat[];
  outstanding: number;
}

export interface Meta {
  branches: string[];
  lobs: string[];
  age_buckets: string[];
  products?: string[]; // distinct product names on uploaded policies
  cover_types: string[];
  vehicle_classes: string[];
  payment_modes: string[];
  product_categories: string[];
  business_types: string[];
  insurers: string[]; // companies present in the MIS
}

export interface PolicyFilterState {
  status: string;
  lob: string;
  agent_id: string;
  q: string;
  date_from: string;
  date_to: string;
  product: string;
  business_type: string;
  payment_mode: string;
  broker_id: string; // broker id, "none" = not assigned
  policy_broker_id: string; // Broker Master id, "none" = not linked, "review" = to verify
  insurer: string; // insurance company (exact)
}

export interface UsageGroup {
  label: string;
  files: number;
  stored_bytes: number;
  original_bytes: number;
  ocr_runs: number;
  est_cost_inr: number;
}

export interface UsageMonth {
  month: string;
  ocr_runs: number;
  files: number;
  est_cost_inr: number;
}

export interface Usage {
  total_files: number;
  stored_bytes: number;
  original_bytes: number;
  avg_file_bytes: number;
  under_target_files: number;
  target_bytes: number;
  ocr_runs: number;
  ocr_success: number;
  ocr_failed: number;
  ocr_runs_this_month: number;
  est_cost_per_policy_inr: number;
  est_cost_total_inr: number;
  est_cost_this_month_inr: number;
  model_name: string;
  by_month: UsageMonth[];
  by_branch: UsageGroup[];
  by_agent: UsageGroup[];
}

export interface ReassignAgentIn {
  policy_ids: string[];
  agent_id: string;
}

export interface ReassignResult {
  updated: number;
  agent_name: string;
  agent_code: string;
}

export interface BulkBrokerIn {
  policy_ids: string[];
  broker_id: string | null;
}

export interface BrokerSetIn {
  broker_id: string | null;
}

export interface Broker {
  id: string;
  name: string;
  code: string | null;
  aliases: string[];
  active: boolean;
  created_at: string;
}

export interface BrokerIn {
  name: string;
  code?: string | null;
  aliases: string[];
  active: boolean;
}

export interface GroupMargin {
  insurer: string | null; // null = all other companies
  product_type: string | null; // null = all products
  product: string | null; // specific product inside the type, e.g. "PCV - Taxi"
  business_type: string | null; // New / Renewal / Rollover / Used; null = all
  valid_from: string | null; // policy risk-start date the margin applies from
  valid_to: string | null; // system-set when a newer line for the same company + product starts
  margin: number; // "On Net": points kept on Net / OD+TP % (and OD / TP when those are null)
  od_margin: number | null; // points kept on OD % (null = same as margin)
  tp_margin: number | null; // points kept on TP % (null = same as margin)
  flat_margin: number | null; // ₹ kept from a flat-amount receivable (null = flat passed through)
  ended: boolean; // stopped after valid_to
}

export interface GroupRuleLines {
  lines: GroupMargin[];
  rule_ids: string[];
  rule_names: string[];
  policy_ids: string[]; // policies frozen on these rules — recalculated after saving the auto grid
}

export interface MarginGridRow {
  insurer: string | null;
  product_type: string | null;
  product: string | null;
  business_type: string | null;
  margins: Record<string, number | null>;
  since: Record<string, string | null>;
  od_margin?: Record<string, number | null>;
  tp_margin?: Record<string, number | null>;
  flat_margin?: Record<string, number | null>;
}

export interface MarginGrid {
  groups: string[];
  rows: MarginGridRow[];
}

export interface MarginGridIn {
  rows: MarginGridRow[];
  valid_from: string | null;
  apply_to_past: boolean;
}

export interface MarginGridSaveResult {
  changed: number;
}

export interface GroupMarginsIn {
  margins: GroupMargin[];
}

export interface AgentGroup {
  id: string;
  name: string;
  margins: GroupMargin[];
  created_at: string;
}

export interface AgentGroupIn {
  name: string;
}

export type RuleKind = "receivable" | "payable";
export type NcbFilter = "any" | "with" | "without";
export type CoverFilter = "any" | "package" | "satp";

export interface CommissionRuleIn {
  kind: RuleKind;
  name: string;
  active: boolean;
  insurer: string | null;
  broker_ids: string[]; // brokers (any of these; empty = all partners)
  agent_group: string | null;
  agent_id: string | null;
  products: string[];
  rtos: string[];
  ncb: NcbFilter;
  cover: CoverFilter;
  gvw_min: number | null;
  gvw_max: number | null;
  cc_min: number | null;
  cc_max: number | null;
  vehicle_ages: string[];
  fuel_types: string[];
  tw_segments: string[]; // Two Wheeler segment; empty = all
  business_types: string[];
  seating_min: number | null;
  seating_max: number | null;
  makes: string[];
  model: string | null;
  valid_from: string | null;
  valid_to: string | null;
  apply_to_past?: boolean;
  terms?: string | null; // payable only: T&C for this Company + Broker + Product type + Product
  terms_all_agents?: boolean; // true = every partner with a rule of the same combination sees it
  od_percent: number | null;
  tp_percent: number | null;
  net_percent: number | null;
  odtp_percent: number | null;
  flat_amount: number | null;
}

export interface CommissionRule extends CommissionRuleIn {
  id: string;
  version_of: string | null;
  superseded_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CommissionResult {
  receivable: number | null;
  payable: number | null;
  margin: number | null;
  receivable_rule_id: string | null;
  receivable_rule_name: string | null;
  receivable_rate: string | null; // company % saved with the policy's snapshot
  payable_rule_id: string | null;
  payable_rule_name: string | null;
  payable_rate: string | null;
  held: boolean;
  hold_reason: string | null;
  declined: boolean; // insurer declines this RTO for the product → receivable & payable 0
  declined_reason: string | null;
  capped: boolean;
  note: string | null;
  locked_at: string | null; // commission frozen at verification (rule edits no longer change it)
  misses: RuleMiss[];
}

export interface RuleMiss {
  rule_id: string;
  rule_name: string;
  kind: RuleKind;
  reasons: string[];
}

export interface RtoState {
  code: string;
  name: string;
  rtos: string[];
}

export interface CommissionMasters {
  insurers: string[];
  product_types: Record<string, string[]>;
  makes: Record<string, string[]>;
  rto_states: RtoState[];
  age_bands: string[];
  fuel_types: string[];
  cv_fuel_types: string[];
  rto_zones: RtoZone[];
  fuel_by_type: Record<string, string[]>;
  tw_segments: string[];
  business_types: string[];
  models: Record<string, string[]>;
}

export interface CompanyZoneIn {
  insurer: string | null; // null = RTO group for all companies
  name: string;
  rtos: string[];
}

export interface CompanyZone extends CompanyZoneIn {
  id: string;
  created_at: string;
  synced_rtos?: string[] | null;
}

export interface VehicleModelIn {
  make: string;
  model: string;
}

export interface GridRowError {
  row: number;
  sheet: string | null;
  error: string;
}

export interface GridRowPreview {
  row: number;
  sheet: string | null; // product sheet of the Excel
  action: "create" | "update" | "unchanged" | "error";
  kind: string | null;
  name: string | null;
  insurer: string | null;
  changes: string[];
  effective_from: string | null;
  error: string | null;
}

export interface GridUploadResult {
  preview: boolean;
  created: number;
  updated: number;
  unchanged: number;
  errors: GridRowError[];
  rows: GridRowPreview[];
  learned_insurer?: string | null; // AI upload only: company whose saved layout was updated
  learned_accuracy?: number | null; // AI upload only: % of cells not corrected
}

export interface CompareRates {
  od_percent: number | null;
  tp_percent: number | null;
  net_percent: number | null;
  odtp_percent: number | null;
  flat_amount: number | null;
}

export interface ComparePayable {
  label: string;
  source: "rule" | "group_margin";
  rule_name: string | null;
  rates: CompareRates;
  margin: CompareRates;
  low_margin: boolean;
}

export interface CommissionSettings {
  min_margin: number;
}

export interface BulkPayableIn {
  agent_group: string;
  margin: number;
  insurer: string | null;
  rule_ids: string[] | null;
  preview: boolean;
}

export interface BulkPayableRow {
  rule_id: string;
  insurer: string | null;
  product: string;
  receivable_name: string;
  receivable: CompareRates;
  payable: CompareRates;
  status: "ready" | "created" | "skipped" | "error";
  note: string | null;
}

export interface BulkPayableResult {
  preview: boolean;
  created: number;
  rows: BulkPayableRow[];
}

export interface CompareRow {
  rule_id: string;
  insurer: string | null;
  product: string;
  broker: string | null;
  rule_name: string;
  conditions: string[];
  valid_from: string | null;
  rates: CompareRates;
  payables: ComparePayable[];
}

export interface RtoZone {
  name: string;
  rtos: string[];
}

export interface GroupMembersIn {
  agent_ids: string[];
}

export type PeriodType = "daily" | "weekly" | "monthly" | "custom";

export interface StatementLine {
  policy_id: string;
  policy_number: string | null;
  reg_no: string | null;
  insured_name: string | null;
  insurer: string | null;
  product: string | null;
  start_date: string | null;
  net_premium: number | null;
  payable: number;
  rule_name: string | null;
  commission_rate: string | null;
}

export interface OutstandingLine {
  policy_id: string;
  policy_number: string | null;
  reg_no: string | null;
  insured_name: string | null;
  payment_mode: string | null;
  gross_premium: number | null;
  outstanding: number;
  deducted: number;
}

export interface NotIncludedLine {
  policy_id: string;
  policy_number: string | null;
  reg_no: string | null;
  insured_name: string | null;
  insurer: string | null;
  product: string | null;
  payment_mode: string | null;
  reason: string;
}

export interface OnSpotLine {
  policy_id: string;
  policy_number: string | null;
  reg_no: string | null;
  insured_name: string | null;
  insurer: string | null;
  gross_premium: number | null;
  commission_kept: number | null;
  remarks: string; // always "On spot paid"
  excess_received: number;
  excess_balance: number;
  excess_note: string | null; // "Excess payment received"
}

export interface BusinessTypeInfo {
  status: "classified" | "review_required" | "manual";
  reason: string;
  source: "rule" | "printed" | "manual";
  at: string | null;
  inputs: Record<string, unknown>;
}
export interface ReclassifyRow {
  policy_id: string;
  policy_number: string | null;
  insured_name: string | null;
  agent_name: string | null;
  current: string | null;
  proposed: string | null; // null = review required
  reason: string;
  commission_saved: boolean;
  on_statement: string | null;
}
export interface ReclassifyPreview {
  rows: ReclassifyRow[];
  scanned: number;
  total_changes: number;
}
export interface ReclassifyApplyIn {
  policy_ids: string[];
  reason: string;
}
export interface ReclassifyResult {
  updated: number;
  skipped: number;
}

export interface CommissionStatement {
  id: string;
  number: string;
  agent_id: string;
  agent_name: string;
  agent_code: string;
  branch: string | null;
  period_type: PeriodType;
  from_date: string;
  to_date: string;
  lines: StatementLine[];
  outstanding_lines: OutstandingLine[];
  not_included: NotIncludedLine[]; // partner policies of the period left out of section A, with the reason
  onspot_lines: OnSpotLine[];
  onspot_excess_payable: number;
  total_payable: number;
  total_outstanding: number;
  outstanding_deducted: number;
  outstanding_balance: number;
  net_payable: number;
  status: StatementStatus;
  approval_log: StatementAudit[];
  approved_by_name: string | null;
  approved_at: string | null;
  paid_date: string | null;
  utr: string | null;
  paid_by_name: string | null;
  created_by_name: string;
  created_at: string;
}

export interface StatementGenerateIn {
  agent_id: string;
  period_type: PeriodType;
  ref_date?: string | null;
  from_date?: string | null;
  to_date?: string | null;
}

export interface StatementPaidIn {
  paid_date: string;
  utr: string;
}

export type ReconKind = "agent" | "broker";
export type SettleMode = "Cash" | "Online" | "Cheque" | "NEFT/RTGS" | "UPI" | "Adjustment" | "On-account" | "Paid at upload";

export type PaidTo = "Broker" | "Insurance Company";

export interface Allocation {
  policy_id: string;
  policy_number: string | null;
  reg_no: string | null;
  amount: number;
}

export interface AllocationIn {
  policy_id: string;
  amount: number;
}

export interface Settlement {
  id: string;
  kind: ReconKind;
  party_id: string;
  party_name: string;
  amount: number;
  mode: SettleMode;
  reference: string | null;
  paid_to: PaidTo | null;
  paid_on: string;
  allocations: Allocation[];
  unallocated: number;
  reversed: boolean;
  reversed_by_name: string | null;
  reversed_at: string | null;
  created_by_name: string;
  created_at: string;
  note?: string | null; // e.g. excess adjusted from policy …
  balance_after?: number | null; // partner outstanding right after this payment
}

export interface SettlementIn {
  kind: ReconKind;
  party_id: string;
  amount: number;
  mode: SettleMode;
  reference: string | null;
  paid_to: PaidTo | null;
  paid_on: string;
  allocations: AllocationIn[];
}

export interface ReconParty {
  party_id: string;
  party_name: string;
  policies: number;
  premium: number;
  paid: number;
  outstanding: number;
  outstanding_policies: number;
  on_account: number;
}

export interface ReconPolicy {
  policy_id: string;
  policy_number: string | null;
  reg_no: string | null;
  insured_name: string | null;
  insurer: string | null;
  uploaded_on: string | null;
  premium: number;
  paid: number;
  outstanding: number;
}

export interface PartyStatementRow {
  policy_id: string;
  customer_name: string | null;
  policy_number: string | null;
  reg_no: string | null;
  rto: string | null;
  insurer: string | null;
  product: string | null;
  uploaded_on: string;
  gross_premium: number;
  od_premium: number | null;
  tp_premium: number | null;
  net_premium: number | null;
  commission_percent: number | null;
  commission: number;
  paid_by: string;
  premium_paid: number;
  pending_premium: number;
  partial: boolean;
  partial_label: string | null;
  payment_details: string | null;
}

export interface PartyStatement {
  kind: ReconKind;
  party_id: string;
  party_name: string;
  date_from: string | null;
  date_to: string | null;
  rows: PartyStatementRow[];
  total_premium: number;
  total_commission: number;
  cash_pending: number;
  partial_pending: number;
  net: number;
  net_label: string;
}

export interface UploadBatchIn {
  policy_ids: string[];
  agent_amount: number | null;
  agent_reference: string | null;
  broker_amount: number | null;
  broker_reference: string | null;
}

export interface UploadBatchPayment {
  id: string;
  kind: ReconKind;
  party_id: string;
  policy_ids: string[];
  amount: number;
  reference: string | null;
  paid_on: string;
  created_by_name: string;
  status: "pending" | "allocating" | "allocated";
  settlement_id: string | null;
  created_at: string;
}

export interface Portal {
  id: string;
  insurer: string;
  url: string;
  username: string;
  has_password: boolean;
  otp_filters: string[];
  notes: string | null;
  active: boolean;
  all_agents: boolean;
  agent_ids: string[];
  mailbox_host: string | null;
  mailbox_port: number;
  mailbox_email: string | null;
  has_mailbox_password: boolean;
  updated_at: string;
}

export interface PortalIn {
  insurer: string;
  url: string;
  username: string;
  password: string | null;
  otp_filters: string[];
  notes: string | null;
  active: boolean;
  all_agents: boolean;
  agent_ids: string[];
  mailbox_host: string | null;
  mailbox_port: number;
  mailbox_email: string | null;
  mailbox_password: string | null;
}

export interface PortalSecret {
  password: string;
}

export interface PortalView {
  id: string;
  portal_id: string;
  insurer: string;
  user_name: string;
  user_role: string;
  at: string;
}

export interface MailboxSettings {
  host: string;
  port: number;
  email: string;
  has_password: boolean;
  configured: boolean;
}

export interface MailboxIn {
  host: string;
  port: number;
  email: string;
  password: string | null;
}

export interface MailboxTest {
  ok: boolean;
  message: string;
}

export interface OtpMessage {
  uid: string;
  portal_id: string | null;
  insurer: string | null;
  sender: string;
  subject: string;
  received_at: string;
  otp: string | null;
  snippet: string;
  expires_at: string | null;
}

export interface OtpClaim {
  id: string;
  portal_id: string;
  insurer: string;
  user_id: string;
  user_name: string;
  at: string;
  expires_at: string;
}

export interface OtpRequestIn {
  portal_id: string;
}

export interface OtpError {
  insurers: string[];
  message: string;
}

export interface OtpFeed {
  messages: OtpMessage[];
  errors: OtpError[];
  waiting: OtpClaim[];
  others_waiting: string[];
}

export interface AgentRate {
  hold_from: string | null; // rate stops on this date (commission hold)
  id: string;
  name: string;
  insurer: string | null;
  products: string[];
  rtos: string[];
  ncb: NcbFilter;
  cover: CoverFilter;
  gvw_min: number | null;
  gvw_max: number | null;
  cc_min: number | null;
  cc_max: number | null;
  vehicle_ages: string[];
  fuel_types: string[];
  tw_segments: string[]; // Two Wheeler segment; empty = all
  business_types: string[];
  seating_min: number | null;
  seating_max: number | null;
  makes: string[];
  model: string | null;
  valid_from: string | null;
  valid_to: string | null;
  od_percent: number | null;
  tp_percent: number | null;
  net_percent: number | null;
  odtp_percent: number | null;
  flat_amount: number | null;
  personal: boolean;
  group_rate: boolean;
  upcoming: boolean;
  terms: string[]; // T&C to show on this rate (empty = show nothing)
  declined_rtos: string[]; // Declined RTOs master codes for this company + product
  exclude_makes?: string[];
  exclude_rtos?: string[];
  exclude_new_makes?: string[];
  hazardous_less?: number | null;
}

export interface AgentRateCard {
  agent_name: string | null;
  agent_code: string | null;
  agent_group: string | null;
  as_of: string;
  rates: AgentRate[];
}

export interface RecompressResult {
  checked: number;
  compressed: number;
  saved_bytes: number;
  remaining: number;
}

export interface InsurerIn {
  name: string;
  keywords: string[];
  active: boolean;
}

export interface Insurer extends InsurerIn {
  id: string;
  builtin: boolean;
  created_at: string;
}

export interface DeclinedRtoIn {
  insurer: string;
  product_type: string | null; // null = every product
  products: string[]; // empty = every product of the type
  rtos: string[]; // e.g. TN29
  makes: string[]; // declined makes
  models: string[]; // declined models (word inside the policy's model)
  cc_min: number | null;
  cc_max: number | null;
  gvw_min: number | null; // kg
  gvw_max: number | null;
  note: string | null;
}

/** A "Declined / Excluded" row the AI found in a grid file. */
export interface AiDeclinedRow {
  insurer: string | null;
  ptype: string | null;
  products: string | null; // comma separated
  rtos: string | null;
  makes: string | null;
  models: string | null;
  cc_min: number | null;
  cc_max: number | null;
  gvw_min: number | null; // kg
  gvw_max: number | null;
  note: string | null;
}

export interface DeclinedRto extends DeclinedRtoIn {
  id: string;
  created_by_name: string;
  created_at: string;
}

export interface InsurerDupEntry {
  id: string;
  name: string;
  builtin: boolean;
  keywords: string[];
  policies: number;
  rules: number;
}

export interface InsurerDupGroup {
  key: string;
  canonical_id: string; // suggested entry to keep
  entries: InsurerDupEntry[];
  policy_names: string[]; // every spelling on policies — all relinked to the kept name
  canonical_name: string; // kept name: the most complete spelling
}

export interface InsurerMergeIn {
  groups: { key?: string; canonical_id: string; canonical_name?: string; merge_ids: string[] }[];
}

export interface InsurerMergeResult {
  merged: number;
  policies_relinked: number;
  rules_relinked: number;
}

export type OnSpotStatus = "pending" | "confirmed" | "not_received";

export interface OnSpotCheckIn {
  status: OnSpotStatus;
  note?: string | null;
}

export interface OnSpotRow {
  policy_id: string;
  policy_number: string | null;
  insured_name: string | null;
  reg_no: string | null;
  insurer: string | null;
  agent_name: string;
  agent_code: string;
  gross_premium: number | null;
  commission: number | null;
  expected_amount: number | null;
  deposited: number | null;
  outstanding: number | null;
  excess: number | null;
  recon_status: OnSpotReconStatus | null;
  last_paid_on: string | null;
  reference: string | null;
  has_proof: boolean;
  status: OnSpotStatus;
  checked_by_name: string | null;
  checked_at: string | null;
  note: string | null;
  uploaded_at: string;
}

export interface CommissionHoldIn {
  insurer: string | null;
  product_type: string | null;
  product: string | null;
  agent_ids: string[];
  agent_groups: string[];
  broker_ids: string[]; // brokers (empty = all partners)
  hold_from: string;
  reason: string | null;
}

export interface CommissionHold extends CommissionHoldIn {
  id: string;
  released_on: string | null;
  created_by_name: string | null;
  released_by_name: string | null;
  created_at: string;
}

export interface HoldReleaseIn {
  released_on: string | null;
}

export interface AgentHoldNotice {
  id: string;
  insurer: string | null;
  product: string;
  hold_from: string;
  released_on: string | null;
  reason: string | null;
  upcoming: boolean;
}

// ---------- rule tools: copy rules · rate matrix (mirror models/commission.py) ----------
export type RateKey = "od_percent" | "tp_percent" | "net_percent" | "odtp_percent" | "flat_amount";

export type RuleRates = Partial<Record<RateKey, number | null>>;

export interface RuleCopyIn {
  rule_ids: string[];
  insurer: string | null; // null = keep
  broker_ids: string[] | null; // null = keep, [] = all partners
  valid_from: string | null;
  valid_to: string | null;
  rates: Record<string, RuleRates>;
  agent_id?: string | null; // payable only: copy to this one agent
  on_conflict?: "keep" | "overwrite"; // target already has rules for the company + product (default keep)
  preview: boolean;
}

export interface RuleToolRow {
  key: string;
  name: string;
  action: "create" | "update" | "unchanged" | "error";
  error: string | null;
  rule_id: string | null;
  conflicts: string[]; // copy to a target: its existing rules for the same company + product
}

export interface RuleToolResult {
  preview: boolean;
  created: number;
  updated: number;
  unchanged: number;
  errors: number;
  rows: RuleToolRow[];
}

export interface ReopenRulesIn {
  rule_ids: string[];
  preview: boolean;
}

export interface MatrixColumn {
  label: string;
  rtos: string[];
  gvw_min: number | null;
  gvw_max: number | null;
}

export interface MatrixCell {
  age: string | null;
  col: number;
  value: number | null;
}

export interface RateMatrixIn {
  kind: RuleKind;
  insurer: string;
  broker_ids: string[];
  products: string[];
  agent_group: string | null;
  agent_id: string | null;
  component: RateKey;
  columns: MatrixColumn[];
  cells: MatrixCell[];
  valid_from: string | null;
  preview: boolean;
}

// ---------- AI grid reading (mirror models/commission.py) ----------
export interface AiGridRow {
  kind: string | null;
  name: string | null;
  insurer: string | null;
  broker: string | null;
  agent_group: string | null;
  agent_code: string | null;
  ptype: string | null;
  products: string | null;
  makes: string | null;
  model: string | null;
  rtos: string | null;
  vehicle_ages: string | null;
  fuel_types: string | null;
  tw_segments: string | null;
  business_types: string | null;
  ncb: string | null;
  cover: string | null;
  gvw_min: number | null;
  gvw_max: number | null;
  cc_min: number | null;
  cc_max: number | null;
  seating_min: number | null;
  seating_max: number | null;
  od_percent: number | null;
  tp_percent: number | null;
  net_percent: number | null;
  odtp_percent: number | null;
  flat_amount: number | null;
  valid_from: string | null;
  valid_to: string | null;
  needs_review: boolean;
  review_note: string | null;
  remarks?: string | null; // UW remark printed on the row — validation only, never saved
}

export interface AiGridRead {
  file_name: string;
  rows: AiGridRow[];
  note: string | null;
  template_insurer: string | null; // saved layout used for this read
  template_uses: number;
  today: string; // server date — rows ending before it are flagged
  declined: AiDeclinedRow[]; // "Declined / Excluded" tables found in the file
  merged: AiGridMerge[]; // rows collapsed into one rule (identical %, only RTO / CC / GVW differ)
}

export interface AiGridMerge {
  row_index: number; // position of the merged row in AiGridRead.rows
  row: AiGridRow;
  sources: AiGridRow[]; // the AI rows it replaces
  dims: ("RTO" | "CC" | "GVW")[]; // became "All"
  reason: string;
}

export interface AiGridApplyIn {
  rows: AiGridRow[];
  preview: boolean;
  valid_from: string | null;
  valid_to: string | null;
  original_rows: AiGridRow[]; // AI's reading of the same rows → corrections are learned
  template_insurer: string | null;
  file_name: string | null;
  used_layout: boolean;
}

// ---------- saved AI grid layouts (mirror models/commission.py GridTemplate) ----------
export interface GridCorrection {
  field: string;
  ai_value: string;
  approved_value: string;
  count: number;
}
export interface GridUploadStat {
  at: string;
  file: string | null;
  rows: number;
  cells_checked: number;
  cells_corrected: number;
  rows_corrected: number;
  accuracy: number; // % of cells the admin did not have to correct
  used_layout: boolean;
}
export interface GridTemplate {
  id: string;
  insurer: string;
  kind: string;
  notes: string;
  corrections: GridCorrection[];
  examples: AiGridRow[];
  uploads: GridUploadStat[]; // newest last
  uses: number;
  last_file: string | null;
  updated_at: string;
  updated_by: string | null;
}
export interface GridTemplateIn {
  notes: string;
}

// ---------- agent-wise payables ----------
export interface AgentPayableRow {
  receivable_id: string;
  insurer: string | null;
  product: string;
  products: string[]; // receivable's products (empty = all products)
  broker: string | null;
  receivable_name: string;
  conditions: string[];
  receivable: CompareRates;
  payable: CompareRates | null; // null = missing
  source: "agent_rule" | "group_margin" | "group_rule" | "common_rule" | "missing";
  source_label: string;
  agent_rule_id: string | null;
}

export interface AgentPayablesView {
  agent_id: string;
  agent_label: string;
  agent_group: string | null;
  rows: AgentPayableRow[];
}

export interface AgentPayablesIn {
  agent_id: string;
  rows: { receivable_id: string; rates: RuleRates }[];
  valid_from: string | null;
  valid_to: string | null; // blank = open-ended
  preview: boolean;
}

// ---------- commission snapshot recalculation + audit, missing payables (mirror models/recalc.py) ----------
export interface CommissionValues {
  receivable: number | null;
  payable: number | null;
  margin: number | null;
  receivable_rule_name: string | null;
  receivable_rate: string | null;
  payable_rule_name: string | null;
  payable_rate: string | null;
}
export interface RecalcPreviewIn {
  policy_ids: string[];
  rule_id?: string | null; // limit to one grid rule's full scope (server re-validates every policy)
}
export interface RecalcScope {
  rule_id: string;
  rule_name: string | null;
  kind: string;
  insurer: string | null;
  brokers: string[];
  partner: string | null;
  products: string[];
  valid_from: string | null;
  valid_to: string | null;
  rate: string | null;
}
export interface ExcludedReason {
  reason: string;
  count: number;
}
export interface RecalcApplyIn extends RecalcPreviewIn {
  reason: string;
}
export interface RecalcRow {
  policy_id: string;
  policy_number: string | null;
  customer_name: string | null;
  agent_name: string | null;
  status: string;
  before: CommissionValues;
  after: CommissionValues;
  changed: boolean;
  blocked: string | null;
}
export interface RecalcPreview {
  rows: RecalcRow[];
  eligible: number;
  changed: number;
  blocked: number;
  scope: RecalcScope | null;
  excluded: number;
  excluded_reasons: ExcludedReason[];
}
export interface RecalcResult extends RecalcPreview {
  batch_id: string;
  updated: number;
}
export interface CommissionAudit {
  id: string;
  batch_id: string | null;
  policy_id: string;
  policy_number: string | null;
  action: "admin_recalculate" | "policy_corrected";
  reason: string | null;
  by_id: string | null;
  by_name: string;
  by_role: string;
  at: string;
  before: CommissionValues;
  after: CommissionValues;
}
export interface MissingPayableAgent {
  agent_id: string;
  agent_label: string;
  missing_count: number;
  receivables: string[];
}
export interface MissingPayables {
  rule_count: number;
  since: string | null;
  agents: MissingPayableAgent[];
}

// ---------- delete grid rules by date (mirror routers/rule_purge.py) ----------
export interface PurgeIn {
  date_from: string;
  date_to: string;
  kinds: RuleKind[];
}
export interface PurgeApplyIn extends PurgeIn {
  confirm_count: number;
}
export interface PurgeRuleRow {
  id: string;
  kind: string;
  name: string;
  insurer: string | null;
  created_at: string;
  updated_at: string;
}
export interface PurgePreview {
  count: number;
  receivable: number;
  payable: number;
  policies_snapshotted: number;
  rules: PurgeRuleRow[];
}
export interface PurgeResult {
  deleted: number;
  receivable: number;
  payable: number;
}

// ---------- statement approval (mirror models/statement.py) ----------
export type StatementStatus = "pending_approval" | "approved" | "rejected" | "paid";
export interface StatementAudit {
  action: "generated" | "approved" | "rejected" | "paid";
  by_id: string | null;
  by_name: string;
  by_role: string;
  at: string;
  note: string | null;
}
export interface StatementDecisionIn {
  note: string | null;
}
export interface StatementRejectIn {
  note: string;
}

// ---------- date-range rule revision → explicit recalculation (mirror models/recalc.py RangePolicies) ----------
export interface RangePolicies {
  rule_id: string;
  valid_from: string | null;
  valid_to: string | null;
  count: number;
  policy_ids: string[];
  scope: RecalcScope | null;
  excluded: number;
  excluded_reasons: ExcludedReason[];
}

// ---------- undo delete (mirror routers/rule_purge.py) ----------
export interface PurgeBatch {
  id: string;
  by_name: string;
  at: string;
  date_from: string;
  date_to: string;
  kinds: string[];
  count: number;
  restored: boolean;
  restored_by_name: string | null;
  restored_at: string | null;
}
export interface RestoreResult {
  restored: number;
  skipped: number;
}

// ---------- margin presets (mirror routers/margin_presets.py) ----------
export interface ProductMargin {
  product: string;
  minus_percent: number | null;
  minus_flat: number | null;
}
export interface MarginPresetIn {
  name: string;
  minus_percent: number | null; // default for products without their own line
  minus_flat: number | null;
  agent_group: string | null;
  by_product: ProductMargin[]; // per-product overrides
}
export interface MarginPreset extends MarginPresetIn {
  id: string;
  created_by_name: string;
  created_at: string;
}

// ---------- payable duplicate clean-up (mirrors backend/models/payable_dups.py) ----------
export interface PayableDupIn {
  agent: string;
  insurer: string;
  delete: boolean;
}

export interface PayableDupRule {
  id: string;
  name: string;
  insurer: string | null;
  products: string[];
  valid_from: string | null;
  valid_to: string | null;
  rate: string | null;
  updated_at: string | null;
  keep: boolean;
}

export interface PayableDupReport {
  agent_label: string;
  insurer: string;
  total: number;
  rule_ids: string[];
  unique_rules: number;
  groups: { rules: PayableDupRule[] }[];
  to_delete: number;
  deleted: number;
}

// ---------- partner payments (mirrors backend/models/recon.py PartnerPaymentIn, UploadPaymentAction; models/policy.py UploadPayment) ----------
export type PartnerPayMode = "Cash" | "Online" | "Cheque" | "NEFT/RTGS" | "UPI";

export interface PartnerPaymentIn {
  agent_id: string;
  amount: number;
  mode: PartnerPayMode;
  reference: string | null;
  paid_on: string;
}

export interface UploadPayment {
  amount: number;
  reference: string | null;
  paid_on: string;
  recorded_by_name: string;
  status: "waiting" | "needs_approval";
  gross: number | null;
}

export interface UploadPaymentAction {
  action: "approve" | "correct" | "discard";
  amount?: number | null;
}

// ---------- Product Master remap (mirrors backend/routers/product_remap.py) ----------
export interface ProductRemapRow {
  id: string;
  policy_number: string | null;
  insurer: string | null;
  raw_product: string | null; // product text as printed on the document
  current: string | null;
  suggested: string | null; // null = no product name on the document to map from
  new_product: boolean; // created in the Product Master on apply
  product_type: string | null;
  lob: string | null;
}

export interface ProductMasterRow {
  id: string | null; // null = built-in commission product (read-only)
  name: string;
  product_type: string;
  active: boolean;
  builtin: boolean;
  source: "builtin" | "auto" | "admin" | string;
  aliases: number;
  policies: number;
  created_by: string | null;
}
export interface ProductMasterList { rows: ProductMasterRow[]; types: string[] }
export interface ProductIn { name: string; product_type: string }
export interface ProductPatch { name?: string | null; product_type?: string | null; active?: boolean | null }
export interface ProductMergeIn { target: string }
export interface ProductMergeOut { moved: number }
export interface DuplicatePair { a: ProductMasterRow; b: ProductMasterRow; score: number }
export interface DismissIn { a: string; b: string }

export interface ProductRemapResult {
  updated: number;
}

export interface PolicyPage {
  items: Policy[];
  total: number; // every policy matching the filters
  total_premium: number; // sum of gross premium over every match
  page: number;
  page_size: number; // 0 = All
  pages: number;
}

export interface ExportInfo {
  total: number; // policies matching the filters
  cap: number; // rows per export file
  parts: number; // files needed (?part=N)
}

export interface PolicyBroker {
  id: string;
  code: string; // BRK0001
  name: string; // canonical
  aliases: string[];
  policy_count: number;
  created_at: string;
}

export interface PolicyBrokerIn {
  name: string;
  aliases: string[];
}

export interface BrokerMapText {
  text: string; // as printed (never changed)
  count: number;
}

export interface BrokerMapCandidate {
  broker_id: string | null; // master record, null = another unlinked spelling
  code: string | null;
  name: string;
  reason: string;
}

export interface BrokerMapProposal {
  key: string;
  texts: BrokerMapText[];
  policy_count: number;
  suggested_name: string;
  status: "match" | "new" | "uncertain";
  broker_id: string | null;
  broker_code: string | null;
  broker_name: string | null;
  candidates: BrokerMapCandidate[];
  branch: string | null;
}

export interface BrokerMapItem {
  key: string;
  texts: string[];
  action: "link" | "create" | "flag" | "skip"; // flag = leave unlinked, mark policies "verify"
  broker_id?: string | null;
  name?: string | null;
  note?: string | null;
}

export interface BrokerMapApplyIn {
  items: BrokerMapItem[];
}

export interface BrokerMapResult {
  created: number;
  linked_groups: number;
  policies_linked: number;
  flagged: number;
  skipped: number;
}

export interface RematchRow {
  text: string; // as printed (unchanged)
  cleaned: string; // compared after stripping PVT LTD, - HO, _16 …
  count: number;
  broker_id: string;
  code: string;
  name: string;
  via: string; // master name / alias matched
}

export interface RematchApplyIn {
  texts: string[];
}

export interface MergeRuleRef {
  id: string;
  name: string | null;
  products: string[];
  vehicle_ages: string[];
  business_types: string[];
}

export interface MergeGroup {
  kind: RuleKind;
  insurer: string | null;
  products: string[];
  scope: string;
  conditions: string;
  rate: string;
  rules: MergeRuleRef[];
  merged_rule: string; // resulting rule in words (preview)
  also_covers: string[]; // product · age combinations the merged rule newly covers
  safe: boolean; // dry run: no policy's commission changes
  changed_policies: number;
  reason: string;
}

export interface MergeIn {
  rule_ids: string[];
}

export interface MergeResult {
  merged_rule_id: string;
  deleted: number;
}

export interface MergeLogEntry {
  id: string;
  kind: RuleKind;
  at: string;
  by: string;
  merged_rule_id: string;
  merged_name: string | null;
  insurer: string | null;
  products: string[];
  rate: string;
  originals: MergeRuleRef[];
  undone_at: string | null; // set once undone
  undone_by: string | null;
}

export interface MergeAllResult {
  merged_groups: number;
  deleted: number;
  skipped: number;
}

// ---------- Motor Insurance Calculator (mirrors backend/models/calculator.py) ----------
export type CalcProduct = "Two Wheeler" | "Private Car" | "PCV" | "GCV" | "Misc D";
export type CalcPolicyType = "Package" | "SAOD" | "SATP";
export type Availability = "available" | "not_available" | "unknown";
export type CalcQuoteStatus = "ok" | "declined" | "incomplete" | "ineligible" | "restricted";
export type MasterKind = "od_rates" | "tp_rates" | "od_discounts" | "addon_rates" | "addon_bundles" | "rto_declines" | "make_models" | "eligibility" | "pa_owner_rates" | "unnamed_pa_rates" | "tppd_discounts" | "gvw_loadings" | "pcv_capacity_loadings" | "rto_zones" | "gcv_insurer_rules";
export interface BulkRateError {
  sheet: string;
  row: number;
  column?: string | null;
  error: string;
}
export interface BulkRateAccepted {
  sheet: string;
  row: number;
  summary: string;
  note?: string | null;
}
export interface BulkRateResult {
  committed: boolean;
  imported: Record<string, number>;
  accepted: BulkRateAccepted[];
  errors: BulkRateError[];
}
export interface VehicleDetails {
  product_type: CalcProduct;
  vehicle_status?: "New" | "Registered" | null; // New: RTO Code required · Registered: Reg. No. or RTO Code
  ex_showroom?: number | null;
  product_code?: string | null;
  policy_type: CalcPolicyType;
  customer_type: "Individual" | "Corporate";
  customer_name: string;
  mobile?: string | null;
  email?: string | null;
  address?: string | null;
  reg_no?: string | null;
  rto_code?: string | null;
  rto_location?: string | null;
  zone?: "A" | "B" | "C" | null;
  make?: string | null;
  model?: string | null;
  variant?: string | null;
  fuel?: string | null;
  electric: boolean;
  cc?: number | null;
  seating?: number | null;
  gvw?: number | null;
  gvw_actual?: number | null;  // GCV: actual GVW (kg) from RC — insurer-specific GCV rule matching
  gcv_class?: "LCV" | "MCV" | "HCV" | null;
  hazardous?: boolean | null;
  pcv_kind: "Taxi" | "Bus" | "School Bus" | "3W";
  gcv_carrier: "Public" | "Private";
  manufacture_year?: number | null;
  idv?: number | null;
  previous_ncb: number;
  claim_last_year: boolean;
  name_transfer?: boolean;
  registration_date?: string | null;
  misc_class?: "Tractor" | "Other Than Tractor" | null;
  engine_no?: string | null;
  chassis_no?: string | null;
  existing_tp_insurer?: string | null;
  existing_tp_expiry?: string | null;
  policy_start?: string | null;
  previous_policy_expiry?: string | null;
  policy_expired?: boolean | null;
  expired_over_90?: boolean | null;  // asked when policy_expired is Yes  // Yes/No on the form (replaces the expiry / start dates)
  cng_kit?: boolean;
  kit_type?: "Internal" | "External" | null;
  kit_idv?: number | null;
}
export type AddonBasis = "percent" | "flat";
export interface AddonPriceLine {
  basis: AddonBasis;
  portal_premium?: number | null;
  rate_percent?: number | null;
  source?: "manual" | "memory";
  memory_id?: string | null;
  saved_at?: string | null;
  saved_by_name?: string | null;
  saved?: boolean;
}
export interface AddonPricing {
  portal_idv?: number | null;
  calc_idv?: number | null;
  lines: Record<string, AddonPriceLine>;
}
export interface AddonCond {
  product_type: string;
  product_code?: string | null;
  make?: string | null;
  model?: string | null;
  fuel?: string | null;
  age_band?: string | null;
  zone?: string | null;
  rto_code?: string | null;
  rto_base?: string | null;
}
export interface AddonHoldLine {
  cover: string;
  basis: AddonBasis;
  portal_premium: number;
  rate_percent?: number | null;
}
export interface AddonHoldIn {
  insurer: string;
  cond: AddonCond;
  portal_idv?: number | null;
  lines: AddonHoldLine[];
  quote_id?: string | null;
}
export interface AddonMemory extends AddonCond {
  id: string;
  insurer: string;
  cover: string;
  basis: AddonBasis;
  rate_percent: number | null;
  flat_amount: number | null;
  portal_idv: number | null;
  portal_premium: number;
  source: string;
  saved_by_name: string;
  saved_at: string;
  expires_on?: string | null;
}
export interface AddonMatchLine {
  cover: string;
  status: "matched" | "partial";
  memory: AddonMemory;
  differs: string[];
  rto_base?: string | null;
}
export interface AddonMatchOut {
  by_insurer: Record<string, AddonMatchLine[]>;
  rto_base: Record<string, string | null>;
}

export interface InsurerInputs {
  insurer: string;
  addon_pricing?: AddonPricing | null;
  od_discount_percent?: number | null;
  basic_od_override?: number | null;
  portal_final_premium?: number | null;
  customer_discount?: number | null;  // internal concession — Final Premium − this = Total Payable by Customer (never in rating)
  addon_premiums: Record<string, number>;
  addon_availability: Record<string, Availability>;
  selected_addons: string[];
  bundle_id?: string | null;
  pa_owner: boolean;
  pa_owner_si?: number | null;
  unnamed_pa: boolean;
  unnamed_pa_si: number;
  unnamed_pa_seats?: number | null;
  tppd_restricted: boolean;
  ll_paid_driver: boolean;
  imt23?: boolean;
  ll_employees?: number;
  override_decline: boolean;
  override_reason?: string | null;
}
export interface Breakdown {
  base_od: number; gvw_loading: number; capacity_loading: number; kit_od: number; kit_tp: number;
  basic_od: number; od_discount: number; ncb: number; net_od: number; tp: number; tppd_discount: number; pa_owner: number; unnamed_pa: number;
  paid_driver: number; ll_employees: number; imt23: number; addons: number; addon_lines: Record<string, number>; gst_od: number; gst_tp: number; gst: number; final_premium: number;
}
export interface InsurerQuote {
  insurer: string;
  inputs: InsurerInputs;
  status: CalcQuoteStatus;
  reasons: string[];
  breakdown: Breakdown;
  availability: Record<string, Availability>;
  applied: Record<string, unknown>;
  commission: number | null;
  commission_rule: string | null;
  grid_rule?: string | null; // admin only: winning receivable rule or declined reason
  lowest_premium: boolean;
  highest_commission: boolean;
}
export interface QuoteIn {
  vehicle: VehicleDetails;
  insurers: InsurerInputs[];
  agent_id?: string | null;
}
export interface CalcRevision {
  revision: number;
  at: string;
  by_name: string;
  vehicle: Record<string, unknown>;
  quotes: Record<string, unknown>[];
}
export interface CalcConversion {
  status: "not_checked" | "not_found" | "converted" | "review";
  policy_id: string | null;
  policy_number: string | null;
  candidates: Record<string, unknown>[];
  checked_at: string | null;
  note: string | null;
}
export interface Quotation {
  id: string;
  number: string;
  status: "draft" | "finalised";
  vehicle: VehicleDetails;
  quotes: InsurerQuote[];
  agent_id: string | null;
  agent_name: string | null;
  created_by_id: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  revision: number;
  revisions: CalcRevision[];
  settings_version: number;
  conversion: CalcConversion;
  verified_by_name: string | null;
  finalised_insurer: string | null;
}
export interface QuotePage {
  items: Quotation[];
  total: number;
  page: number;
  size: number;
}
export interface PreviewOut {
  quotes: InsurerQuote[];
  zone: string;
  vehicle_age: number | null;
}
export interface CalcRestriction {
  scope: "global" | "product";
  product_types: CalcProduct[];
  reason: string;
  effective_from: string;
}
export interface CalcInsurer {
  name: string;
  status: "active" | "restricted";
  restriction: CalcRestriction | null;
  has_logo: boolean;
  modified_by_name: string | null;
  modified_at: string | null;
}
export interface CalcInsurerIn {
  status: "active" | "restricted";
  restriction?: CalcRestriction | null;
}
export interface CalcSettings {
  gst_od_percent: number;
  gst_tp_gcv_percent: number;
  gst_tp_other_percent: number;
  ncb_slabs: number[];
  pa_owner_premium: Record<string, number>;
  pa_owner_si: number;
  unnamed_pa_rate_per_10000: Record<string, number>;
  unnamed_pa_per_lakh: number;
  tw_pa_paid_driver: number;
  ll_paid_driver: number;
  ll_employee_per_person: number;
  imt23_percent: number;
  kit_internal_od_loading_percent: number;
  kit_external_od_rate_percent: number;
  kit_undeclared_od_loading_percent: number;
  kit_tp_liability: number;
  kit_loading_basis: "before_discount" | "after_discount";
  kit_loading_basis_by_insurer: Record<string, "before_discount" | "after_discount">;
  imt23_basis: "base_od_after_discount" | "gross_od";
  imt23_basis_by_insurer: Record<string, "base_od_after_discount" | "gross_od">;
  pcv_large_zone_a_rtos: string[];
  pcv_large_zone_b_rtos: string[];
  tppd_restricted_discount: Record<string, number>;
  tppd_default_limit: string;
  zone_a_rtos: string[];
  pdf_footer: string;
  tax_verified: boolean;
}
export interface CalcSettingsDoc extends CalcSettings {
  version: number;
  effective_from: string;
  updated_by_name: string | null;
  updated_at: string;
}
export interface CalcMeta {
  products: CalcProduct[];
  product_subcategories: Record<string, string[]>;
  pcv_kind_of?: Record<string, VehicleDetails["pcv_kind"]>;
  unmapped_products: string[];
  tp_bands: TpBand[];
  rto_locations: Record<string, string>;
  rto_states: Record<string, string>;
  addon_covers: string[];
  insurers: CalcInsurer[];
  settings: CalcSettingsDoc;
  can_see_commission: boolean;
  can_manage_masters: boolean;
  future_workflows_enabled: boolean;
  eligibility: Record<string, string[]>; // "GCV" or "GCV|<sub category>" → eligible insurers; no key = all (not restricted)
}
export interface MasterIn {
  data: Record<string, unknown>;
  effective_from: string;
  effective_to?: string | null;
  active: boolean;
}
export interface MasterRow extends MasterIn {
  id: string;
  kind: MasterKind;
  version: number;
  updated_by_name: string | null;
  updated_at: string;
}
export interface CalcAuditEntry {
  at: string;
  by_name: string;
  by_role: string;
  entity: string;
  entity_id: string;
  action: string;
  note: string | null;
}
export interface AnalysisMonth {
  month: string;
  quotes: number;
  converted: number;
  conversion_percent: number;
}
export interface PartnerAnalysis {
  agent_id: string | null;
  agent_name: string;
  quotes: number;
  converted: number;
  conversion_percent: number;
}
export interface QuoteAnalysis {
  months: AnalysisMonth[];
  partners: PartnerAnalysis[];
  total_quotes: number;
  total_converted: number;
  conversion_percent: number;
  unchecked: number;
}
export interface RefreshResult {
  checked: number;
  converted: number;
}

export interface CoverageCell {
  product_type: string;
  od_rules: number;
  pa_owner: number | null;
}
export interface CoverageRow {
  insurer: string;
  cells: CoverageCell[];
  missing: number;
}

export interface TpBand {
  id: string;
  product_type: string;
  label: string;
  segment?: string | null;
  electric: boolean;
  min_cc: number; max_cc: number; min_gvw: number; max_gvw: number; min_seats: number; max_seats: number;
  premium: number;
  per_passenger: number;
  term_years?: number;
}

export interface NcbProof {
  status: "match" | "mismatch" | "not_found" | "not_verifiable";
  message: string;
  policy_id: string | null;
  policy_number: string | null;
  insurer: string | null;
  end_date: string | null;
  policy_ncb: number | null;
  claim_noted: boolean | null;
  expiry_mismatch: boolean;
  policy_fuel: string | null;
}

export interface RuleTestOut {
  matched: boolean;
  failures: string[];
  discount_percent: number | null;
  ncb_percent: number;
  ncb_note: string | null;
  vehicle_age: number;
  product_code: string | null;
  policy_type: string | null;
  winning_rule: string | null;
}

export interface LoginAttempt {
  id: string;
  username: string;
  user_id: string | null;
  full_name: string | null;
  role: string | null;
  ok: boolean;
  reason: "success" | "wrong_password" | "unknown_user" | "deactivated" | "locked" | string;
  ip: string;
  user_agent: string;
  at: string;
}
export interface LoginActivityPage {
  items: LoginAttempt[];
  total: number;
  page: number;
  size: number;
  failed_24h: number;
  success_24h: number;
}
export interface AiSession {
  id: string;
  user_id: string;
  title: string;
  updated_at: string;
}
export interface AiMessage {
  id: string;
  session_id: string;
  role: "user" | "assistant";
  text: string;
  at: string;
}
export interface AiMismatchIn {
  insurer: string;
  od_basic?: number | null;
  od_total?: number | null;
  tp_total?: number | null;
  gst?: number | null;
  final_premium?: number | null;
  notes?: string | null;
}
export interface MemoryAddon {
  name: string;
  basis: "rate" | "fixed" | "unknown";
  rate_percent?: number | null;
  premium?: number | null;
}
export interface RateMemoryIn {
  insurer: string;
  product_type: "Private Car" | "Two Wheeler" | "PCV" | "GCV" | "Misc D";
  product_code: string;
  policy_type: "Package" | "SAOD" | "SATP";
  age_slab_min: number;
  age_slab_max: number;
  mfg_year?: string | null;
  age_calc_date?: string | null;
  ncb_applicable: boolean;
  ncb_percent: number;
  zone: "A" | "B" | "C";
  make: string;
  model: string;
  variant?: string | null;
  fuel: "Petrol" | "Diesel" | "CNG" | "LPG" | "Electric" | "Hybrid";
  od_discount_percent?: number | null;
  basic_od_rate_percent?: number | null;
  loading_details?: string | null;
  other_discounts?: string | null;
  basic_tp_premium?: number | null;
  addons: MemoryAddon[];
  reg_no?: string | null;
  rto_code?: string | null;
  rto_base?: string | null;
  idv?: number | null;
  source_ref?: string | null;
  rate_source?: string | null;
  verification_date?: string | null;
  original_extracted?: Record<string, unknown> | null;
}
export interface RateMemoryHistory {
  at: string;
  by_name: string;
  action: string;
  changes: Record<string, unknown>;
}
export interface RateMemory extends RateMemoryIn {
  id: string;
  status: "approved";
  verified_by_name: string;
  verified_at: string;
  history: RateMemoryHistory[];
}
export interface RateMemoryPage {
  items: RateMemory[];
  total: number;
}
export interface ExtractOut {
  doc_kind: string;
  vehicle: Record<string, unknown>;
  previous_policy: Record<string, unknown>;
  quote: Record<string, unknown>;
  addons: Record<string, unknown>[];
  file_name: string;
}

// ---- Month Extension (backend models/month_ext.py) ----
export type MonthExtStatus = "pending" | "late_entry" | "needs_verification" | "not_eligible" | "approved" | "rejected";
export type MonthPeriodStatus = "open" | "extension_active" | "closed";
export interface MonthExtConfigIn { accounting_month: string; cutoff_day: 1 | 2 | 3; active: boolean }
export interface MonthExtConfig { accounting_month: string; deadline: string; active: boolean; cutoff_day: number | null; updated_by_name: string | null; updated_at: string | null }
export interface MonthExtAudit { action: string; by_name: string; at: string; reason: string | null }
export interface MonthPeriod {
  accounting_month: string; cutoff_day: number | null; cutoff_date: string | null; deadline: string | null; extension_on: boolean; closed: boolean; status: MonthPeriodStatus;
  configured_at: string | null; configured_by_id: string | null; configured_by_name: string | null; closed_at: string | null; closed_by_name: string | null; history: MonthExtAudit[];
}
export interface ReasonIn { reason: string }
export interface IssueDateIn { policy_id: string; issue_date: string; reason: string }
export interface MonthExtInfo {
  accounting_month: string; issue_date: string | null; issue_source?: string | null; uploaded_at: string; original_month: string; status: MonthExtStatus; historical?: boolean;
  approved_month: string | null; approved_by_name: string | null; approved_at: string | null; reason: string | null; history: MonthExtAudit[];
}
export interface MonthExtRow {
  policy_id: string; policy_number: string | null; vehicle_reg_no: string | null; agent_name: string | null; agent_code: string | null;
  issue_date: string | null; uploaded_at: string; mis_month: string | null; in_statement: boolean; ext: MonthExtInfo;
}
export interface MonthExtStats { uploaded: number; approved: number; pending: number; late_entry: number; needs_verification: number; not_eligible: number; rejected: number }
export interface MonthExtOverview {
  month: string | null; period: MonthPeriod | null; periods: MonthPeriod[]; undecided_by_month: Record<string, number>; config: MonthExtConfig | null; window_open: boolean;
  issue_from: string | null; issue_to: string | null; stats: MonthExtStats; rows: MonthExtRow[];
}
export interface MonthExtActionIn { policy_ids: string[]; reason: string }
export interface MonthExtActionOut { done: number; skipped: string[] }
export interface MonthExtBanner { open: boolean; accounting_month: string | null; deadline: string | null; deadline_at: string | null; issue_from: string | null; issue_to: string | null }

// ---- Insurer-specific GCV rules (backend lib/gcv_rules.py) ----
export interface GcvRuleInfo { status: "matched" | "ambiguous" | "none" | "need_gvw"; message: string; band?: string; bands?: string[]; source_percent?: string | null; remarks?: string | null; source?: string | null }
export interface GcvRuleFlag { type: "overlap" | "gap"; insurer: string; rule_ids: string[]; message: string }
export interface GcvRuleImportRow { row: number; data: Record<string, unknown> | null; error: string | null }
export interface GcvRuleImportOut { rows: GcvRuleImportRow[]; inserted: number; flags: GcvRuleFlag[] }

export interface VehicleMasterRow {
  id: string;
  product_type: string;
  make: string;
  model: string;
  fuel: string | null;
  price_min: number | null;
  price_max: number | null;
  manual_ex_showroom: number | null;
  era: string | null;
  source: string;
  updated_by_name: string | null;
  updated_at: string | null;
}
export interface VehicleImportOut {
  added: number;
  updated: number;
  skipped: string[];
}

export interface ExtractedCover {
  name: string;
  premium: number;
}
export interface ExtractedInsurer {
  insurer: string;
  matched_insurer: string | null;
  idv: number | null;
  covers: ExtractedCover[];
  addon_total: number | null;
  bundled_covers: string[];
}
export interface AddonExtractOut {
  file_name: string;
  insurers: ExtractedInsurer[];
}

export interface PartnerUserIdIn {
  partner_id: string;
  user_id: string;
}
export interface PartnerUserId {
  id: string;
  portal_id: string;
  insurer: string;
  partner_id: string;
  partner_name: string;
  partner_username: string | null;
  user_id: string;
  updated_by_name: string;
  updated_at: string;
}
export interface PartnerOption {
  id: string;
  full_name: string;
  username: string;
}
export interface PartnerUserIdAudit {
  action: string;
  partner_name: string;
  old_user_id: string | null;
  new_user_id: string | null;
  by_name: string;
  by_role: string;
  at: string;
}
export interface PartnerUserIdList {
  rows: PartnerUserId[];
  audit: PartnerUserIdAudit[];  // admin only
  can_manage: boolean;
}
export interface PartnerUserIdLookup {
  status: "ok" | "missing" | "ambiguous";
  insurer: string;
  partner_name: string;
  user_id: string | null;
  message: string | null;
}

// ---- Partner Premium Statements (models/partner_statement.py) ----
export interface PartnerStatementIn { partner_id: string; period_from: string; period_to: string; as_of?: string | null }
export interface PSPolicyLine {
  policy_id: string; policy_number: string | null; reg_no: string | null; insured_name: string | null; insurer: string | null;
  policy_date: string; date_source: "issue" | "upload"; payment_mode: string | null; premium: number; paid: number; outstanding: number;
}
export interface PSReceiptAllocation { policy_id: string; policy_number: string | null; reg_no: string | null; policy_date: string; amount: number }
export interface PSReceipt {
  key: string; paid_on: string; mode: string; reference: string | null; received_by: string | null; amount: number;
  receipt_total: number | null; on_account: number; allocations: PSReceiptAllocation[];
}
export type AdjStatus = "pending" | "approved" | "rejected";
export interface PremiumAdjustmentIn { partner_id: string; policy_id?: string | null; date: string; amount: number; reason: string }
export interface PremiumAdjustment {
  id: string; partner_id: string; partner_name: string; policy_id: string | null; policy_number: string | null; date: string; amount: number; reason: string;
  status: AdjStatus; created_by_id: string; created_by_name: string; created_by_role: string; created_at: string;
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
}
export interface PartnerStatement {
  id: string; number: string | null; saved: boolean; partner_id: string; partner_name: string; partner_code: string;
  period_from: string; period_to: string; as_of: string;
  opening_lines: PSPolicyLine[]; opening_adjustments: number; opening_total: number;
  issued_lines: PSPolicyLine[]; issued_total: number;
  receipts: PSReceipt[]; payments_total: number;
  offsets: OffsetLine[]; offsets_total: number;
  adjustments: PremiumAdjustment[]; adjustments_total: number;
  closing_lines: PSPolicyLine[]; closing_adjustments: number; closing_total: number;
  pending_adjustments: number; generated_by_name: string | null; generated_at: string;
  emails: StatementEmail[];
}
export interface StatementEmail { to: string; sent_by_name: string; sent_at: string; email_id: string | null }
export interface AllPartnerRow {
  partner_id: string; partner_name: string; partner_code: string; partner_email: string | null;
  opening_total: number; issued_total: number; payments_total: number; offsets_total: number; adjustments_total: number; closing_total: number; pending_adjustments: number;
}
export interface AllPartnerSummary { period_from: string; period_to: string; as_of: string; rows: AllPartnerRow[]; totals: AllPartnerRow }
export interface PartnerStatementSummary {
  id: string; number: string; partner_id: string; partner_name: string; partner_code: string; period_from: string; period_to: string; as_of: string;
  opening_total: number; issued_total: number; payments_total: number; offsets_total: number; adjustments_total: number; closing_total: number;
  generated_by_name: string | null; generated_at: string;
  last_emailed_at: string | null; last_emailed_to: string | null;
}
export interface PartnerStatementMeta { today: string; month_start: string; prev_month_start: string; prev_month_end: string; can_approve: boolean }

export interface EligibilityIn { product_type: string; product_code?: string | null; insurers: string[] }
export interface EligibilityRow { key: string; product_type: string; product_code: string | null; insurers: string[]; updated_by_name: string | null; updated_at: string | null }
/** Eligible insurers for a product: sub category list wins, then category list; null = not configured (all). */
export const eligibleList = (e: Record<string, string[]> | undefined, pt: string, code: string | null | undefined): string[] | null =>
  (code && e?.[`${pt}|${code}`]) || e?.[pt] || null;

export interface OffsetAllocation { policy_id: string; policy_number: string | null; policy_date: string; before: number; amount: number; after: number }
export interface OffsetLine {
  id: string; ref: string; offset_on: string; source_policy_id: string; source_policy_number: string | null; source_policy_date: string;
  eligible_commission: number; offset_amount: number; commission_remaining: number; outstanding_before: number; outstanding_after: number;
  status: string; allocations: OffsetAllocation[];
}
export interface OffsetEvent {
  at: string; action: "applied" | "reversed"; by_name: string; reason: string | null; offset_id: string; ref: string;
  source_policy_number: string | null; amount: number; applied_to: string[];
}
export interface OffsetAlert {
  id: string; offset_id: string; ref: string; agent_id: string; agent_name: string | null; source_policy_number: string | null;
  cleared_policy_number: string | null; cleared_policy_date: string; cleared_amount: number; offset_amount: number; created_at: string; read: boolean;
}

export interface ChequeEvent { from_status: string | null; to_status: string; by_name: string; by_role: string | null; at: string; reason: string | null }
export interface ChequeInfo {
  number: string; date: string | null; amount: number | null; bank: string | null; status: "Pending Clearance" | "Cleared" | "Bounced";
  bounce_reason: string | null; updated_by_name: string | null; updated_at: string | null; history: ChequeEvent[];
}
export interface ChequeRow {
  policy_id: string; policy_number: string | null; reg_no: string | null; insured_name: string | null; insurer: string | null;
  agent_id: string | null; agent_name: string | null; agent_code: string | null; gross_premium: number | null; policy_status: string; cancelled: boolean; cheque: ChequeInfo | null; reinstatement: Reinstatement | null;
}
export interface Reinstatement {
  payment_mode: string; cheque_number: string | null; cheque_date: string | null; reference: string | null; reason: string;
  status: "pending" | "approved" | "rejected"; requested_by_name: string; requested_by_role: string; requested_at: string;
  decided_by_name?: string | null; decided_at?: string | null; decision_note?: string | null;
}
export interface ChequeAlert { id: string; policy_id: string; policy_number: string | null; agent_id: string | null; agent_name: string | null; cheque_number: string; status: string; reason: string | null; by_name: string; at: string; read: boolean }

// ---- Receivables Update (insurer grid auto upload) — mirrors backend/models/auto_upload.py ----
export interface AutoRule {
  include: boolean; name: string; product_text: string; ptype: string | null; products: string[]; broker: string | null;
  gvw_min: number | null; gvw_max: number | null; vehicle_ages: string[]; age_max_years: number | null; product_guess: string | null; cover: "any" | "package" | "satp"; ncb: "any" | "with" | "without";
  rtos: string[]; rto_label: string | null; exclude_rtos: string[]; exclude_rto_label: string | null; makes: string[]; exclude_makes: string[];
  exclude_new_makes: string[]; hazardous_less: number | null; dis_percent: number | null; od_percent: number | null; tp_percent: number | null;
  net_percent: number | null; odtp_percent: number | null; uw_remarks: string | null; conditions: string[]; unparsed: string[]; source_ref: string; sheet: string;
}
export interface AutoZone { include: boolean; name: string; rtos: string[]; source_ref: string }
export interface AutoDeclined {
  include: boolean; kind: "rto" | "model" | "vehicle"; summary: string; product_type: string | null; products: string[]; rtos: string[];
  makes: string[]; models: string[]; gvw_min: number | null; gvw_max: number | null; age_min: number | null; age_max: number | null; note: string | null; source_ref: string;
}
export interface AutoConfirm { source_ref: string; text: string; reason: string; suggestions: string[] }
export interface AutoCounts {
  receivable: number; payable: number; rto_groups: number; rto_group_codes: number; declined_rtos: number; declined_models: number;
  declined_vehicles: number; adjustments: number; needs_confirmation: number;
}
export interface AutoRead {
  file_name: string; insurer: string | null; insurers: string[]; new_brokers: string[]; rules: AutoRule[]; zones: AutoZone[];
  declined: AutoDeclined[]; confirmations: AutoConfirm[]; notes: string[]; counts: AutoCounts; default_from: string;
}
export interface AutoApplyIn { file_name: string; insurer: string; valid_from: string; preview: boolean; rules: AutoRule[]; zones: AutoZone[]; declined: AutoDeclined[] }
export interface AutoAction { label: string; action: "create" | "update" | "unchanged" | "error"; detail: string | null }
export interface AutoApplyOut { preview: boolean; batch_id: string | null; rules: GridUploadResult; zones: AutoAction[]; declined: AutoAction[]; brokers: AutoAction[]; rate_alerts: number; alert_partners: number }
export interface AutoBatch { id: string; file_name: string; insurer: string; valid_from: string; by_name: string; at: string; summary: string; rolled_back_at: string | null; can_rollback: boolean }

// ---- Payables Update (partner rate cards) — mirrors backend/models/rate_card.py ----
export interface CardRow {
  insurer?: string | null; product_type: string; product: string | null; business_type?: string | null; mode: "rate" | "margin";
  od_percent: number | null; tp_percent: number | null; net_percent: number | null; margin: number | null;
  od_margin?: number | null; tp_margin?: number | null; override_reason?: string | null;
}
export interface RateCardIn {
  name: string; description: string | null; insurer: string | null; broker_id: string | null; valid_from: string; is_default: boolean;
  rows: CardRow[]; partner_ids: string[]; overrides: Record<string, CardRow[]>;
}
export interface NextMonth { valid_from: string; change: number; rows: CardRow[]; overrides: Record<string, CardRow[]>; by_name: string; at: string }
export interface RateCard extends RateCardIn { id: string; created_at: string; updated_at: string; next_month?: NextMonth | null }
export interface CopyMonthOut { cards: number; valid_from: string; applied: string[] }
export interface CardCeiling { insurer?: string | null; business_type?: string | null; product_type: string; product: string | null; rules: number; text: string; od_max: number | null; tp_max: number | null; net_max: number | null; od_min?: number | null; tp_min?: number | null; net_min?: number | null }
export interface RateCardView extends RateCard { members: number; ceilings: CardCeiling[] }
export interface CardApplyOut { preview: boolean; batch_id: string | null; partners: number; rules: GridUploadResult; ended: string[]; overrides: string[] }
export interface GroupMovePlan { group: string; card: string; partners: number; rows: number; skipped: string[]; exists: boolean }
export interface GroupMoveOut { preview: boolean; plans: GroupMovePlan[]; applied: string[] }
export interface PartnerUploadLine { partner: string; name: string | null; card: string | null; action: "join" | "override" | "unchanged" | "error"; detail: string }
export interface PartnerUploadOut { preview: boolean; lines: PartnerUploadLine[]; applied: string[] }

// ---- Metro Group Sync + partner rate-change alerts — mirrors backend/models/grid_extras.py ----
export interface ZoneSyncRule { rule_id: string; name: string; kind: string; insurer: string | null; field: "rtos" | "exclude_rtos"; valid_from: string | null; before: string[]; after: string[]; added: string[]; removed: string[] }
export interface ZoneSyncPreview { zone_id: string; zone_name: string; metro: boolean; old_codes: string[]; new_codes: string[]; effective_from: string; rules: ZoneSyncRule[] }
export interface ZoneSyncIn { rule_ids: string[]; effective_from: string }
export interface ZoneSyncResultRow { rule_id: string; name: string; ok: boolean; detail: string | null }
export interface ZoneSyncOut { updated: number; errors: number; rows: ZoneSyncResultRow[]; rate_alerts: number }
export interface RateValues { od_percent: number | null; tp_percent: number | null; net_percent: number | null; odtp_percent: number | null }
export interface RateChangeAlert {
  id: string; agent_id: string; agent_name: string | null; batch_id: string | null; source: string; insurer: string | null; rate_name: string; conditions: string;
  kind: "up" | "down" | "new" | "removed" | "changed"; old: RateValues | null; new: RateValues | null; effective_from: string; created_at: string; read_at: string | null;
}
export interface AlertReadIn { ids: string[] }

// ---- Quotation workflow Phase 1 — mirrors backend/models/quote_flow.py ----
export type DocSlot = "rc_front" | "rc_back" | "previous_policy" | "kyc" | "pan" | "aadhaar" | "staff_bus_permit" | "fitness" | "permit" | "puc" | "invoice" | "inspection" | "other";
export type QRStatus = "open" | "working" | "info_needed" | "completed" | "cancelled";
export interface DocFile { id: string; slot: DocSlot; file_name: string; size: number; mime: string; ocr_status: "none" | "pending" | "done" | "failed"; ocr_error: string | null; doc_type: string | null; uploaded_at: string; uploaded_by_name: string | null }
export interface OcrField { key: string; label: string; group: "vehicle" | "previous" | "other"; value: string | null; original: string | null; confidence: number | null; source: string | null; corrected: boolean; missing: boolean; uncertain: boolean }
export interface DocBundle { id: string; owner_id: string; agent_id: string | null; files: DocFile[]; fields: OcrField[]; processing: boolean; verified: boolean; verified_at: string | null; verified_by_name: string | null; created_at: string }
export interface BundleIn { agent_id?: string | null }
export interface FieldsIn { values: Record<string, string | null> }
export interface TimelineEvent { at: string; by_name: string; role: string; event: string; from_status: string | null; to_status: string | null; remarks: string | null; ref: string | null }
export interface QRMessage { id: string; at: string; by_id: string; by_name: string; role: string; kind: "query" | "reply" | "note" | "internal"; text: string }
export interface EvidenceFile { id: string; file_name: string; mime: string; uploaded_at: string; uploaded_by_name: string }
export type InspReason = "policy_expired" | "name_transfer" | "addon_unavailable" | "vehicle_age" | "underwriting" | "other";
export type QInspMode = "self" | "insurer_app" | "vendor" | "waiver";
export type QInspStatus = "not_required" | "pending" | "in_progress" | "completed" | "recommended" | "not_recommended" | "waived";
export interface QInspection { required: boolean; reasons: InspReason[]; other_reason: string | null; mode: QInspMode | null; status: QInspStatus; remarks: string | null; evidence: EvidenceFile[]; updated_at: string | null; updated_by_name: string | null }
export type QQuoteStatus = "calculated" | "submitted_to_insurer" | "response_pending" | "external_received" | "approval_pending" | "approved" | "rejected" | "ready_to_share" | "shared" | "partner_selected" | "expired";
export interface InsurerQuoteFile { id: string; insurer: string; idv: number | null; od_premium: number | null; tp_premium: number | null; addon_premium: number | null; gst: number | null; total_premium: number; covers: string[]; policy_type: string | null; valid_until: string | null; file_name: string | null; has_file: boolean; uploaded_by_name: string; uploaded_at: string;
  method: "external" | "internal"; qstatus: QQuoteStatus; product: string | null; calc_id: string | null; calc_number: string | null; breakdown: Record<string, unknown> | null;
  vehicle_snapshot: Record<string, unknown> | null; settings_version: number | null; insurer_ref: string | null; quote_date: string | null; remarks: string | null;
  inspection: QInspection; approval_requested_at: string | null; shared_at: string | null; shared_by_name: string | null }
export interface QRCustomer { name: string; mobile?: string | null; email?: string | null; customer_type: "Individual" | "Corporate" }
export interface QuoteRequestIn { agent_id?: string | null; bundle_id?: string | null; customer: QRCustomer; vehicle: Record<string, unknown>; preferred_insurers: string[]; addons: string[]; remarks?: string | null; priority: "Normal" | "High" }
export interface QRDetailsIn { customer?: QRCustomer; vehicle?: Record<string, unknown>; preferred_insurers?: string[]; addons?: string[]; remarks?: string | null; priority?: "Normal" | "High" }
export interface QRMessageIn { kind: "query" | "reply" | "note" | "internal"; text: string }
export interface DocCheck { status: "verified" | "rejected"; remarks: string | null; by_name: string; at: string }
export interface QRShare { id: string; at: string; by_name: string; quote_ids: string[]; insurers: string[]; documents: string[]; message: string | null; delivery: string }
export interface VehicleVerifyIn { vehicle: Record<string, unknown> }
export interface DocCheckIn { status: "verified" | "rejected"; remarks?: string | null }
export interface CalcSaveIn { insurers: Partial<InsurerInputs>[] }
export interface CalcSkipped { insurer: string; status: string; reasons: string[] }
export interface CalcSaveOut { request: QuoteRequest; calc_number: string; saved: string[]; skipped: CalcSkipped[] }
export interface QStatusIn { status: "submitted_to_insurer" | "response_pending" | "approval_pending" | "approved" | "rejected" | "ready_to_share"; remarks?: string | null }
export interface InspectionIn { required: boolean; reasons: InspReason[]; other_reason?: string | null; mode?: QInspMode | null; status: QInspStatus; remarks?: string | null }
export interface ShareIn { quote_ids: string[]; message?: string | null }
export interface QRSelectIn { quote_id: string }
export interface QRStatusIn { remarks?: string | null }
export interface DocsRequestIn { slots: DocSlot[]; note?: string | null }
export interface QuoteRequest {
  id: string; number: string; requested_docs: DocSlot[]; missing_docs: string[]; duplicate_of: string[]; agent_id: string; agent_name: string | null; branch: string | null; created_by_id: string; created_by_name: string; bundle_id: string | null;
  customer: QRCustomer; vehicle: Record<string, unknown>; preferred_insurers: string[]; addons: string[]; remarks: string | null; priority: "Normal" | "High"; status: QRStatus;
  assigned_to_id: string | null; assigned_to_name: string | null; assigned_at: string | null; quotes: InsurerQuoteFile[]; selected_quote_id: string | null; selected_at: string | null;
  selected_by_name: string | null; messages: QRMessage[]; timeline: TimelineEvent[]; created_at: string; updated_at: string;
  vehicle_verified: Record<string, unknown> | null; vehicle_verified_by_name: string | null; vehicle_verified_at: string | null;
  vehicle_history: { at: string; by_name: string; changes: Record<string, [unknown, unknown]> }[]; doc_checks: Record<string, DocCheck>; shares: QRShare[]; track_token: string | null;
}
export interface QRRow { id: string; number: string; customer_name: string; reg_no: string | null; product: string | null; agent_name: string | null; assigned_to_name: string | null; priority: string; status: QRStatus; quotes: number; selected_insurer: string | null; docs_pending: number; duplicate: boolean; created_at: string; updated_at: string }
export interface QRPage { items: QRRow[]; total: number; counts: Record<string, number>; extra: Record<string, number> }
export interface DupItem { id: string | null; number: string; status: string; agent_name: string | null; created_at: string; visible: boolean }
export interface DupList { items: DupItem[] }
export interface QuoteReadOut { insurer: string | null; idv: number | null; od_premium: number | null; tp_premium: number | null; addon_premium: number | null; gst: number | null; total_premium: number | null; covers: string[]; policy_type: string | null }
export interface AppNotification { id: string; title: string; body: string | null; link: string | null; kind: string; read_at: string | null; created_at: string }
export interface NotificationList { items: AppNotification[]; unread: number }
export interface NotifReadIn { ids: string[] }

// ---- Quotation workflow Phase 2 — mirrors backend/models/issuance.py ----
export type InspMethod = "self" | "app" | "vendor" | "waiver";
export type InspCondition = "always" | "break_in" | "never";
export type InspStatus = "not_required" | "undecided" | "choose" | "photos_pending" | "photos_submitted" | "link_requested" | "link_sent" | "vendor_pending" | "vendor_arranged" | "completed" | "not_recommended";
export interface InspectionRuleIn { insurer: string; product_type: string; condition: InspCondition; method: InspMethod; min_photos: number; max_photos: number; views: string[]; notes?: string | null; options: InspMethod[]; option_users: Record<string, string[]> }
export interface InspectionRule extends InspectionRuleIn { id: string; updated_by_name: string | null; updated_at: string | null }
export interface LockedQuote { insurer: string; policy_type: string | null; idv: number | null; od_premium: number | null; tp_premium: number | null; addon_premium: number | null; gst: number | null; total_premium: number; covers: string[]; valid_until: string | null }
export interface InspPhoto { id: string; view: string; file_name: string; uploaded_at: string; uploaded_by_id: string | null; uploaded_by_name: string | null;
  review: "accepted" | "rejected" | null; review_reason: string | null; reviewed_by_name: string | null; reviewed_at: string | null }
export interface PhotoReviewIn { status: "accepted" | "rejected"; reason?: string | null }
export interface PhotoReturnIn { reason: string; views: string[] }
export interface InspLink { link_url: string | null; reference: string | null; sent_via: string | null; sent_to: string | null; delivery: string | null; by_name: string | null; at: string | null }
export interface Inspection { method: InspMethod | null; status: InspStatus; reason: string; rule_id: string | null; min_photos: number; max_photos: number; views: string[]; photos: InspPhoto[]; photo_history: Record<string, unknown>[]; photo_request: string | null; photo_request_by_name: string | null; photo_request_at: string | null; link: InspLink | null; completed_by_name: string | null; completed_at: string | null; remarks: string | null;
  vendor: VendorInfo | null; outcome: "recommended" | "not_recommended" | null; outcome_reason: string | null; outcome_by_name: string | null; outcome_at: string | null; history: Record<string, unknown>[] }
export interface VendorInfo { vendor_name: string | null; status_text: string; tat_hours: number | null; tat_due: string | null; by_name: string | null; at: string | null }
export interface VendorIn { vendor_name?: string | null; status_text: string; tat_hours?: number | null }
export interface OutcomeIn { recommended: boolean; reason?: string | null }
export interface InspChooseIn { method: InspMethod }
export interface InspOption { method: InspMethod; label: string }
export interface Payment { mode: string | null; reference: string | null; amount: number | null; date?: string | null; received_by?: string | null; proof_name?: string | null; recorded_by_name?: string | null; recorded_at?: string | null }
export interface ConfirmIn { source: "app" | "qr"; calc_quote_id?: string | null; insurer?: string | null; quote_request_id?: string | null; quote_id?: string | null }
export interface IssuanceRequest {
  id: string; number: string; source: "app" | "qr"; quote_ref: string; calc_quote_id: string | null; calc_revision: number | null; quote_request_id: string | null; agent_id: string; agent_name: string | null; agent_code: string | null; confirmed_by_id: string | null;
  branch: string | null; bundle_id: string | null; customer: Record<string, string | null>; vehicle: Record<string, unknown>; quote: LockedQuote; confirmed_by_name: string; confirmed_at: string;
  inspection: Inspection; payment: Payment; status: "confirmed" | "open"; submitted_at: string | null; submitted_by_name: string | null; assigned_to_id: string | null; assigned_to_name: string | null;
  stage: PirStage | null; final: FinalPolicy;
  timeline: Record<string, string | null>[]; created_at: string; updated_at: string;
}
export interface IssuanceRow { id: string; number: string; quote_ref: string; customer_name: string | null; reg_no: string | null; insurer: string; total_premium: number; agent_name: string | null; inspection_status: InspStatus; status: string; updated_at: string }
export interface CustomerIn { name?: string | null; mobile?: string | null; email?: string | null; address?: string | null }
export interface LinkIn { link_url?: string | null; reference?: string | null; sent_via: "In app" | "WhatsApp" | "SMS" | "Email" | "Phone call" | "Insurer sent directly"; sent_to?: string | null }
export interface InspDecideIn { method: InspMethod | null; reason: string }
export interface RemarksIn { remarks?: string | null }

// ---- Forgot password OTP — mirrors backend/routers/password_otp.py ----
export interface ForgotIn { username: string }
export interface ForgotOut { sent: boolean; message: string; mobile_hint?: string | null }
export interface ResetIn { username: string; code: string; new_password: string }
export interface MobileIn { mobile: string; code?: string | null }
export interface MobileOtpOut { otp_required: boolean; message: string }

// ---- Policy Issuance Request: documents + final issued policy → Policy MIS (models/issuance.py) ----
export type PirStage = "working" | "waiting_approval" | "issued";
export interface PirDoc { id: string; source: "partner" | "inspection" | "final"; doc_type: string; file_name: string; mime: string; uploaded_at: string | null; uploaded_by_name: string | null; ocr_status: string | null; verified: boolean | null; previewable: boolean }
export interface FinalFile { id: string; kind: "policy" | "other"; file_name: string; mime: string; size: number; uploaded_at: string; uploaded_by_name: string; superseded: boolean }
export interface FinalField { key: string; label: string; group: "policy" | "customer" | "vehicle" | "premium"; value: string | null; original: string | null; confidence: number | null; source: string | null; request_value: string | null; mismatch: boolean; critical: boolean; required: boolean; corrected: boolean }
export interface FinalPolicy {
  files: FinalFile[]; ocr_status: "none" | "processing" | "done" | "failed"; ocr_error: string | null; ocr_at: string | null; fields: FinalField[];
  status: "none" | "uploaded" | "ocr_processing" | "ocr_failed" | "verification_pending" | "submitted" | "mis_updated" | "linked";
  mis_policy_id: string | null; mis_status: string | null; mis_note: string | null; submitted_by_name: string | null; submitted_at: string | null;
}
export interface FinalFieldsIn { values: Record<string, string | null> }
export interface FinalSubmitIn { payment_mode: "Cash" | "Online" | "Cheque"; cheque_number?: string | null; broker_id?: string | null; confirm_mismatch: boolean; note?: string | null }
export interface MisMatch { policy_id: string; policy_number: string | null; insurer: string | null; reg_no: string | null; insured_name: string | null; agent_name: string | null; status: string; has_file: boolean; reason: string }
export interface FinalSubmitOut { result: "created" | "duplicate" | "already"; pir: IssuanceRequest; match: MisMatch | null }
export interface LinkExistingIn { policy_id: string; note?: string | null }
export interface StageIn { stage: PirStage; remarks?: string | null }
export type QueueBucket = "all" | "with_partner" | "new" | "working" | "waiting_approval" | "issued" | "mis_pending" | "completed";
export interface QueueRow {
  id: string; number: string; quote_ref: string; bucket: string; customer_name: string | null; reg_no: string | null; insurer: string; product: string | null; total_premium: number;
  agent_id: string | null; agent_name: string | null; branch: string | null; inspection_status: string; stage: string | null; final_status: string; handled_by: string[];
  submitted_at: string | null; updated_at: string; age_hours: number | null;
}
export interface QueuePage { items: QueueRow[]; total: number; page: number; pages: number; counts: Record<string, number>; insurers: string[] }
export interface Handlers { names: string[]; can_process: boolean }
export interface BrokerDefault { broker_id: string | null; broker_name: string | null; required: boolean }
export interface ManualMoveIn { policy_numbers: string[]; month: string; reason: string }

export interface DocRule { required: string[]; optional: string[] }
export interface DocRules { rules: Record<string, DocRule>; slots: Record<string, string>; max_upload_mb: number }

export interface TrackLinkOut { token: string; path: string }
export interface TrackStep { label: string; done: boolean; at: string | null }
export interface TrackQuote { id: string; insurer: string; total_premium: number; od_premium: number | null; tp_premium: number | null; addon_premium: number | null; gst: number | null; idv: number | null; covers: string[]; policy_type: string | null; valid_until: string | null; selected: boolean }
export interface TrackOut { number: string; customer_name: string; product: string | null; reg_no: string | null; status: string; cancelled: boolean; steps: TrackStep[]; quotes: TrackQuote[]; can_select: boolean; selected_by_customer: boolean; updated_at: string }
export interface TrackSelectIn { quote_id: string; note?: string | null }

// ---- Statement Register (backend/models/stmt_register.py) ----
export type StmtPartyType = "insurer" | "broker";
export type StmtLineResult = "matched" | "amount_differs" | "not_in_mis" | "duplicate_line" | "no_policy_no";
export type StmtRegStatus = "needs_mapping" | "needs_period" | "matched" | "posted";
export interface StmtMapping { policy_number: string; premium: string | null; commission: string | null }
export interface StmtMapIn extends StmtMapping { accounting_month: string }
export interface StmtLine {
  row: number; policy_number: string | null; premium: number | null; commission: number | null; result: StmtLineResult; policy_id: string | null;
  mis_premium: number | null; mis_commission: number | null; mis_month: string | null; note: string | null; posted: boolean;
}
export interface StmtMissing { policy_id: string; policy_number: string | null; agent_name: string | null; gross_premium: number | null; mis_commission: number | null }
export interface StmtSummary {
  lines: number; matched: number; amount_differs: number; not_in_mis: number; duplicate_line: number; no_policy_no: number; missing_from_statement: number;
  statement_commission: number; mis_commission: number; posted_lines: number; received_total: number;
}
export interface StmtAudit { action: string; by_name: string; at: string }
export interface StmtRow {
  id: string; number: string; party_type: StmtPartyType; party_name: string; statement_no: string | null; statement_date: string | null; period_from: string | null; period_to: string | null;
  accounting_month: string | null; status: StmtRegStatus; file_name: string; uploaded_at: string; uploaded_by_name: string; summary: StmtSummary;
}
export interface StmtRegister extends StmtRow { headers: string[]; mapping: StmtMapping | null; lines: StmtLine[]; missing: StmtMissing[]; history: StmtAudit[] }
export interface StmtPostIn { rows: number[]; received_on: string }
