import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Combine, FileDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { MergeAllResult, MergeGroup, MergeIn, MergeLogEntry, MergeResult, RuleKind } from "@/lib/types";
import { productLabel } from "@/lib/productNames";

const list = (v: string[], all: string) => (v.length ? productLabel(v.join(", ")) : all);

/** "Find mergeable rules": groups differing only in vehicle age (GCV / PCV sub-products = one family), merged into one rule after a dry run. */
export function RuleMergeButton({ kind }: { kind: RuleKind }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<MergeGroup | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const log = useQuery({ queryKey: ["merge-log", kind], queryFn: () => apiGet<MergeLogEntry[]>(`/commission/rules/merge-log?kind=${kind}`), enabled: open && showLog });
  const groups = useQuery({ queryKey: ["mergeable-rules", kind], queryFn: () => apiGet<MergeGroup[]>(`/commission/rules/mergeable?kind=${kind}`), enabled: open, staleTime: 0 });
  const merge = useMutation({
    mutationFn: (g: MergeGroup) => apiPost<MergeResult>(`/commission/rules/merge?kind=${kind}`, { rule_ids: g.rules.map((r) => r.id) } satisfies MergeIn),
    onSuccess: (r) => {
      setConfirm(null);
      toast.success(`Merged ${r.deleted} rules into one (All ages)`);
      ["mergeable-rules", "commission-rules", "merge-log"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    },
    onError: (e) => { setConfirm(null); toast.error(errorMessage(e)); groups.refetch(); },
  });
  const mergeAll = useMutation({
    mutationFn: () => apiPost<MergeAllResult>(`/commission/rules/merge-all-safe?kind=${kind}`, {}),
    onSuccess: (r) => {
      setConfirmAll(false);
      toast.success(`Merged ${r.merged_groups} group${r.merged_groups === 1 ? "" : "s"} (${r.deleted} rules → ${r.merged_groups})${r.skipped ? ` · ${r.skipped} not safe, left as they are` : ""}`);
      ["mergeable-rules", "commission-rules", "merge-log"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    },
    onError: (e) => { setConfirmAll(false); toast.error(errorMessage(e)); groups.refetch(); },
  });
  const undo = useMutation({
    mutationFn: (id: string) => apiPost<MergeLogEntry>(`/commission/rules/merge-log/${id}/undo`, {}),
    onSuccess: (e) => {
      toast.success(`Merge undone — ${e.originals.length} original rules restored`);
      ["mergeable-rules", "commission-rules", "merge-log"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const busy = merge.isPending || mergeAll.isPending || undo.isPending;
  const data = groups.data ?? [];
  const safe = data.filter((g) => g.safe).length;
  return (
    <>
      <Button variant="outline" data-testid={`${kind}-find-mergeable-button`} onClick={() => setOpen(true)}>
        <Combine className="size-4" /> Find mergeable rules
      </Button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent data-testid={`${kind}-mergeable-dialog`} className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle className="font-heading">Mergeable {kind} rules</DialogTitle>
            <DialogDescription>
              Rules with the same company, product (GCV / PCV sub-products count as one), {kind === "receivable" ? "broker" : "partner / group"}, GVW, RTOs, NCB, business type, every other condition and exactly the same % that differ only in vehicle age.
              Each group was checked against every policy: a merge is offered only when no policy's commission would change.
            </DialogDescription>
          </DialogHeader>
          {groups.isLoading && <p className="text-sm text-muted-foreground">Checking rules and policies…</p>}
          {!groups.isLoading && !data.length && <p data-testid={`${kind}-mergeable-none`} className="text-sm text-emerald-300">No mergeable rules found.</p>}
          <div className="flex flex-wrap items-center gap-2">
            {data.length > 0 && <p className="text-xs text-muted-foreground" data-testid={`${kind}-mergeable-summary`}>{data.length} group{data.length === 1 ? "" : "s"} · {safe} safe to merge</p>}
            <div className="ml-auto flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setShowLog((v) => !v)} data-testid={`${kind}-merge-history-toggle`}>{showLog ? "Hide" : "Show"} merge history</Button>
              {safe > 0 && <Button size="sm" onClick={() => setConfirmAll(true)} disabled={busy} data-testid={`${kind}-merge-all-safe-button`}>Merge all safe groups ({safe})</Button>}
            </div>
          </div>
          {showLog && (
            <div data-testid={`${kind}-merge-history`} className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3 text-xs">
              <div className="flex items-center font-semibold text-foreground">
                Merge history
                {!!log.data?.length && (
                  <a href={`/api/commission/rules/merge-log/excel?kind=${kind}`} className="ml-auto" data-testid={`${kind}-merge-history-excel-download`}>
                    <Button size="sm" variant="outline" className="h-7"><FileDown className="size-3.5" /> Download Excel</Button>
                  </a>
                )}
              </div>
              {log.isLoading && <p className="text-muted-foreground">Loading…</p>}
              {!log.isLoading && !log.data?.length && <p className="text-muted-foreground" data-testid={`${kind}-merge-history-empty`}>No merges yet.</p>}
              {(log.data ?? []).map((e) => (
                <div key={e.id} data-testid={`${kind}-merge-log-${e.id}`} className={cn("rounded border border-border/60 bg-card/60 p-2", e.undone_at && "opacity-60")}>
                  <div className="float-right ml-2">
                    {e.undone_at ? (
                      <span className="text-amber-300" data-testid={`${kind}-merge-log-undone-${e.id}`}>Undone {new Date(e.undone_at).toLocaleString("en-IN")} · {e.undone_by}</span>
                    ) : (
                      <Button size="sm" variant="outline" className="h-7" disabled={busy} data-testid={`${kind}-merge-log-undo-${e.id}`}
                        onClick={() => window.confirm(`Undo this merge? The ${e.originals.length} original rules come back and the merged rule "${e.merged_name ?? "Rule"}" is removed.`) && undo.mutate(e.id)}>
                        Undo
                      </Button>
                    )}
                  </div>
                  <div><b>{new Date(e.at).toLocaleString("en-IN")}</b> · {e.by} · {e.insurer ?? "All companies"} · {list(e.products, "All products")} · <span className="text-sky-300">{e.rate}</span> → one rule "{e.merged_name ?? "Rule"}"</div>
                  <ul className="mt-0.5 text-muted-foreground">
                    {e.originals.map((o) => <li key={o.id}>• {o.name ?? "Rule"} — Age: {list(o.vehicle_ages, "All")} · Business: {list(o.business_types, "All")}</li>)}
                  </ul>
                </div>
              ))}
            </div>
          )}
          <div className="space-y-2">
            {data.map((g, i) => (
              <div key={g.rules.map((r) => r.id).join()} data-testid={`${kind}-merge-group-${i}`} className={cn("space-y-2 rounded-lg border p-3 text-sm", g.safe ? "border-border" : "border-amber-500/40 opacity-80")}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-medium">{g.insurer ?? "All companies"} · {list(g.products, "All products")} · <span className="text-sky-300">{g.rate}</span></div>
                    <div className="text-xs text-muted-foreground">{g.scope} · {g.conditions}</div>
                  </div>
                  {g.safe ? (
                    <Button size="sm" onClick={() => setConfirm(g)} disabled={busy} data-testid={`${kind}-merge-group-button-${i}`}>Merge into one rule</Button>
                  ) : (
                    <span className="text-xs text-amber-300" data-testid={`${kind}-merge-group-blocked-${i}`}>{g.reason}</span>
                  )}
                </div>
                <ul className="grid gap-x-4 text-xs text-muted-foreground sm:grid-cols-2">
                  {g.rules.map((r) => <li key={r.id}>• {r.name ?? "Rule"} — {list(r.products, "All products")} · Age: {list(r.vehicle_ages, "All")}</li>)}
                </ul>
                <div className="rounded border border-sky-500/30 bg-sky-500/5 px-2 py-1 text-xs" data-testid={`${kind}-merge-group-result-${i}`}>
                  <span className="font-semibold text-sky-200">Result → </span>{g.merged_rule}
                </div>
                {g.also_covers.length > 0 && (
                  <p className="text-[11px] text-sky-200" data-testid={`${kind}-merge-group-also-${i}`}>Also covers: {g.also_covers.join(", ")} (no current policy is affected)</p>
                )}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={confirmAll} onOpenChange={(o) => !o && !mergeAll.isPending && setConfirmAll(false)}>
        <DialogContent data-testid={`${kind}-merge-all-confirm-dialog`} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Merge all {safe} safe groups?</DialogTitle>
            <DialogDescription>
              Each safe group becomes one rule with All ages (business type, RTOs, NCB and every other condition unchanged) at the same %, and its separate rules are deleted. Every group is re-checked just before it is merged; groups that are not safe stay as they are. Every merge is recorded in the merge history.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmAll(false)} disabled={mergeAll.isPending} data-testid={`${kind}-merge-all-cancel`}>Cancel</Button>
            <Button onClick={() => mergeAll.mutate()} disabled={mergeAll.isPending} data-testid={`${kind}-merge-all-confirm`}>{mergeAll.isPending ? "Merging…" : `Merge ${safe} groups`}</Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={!!confirm} onOpenChange={(o) => !o && !merge.isPending && setConfirm(null)}>
        <DialogContent data-testid={`${kind}-merge-confirm-dialog`} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Merge {confirm?.rules.length} rules?</DialogTitle>
            <DialogDescription>These rules are deleted and replaced by the one rule below. Policy data and commission already saved do not change.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-xs" data-testid={`${kind}-merge-confirm-preview`}>
            <div className="font-semibold">Rules to be deleted</div>
            <ul className="space-y-0.5 text-muted-foreground">
              {confirm?.rules.map((r) => <li key={r.id}>• {r.name ?? "Rule"} — {list(r.products, "All products")} · Age: {list(r.vehicle_ages, "All")} · Business: {list(r.business_types, "All")}</li>)}
            </ul>
            <div className="font-semibold">Merged rule</div>
            <p className="rounded border border-sky-500/30 bg-sky-500/5 p-2" data-testid={`${kind}-merge-confirm-result`}>{confirm?.merged_rule}</p>
            {!!confirm?.also_covers.length && <p className="text-sky-200">Also covers: {confirm.also_covers.join(", ")}</p>}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(null)} disabled={merge.isPending} data-testid={`${kind}-merge-cancel`}>Cancel</Button>
            <Button onClick={() => confirm && merge.mutate(confirm)} disabled={merge.isPending} data-testid={`${kind}-merge-confirm`}>{merge.isPending ? "Merging…" : "Merge into one rule"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
