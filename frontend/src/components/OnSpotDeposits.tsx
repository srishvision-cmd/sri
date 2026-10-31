import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiDelete, apiPost, apiPut } from "@/lib/api";
import { errorMessage, fmtDate, money } from "@/lib/fields";
import type { OnSpotDepositIn, Policy, User } from "@/lib/types";

interface Props {
  policy: Policy;
  me: User;
  onUpdated: (p: Policy) => void;
}

export const RECON_TONE: Record<string, string> = {
  "FULLY SETTLED": "bg-emerald-500/15 text-emerald-300", "PARTIALLY PAID": "bg-orange-500/15 text-orange-300",
  UNPAID: "bg-red-500/15 text-red-300", OVERPAID: "bg-sky-500/15 text-sky-300",
};

/** On-Spot deposits: any amount is accepted — above the net payable the extra is held as the partner's excess. */
export function OnSpotDeposits({ policy, me, onUpdated }: Props) {
  const qc = useQueryClient();
  const canAdd = me.role !== "agent";
  const isAdmin = me.role === "admin";
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [editing, setEditing] = useState<{ id: string; amount: string } | null>(null);
  const led = policy.onspot_ledger;
  const done = (msg: string) => (p: Policy) => {
    onUpdated(p);
    for (const k of ["outstanding", "onspot-excess", "policies"]) qc.invalidateQueries({ queryKey: [k] });
    toast.success(msg);
  };
  const onError = (err: unknown) => toast.error(errorMessage(err));
  const add = useMutation({
    mutationFn: () => apiPost<Policy>(`/policies/${policy.id}/onspot-deposits`, { amount: Number(amount), reference: reference || null } satisfies OnSpotDepositIn),
    onSuccess: (p) => { setAmount(""); setReference(""); done("Deposit recorded")(p); },
    onError,
  });
  const edit = useMutation({
    mutationFn: (e: { id: string; amount: number; reference: string | null }) =>
      apiPut<Policy>(`/policies/${policy.id}/onspot-deposits/${e.id}`, { amount: e.amount, reference: e.reference } satisfies OnSpotDepositIn),
    onSuccess: (p) => { setEditing(null); done("Deposit updated — outstanding and excess recalculated")(p); },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiDelete<Policy>(`/policies/${policy.id}/onspot-deposits/${id}`),
    onSuccess: done("Deposit removed — outstanding and excess recalculated"),
    onError,
  });

  return (
    <div data-testid="onspot-deposits" className="mt-2 space-y-2 text-foreground">
      {led && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([["Net payable", led.net_payable, "net"], ["Deposited", led.deposited, "deposited"], ["Outstanding", led.outstanding, "outstanding"], ["Excess", led.excess_balance, "excess"]] as const).map(([l, v, id]) => (
            <div key={id} className="rounded border border-border bg-background/40 px-2 py-1">
              <div className="text-[10px] text-muted-foreground">{l}</div>
              <div data-testid={`onspot-ledger-${id}`} className={`font-mono tabular ${id === "excess" && v > 0 ? "text-sky-300" : id === "outstanding" && v > 0 ? "text-orange-300" : ""}`}>{money(v)}</div>
            </div>
          ))}
        </div>
      )}
      {led && (
        <p data-testid="onspot-recon-summary" className="text-[11px] text-muted-foreground">
          <span data-testid="onspot-recon-status" className={`mr-2 rounded px-1.5 py-0.5 font-semibold ${RECON_TONE[led.recon_status]}`}>{led.recon_status}</span>
          Premium {money(led.gross_premium)} − partner commission {money(led.commission)} = net payable {money(led.net_payable)} · deposited {money(led.deposited)}
          {led.last_paid_on ? ` (last ${fmtDate(led.last_paid_on)})` : ""} · outstanding {money(led.outstanding)}
        </p>
      )}
      {led && led.excess > 0 && (
        <p data-testid="onspot-excess-note" className="text-[11px] text-sky-200">
          Excess payment received {money(led.excess)}
          {led.adjusted_to.map((a) => <span key={a.policy_id}> · {money(a.amount)} adjusted against {a.policy_number ?? a.policy_id.slice(0, 8)}</span>)}
          {led.excess_balance > 0 && <> · {money(led.excess_balance)} payable back to partner until adjusted</>}
        </p>
      )}
      {led && led.adjusted_from.length > 0 && (
        <p data-testid="onspot-adjusted-from" className="text-[11px] text-teal-200">
          {led.adjusted_from.map((a) => <span key={a.policy_id}>{money(a.amount)} adjusted from excess of {a.policy_number ?? a.policy_id.slice(0, 8)}. </span>)}
        </p>
      )}
      <ul data-testid="onspot-deposit-ledger" className="divide-y divide-border rounded-md border border-border text-xs">
        {policy.onspot_deposits.length === 0 && <li className="px-3 py-2 text-muted-foreground">No deposit recorded — case treated as settled on the spot.</li>}
        {policy.onspot_deposits.map((d) => (
          <li key={d.id} data-testid={`onspot-deposit-${d.id}`} className="flex items-center gap-3 px-3 py-2">
            {editing?.id === d.id ? (
              <>
                <Input data-testid="onspot-deposit-edit-input" type="number" step="any" min="0" value={editing.amount} onChange={(e) => setEditing({ id: d.id, amount: e.target.value })} className="h-7 w-32 font-mono" />
                <button data-testid="onspot-deposit-edit-save" aria-label="Save" disabled={editing.amount.trim() === "" || !(Number(editing.amount) >= 0) || edit.isPending}
                  className="rounded p-1 text-emerald-300 transition-colors duration-150 hover:bg-emerald-500/10 disabled:opacity-40"
                  onClick={() => edit.mutate({ id: d.id, amount: Number(editing.amount), reference: d.reference })}><Check className="size-3.5" /></button>
                <button data-testid="onspot-deposit-edit-cancel" aria-label="Cancel" className="rounded p-1 text-muted-foreground hover:bg-accent/40" onClick={() => setEditing(null)}><X className="size-3.5" /></button>
              </>
            ) : <span className="font-mono tabular">{money(d.amount)}</span>}
            <span className="text-muted-foreground">{fmtDate(d.paid_on)}</span>
            <span className="truncate text-muted-foreground">{d.reference ?? ""}</span>
            <span className="ml-auto text-muted-foreground">{d.recorded_by_name}</span>
            {isAdmin && editing?.id !== d.id && (
              <>
                <button data-testid={`onspot-deposit-edit-${d.id}`} aria-label="Edit deposit" className="rounded p-1 text-sky-300 transition-colors duration-150 hover:bg-sky-500/10"
                  onClick={() => setEditing({ id: d.id, amount: String(d.amount) })}><Pencil className="size-3.5" /></button>
                <button data-testid={`onspot-deposit-delete-${d.id}`} aria-label="Remove deposit" className="rounded p-1 text-red-300 transition-colors duration-150 hover:bg-red-500/10"
                  onClick={() => window.confirm("Remove this deposit? Outstanding, excess and adjustments are recalculated.") && remove.mutate(d.id)}><Trash2 className="size-3.5" /></button>
              </>
            )}
          </li>
        ))}
      </ul>
      {canAdd && policy.fields.gross_premium !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <Input data-testid="onspot-deposit-amount-input" type="number" step="any" min="0" placeholder="Deposit amount" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-40 font-mono" />
          <Input data-testid="onspot-deposit-reference-input" placeholder="UTR / receipt no. (optional)" value={reference} onChange={(e) => setReference(e.target.value.toUpperCase())} className="min-w-44 flex-1" />
          <Button size="sm" data-testid="onspot-deposit-record-button" disabled={amount.trim() === "" || !(Number(amount) >= 0) || add.isPending} onClick={() => add.mutate()}>
            <Plus className="size-4" /> Record deposit
          </Button>
        </div>
      )}
    </div>
  );
}
