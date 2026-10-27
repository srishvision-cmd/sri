import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Tags } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import type { ReclassifyApplyIn, ReclassifyPreview, ReclassifyResult } from "@/lib/types";

/** Admin only: explicit historical business-type reclassification — preview, tick, reason, confirm. Commission is never changed. */
export function BusinessTypeReclassify() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} data-testid="reclassify-open-button"><Tags className="size-4" /> Reclassify business types</Button>
      {open && <ReclassifyDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function ReclassifyDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["reclassify-preview"], queryFn: () => apiGet<ReclassifyPreview>("/policies/business-type/reclassify/preview"), staleTime: 0 });
  const [skip, setSkip] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const rows = q.data?.rows ?? [];
  const picked = rows.filter((r) => !skip.includes(r.policy_id)).map((r) => r.policy_id);
  const apply = useMutation({
    mutationFn: () => apiPost<ReclassifyResult>("/policies/business-type/reclassify", { policy_ids: picked, reason: reason.trim() } satisfies ReclassifyApplyIn),
    onSuccess: (r) => {
      toast.success(`${r.updated} policies reclassified${r.skipped ? ` · ${r.skipped} skipped (changed since preview)` : ""} — commission unchanged`);
      qc.invalidateQueries({ queryKey: ["policies"] });
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-4xl" data-testid="reclassify-dialog">
        <DialogHeader>
          <DialogTitle>Reclassify business types (historical)</DialogTitle>
          <DialogDescription>
            Policies whose stored business type differs from the NCB rules. Only the business type changes — saved commission, receivable / payable and statements are never recalculated. Types set by a reviewer are never touched.
          </DialogDescription>
        </DialogHeader>
        {q.isLoading && <p className="text-sm text-muted-foreground">Checking policies…</p>}
        {q.data && (
          <>
            <p className="text-xs text-muted-foreground" data-testid="reclassify-summary">
              {q.data.scanned} policies checked · {q.data.total_changes} would change{q.data.total_changes > rows.length ? ` (first ${rows.length} listed)` : ""} · {picked.length} ticked
            </p>
            {rows.length === 0 ? (
              <p className="rounded-md border border-border bg-muted/30 p-3 text-sm" data-testid="reclassify-empty">Nothing to reclassify — every policy already matches the rules.</p>
            ) : (
              <div className="max-h-80 overflow-auto rounded-md border border-border">
                <table className="w-full text-xs" data-testid="reclassify-table">
                  <thead className="sticky top-0 bg-muted text-left"><tr>{["", "Policy", "Partner", "Current", "Proposed", "Why", "Commission"].map((h) => <th key={h} className="px-2 py-1.5">{h}</th>)}</tr></thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((r) => (
                      <tr key={r.policy_id} data-testid={`reclassify-row-${r.policy_id}`}>
                        <td className="px-2 py-1"><input type="checkbox" checked={!skip.includes(r.policy_id)} onChange={(e) => setSkip(e.target.checked ? skip.filter((x) => x !== r.policy_id) : [...skip, r.policy_id])} data-testid={`reclassify-tick-${r.policy_id}`} /></td>
                        <td className="px-2 py-1 font-mono">{r.policy_number ?? "—"}</td>
                        <td className="px-2 py-1">{r.agent_name ?? "—"}</td>
                        <td className="px-2 py-1">{r.current ?? "blank"}</td>
                        <td className="px-2 py-1 font-semibold">{r.proposed ?? "Review required"}</td>
                        <td className="px-2 py-1 text-muted-foreground">{r.reason}</td>
                        <td className="px-2 py-1">{r.on_statement ? `On ${r.on_statement} · unchanged` : r.commission_saved ? "Saved · unchanged" : "Not saved yet"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for this reclassification (required)" data-testid="reclassify-reason" />
          </>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} data-testid="reclassify-cancel">Cancel</Button>
          <Button onClick={() => apply.mutate()} disabled={!picked.length || reason.trim().length < 3 || apply.isPending} data-testid="reclassify-confirm">
            {apply.isPending ? "Applying…" : `Confirm — reclassify ${picked.length}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
