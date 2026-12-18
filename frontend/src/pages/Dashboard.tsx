import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import {
  AlertTriangle, CheckCircle2, CloudUpload, Eye, FileStack, ScanLine, XCircle,
} from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/StatusBadge";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiGet } from "@/lib/api";
import { useMeta } from "@/lib/auth";
import { compactInr, filterQuery, fmtDate, money } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { AgentRateCard, DashboardCompare, DashView, GroupStat, Policy, QueuePage, Stats, User } from "@/lib/types";
import { AsOfInput, CompareSelect, Delta, Labeled, PeriodStrip, istToday } from "@/components/DashPeriod";
import { RateAlerts } from "@/components/RateAlerts";
import { PartnerRateChanges } from "@/components/PartnerRateChanges";
import { HoldNotice } from "@/components/HoldNotice";
import { MissingPayablesAlert } from "@/components/MissingPayablesAlert";
import { ApprovalAlert } from "@/components/ApprovalAlert";
import { productLabel } from "@/lib/productNames";

const LOW_NET = 10000; // partners below this net premium are highlighted
const BAR_COLORS = ["#1D3FD1", "#2B4FE0", "#3D63EA", "#5277F0", "#6A8BF4", "#86A1F7", "#A3B8FA", "#BFCEFC"];
const AGE_COLORS = ["#1D3FD1", "#3D63EA", "#6A8BF4", "#93ACF8", "#BFCEFC", "#DCE4FD"];

const pct = (v: number, total: number) => (total > 0 ? Math.round((v / total) * 1000) / 10 : 0);
type ChartRow = GroupStat & { share: number; tag: string };

type DashFilters = { branch: string; product: string; insurer: string };
const NO_FILTERS: DashFilters = { branch: "", product: "", insurer: "" };
function filtersToQuery(f: DashFilters): string {
  return filterQuery({ branch: f.branch, product: f.product, insurer: f.insurer } as Record<string, string>);
}

/** Re-renders when the IST calendar day changes, so "Current Month" rolls over to the new month by itself. */
function useIstDay(): string {
  const [day, setDay] = useState(istToday);
  useEffect(() => {
    const t = setInterval(() => setDay((d) => (istToday() !== d ? istToday() : d)), 60_000);
    return () => clearInterval(t);
  }, []);
  return day;
}

/* ---------- small building blocks ---------- */
function Card({ title, subtitle, action, children, testId, className }: { title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode; testId: string; className?: string }) {
  return (
    <section data-testid={testId} className={cn("nx-card min-w-0 p-4 sm:p-5", className)}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold uppercase tracking-[0.06em] text-[#0B1B3F]">{title}</h3>
          {subtitle && <p className="mt-0.5 truncate text-xs text-[#64748B]" data-testid={`${testId}-subtitle`}>{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function ViewLink({ to, testId, label = "View Details" }: { to: string; testId: string; label?: string }) {
  return <Link to={to} data-testid={testId} className="shrink-0 text-xs font-semibold text-[#1D3FD1] transition-colors duration-150 hover:text-[#0B1B3F] hover:underline">{label}</Link>;
}

function Empty() {
  return <div className="grid h-40 place-items-center text-sm text-muted-foreground">No data yet</div>;
}

const ICON_TONES = {
  green: "bg-[#F0FDF4] text-[#16A34A]", blue: "bg-[#EFF6FF] text-[#2563EB]", orange: "bg-[#FFF7ED] text-[#EA580C]",
  purple: "bg-[#F5F3FF] text-[#7C3AED]", teal: "bg-[#F0FDFA] text-[#0D9488]", amber: "bg-[#FFFBEB] text-[#D97706]",
} as const;
type Tone = keyof typeof ICON_TONES;

function Kpi({ label, value, desc, testId, delta, vsLine }: { label: string; value: string; desc?: string; testId: string; delta?: React.ReactNode; vsLine?: string }) {
  return (
    <div className="nx-card flex h-full min-w-0 flex-col p-4 transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[0_10px_28px_-12px_rgba(29,63,209,0.28)]" data-testid={`${testId}-card`}>
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 text-[13px] leading-tight text-[#334155]">{label}</span>
        {delta}
      </div>
      <span data-testid={testId} className="mt-2 font-heading text-[26px] font-semibold leading-none tracking-tight text-[#0B1B3F] tabular">{value}</span>
      {desc && <p className="mt-2.5 text-[12px] leading-snug text-[#64748B]">{desc}</p>}
      {vsLine && <p className="mt-auto pt-2 text-[11px] text-[#94A3B8]" data-testid={`${testId}-vs`}>{vsLine}</p>}
    </div>
  );
}

/** Premium (or policy-count) trend for the selected period, previous period dashed — real /dashboard/compare series. */
function PremiumTrend({ d }: { d: DashboardCompare | undefined }) {
  const [metric, setMetric] = useState<"net_premium" | "policies">("net_premium");
  const money_ = metric === "net_premium";
  const fmt = (v: number) => (money_ ? compactInr(v) : String(v));
  const rows = (d?.series ?? []).map((r) => ({ label: r.label, cur: r[metric], prev: money_ ? r.prev_net_premium : r.prev_policies, prev_label: r.prev_label }));
  const empty = !rows.length || rows.every((r) => !r.cur && !r.prev);
  return (
    <Card title="Premium Trend" subtitle={d && `${d.chart_period?.label ?? ""} vs ${d.chart_compare?.label ?? "—"}`} testId="chart-premium-trend"
      action={<div className="flex rounded-full border border-[#DCE4F5] p-0.5 text-[11px]" data-testid="trend-metric-toggle">
        {(["net_premium", "policies"] as const).map((m) => <button key={m} type="button" data-testid={`trend-metric-${m}`} onClick={() => setMetric(m)}
          className={cn("rounded-full px-2.5 py-1 font-semibold transition-colors duration-150", metric === m ? "bg-[#1D3FD1] text-white" : "text-[#334155] hover:bg-[#EEF2FF]")}>{m === "policies" ? "Policies" : "Premium"}</button>)}
      </div>}>
      {empty ? <div className="grid h-64 place-items-center text-sm text-muted-foreground" data-testid="trend-empty">No business in this period yet</div> : (
        <div className="h-64" data-testid="trend-plot">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="#EEF2F7" />
              <XAxis dataKey="label" stroke="#64748B" fontSize={10} tickLine={false} axisLine={{ stroke: "#CBD5E1" }} minTickGap={14} />
              <YAxis tickFormatter={fmt} stroke="#64748B" fontSize={10} width={60} tickLine={false} axisLine={false} allowDecimals={false} />
              <Tooltip content={({ active, payload }) => {
                const r = active && (payload?.[0]?.payload as (typeof rows)[number] | undefined);
                if (!r) return null;
                return <div className="rounded-lg border bg-white px-3 py-2 text-xs shadow-md">
                  <div><b>{r.label}:</b> {r.cur == null ? "—" : fmt(r.cur)}</div>
                  <div className="text-[#64748B]">{r.prev_label ?? "Previous"}: {r.prev == null ? "—" : fmt(r.prev)}</div></div>;
              }} />
              <Line type="monotone" dataKey="prev" stroke="#A5B4FC" strokeWidth={1.5} strokeDasharray="4 4" dot={false} connectNulls />
              <Line type="monotone" dataKey="cur" stroke="#1D3FD1" strokeWidth={2.5} dot={{ r: 3.5, fill: "#1D3FD1", strokeWidth: 0 }} activeDot={{ r: 5 }} connectNulls={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>)}
      <div className="mt-2 flex gap-4 text-[11px] text-[#64748B]"><span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-[#1D3FD1]" />Current</span>
        <span className="flex items-center gap-1.5"><span className="h-0 w-4 border-t border-dashed border-[#A5B4FC]" />Comparison</span></div>
    </Card>
  );
}

type Task = { key: string; text: string; count: number; to: string; urgent?: boolean };
/** Pending tasks built from live counts: policy review/OCR (period) + issuance queue buckets (all open). */
function PendingTasks({ tasks, loading }: { tasks: Task[]; loading: boolean }) {
  return (
    <section className="min-w-0" data-testid="pending-tasks">
      <h3 className="mb-2 px-1 text-[12px] font-semibold uppercase tracking-[0.08em] text-[#475569]">Pending Tasks</h3>
      <div className="flex flex-col gap-2.5">
        {loading && <div className="h-20 animate-pulse rounded-xl bg-[#EEF2F7]" />}
        {!loading && !tasks.length && <div className="rounded-xl border border-[#BBF7D0] bg-white px-4 py-5 text-sm text-[#166534]" data-testid="pending-tasks-empty">All caught up — nothing waiting on you.</div>}
        {tasks.map((t) => (
          <Link key={t.key} to={t.to} data-testid={`task-${t.key}`}
            className={cn("group flex items-center gap-3 rounded-xl border bg-white px-3.5 py-3 transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-md",
              t.urgent ? "border-[#FCA5A5]" : "border-[#BFD0FA]")}>
            <span className={cn("grid size-7 shrink-0 place-items-center rounded-full border-2 text-[12px] font-bold", t.urgent ? "border-[#DC2626] text-[#DC2626]" : "border-[#1D3FD1] text-[#1D3FD1]")}>{t.urgent ? "!" : "i"}</span>
            <span className="min-w-0 flex-1 text-[13px] leading-snug text-[#0B1B3F]"><b className="tabular" data-testid={`task-${t.key}-count`}>{t.count}</b> {t.text}</span>
            <span className="shrink-0 text-[12px] font-semibold text-[#1D3FD1] group-hover:underline">View Details</span>
          </Link>))}
      </div>
    </section>
  );
}

/** Horizontal bars: label · bar · value. Hover a row for net premium, policy count and share. */
function HBars({ data, value, testId, lowBelow, prev }: { data: GroupStat[]; value: "share" | "premium"; testId: string; lowBelow?: number; prev?: GroupStat[] }) {
  const before = useMemo(() => new Map((prev ?? []).map((p) => [p.label, p.premium])), [prev]);
  const rows: ChartRow[] = useMemo(() => {
    // include rows that only had business in the comparison period, so a drop to zero is visible
    const all = [...data, ...(prev ?? []).filter((p) => !data.some((d) => d.label === p.label)).map((p) => ({ label: p.label, count: 0, premium: 0 }))];
    const total = all.reduce((a, d) => a + d.premium, 0);
    return all.sort((a, b) => b.premium - a.premium || (before.get(b.label) ?? 0) - (before.get(a.label) ?? 0)).map((d) => { const share = pct(d.premium, total); return { ...d, share, tag: `${compactInr(d.premium)} · ${share}%` }; });
  }, [data, prev, before]);
  const max = Math.max(1, ...rows.map((r) => r.premium));
  if (!rows.length) return <Empty />;
  return (
    <ul data-testid={testId} className="max-h-56 space-y-2.5 overflow-y-auto pr-1">
      {rows.map((r, i) => {
        const low = lowBelow != null && r.premium < lowBelow;
        return (
          <li key={r.label} className={cn("grid items-center gap-3 text-[13px]", prev ? "grid-cols-[minmax(0,7.5rem)_1fr_auto_4.5rem]" : "grid-cols-[minmax(0,7.5rem)_1fr_auto]")} data-testid={`${testId}-row-${i}`}
            title={`${productLabel(r.label)}\nNet premium: ${money(r.premium)}${low ? ` (below ${compactInr(lowBelow!)})` : ""}${prev ? `\nComparison: ${money(before.get(r.label) ?? 0)}` : ""}\nPolicies: ${r.count}\nShare of net premium: ${r.share}%`}>
            <span className="min-w-0 truncate text-[#0F2747]">{productLabel(r.label)}
              {prev && <span className="block truncate text-[10px] text-[#64748B]" data-testid={`${testId}-vs-${i}`}>vs {compactInr(before.get(r.label) ?? 0)} · {(() => { const d = r.premium - (before.get(r.label) ?? 0); return `${d > 0 ? "+" : d < 0 ? "−" : "±"}${compactInr(Math.abs(d))}`; })()}</span>}
            </span>
            <span className="h-3.5 overflow-hidden rounded-sm bg-[#F1F5F9]">
              <span className="block h-full rounded-sm transition-[width] duration-500" style={{ width: `${Math.max(2, (r.premium / max) * 100)}%`, background: low ? "#DC2626" : BAR_COLORS[i % BAR_COLORS.length] }} />
            </span>
            <span className="w-16 text-right font-mono text-xs text-[#0F2747] tabular">{value === "share" ? `${r.share}%` : compactInr(r.premium)}</span>
            {prev && <Delta cur={r.premium} prev={before.get(r.label) ?? 0} isMoney compact testId={`${testId}-delta-${i}`} />}
          </li>
        );
      })}
    </ul>
  );
}

function ChartTip({ active, payload }: { active?: boolean; payload?: { payload: ChartRow }[] }) {
  const d = active && payload?.[0]?.payload;
  if (!d) return null;
  return (
    <div className="rounded-lg border border-border bg-white px-3 py-2 text-xs text-[#0F2747] shadow-md">
      <div className="mb-1 font-semibold">{d.label}</div>
      <div>Net premium: <b className="font-mono">{money(d.premium)}</b></div>
      {"before" in d && <div>Comparison: <b className="font-mono">{money((d as ChartRow & { before: number }).before)}</b></div>}
      <div>Policies: <b className="font-mono">{d.count}</b></div>
      <div>Share of net premium: <b className="font-mono">{d.share}%</b></div>
    </div>
  );
}

function AgeChart({ data, prev }: { data: GroupStat[]; prev?: GroupStat[] }) {
  const rows: (ChartRow & { before: number })[] = useMemo(() => {
    const labels = [...data.map((d) => d.label), ...(prev ?? []).map((p) => p.label).filter((l) => !data.some((d) => d.label === l))];
    const total = data.reduce((a, d) => a + d.premium, 0);
    return labels.map((l) => {
      const d = data.find((x) => x.label === l) ?? { label: l, count: 0, premium: 0 };
      const before = prev?.find((x) => x.label === l)?.premium ?? 0;
      const share = pct(d.premium, total);
      const g = prev ? (before === 0 ? (d.premium ? "New" : "") : `${d.premium >= before ? "▲" : "▼"}${Math.abs(((d.premium - before) / before) * 100).toFixed(0)}%`) : "";
      return { ...d, share, before, tag: `${compactInr(d.premium)}${g ? ` ${g}` : ""}` };
    });
  }, [data, prev]);
  if (!rows.length) return <Empty />;
  return (
    <div data-testid="chart-by-vehicle-age-plot" className="h-56">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 22, right: 6, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="#E2E8F0" />
          <XAxis dataKey="label" interval={0} stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} />
          <YAxis tickFormatter={(v: number) => compactInr(v)} stroke="#64748B" fontSize={10} width={70} tickLine={false} axisLine={false} />
          <Tooltip cursor={{ fill: "rgba(22,163,74,0.06)" }} content={<ChartTip />} />
          {prev && <Bar dataKey="before" name="Comparison" radius={[5, 5, 0, 0]} maxBarSize={26} fill="#CBD5E1" isAnimationActive />}
          <Bar dataKey="premium" name="Current" radius={[5, 5, 0, 0]} maxBarSize={42} isAnimationActive>
            {rows.map((d, i) => <Cell key={d.label} fill={AGE_COLORS[i % AGE_COLORS.length]} />)}
            <LabelList dataKey="tag" position="top" fontSize={10} fill="#0F2747" fontWeight={600} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function StatusDonut({ s, p, vs }: { s: Stats | undefined; p?: Stats | null; vs?: string }) {
  const total = s?.total ?? 0;
  const parts = s
    ? [
        { key: "verified", label: "Verified", value: s.verified, before: p?.verified, good: "up" as const, color: "#16A34A" },
        { key: "pending", label: "Pending Review", value: s.extracted + s.flagged, before: p ? p.extracted + p.flagged : undefined, good: "down" as const, color: "#F59E0B" },
        { key: "failed", label: "OCR Failed", value: s.failed, before: p?.failed, good: "down" as const, color: "#DC2626" },
        ...(s.processing ? [{ key: "processing", label: "In OCR", value: s.processing, before: p?.processing, good: "down" as const, color: "#38BDF8" }] : []),
      ]
    : [];
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div className="flex flex-wrap items-center gap-6">
      <div className="relative size-40 shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={shown.length ? shown : [{ key: "none", label: "None", value: 1, color: "#E2E8F0" }]} dataKey="value" nameKey="label" innerRadius="70%" outerRadius="100%" startAngle={90} endAngle={-270} stroke="none" isAnimationActive>
              {(shown.length ? shown : [{ key: "none", color: "#E2E8F0" }]).map((p) => <Cell key={p.key} fill={p.color} />)}
            </Pie>
            {shown.length > 0 && <Tooltip formatter={(v) => [`${v} (${pct(Number(v), total)}%)`, ""]} />}
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
          <div className="font-heading text-2xl font-bold text-[#0F2747] tabular" data-testid="status-donut-total">{total}</div>
          <div className="text-xs text-[#64748B]">Policies</div>
        </div>
      </div>
      <ul className="min-w-40 flex-1 space-y-3 text-[13px]" data-testid="status-legend">
        {parts.map((x) => (
          <li key={x.key} className="flex items-start gap-2.5" data-testid={`status-legend-${x.key}`}>
            <span className="mt-1 size-2.5 shrink-0 rounded-full" style={{ background: x.color }} />
            <span className="flex-1 text-[#0F2747]">{x.label}</span>
            <span className="min-w-24">
              <span className="block font-mono text-xs text-[#0F2747] tabular">{x.value} ({pct(x.value, total)}%)</span>
              <Delta cur={x.value} prev={x.before} good={x.good} compact testId={`status-delta-${x.key}`} />
              {vs && x.before != null && <span className="block text-[11px] text-[#64748B]" data-testid={`status-vs-${x.key}`}>vs {x.before} ({x.value - x.before > 0 ? "+" : x.value - x.before < 0 ? "−" : "±"}{Math.abs(x.value - x.before)})</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ago(iso: string): string {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return d < 30 ? `${d} day${d === 1 ? "" : "s"} ago` : fmtDate(iso);
}

const ACTIVITY: Record<string, [string, typeof FileStack, Tone]> = {
  verified: ["Policy verified", CheckCircle2, "green"], extracted: ["OCR completed — pending review", ScanLine, "blue"],
  flagged: ["Policy flagged for review", AlertTriangle, "amber"], failed: ["OCR failed", XCircle, "orange"],
  processing: ["OCR running", ScanLine, "blue"], uploaded: ["Policy uploaded", CloudUpload, "green"], duplicate: ["Duplicate rejected", XCircle, "orange"],
};

/** Latest policy events, from the same recent-policies list the table uses (no extra data source). */
function RecentActivity({ items }: { items: Policy[] }) {
  if (!items.length) return <Empty />;
  return (
    <ol className="relative space-y-3.5 before:absolute before:bottom-2 before:left-[15px] before:top-2 before:w-px before:bg-[#E2E8F0]" data-testid="recent-activity-list">
      {items.slice(0, 5).map((p) => {
        const [label, Icon, tone] = ACTIVITY[p.status] ?? ["Policy uploaded", CloudUpload, "green"];
        const when = p.status === "verified" && p.verified_at ? p.verified_at : p.updated_at || p.created_at;
        return (
          <li key={p.id} className="relative flex gap-3" data-testid={`recent-activity-${p.id}`}>
            <span className={cn("z-10 grid size-8 shrink-0 place-items-center rounded-full ring-4 ring-white", ICON_TONES[tone])}><Icon className="size-4" /></span>
            <div className="min-w-0 text-xs">
              <div className="font-semibold text-[#0F2747]">{label}</div>
              <div className="truncate text-[#64748B]">{p.fields.vehicle_reg_no ?? p.fields.policy_number ?? p.file_name ?? "Policy"} · {ago(when)}</div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

type TabKey = "" | "extracted" | "failed";

export default function Dashboard() {
  const me = useOutletContext<User>();
  const navigate = useNavigate();
  const meta = useMeta();
  const istDay = useIstDay();
  const [asOfPick, setAsOf] = useState<string | null>(null);  // null = today (IST), follows the calendar
  const asOf = asOfPick ?? istDay;
  const [view, setView] = useState<DashView>("mtd");
  const [draft, setDraft] = useState<DashFilters>(NO_FILTERS);
  const [applied, setApplied] = useState<DashFilters>(NO_FILTERS);
  const [tab, setTab] = useState<TabKey>("");
  const [productBy, setProductBy] = useState<"product" | "lob">("product");
  const qs = filtersToQuery(applied);
  const cmpQs = [qs, `as_of=${asOf}`, `view=${view}`].filter(Boolean).join("&");
  const stats = useQuery({ queryKey: ["stats", "compare", cmpQs, istDay], queryFn: () => apiGet<DashboardCompare>(`/dashboard/compare?${cmpQs}`) });
  const cmp = stats.isError ? undefined : stats.data;
  const span = cmp?.period;
  const periodQs = span?.date_from ? `date_from=${span.date_from}&date_to=${span.date_to}` : "";
  const recentQs = [qs, periodQs, "limit=6", tab && `status=${tab}`].filter(Boolean).join("&");
  const recent = useQuery({ queryKey: ["policies", "dashboard-recent", recentQs], queryFn: () => apiGet<Policy[]>(`/policies?${recentQs}`), enabled: !!cmp });
  const activityQs = [qs, periodQs, "limit=6"].filter(Boolean).join("&");
  const activity = useQuery({ queryKey: ["policies", "dashboard-recent", activityQs], queryFn: () => apiGet<Policy[]>(`/policies?${activityQs}`), enabled: !!cmp });
  const queue = useQuery({ queryKey: ["policy-queue", "dashboard-counts"], queryFn: () => apiGet<QueuePage>("/policy-queue?limit=5"), enabled: me.role !== "accounts", refetchInterval: 60_000 });
  const myRates = useQuery({ queryKey: ["my-rates", ""], queryFn: () => apiGet<AgentRateCard>("/commission/my-rates"), enabled: me.role === "agent" });
  const s: Stats | undefined = cmp?.current;
  const p = cmp?.previous ?? null;
  const vs = cmp?.compare?.label;
  const pendingOf = (x: Stats) => x.extracted + x.flagged + x.failed;
  const pending = s ? s.extracted + s.flagged + s.failed : 0;
  const recentRows = recent.isError ? [] : recent.data ?? [];
  const m = meta.data;
  const sel = "h-10 w-full rounded-lg border-[#E2E8F0] bg-white text-[13px] font-medium text-[#0F2747] sm:w-40";
  const pLabel = cmp && `${cmp.period.label} vs ${cmp.compare?.label}`;
  const vsLine = (prev: number | undefined, cur: number, isMoney?: boolean) => {
    if (prev == null || !vs) return undefined;
    const d = cur - prev;
    const f = (n: number) => (isMoney ? compactInr(n) : n.toLocaleString("en-IN"));
    return `vs ${vs} · ${f(prev)} (${d > 0 ? "+" : d < 0 ? "−" : "±"}${f(Math.abs(d))})`;
  };
  const tabs: { key: TabKey; label: string; count?: number }[] = [
    { key: "", label: "All", count: s?.total }, { key: "extracted", label: "Pending Review", count: s?.extracted }, { key: "failed", label: "OCR Failed", count: s?.failed },
  ];

  const tasks: Task[] = [
    { key: "review", text: "uploaded policies need review", count: s ? s.extracted + s.flagged : 0, to: "/policies?status=extracted", urgent: !!s?.flagged },
    { key: "ocr-failed", text: "policies failed OCR — re-upload or key in", count: s?.failed ?? 0, to: "/policies?status=failed", urgent: true },
    { key: "pir-new", text: "new policy issuance requests to pick up", count: queue.data?.counts.new ?? 0, to: "/policy-queue" },
    { key: "pir-working", text: "issuance requests in progress", count: queue.data?.counts.working ?? 0, to: "/policy-queue" },
    { key: "pir-approval", text: "requests waiting for insurer approval", count: queue.data?.counts.waiting_approval ?? 0, to: "/policy-queue" },
    { key: "pir-partner", text: "requests waiting for the partner", count: queue.data?.counts.with_partner ?? 0, to: "/policy-queue", urgent: me.role === "agent" },
    { key: "pir-mis", text: "issued policies awaiting Policy MIS", count: queue.data?.counts.mis_pending ?? 0, to: "/policy-queue" },
  ].filter((t) => t.count > 0);
  const openTasks = tasks.reduce((a, t) => a + t.count, 0);
  const avg = s && s.total ? s.net_premium / s.total : 0;
  const prevAvg = p && p.total ? p.net_premium / p.total : undefined;

  return (
    <div className="space-y-5 animate-rise">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 data-testid="dashboard-greeting" className="font-heading text-[24px] font-medium leading-tight tracking-tight text-[#0B1B3F] sm:text-[28px]">
          Hi {me.full_name.split(" ")[0]}, welcome! {stats.isLoading ? "" : <>You have <span className="font-semibold text-[#1D3FD1]" data-testid="dashboard-open-tasks">{openTasks}</span> open task{openTasks === 1 ? "" : "s"}.</>}
        </h2>
        {cmp && <span className="rounded-full border border-[#DCE4F5] bg-white px-3 py-1 text-[12px] text-[#475569]" data-testid="dashboard-period-chip">{pLabel}</span>}
      </div>

      <div className="nx-card flex flex-wrap items-end gap-x-3 gap-y-2 px-4 py-3" data-testid="dashboard-filters">
        {me.role !== "agent" && (
          <Labeled label="Branch">
            <SimpleSelect value={draft.branch} onChange={(v) => setDraft({ ...draft, branch: v })} allLabel="All Branches" placeholder="All Branches" testId="dashboard-filter-branch" className={sel}
              options={(m?.branches ?? []).map((b) => ({ value: b, label: b }))} />
          </Labeled>
        )}
        <AsOfInput asOf={asOf} setAsOf={(d) => setAsOf(d === istDay ? null : d)} today={istDay} />
        <CompareSelect view={view} setView={setView} className={cn(sel, "sm:w-40")} />
        <Labeled label="Product">
          <SimpleSelect value={draft.product} onChange={(v) => setDraft({ ...draft, product: v })} allLabel="All Products" placeholder="All Products" testId="dashboard-filter-product" className={sel}
            options={(m?.product_categories ?? []).map((p) => ({ value: p, label: p }))} />
        </Labeled>
        <Labeled label="Insurer">
          <SimpleSelect value={draft.insurer} onChange={(v) => setDraft({ ...draft, insurer: v })} allLabel="All Insurers" placeholder="All Insurers" testId="dashboard-filter-insurer" className={sel}
            options={(m?.insurers ?? []).map((p) => ({ value: p, label: p }))} />
        </Labeled>
        <Button onClick={() => setApplied(draft)} className="mt-[22px] h-10 rounded-full bg-[#1D3FD1] px-6 text-[14px] font-semibold text-white shadow-sm transition-colors duration-150 hover:bg-[#1733B0]" data-testid="dashboard-filter-apply">Apply</Button>
      </div>
      {cmp && <PeriodStrip d={cmp} />}

      {me.role === "agent" && <HoldNotice />}
      {me.role === "admin" && <ApprovalAlert />}
      {me.role === "admin" && <MissingPayablesAlert />}
      {myRates.data && <RateAlerts rates={myRates.data.rates} today={myRates.data.as_of} link max={4} />}
      {me.role === "agent" && <PartnerRateChanges max={4} />}

      <div className="grid auto-rows-fr grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7" data-testid="dashboard-kpis">
        <Kpi label="Policies" value={s ? s.total.toLocaleString("en-IN") : "—"} desc={s ? `Uploaded in the period · ${s.processing} still in OCR` : undefined} testId="kpi-total-policies" delta={s && <Delta cur={s.total} prev={p?.total} compact testId="kpi-total-policies-delta" />} vsLine={s && vsLine(p?.total, s.total)} />
        <Kpi label="Net Premium" value={s ? compactInr(s.net_premium) : "—"} desc="OD + TP of all policies, before GST" testId="kpi-net-premium" delta={s && <Delta cur={s.net_premium} prev={p?.net_premium} isMoney compact testId="kpi-net-premium-delta" />} vsLine={s && vsLine(p?.net_premium, s.net_premium, true)} />
        <Kpi label="Gross Premium" value={s ? compactInr(s.gross_premium) : "—"} desc="Total premium including GST" testId="kpi-gross-premium" delta={s && <Delta cur={s.gross_premium} prev={p?.gross_premium} isMoney compact testId="kpi-gross-premium-delta" />} vsLine={s && vsLine(p?.gross_premium, s.gross_premium, true)} />
        <Kpi label="Average Premium" value={s ? compactInr(avg) : "—"} desc="Net premium per policy" testId="kpi-avg-premium" delta={s && <Delta cur={avg} prev={prevAvg} isMoney compact testId="kpi-avg-premium-delta" />} vsLine={s && vsLine(prevAvg, avg, true)} />
        <Kpi label="Pending Review" value={s ? String(pending) : "—"} desc={s ? `${s.flagged} flagged · ${s.failed} OCR failed` : undefined} testId="kpi-pending-review" delta={s && <Delta cur={pendingOf(s)} prev={p ? pendingOf(p) : null} good="down" compact testId="kpi-pending-review-delta" />} vsLine={s && vsLine(p ? pendingOf(p) : undefined, pendingOf(s))} />
        <Kpi label="Verified" value={s ? String(s.verified) : "—"} desc={s && s.total ? `${Math.round((s.verified / s.total) * 100)}% of the period's policies` : "Policies verified into MIS"} testId="kpi-verified" delta={s && <Delta cur={s.verified} prev={p?.verified} compact testId="kpi-verified-delta" />} vsLine={s && vsLine(p?.verified, s.verified)} />
        <Kpi label="Partner Outstanding" value={s ? compactInr(s.outstanding) : "—"} desc={`Carried forward to ${span?.date_to ? fmtDate(span.date_to) : "period end"}`} testId="kpi-agent-outstanding" delta={s && <Delta cur={s.outstanding} prev={p?.outstanding} isMoney good="down" compact testId="kpi-agent-outstanding-delta" />} vsLine={s && vsLine(p?.outstanding, s.outstanding, true)} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,0.85fr)]">
        <PremiumTrend d={cmp} />
        <Card title="Product Wise Performance" subtitle={pLabel && `Net Premium for ${pLabel}`} testId={productBy === "product" ? "chart-by-product" : "chart-by-lob"}
          action={
            <SimpleSelect value={productBy} onChange={(v) => setProductBy(v === "lob" ? "lob" : "product")} placeholder="By Product" testId="product-wise-by" searchable={false}
              className="h-7 w-36 rounded-full text-xs" options={[{ value: "product", label: "By Product" }, { value: "lob", label: "By Line of Business" }]} />
          }>
          <HBars data={(productBy === "product" ? s?.by_product : s?.by_lob) ?? []} value="share" testId="product-wise-bars" prev={p ? (productBy === "product" ? p.by_product : p.by_lob) : undefined} />
        </Card>
        <PendingTasks tasks={tasks} loading={stats.isLoading} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {me.role !== "agent" && (
          <Card title="Partner Performance" subtitle={pLabel && `Net Premium for ${pLabel}`} testId="chart-all-agents" action={<span className="shrink-0 text-[11px] text-[#64748B]" title={`Red bars: below ${compactInr(LOW_NET)} net premium`}>By Net Premium</span>}>
            <HBars data={s?.by_agent ?? []} value="premium" testId="partner-wise-bars" lowBelow={LOW_NET} prev={p?.by_agent} />
          </Card>
        )}
        <Card title="Top Insurers by Premium" subtitle={pLabel && `Net premium for ${pLabel}`} testId="chart-by-insurer" action={<ViewLink to="/policies" testId="insurers-view" />}>
          <HBars data={s?.by_insurer ?? []} value="premium" testId="insurer-bars" prev={p?.by_insurer} />
        </Card>
        <Card title="Recent Activity" testId="recent-activity" action={<ViewLink to="/policies" testId="recent-activity-view" label="View all" />}>
          <RecentActivity items={activity.isError ? [] : activity.data ?? []} />
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Policy Status" subtitle={pLabel && `Policies for ${pLabel}`} testId="chart-policy-status" action={<ViewLink to="/policies" testId="policy-status-view" />}>
          <StatusDonut s={s} p={p} vs={vs} />
        </Card>
        <Card title="Vehicle Age (Motor)" subtitle={pLabel && `Net premium for ${pLabel}`} testId="chart-by-vehicle-age" action={<span className="text-[11px] text-[#64748B]">Net premium</span>}>
          <AgeChart data={s?.by_age ?? []} prev={p?.by_age} />
        </Card>
      </div>

      <section data-testid="recent-policies">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h3 className="font-heading text-[22px] font-medium tracking-tight text-[#0B1B3F]">Recent Policies</h3>
          <Link to={tab ? `/policies?status=${tab}` : "/policies"} className="ml-auto text-xs font-semibold text-[#1D3FD1] hover:underline" data-testid="recent-view-all">View all in Policy MIS</Link>
        </div>
        <div className="mb-3 flex flex-wrap gap-2" role="tablist">
          {tabs.map((t) => (
            <button key={t.key || "all"} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)} data-testid={`recent-tab-${t.key || "all"}`}
              className={cn("rounded-full border px-4 py-1.5 text-[13px] transition-colors duration-150",
                tab === t.key ? "border-[#1D3FD1] bg-[#1D3FD1] font-semibold text-white" : "border-[#DCE4F5] bg-white text-[#334155] hover:bg-[#EEF2FF]")}>
              {t.label}{t.count != null && <span className="ml-1">({t.count})</span>}
            </button>
          ))}
        </div>
        <div className="nx-card overflow-x-auto p-2">
          <table className="w-full min-w-[760px] text-[13px]" data-testid="recent-policies-list">
            <thead className="text-left text-[11px] uppercase tracking-[0.04em] text-[#475569]">
              <tr className="bg-[#F5F7FC]">{["Policy No.", "Customer Name", "Vehicle", "Insurer", "Premium", "Status", "Upload Date", ""].map((h, i) => <th key={h || i} className="px-4 py-2.5 font-medium first:rounded-l-lg last:rounded-r-lg">{h}</th>)}</tr>
            </thead>
            <tbody>
              {recentRows.map((p, i) => (
                <tr key={p.id} data-testid={`recent-policy-${p.id}`} className={cn("transition-colors duration-150 hover:bg-[#EEF2FF]/70", i % 2 === 1 && "bg-[#FAFBFE]")}>
                  <td className="px-4 py-3"><Link to={`/policies/${p.id}`} className="font-medium text-[#1D3FD1] hover:underline">{p.fields.policy_number ?? p.file_name ?? "Untitled"}</Link></td>
                  <td className="max-w-44 truncate px-4 py-3 text-[#1D3FD1]">{p.fields.insured_name ?? "—"}</td>
                  <td className="px-4 py-3 font-mono text-xs">{p.fields.vehicle_reg_no ?? "—"}</td>
                  <td className="max-w-40 truncate px-4 py-3">{p.fields.insurer ?? "Insurer pending"}</td>
                  <td className="px-4 py-3 font-semibold tabular">{money(p.fields.gross_premium)}</td>
                  <td className="px-4 py-3"><StatusBadge status={p.status} /></td>
                  <td className="px-4 py-3 text-xs text-[#64748B]">{fmtDate(p.created_at)}</td>
                  <td className="px-4 py-3 text-right">
                    <Button size="icon-sm" variant="ghost" aria-label="View policy" onClick={() => navigate(`/policies/${p.id}`)} data-testid={`recent-policy-view-${p.id}`}>
                      <Eye className="size-4 text-[#0B1B3F]" />
                    </Button>
                  </td>
                </tr>
              ))}
              {!recent.isLoading && recentRows.length === 0 && (
                <tr><td colSpan={8} className="px-5 py-8 text-center text-sm text-muted-foreground">No policies here yet — upload your first policy.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

