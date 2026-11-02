import type { PolicyFields, PolicyFilterState } from "./types";

export interface FieldDef {
  key: keyof PolicyFields;
  label: string;
  kind: "text" | "number" | "date" | "select";
  metaKey?: "lobs" | "cover_types" | "vehicle_classes" | "product_categories" | "business_types"; // option source for kind "select"
  derived?: boolean; // computed by the server, read-only
  lob?: string; // only shown for this line of business (or when a value is already present)
}

export interface FieldGroup {
  id: string;
  title: string;
  lob?: string;
  fields: FieldDef[];
}

export const FIELD_GROUPS: FieldGroup[] = [
  {
    id: "policy",
    title: "Policy details",
    fields: [
      { key: "policy_number", label: "Policy No.", kind: "text" },
      { key: "insurer", label: "Insurer", kind: "text" },
      { key: "intermediary_name", label: "Broker / Partner / POS name", kind: "text" },
      { key: "lob", label: "Line of business", kind: "select", metaKey: "lobs" },
      { key: "product_name", label: "Product", kind: "text" },
      { key: "product_category", label: "Common product (commission)", kind: "select", metaKey: "product_categories" },
      { key: "issue_date", label: "Policy issued date", kind: "date" },
      { key: "start_date", label: "Risk start date", kind: "date" },
      { key: "end_date", label: "Risk end date", kind: "date" },
      { key: "tp_end_date", label: "TP end date (bundle / long term)", kind: "date" },
    ],
  },
  {
    id: "insured",
    title: "Insured",
    fields: [
      { key: "insured_name", label: "Customer name", kind: "text" },
      { key: "mobile", label: "Mobile", kind: "text" },
      { key: "email", label: "Email", kind: "text" },
    ],
  },
  {
    id: "premium",
    title: "Premium breakdown",
    fields: [
      { key: "sum_insured", label: "Sum insured", kind: "number" },
      { key: "idv", label: "IDV", kind: "number", lob: "Motor" },
      { key: "od_premium", label: "OD premium (incl. add-ons)", kind: "number", lob: "Motor" },
      { key: "addon_premium", label: "Add-on premium", kind: "number", lob: "Motor" },
      { key: "tp_premium", label: "TP premium (liability)", kind: "number", lob: "Motor" },
      { key: "ncb_percent", label: "NCB %", kind: "number", lob: "Motor" },
      { key: "net_premium", label: "Net premium", kind: "number" },
      { key: "gst", label: "GST", kind: "number" },
      { key: "gross_premium", label: "Total premium", kind: "number" },
    ],
  },
  {
    id: "motor",
    title: "Motor / vehicle",
    lob: "Motor",
    fields: [
      { key: "cover_type", label: "Cover type", kind: "select", metaKey: "cover_types" },
      { key: "vehicle_class", label: "Vehicle class", kind: "select", metaKey: "vehicle_classes" },
      { key: "business_type", label: "Business type", kind: "select", metaKey: "business_types" },
      { key: "previous_insurer", label: "Previous insurer", kind: "text" },
      { key: "previous_policy_number", label: "Previous policy no.", kind: "text" },
      { key: "vehicle_reg_no", label: "Registration no.", kind: "text" },
      { key: "rto", label: "RTO", kind: "text" },
      { key: "registration_date", label: "Registration date", kind: "date" },
      { key: "mfg_year", label: "Year of manufacturing", kind: "text" },
      { key: "fuel_type", label: "Fuel type", kind: "text" },
      { key: "tw_segment", label: "Two Wheeler segment", kind: "text" },
      { key: "make", label: "Make", kind: "text" },
      { key: "model", label: "Model", kind: "text" },
      { key: "cc", label: "CC", kind: "number" },
      { key: "seating_capacity", label: "Seating capacity", kind: "number" },
      { key: "gvw", label: "GVW (kg)", kind: "number" },
      { key: "chassis_no", label: "Chassis no.", kind: "text" },
      { key: "engine_no", label: "Engine no.", kind: "text" },
      { key: "vehicle_age_years", label: "Vehicle age (yrs) · auto", kind: "number", derived: true },
      { key: "vehicle_age_bucket", label: "Vehicle age band · auto", kind: "text", derived: true },
    ],
  },
  {
    id: "health",
    title: "Health",
    lob: "Health",
    fields: [
      { key: "plan_name", label: "Plan", kind: "text" },
      { key: "members_covered", label: "Members covered", kind: "text" },
      { key: "deductible", label: "Deductible", kind: "number" },
    ],
  },
];

// Mirrors derive_fields() in backend/models/policy.py — applied live while editing; the server re-applies on save.
export const LIABILITY_ZERO_FIELDS: (keyof PolicyFields)[] = ["ncb_percent", "idv", "od_premium", "addon_premium"];
export const GVW_NA_CLASSES = ["Private Car", "Two Wheeler", "Passenger Carrying"];

export function applyMotorRules(f: PolicyFields): PolicyFields {
  const next = { ...f };
  if (next.cover_type === "Liability Only") LIABILITY_ZERO_FIELDS.forEach((k) => Object.assign(next, { [k]: 0 }));
  if (next.vehicle_class && GVW_NA_CLASSES.includes(next.vehicle_class)) next.gvw = null;
  return next;
}

export function notApplicableReason(f: PolicyFields, key: keyof PolicyFields): string | null {
  if (f.cover_type === "Liability Only" && LIABILITY_ZERO_FIELDS.includes(key)) return "Liability only · auto 0";
  if (key === "gvw" && f.vehicle_class && GVW_NA_CLASSES.includes(f.vehicle_class)) return `N/A for ${f.vehicle_class}`;
  return null;
}

export const PAYMENT_MODES = ["Cash", "Online", "Cheque", "Partial Payment", "Net of Commission"] as const;
// On-spot: agent pays premium minus their commission before the policy is issued — no outstanding, no recon, no commission payout
export const NET_OF_COMMISSION = "Net of Commission";
// Srishvision → broker/insurer. Online/Cheque = Srishvision already paid (no recon); Cash / Partial = pending → Premium Recon.
export const BROKER_PAY_MODES = ["Cash", "Online", "Cheque", "Partial Payment"] as const;
export const BROKER_PAID_MODES = ["Online", "Cheque"];

export const STATUS_LABEL: Record<string, string> = {
  uploaded: "OCR queued",
  processing: "OCR running",
  extracted: "Pending review",
  failed: "OCR failed",
  flagged: "Flagged",
  verified: "Verified",
  duplicate: "Duplicate – rejected",
};

export const EMPTY_FILTERS: PolicyFilterState = { status: "", lob: "", agent_id: "", q: "", date_from: "", date_to: "", product: "", business_type: "", payment_mode: "", broker_id: "", policy_broker_id: "", insurer: "" };

export function filterQuery(f: Partial<PolicyFilterState>): string {
  const params = new URLSearchParams();
  Object.entries(f).forEach(([k, v]) => {
    if (v) params.set(k, v);
  });
  return params.toString();
}

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

export function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return `₹${inr.format(n)}`;
}

export function compactInr(n: number): string {
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`;
  return `₹${inr.format(n)}`;
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function errorMessage(err: unknown, fallback = "Something went wrong"): string {
  const body = (err as { body?: { detail?: unknown } } | null)?.body;
  if (body && typeof body.detail === "string") return body.detail;
  if (body && Array.isArray(body.detail)) {
    // name the field(s) the server rejected instead of a generic message
    const LABEL: Record<string, string> = { url: "Portal URL", insurer: "Insurance company", username: "User ID", password: "Password", mailbox_host: "IMAP host", mailbox_port: "Port", mailbox_email: "Email", mailbox_password: "Mailbox password", notes: "Notes" };
    const parts = (body.detail as { loc?: unknown[]; msg?: string }[]).slice(0, 3).map((d) => {
      const key = String(d.loc?.[d.loc.length - 1] ?? "");
      return `${LABEL[key] ?? key.replace(/_/g, " ")}: ${String(d.msg ?? "invalid").replace(/^Value error, /, "")}`;
    });
    return parts.length ? `Please check — ${parts.join(" · ")}` : "Please check the highlighted fields";
  }
  const status = (err as { status?: number } | null)?.status;
  if (status === 401) return "Session expired — please sign in again";
  if (status === 413) return "File too large for the server";
  if (status === 502 || status === 503 || status === 504) return `${fallback} — server busy or restarting (${status}), please retry`;
  if (status) return `${fallback} (error ${status})`;
  if (err instanceof TypeError) return `${fallback} — network problem, please retry`;
  return fallback;
}

export function fmtBytes(n: number | null | undefined): string {
  if (!n) return "0 KB";
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(2)} MB`;
  return `${(n / 1024 ** 3).toFixed(3)} GB`;
}
