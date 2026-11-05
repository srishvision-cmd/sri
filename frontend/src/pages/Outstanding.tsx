import { ChequeTable } from "@/pages/Cheques";
import { Fragment, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link, useOutletContext } from "react-router-dom";
import { ChevronDown, ChevronRight, IndianRupee, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PartnerPaymentLog, RecordPartnerPayment } from "@/components/PartnerPayments";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiGet, apiPost } from "@/lib/api";
import { fmtDate, money } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { AgentOutstanding, OnSpotExcessRow, Policy, User } from "@/lib/types";

function AgentPolicies({ agentId }: { agentId: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ["policies", `outstanding-${agentId}`],
    queryFn: () => apiGet<Policy[]>(`/policies?agent_id=${agentId}&outstanding_only=true`),
  });
  if (isLoading) return <div className="h-10 animate-pulse rounded bg-muted" />;
  const rows = data ?? [];
  if (rows.length === 0) return <p className="px-2 py-2 text-xs text-muted-foreground">No open balances.</p>;
  return (
    <ul className="divide-y divide-border rounded-md border border-border bg-muted">
      {rows.map((p) => (
        <li key={p.id}>
          <Link to={`/policies/${p.id}`} data-testid={`outstanding-policy-${p.id}`} className="flex items-center gap-4 px-3 py-2 text-xs transition-colors duration-150 hover:bg-accent/40">
            <span className="font-mono">{p.fields.policy_number ?? p.file_name}</span>
            <span className="truncate text-muted-foreground">{p.fields.insured_name ?? "—"}</span>
            <span className="text-muted-foreground">{fmtDate(p.fields.start_date)}</span>
            <span className="ml-auto font-mono tabular">{money(p.fields.gross_premium)}</span>
            <span className="w-24 text-right font-mono tabular text-emerald-300">{money(p.amount_paid)}</span>
            <span className="w-24 text-right font-mono font-semibold tabular text-orange-300">{money(p.outstanding)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function AgentExcess({ agentId }: { agentId: string }) {
  const { data } = useQuery({ queryKey: ["onspot-excess", agentId], queryFn: () => apiGet<OnSpotExcessRow[]>(`/onspot/excess?agent_id=${agentId}`) });
  const rows = data ?? [];
  if (rows.length === 0) return null;
  return (
    <div data-testid={`outstanding-excess-list-${agentId}`} className="rounded-md border border-sky-500/30 bg-sky-500/5">
      <p className="label-caps px-3 pt-2 text-sky-300">Excess — On-Spot deposits above the net payable</p>
      <ul className="divide-y divide-border">
        {rows.map((x) => (
          <li key={x.policy_id}>
            <Link to={`/policies/${x.policy_id}`} data-testid={`outstanding-excess-${x.policy_id}`} className="flex flex-wrap items-center gap-4 px-3 py-2 text-xs transition-colors duration-150 hover:bg-accent/40">
              <span className="font-mono">{x.policy_number ?? "—"}</span>
              <span className="truncate text-muted-foreground">{x.insured_name ?? "—"}</span>
              <span className="text-muted-foreground">net {money(x.net_payable)} · deposited {money(x.deposited)}</span>
              {x.adjusted_to.map((a) => <span key={a.policy_id} className="text-teal-300">{money(a.amount)} adjusted → {a.policy_number ?? a.policy_id.slice(0, 8)}</span>)}
              <span className="ml-auto font-mono tabular">Excess {money(x.excess)}</span>
              <span data-testid={`outstanding-excess-balance-${x.policy_id}`} className="w-28 text-right font-mono font-semibold tabular text-sky-300">bal {money(x.excess_balance)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function Outstanding() {
  const me = useOutletContext<User>();
  const [open, setOpen] = useState<string | null>(me.role === "agent" ? me.id : null);
  const [paying, setPaying] = useState<{ id: string; name: string; outstanding: number } | null>(null);
  const isAdmin = me.role === "admin";
  const qc = useQueryClient();
  const recheck = useMutation({
    mutationFn: () => apiPost<{ ok: boolean; partners: number; active_offsets: number }>("/commission-offsets/recheck", {}),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["outstanding"] }); toast.success(`Commission offsets re-checked for ${r.partners} partners · ${r.active_offsets} active`); },
    onError: (e: Error) => toast.error(e.message),
  });
  const { data, isLoading, isError } = useQuery({ queryKey: ["outstanding"], queryFn: () => apiGet<AgentOutstanding[]>("/outstanding") });
  const rows = isError ? [] : data ?? [];
  const totalOwed = rows.reduce((s, r) => s + r.outstanding, 0);
  const exportHref = (fmt: "csv" | "xlsx") => `/api/mis/export?format=${fmt}&outstanding_only=true`;

  return (
    <div className="space-y-4 animate-rise">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-heading text-2xl font-bold tracking-tight">Partner outstanding premium</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Cash policies (full total premium) and partial payments (total premium − amount paid) owed by each partner. Record a partner's payment here — it clears their oldest outstanding policies first.
          </p>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="label-caps">Total outstanding</div>
            <div data-testid="outstanding-total" className="font-mono text-2xl font-semibold tabular text-orange-300">{money(totalOwed)}</div>
          </div>
          <a href={exportHref("xlsx")} data-testid="outstanding-export-xlsx" className="text-xs text-sky-400 hover:underline">
            Download outstanding MIS
          </a>
          {isAdmin && <Button size="sm" variant="outline" disabled={recheck.isPending} onClick={() => recheck.mutate()} data-testid="outstanding-recheck-offsets"
            title="Apply eligible unpaid commission (already calculated) against open premium, oldest first">{recheck.isPending ? "Checking…" : "Apply commission offsets"}</Button>}
        </div>
      </div>

      <ChequeTable compact />
      {paying && <RecordPartnerPayment agentId={paying.id} name={paying.name} outstanding={paying.outstanding} onClose={() => setPaying(null)} />}
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-8" />
              <TableHead>Partner</TableHead>
              <TableHead>Branch</TableHead>
              <TableHead className="text-right">Policies</TableHead>
              <TableHead className="text-right">Total premium</TableHead>
              <TableHead className="text-right">Paid</TableHead>
              <TableHead className="text-right">Gross outstanding</TableHead>
              <TableHead className="text-right">Commission offset</TableHead>
              <TableHead className="text-right">Net outstanding</TableHead>
              <TableHead className="text-right">Excess</TableHead>
              {isAdmin && <TableHead className="w-36" />}
            </TableRow>
          </TableHeader>
          <TableBody data-testid="outstanding-table-body">
            {rows.map((r) => (
              <Fragment key={r.agent_id}>
                <TableRow
                  data-testid={`outstanding-row-${r.agent_code.toLowerCase()}`}
                  className="cursor-pointer"
                  onClick={() => setOpen((o) => (o === r.agent_id ? null : r.agent_id))}
                >
                  <TableCell>{open === r.agent_id ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}</TableCell>
                  <TableCell>
                    <span className="font-medium">{r.agent_name}</span> <span className="font-mono text-[11px] text-muted-foreground">{r.agent_code}</span>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{r.branch ?? "—"}</TableCell>
                  <TableCell className="text-right font-mono tabular">{r.policies}</TableCell>
                  <TableCell className="text-right font-mono tabular">{money(r.total_premium)}</TableCell>
                  <TableCell className="text-right font-mono tabular text-emerald-300">{money(r.paid)}</TableCell>
                  <TableCell data-testid={`outstanding-gross-${r.agent_code.toLowerCase()}`} className="text-right font-mono tabular">{money(r.gross_outstanding)}</TableCell>
                  <TableCell data-testid={`outstanding-offset-${r.agent_code.toLowerCase()}`} className={cn("text-right font-mono tabular", r.commission_offset > 0 ? "text-emerald-300" : "text-muted-foreground")}>
                    {r.commission_offset > 0 ? `− ${money(r.commission_offset)}` : money(0)}
                  </TableCell>
                  <TableCell data-testid={`outstanding-amount-${r.agent_code.toLowerCase()}`} className={cn("text-right font-mono font-semibold tabular", r.outstanding > 0 ? "text-orange-300" : "text-muted-foreground")}>
                    {money(r.outstanding)}
                  </TableCell>
                  <TableCell data-testid={`outstanding-excess-${r.agent_code.toLowerCase()}`} className={cn("text-right font-mono tabular", r.excess > 0 ? "text-sky-300" : "text-muted-foreground")}>
                    {money(r.excess)}
                  </TableCell>
                  {isAdmin && (
                    <TableCell className="text-right">
                      <Button size="sm" variant="outline" data-testid={`outstanding-record-payment-${r.agent_code.toLowerCase()}`}
                        onClick={(e) => { e.stopPropagation(); setPaying({ id: r.agent_id, name: r.agent_name, outstanding: r.outstanding }); }}>
                        <IndianRupee className="size-3.5" /> Record payment
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
                {open === r.agent_id && (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={isAdmin ? 9 : 8} className="space-y-3 whitespace-normal bg-muted/20 p-3">
                      <AgentPolicies agentId={r.agent_id} />
                      <AgentExcess agentId={r.agent_id} />
                      {isAdmin && <PartnerPaymentLog agentId={r.agent_id} />}
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            ))}
            {!isLoading && rows.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={isAdmin ? 9 : 8} className="py-12 text-center text-sm text-muted-foreground">
                  <Wallet className="mx-auto mb-2 size-5" /> No outstanding premium.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
