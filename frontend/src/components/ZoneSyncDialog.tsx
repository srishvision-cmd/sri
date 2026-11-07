import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import type { CompanyZone, ZoneSyncIn, ZoneSyncOut, ZoneSyncPreview } from "@/lib/types";

const Codes = ({ codes, tone }: { codes: string[]; tone: "add" | "del" }) =>
  codes.length ? <span className={tone === "add" ? "text-teal-700" : "text-red-600 line-through"}>{tone === "add" ? "+" : "−"} {codes.join(", ")}</span> : null;

/** Metro Group Sync: re-apply an edited RTO group to already-saved rules (new version from the effective date). */
export function ZoneSyncDialog({ zone, onClose }: { zone: CompanyZone | null; onClose: () => void }) {
  const qc = useQueryClient();
  const preview = useQuery({
    queryKey: ["zone-sync", zone?.id],
    queryFn: () => apiGet<ZoneSyncPreview>(`/commission/zones/${zone?.id}/sync-preview`),
    enabled: !!zone,
  });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [eff, setEff] = useState("");
  useEffect(() => {
    if (preview.data) { setPicked(new Set(preview.data.rules.map((r) => r.rule_id))); setEff(preview.data.effective_from); }
  }, [preview.data]);
  const apply = useMutation({
    mutationFn: (b: ZoneSyncIn) => apiPost<ZoneSyncOut>(`/commission/zones/${zone?.id}/sync`, b),
    onSuccess: (r) => {
      ["commission-rules", "zone-sync", "company-zones", "my-rates", "commission-compare"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      const bad = r.rows.filter((x) => !x.ok);
      toast.success(`${r.updated} rule${r.updated === 1 ? "" : "s"} updated from ${eff}${r.rate_alerts ? ` · ${r.rate_alerts} partner rate alert${r.rate_alerts === 1 ? "" : "s"} sent` : ""}`);
      bad.forEach((x) => toast.error(`${x.name}: ${x.detail}`));
      if (!bad.length) onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const p = preview.data;
  const ids = [...new Set(p?.rules.map((r) => r.rule_id) ?? [])];
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <Dialog open={!!zone} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-4xl" data-testid="zone-sync-dialog">
        <DialogHeader>
          <DialogTitle>Sync saved rules · {zone?.name}</DialogTitle>
          <DialogDescription>Rules still carrying this group's old RTO codes get a new version with the new codes from the effective date. Earlier policies keep the old version; commission already saved on policies never changes.</DialogDescription>
        </DialogHeader>
        {preview.isLoading && <p className="py-8 text-center text-sm text-muted-foreground">Checking saved rules…</p>}
        {preview.isError && <p className="text-sm text-red-600">{errorMessage(preview.error)}</p>}
        {p && (
          <div className="space-y-3">
            <div className="grid gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs sm:grid-cols-2" data-testid="zone-sync-codes">
              <div><b>Rules were in step with</b> ({p.old_codes.length}): <span className="font-mono">{p.old_codes.join(", ") || "— (new group)"}</span></div>
              <div><b>Group now</b> ({p.new_codes.length}): <span className="font-mono">{p.new_codes.join(", ")}</span></div>
            </div>
            {p.rules.length === 0 ? (
              <p data-testid="zone-sync-empty" className="rounded-lg border border-dashed border-border py-8 text-center text-sm text-muted-foreground">All saved rules already match this group — nothing to sync.</p>
            ) : (
              <div className="max-h-[50vh] overflow-auto rounded-lg border border-border">
                <table className="w-full text-xs" data-testid="zone-sync-table">
                  <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
                    <tr><th className="px-2 py-2"><Checkbox data-testid="zone-sync-all" checked={picked.size === ids.length} onCheckedChange={(v) => setPicked(new Set(v ? ids : []))} /></th>
                      <th className="px-2 py-2">Rule</th><th className="px-2 py-2">Condition</th><th className="px-2 py-2">Before</th><th className="px-2 py-2">After</th></tr>
                  </thead>
                  <tbody>
                    {p.rules.map((r) => (
                      <tr key={`${r.rule_id}-${r.field}`} data-testid={`zone-sync-row-${r.rule_id}`} className="border-t border-border/60 align-top">
                        <td className="px-2 py-2"><Checkbox data-testid={`zone-sync-pick-${r.rule_id}`} checked={picked.has(r.rule_id)} onCheckedChange={() => toggle(r.rule_id)} /></td>
                        <td className="px-2 py-2"><div className="font-medium">{r.name}</div><div className="text-muted-foreground">{r.kind === "receivable" ? "Receivable" : "Payable"} · {r.insurer ?? "All companies"}</div></td>
                        <td className="whitespace-nowrap px-2 py-2">{r.field === "rtos" ? "RTO in (Metro)" : "RTO not in (Non-Metro)"}</td>
                        <td className="px-2 py-2 font-mono">{r.before.length} codes</td>
                        <td className="px-2 py-2 font-mono"><div>{r.after.length} codes</div><Codes codes={r.added} tone="add" /> <Codes codes={r.removed} tone="del" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
        <DialogFooter className="items-end gap-2 sm:justify-between">
          <div className="space-y-1">
            <Label htmlFor="zone-sync-from" className="text-xs">Effective from (within this month)</Label>
            <Input id="zone-sync-from" type="date" value={eff} onChange={(e) => setEff(e.target.value)} data-testid="zone-sync-from" className="w-44" />
          </div>
          <Button data-testid="zone-sync-apply" disabled={!p || picked.size === 0 || !eff || apply.isPending} onClick={() => apply.mutate({ rule_ids: [...picked], effective_from: eff })}>
            <RefreshCw className="size-4" /> {apply.isPending ? "Updating…" : `Update ${picked.size} rule${picked.size === 1 ? "" : "s"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
