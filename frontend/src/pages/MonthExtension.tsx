import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, CheckCircle2, Clock, FileText, Info, RefreshCw, Undo2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost, apiPut } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { ManualMoveIn, MonthExtActionIn, MonthExtActionOut, MonthExtConfig, MonthExtConfigIn, MonthExtOverview, MonthExtRow, MonthExtStatus } from "@/lib/types";

const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
const dmy = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const STATUS: Record<MonthExtStatus, { label: string; tone: string }> = {
  pending: { label: "Pending", tone: "bg-[#FEF3C7] text-[#92400E]" },
  needs_verification: { label: "Verify issue date", tone: "bg-[#E0E7FF] text-[#3730A3]" },
  not_eligible: { label: "Not eligible", tone: "bg-[#FEE2E2] text-[#991B1B]" },
  approved: { label: "Approved", tone: "bg-[#DCFCE7] text-[#166534]" },
  rejected: { label: "Rejected", tone: "bg-[#F1F5F9] text-[#475569]" },
};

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
      <h3 className="font-semibold text-[#0F172A]">Move policies to an accounting month (Admin)</h3>
      <p className="mb-3 text-[12px] text-[#64748B]">For approved exceptions outside the extension window or issue-date rule. Paste policy numbers (one per line). Policies already in a commission statement are never moved. Undo with Revoke.</p>
      <div className="grid gap-3 md:grid-cols-[1fr_180px]">
        <textarea data-testid="month-ext-manual-numbers" value={nums} onChange={(e) => setNums(e.target.value)} rows={5} placeholder={"3001/461428628/00/000\n5158662502"} className="rounded-md border border-input p-2 font-mono text-[12px]" />
        <div className="space-y-2">
          <Input data-testid="month-ext-manual-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          <Input data-testid="month-ext-manual-reason" placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button data-testid="month-ext-manual-submit" className="w-full" disabled={!list.length || !month || reason.trim().length < 3 || move.isPending} onClick={() => move.mutate({ policy_numbers: list, month, reason })}>
            Move {list.length || ""} to {month || "month"}
          </Button>
        </div>
      </div>
      {res && res.skipped.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-[12px] text-amber-800" data-testid="month-ext-manual-skipped">{res.skipped.map((x) => <li key={x}>{x}</li>)}</ul>
      )}
    </section>
  );
}

export default function MonthExtension() {
  const qc = useQueryClient();
  const ov = useQuery({ queryKey: ["month-ext"], queryFn: () => apiGet<MonthExtOverview>("/month-extension") });
  const cfg = ov.data?.config;
  const [form, setForm] = useState<MonthExtConfigIn>({ accounting_month: "", deadline: "", active: true });
  useEffect(() => { if (cfg) setForm({ accounting_month: cfg.accounting_month, deadline: cfg.deadline, active: cfg.active }); }, [cfg]);
  const [sel, setSel] = useState<string[]>([]);
  const [reason, setReason] = useState("Issued in the accounting month, uploaded after month-end");
  const [search, setSearch] = useState("");
  const refresh = () => { qc.invalidateQueries({ queryKey: ["month-ext"] }); qc.invalidateQueries({ queryKey: ["policies"] }); setSel([]); };

  const save = useMutation({
    mutationFn: (b: MonthExtConfigIn) => apiPut<MonthExtConfig>("/month-extension/config", b),
    onSuccess: (c) => { refresh(); toast.success(`Month Extension ${c.active ? "active" : "deactivated"} for ${monthLabel(c.accounting_month)}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const recheck = useMutation({
    mutationFn: () => apiPost<MonthExtActionOut>("/month-extension/recheck", {}),
    onSuccess: (r) => { refresh(); toast.success(`${r.done} upload(s) in the extension window checked`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const act = useMutation({
    mutationFn: (m: { kind: "approve" | "reject" | "revoke"; ids: string[] }) => apiPost<MonthExtActionOut>(`/month-extension/${m.kind}`, { policy_ids: m.ids, reason } satisfies MonthExtActionIn),
    onSuccess: (r, m) => {
      refresh();
      toast.success(`${r.done} polic${r.done === 1 ? "y" : "ies"} ${m.kind === "approve" ? "approved" : m.kind === "reject" ? "rejected" : "moved back"}`);
      r.skipped.forEach((s) => toast.warning(s));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (ov.data?.rows ?? []).filter((r) => !s || [r.policy_number, r.vehicle_reg_no, r.agent_name, r.agent_code].some((x) => x?.toLowerCase().includes(s)));
  }, [ov.data, search]);
  const st = ov.data?.stats;
  const m = form.accounting_month;
  const selectable = (r: MonthExtRow) => r.ext.status !== "approved" || !r.in_statement;
  const cards = [
    { k: "uploaded", label: "Policies uploaded (extension period)", v: st?.uploaded, icon: FileText, tone: "bg-[#EFF6FF] text-[#1D4ED8]" },
    { k: "approved", label: `Approved for ${cfg ? monthLabel(cfg.accounting_month) : "—"} MIS`, v: st?.approved, icon: CheckCircle2, tone: "bg-[#F0FDF4] text-[#15803D]" },
    { k: "pending", label: "Pending approval", v: (st?.pending ?? 0) + (st?.needs_verification ?? 0), icon: Clock, tone: "bg-[#FFFBEB] text-[#B45309]" },
    { k: "not_eligible", label: "Not eligible", v: st?.not_eligible, icon: XCircle, tone: "bg-[#FEF2F2] text-[#B91C1C]" },
  ];

  return (
    <div className="space-y-5" data-testid="month-ext-page">
      <ManualMove onDone={() => qc.invalidateQueries({ queryKey: ["month-ext"] })} />
      <div className="flex items-start gap-3">
        <CalendarClock className="mt-1 size-8 text-[#1D4ED8]" />
        <div>
          <h1 className="text-2xl font-bold text-[#0F172A]">Month Extension</h1>
          <p className="text-sm text-[#475569]">Allocate policies issued in a selected month to that month's MIS &amp; commission cycle, even when uploaded after month-end.</p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-sm" data-testid="month-ext-config">
          <h2 className="bg-[#0B2A5B] px-4 py-2.5 text-[15px] font-semibold text-white">Configure Month Extension</h2>
          <div className="grid gap-3 p-4 sm:grid-cols-[150px_1fr]">
            <label className="self-center text-sm font-medium">Accounting Month *</label>
            <Input data-testid="month-ext-month" type="month" className="h-10 w-56" value={form.accounting_month} onChange={(e) => setForm({ ...form, accounting_month: e.target.value })} />
            <label className="self-center text-sm font-medium">Extension Deadline *</label>
            <Input data-testid="month-ext-deadline" type="datetime-local" className="h-10 w-64" value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} />
            <label className="self-center text-sm font-medium">Status</label>
            <div className="flex items-center gap-2" data-testid="month-ext-status">
              <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", cfg?.active ? (ov.data?.window_open ? "bg-[#DCFCE7] text-[#166534]" : "bg-[#FEF3C7] text-[#92400E]") : "bg-[#F1F5F9] text-[#475569]")}>
                {!cfg ? "Not configured" : !cfg.active ? "Inactive" : ov.data?.window_open ? "Active — upload window open" : "Active — outside upload window"}
              </span>
              {cfg?.updated_by_name && <span className="text-[11px] text-[#64748B]">last changed by {cfg.updated_by_name}{cfg.updated_at ? `, ${when(cfg.updated_at)}` : ""}</span>}
            </div>
          </div>
          {m && (
            <div className="mx-4 mb-3 flex gap-2 rounded-lg bg-[#EFF6FF] px-3 py-2 text-[13px] text-[#1E3A8A]" data-testid="month-ext-applies">
              <Info className="mt-0.5 size-4 shrink-0" />
              <div><b>Applies to: All Partners and All Backoffice users</b><br />Eligible policy issue date: {dmy(`${m}-01`)} – {dmy(new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).toLocaleDateString("en-CA"))} (full month)</div>
            </div>
          )}
          <div className="flex flex-wrap gap-2 px-4 pb-4">
            <Button data-testid="month-ext-save" className="bg-[#16A34A] hover:bg-[#15803D]" disabled={!form.accounting_month || !form.deadline || save.isPending} onClick={() => save.mutate({ ...form, active: true })}>
              <CheckCircle2 className="mr-1 size-4" />{cfg?.active ? "Save" : "Save & activate"}
            </Button>
            {cfg?.active && <Button data-testid="month-ext-deactivate" variant="outline" disabled={save.isPending} onClick={() => save.mutate({ ...form, active: false })}>Deactivate</Button>}
            {cfg?.active && <Button data-testid="month-ext-recheck" variant="outline" disabled={recheck.isPending} onClick={() => recheck.mutate()}><RefreshCw className="mr-1 size-4" />Re-check uploads</Button>}
          </div>
        </section>
        <aside className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-4 text-[13px] text-[#334155]" data-testid="month-ext-how">
          <h3 className="mb-2 flex items-center gap-1.5 text-[15px] font-bold text-[#0F172A]"><Info className="size-4 text-[#D97706]" />How it works</h3>
          <ul className="space-y-1.5">
            {["Two checks must both pass: the policy issue date is inside the entire selected month, and the upload time is after month-end and before the deadline.",
              "Applies automatically to every Partner and Backoffice upload — no per-user selection.",
              "The issue date comes from the policy PDF (OCR). Missing dates need verification; other months are not eligible.",
              "On approval the policy counts only in the selected month's Policy MIS, Partner MIS and commission statement period.",
              "The actual policy issue date, upload date-time, premium and commission are never changed."].map((t) => (
              <li key={t} className="flex gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[#16A34A]" />{t}</li>))}
          </ul>
        </aside>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((c) => (
          <div key={c.k} data-testid={`month-ext-stat-${c.k}`} className={cn("flex items-center gap-3 rounded-xl p-4", c.tone)}>
            <c.icon className="size-7" />
            <div><div className="text-[13px] font-semibold">{c.label}</div><div className="text-3xl font-bold tabular-nums">{c.v ?? 0}</div></div>
          </div>
        ))}
      </div>

      <section className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-sm">
        <div className="flex flex-wrap items-center gap-2 bg-[#0B2A5B] px-4 py-2.5">
          <h2 className="mr-auto text-[15px] font-semibold text-white">Extension period policy uploads</h2>
          <Input data-testid="month-ext-search" placeholder="Search policy no. / vehicle no. / partner" className="h-8 w-72 bg-white" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-[#E2E8F0] px-4 py-2 text-sm">
          <span className="text-[#475569]" data-testid="month-ext-selected">{sel.length} selected</span>
          <Input data-testid="month-ext-reason" className="h-8 w-80" placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button size="sm" data-testid="month-ext-approve" disabled={!sel.length || reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ kind: "approve", ids: sel })}>Approve for {cfg ? monthLabel(cfg.accounting_month) : "month"}</Button>
          <Button size="sm" variant="outline" data-testid="month-ext-reject" disabled={!sel.length || reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ kind: "reject", ids: sel })}>Reject (keep upload month)</Button>
          <Button size="sm" variant="outline" data-testid="month-ext-revoke" disabled={!sel.length || reason.trim().length < 3 || act.isPending} onClick={() => act.mutate({ kind: "revoke", ids: sel })}><Undo2 className="mr-1 size-3.5" />Revoke approval</Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]" data-testid="month-ext-table">
            <thead className="bg-[#F8FAFC] text-left text-[12px] text-[#475569]">
              <tr>
                <th className="px-3 py-2"><Checkbox data-testid="month-ext-select-all" checked={rows.length > 0 && rows.filter(selectable).every((r) => sel.includes(r.policy_id))}
                  onCheckedChange={(c) => setSel(c ? rows.filter(selectable).map((r) => r.policy_id) : [])} /></th>
                {["Policy No.", "Vehicle No.", "Partner", "Policy Issue Date", "Upload Date & Time", "Original Month", "MIS Allocation", "Status", "Approved by / reason"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}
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
                    <td className="px-3 py-2" data-testid={`month-ext-issue-${r.policy_id}`}>{dmy(r.issue_date)}{r.ext.issue_source && <span className="block text-[10px] text-muted-foreground" data-testid={`month-ext-issue-src-${r.policy_id}`}>{r.ext.issue_source}</span>}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{when(r.uploaded_at)}</td>
                    <td className="px-3 py-2">{monthLabel(r.ext.original_month)}</td>
                    <td className="px-3 py-2 font-semibold" data-testid={`month-ext-mis-${r.policy_id}`}>{r.mis_month ? monthLabel(r.mis_month) : monthLabel(r.ext.original_month)}</td>
                    <td className="px-3 py-2"><span data-testid={`month-ext-status-${r.policy_id}`} className={cn("rounded-md px-2 py-0.5 text-[12px] font-semibold", s.tone)}>{s.label}</span>
                      {r.in_statement && <div className="mt-0.5 text-[10px] text-[#64748B]">in commission statement</div>}</td>
                    <td className="max-w-64 px-3 py-2 text-[12px] text-[#475569]">{r.ext.approved_by_name ? `${r.ext.approved_by_name}, ${r.ext.approved_at ? when(r.ext.approved_at) : ""}` : ""}
                      {r.ext.reason && <div className="truncate" title={r.ext.history.map((h) => `${when(h.at)} ${h.by_name}: ${h.action} — ${h.reason ?? ""}`).join("\n")}>{r.ext.reason}</div>}</td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={10} className="px-3 py-8 text-center text-[#64748B]" data-testid="month-ext-empty">{cfg ? "No uploads in the extension period yet" : "Configure an accounting month to start"}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
