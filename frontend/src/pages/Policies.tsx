import { CancelledBadge, ChequeBadge } from "@/pages/Cheques";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import { ReassignAgent } from "@/components/ReassignAgent";
import { BulkBroker } from "@/components/BulkBroker";
import { RecalcDialog } from "@/components/RecalcDialog";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, Download, Eye, FileDown, FileSpreadsheet, RefreshCw, RotateCcw, Search } from "lucide-react";
import { ProductRemap } from "@/components/ProductRemap";
import { BusinessTypeReclassify } from "@/components/BusinessTypeReclassify";
import { ColumnPicker } from "@/components/ColumnPicker";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SimpleSelect } from "@/components/SimpleSelect";
import { StatusBadge } from "@/components/StatusBadge";
import { apiGet } from "@/lib/api";
import { useAgentOptions, useBrokers, useMeta } from "@/lib/auth";
import { EMPTY_FILTERS, filterQuery, fmtDate, fmtDateTime, GVW_NA_CLASSES, money, STATUS_LABEL } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import type { ExportInfo, Policy, PolicyBroker, PolicyFilterState, PolicyPage, Stats, User } from "@/lib/types";
import { productLabel } from "@/lib/productNames";

/** Canonical Broker Master name (with BRK code) when linked; the printed text otherwise — shown under it when spelled differently. */
function PrintedBroker({ p }: { p: Policy }) {
  const printed = p.fields.intermediary_name;
  if (!p.policy_broker_id) {
    return (
      <span data-testid={`policy-broker-${p.id}`}>
        {printed ?? "—"}
        {p.policy_broker_review && <span title={p.policy_broker_note ?? ""} className="ml-1 rounded bg-amber-500/15 px-1 text-[10px] text-amber-300" data-testid={`policy-broker-verify-${p.id}`}>verify</span>}
      </span>
    );
  }
  return (
    <span data-testid={`policy-broker-${p.id}`} title={printed && printed !== p.policy_broker_name ? `Printed on policy: ${printed}` : undefined}>
      {p.policy_broker_name} <span className="font-mono text-[10px] text-muted-foreground">{p.policy_broker_code}</span>
    </span>
  );
}

interface MisColumn {
  id: string;
  label: string;
  render: (p: Policy) => ReactNode;
  align?: "right";
  mono?: boolean;
  sticky?: boolean;
}

const txt = (v: string | number | null) => (v === null || v === "" ? <span className="text-muted-foreground">—</span> : v);
// Partial Payment on either side (agent → Srishvision or Srishvision → broker) is highlighted in amber
const isPartial = (p: Policy) => p.payment_mode === "Partial Payment" || p.broker_payment_mode === "Partial Payment";
const num = (v: number | null) => (v === null ? <span className="text-muted-foreground">—</span> : v.toLocaleString("en-IN"));

const AGE_TONE: Record<string, string> = {
  "Below 5 Years": "text-emerald-300 border-emerald-500/30 bg-emerald-500/10",
  "5-7 Years": "text-sky-300 border-sky-500/30 bg-sky-500/10",
  "7-10 Years": "text-amber-300 border-amber-500/30 bg-amber-500/10",
  "Above 10 Years": "text-red-300 border-red-500/30 bg-red-500/10",
};

// Business-requested motor MIS column order (mirrors MIS_COLUMNS in backend/routers/policies.py)
const MIS_COLUMNS: MisColumn[] = [
  { id: "agent", label: "Partner name", sticky: true, render: (p) => <span>{p.agent_name} <span className="font-mono text-[11px] text-muted-foreground">{p.agent_code}</span></span> },
  { id: "intermediary", label: "Broker / Partner / POS (on policy)", render: (p) => <PrintedBroker p={p} /> },
  { id: "insurer", label: "Insurer", render: (p) => txt(p.fields.insurer) },
  { id: "lob", label: "LOB", render: (p) => txt(p.fields.lob) },
  { id: "risk-start", label: "Risk start", render: (p) => (p.fields.start_date ? fmtDate(p.fields.start_date) : txt(null)) },
  { id: "customer", label: "Customer name", render: (p) => txt(p.fields.insured_name) },
  { id: "policy-no", label: "Policy no.", mono: true, render: (p) => p.fields.policy_number ?? <span className="text-muted-foreground">{p.file_name}</span> },
  { id: "reg-no", label: "Registration no.", mono: true, render: (p) => txt(p.fields.vehicle_reg_no) },
  { id: "mfg-year", label: "Year of mfg", mono: true, render: (p) => txt(p.fields.mfg_year) },
  { id: "product", label: "Product", render: (p) => productCell(p) },
  { id: "make", label: "Make", render: (p) => txt(p.fields.make) },
  { id: "tw-segment", label: "Two Wheeler segment", render: (p) => txt(p.fields.tw_segment) },
  { id: "model", label: "Model", render: (p) => txt(p.fields.model) },
  { id: "idv", label: "IDV / Sum insured", align: "right", render: (p) => money(p.fields.lob === "Motor" ? p.fields.idv ?? p.fields.sum_insured : p.fields.sum_insured) },
  { id: "od-premium", label: "OD prem. (incl. add-ons)", align: "right", render: (p) => money(p.fields.od_premium) },
  { id: "tp-premium", label: "TP prem. (liability)", align: "right", render: (p) => money(p.fields.tp_premium) },
  { id: "net-premium", label: "Net premium", align: "right", render: (p) => money(p.fields.net_premium) },
  { id: "gst", label: "GST", align: "right", render: (p) => money(p.fields.gst) },
  { id: "total-premium", label: "Total premium", align: "right", render: (p) => money(p.fields.gross_premium) },
  {
    id: "gvw",
    label: "GVW (kg)",
    align: "right",
    render: (p) =>
      p.fields.vehicle_class && GVW_NA_CLASSES.includes(p.fields.vehicle_class) ? <span className="text-muted-foreground">NA</span> : num(p.fields.gvw),
  },
  { id: "cc", label: "CC", align: "right", render: (p) => num(p.fields.cc) },
  { id: "seating", label: "Seating", align: "right", render: (p) => num(p.fields.seating_capacity) },
  { id: "rto", label: "RTO", mono: true, render: (p) => txt(p.fields.rto) },
  {
    id: "vehicle-age",
    label: "Vehicle age",
    render: (p) =>
      p.fields.vehicle_age_bucket ? (
        <span className={cn("rounded border px-1.5 py-0.5 text-[11px] font-medium", AGE_TONE[p.fields.vehicle_age_bucket])}>
          {p.fields.vehicle_age_bucket} · {p.fields.vehicle_age_years}y
        </span>
      ) : (
        txt(null)
      ),
  },
  { id: "status", label: "Status", render: (p) => (
    <span className="inline-flex flex-wrap items-center gap-1">
      {p.cancellation ? <CancelledBadge testId={`policy-cancelled-${p.id}`} /> : <StatusBadge status={p.status} />}
      {p.payment_mode === "Cheque" && <ChequeBadge cheque={p.cheque} testId={`policy-cheque-${p.id}`} />}
    </span>
  ) },
  { id: "payment-mode", label: "Paid by", render: (p) => (
    <span className="inline-flex items-center gap-1.5">{txt(p.payment_mode)}
      {isPartial(p) && <span data-testid={`policy-partial-badge-${p.id}`} title={p.upload_batch_id ? `Batch ${p.upload_batch_id.slice(0, 8)}` : undefined}
        className="rounded border border-yellow-400/50 bg-yellow-400/10 px-1.5 py-0.5 text-[10px] font-semibold text-yellow-200">
        Partial{p.broker_payment_mode === "Partial Payment" ? (p.payment_mode === "Partial Payment" ? " · A+B" : " · Broker") : ""}{p.upload_batch_id ? ` · ${p.upload_batch_id.slice(0, 4)}` : ""}</span>}
    </span>
  ) },
  { id: "amount-paid", label: "Amount paid", align: "right", render: (p) => money(p.amount_paid) },
  {
    id: "outstanding",
    label: "Outstanding",
    align: "right",
    render: (p) => <span className={cn((p.outstanding ?? 0) > 0 && "font-semibold text-orange-300")}>{money(p.outstanding)}</span>,
  },
  {
    id: "document",
    label: "Policy copy",
    render: (p) =>
      p.has_file ? (
        <a
          href={`/api/policies/${p.id}/file?download=true`}
          onClick={(e) => e.stopPropagation()}
          data-testid={`policy-download-${p.id}`}
          className="inline-flex items-center gap-1 text-xs text-sky-400 hover:underline"
        >
          <FileDown className="size-3.5" /> Download
        </a>
      ) : (
        <span className="text-xs text-muted-foreground">Not available</span>
      ),
  },
  { id: "uploaded", label: "Uploaded", render: (p) => <span className="text-xs text-muted-foreground">{fmtDateTime(p.created_at)}</span> },
];

// admin only — computed from the commission grid
// Columns shown in the registry table (everyone) and extra admin-only ones; all others are export-only
const TABLE_COLUMNS = ["agent", "insurer", "lob", "risk-start", "customer", "policy-no", "reg-no", "product", "od-premium", "net-premium", "payment-mode", "document", "product-category", "tw-segment"];
const ADMIN_TABLE_COLUMNS = ["intermediary", "comm-receivable", "comm-payable", "comm-paid"];
// sorted on the server (mirrors _PAGE_SORT in backend/routers/policies.py)
const SORTABLE = ["uploaded", "risk-start", "agent", "net-premium", "od-premium", "tp-premium", "total-premium"];

const COMMISSION_COLUMNS: MisColumn[] = [
  { id: "broker", label: "Broker (internal)", render: (p) => txt(p.broker_name) },
  { id: "product-category", label: "Common product", render: (p) => txt(productLabel(p.fields.product_category)) },
  { id: "comm-receivable", label: "Comm. receivable", align: "right", render: (p) => p.commission?.declined
    ? <span data-testid={`policy-declined-flag-${p.id}`} title={p.commission.note ?? undefined} className="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-semibold text-red-600">Declined RTO · ₹0</span>
    : money(p.commission?.receivable) },
  { id: "comm-payable", label: "Comm. payable", align: "right", render: (p) => (
    <span className={cn(p.commission?.capped && "text-amber-300")} title={p.commission?.note ?? undefined}>{money(p.commission?.payable)}</span>
  ) },
  { id: "comm-margin", label: "Margin", align: "right", render: (p) => <span className="text-teal-300">{money(p.commission?.margin)}</span> },
  { id: "comm-paid", label: "Comm. paid", render: (p) =>
    p.commission_paid ? (
      <span className="text-xs text-emerald-300" title={`UTR ${p.commission_utr ?? ""}`}>Paid {p.commission_paid_date} · {p.commission_utr}</span>
    ) : p.commission_statement_no ? (
      <span className="text-xs text-amber-300">In {p.commission_statement_no}</span>
    ) : (
      <span className="text-xs text-muted-foreground">Unpaid</span>
    ) },
];

const PRODUCT_MASTER_CHECK = (p: Policy) => !p.fields.product_category || p.fields.product_category === "Others";
/** Product Master name (drives commission); the text printed on the document is only a hint. Unmatched → warning. */
function productCell(p: Policy) {
  if (["uploaded", "processing", "failed"].includes(p.status)) return txt(null);
  if (PRODUCT_MASTER_CHECK(p))
    return (
      <span data-testid={`policy-product-unmatched-${p.id}`} title={`Not matched to the Product Master — read as "${p.fields.product_name ?? "—"}". Open the policy and pick the product.`}
        className="inline-flex items-center gap-1 text-amber-600"><AlertTriangle className="size-3.5" /> {p.fields.product_name ?? "Needs product"}</span>
    );
  return <span title={p.fields.product_name ? `Read as "${p.fields.product_name}"` : undefined}>{productLabel(p.fields.product_category)}</span>;
}

export default function Policies() {
  const me = useOutletContext<User>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const urlQ = params.get("q") ?? "";
  const [filters, setFilters] = useState<PolicyFilterState>({ ...EMPTY_FILTERS, q: urlQ, broker_id: params.get("broker_id") ?? "" });
  const brokers = useBrokers(me.role !== "agent");
  const policyBrokers = useQuery({ queryKey: ["policy-brokers"], queryFn: () => apiGet<PolicyBroker[]>("/policy-brokers"), enabled: me.role !== "agent" });
  // admin: policies still without a broker (commission can't be worked out until one is set)
  const unassigned = useQuery({
    queryKey: ["policies", "broker_id=none"],
    queryFn: () => apiGet<Policy[]>("/policies?broker_id=none&with_commission=false"),
    enabled: me.role === "admin",
  });
  const unassignedCount = unassigned.data?.length ?? 0;
  const [seenQ, setSeenQ] = useState(urlQ);
  const canSelect = me.role !== "agent";
  // Table view only — the Excel / CSV export keeps every MIS column
  const shownIds = [...TABLE_COLUMNS, ...(me.role !== "agent" ? ["status"] : []), ...(me.role === "admin" ? ADMIN_TABLE_COLUMNS : [])];
  // admin column picker: extra columns, remembered per login (this browser)
  const colKey = `mis-extra-columns:${me.id}`;
  const [extraCols, setExtraCols] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(colKey) ?? "[]") as string[]; } catch { return []; }
  });
  const saveExtraCols = (ids: string[]) => { setExtraCols(ids); localStorage.setItem(colKey, JSON.stringify(ids)); };
  const allCols = [...MIS_COLUMNS, ...COMMISSION_COLUMNS];
  const extraOptions = me.role === "admin" ? allCols.filter((c) => !shownIds.includes(c.id)) : [];
  const columns = allCols.filter((c) => shownIds.includes(c.id) || extraOptions.some((o) => o.id === c.id && extraCols.includes(c.id)));
  const [selected, setSelected] = useState<string[]>([]);
  const [recalcIds, setRecalcIds] = useState<string[] | null>(null);
  if (urlQ !== seenQ) {
    // header search navigated here with a new term — adopt it
    setSeenQ(urlQ);
    setFilters((f) => ({ ...f, q: urlQ }));
  }
  const qs = filterQuery(filters);
  const tabQs = filterQuery({ ...filters, status: "" });
  const tabStats = useQuery({ queryKey: ["stats", "mis-tabs", tabQs], queryFn: () => apiGet<Stats>(`/stats?${tabQs}`) });
  const ts = tabStats.data;
  const STATUS_TABS: [string, string, number | undefined][] = [
    ["", "All", ts?.total], ["extracted", "Pending review", ts?.extracted], ["flagged", "Flagged", ts?.flagged],
    ["verified", "Verified", ts?.verified], ["failed", "OCR failed", ts?.failed], ["processing", "In OCR", ts?.processing],
  ];
  const meta = useMeta();
  const agents = useAgentOptions(me.role !== "agent");

  const qc = useQueryClient();
  // server-side pages: any filter / search change (new qs) or page-size change goes back to page 1
  const [pageSize, setPageSize] = useState(20);
  // admin column sort (server-side, across every matching policy); null = newest upload first
  const [sort, setSort] = useState<{ id: string; dir: "asc" | "desc" } | null>(null);
  const sortQs = sort ? `&sort=${sort.id}&dir=${sort.dir}` : "";
  const toggleSort = (id: string) => setSort((s) => (s?.id !== id ? { id, dir: id === "agent" ? "asc" : "desc" } : { id, dir: s.dir === "asc" ? "desc" : "asc" }));
  const viewKey = qs + sortQs;
  const [pageState, setPageState] = useState({ qs: viewKey, page: 1 });
  if (pageState.qs !== viewKey) setPageState({ qs: viewKey, page: 1 }); // filters / search / sort changed → page 1 (also when changed back)
  const page = pageState.qs === viewKey ? pageState.page : 1;
  const goTo = (n: number) => { setPageState({ qs: viewKey, page: n }); setSelected([]); };
  const pageQs = `${qs ? `${qs}&` : ""}page=${page}&page_size=${pageSize}${sortQs}`;
  const policies = useQuery({
    queryKey: ["policies", "page", pageQs],
    queryFn: () => apiGet<PolicyPage>(`/policies/page?${pageQs}`),
    placeholderData: (prev) => prev,
  });
  // While uploads are being read, poll only their status (light) and reload the list once one finishes,
  // instead of reloading the whole list (with commission for every policy) every 3 s.
  const reading = (s: Policy["status"]) => s === "processing" || s === "uploaded";
  const pendingIds = (policies.data?.items ?? []).filter((p) => reading(p.status)).map((p) => p.id).slice(0, 100);
  useQuery({
    queryKey: ["policy-statuses", pendingIds.join(",")],
    queryFn: async () => {
      const st = await apiGet<{ id: string; status: Policy["status"] }[]>(`/policies/statuses?ids=${pendingIds.join(",")}`);
      const still = new Set(st.filter((s) => reading(s.status)).map((s) => s.id));
      if (pendingIds.some((id) => !still.has(id))) await qc.invalidateQueries({ queryKey: ["policies"] });
      return st;
    },
    enabled: pendingIds.length > 0,
    refetchInterval: 3000,
  });
  const rows = policies.isError ? [] : policies.data?.items ?? [];
  const total = policies.isError ? 0 : policies.data?.total_premium ?? 0;
  const count = policies.isError ? 0 : policies.data?.total ?? 0;
  const pages = policies.data?.pages ?? 1;
  const shownPage = policies.data?.page ?? page;
  const first = count ? (pageSize ? (shownPage - 1) * pageSize + 1 : 1) : 0;
  const last = pageSize ? Math.min(count, shownPage * pageSize) : count;
  // page numbers: first, last, and two either side of the current page
  const pageNums = Array.from({ length: pages }, (_, i) => i + 1).filter((n) => n === 1 || n === pages || Math.abs(n - shownPage) <= 2);

  const set = (k: keyof PolicyFilterState) => (v: string) => setFilters((f) => ({ ...f, [k]: v }));
  const exportHref = (format: "csv" | "xlsx", part = 1) => `/api/mis/export?format=${format}${qs ? `&${qs}` : ""}${part > 1 ? `&part=${part}` : ""}`;
  // big registries export in parts of `cap` rows so one download never ties up the server
  const exportInfo = useQuery({ queryKey: ["mis-export-info", qs], queryFn: () => apiGet<ExportInfo>(`/mis/export/info${qs ? `?${qs}` : ""}`) });
  const parts = exportInfo.data?.parts ?? 1;

  const selectedAgent = agents.data?.find((a) => a.id === filters.agent_id);
  const exportScope =
    me.role === "agent"
      ? "Your policy MIS"
      : selectedAgent
        ? `MIS for ${selectedAgent.full_name}`
        : me.role === "admin"
          ? "Overall system MIS"
          : `Branch / team MIS (${me.branch})`;

  return (
    <div className="space-y-4 animate-rise">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-heading text-[26px] font-medium tracking-tight text-[#0B1B3F]">Policy MIS</h2>
          <p data-testid="mis-export-scope" className="mt-1 text-sm text-muted-foreground">
            Export scope: <span className="text-foreground">{exportScope}</span> · current filters apply
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {me.role === "admin" && <BusinessTypeReclassify />}
          {extraOptions.length > 0 && <ColumnPicker options={extraOptions} value={extraCols.filter((id) => extraOptions.some((o) => o.id === id))} onChange={saveExtraCols} />}
          <a href={exportHref("csv")} data-testid="export-mis-csv" className={cn(buttonVariants({ variant: "outline" }), "rounded-full border-[#1D3FD1] text-[#1D3FD1] hover:bg-[#EEF2FF]")}>
            <Download className="size-4" /> CSV
          </a>
          <a href={exportHref("xlsx")} data-testid="export-mis-xlsx" className={cn(buttonVariants(), "rounded-full bg-[#1D3FD1] text-white hover:bg-[#1733B0]")}>
            <FileSpreadsheet className="size-4" /> Excel{parts > 1 ? " · part 1" : ""}
          </a>
        </div>
        {parts > 1 && (
          <div data-testid="export-mis-parts" className="flex w-full flex-wrap items-center justify-end gap-1.5 text-xs text-muted-foreground">
            {exportInfo.data?.total.toLocaleString("en-IN")} policies · {exportInfo.data?.cap.toLocaleString("en-IN")} per file — more parts:
            {Array.from({ length: parts - 1 }, (_, i) => i + 2).map((n) => (
              <span key={n} className="inline-flex gap-1">
                <a href={exportHref("xlsx", n)} data-testid={`export-mis-xlsx-part-${n}`} className="text-sky-400 hover:underline">Excel {n}</a>
                <a href={exportHref("csv", n)} data-testid={`export-mis-csv-part-${n}`} className="text-sky-400 hover:underline">CSV {n}</a>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" data-testid="policies-status-tabs">
        {STATUS_TABS.map(([key, label, n]) => (
          <button key={key || "all"} type="button" role="tab" aria-selected={filters.status === key} data-testid={`policies-tab-${key || "all"}`}
            onClick={() => setFilters((f) => ({ ...f, status: key }))}
            className={cn("rounded-full border px-4 py-1.5 text-[13px] transition-colors duration-150",
              filters.status === key ? "border-[#1D3FD1] bg-[#1D3FD1] font-semibold text-white shadow-[0_4px_12px_-4px_rgba(29,63,209,0.5)]" : "border-[#DCE4F5] bg-white text-[#334155] hover:bg-[#EEF2FF]")}>
            {label}{n != null && <span className="ml-1 tabular" data-testid={`policies-tab-${key || "all"}-count`}>({n.toLocaleString("en-IN")})</span>}
          </button>))}
      </div>

      <div className="nx-card flex flex-wrap items-center gap-3 p-4">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            data-testid="policies-search-input"
            value={filters.q}
            onChange={(e) => set("q")(e.target.value)}
            placeholder="Policy no., insured name, vehicle no."
            className="pl-8"
          />
        </div>
        <SimpleSelect
          value={filters.status}
          onChange={set("status")}
          allLabel="All statuses"
          placeholder="Status"
          testId="policies-status-filter"
          options={Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label }))}
        />
        <SimpleSelect
          value={filters.insurer}
          onChange={set("insurer")}
          allLabel="All companies"
          placeholder="Insurance company"
          testId="policies-insurer-filter"
          className="min-w-44"
          options={(meta.data?.insurers ?? []).map((i) => ({ value: i, label: i }))}
        />
        {canSelect && (
          <Button variant={filters.status === "failed" ? "default" : "outline"} size="sm" data-testid="policies-ocr-failed-button"
            onClick={() => setFilters((f) => ({ ...f, status: f.status === "failed" ? "" : "failed" }))} title="All OCR-failed uploads of every partner / back-office user — open one to Re-OCR or capture the MIS">
            <AlertTriangle className="size-3.5" /> OCR failed
          </Button>
        )}
        <SimpleSelect
          value={filters.lob}
          onChange={set("lob")}
          allLabel="All LOBs"
          placeholder="LOB"
          testId="policies-lob-filter"
          options={(meta.data?.lobs ?? []).map((l) => ({ value: l, label: l }))}
        />
        <SimpleSelect
          value={filters.business_type}
          onChange={set("business_type")}
          allLabel="All business types"
          placeholder="Business type"
          testId="policies-business-type-filter"
          className="min-w-40"
          options={[...(meta.data?.business_types ?? []).map((b) => ({ value: b, label: b })), { value: "review_required", label: "Review required" }]}
        />
        <SimpleSelect
          value={filters.product}
          onChange={set("product")}
          allLabel="All products"
          placeholder="Product"
          testId="policies-product-filter"
          className="min-w-40"
          searchable
          options={(meta.data?.products ?? []).map((b) => ({ value: b, label: b }))}
        />
        <SimpleSelect
          value={filters.payment_mode}
          onChange={set("payment_mode")}
          allLabel="All payment modes"
          placeholder="Payment mode"
          testId="policies-payment-filter"
          className="min-w-40"
          options={(meta.data?.payment_modes ?? []).map((m) => ({ value: m, label: m }))}
        />
        {me.role !== "agent" && (
          <SimpleSelect
            value={filters.policy_broker_id}
            onChange={set("policy_broker_id")}
            allLabel="All brokers on policy"
            placeholder="Broker on policy"
            testId="policies-policy-broker-filter"
            searchable
            className="min-w-48"
            options={[{ value: "review", label: "To verify" }, { value: "none", label: "Not linked yet" },
              ...(policyBrokers.data ?? []).map((b) => ({ value: b.id, label: `${b.name} · ${b.code}` }))]}
          />
        )}
        {me.role !== "agent" && (
          <SimpleSelect
            value={filters.broker_id}
            onChange={set("broker_id")}
            allLabel="All brokers"
            placeholder="Broker"
            testId="policies-broker-filter"
            searchable
            className="min-w-44"
            options={[{ value: "none", label: "Not assigned yet" }, ...(brokers.data ?? []).map((b) => ({ value: b.id, label: b.name }))]}
          />
        )}
        {me.role !== "agent" && (
          <SimpleSelect
            value={filters.agent_id}
            onChange={set("agent_id")}
            allLabel="All partners"
            placeholder="Partner"
            testId="policies-agent-filter"
            searchable
            className="min-w-44"
            options={(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.full_name} · ${a.username.toUpperCase()}` }))}
          />
        )}
        <div className="flex items-center gap-1.5">
          <Input type="date" data-testid="policies-date-from" value={filters.date_from} onChange={(e) => set("date_from")(e.target.value)} className="w-36" aria-label="Uploaded from" />
          <span className="text-xs text-muted-foreground">to</span>
          <Input type="date" data-testid="policies-date-to" value={filters.date_to} onChange={(e) => set("date_to")(e.target.value)} className="w-36" aria-label="Uploaded to" />
        </div>
        <Button variant="ghost" size="sm" data-testid="policies-reset-filters" onClick={() => setFilters(EMPTY_FILTERS)}>
          <RotateCcw className="size-3.5" /> Reset
        </Button>
      </div>

      {me.role === "admin" && <ProductRemap />}

      {me.role === "admin" && unassignedCount > 0 && (
        <div data-testid="unassigned-banner" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3">
          <div className="flex items-center gap-2 text-sm">
            <AlertTriangle className="size-4 shrink-0 text-amber-300" />
            <span>
              <b data-testid="unassigned-count" className="font-mono text-amber-200">{unassignedCount}</b> {unassignedCount === 1 ? "policy has" : "policies have"} no broker — commission and partner restrictions can't apply until one is set.
            </span>
          </div>
          {filters.broker_id === "none" ? (
            <Button size="sm" data-testid="unassigned-select-all" onClick={() => setSelected(rows.map((p) => p.id))}>Select all {rows.length} → set broker</Button>
          ) : (
            <Button size="sm" variant="outline" className="border-amber-500/50 text-amber-200" data-testid="unassigned-show"
              onClick={() => { setFilters({ ...EMPTY_FILTERS, broker_id: "none" }); setSelected([]); }}>
              Show &amp; fix them
            </Button>
          )}
        </div>
      )}
      {canSelect && selected.length > 0 && (
        <div data-testid="policies-selection-bar" className="sticky top-16 z-20 flex flex-wrap items-center gap-3 rounded-xl border border-sky-500/40 bg-card/95 px-4 py-3 shadow-lg backdrop-blur-md animate-rise">
          <span data-testid="policies-selected-count" className="text-sm font-semibold">
            {selected.length} selected
          </span>
          <ReassignAgent policyIds={selected} onDone={() => setSelected([])} testId="bulk-reassign-agent" />
          <BulkBroker policyIds={selected} onDone={() => setSelected([])} />
          {me.role === "admin" && (
            <Button variant="outline" size="sm" onClick={() => setRecalcIds(selected)} data-testid="bulk-recalculate-button">
              <RefreshCw className="size-3.5" /> Recalculate commission
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => setSelected([])} data-testid="policies-clear-selection">
            Clear
          </Button>
        </div>
      )}
      {recalcIds && <RecalcDialog policyIds={recalcIds} onClose={() => setRecalcIds(null)} onDone={() => setSelected([])} />}

      <div className="nx-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#E6ECF7] px-4 py-2.5 text-xs text-muted-foreground">
          <span data-testid="policies-count">
            Showing {first.toLocaleString("en-IN")}–{last.toLocaleString("en-IN")} of {count.toLocaleString("en-IN")} {count === 1 ? "policy" : "policies"}
          </span>
          <span>
            Total premium <span data-testid="policies-total-premium" className="ml-1 font-mono text-foreground tabular">{money(total)}</span>
          </span>
        </div>
        <Table className="whitespace-nowrap text-[13px]">
          <TableHeader className="bg-[#F5F7FC] [&_th]:text-[11px] [&_th]:font-medium [&_th]:uppercase [&_th]:tracking-[0.04em] [&_th]:text-[#475569]">
            <TableRow className="hover:bg-transparent">
              {canSelect && (
                <TableHead className="w-10">
                  <Checkbox
                    data-testid="policies-select-all"
                    aria-label="Select all"
                    checked={rows.length > 0 && selected.length === rows.length}
                    onCheckedChange={(v) => setSelected(v ? rows.map((r) => r.id) : [])}
                  />
                </TableHead>
              )}
              {columns.map((c) => (
                <TableHead key={c.label} className={cn(c.align === "right" && "text-right", c.sticky && "sticky left-0 z-10 bg-card")}>
                  {me.role === "admin" && SORTABLE.includes(c.id) ? (
                    <button type="button" onClick={() => toggleSort(c.id)} data-testid={`policies-sort-${c.id}`} title="Sort by this column (all policies)"
                      className={cn("inline-flex items-center gap-1 transition-colors duration-150 hover:text-foreground", sort?.id === c.id && "text-foreground")}>
                      {c.label}
                      {sort?.id === c.id ? (sort.dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />) : <ArrowUpDown className="size-3 opacity-40" />}
                    </button>
                  ) : c.label}
                </TableHead>
              ))}
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody data-testid="policies-table-body">
            {rows.map((p) => (
              <TableRow
                key={p.id}
                data-testid={`policy-row-${p.id}`}
                data-partial={isPartial(p) || undefined}
                className={cn("group transition-colors duration-150", isPartial(p) && "bg-yellow-400/[0.07] shadow-[inset_3px_0_0_0_rgb(250_204_21)]")}
              >
                {canSelect && (
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      data-testid={`policy-select-${p.id}`}
                      aria-label="Select policy"
                      checked={selected.includes(p.id)}
                      onCheckedChange={(v) => setSelected((s) => (v ? [...s, p.id] : s.filter((x) => x !== p.id)))}
                    />
                  </TableCell>
                )}
                {columns.map((c) => (
                  <TableCell
                    key={c.label}
                    data-testid={`policy-cell-${c.id}`}
                    className={cn(
                      c.align === "right" && "text-right font-mono tabular",
                      c.mono && "font-mono text-xs",
                      c.sticky && "sticky left-0 z-10 bg-card transition-colors duration-150 group-hover:bg-muted",
                    )}
                  >
                    {c.render(p)}
                  </TableCell>
                ))}
                <TableCell className="text-right">
                  <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs" onClick={() => navigate(`/policies/${p.id}`)} data-testid={`policy-view-${p.id}`}>
                    <Eye className="size-3.5" /> View
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {!policies.isLoading && rows.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columns.length + (canSelect ? 2 : 1)} className="py-12 text-center text-sm text-muted-foreground">
                  No policies match these filters.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        <div data-testid="policies-pagination" className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            Rows per page
            <SimpleSelect
              value={String(pageSize)}
              onChange={(v) => { setPageSize(Number(v)); goTo(1); }}
              placeholder="Rows"
              testId="policies-page-size"
              className="w-24"
              searchable={false}
              options={[{ value: "20", label: "20" }, { value: "50", label: "50" }, { value: "100", label: "100" }, { value: "0", label: "All" }]}
            />
            {policies.isFetching && <span data-testid="policies-page-loading">Loading…</span>}
          </div>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" disabled={shownPage <= 1} onClick={() => goTo(shownPage - 1)} data-testid="policies-page-prev">Previous</Button>
            {pageNums.map((n, i) => (
              <span key={n} className="inline-flex items-center gap-1">
                {i > 0 && n - pageNums[i - 1] > 1 && <span className="px-1">…</span>}
                <Button variant={n === shownPage ? "default" : "ghost"} size="sm" className="min-w-8 px-2" onClick={() => goTo(n)}
                  aria-current={n === shownPage ? "page" : undefined} data-testid={`policies-page-${n}`}>{n}</Button>
              </span>
            ))}
            <Button variant="outline" size="sm" disabled={shownPage >= pages} onClick={() => goTo(shownPage + 1)} data-testid="policies-page-next">Next</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
