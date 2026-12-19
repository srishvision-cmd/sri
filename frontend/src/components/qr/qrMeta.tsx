import type { QInspMode, InspReason, QInspStatus, InsurerQuoteFile, QQuoteStatus } from "@/lib/types";

/** Per-insurer quotation status (each insurer has its own). */
export const QSTATUS: Record<QQuoteStatus | "not_calculated", { label: string; cls: string }> = {
  not_calculated: { label: "Not Calculated", cls: "bg-[#F1F5F9] text-[#475569]" },
  calculated: { label: "Calculated", cls: "bg-[#E0F2FE] text-sky-800" },
  submitted_to_insurer: { label: "Submitted to Insurer", cls: "bg-indigo-100 text-indigo-800" },
  response_pending: { label: "Insurer Response Pending", cls: "bg-[#FEF3C7] text-amber-800" },
  external_received: { label: "External Quote Received", cls: "bg-[#CCFBF1] text-teal-800" },
  approval_pending: { label: "Approval Pending", cls: "bg-[#FFEDD5] text-orange-800" },
  approved: { label: "Approved", cls: "bg-green-100 text-green-800" },
  rejected: { label: "Rejected", cls: "bg-[#FEE2E2] text-red-700" },
  ready_to_share: { label: "Ready to Share", cls: "bg-[#D1FAE5] text-emerald-800" },
  shared: { label: "Shared with Partner", cls: "bg-blue-100 text-blue-800" },
  partner_selected: { label: "Partner Selected", cls: "bg-green-600 text-white" },
  expired: { label: "Expired", cls: "bg-[#CBD5E1] text-[#334155]" },
};

export const METHOD_LABEL = { internal: "Internally Calculated", external: "External Insurer Quote" } as const;

export const INSP_REASON: Record<InspReason, string> = {
  policy_expired: "Policy expired", name_transfer: "Name transfer", addon_unavailable: "Previous-year add-on unavailable",
  vehicle_age: "Vehicle age restriction", underwriting: "Underwriting requirement", other: "Other reason",
};
export const INSP_MODE: Record<QInspMode, string> = { self: "Self Inspection", insurer_app: "Insurance Company App", vendor: "Vendor Inspection", waiver: "Inspection Waiver" };
export const INSP_STATUS: Record<QInspStatus, string> = {
  not_required: "Not required", pending: "Pending", in_progress: "In progress", completed: "Completed", recommended: "Recommended",
  not_recommended: "Not recommended", waived: "Waived",
};

/** Same rule as the server: internal calculations are shareable only once insurer-approved; rejected / expired never. */
export function shareBlock(q: InsurerQuoteFile): string | null {
  if (q.qstatus === "rejected" || q.qstatus === "expired") return `${QSTATUS[q.qstatus].label} — cannot be shared`;
  if (q.method === "internal" && !["approved", "ready_to_share", "shared", "partner_selected"].includes(q.qstatus)) return "Needs insurer approval first";
  return null;
}

export const inr = (n: number | null | undefined) => (n == null ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);

export function QBadge({ s, testId }: { s: QQuoteStatus | "not_calculated"; testId?: string }) {
  return <span data-testid={testId} className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold ${QSTATUS[s].cls}`}>{QSTATUS[s].label}</span>;
}
