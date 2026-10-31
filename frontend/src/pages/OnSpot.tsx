import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, ExternalLink, Landmark, RotateCcw, XCircle } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ONSPOT_LABEL, ONSPOT_TONE } from "@/components/OnSpotProof";
import { apiGet, apiPost, apiPut } from "@/lib/api";
import { RECON_TONE } from "@/components/OnSpotDeposits";
import { errorMessage, fmtDate, money } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { OnSpotCheckIn, OnSpotDepositIn, OnSpotRow, OnSpotStatus, Policy } from "@/lib/types";

/** A bare 1–7 digit "reference" not above the premium is almost certainly the deposited amount typed in the UTR box. */
const amountLike = (r: OnSpotRow) => (r.reference && /^\d{1,7}(\.\d{1,2})?$/.test(r.reference) && r.gross_premium != null && Number(r.reference) <= r.gross_premium ? r.reference : null);

const TABS: { id: string; label: string }[] = [
  { id: "pending", label: "Pending bank check" },
  { id: "not_received", label: "Not received" },
  { id: "confirmed", label: "Confirmed" },
  { id: "", label: "All" },
];

export default function OnSpot() {
  const qc = useQueryClient();
  const [tab, setTab] = useState("pending");
  const [q, setQ] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const list = useQuery({ queryKey: ["onspot", tab], queryFn: () => apiGet<OnSpotRow[]>(`/onspot${tab ? `?status=${tab}` : ""}`) });
  const check = useMutation({
    mutationFn: (m: { id: string; status: OnSpotStatus }) => apiPut<Policy>(`/policies/${m.id}/onspot-check`, { status: m.status, note: notes[m.id] || null } satisfies OnSpotCheckIn),
    onSuccess: (_p, m) => {
      qc.invalidateQueries({ queryKey: ["onspot"] });
      qc.invalidateQueries({ queryKey: ["policy", m.id] });
      toast.success(ONSPOT_LABEL[m.status]);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const [amts, setAmts] = useState<Record<string, string>>({});
  const deposit = useMutation({
    mutationFn: (m: { id: string; amount: number; fromRef: boolean }) => apiPost<Policy>(`/policies/${m.id}/onspot-deposits`, { amount: m.amount, reference: null } satisfies OnSpotDepositIn),
    onSuccess: (p, m) => {
      setAmts((a) => ({ ...a, [m.id]: "" }));
      for (const k of ["onspot", "outstanding", "onspot-excess", "policies"]) qc.invalidateQueries({ queryKey: [k] });
      qc.invalidateQueries({ queryKey: ["policy", m.id] });
      const l = p.onspot_ledger;
      toast.success(l ? `Deposit recorded · ${l.recon_status} · outstanding ${money(l.outstanding)}` : "Deposit recorded");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rows = (list.data ?? []).filter((r) => !q || `${r.reference ?? ""} ${r.policy_number ?? ""} ${r.insured_name ?? ""} ${r.agent_name} ${r.agent_code} ${r.reg_no ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  const expected = rows.reduce((s, r) => s + (r.expected_amount ?? 0), 0);

  return (
    <div className="space-y-5 animate-rise">
      <div>
        <h2 className="flex items-center gap-2 font-heading text-2xl font-bold tracking-tight" data-testid="onspot-title"><Landmark className="size-6 text-emerald-300" /> On-Spot bank check</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          On-Spot (Net of Commission) cases. Match each UTR / screenshot with your bank statement for the expected amount (premium − partner payout), then mark it confirmed or not received.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-lg border border-border bg-card p-1">
          {TABS.map((t) => (
            <button key={t.id || "all"} type="button" data-testid={`onspot-tab-${t.id || "all"}`} onClick={() => setTab(t.id)}
              className={cn("rounded-md px-3 py-1.5 text-sm transition-colors duration-150", tab === t.id ? "bg-primary text-white" : "text-muted-foreground hover:text-foreground")}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <span data-testid="onspot-total" className="text-xs text-muted-foreground">{rows.length} cases · expected in bank <b className="font-mono text-foreground">{money(expected)}</b></span>
          <Input data-testid="onspot-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search UTR, policy, partner…" className="w-60" />
        </div>
      </div>
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Policy / partner</TableHead>
              <TableHead className="text-right">Premium − commission = expected</TableHead>
              <TableHead className="text-right">Deposited · outstanding</TableHead>
              <TableHead>UTR / proof</TableHead>
              <TableHead>Status / bank check</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody data-testid="onspot-table">
            {rows.map((r) => (
              <TableRow key={r.policy_id} data-testid={`onspot-row-${r.policy_id}`} className="align-top">
                <TableCell className="min-w-48 max-w-64 whitespace-normal">
                  <div className="font-medium">{r.policy_number ?? "OCR pending"}</div>
                  <div className="text-[11px] text-muted-foreground">{[r.insured_name, r.reg_no, r.insurer].filter(Boolean).join(" · ")}</div>
                  <div data-testid={`onspot-agent-${r.policy_id}`} className="mt-1 text-xs">{r.agent_name} <span className="font-mono text-[11px] text-muted-foreground">{r.agent_code}</span></div>
                  <div className="text-[11px] text-muted-foreground">Uploaded {fmtDate(r.uploaded_at)}</div>
                </TableCell>
                <TableCell className="text-right font-mono text-sm">
                  <div data-testid={`onspot-premium-${r.policy_id}`}>{r.gross_premium != null ? money(r.gross_premium) : "—"}</div>
                  <div data-testid={`onspot-commission-${r.policy_id}`} className="text-amber-300">{r.commission != null ? `− ${money(r.commission)}` : "—"}</div>
                  <div data-testid={`onspot-expected-${r.policy_id}`} className="mt-0.5 border-t border-border/60 pt-0.5 text-base font-bold text-emerald-300">{r.expected_amount != null ? money(r.expected_amount) : "—"}</div>
                </TableCell>
                <TableCell className="min-w-44 text-right text-sm">
                  {r.recon_status ? (
                    <>
                      <span data-testid={`onspot-recon-status-${r.policy_id}`} className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", RECON_TONE[r.recon_status])}>{r.recon_status}</span>
                      <div data-testid={`onspot-deposited-${r.policy_id}`} className="mt-1 font-mono">{money(r.deposited)}</div>
                      <div data-testid={`onspot-outstanding-${r.policy_id}`} className={cn("font-mono font-bold", (r.outstanding ?? 0) > 0 ? "text-orange-300" : "text-muted-foreground")}>Outstanding {money(r.outstanding)}</div>
                      {(r.excess ?? 0) > 0 && <div data-testid={`onspot-excess-${r.policy_id}`} className="font-mono text-[11px] text-sky-300">Excess {money(r.excess)} (review)</div>}
                      {r.last_paid_on && <div className="text-[10px] text-muted-foreground">last paid {fmtDate(r.last_paid_on)}</div>}
                    </>
                  ) : <div data-testid={`onspot-no-deposit-${r.policy_id}`} className="text-[11px] text-amber-300">No deposit amount recorded</div>}
                  {amountLike(r) && !r.recon_status && (
                    <Button size="sm" variant="outline" className="mt-1 h-7 border-amber-500/40 text-[11px] text-amber-200" data-testid={`onspot-ref-as-deposit-${r.policy_id}`} disabled={deposit.isPending}
                      onClick={() => deposit.mutate({ id: r.policy_id, amount: Number(amountLike(r)), fromRef: true })}>Record ₹{amountLike(r)} (typed as UTR) as deposit</Button>
                  )}
                  <div className="mt-1 flex justify-end gap-1">
                    <Input data-testid={`onspot-deposit-input-${r.policy_id}`} type="number" step="any" min="0" placeholder="Deposit ₹" value={amts[r.policy_id] ?? ""}
                      onChange={(e) => setAmts((a) => ({ ...a, [r.policy_id]: e.target.value }))} className="h-7 w-24 font-mono text-xs" />
                    <Button size="sm" className="h-7 text-xs" data-testid={`onspot-deposit-add-${r.policy_id}`} disabled={!(amts[r.policy_id] ?? "").trim() || !(Number(amts[r.policy_id]) >= 0) || deposit.isPending || r.gross_premium == null}
                      onClick={() => deposit.mutate({ id: r.policy_id, amount: Number(amts[r.policy_id]), fromRef: false })}>Add</Button>
                  </div>
                </TableCell>
                <TableCell className="max-w-44 whitespace-normal text-sm">
                  <div data-testid={`onspot-ref-${r.policy_id}`} className="break-words font-mono font-semibold">{r.reference ?? <span className="text-red-300">No UTR</span>}</div>
                  {r.has_proof && (
                    <a href={`/api/policies/${r.policy_id}/onspot-proof`} target="_blank" rel="noreferrer" data-testid={`onspot-proof-${r.policy_id}`} className="inline-flex items-center gap-1 text-xs text-sky-300 hover:underline">
                      Screenshot <ExternalLink className="size-3" />
                    </a>
                  )}
                </TableCell>
                <TableCell className="min-w-40 max-w-48 whitespace-normal">
                  <DropdownMenu>
                    <DropdownMenuTrigger data-testid={`onspot-status-${r.policy_id}`} disabled={check.isPending}
                      className={cn("inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold transition-opacity duration-150 hover:opacity-80", ONSPOT_TONE[r.status])}>
                      {ONSPOT_LABEL[r.status]} <ChevronDown className="size-3" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      {(["confirmed", "not_received", "pending"] as OnSpotStatus[]).filter((s) => s !== r.status).map((s) => (
                        <DropdownMenuItem key={s} data-testid={`onspot-status-set-${s}-${r.policy_id}`} onClick={() => check.mutate({ id: r.policy_id, status: s })}>
                          {ONSPOT_LABEL[s]}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {r.checked_by_name && <div className="mt-1 text-[10px] text-muted-foreground">{r.checked_by_name}{r.note ? ` · ${r.note}` : ""}</div>}
                  <div className="mt-2 flex flex-col items-start gap-1.5">
                    <Input data-testid={`onspot-note-${r.policy_id}`} placeholder="Note (optional)" value={notes[r.policy_id] ?? ""} onChange={(e) => setNotes((n) => ({ ...n, [r.policy_id]: e.target.value }))} className="h-7 w-36 text-xs" />
                    <div className="flex flex-wrap gap-1">
                      {r.status !== "confirmed" && (
                        <Button size="sm" className="h-7 bg-emerald-600 text-xs hover:bg-emerald-500" data-testid={`onspot-confirm-${r.policy_id}`} disabled={check.isPending} onClick={() => check.mutate({ id: r.policy_id, status: "confirmed" })}>
                          <CheckCircle2 className="size-3.5" /> Received
                        </Button>
                      )}
                      {r.status !== "not_received" && (
                        <Button size="sm" variant="outline" className="h-7 border-red-500/40 text-xs text-red-300" data-testid={`onspot-reject-${r.policy_id}`} disabled={check.isPending} onClick={() => check.mutate({ id: r.policy_id, status: "not_received" })}>
                          <XCircle className="size-3.5" /> Not received
                        </Button>
                      )}
                      {r.status !== "pending" && (
                        <Button size="icon-sm" variant="ghost" aria-label="Back to pending" data-testid={`onspot-reset-${r.policy_id}`} onClick={() => check.mutate({ id: r.policy_id, status: "pending" })}>
                          <RotateCcw className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {!list.isLoading && rows.length === 0 && (
              <TableRow className="hover:bg-transparent"><TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">No On-Spot cases here.</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
