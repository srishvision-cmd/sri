import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Building2, Check, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SimpleSelect } from "@/components/SimpleSelect";
import { BrokerRematch } from "@/components/BrokerRematch";
import { apiGet, apiPost, apiPut } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { BrokerMapApplyIn, BrokerMapItem, BrokerMapProposal, BrokerMapResult, PolicyBroker, PolicyBrokerIn } from "@/lib/types";

type Choice = { action: BrokerMapItem["action"]; broker_id: string; name: string };
const STATUS: Record<BrokerMapProposal["status"], [string, string]> = {
  match: ["Matches master", "bg-emerald-500/15 text-emerald-300"],
  new: ["New broker", "bg-sky-500/15 text-sky-300"],
  uncertain: ["Uncertain — your call", "bg-amber-500/15 text-amber-300"],
};
// uncertain groups are never linked automatically — by default their policies are only flagged "verify"
const defaultChoice = (p: BrokerMapProposal): Choice =>
  p.status === "match" ? { action: "link", broker_id: p.broker_id ?? "", name: "" }
    : p.status === "new" ? { action: "create", broker_id: "", name: p.suggested_name }
      : { action: "flag", broker_id: "", name: p.suggested_name };

/** Broker Master: canonical broker / POS names printed on policies (BRK codes) + review & apply proposed policy mappings. */
export function BrokerMaster() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Record<string, Choice>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [edit, setEdit] = useState<{ id: string; name: string } | null>(null);
  const list = useQuery({ queryKey: ["policy-brokers"], queryFn: () => apiGet<PolicyBroker[]>("/policy-brokers"), enabled: open });
  const review = useQuery({ queryKey: ["policy-broker-review"], queryFn: () => apiGet<BrokerMapProposal[]>("/policy-brokers/review"), enabled: open });
  const proposals = review.data ?? [];
  const pick = (p: BrokerMapProposal) => choice[p.key] ?? defaultChoice(p);
  const set = (p: BrokerMapProposal, c: Partial<Choice>) => { setConfirmed(false); setChoice((s) => ({ ...s, [p.key]: { ...pick(p), ...c } })); };
  const items: BrokerMapItem[] = proposals.map((p) => {
    const c = pick(p);
    return { key: p.key, texts: p.texts.map((t) => t.text), action: c.action, broker_id: c.action === "link" ? c.broker_id || null : null, name: c.action === "create" ? c.name : null,
      note: c.action === "flag" ? `Looks like ${p.candidates.map((x) => `${x.code ? `${x.code} ` : ""}${x.name} (${x.reason})`).join("; ") || "another broker"}` : null };
  });
  const active = items.filter((i) => i.action !== "skip");
  const invalid = active.some((i) => (i.action === "link" && !i.broker_id) || (i.action === "create" && (i.name ?? "").trim().length < 2));
  const refresh = () => ["policy-brokers", "policy-broker-review", "policies"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

  const apply = useMutation({
    mutationFn: () => apiPost<BrokerMapResult>("/policy-brokers/review/apply", { items: active } satisfies BrokerMapApplyIn),
    onSuccess: (r) => {
      refresh(); setChoice({}); setConfirmed(false);
      toast.success(`${r.created} broker${r.created === 1 ? "" : "s"} created · ${r.policies_linked} policies linked · ${r.flagged} flagged to verify · printed names left unchanged`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rename = useMutation({
    mutationFn: (b: PolicyBroker & { newName: string }) => apiPut<PolicyBroker>(`/policy-brokers/${b.id}`, { name: b.newName, aliases: b.aliases } satisfies PolicyBrokerIn),
    onSuccess: (b) => { refresh(); setEdit(null); toast.success(`${b.code} renamed to ${b.name}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const masterOptions = (list.data ?? []).map((b) => ({ value: b.id, label: `${b.code} · ${b.name}` }));

  return (
    <>
      <Button variant="outline" size="sm" data-testid="broker-master-open" onClick={() => { setOpen(true); setConfirmed(false); }}>
        <Building2 className="size-3.5" /> Broker Master
      </Button>
      <Dialog open={open} onOpenChange={(o) => !apply.isPending && setOpen(o)}>
        <DialogContent data-testid="broker-master-dialog" className="max-h-[90vh] overflow-y-auto sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle className="font-heading">Broker Master — brokers / POS printed on policies</DialogTitle>
            <DialogDescription>
              One Broker ID and canonical name per broker. Names are compared after removing PVT LTD / PRIVATE LIMITED / P LTD / LTD / LIMITED, "- HO" / HO, branch codes (_16) and trailing punctuation, ignoring case and spacing; Broking / Brokers count as the same word.
              Applying only links policies to a Broker ID — the name printed on each policy, the commission broker and all history stay unchanged.
            </DialogDescription>
          </DialogHeader>

          <section className="space-y-2" data-testid="broker-master-list">
            <h3 className="text-sm font-semibold">Master records ({list.data?.length ?? 0})</h3>
            {!list.data?.length && <p className="text-xs text-muted-foreground">None yet — create them from the review list below.</p>}
            <div className="divide-y divide-border rounded-lg border border-border">
              {(list.data ?? []).map((b) => (
                <div key={b.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-sm" data-testid={`broker-master-row-${b.code}`}>
                  <span className="w-20 font-mono text-xs text-muted-foreground">{b.code}</span>
                  {edit?.id === b.id ? (
                    <>
                      <Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} className="h-8 max-w-sm" data-testid={`broker-master-name-input-${b.code}`} />
                      <Button size="sm" className="h-8" disabled={rename.isPending || edit.name.trim().length < 2} onClick={() => rename.mutate({ ...b, newName: edit.name })} data-testid={`broker-master-save-${b.code}`}>
                        <Check className="size-3.5" /> Save
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="font-medium" data-testid={`broker-master-name-${b.code}`}>{b.name}</span>
                      <Button size="icon" variant="ghost" className="size-7" onClick={() => setEdit({ id: b.id, name: b.name })} data-testid={`broker-master-edit-${b.code}`} aria-label="Rename">
                        <Pencil className="size-3.5" />
                      </Button>
                    </>
                  )}
                  <span className="ml-auto text-xs text-muted-foreground">{b.policy_count} policies · {b.aliases.length} spelling{b.aliases.length === 1 ? "" : "s"}</span>
                </div>
              ))}
            </div>
          </section>

          {open && <BrokerRematch />}

          <section className="space-y-2" data-testid="broker-review">
            <h3 className="text-sm font-semibold">Review proposed mappings ({proposals.length} unlinked name group{proposals.length === 1 ? "" : "s"})</h3>
            {review.isLoading && <p className="text-xs text-muted-foreground">Checking policies…</p>}
            {!review.isLoading && !proposals.length && <p data-testid="broker-review-none" className="text-xs text-emerald-300">Every printed broker name is linked.</p>}
            {proposals.map((p, i) => {
              const c = pick(p);
              const [label, tone] = STATUS[p.status];
              return (
                <div key={p.key} data-testid={`broker-review-${i}`} className={cn("space-y-2 rounded-lg border p-3", p.status === "uncertain" ? "border-amber-500/40" : "border-border", (c.action === "skip" || c.action === "flag") && "opacity-80")}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", tone)} data-testid={`broker-review-status-${i}`}>{label}</span>
                    {p.branch && <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground">Branch: {p.branch}</span>}
                    <span className="text-xs text-muted-foreground">{p.policy_count} polic{p.policy_count === 1 ? "y" : "ies"}</span>
                  </div>
                  <ul className="text-xs">
                    {p.texts.map((t) => <li key={t.text} className="font-mono">"{t.text}" <span className="text-muted-foreground">× {t.count}</span></li>)}
                  </ul>
                  {p.candidates.length > 0 && (
                    <ul className="space-y-0.5 text-[11px] text-amber-200" data-testid={`broker-review-candidates-${i}`}>
                      {p.candidates.map((x, j) => <li key={j}>Looks like {x.code ? `${x.code} · ` : "unlinked "}<b>{x.name}</b> — {x.reason}</li>)}
                    </ul>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <SimpleSelect value={c.action} onChange={(v) => set(p, { action: (v || "skip") as Choice["action"] })} placeholder="Action" testId={`broker-review-action-${i}`} className="w-52"
                      options={[{ value: "create", label: "Create new broker" }, ...(masterOptions.length ? [{ value: "link", label: "Link to existing broker" }] : []), { value: "flag", label: "Flag policies for my review" }, { value: "skip", label: "Leave unlinked for now" }]} />
                    {c.action === "create" && (
                      <Input value={c.name} onChange={(e) => set(p, { name: e.target.value })} className="h-9 max-w-md" placeholder="Canonical name" data-testid={`broker-review-name-${i}`} />
                    )}
                    {c.action === "link" && (
                      <SimpleSelect value={c.broker_id} onChange={(v) => set(p, { broker_id: v })} placeholder="Pick master broker" testId={`broker-review-link-${i}`} className="w-80" searchable options={masterOptions} />
                    )}
                  </div>
                </div>
              );
            })}
          </section>

          {active.length > 0 && (
            <label className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              <Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(!!v)} data-testid="broker-review-confirm" className="mt-0.5" />
              I have reviewed the list — link / create {active.filter((i) => i.action !== "flag").length}, flag {active.filter((i) => i.action === "flag").length} uncertain group{active.filter((i) => i.action === "flag").length === 1 ? "" : "s"} for review ({items.length - active.length} left as is). Printed names on policies are not changed.
            </label>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} data-testid="broker-review-cancel">Close</Button>
            <Button disabled={!confirmed || !active.length || invalid || apply.isPending} onClick={() => apply.mutate()} data-testid="broker-review-apply">
              Apply {active.length} mapping{active.length === 1 ? "" : "s"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
