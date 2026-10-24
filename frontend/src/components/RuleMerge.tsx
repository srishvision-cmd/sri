import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Combine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { MergeGroup, MergeIn, MergeResult, RuleKind } from "@/lib/types";

const list = (v: string[], all: string) => (v.length ? v.join(", ") : all);

/** "Find mergeable rules": groups differing only in vehicle age / business type, merged into one rule after a dry run. */
export function RuleMergeButton({ kind }: { kind: RuleKind }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<MergeGroup | null>(null);
  const groups = useQuery({ queryKey: ["mergeable-rules", kind], queryFn: () => apiGet<MergeGroup[]>(`/commission/rules/mergeable?kind=${kind}`), enabled: open, staleTime: 0 });
  const merge = useMutation({
    mutationFn: (g: MergeGroup) => apiPost<MergeResult>(`/commission/rules/merge?kind=${kind}`, { rule_ids: g.rules.map((r) => r.id) } satisfies MergeIn),
    onSuccess: (r) => {
      setConfirm(null);
      toast.success(`Merged ${r.deleted} rules into one (All ages · All business types)`);
      ["mergeable-rules", "commission-rules"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    },
    onError: (e) => { setConfirm(null); toast.error(errorMessage(e)); groups.refetch(); },
  });
  const data = groups.data ?? [];
  const safe = data.filter((g) => g.safe).length;
  return (
    <>
      <Button variant="outline" data-testid={`${kind}-find-mergeable-button`} onClick={() => setOpen(true)}>
        <Combine className="size-4" /> Find mergeable rules
      </Button>
      <Dialog open={open} onOpenChange={(o) => !merge.isPending && setOpen(o)}>
        <DialogContent data-testid={`${kind}-mergeable-dialog`} className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle className="font-heading">Mergeable {kind} rules</DialogTitle>
            <DialogDescription>
              Rules with the same company, product, {kind === "receivable" ? "broker" : "partner / group"}, GVW, every other condition and exactly the same % that differ only in vehicle age or business type.
              Each group was checked against every policy: a merge is offered only when no policy's commission would change.
            </DialogDescription>
          </DialogHeader>
          {groups.isLoading && <p className="text-sm text-muted-foreground">Checking rules and policies…</p>}
          {!groups.isLoading && !data.length && <p data-testid={`${kind}-mergeable-none`} className="text-sm text-emerald-300">No mergeable rules found.</p>}
          {data.length > 0 && <p className="text-xs text-muted-foreground" data-testid={`${kind}-mergeable-summary`}>{data.length} group{data.length === 1 ? "" : "s"} · {safe} safe to merge</p>}
          <div className="space-y-2">
            {data.map((g, i) => (
              <div key={g.rules.map((r) => r.id).join()} data-testid={`${kind}-merge-group-${i}`} className={cn("space-y-2 rounded-lg border p-3 text-sm", g.safe ? "border-border" : "border-amber-500/40 opacity-80")}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-medium">{g.insurer ?? "All companies"} · {list(g.products, "All products")} · <span className="text-sky-300">{g.rate}</span></div>
                    <div className="text-xs text-muted-foreground">{g.scope} · {g.conditions}</div>
                  </div>
                  {g.safe ? (
                    <Button size="sm" onClick={() => setConfirm(g)} disabled={merge.isPending} data-testid={`${kind}-merge-group-button-${i}`}>Merge into one rule</Button>
                  ) : (
                    <span className="text-xs text-amber-300" data-testid={`${kind}-merge-group-blocked-${i}`}>{g.reason}</span>
                  )}
                </div>
                <ul className="grid gap-x-4 text-xs text-muted-foreground sm:grid-cols-2">
                  {g.rules.map((r) => <li key={r.id}>• {r.name ?? "Rule"} — Age: {list(r.vehicle_ages, "All")} · Business: {list(r.business_types, "All")}</li>)}
                </ul>
                {(g.ages_added.length > 0 || g.business_added.length > 0) && (
                  <p className="text-[11px] text-sky-200">All ages / All business also covers: {[...g.ages_added, ...g.business_added].join(", ")} (no current policy is affected)</p>
                )}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={!!confirm} onOpenChange={(o) => !o && !merge.isPending && setConfirm(null)}>
        <DialogContent data-testid={`${kind}-merge-confirm-dialog`} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Merge {confirm?.rules.length} rules?</DialogTitle>
            <DialogDescription>
              They are replaced by one rule — {confirm?.insurer ?? "All companies"} · {confirm?.rate} · All ages · All business types — and the {confirm?.rules.length} separate rules are deleted. Policy data and commission already saved do not change.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(null)} disabled={merge.isPending} data-testid={`${kind}-merge-cancel`}>Cancel</Button>
            <Button onClick={() => confirm && merge.mutate(confirm)} disabled={merge.isPending} data-testid={`${kind}-merge-confirm`}>{merge.isPending ? "Merging…" : "Merge into one rule"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
