import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { Bar, CartesianGrid, Cell, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useState } from "react";
import { SimpleSelect } from "@/components/SimpleSelect";
import { Input } from "@/components/ui/input";
import { compactInr, money } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { DashboardCompare, DashView, TrendPoint } from "@/lib/types";

export const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

/** % change = (current − comparison) / comparison × 100. No prior value → "New" / "No prior data" (never ÷ 0). */
export function pctChange(cur: number, prev: number | null | undefined): string | null {
  if (prev == null) return null;
  if (prev === 0) return cur === 0 ? "No prior data" : "New";
  return `${cur - prev > 0 ? "+" : ""}${(((cur - prev) / prev) * 100).toFixed(1)}%`;
}

/** Change vs the comparison period: green ↑ when higher, red ↓ when lower, grey — when unchanged. */
export function Delta({ cur, prev, isMoney, vs, testId, compact }: {
  cur: number; prev: number | null | undefined; isMoney?: boolean; vs?: string; testId: string; compact?: boolean; good?: "up" | "down";
}) {
  if (prev == null) return null;
  const diff = Math.round((cur - prev) * 100) / 100;
  const dir = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
  const pctTxt = pctChange(cur, prev) ?? "";
  const fmt = (n: number) => (isMoney ? compactInr(n) : n.toLocaleString("en-IN"));
  const abs = `${diff > 0 ? "+" : diff < 0 ? "−" : "±"}${fmt(Math.abs(diff))}`;
  const Icon = dir === "up" ? ArrowUp : dir === "down" ? ArrowDown : Minus;
  const tone = dir === "up" ? "text-[#16A34A]" : dir === "down" ? "text-[#DC2626]" : "text-[#64748B]";
  const title = `Current ${isMoney ? money(cur) : cur} · Comparison ${isMoney ? money(prev) : prev}${vs ? ` (${vs})` : ""} · Change ${abs}${pctTxt ? ` · ${pctTxt}` : ""}`;
  return (
    <span data-testid={testId} title={title} className={cn("inline-flex flex-wrap items-center gap-x-1.5 text-xs font-semibold tabular", tone)}>
      <span className="inline-flex items-center gap-0.5"><Icon className="size-3.5" data-testid={`${testId}-arrow-${dir}`} />{pctTxt}</span>
      {!compact && <span className="font-medium">({abs})</span>}
      {!compact && vs && <span className="font-normal text-[#64748B]">vs {vs} · {fmt(prev)}</span>}
    </span>
  );
}

const VIEWS: { value: DashView; label: string; hint: string }[] = [
  { value: "date", label: "Date-wise", hint: "Selected date vs the same date last month" },
  { value: "mtd", label: "Month-to-date", hint: "1st to the selected date vs the same days last month" },
  { value: "month", label: "Month-wise", hint: "Last completed month vs the month before" },
  { value: "quarter", label: "Quarter-wise", hint: "Quarter to date vs the same elapsed part of last quarter" },
];

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[12px] font-medium text-[#475569]">{label}</span>
      {children}
    </div>
  );
}
export { Labeled };

export function CompareSelect({ view, setView, className }: { view: DashView; setView: (v: DashView) => void; className?: string }) {
  return (
    <Labeled label="Compare">
      <SimpleSelect testId="period-view" searchable={false} className={className} value={view} placeholder="Compare" onChange={(v) => v && setView(v as DashView)}
        options={VIEWS.map((v) => ({ value: v.value, label: v.label }))} />
    </Labeled>
  );
}

export function AsOfInput({ asOf, setAsOf, today }: { asOf: string; setAsOf: (d: string) => void; today: string }) {
  return (
    <Labeled label="As of">
      <div className="flex items-center gap-1.5">
        <Input type="date" max={today} value={asOf} onChange={(e) => e.target.value && setAsOf(e.target.value > today ? today : e.target.value)} data-testid="period-as-of"
          className="h-10 w-40 rounded-lg border-[#16A34A] bg-white text-[13px] font-medium text-[#0F2747]" />
        {asOf !== today && <button type="button" onClick={() => setAsOf(today)} className="rounded-full bg-[#F1F5F9] px-2.5 py-0.5 text-[11px] font-medium text-[#2563EB] transition-colors duration-150 hover:bg-[#DCFCE7] hover:text-[#166534]" data-testid="period-today">Today</button>}
      </div>
    </Labeled>
  );
}

/** Exact current and comparison date ranges, with day counts and notes for unequal / shortened ranges. */
export function PeriodStrip({ d }: { d: DashboardCompare }) {
  const hint = VIEWS.find((v) => v.value === d.view)?.hint;
  return (
    <div className="card-soft flex flex-wrap items-center gap-x-5 gap-y-1.5 px-4 py-2.5 text-[13px]" data-testid="dashboard-period-strip">
      <span className="text-xs font-semibold uppercase tracking-[0.08em] text-[#64748B]">{VIEWS.find((v) => v.value === d.view)?.label}</span>
      <span><span className="mr-1.5 inline-block size-2.5 rounded-full bg-[#16A34A]" />Current <b className="text-[#0F2747]" data-testid="period-selected-label">{d.period.label}</b> <span className="text-[#64748B]">({d.period.days} day{d.period.days === 1 ? "" : "s"})</span></span>
      <span className="text-[#94A3B8]">vs</span>
      <span><span className="mr-1.5 inline-block size-2.5 rounded-full bg-[#94A3B8]" />Comparison <b className="text-[#0F2747]" data-testid="period-compare-label">{d.compare?.label}</b> <span className="text-[#64748B]">({d.compare?.days} day{d.compare?.days === 1 ? "" : "s"})</span></span>
      {!d.equal_length && <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[11px] font-semibold text-[#92400E]" data-testid="period-unequal">Unequal date ranges</span>}
      <span className="text-xs text-[#64748B]">{hint}</span>
      {d.notes.map((n, i) => <span key={i} className="basis-full text-xs text-[#B45309]" data-testid={`period-note-${i}`}>{n}</span>)}
    </div>
  );
}

/** Daily comparison: current vs comparison lines (days aligned by position) + daily change bars (green up / red down). */
export function TrendCard({ d }: { d: DashboardCompare | undefined }) {
  const [metric, setMetric] = useState<"net_premium" | "policies">("net_premium");
  const isMoney = metric === "net_premium";
  const fmt = (v: number) => (isMoney ? compactInr(v) : String(v));
  const prevKey = metric === "net_premium" ? "prev_net_premium" : "prev_policies";
  const rows = (d?.series ?? []).map((p: TrendPoint) => {
    const cur = p[metric], prev = p[prevKey];
    return { ...p, cur, prev, change: cur != null && prev != null ? Math.round((cur - prev) * 100) / 100 : null, g: cur != null && prev != null ? pctChange(cur, prev) : null };
  });
  const tot = (k: "cur" | "prev") => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  const empty = !rows.length || rows.every((r) => !r.cur && !r.prev);
  const cp = d?.chart_period, cc = d?.chart_compare;
  return (
    <section className="card-soft min-w-0 p-4 sm:p-5" data-testid="chart-trend">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-heading text-[15px] font-bold text-[#0F2747]">Daily Comparison</h3>
          <p className="text-xs text-[#64748B]" data-testid="trend-subtitle">{cp?.label} vs {cc?.label} — day 1 vs day 1, day 2 vs day 2… (“—” = no matching day)</p>
        </div>
        <div className="flex items-center gap-3">
          {!empty && <span className="text-xs text-[#64748B]" data-testid="trend-totals">Total {fmt(tot("cur"))} vs {fmt(tot("prev"))} <Delta cur={tot("cur")} prev={tot("prev")} isMoney={isMoney} compact testId="trend-total-delta" /></span>}
          <SimpleSelect testId="trend-metric" searchable={false} className="h-8 w-36 text-xs" value={metric} placeholder="Metric" onChange={(v) => setMetric(v === "policies" ? "policies" : "net_premium")}
            options={[{ value: "net_premium", label: "Net premium" }, { value: "policies", label: "Policies" }]} />
        </div>
      </div>
      {empty ? <div className="grid h-48 place-items-center text-sm text-muted-foreground" data-testid="trend-empty">No business in either period</div> : (
        <div className="h-64" data-testid="trend-plot">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="#E2E8F0" />
              <XAxis dataKey="label" stroke="#64748B" fontSize={10} tickLine={false} axisLine={false} minTickGap={12} />
              <YAxis tickFormatter={fmt} stroke="#64748B" fontSize={10} width={64} tickLine={false} axisLine={false} allowDecimals={false} />
              <ReferenceLine y={0} stroke="#CBD5E1" />
              <Tooltip content={({ active, payload }) => {
                const r = active && (payload?.[0]?.payload as (typeof rows)[number] | undefined);
                if (!r) return null;
                return (
                  <div className="rounded-lg border bg-white px-3 py-2 text-xs shadow-md">
                    <div><b>{r.label}:</b> {r.cur == null ? "—" : fmt(r.cur)}</div>
                    <div><b>{r.prev_label ?? "No matching day"}:</b> {r.prev == null ? "—" : fmt(r.prev)}</div>
                    {r.change != null && <div className={cn("mt-0.5 font-semibold", r.change > 0 ? "text-[#16A34A]" : r.change < 0 ? "text-[#DC2626]" : "text-[#64748B]")}>
                      {r.change > 0 ? "▲ +" : r.change < 0 ? "▼ −" : "— "}{fmt(Math.abs(r.change))} · {r.g}</div>}
                  </div>
                );
              }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar dataKey="change" name="Daily change (green up / red down)" fill="#86EFAC" maxBarSize={14} isAnimationActive>
                {rows.map((r) => <Cell key={r.key} fill={(r.change ?? 0) >= 0 ? "#86EFAC" : "#FCA5A5"} />)}
              </Bar>
              <Line type="linear" dataKey="cur" name={`Current (${cp?.label ?? ""})`} stroke="#16A34A" strokeWidth={2.2} dot={rows.length < 3} connectNulls={false} isAnimationActive />
              <Line type="linear" dataKey="prev" name={`Comparison (${cc?.label ?? ""})`} stroke="#94A3B8" strokeDasharray="4 3" strokeWidth={1.8} dot={rows.length < 3} connectNulls={false} isAnimationActive />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
