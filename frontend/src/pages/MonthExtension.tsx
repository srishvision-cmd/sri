import { Fragment, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, CheckCircle2, Clock, Download, FileText, History, Info, Lock, LockOpen, RefreshCw, TriangleAlert, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { apiGet, apiGetDownload, apiPost, apiPut } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { IssueDateIn, ManualMoveIn, MonthExtActionIn, MonthExtActionOut, MonthExtConfigIn, MonthExtOverview, MonthExtRow, MonthExtStatus, MonthPeriod, MonthPeriodStatus, ReasonIn } from "@/lib/types";

const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
const dmy = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const STATUS: Record<MonthExtStatus, { label: string; tone: string }> = {
  pending: { label: "Within extension", tone: "bg-[#FEF3C7] text-[#92400E]" },
  late_entry: { label: "Late entry", tone: "bg-[#FFEDD5] text-[#9A3412]" },
  needs_verification: { label: "Verify issued date", tone: "bg-[#E0E7FF] text-[#3730A3]" },
  not_eligible: { label: "Stays in upload month", tone: "bg-[#F1F5F9] text-[#475569]" },
  approved: { label: "Approved", tone: "bg-[#DCFCE7] text-[#166534]" },
  rejected: { label: "Rejected — upload month", tone: "bg-[#F1F5F9] text-[#475569]" },
};
const PSTAT: Record<MonthPeriodStatus, { label: string; tone: string }> = {
  open: { label: "Open", tone: "bg-[#E0F2FE] text-[#075985]" },
  extension_active: { label: "Extension Active", tone: "bg-[#DCFCE7] text-[#166534]" },
  closed: { label: "Closed", tone: "bg-[#1E293B] text-white" },
};
const FILTERS: { k: "all" | MonthExtStatus; label: string }[] = [
  { k: "all", label: "All" }, { k: "pending", label: "Within extension" }, { k: "late_entry", label: "Late entries" },
  { k: "needs_verification", label: "Verify issued date" }, { k: "approved", label: "Approved" }, { k: "rejected", label: "Rejected" },
];

function ManualMove({ onDone }: { onDone: () => void }) {
  const [nums, setNums] = useState("");
  const [month, setMonth] = useState("");
  const [reason, setReason] = useState("");
  const [res, setRes] = useState<MonthExtActionOut | null>(null);
  const list = nums.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
  const move = useMutation({
    mutationFn: (b: ManualMoveIn) => apiPost<MonthExtActionOut>("/month-extension/move-manual", b),
    onSuccess: (r) => { setRes(r); onDone(); toast.success(`${r.done} policy(ies) moved to ${month}`); if (r.done) setNums(""); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <section className="rounded-xl border border-[#E2E8F0] bg-white p-4" data-testid="month-ext-manual">
      <h3 className="font-semibold text-[#0F172A]">Move policies to an accounting month (Admin exception)</h3>
      <p className="mb-3 text-[12px] text-[#64748B]">For approved exceptions outside the issued-date rule. Paste policy numbers (one per line). Policies in a commission statement or a closed month are never moved.</p>
      <div className="grid gap-3 md:grid-cols-[1fr_180px]">
        <textarea data-testid="month-ext-manual-numbers" value={nums} onChange={(e) => setNums(e.target.value)} rows={4} placeholder={"3001/461428628/00/000\n5158662502"} className="rounded-md border border-input p-2 font-mono text-[12px]" />
        <div className="space-y-2">
          <Input data-testid="month-ext-manual-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          <Input data-testid="month-ext-manual-reason" placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button data-testid="month-ext-manual-submit" className="w-full" disabled={!list.length || !month || reason.trim().length < 3 || move.isPending} onClick={() => move.mutate({ policy_numbers: list, month, reason })}>
            Move {list.length || ""} to {month || "month"}
          </Button>
        </div>
      </div>
      {res && res.skipped.length > 0 && <ul className="mt-2 list-disc pl-5 text-[12px] text-amber-800" data-testid="month-ext-manual-skipped">{res.skipped.map((x) => <li key={x}>{x}</li>)}</ul>}
    </section>
  );
}

function Periods({ periods, onDone }: { periods: MonthPeriod[]; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: (v: { m: string; kind: "close" | "reopen" }) => apiPost<MonthPeriod>(`/month-extension/periods/${v.m}/${v.kind}`, { reason } satisfies ReasonIn),
    onSuccess: (p) => { onDone(); setReason(""); toast.success(`${monthLabel(p.accounting_month)} ${p.closed ? "closed" : "reopened"}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <section className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-sm" data-testid="month-ext-periods">
      <div className="flex flex-wrap items-center gap-2 bg-[#0B2A5B] px-4 py-2.5">
        <h2 className="mr-auto text-[15px] font-semibold text-white">Accounting months</h2>
        <Input data-testid="month-period-reason" className="h-8 w-72 bg-white" placeholder="Reason to close / reopen (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="bg-[#F8FAFC] text-left text-[12px] text-[#475569]">
            <tr>{["Accounting month", "Extension cutoff", "Status", "Configured by", "Closed by", ""].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody>
            {periods.map((p) => (
              <Fragment key={p.accounting_month}>
                <tr className="border-t border-[#EEF2F7]" data-testid={`month-period-row-${p.accounting_month}`}>
                  <td className="px-3 py-2 font-semibold">{monthLabel(p.accounting_month)}</td>
                  <td className="px-3 py-2" data-testid={`month-period-cutoff-${p.accounting_month}`}>{p.extension_on && p.cutoff_date ? `${dmy(p.cutoff_date)} 23:59` : "No extension"}{p.extension_on && p.cutoff_day == null && <span className="block text-[10px] text-muted-foreground">earlier custom deadline</span>}</td>
                  <td className="px-3 py-2"><span data-testid={`month-period-status-${p.accounting_month}`} className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", PSTAT[p.status].tone)}>{PSTAT[p.status].label}</span></td>
                  <td className="px-3 py-2 text-[12px] text-[#475569]">{p.configured_by_name ?? "—"}{p.configured_at && <div>{when(p.configured_at)}</div>}</td>
                  <td className="px-3 py-2 text-[12px] text-[#475569]">{p.closed ? <>{p.closed_by_name}{p.closed_at && <div>{when(p.closed_at)}</div>}</> : "—"}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <Button size="sm" variant="ghost" title="Month-close Excel" data-testid={`month-period-report-${p.accounting_month}`}
                      onClick={() => apiGetDownload(`/month-extension/periods/${p.accounting_month}/report`, `Month-Close-${p.accounting_month}.xlsx`).catch((e) => toast.error(errorMessage(e)))}><Download className="size-3.5" /></Button>
                    <Button size="sm" variant="ghost" data-testid={`month-period-history-${p.accounting_month}`} onClick={() => setOpen(open === p.accounting_month ? null : p.accounting_month)}><History className="size-3.5" /></Button>
                    {p.closed
                      ? <Button size="sm" variant="outline" data-testid={`month-period-reopen-${p.accounting_month}`} disabled={reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ m: p.accounting_month, kind: "reopen" })}><LockOpen className="mr-1 size-3.5" />Reopen</Button>
                      : <Button size="sm" variant="outline" data-testid={`month-period-close-${p.accounting_month}`} disabled={reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ m: p.accounting_month, kind: "close" })}><Lock className="mr-1 size-3.5" />Close month</Button>}
                  </td>
                </tr>
                {open === p.accounting_month && (
                  <tr className="bg-[#F8FAFC]"><td colSpan={6} className="px-4 py-2" data-testid={`month-period-audit-${p.accounting_month}`}>
                    <ul className="space-y-0.5 text-[12px] text-[#334155]">{p.history.map((h, i) => <li key={i}>{when(h.at)} · <b>{h.by_name}</b> · {h.action}{h.reason && h.reason !== h.action ? ` — ${h.reason}` : ""}</li>)}</ul>
                  </td></tr>
                )}
              </Fragment>
            ))}
            {!periods.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-[#64748B]" data-testid="month-period-empty">No accounting month configured yet</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function MonthExtension() {
  const qc = useQueryClient();
  const [month, setMonth] = useState<string | null>(null);
  const ov = useQuery({ queryKey: ["month-ext", month], queryFn: () => apiGet<MonthExtOverview>(`/month-extension${month ? `?month=${month}` : ""}`) });
  const d = ov.data;
  const m = month ?? d?.month ?? "";
  const [form, setForm] = useState<MonthExtConfigIn>({ accounting_month: "", cutoff_day: 2, active: true });
  useEffect(() => { if (d?.month) setForm((f) => (f.accounting_month ? f : { accounting_month: d.month!, cutoff_day: (d.period?.cutoff_day as 1 | 2 | 3) ?? 2, active: true })); }, [d?.month, d?.period?.cutoff_day]);
  const [sel, setSel] = useState<string[]>([]);
  const [reason, setReason] = useState("Issued in the accounting month, uploaded after month-end");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | MonthExtStatus>("all");
  const [dates, setDates] = useState<Record<string, string>>({});
  const refresh = () => { qc.invalidateQueries({ queryKey: ["month-ext"] }); qc.invalidateQueries({ queryKey: ["policies"] }); setSel([]); };
  const onErr = (e: unknown) => toast.error(errorMessage(e));

  const save = useMutation({
    mutationFn: (b: MonthExtConfigIn) => apiPut<MonthPeriod>("/month-extension/config", b),
    onSuccess: (p) => { refresh(); setMonth(p.accounting_month); toast.success(p.extension_on ? `${monthLabel(p.accounting_month)}: extension cutoff ${dmy(p.cutoff_date)}` : `${monthLabel(p.accounting_month)}: extension switched off`); },
    onError: onErr,
  });
  const recheck = useMutation({ mutationFn: () => apiPost<MonthExtActionOut>(`/month-extension/recheck?month=${m}`, {}), onSuccess: (r) => { refresh(); toast.success(`${r.done} upload(s) checked`); }, onError: onErr });
  const scan = useMutation({ mutationFn: () => apiPost<MonthExtActionOut>("/month-extension/scan-history", {}), onSuccess: (r) => { refresh(); toast.success(`${r.done} older upload(s) added to the review list`); }, onError: onErr });
  const verify = useMutation({
    mutationFn: (b: IssueDateIn) => apiPost<MonthExtActionOut>("/month-extension/issue-date", b),
    onSuccess: (r) => { refresh(); toast.success("Issued date verified"); r.skipped.forEach((s) => toast.info(s)); }, onError: onErr,
  });
  const act = useMutation({
    mutationFn: (v: { kind: "approve" | "reject" | "revoke"; ids: string[] }) => apiPost<MonthExtActionOut>(`/month-extension/${v.kind}`, { policy_ids: v.ids, reason } satisfies MonthExtActionIn),
    onSuccess: (r, v) => { refresh(); toast.success(`${r.done} polic${r.done === 1 ? "y" : "ies"} ${v.kind === "approve" ? "approved" : v.kind === "reject" ? "rejected" : "moved back"}`); r.skipped.forEach((s) => toast.warning(s)); },
    onError: onErr,
  });

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (d?.rows ?? []).filter((r) => (filter === "all" || r.ext.status === filter) && (!s || [r.policy_number, r.vehicle_reg_no, r.agent_name, r.agent_code].some((x) => x?.toLowerCase().includes(s))));
  }, [d, search, filter]);
  const st = d?.stats;
  const closed = d?.period?.closed ?? false;
  const selectable = (r: MonthExtRow) => !closed && (r.ext.status !== "approved" || !r.in_statement);
  const months = Array.from(new Set([...(d?.periods ?? []).map((p) => p.accounting_month), ...Object.keys(d?.undecided_by_month ?? {}), ...(m ? [m] : [])])).sort().reverse();
  const cards = [
    { k: "uploaded", label: "Uploaded in extension period", v: st?.uploaded, icon: FileText, tone: "bg-[#EFF6FF] text-[#1D4ED8]" },
    { k: "pending", label: "Within extension — to approve", v: (st?.pending ?? 0) + (st?.needs_verification ?? 0), icon: Clock, tone: "bg-[#FFFBEB] text-[#B45309]" },
    { k: "late_entry", label: "Late entries (after cutoff)", v: st?.late_entry, icon: TriangleAlert, tone: "bg-[#FFF7ED] text-[#C2410C]" },
    { k: "approved", label: `Approved into ${m ? monthLabel(m) : "—"}`, v: st?.approved, icon: CheckCircle2, tone: "bg-[#F0FDF4] text-[#15803D]" },
  ];

  return (
    <div className="space-y-5" data-testid="month-ext-page">
      <div className="flex items-start gap-3">
        <CalendarClock className="mt-1 size-8 text-[#1D4ED8]" />
        <div>
          <h1 className="text-2xl font-bold text-[#0F172A]">Month Extension</h1>
          <p className="text-sm text-[#475569]">Each policy belongs to the accounting month of its <b>Policy Issued Date</b>. The upload date is kept separately for audit and never decides the month on its own.</p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-sm" data-testid="month-ext-config">
          <h2 className="bg-[#0B2A5B] px-4 py-2.5 text-[15px] font-semibold text-white">Configure extension for a month</h2>
          <div className="grid gap-3 p-4 sm:grid-cols-[150px_1fr]">
            <label className="self-center text-sm font-medium">Accounting Month *</label>
            <Input data-testid="month-ext-month" type="month" className="h-10 w-56" value={form.accounting_month} onChange={(e) => setForm({ ...form, accounting_month: e.target.value })} />
            <label className="self-center text-sm font-medium">Extension cutoff *</label>
            <div className="flex flex-wrap gap-2" data-testid="month-ext-cutoff">
              {([1, 2, 3] as const).map((n) => (
                <button key={n} type="button" data-testid={`month-ext-cutoff-${n}`} onClick={() => setForm({ ...form, cutoff_day: n })}
                  className={cn("rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors duration-150", form.cutoff_day === n ? "border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]" : "border-[#E2E8F0] hover:bg-[#F8FAFC]")}>
                  {n === 1 ? "1st" : n === 2 ? "2nd" : "3rd"} of next month
                </button>))}
            </div>
          </div>
          {form.accounting_month && (
            <div className="mx-4 mb-3 flex gap-2 rounded-lg bg-[#EFF6FF] px-3 py-2 text-[13px] text-[#1E3A8A]" data-testid="month-ext-applies">
              <Info className="mt-0.5 size-4 shrink-0" />
              <div>Policies <b>issued {dmy(`${form.accounting_month}-01`)} – {dmy(new Date(Number(form.accounting_month.slice(0, 4)), Number(form.accounting_month.slice(5, 7)), 0).toLocaleDateString("en-CA"))}</b> and uploaded by <b>{form.cutoff_day === 1 ? "1st" : form.cutoff_day === 2 ? "2nd" : "3rd"} of the next month, 23:59</b> wait for your approval into {monthLabel(form.accounting_month)}. Later uploads go to Late entries. Applies to all Partners and Backoffice users.</div>
            </div>
          )}
          <div className="flex flex-wrap gap-2 px-4 pb-4">
            <Button data-testid="month-ext-save" className="bg-[#16A34A] hover:bg-[#15803D]" disabled={!form.accounting_month || save.isPending} onClick={() => save.mutate({ ...form, active: true })}><CheckCircle2 className="mr-1 size-4" />Save extension</Button>
            <Button data-testid="month-ext-deactivate" variant="outline" disabled={!form.accounting_month || save.isPending} onClick={() => save.mutate({ ...form, active: false })}>No extension for this month</Button>
          </div>
        </section>
        <aside className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-4 text-[13px] text-[#334155]" data-testid="month-ext-how">
          <h3 className="mb-2 flex items-center gap-1.5 text-[15px] font-bold text-[#0F172A]"><Info className="size-4 text-[#D97706]" />How it works</h3>
          <ul className="space-y-1.5">
            {["Policy issued in the month and uploaded by the cutoff → Admin approves it into that month.",
              "Uploaded after the cutoff → Late entry; Admin approves it into the issued month or keeps the upload month.",
              "No issued date printed on the PDF → Admin enters the verified issued date first.",
              "A Closed month cannot gain or lose policies until Admin reopens it with a reason.",
              "Issued date, upload date-time, premium, commission and payments are never changed."].map((t) => (
              <li key={t} className="flex gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[#16A34A]" />{t}</li>))}
          </ul>
        </aside>
      </div>

      <Periods periods={d?.periods ?? []} onDone={refresh} />

      <section className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-sm">
        <div className="flex flex-wrap items-center gap-2 bg-[#0B2A5B] px-4 py-2.5">
          <h2 className="mr-auto text-[15px] font-semibold text-white">Uploads for accounting month</h2>
          <select data-testid="month-ext-queue-month" value={m} onChange={(e) => { setMonth(e.target.value); setSel([]); }} className="h-8 rounded-md border border-input bg-white px-2 text-sm">
            {months.map((x) => <option key={x} value={x}>{monthLabel(x)}{d?.undecided_by_month[x] ? ` · ${d.undecided_by_month[x]} to decide` : ""}</option>)}
          </select>
          {d?.period && <span data-testid="month-ext-queue-status" className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", PSTAT[d.period.status].tone)}>{PSTAT[d.period.status].label}</span>}
          <Input data-testid="month-ext-search" placeholder="Search policy / vehicle / partner" className="h-8 w-60 bg-white" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
          {cards.map((c) => (
            <div key={c.k} data-testid={`month-ext-stat-${c.k}`} className={cn("flex items-center gap-3 rounded-xl p-3", c.tone)}>
              <c.icon className="size-6" />
              <div><div className="text-[12px] font-semibold">{c.label}</div><div className="text-2xl font-bold tabular-nums">{c.v ?? 0}</div></div>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[#E2E8F0] px-4 py-2">
          {FILTERS.map((f) => (
            <button key={f.k} type="button" data-testid={`month-ext-filter-${f.k}`} onClick={() => setFilter(f.k)}
              className={cn("rounded-full px-3 py-1 text-[12px] font-medium transition-colors duration-150", filter === f.k ? "bg-[#0B2A5B] text-white" : "bg-[#F1F5F9] text-[#334155] hover:bg-[#E2E8F0]")}>{f.label}</button>))}
          <div className="ml-auto flex gap-2">
            <Button size="sm" variant="outline" data-testid="month-ext-recheck" disabled={!m || recheck.isPending} onClick={() => recheck.mutate()}><RefreshCw className="mr-1 size-3.5" />Re-check uploads</Button>
            <Button size="sm" variant="outline" data-testid="month-ext-report" disabled={!m} onClick={() => apiGetDownload(`/month-extension/periods/${m}/report`, `Month-Close-${m}.xlsx`).catch(onErr)}><Download className="mr-1 size-3.5" />Month-close Excel</Button>
            <Button size="sm" variant="outline" data-testid="month-ext-scan-history" disabled={scan.isPending} onClick={() => scan.mutate()}><History className="mr-1 size-3.5" />{scan.isPending ? "Scanning…" : "Review older uploads"}</Button>
          </div>
        </div>
        {closed && <p className="mx-4 mb-2 rounded-lg bg-[#F1F5F9] p-2 text-[12px] text-[#334155]" data-testid="month-ext-closed-note"><Lock className="mr-1 inline size-3.5" />{monthLabel(m)} is closed — reopen it (with a reason) for an authorised correction.</p>}
        <div className="flex flex-wrap items-center gap-2 border-y border-[#E2E8F0] px-4 py-2 text-sm">
          <span className="text-[#475569]" data-testid="month-ext-selected">{sel.length} selected</span>
          <Input data-testid="month-ext-reason" className="h-8 w-80" placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button size="sm" data-testid="month-ext-approve" disabled={!sel.length || reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ kind: "approve", ids: sel })}>Approve into {m ? monthLabel(m) : "month"}</Button>
          <Button size="sm" variant="outline" data-testid="month-ext-reject" disabled={!sel.length || reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ kind: "reject", ids: sel })}>Reject (keep upload month)</Button>
          <Button size="sm" variant="outline" data-testid="month-ext-revoke" disabled={!sel.length || reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ kind: "revoke", ids: sel })}><Undo2 className="mr-1 size-3.5" />Revoke approval</Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]" data-testid="month-ext-table">
            <thead className="bg-[#F8FAFC] text-left text-[12px] text-[#475569]">
              <tr>
                <th className="px-3 py-2"><Checkbox data-testid="month-ext-select-all" checked={rows.filter(selectable).length > 0 && rows.filter(selectable).every((r) => sel.includes(r.policy_id))}
                  onCheckedChange={(c) => setSel(c ? rows.filter(selectable).map((r) => r.policy_id) : [])} /></th>
                {["Policy No.", "Vehicle No.", "Partner", "Policy Issued Date", "Uploaded at", "Upload month", "Accounting month", "Status", "Decision / reason"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const s = STATUS[r.ext.status];
                return (
                  <tr key={r.policy_id} data-testid={`month-ext-row-${r.policy_id}`} className="border-t border-[#EEF2F7] transition-colors duration-150 hover:bg-[#F8FAFF]">
                    <td className="px-3 py-2"><Checkbox data-testid={`month-ext-check-${r.policy_id}`} disabled={!selectable(r)} checked={sel.includes(r.policy_id)}
                      onCheckedChange={(c) => setSel((p) => (c ? [...p, r.policy_id] : p.filter((x) => x !== r.policy_id)))} /></td>
                    <td className="px-3 py-2 font-mono">{r.policy_number ?? "—"}</td>
                    <td className="px-3 py-2 font-mono">{r.vehicle_reg_no ?? "—"}</td>
                    <td className="px-3 py-2">{r.agent_name ?? "—"}<div className="text-[11px] text-[#64748B]">{r.agent_code}</div></td>
                    <td className="px-3 py-2" data-testid={`month-ext-issue-${r.policy_id}`}>
                      {r.ext.status === "needs_verification" && !closed ? (
                        <div className="flex items-center gap-1">
                          <Input data-testid={`month-ext-issue-input-${r.policy_id}`} type="date" className="h-7 w-36 text-[12px]" value={dates[r.policy_id] ?? ""} onChange={(e) => setDates({ ...dates, [r.policy_id]: e.target.value })} />
                          <Button size="sm" className="h-7" data-testid={`month-ext-issue-save-${r.policy_id}`} disabled={!dates[r.policy_id] || reason.trim().length < 3 || verify.isPending}
                            onClick={() => verify.mutate({ policy_id: r.policy_id, issue_date: dates[r.policy_id], reason })}>Verify</Button>
                        </div>
                      ) : dmy(r.issue_date)}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{when(r.uploaded_at)}</td>
                    <td className="px-3 py-2">{monthLabel(r.ext.original_month)}</td>
                    <td className="px-3 py-2 font-semibold" data-testid={`month-ext-mis-${r.policy_id}`}>{r.mis_month ? monthLabel(r.mis_month) : `${monthLabel(r.ext.original_month)} (upload)`}</td>
                    <td className="px-3 py-2"><span data-testid={`month-ext-status-${r.policy_id}`} className={cn("rounded-md px-2 py-0.5 text-[12px] font-semibold", s.tone)}>{s.label}</span>
                      {r.ext.historical && <div className="mt-0.5 text-[10px] text-[#64748B]">older upload</div>}
                      {r.in_statement && <div className="mt-0.5 text-[10px] text-[#64748B]">in commission statement</div>}</td>
                    <td className="max-w-64 px-3 py-2 text-[12px] text-[#475569]">{r.ext.approved_by_name ? `${r.ext.approved_by_name}, ${r.ext.approved_at ? when(r.ext.approved_at) : ""}` : ""}
                      {r.ext.reason && <div className="truncate" title={r.ext.history.map((h) => `${when(h.at)} ${h.by_name}: ${h.action} — ${h.reason ?? ""}`).join("\n")}>{r.ext.reason}</div>}</td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={10} className="px-3 py-8 text-center text-[#64748B]" data-testid="month-ext-empty">No uploads for this accounting month{filter !== "all" ? " in this filter" : ""}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <ManualMove onDone={refresh} />
    </div>
  );
}
