import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOutletContext } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiGet, apiPost, apiPut } from "@/lib/api";
import { fmtDate, money } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { ChequeAlert, ChequeInfo, ChequeRow, Reinstatement, User } from "@/lib/types";

const TONE: Record<string, string> = {
  "Pending Clearance": "border-amber-400/50 bg-amber-50 text-amber-800",
  Cleared: "border-emerald-400/50 bg-emerald-50 text-emerald-800",
  Bounced: "border-red-400/50 bg-red-50 text-red-700",
};

/** Cheque status badge — separate from insurer / broker remittance status. */
export function ChequeBadge({ cheque, testId }: { cheque: ChequeInfo | null | undefined; testId?: string }) {
  const s = cheque?.status ?? "Details missing";
  return (
    <span data-testid={testId} title={cheque ? `Cheque ${cheque.number}${cheque.bounce_reason ? ` · ${cheque.bounce_reason}` : ""}` : "Cheque number not entered"}
      className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold", TONE[s] ?? "border-slate-300 bg-slate-50 text-slate-600")}>
      <span className="size-1.5 rounded-full bg-current" />Cheque · {s}
    </span>
  );
}

export function CancelledBadge({ testId }: { testId?: string }) {
  return <span data-testid={testId} className="inline-flex rounded-full border border-red-400/60 bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white">Cancelled – Cheque Bounced</span>;
}

function useChequeActions() {
  const qc = useQueryClient();
  const done = (m: string) => { qc.invalidateQueries({ queryKey: ["cheques"] }); qc.invalidateQueries({ queryKey: ["cheque-alerts"] }); qc.invalidateQueries({ queryKey: ["policy"] }); qc.invalidateQueries({ queryKey: ["outstanding"] }); toast.success(m); };
  const status = useMutation({
    mutationFn: (b: { id: string; status: "Cleared" | "Bounced"; reason?: string }) => apiPost<ChequeRow>(`/cheques/${b.id}/status`, { status: b.status, reason: b.reason }),
    onSuccess: (r) => done(r.cheque?.status === "Bounced" ? "Cheque bounced — policy cancelled, commission set to ₹0" : "Cheque cleared — commission now eligible"),
    onError: (e: Error) => toast.error(e.message),
  });
  const details = useMutation({
    mutationFn: (b: { id: string; number: string; date: string }) => apiPut<ChequeRow>(`/cheques/${b.id}/details`, { number: b.number, date: b.date || null }),
    onSuccess: () => done("Cheque details saved"), onError: (e: Error) => toast.error(e.message),
  });
  return { status, details };
}

/** Cheque block for one policy (policy details): number, amount, date, status, history; Admin / Accounts can clear or bounce. */
export function ChequePanel({ policyId, cheque, gross, me, cancelled, reinstatement }: {
  policyId: string; cheque: ChequeInfo | null; gross: number | null; me: User; cancelled?: boolean; reinstatement?: Reinstatement | null;
}) {
  const { status, details } = useChequeActions();
  const [reason, setReason] = useState("");
  const [no, setNo] = useState("");
  const [dt, setDt] = useState("");
  const canManage = me.role === "admin" || me.role === "accounts";
  return (
    <section className="space-y-2 rounded-xl border border-border bg-card p-4" data-testid="policy-cheque-panel">
      <div className="flex flex-wrap items-center gap-2"><p className="label-caps">Cheque payment</p><ChequeBadge cheque={cheque} testId="policy-cheque-badge" /></div>
      {cheque ? (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
          <div><dt className="text-xs text-muted-foreground">Cheque no.</dt><dd className="font-mono" data-testid="policy-cheque-number">{cheque.number}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Amount</dt><dd className="font-mono">{money(cheque.amount ?? gross)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Cheque date</dt><dd>{cheque.date ? fmtDate(cheque.date) : "—"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Updated</dt><dd className="text-xs">{cheque.updated_by_name ?? "—"}{cheque.updated_at ? ` · ${new Date(cheque.updated_at).toLocaleString("en-IN")}` : ""}</dd></div>
          {cheque.bounce_reason && <div className="col-span-full text-xs text-red-600">Bounce reason: {cheque.bounce_reason}</div>}
        </dl>
      ) : me.role !== "agent" ? (
        <div className="flex flex-wrap gap-2" data-testid="policy-cheque-details-form">
          <Input className="h-8 w-48 font-mono" placeholder="Cheque number *" value={no} onChange={(e) => setNo(e.target.value.toUpperCase())} data-testid="policy-cheque-number-input" />
          <Input type="date" className="h-8 w-40" value={dt} onChange={(e) => setDt(e.target.value)} data-testid="policy-cheque-date-input" />
          <Button size="sm" disabled={!no.trim() || details.isPending} onClick={() => details.mutate({ id: policyId, number: no, date: dt })} data-testid="policy-cheque-details-save">Save cheque</Button>
        </div>
      ) : <p className="text-xs text-muted-foreground">Cheque details not entered yet.</p>}
      {cheque && canManage && cheque.status !== "Bounced" && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
          {cheque.status === "Pending Clearance" && <Button size="sm" className="h-8 bg-emerald-600 text-white hover:bg-emerald-700" disabled={status.isPending} onClick={() => status.mutate({ id: policyId, status: "Cleared" })} data-testid="policy-cheque-clear">Mark Cleared</Button>}
          <Input className="h-8 w-64" placeholder="Bounce reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="policy-cheque-bounce-reason" />
          <Button size="sm" variant="outline" className="h-8 border-red-300 text-red-700" disabled={!reason.trim() || status.isPending}
            onClick={() => { if (window.confirm("Mark this cheque Bounced? The policy is cancelled and its commission set to ₹0.")) status.mutate({ id: policyId, status: "Bounced", reason }); }} data-testid="policy-cheque-bounce">Mark Bounced</Button>
        </div>
      )}
      {cancelled && <Reinstate policyId={policyId} me={me} req={reinstatement ?? null} />}
      {cheque && cheque.history.length > 0 && (
        <ul className="space-y-0.5 border-t border-border pt-2 text-xs text-muted-foreground" data-testid="policy-cheque-history">
          {cheque.history.map((h, i) => <li key={i}>{new Date(h.at).toLocaleString("en-IN")} · {h.from_status ? `${h.from_status} → ` : ""}<b>{h.to_status}</b> · {h.by_name}{h.by_role ? ` (${h.by_role})` : ""}{h.reason ? ` · ${h.reason}` : ""}</li>)}
        </ul>
      )}
    </section>
  );
}

/** Cancellation reversal: Back Office / Accounts request with the replacement payment; Admin approves (or reinstates directly). */
function Reinstate({ policyId, me, req }: { policyId: string; me: User; req: Reinstatement | null }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ payment_mode: "Cheque", cheque_number: "", cheque_date: "", reference: "", reason: "" });
  const done = (m: string) => { ["policy", "cheques", "cheque-alerts"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); toast.success(m); };
  const ask = useMutation({ mutationFn: () => apiPost<ChequeRow>(`/cheques/${policyId}/reinstate`, { ...f, cheque_number: f.cheque_number || null, cheque_date: f.cheque_date || null, reference: f.reference || null }),
    onSuccess: (r) => done(r.cancelled ? "Reinstatement sent to Admin for approval" : "Policy reinstated"), onError: (e: Error) => toast.error(e.message) });
  const decide = useMutation({ mutationFn: (ok: boolean) => apiPost<ChequeRow>(`/cheques/${policyId}/reinstate/${ok ? "approve" : "reject"}`, {}),
    onSuccess: (r) => done(r.cancelled ? "Reinstatement rejected" : "Policy reinstated"), onError: (e: Error) => toast.error(e.message) });
  if (me.role === "agent") return req?.status === "pending" ? <p className="text-xs text-amber-600">Reinstatement requested — waiting for Admin approval.</p> : null;
  if (req?.status === "pending") return (
    <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-2 text-[13px] text-amber-900" data-testid="reinstate-pending">
      <p><b>Reinstatement requested</b> by {req.requested_by_name} ({req.requested_by_role}) · replacement {req.payment_mode} {req.cheque_number ?? req.reference ?? ""} · {req.reason}</p>
      {me.role === "admin" ? (
        <div className="flex gap-2"><Button size="sm" className="h-7 bg-emerald-600 text-white hover:bg-emerald-700" disabled={decide.isPending} onClick={() => decide.mutate(true)} data-testid="reinstate-approve">Approve & reinstate</Button>
          <Button size="sm" variant="outline" className="h-7" disabled={decide.isPending} onClick={() => decide.mutate(false)} data-testid="reinstate-reject">Reject</Button></div>
      ) : <p className="text-xs">Waiting for Admin approval.</p>}
    </div>
  );
  const ok = f.reason.trim().length >= 5 && (f.payment_mode !== "Cheque" || f.cheque_number.trim());
  return (
    <div className="space-y-2 border-t border-border pt-2" data-testid="reinstate-form">
      <p className="text-xs font-semibold">Reverse cancellation (replacement payment received){req?.status === "rejected" ? ` · last request rejected by ${req.decided_by_name}` : ""}</p>
      <div className="flex flex-wrap gap-2">
        <SimpleSelect testId="reinstate-mode" searchable={false} className="h-8 w-40 text-xs" value={f.payment_mode} onChange={(v) => setF({ ...f, payment_mode: v || "Cheque" })} placeholder="Mode"
          options={["Cheque", "Online", "Cash", "Partial Payment"].map((m) => ({ value: m, label: m }))} />
        {f.payment_mode === "Cheque" ? <>
          <Input className="h-8 w-44 font-mono" placeholder="New cheque no. *" value={f.cheque_number} onChange={(e) => setF({ ...f, cheque_number: e.target.value.toUpperCase() })} data-testid="reinstate-cheque-number" />
          <Input type="date" className="h-8 w-40" value={f.cheque_date} onChange={(e) => setF({ ...f, cheque_date: e.target.value })} data-testid="reinstate-cheque-date" />
        </> : <Input className="h-8 w-48" placeholder="UTR / receipt no." value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} data-testid="reinstate-reference" />}
        <Input className="h-8 min-w-56 flex-1" placeholder="Reason (required)" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} data-testid="reinstate-reason" />
        <Button size="sm" className="h-8" disabled={!ok || ask.isPending} onClick={() => ask.mutate()} data-testid="reinstate-submit">{me.role === "admin" ? "Reinstate policy" : "Request reinstatement"}</Button>
      </div>
    </div>
  );
}

function Alerts() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["cheque-alerts"], queryFn: () => apiGet<ChequeAlert[]>("/cheques/alerts"), refetchInterval: 60000 });
  const read = useMutation({ mutationFn: () => apiPost<{ ok: boolean }>("/cheques/alerts/read", {}), onSuccess: () => qc.invalidateQueries({ queryKey: ["cheque-alerts"] }) });
  const unread = (q.data ?? []).filter((a) => !a.read);
  if (!unread.length) return null;
  return (
    <div className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[13px] text-amber-900" data-testid="cheque-alerts">
      <div className="flex items-center gap-2"><b>Cheque updates ({unread.length})</b><Button size="sm" variant="ghost" className="ml-auto h-7 text-xs" onClick={() => read.mutate()} data-testid="cheque-alerts-read">Mark all read</Button></div>
      {unread.slice(0, 6).map((a) => <div key={a.id} data-testid={`cheque-alert-${a.id}`}>{a.agent_name} · policy <span className="font-mono">{a.policy_number ?? "—"}</span> · cheque <span className="font-mono">{a.cheque_number}</span> → <b className={a.status === "Bounced" ? "text-red-700" : "text-emerald-700"}>{a.status}</b>{a.reason ? ` (${a.reason})` : ""} · {a.by_name} · {new Date(a.at).toLocaleString("en-IN")}</div>)}
    </div>
  );
}

/** Cheque payments within the viewer's scope (Premium Outstanding view + Cheques page). */
export function ChequeTable({ compact }: { compact?: boolean }) {
  const me = useOutletContext<User>();
  const [st, setSt] = useState(compact ? "Pending Clearance" : "");
  const q = useQuery({ queryKey: ["cheques", st], queryFn: () => apiGet<ChequeRow[]>(`/cheques${st ? `?status=${encodeURIComponent(st)}` : ""}`) });
  const { status } = useChequeActions();
  const canManage = me.role === "admin" || me.role === "accounts";
  return (
    <section className="space-y-2" data-testid="cheque-table">
      <Alerts />
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-heading text-[15px] font-bold">Cheque payments</h3>
        <SimpleSelect testId="cheque-status-filter" searchable={false} className="h-8 w-48 text-xs" value={st} onChange={setSt} allLabel="All statuses" placeholder="All statuses"
          options={["Pending Clearance", "Cleared", "Bounced", "Missing details"].map((s) => ({ value: s, label: s }))} />
        <span className="text-xs text-muted-foreground">Cheque status is separate from premium remitted to the insurer.</span>
      </div>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-[13px]">
          <thead className="bg-muted/40 text-left text-[11px] text-muted-foreground"><tr>{["Partner", "Policy", "Insurer", "Cheque no.", "Amount", "Cheque date", "Status", canManage ? "" : null].filter((h) => h !== null).map((h, i) => <th key={i} className="px-2 py-1.5">{h}</th>)}</tr></thead>
          <tbody>
            {(q.data ?? []).map((r) => (
              <tr key={r.policy_id} className="border-t border-border" data-testid={`cheque-row-${r.policy_id}`}>
                <td className="px-2 py-1.5">{r.agent_name} <span className="text-[11px] text-muted-foreground">{r.agent_code}</span></td>
                <td className="px-2 py-1.5"><a href={`/policies/${r.policy_id}`} className="font-mono text-sky-600 hover:underline">{r.policy_number ?? r.reg_no ?? "—"}</a></td>
                <td className="px-2 py-1.5">{r.insurer ?? "—"}</td>
                <td className="px-2 py-1.5 font-mono">{r.cheque?.number ?? "—"}</td>
                <td className="px-2 py-1.5 font-mono">{money(r.cheque?.amount ?? r.gross_premium)}</td>
                <td className="px-2 py-1.5">{r.cheque?.date ? fmtDate(r.cheque.date) : "—"}</td>
                <td className="space-x-1 px-2 py-1.5"><ChequeBadge cheque={r.cheque} testId={`cheque-badge-${r.policy_id}`} />{r.cancelled && <CancelledBadge />}</td>
                {canManage && <td className="whitespace-nowrap px-2 py-1.5 text-right">
                  {r.cheque?.status === "Pending Clearance" && <>
                    <Button size="sm" variant="outline" className="h-7 text-emerald-700" disabled={status.isPending} onClick={() => status.mutate({ id: r.policy_id, status: "Cleared" })} data-testid={`cheque-clear-${r.policy_id}`}>Cleared</Button>
                    <Button size="sm" variant="outline" className="ml-1 h-7 text-red-700" disabled={status.isPending}
                      onClick={() => { const reason = window.prompt("Bounce reason (required)") ?? ""; if (reason.trim()) status.mutate({ id: r.policy_id, status: "Bounced", reason }); }} data-testid={`cheque-bounce-${r.policy_id}`}>Bounced</Button>
                  </>}
                </td>}
              </tr>
            ))}
            {!q.data?.length && <tr><td colSpan={8} className="px-2 py-4 text-center text-xs text-muted-foreground">{q.isLoading ? "Loading…" : "No cheque payments"}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function Cheques() {
  return (
    <div className="space-y-4" data-testid="cheques-page">
      <div><h2 className="font-heading text-2xl font-bold">Cheque Status</h2>
        <p className="text-sm text-muted-foreground">Pending cheques hold the policy's commission; Cleared makes it eligible; Bounced cancels the policy and sets its commission to ₹0.</p></div>
      <ChequeTable />
    </div>
  );
}
