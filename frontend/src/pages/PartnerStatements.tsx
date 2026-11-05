import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, FileDown, FileSpreadsheet, History, Mail, Plus, Save, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiGet, apiPost } from "@/lib/api";
import { useAgentOptions } from "@/lib/auth";
import { errorMessage, money } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { OffsetAlert, OffsetEvent, AllPartnerSummary, StatementEmail, PartnerStatement, PartnerStatementIn, PartnerStatementMeta, PartnerStatementSummary, PremiumAdjustment, PremiumAdjustmentIn, PSPolicyLine } from "@/lib/types";

const dmy = (d: string) => d.split("-").reverse().join("-");

function Tile({ label, value, tone, testId }: { label: string; value: number; tone: string; testId: string }) {
  return (
    <div className={cn("rounded-xl border bg-white p-3", tone)} data-testid={testId}>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">{label}</p>
      <p className="mt-1 font-heading text-lg font-bold text-[#0F2747]">{money(value)}</p>
    </div>
  );
}

function Section({ title, total, children, testId }: { title: string; total: number; children: React.ReactNode; testId: string }) {
  return (
    <section className="rounded-xl border border-[#E2E8F0] bg-white" data-testid={testId}>
      <header className="flex items-center justify-between border-b border-[#E2E8F0] px-3 py-2">
        <h3 className="text-sm font-semibold text-[#0F2747]">{title}</h3>
        <span className="font-mono text-sm font-semibold text-[#0F2747]" data-testid={`${testId}-total`}>{money(total)}</span>
      </header>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

const TH = "px-2 py-1.5 text-left text-[11px] font-semibold text-[#64748B]";
const TD = "px-2 py-1.5 text-[12.5px]";

function PolicyTable({ lines, showPaid, extra, testId }: { lines: PSPolicyLine[]; showPaid: boolean; extra?: { label: string; amount: number }; testId: string }) {
  return (
    <table className="w-full" data-testid={testId}>
      <thead className="bg-[#F8FAFC]"><tr>{["Policy date", "Policy no.", "Reg. no.", "Insured", "Insurer", "Premium", ...(showPaid ? ["Paid", "Outstanding"] : [])].map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.policy_id} className="border-t border-[#F1F5F9]" data-testid={`${testId}-row-${l.policy_id}`}>
            <td className={TD}>{dmy(l.policy_date)}{l.date_source === "upload" && <span className="ml-1 text-[10px] text-[#94A3B8]">(upload date)</span>}</td>
            <td className={cn(TD, "font-mono")}>{l.policy_number ?? "—"}</td>
            <td className={TD}>{l.reg_no ?? "—"}</td>
            <td className={TD}>{l.insured_name ?? "—"}</td>
            <td className={TD}>{l.insurer ?? "—"}</td>
            <td className={cn(TD, "text-right font-mono")}>{money(l.premium)}</td>
            {showPaid && <td className={cn(TD, "text-right font-mono")}>{money(l.paid)}</td>}
            {showPaid && <td className={cn(TD, "text-right font-mono font-semibold text-[#B45309]")}>{money(l.outstanding)}</td>}
          </tr>
        ))}
        {extra && extra.amount !== 0 && (
          <tr className="border-t border-[#F1F5F9] bg-[#F8FAFC]"><td colSpan={showPaid ? 7 : 5} className={TD}>{extra.label}</td><td className={cn(TD, "text-right font-mono")}>{money(extra.amount)}</td></tr>
        )}
        {!lines.length && !(extra && extra.amount) && <tr><td colSpan={8} className="px-2 py-4 text-center text-xs text-muted-foreground">None</td></tr>}
      </tbody>
    </table>
  );
}

function StatementView({ s }: { s: PartnerStatement }) {
  return (
    <div className="space-y-4" data-testid="ps-statement">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="Opening outstanding" value={s.opening_total} tone="border-[#E2E8F0]" testId="ps-tile-opening" />
        <Tile label="+ Issued this period" value={s.issued_total} tone="border-[#E2E8F0]" testId="ps-tile-issued" />
        <Tile label="− Payments allocated" value={s.payments_total} tone="border-[#E2E8F0]" testId="ps-tile-payments" />
        <Tile label="− Commission offsets" value={s.offsets_total} tone="border-[#E2E8F0]" testId="ps-tile-offsets" />
        <Tile label="± Approved adjustments" value={s.adjustments_total} tone="border-[#E2E8F0]" testId="ps-tile-adjustments" />
        <Tile label={`Closing as of ${dmy(s.as_of)}`} value={s.closing_total} tone="border-[#86EFAC] bg-[#F0FDF4]" testId="ps-tile-closing" />
      </div>
      <p className="text-xs text-muted-foreground" data-testid="ps-formula">
        {money(s.opening_total)} + {money(s.issued_total)} − {money(s.payments_total)} − {money(s.offsets_total)} {s.adjustments_total < 0 ? "−" : "+"} {money(Math.abs(s.adjustments_total))} = <b className="text-[#0F2747]">{money(s.closing_total)}</b>
        {s.pending_adjustments > 0 && <span className="ml-2 text-[#B45309]">· {s.pending_adjustments} adjustment(s) awaiting Admin approval are not counted</span>}
      </p>
      <Section title="Commission Offset Details" total={s.offsets_total} testId="ps-offsets">
        <table className="w-full">
          <thead className="bg-[#F8FAFC]"><tr>{["Offset date · ref", "Commission from", "Applied to (before → offset → after)", "Eligible commission", "Offset", "Commission payable left"].map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead>
          <tbody>
            {s.offsets.map((o) => (
              <tr key={o.id} className="border-t border-[#F1F5F9] align-top" data-testid={`ps-offset-${o.id}`}>
                <td className={TD}>{dmy(o.offset_on)}<span className="block font-mono text-[11px] text-[#64748B]">{o.ref}</span></td>
                <td className={TD}><span className="font-mono">{o.source_policy_number ?? "—"}</span><span className="block text-[11px] text-[#64748B]">{dmy(o.source_policy_date)}</span></td>
                <td className={TD}>{o.allocations.map((a) => (
                  <div key={a.policy_id} className="whitespace-nowrap text-[12px]"><span className="font-mono">{a.policy_number ?? "—"}</span> <span className="text-[#64748B]">({dmy(a.policy_date)})</span> · {money(a.before)} → <b>−{money(a.amount)}</b> → {money(a.after)}</div>
                ))}</td>
                <td className={cn(TD, "font-mono")}>{money(o.eligible_commission)}</td>
                <td className={cn(TD, "font-mono font-semibold text-[#166534]")}>{money(o.offset_amount)}</td>
                <td className={cn(TD, "font-mono")}>{money(o.commission_remaining)}</td>
              </tr>
            ))}
            {!s.offsets.length && <tr><td colSpan={6} className="px-2 py-4 text-center text-xs text-muted-foreground">No commission offsets in this period</td></tr>}
          </tbody>
        </table>
      </Section>
      <Section title="A. Opening Premium Outstanding (carried forward)" total={s.opening_total} testId="ps-opening">
        <PolicyTable lines={s.opening_lines} showPaid extra={{ label: "Approved adjustments before the period", amount: s.opening_adjustments }} testId="ps-opening-table" />
      </Section>
      <Section title="B. Policies Issued This Period" total={s.issued_total} testId="ps-issued">
        <PolicyTable lines={s.issued_lines} showPaid={false} testId="ps-issued-table" />
      </Section>
      <Section title="C. Payments Received This Period" total={s.payments_total} testId="ps-receipts">
        <table className="w-full">
          <thead className="bg-[#F8FAFC]"><tr>{["Payment date", "Amount", "Mode", "Reference", "Received by", "Allocated to"].map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead>
          <tbody>
            {s.receipts.map((r) => (
              <tr key={r.key} className="border-t border-[#F1F5F9] align-top" data-testid={`ps-receipt-${r.key}`}>
                <td className={TD}>{dmy(r.paid_on)}</td>
                <td className={cn(TD, "font-mono font-semibold")}>{money(r.amount)}{r.on_account > 0 && <span className="block text-[10px] font-normal text-[#64748B]">+ {money(r.on_account)} on account</span>}</td>
                <td className={TD}>{r.mode}</td>
                <td className={cn(TD, "max-w-48 truncate")} title={r.reference ?? ""}>{r.reference ?? "—"}</td>
                <td className={TD}>{r.received_by ?? "—"}</td>
                <td className={TD}>
                  {r.allocations.map((a) => (
                    <div key={a.policy_id + a.amount} className="whitespace-nowrap text-[12px]"><span className="font-mono">{a.policy_number ?? a.reg_no ?? "—"}</span> <span className="text-[#64748B]">({dmy(a.policy_date)})</span> · {money(a.amount)}</div>
                  ))}
                </td>
              </tr>
            ))}
            {!s.receipts.length && <tr><td colSpan={6} className="px-2 py-4 text-center text-xs text-muted-foreground">No payments in this period</td></tr>}
          </tbody>
        </table>
      </Section>
      <Section title="D. Approved Adjustments This Period" total={s.adjustments_total} testId="ps-adjustments">
        <table className="w-full">
          <thead className="bg-[#F8FAFC]"><tr>{["Date", "Amount", "Policy", "Reason", "Entered by", "Approved by"].map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead>
          <tbody>
            {s.adjustments.map((a) => (
              <tr key={a.id} className="border-t border-[#F1F5F9]"><td className={TD}>{dmy(a.date)}</td><td className={cn(TD, "font-mono")}>{money(a.amount)}</td><td className={TD}>{a.policy_number ?? "—"}</td><td className={TD}>{a.reason}</td><td className={TD}>{a.created_by_name}</td><td className={TD}>{a.decided_by_name ?? "—"}</td></tr>
            ))}
            {!s.adjustments.length && <tr><td colSpan={6} className="px-2 py-4 text-center text-xs text-muted-foreground">None</td></tr>}
          </tbody>
        </table>
      </Section>
      <Section title={`E. Closing Premium Outstanding as of ${dmy(s.as_of)}`} total={s.closing_total} testId="ps-closing">
        <PolicyTable lines={s.closing_lines} showPaid extra={{ label: "Approved adjustments (to date)", amount: s.closing_adjustments }} testId="ps-closing-table" />
      </Section>
    </div>
  );
}

function Adjustments({ partnerId, canApprove, policies }: { partnerId: string; canApprove: boolean; policies: PSPolicyLine[] }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["ps-adjustments", partnerId], queryFn: () => apiGet<PremiumAdjustment[]>(`/partner-statements/adjustments?partner_id=${partnerId}`) });
  const [f, setF] = useState({ date: "", amount: "", sign: "-", reason: "", policy_id: "" });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["ps-adjustments"] }); qc.invalidateQueries({ queryKey: ["ps-preview"] }); };
  const add = useMutation({
    mutationFn: () => apiPost<PremiumAdjustment>("/partner-statements/adjustments", {
      partner_id: partnerId, policy_id: f.policy_id || null, date: f.date, amount: (f.sign === "-" ? -1 : 1) * Number(f.amount), reason: f.reason,
    } satisfies PremiumAdjustmentIn),
    onSuccess: (a) => { setF({ date: "", amount: "", sign: "-", reason: "", policy_id: "" }); refresh(); toast.success(a.status === "approved" ? "Adjustment added and counted" : "Adjustment sent to Admin for approval"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const decide = useMutation({
    mutationFn: ({ id, ok }: { id: string; ok: boolean }) => apiPost<PremiumAdjustment>(`/partner-statements/adjustments/${id}/${ok ? "approve" : "reject"}`, {}),
    onSuccess: (a) => { refresh(); toast.success(`Adjustment ${a.status}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = f.date && Number(f.amount) > 0 && f.reason.trim().length >= 5;
  return (
    <section className="rounded-xl border border-[#E2E8F0] bg-white p-3" data-testid="ps-adjustments-panel">
      <h3 className="mb-1 text-sm font-semibold text-[#0F2747]">Premium adjustments</h3>
      <p className="mb-2 text-xs text-muted-foreground">{canApprove ? "Your entries count at once. Entries by Accounts wait here for your approval." : "Your entries are counted only after Admin approves them."}</p>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div><Label className="text-xs">Date</Label><Input type="date" className="h-8 w-40" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} data-testid="ps-adj-date" /></div>
        <div><Label className="text-xs">Effect</Label>
          <SimpleSelect testId="ps-adj-sign" className="h-8 w-44 text-xs" value={f.sign} onChange={(v) => setF({ ...f, sign: v || "-" })} placeholder="Effect"
            options={[{ value: "-", label: "Reduce outstanding (−)" }, { value: "+", label: "Add to outstanding (+)" }]} /></div>
        <div><Label className="text-xs">Amount</Label><Input type="number" min={0} className="h-8 w-32" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} data-testid="ps-adj-amount" /></div>
        <div><Label className="text-xs">Policy (optional)</Label>
          <SimpleSelect testId="ps-adj-policy" className="h-8 w-52 text-xs" value={f.policy_id} onChange={(v) => setF({ ...f, policy_id: v })} allLabel="No specific policy" placeholder="Policy" searchable
            options={policies.map((p) => ({ value: p.policy_id, label: `${p.policy_number ?? p.reg_no ?? p.policy_id.slice(0, 8)} · ${dmy(p.policy_date)}` }))} /></div>
        <div className="min-w-56 flex-1"><Label className="text-xs">Reason</Label><Input className="h-8" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="At least 5 characters" data-testid="ps-adj-reason" /></div>
        <Button size="sm" className="h-8 gap-1" disabled={!valid || add.isPending} onClick={() => add.mutate()} data-testid="ps-adj-add"><Plus className="size-3.5" />{canApprove ? "Add" : "Send for approval"}</Button>
      </div>
      <table className="w-full">
        <thead className="bg-[#F8FAFC]"><tr>{["Date", "Amount", "Policy", "Reason", "Entered by", "Status", ""].map((h, i) => <th key={i} className={TH}>{h}</th>)}</tr></thead>
        <tbody>
          {(list.data ?? []).map((a) => (
            <tr key={a.id} className="border-t border-[#F1F5F9]" data-testid={`ps-adj-row-${a.id}`}>
              <td className={TD}>{dmy(a.date)}</td><td className={cn(TD, "font-mono")}>{money(a.amount)}</td><td className={TD}>{a.policy_number ?? "—"}</td><td className={TD}>{a.reason}</td>
              <td className={TD}>{a.created_by_name} <span className="text-[10px] text-[#94A3B8]">({a.created_by_role})</span></td>
              <td className={TD}><span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", a.status === "approved" ? "bg-[#DCFCE7] text-[#166534]" : a.status === "pending" ? "bg-[#FEF3C7] text-[#92400E]" : "bg-[#FEE2E2] text-[#991B1B]")} data-testid={`ps-adj-status-${a.id}`}>{a.status}</span>
                {a.decided_by_name && a.status !== "pending" && <span className="ml-1 text-[10px] text-[#94A3B8]">by {a.decided_by_name}</span>}</td>
              <td className={cn(TD, "whitespace-nowrap text-right")}>
                {canApprove && a.status === "pending" && (<>
                  <Button size="sm" variant="outline" className="h-7 gap-1 text-[#166534]" onClick={() => decide.mutate({ id: a.id, ok: true })} data-testid={`ps-adj-approve-${a.id}`}><Check className="size-3.5" />Approve</Button>
                  <Button size="sm" variant="outline" className="ml-1 h-7 gap-1 text-[#B91C1C]" onClick={() => decide.mutate({ id: a.id, ok: false })} data-testid={`ps-adj-reject-${a.id}`}><X className="size-3.5" />Reject</Button>
                </>)}
              </td>
            </tr>
          ))}
          {!list.data?.length && <tr><td colSpan={7} className="px-2 py-3 text-center text-xs text-muted-foreground">No adjustments for this partner</td></tr>}
        </tbody>
      </table>
    </section>
  );
}

function OffsetHistory({ partnerId }: { partnerId: string }) {
  const q = useQuery({ queryKey: ["offset-history", partnerId], queryFn: () => apiGet<OffsetEvent[]>(`/commission-offsets/history?agent_id=${partnerId}`) });
  return (
    <section className="rounded-xl border border-[#E2E8F0] bg-white p-3" data-testid="ps-offset-history">
      <h3 className="mb-2 text-sm font-semibold text-[#0F2747]">Offset history <span className="font-normal text-xs text-muted-foreground">— every commission offset and reversal: who, when, why</span></h3>
      <table className="w-full">
        <thead className="bg-[#F8FAFC]"><tr>{["When", "Action", "Offset", "Commission from", "Applied to", "Amount", "By", "Why"].map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead>
        <tbody>
          {(q.data ?? []).map((e, i) => (
            <tr key={`${e.offset_id}-${e.action}-${i}`} className="border-t border-[#F1F5F9]" data-testid={`ps-offset-event-${i}`}>
              <td className={cn(TD, "whitespace-nowrap")}>{new Date(e.at).toLocaleString("en-IN")}</td>
              <td className={TD}><span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", e.action === "applied" ? "bg-[#DCFCE7] text-[#166534]" : "bg-[#FEE2E2] text-[#991B1B]")}>{e.action}</span></td>
              <td className={cn(TD, "font-mono text-[12px]")}>{e.ref}</td>
              <td className={cn(TD, "font-mono")}>{e.source_policy_number ?? "—"}</td>
              <td className={cn(TD, "text-[12px]")}>{e.applied_to.join(", ")}</td>
              <td className={cn(TD, "font-mono")}>{money(e.amount)}</td>
              <td className={TD}>{e.by_name}</td>
              <td className={cn(TD, "text-[12px] text-[#475569]")}>{e.reason ?? "—"}</td>
            </tr>
          ))}
          {!q.data?.length && <tr><td colSpan={8} className="px-2 py-3 text-center text-xs text-muted-foreground">{q.isLoading ? "Loading…" : "No commission offsets for this partner yet"}</td></tr>}
        </tbody>
      </table>
    </section>
  );
}

function OffsetAlerts({ onOpen }: { onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["offset-alerts"], queryFn: () => apiGet<OffsetAlert[]>("/commission-offsets/alerts"), refetchInterval: 60000 });
  const read = useMutation({ mutationFn: (id?: string) => apiPost<{ ok: boolean }>(`/commission-offsets/alerts/read${id ? `?id=${id}` : ""}`, {}), onSuccess: () => qc.invalidateQueries({ queryKey: ["offset-alerts"] }) });
  const unread = (q.data ?? []).filter((a) => !a.read);
  if (!unread.length) return null;
  return (
    <section className="rounded-xl border border-[#86EFAC] bg-[#F0FDF4] p-3" data-testid="ps-offset-alerts">
      <div className="mb-1.5 flex items-center gap-2">
        <h3 className="text-sm font-semibold text-[#166534]">Offset alerts ({unread.length})</h3>
        <Button size="sm" variant="ghost" className="ml-auto h-7 text-xs" onClick={() => read.mutate(undefined)} data-testid="ps-offset-alerts-read-all">Mark all read</Button>
      </div>
      {unread.slice(0, 8).map((a) => (
        <div key={a.id} className="flex flex-wrap items-center gap-2 border-t border-[#BBF7D0] py-1.5 text-[13px]" data-testid={`ps-offset-alert-${a.id}`}>
          <span><b>{a.agent_name}</b>: oldest outstanding <span className="font-mono">{a.cleared_policy_number ?? "—"}</span> ({dmy(a.cleared_policy_date)}) cleared — {money(a.cleared_amount)} from the commission of <span className="font-mono">{a.source_policy_number ?? "—"}</span> · {a.ref}</span>
          <span className="text-xs text-[#64748B]">{new Date(a.created_at).toLocaleString("en-IN")}</span>
          <Button size="sm" variant="outline" className="ml-auto h-7" onClick={() => { onOpen(a.agent_id); read.mutate(a.id); }} data-testid={`ps-offset-alert-open-${a.id}`}>Open partner</Button>
        </div>
      ))}
    </section>
  );
}

function EmailButton({ id, testId, small }: { id: string; testId: string; small?: boolean }) {
  const qc = useQueryClient();
  const send = useMutation({
    mutationFn: () => apiPost<StatementEmail>(`/partner-statements/${id}/email`, {}),
    onSuccess: (e) => { qc.invalidateQueries({ queryKey: ["ps-history"] }); qc.invalidateQueries({ queryKey: ["ps-snapshot", id] }); toast.success(`Statement PDF emailed to ${e.to}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Button size="sm" variant="outline" className={cn("gap-1", small ? "ml-2 h-7" : "h-8")} disabled={send.isPending} onClick={() => send.mutate()} data-testid={testId}>
      <Mail className="size-3.5" />{send.isPending ? "Sending…" : "Email partner"}
    </Button>
  );
}

function AllPartners({ from, to, asOf, onOpen }: { from: string; to: string; asOf: string; onOpen: (id: string) => void }) {
  const qs = `period_from=${from}&period_to=${to}&as_of=${asOf || to}`;
  const q = useQuery({ queryKey: ["ps-all", qs], queryFn: () => apiGet<AllPartnerSummary>(`/partner-statements/all-partners?${qs}`), enabled: !!from && !!to });
  const cols: [string, keyof AllPartnerSummary["totals"]][] = [["Opening", "opening_total"], ["Issued", "issued_total"], ["Payments", "payments_total"], ["Comm. offsets", "offsets_total"], ["Adjustments", "adjustments_total"], ["Closing", "closing_total"]];
  return (
    <section className="rounded-xl border border-[#E2E8F0] bg-white" data-testid="ps-all-partners">
      <header className="flex flex-wrap items-center gap-2 border-b border-[#E2E8F0] px-3 py-2">
        <h3 className="text-sm font-semibold text-[#0F2747]">All partners · {dmy(from)} to {dmy(to)} · as of {dmy(asOf || to)}</h3>
        <a className="ml-auto inline-flex items-center gap-1 text-sm text-[#1D4ED8] underline" href={`/api/partner-statements/all-partners/excel?${qs}`} data-testid="ps-all-excel"><FileSpreadsheet className="size-4" />Excel</a>
      </header>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="bg-[#F8FAFC]"><tr><th className={TH}>Partner</th>{cols.map(([l]) => <th key={l} className={cn(TH, "text-right")}>{l}</th>)}<th className={TH}></th></tr></thead>
          <tbody>
            {q.isLoading && <tr><td colSpan={7} className="px-2 py-4 text-center text-xs text-muted-foreground">Calculating…</td></tr>}
            {q.data?.rows.map((r) => (
              <tr key={r.partner_id} className="border-t border-[#F1F5F9] transition-colors duration-150 hover:bg-[#F8FAFC]" data-testid={`ps-all-row-${r.partner_id}`}>
                <td className={TD}>{r.partner_name} <span className="text-[11px] text-[#94A3B8]">{r.partner_code}</span>{r.pending_adjustments > 0 && <span className="ml-1 rounded bg-[#FEF3C7] px-1 text-[10px] text-[#92400E]">{r.pending_adjustments} pending</span>}</td>
                {cols.map(([l, k]) => <td key={l} className={cn(TD, "text-right font-mono", k === "closing_total" && "font-semibold text-[#B45309]")}>{money(r[k] as number)}</td>)}
                <td className={cn(TD, "text-right")}><Button size="sm" variant="ghost" className="h-7" onClick={() => onOpen(r.partner_id)} data-testid={`ps-all-open-${r.partner_id}`}>Open</Button></td>
              </tr>
            ))}
            {q.data && !q.data.rows.length && <tr><td colSpan={7} className="px-2 py-4 text-center text-xs text-muted-foreground">No partner has premium outstanding or activity in this period</td></tr>}
            {q.data && q.data.rows.length > 0 && (
              <tr className="border-t-2 border-[#CBD5E1] bg-[#F8FAFC] font-semibold" data-testid="ps-all-totals">
                <td className={TD}>All partners ({q.data.rows.length})</td>
                {cols.map(([l, k]) => <td key={l} className={cn(TD, "text-right font-mono")}>{money(q.data.totals[k] as number)}</td>)}<td />
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {q.isError && <p className="p-3 text-sm text-[#DC2626]">{errorMessage(q.error)}</p>}
    </section>
  );
}

export default function PartnerStatements() {
  const qc = useQueryClient();
  const meta = useQuery({ queryKey: ["ps-meta"], queryFn: () => apiGet<PartnerStatementMeta>("/partner-statements/meta") });
  const agents = useAgentOptions();
  const [partner, setPartner] = useState("");
  const [range, setRange] = useState<{ from: string; to: string; asOf: string } | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  const r = range ?? (meta.data ? { from: meta.data.month_start, to: meta.data.today, asOf: meta.data.today } : null);
  const body: PartnerStatementIn | null = partner && r ? { partner_id: partner, period_from: r.from, period_to: r.to, as_of: r.asOf || r.to } : null;
  const preview = useQuery({ queryKey: ["ps-preview", body], queryFn: () => apiPost<PartnerStatement>("/partner-statements/preview", body), enabled: !!body && !!r?.from && !!r?.to });
  const history = useQuery({ queryKey: ["ps-history", partner], queryFn: () => apiGet<PartnerStatementSummary[]>(`/partner-statements?partner_id=${partner}`), enabled: !!partner });
  const snap = useQuery({ queryKey: ["ps-snapshot", viewId], queryFn: () => apiGet<PartnerStatement>(`/partner-statements/${viewId}`), enabled: !!viewId });
  const save = useMutation({
    mutationFn: () => apiPost<PartnerStatement>("/partner-statements", body),
    onSuccess: (s) => { qc.invalidateQueries({ queryKey: ["ps-history"] }); setViewId(s.id); toast.success(`Statement ${s.number} saved — it will not change when later payments are recorded`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const setR = (p: Partial<{ from: string; to: string; asOf: string }>) => r && setRange({ ...r, ...p });
  const m = meta.data;
  const shown = viewId ? snap.data : preview.data;

  return (
    <div className="space-y-5" data-testid="partner-statements-page">
      <div>
        <h2 className="font-heading text-2xl font-bold text-[#0F2747]">Partner Statements</h2>
        <p className="mt-1 text-sm text-muted-foreground">Premium the partner owes Srishvision, carried across months. Separate from commission and from premium remitted to the insurer.</p>
      </div>
      <OffsetAlerts onOpen={(id) => { setPartner(id); setViewId(null); }} />
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-[#E2E8F0] bg-white p-3" data-testid="ps-filters">
        <div><Label className="text-xs">Partner</Label>
          <SimpleSelect testId="ps-partner" className="h-9 w-64" value={partner} onChange={(v) => { setPartner(v); setViewId(null); }} placeholder="Select partner" searchable
            options={(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.full_name} (${a.username.toUpperCase()})` }))} /></div>
        <div><Label className="text-xs">Period from</Label><Input type="date" className="h-9 w-40" value={r?.from ?? ""} onChange={(e) => { setR({ from: e.target.value }); setViewId(null); }} data-testid="ps-from" /></div>
        <div><Label className="text-xs">Period to</Label><Input type="date" className="h-9 w-40" value={r?.to ?? ""} onChange={(e) => { setR({ to: e.target.value, asOf: e.target.value }); setViewId(null); }} data-testid="ps-to" /></div>
        <div><Label className="text-xs">As of</Label><Input type="date" className="h-9 w-40" value={r?.asOf ?? ""} onChange={(e) => { setR({ asOf: e.target.value }); setViewId(null); }} data-testid="ps-as-of" /></div>
        {m && (
          <div className="flex gap-1.5">
            <Button size="sm" variant="outline" data-testid="ps-this-month" onClick={() => { setRange({ from: m.month_start, to: m.today, asOf: m.today }); setViewId(null); }}>This month</Button>
            <Button size="sm" variant="outline" data-testid="ps-last-month" onClick={() => { setRange({ from: m.prev_month_start, to: m.prev_month_end, asOf: m.prev_month_end }); setViewId(null); }}>Last month</Button>
          </div>
        )}
        <Button className="ml-auto gap-1.5" disabled={!body || save.isPending || !preview.data} onClick={() => save.mutate()} data-testid="ps-save"><Save className="size-4" />Generate & save statement</Button>
      </div>

      {!partner && r && <AllPartners from={r.from} to={r.to} asOf={r.asOf} onOpen={(id) => { setPartner(id); setViewId(null); }} />}
      {partner && <Button size="sm" variant="ghost" className="-mt-2" onClick={() => { setPartner(""); setViewId(null); }} data-testid="ps-show-all">← All partners summary</Button>}
      {preview.isError && !viewId && <p className="text-sm text-[#DC2626]" data-testid="ps-error">{errorMessage(preview.error)}</p>}

      {shown && (
        <div className="space-y-2">
          <div className={cn("flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-sm", shown.saved ? "border border-[#BFDBFE] bg-[#EFF6FF] text-[#1E3A8A]" : "border border-dashed border-[#CBD5E1] text-[#475569]")} data-testid="ps-status-bar">
            {shown.saved ? (
              <>
                <History className="size-4" /><b>{shown.number}</b> · saved snapshot by {shown.generated_by_name} on {new Date(shown.generated_at).toLocaleString("en-IN")} — later payments do not change it.
                <a className="ml-auto inline-flex items-center gap-1 text-[#1D4ED8] underline" href={`/api/partner-statements/${shown.id}/pdf`} data-testid="ps-download-pdf"><FileDown className="size-4" />PDF</a>
                <a className="inline-flex items-center gap-1 text-[#1D4ED8] underline" href={`/api/partner-statements/${shown.id}/excel`} data-testid="ps-download-excel"><FileSpreadsheet className="size-4" />Excel</a>
                <EmailButton id={shown.id} testId="ps-email" />
                <Button size="sm" variant="ghost" onClick={() => setViewId(null)} data-testid="ps-back-to-live">Back to live preview</Button>
              </>
            ) : (
              <>Live preview for <b>{shown.partner_name} ({shown.partner_code})</b> · {dmy(shown.period_from)} to {dmy(shown.period_to)} · as of {dmy(shown.as_of)}. Save it to keep a fixed copy and download it.</>
            )}
          </div>
          <StatementView s={shown} />
        </div>
      )}

      {partner && (
        <section className="rounded-xl border border-[#E2E8F0] bg-white p-3" data-testid="ps-history">
          <h3 className="mb-2 text-sm font-semibold text-[#0F2747]">Saved statements</h3>
          <table className="w-full">
            <thead className="bg-[#F8FAFC]"><tr>{["Statement", "Period", "As of", "Opening", "Issued", "Payments", "Adj.", "Closing", "Generated", ""].map((h, i) => <th key={i} className={TH}>{h}</th>)}</tr></thead>
            <tbody>
              {(history.data ?? []).map((h) => (
                <tr key={h.id} className={cn("border-t border-[#F1F5F9]", viewId === h.id && "bg-[#EFF6FF]")} data-testid={`ps-history-row-${h.id}`}>
                  <td className={cn(TD, "font-mono font-semibold")}>{h.number}</td><td className={TD}>{dmy(h.period_from)} – {dmy(h.period_to)}</td><td className={TD}>{dmy(h.as_of)}</td>
                  <td className={cn(TD, "font-mono")}>{money(h.opening_total)}</td><td className={cn(TD, "font-mono")}>{money(h.issued_total)}</td><td className={cn(TD, "font-mono")}>{money(h.payments_total)}</td>
                  <td className={cn(TD, "font-mono")}>{money(h.adjustments_total)}</td><td className={cn(TD, "font-mono font-semibold")}>{money(h.closing_total)}</td>
                  <td className={cn(TD, "text-xs text-muted-foreground")}>{h.generated_by_name} · {new Date(h.generated_at).toLocaleDateString("en-IN")}
                    {h.last_emailed_at && <span className="block text-[#166534]" data-testid={`ps-history-emailed-${h.id}`}>Emailed {new Date(h.last_emailed_at).toLocaleDateString("en-IN")} to {h.last_emailed_to}</span>}</td>
                  <td className={cn(TD, "whitespace-nowrap text-right")}>
                    <Button size="sm" variant="outline" className="h-7" onClick={() => setViewId(h.id)} data-testid={`ps-history-view-${h.id}`}>View</Button>
                    <a className="ml-2 text-xs text-[#1D4ED8] underline" href={`/api/partner-statements/${h.id}/pdf`} data-testid={`ps-history-pdf-${h.id}`}>PDF</a>
                    <a className="ml-2 text-xs text-[#1D4ED8] underline" href={`/api/partner-statements/${h.id}/excel`} data-testid={`ps-history-excel-${h.id}`}>Excel</a>
                    <EmailButton id={h.id} testId={`ps-history-email-${h.id}`} small />
                  </td>
                </tr>
              ))}
              {!history.data?.length && <tr><td colSpan={10} className="px-2 py-3 text-center text-xs text-muted-foreground">No saved statements yet</td></tr>}
            </tbody>
          </table>
        </section>
      )}

      {partner && <OffsetHistory partnerId={partner} />}
      {partner && m && <Adjustments partnerId={partner} canApprove={m.can_approve} policies={preview.data?.closing_lines ?? []} />}
    </div>
  );
}
