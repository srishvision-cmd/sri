import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, Download, FileSpreadsheet, Trash2, UploadCloud } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiDelete, apiGet, apiGetDownload, apiPost, apiUpload } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { Broker, Insurer, StmtLineResult, StmtMapIn, StmtPartyType, StmtPostIn, StmtRegStatus, StmtRegister, StmtRow } from "@/lib/types";

const inr = (v: number | null | undefined) => (v == null ? "—" : `₹${v.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const monthLabel = (m: string | null) => (m ? new Date(`${m}-01T00:00:00`).toLocaleDateString("en-IN", { month: "short", year: "numeric" }) : "—");
const dmy = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const today = () => new Date().toLocaleDateString("en-CA");
const STATUS: Record<StmtRegStatus, { label: string; tone: string }> = {
  needs_mapping: { label: "Choose columns", tone: "bg-[#E0E7FF] text-[#3730A3]" },
  needs_period: { label: "Choose accounting month", tone: "bg-[#FEF3C7] text-[#92400E]" },
  matched: { label: "Matched", tone: "bg-[#E0F2FE] text-[#075985]" },
  posted: { label: "Commission recorded", tone: "bg-[#DCFCE7] text-[#166534]" },
};
const RESULT: Record<StmtLineResult, { label: string; tone: string }> = {
  matched: { label: "Matched", tone: "bg-[#DCFCE7] text-[#166534]" },
  amount_differs: { label: "Amount differs", tone: "bg-[#FFEDD5] text-[#9A3412]" },
  not_in_mis: { label: "Not in MIS", tone: "bg-[#FEE2E2] text-[#991B1B]" },
  duplicate_line: { label: "Duplicate line", tone: "bg-[#F1F5F9] text-[#475569]" },
  no_policy_no: { label: "No policy no.", tone: "bg-[#F1F5F9] text-[#475569]" },
};

function UploadForm({ onDone }: { onDone: (s: StmtRegister) => void }) {
  const [party, setParty] = useState<StmtPartyType>("insurer");
  const [f, setF] = useState({ party_name: "", statement_no: "", statement_date: "", period_from: "", period_to: "", accounting_month: "" });
  const [file, setFile] = useState<File | null>(null);
  const ins = useQuery({ queryKey: ["insurers"], queryFn: () => apiGet<Insurer[]>("/insurers"), staleTime: 300_000 });
  const brk = useQuery({ queryKey: ["brokers"], queryFn: () => apiGet<Broker[]>("/brokers"), staleTime: 300_000 });
  const names = party === "insurer" ? (ins.data ?? []).map((x) => x.name) : (brk.data ?? []).map((x) => x.name);
  const up = useMutation({
    mutationFn: () => { const fd = new FormData(); fd.append("file", file!); fd.append("party_type", party); Object.entries(f).forEach(([k, v]) => fd.append(k, v)); return apiUpload<StmtRegister>("/statement-register", fd); },
    onSuccess: (s) => { onDone(s); setFile(null); toast.success(`${s.number} uploaded — ${s.summary.lines} lines`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <section className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-sm" data-testid="stmt-upload">
      <h2 className="bg-[#0B2A5B] px-4 py-2.5 text-[15px] font-semibold text-white">Upload a statement</h2>
      <div className="grid gap-3 p-4 md:grid-cols-3">
        <div className="md:col-span-3 flex gap-2">
          {(["insurer", "broker"] as const).map((p) => (
            <button key={p} type="button" data-testid={`stmt-party-${p}`} onClick={() => { setParty(p); setF({ ...f, party_name: "" }); }}
              className={cn("rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors duration-150", party === p ? "border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]" : "border-[#E2E8F0] hover:bg-[#F8FAFC]")}>
              {p === "insurer" ? "Insurer statement" : "Broker statement"}</button>))}
        </div>
        <label className="text-[12px] font-medium text-[#475569]">{party === "insurer" ? "Insurer" : "Broker"} *
          <Input data-testid="stmt-party-name" list="stmt-party-names" className="mt-1" value={f.party_name} onChange={set("party_name")} placeholder={party === "insurer" ? "e.g. ICICI Lombard" : "e.g. Policy Boss"} />
          <datalist id="stmt-party-names">{names.map((n) => <option key={n} value={n} />)}</datalist></label>
        <label className="text-[12px] font-medium text-[#475569]">Statement no.<Input data-testid="stmt-no" className="mt-1" value={f.statement_no} onChange={set("statement_no")} /></label>
        <label className="text-[12px] font-medium text-[#475569]">Statement date<Input data-testid="stmt-date" type="date" className="mt-1" value={f.statement_date} onChange={set("statement_date")} /></label>
        <label className="text-[12px] font-medium text-[#475569]">Statement period from<Input data-testid="stmt-period-from" type="date" className="mt-1" value={f.period_from} onChange={set("period_from")} /></label>
        <label className="text-[12px] font-medium text-[#475569]">Statement period to<Input data-testid="stmt-period-to" type="date" className="mt-1" value={f.period_to} onChange={set("period_to")} /></label>
        <label className="text-[12px] font-medium text-[#475569]">Accounting month (if stated)<Input data-testid="stmt-acct-month" type="month" className="mt-1" value={f.accounting_month} onChange={set("accounting_month")} /></label>
        <label className="md:col-span-2 flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-[#94A3B8] px-3 py-2.5 text-sm text-[#334155] transition-colors duration-150 hover:bg-[#F8FAFC]" data-testid="stmt-file-label">
          <UploadCloud className="size-4 text-[#1D4ED8]" />{file ? file.name : "Choose Excel (.xlsx / .xls) or CSV"}
          <input data-testid="stmt-file" type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <Button data-testid="stmt-upload-submit" className="self-end" disabled={!file || !f.party_name.trim() || up.isPending} onClick={() => up.mutate()}>{up.isPending ? "Reading…" : "Upload & match"}</Button>
        <p className="md:col-span-3 text-[12px] text-[#64748B]">The accounting month comes from the statement's stated month or period, never from today's upload date. If the period spans months, you choose it next.</p>
      </div>
    </section>
  );
}

function Detail({ id, onBack }: { id: string; onBack: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["stmt-register", id], queryFn: () => apiGet<StmtRegister>(`/statement-register/${id}`) });
  const d = q.data;
  const [map, setMap] = useState<StmtMapIn | null>(null);
  const [filter, setFilter] = useState<"all" | StmtLineResult>("all");
  const [sel, setSel] = useState<number[]>([]);
  const [recvOn, setRecvOn] = useState(today());
  const m: StmtMapIn = map ?? { policy_number: d?.mapping?.policy_number ?? "", premium: d?.mapping?.premium ?? null, commission: d?.mapping?.commission ?? null, accounting_month: d?.accounting_month ?? "" };
  const done = (s: StmtRegister) => { qc.setQueryData(["stmt-register", id], s); qc.invalidateQueries({ queryKey: ["stmt-register-list"] }); setMap(null); setSel([]); };
  const match = useMutation({ mutationFn: (b: StmtMapIn) => apiPost<StmtRegister>(`/statement-register/${id}/match`, b), onSuccess: (s) => { done(s); toast.success(`Matched: ${s.summary.matched} of ${s.summary.lines} lines`); }, onError: (e) => toast.error(errorMessage(e)) });
  const post = useMutation({ mutationFn: (b: StmtPostIn) => apiPost<StmtRegister>(`/statement-register/${id}/post`, b), onSuccess: (s) => { done(s); toast.success(`Commission received recorded — ${inr(s.summary.received_total)}`); }, onError: (e) => toast.error(errorMessage(e)) });
  const del = useMutation({ mutationFn: () => apiDelete<{ ok: boolean }>(`/statement-register/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ["stmt-register-list"] }); onBack(); toast.success("Statement removed"); }, onError: (e) => toast.error(errorMessage(e)) });
  const lines = useMemo(() => (d?.lines ?? []).filter((l) => filter === "all" || l.result === filter), [d, filter]);
  if (!d) return <p className="py-10 text-center text-muted-foreground">{q.isError ? errorMessage(q.error) : "Loading…"}</p>;
  const s = d.summary;
  const locked = s.posted_lines > 0;
  const pickable = (l: StmtRegister["lines"][number]) => !l.posted && !!l.policy_id && l.commission != null && (l.result === "matched" || l.result === "amount_differs");
  const sel_ = (col: keyof StmtMapIn) => (
    <select data-testid={`stmt-map-${col}`} disabled={locked} className="mt-1 h-9 w-full rounded-md border border-input bg-white px-2 text-sm" value={(m[col] as string | null) ?? ""}
      onChange={(e) => setMap({ ...m, [col]: e.target.value || null })}>
      <option value="">{col === "policy_number" ? "Choose column" : "Not in statement"}</option>
      {d.headers.map((h) => <option key={h} value={h}>{h}</option>)}
    </select>
  );
  const chips: { k: "all" | StmtLineResult; label: string; n: number }[] = [
    { k: "all", label: "All lines", n: s.lines }, { k: "matched", label: "Matched", n: s.matched }, { k: "amount_differs", label: "Amount differs", n: s.amount_differs },
    { k: "not_in_mis", label: "Not in MIS", n: s.not_in_mis }, { k: "duplicate_line", label: "Duplicate", n: s.duplicate_line }, { k: "no_policy_no", label: "No policy no.", n: s.no_policy_no },
  ];
  return (
    <div className="space-y-4" data-testid="stmt-detail">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline" data-testid="stmt-back"><ArrowLeft className="size-3" /> All statements</button>
      <section className="rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <div className="mr-auto">
            <h2 className="text-xl font-bold text-[#0F172A]" data-testid="stmt-detail-number">{d.number} · {d.party_name}</h2>
            <p className="text-[13px] text-[#475569]">{d.party_type === "insurer" ? "Insurer" : "Broker"} statement {d.statement_no ?? ""} · Statement date {dmy(d.statement_date)} · Period {dmy(d.period_from)} – {dmy(d.period_to)}</p>
            <p className="text-[13px] text-[#475569]">Accounting month <b data-testid="stmt-detail-month">{monthLabel(d.accounting_month)}</b> · Uploaded {when(d.uploaded_at)} by {d.uploaded_by_name}</p>
          </div>
          <span data-testid="stmt-detail-status" className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", STATUS[d.status].tone)}>{STATUS[d.status].label}</span>
          <Button size="sm" variant="outline" data-testid="stmt-download-original" onClick={() => apiGetDownload(`/statement-register/${id}/file`, d.file_name).catch((e) => toast.error(errorMessage(e)))}><Download className="mr-1 size-3.5" />Original file</Button>
          {!locked && <Button size="sm" variant="ghost" data-testid="stmt-delete" disabled={del.isPending} onClick={() => del.mutate()}><Trash2 className="size-3.5 text-red-600" /></Button>}
        </div>
        <div className="mt-4 grid gap-3 rounded-lg bg-[#F8FAFC] p-3 md:grid-cols-5" data-testid="stmt-mapping">
          <label className="text-[12px] font-medium text-[#475569]">Policy number column *{sel_("policy_number")}</label>
          <label className="text-[12px] font-medium text-[#475569]">Premium column{sel_("premium")}</label>
          <label className="text-[12px] font-medium text-[#475569]">Commission column{sel_("commission")}</label>
          <label className="text-[12px] font-medium text-[#475569]">Accounting month *<Input data-testid="stmt-map-month" type="month" disabled={locked} className="mt-1 h-9" value={m.accounting_month} onChange={(e) => setMap({ ...m, accounting_month: e.target.value })} /></label>
          <Button data-testid="stmt-match" className="self-end" disabled={locked || !m.policy_number || !m.accounting_month || match.isPending} onClick={() => match.mutate(m)}>{d.status === "matched" ? "Re-match" : "Match to Policy MIS"}</Button>
        </div>
      </section>

      {(d.status === "matched" || d.status === "posted") && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[{ k: "stmt", l: "Commission on statement", v: inr(s.statement_commission) }, { k: "mis", l: "MIS receivable (matched lines)", v: inr(s.mis_commission) },
              { k: "missing", l: "In MIS, missing from statement", v: String(s.missing_from_statement) }, { k: "received", l: "Commission recorded as received", v: inr(s.received_total) }].map((c) => (
              <div key={c.k} data-testid={`stmt-stat-${c.k}`} className="rounded-xl border border-[#E2E8F0] bg-white p-3"><div className="text-[12px] font-semibold text-[#64748B]">{c.l}</div><div className="text-xl font-bold tabular-nums text-[#0F172A]">{c.v}</div></div>))}
          </div>
          <section className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-sm">
            <div className="flex flex-wrap items-center gap-1.5 border-b border-[#E2E8F0] px-4 py-2">
              {chips.map((c) => (
                <button key={c.k} type="button" data-testid={`stmt-filter-${c.k}`} onClick={() => setFilter(c.k)}
                  className={cn("rounded-full px-3 py-1 text-[12px] font-medium transition-colors duration-150", filter === c.k ? "bg-[#0B2A5B] text-white" : "bg-[#F1F5F9] text-[#334155] hover:bg-[#E2E8F0]")}>{c.label} · {c.n}</button>))}
              <div className="ml-auto flex items-center gap-2">
                <span className="text-[12px] text-[#475569]">Received on</span>
                <Input data-testid="stmt-received-on" type="date" className="h-8 w-40" value={recvOn} onChange={(e) => setRecvOn(e.target.value)} />
                <Button size="sm" data-testid="stmt-post" className="bg-[#16A34A] hover:bg-[#15803D]" disabled={!recvOn || post.isPending || (!sel.length && s.matched - s.posted_lines <= 0)}
                  onClick={() => post.mutate({ rows: sel, received_on: recvOn })}><CheckCircle2 className="mr-1 size-3.5" />{sel.length ? `Record received for ${sel.length} selected` : "Record received for all matched"}</Button>
              </div>
            </div>
            <div className="max-h-[560px] overflow-auto">
              <table className="w-full text-[13px]" data-testid="stmt-lines">
                <thead className="sticky top-0 bg-[#F8FAFC] text-left text-[12px] text-[#475569]">
                  <tr>{["", "Row", "Policy No.", "Statement premium", "MIS premium", "Statement commission", "MIS receivable", "Policy MIS month", "Result", "Note"].map((h, i) => <th key={i} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.row} data-testid={`stmt-line-${l.row}`} className="border-t border-[#EEF2F7]">
                      <td className="px-3 py-1.5">{pickable(l) && <input type="checkbox" data-testid={`stmt-line-check-${l.row}`} checked={sel.includes(l.row)} onChange={(e) => setSel((p) => (e.target.checked ? [...p, l.row] : p.filter((x) => x !== l.row)))} />}</td>
                      <td className="px-3 py-1.5 text-[#64748B]">{l.row}</td>
                      <td className="px-3 py-1.5 font-mono">{l.policy_number ?? "—"}</td>
                      <td className="px-3 py-1.5 tabular-nums">{inr(l.premium)}</td>
                      <td className="px-3 py-1.5 tabular-nums">{inr(l.mis_premium)}</td>
                      <td className="px-3 py-1.5 tabular-nums">{inr(l.commission)}</td>
                      <td className="px-3 py-1.5 tabular-nums">{inr(l.mis_commission)}</td>
                      <td className="px-3 py-1.5">{monthLabel(l.mis_month)}</td>
                      <td className="px-3 py-1.5"><span data-testid={`stmt-line-result-${l.row}`} className={cn("rounded-md px-2 py-0.5 text-[12px] font-semibold", RESULT[l.result].tone)}>{RESULT[l.result].label}</span>
                        {l.posted && <div className="mt-0.5 text-[10px] font-semibold text-[#15803D]" data-testid={`stmt-line-posted-${l.row}`}>Received recorded</div>}</td>
                      <td className="max-w-72 px-3 py-1.5 text-[12px] text-[#475569]">{l.note ?? ""}</td>
                    </tr>))}
                  {!lines.length && <tr><td colSpan={10} className="px-3 py-6 text-center text-[#64748B]">No lines in this filter</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
          {d.missing.length > 0 && (
            <section className="overflow-hidden rounded-xl border border-[#FDE68A] bg-[#FFFBEB]" data-testid="stmt-missing">
              <h3 className="px-4 py-2 text-[14px] font-semibold text-[#92400E]">In Policy MIS for {monthLabel(d.accounting_month)}, missing from this statement ({d.missing.length})</h3>
              <div className="max-h-72 overflow-auto bg-white">
                <table className="w-full text-[13px]"><thead className="bg-[#F8FAFC] text-left text-[12px] text-[#475569]"><tr>{["Policy No.", "Partner", "Total premium", "MIS receivable"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                  <tbody>{d.missing.map((x) => <tr key={x.policy_id} className="border-t border-[#EEF2F7]"><td className="px-3 py-1.5 font-mono">{x.policy_number}</td><td className="px-3 py-1.5">{x.agent_name}</td><td className="px-3 py-1.5">{inr(x.gross_premium)}</td><td className="px-3 py-1.5">{inr(x.mis_commission)}</td></tr>)}</tbody></table>
              </div>
            </section>
          )}
        </>
      )}
      <section className="rounded-xl border border-[#E2E8F0] bg-white p-4" data-testid="stmt-history">
        <h3 className="mb-1 text-[14px] font-semibold">History</h3>
        <ul className="space-y-0.5 text-[12px] text-[#334155]">{d.history.map((h, i) => <li key={i}>{when(h.at)} · <b>{h.by_name}</b> · {h.action}</li>)}</ul>
      </section>
    </div>
  );
}

export default function StatementRegister() {
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({ queryKey: ["stmt-register-list"], queryFn: () => apiGet<StmtRow[]>("/statement-register") });
  if (open) return <Detail id={open} onBack={() => setOpen(null)} />;
  return (
    <div className="space-y-5" data-testid="stmt-register-page">
      <div className="flex items-start gap-3">
        <FileSpreadsheet className="mt-1 size-8 text-[#1D4ED8]" />
        <div>
          <h1 className="text-2xl font-bold text-[#0F172A]">Statement Register</h1>
          <p className="text-sm text-[#475569]">Insurer and Broker commission statements, matched line by line to Policy MIS in their stated accounting month. The original file is kept.</p>
        </div>
      </div>
      <UploadForm onDone={(s) => { qc.invalidateQueries({ queryKey: ["stmt-register-list"] }); qc.setQueryData(["stmt-register", s.id], s); setOpen(s.id); }} />
      <section className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-white shadow-sm">
        <h2 className="bg-[#0B2A5B] px-4 py-2.5 text-[15px] font-semibold text-white">Statements</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]" data-testid="stmt-list">
            <thead className="bg-[#F8FAFC] text-left text-[12px] text-[#475569]">
              <tr>{["No.", "Insurer / Broker", "Statement no. / date", "Period", "Accounting month", "Uploaded", "Lines", "Matched", "Differs / not in MIS", "Received", "Status"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
            </thead>
            <tbody>
              {(list.data ?? []).map((r) => (
                <tr key={r.id} data-testid={`stmt-row-${r.id}`} onClick={() => setOpen(r.id)} className="cursor-pointer border-t border-[#EEF2F7] transition-colors duration-150 hover:bg-[#F8FAFF]">
                  <td className="px-3 py-2 font-semibold text-[#1D4ED8]">{r.number}</td>
                  <td className="px-3 py-2">{r.party_name}<div className="text-[11px] text-[#64748B]">{r.party_type === "insurer" ? "Insurer" : "Broker"}</div></td>
                  <td className="px-3 py-2">{r.statement_no ?? "—"}<div className="text-[11px] text-[#64748B]">{dmy(r.statement_date)}</div></td>
                  <td className="px-3 py-2 text-[12px]">{r.period_from ? `${dmy(r.period_from)} – ${dmy(r.period_to)}` : "—"}</td>
                  <td className="px-3 py-2 font-semibold">{monthLabel(r.accounting_month)}</td>
                  <td className="px-3 py-2 text-[12px]">{when(r.uploaded_at)}<div className="text-[11px] text-[#64748B]">{r.uploaded_by_name}</div></td>
                  <td className="px-3 py-2 tabular-nums">{r.summary.lines}</td>
                  <td className="px-3 py-2 tabular-nums">{r.summary.matched}</td>
                  <td className="px-3 py-2 tabular-nums">{r.summary.amount_differs} / {r.summary.not_in_mis}</td>
                  <td className="px-3 py-2 tabular-nums">{inr(r.summary.received_total)}</td>
                  <td className="px-3 py-2"><span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", STATUS[r.status].tone)}>{STATUS[r.status].label}</span></td>
                </tr>))}
              {!list.data?.length && <tr><td colSpan={11} className="px-3 py-8 text-center text-[#64748B]" data-testid="stmt-list-empty">{list.isLoading ? "Loading…" : "No statements uploaded yet"}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
