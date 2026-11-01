import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Minus } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useState } from "react";
import { SimpleSelect } from "@/components/SimpleSelect";
import { compactInr, money } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { DashboardCompare, DashView, TrendPoint } from "@/lib/types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
export const addMonth = (ym: string, n: number) => {
  const i = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1 + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
};

/** Change vs the comparison period. `good` = which direction is favourable for this metric. No % when the base is 0. */
export function Delta({ cur, prev, good = "up", isMoney, vs, testId, compact }: {
  cur: number; prev: number | null | undefined; good?: "up" | "down"; isMoney?: boolean; vs?: string; testId: string; compact?: boolean;
}) {
  if (prev == null) return null;
  const diff = Math.round((cur - prev) * 100) / 100;
  const dir = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
  const favourable = dir === "flat" ? null : dir === good;
  const pctTxt = diff === 0 ? "0.0%" : prev === 0 ? "New" : `${diff > 0 ? "+" : ""}${((diff / Math.abs(prev)) * 100).toFixed(1)}%`;
  const abs = `${diff > 0 ? "+" : diff < 0 ? "−" : "±"}${isMoney ? compactInr(Math.abs(diff)) : Math.abs(diff).toLocaleString("en-IN")}`;
  const Icon = dir === "up" ? ArrowUp : dir === "down" ? ArrowDown : Minus;
  const tone = favourable == null ? "text-[#64748B]" : favourable ? "text-[#16A34A]" : "text-[#DC2626]";
  const title = `${isMoney ? money(cur) : cur} now vs ${isMoney ? money(prev) : prev}${vs ? ` in ${vs}` : ""}${prev === 0 && diff !== 0 ? " — no base to compare a % against" : ""}`;
  return (
    <span data-testid={testId} title={title} className={cn("inline-flex flex-wrap items-center gap-x-1.5 text-xs font-semibold tabular", tone)}>
      <span className="inline-flex items-center gap-0.5"><Icon className="size-3.5" data-testid={`${testId}-arrow-${dir}`} />{pctTxt}</span>
      {!compact && <span className="font-medium">({abs})</span>}
      {!compact && vs && <span className="font-normal text-[#64748B]">vs {vs} · {isMoney ? compactInr(prev) : prev.toLocaleString("en-IN")}</span>}
    </span>
  );
}

const VIEWS: { value: DashView; label: string }[] = [{ value: "day", label: "Day-wise" }, { value: "month", label: "Month-wise" }, { value: "quarter", label: "Quarter-wise" }];

function Labeled({ label, children, below }: { label: string; children: React.ReactNode; below?: React.ReactNode }) {
  return (
    <div className="relative flex flex-col gap-1">
      <span className="text-[12px] font-medium text-[#475569]">{label}</span>
      {children}
      {below && <div className="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap">{below}</div>}
    </div>
  );
}
export { Labeled };

/** Month box: ‹ November 2026 › (click the name for the month list / All Time), with the "Current Month" pill under it. */
export function MonthPicker({ month, setMonth, nowMonth, onAllTime }: { month: string; setMonth: (m: string) => void; nowMonth: string; onAllTime: () => void }) {
  const all = month === "all";
  const ym = month === "current" || all ? nowMonth : month;
  const go = (m: string) => setMonth(m >= nowMonth ? "current" : m);
  const y = ym.slice(0, 4);
  const pill = all ? <span className="rounded-full bg-[#EFF6FF] px-2.5 py-0.5 text-[11px] font-medium text-[#2563EB]" data-testid="period-pill">All Time</span>
    : month === "current" ? <span className="rounded-full bg-[#DCFCE7] px-2.5 py-0.5 text-[11px] font-medium text-[#166534]" data-testid="period-pill">Current Month</span>
    : <button type="button" onClick={() => setMonth("current")} className="rounded-full bg-[#F1F5F9] px-2.5 py-0.5 text-[11px] font-medium text-[#2563EB] transition-colors duration-150 hover:bg-[#DCFCE7] hover:text-[#166534]" data-testid="period-current">Back to Current Month</button>;
  return (
    <Labeled label="Month" below={pill}>
      <div className={cn("flex h-10 w-full items-center rounded-lg border bg-white sm:w-56", all ? "border-[#E2E8F0]" : "border-[#16A34A]")} data-testid="period-month-box">
        <button type="button" aria-label="Previous month" data-testid="period-prev" onClick={() => go(addMonth(ym, -1))} className="grid h-full w-9 shrink-0 place-items-center text-[#0F2747] transition-colors duration-150 hover:text-[#16A34A]"><ChevronLeft className="size-4" /></button>
        <SimpleSelect testId="period-month" searchable={false} className="h-9 min-w-0 flex-1 justify-center border-0 px-0 text-[14px] font-semibold text-[#0F2747] shadow-none [&>svg]:hidden" value={all ? "all" : ym} placeholder="Month"
          onChange={(v) => (v === "all" ? onAllTime() : v && go(v))}
          options={[...Array.from({ length: 12 }, (_, i) => addMonth(`${y}-01`, i)).filter((x) => x <= nowMonth).reverse().map((x) => ({ value: x, label: `${MONTHS[Number(x.slice(5, 7)) - 1]} ${x.slice(0, 4)}` })), { value: "all", label: "All Time" }]} />
        <button type="button" aria-label="Next month" data-testid="period-next" disabled={!all && ym >= nowMonth} onClick={() => go(all ? nowMonth : addMonth(ym, 1))} className="grid h-full w-9 shrink-0 place-items-center text-[#0F2747] transition-colors duration-150 hover:text-[#16A34A] disabled:opacity-30"><ChevronRight className="size-4" /></button>
      </div>
    </Labeled>
  );
}

export function YearSelect({ month, setMonth, nowMonth, className }: { month: string; setMonth: (m: string) => void; nowMonth: string; className?: string }) {
  const ym = month === "current" || month === "all" ? nowMonth : month;
  const years = Array.from({ length: Number(nowMonth.slice(0, 4)) - 2019 }, (_, i) => String(2020 + i)).reverse();
  return (
    <Labeled label="Year">
      <SimpleSelect testId="period-year" searchable={false} className={className} value={ym.slice(0, 4)} placeholder="Year"
        onChange={(v) => { if (!v) return; const m = `${v}-${ym.slice(5, 7)}`; setMonth(m >= nowMonth ? "current" : m); }} options={years.map((v) => ({ value: v, label: v }))} />
    </Labeled>
  );
}

export function CompareSelect({ view, setView, allTime, className }: { view: DashView; setView: (v: DashView) => void; allTime: boolean; className?: string }) {
  return (
    <Labeled label="Compare">
      <SimpleSelect testId="period-view" searchable={false} className={className} value={view} placeholder="Compare" onChange={(v) => v && setView(v as DashView)}
        options={VIEWS.filter((v) => !(allTime && v.value === "day")).map((v) => ({ value: v.value, label: v.label }))} />
    </Labeled>
  );
}

const growth = (c: number | null, p: number | null) => (c == null || p == null ? null : p === 0 ? (c === 0 ? "0.0%" : "New") : `${c >= p ? "+" : ""}${(((c - p) / Math.abs(p)) * 100).toFixed(1)}%`);

/** Day-wise: this month vs the same day of last month. Month / quarter: trend bars with growth vs the previous bucket. */
export function TrendCard({ d, trend, setTrend }: { d: DashboardCompare | undefined; trend: number; setTrend: (n: number) => void }) {
  const [metric, setMetric] = useState<"net_premium" | "policies">("net_premium");
  const series = d?.series ?? [];
  const isMoney = metric === "net_premium";
  const fmt = (v: number) => (isMoney ? compactInr(v) : String(v));
  const prevKey = metric === "net_premium" ? "prev_net_premium" : "prev_policies";
  const rows = series.map((p: TrendPoint) => ({ ...p, cur: p[metric], prev: p[prevKey], g: growth(p[metric], p[prevKey]) }));
  const day = d?.view === "day";
  const title = day ? "Day-wise Comparison" : d?.view === "quarter" ? "Quarter-wise Trend" : "Month-wise Trend";
  const empty = !rows.length || rows.every((r) => !r.cur && !r.prev);
  return (
    <section className="card-soft min-w-0 p-4 sm:p-5" data-testid="chart-trend">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-heading text-[15px] font-bold text-[#0F2747]">{title}</h3>
          <p className="text-xs text-[#64748B]">{day ? `${d?.period.label} vs ${d?.compare?.label} — same day of the month (“—” = no such date)` : `Each ${d?.view === "quarter" ? "quarter" : "month"} vs the one before it`}</p>
        </div>
        <div className="flex gap-2">
        {!day && <SimpleSelect testId="period-trend" searchable={false} className="h-8 w-36 text-xs" value={String(trend)} placeholder="Trend" onChange={(v) => v && setTrend(Number(v))}
          options={(d?.view === "quarter" ? [4, 8] : [6, 12]).map((n) => ({ value: String(n), label: `Last ${n} ${d?.view === "quarter" ? "quarters" : "months"}` }))} />}
        <SimpleSelect testId="trend-metric" searchable={false} className="h-8 w-36 text-xs" value={metric} placeholder="Metric" onChange={(v) => setMetric(v === "policies" ? "policies" : "net_premium")}
          options={[{ value: "net_premium", label: "Net premium" }, { value: "policies", label: "Policies" }]} />
        </div>
      </div>
      {empty ? <div className="grid h-48 place-items-center text-sm text-muted-foreground" data-testid="trend-empty">No business in this period</div> : (
        <div className="h-60" data-testid="trend-plot">
          <ResponsiveContainer width="100%" height="100%">
            {day ? (
              <LineChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="#E2E8F0" />
                <XAxis dataKey="key" stroke="#64748B" fontSize={10} tickLine={false} axisLine={false} interval={1} />
                <YAxis tickFormatter={fmt} stroke="#64748B" fontSize={10} width={64} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip content={({ active, payload }) => {
                  const r = active && (payload?.[0]?.payload as (typeof rows)[number] | undefined);
                  if (!r) return null;
                  return (
                    <div className="rounded-lg border bg-white px-3 py-2 text-xs shadow-md">
                      <div><b>{r.label}:</b> {r.cur == null ? "not reached yet" : fmt(r.cur)}</div>
                      <div><b>{r.prev_label ?? "No matching date"}:</b> {r.prev == null ? "—" : fmt(r.prev)}</div>
                      {r.g && <div className="mt-0.5 text-[#64748B]">Change: {r.g}</div>}
                    </div>
                  );
                }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line type="linear" dataKey="cur" name={d?.period.label.split(" · ")[0] ?? "Selected"} stroke="#16A34A" strokeWidth={2.2} dot={false} connectNulls={false} isAnimationActive />
                <Line type="linear" dataKey="prev" name={d?.compare?.label ?? "Previous"} stroke="#94A3B8" strokeDasharray="4 3" strokeWidth={1.8} dot={false} connectNulls={false} isAnimationActive />
              </LineChart>
            ) : (
              <BarChart data={rows} margin={{ top: 22, right: 6, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="#E2E8F0" />
                <XAxis dataKey="label" stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} interval={0} />
                <YAxis tickFormatter={fmt} stroke="#64748B" fontSize={10} width={64} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip formatter={(v) => [fmt(Number(v)), isMoney ? "Net premium" : "Policies"]} labelFormatter={(l, p) => `${l}${p?.[0]?.payload?.g ? ` · ${p[0].payload.g} vs ${p[0].payload.prev_label}` : ""}`} />
                <Bar dataKey="cur" radius={[5, 5, 0, 0]} maxBarSize={44} isAnimationActive>
                  {rows.map((r, i) => <Cell key={r.key} fill={i === rows.length - 1 ? "#16A34A" : "#93C5FD"} />)}
                  <LabelList dataKey="g" position="top" fontSize={10} fill="#0F2747" fontWeight={600} />
                </Bar>
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
