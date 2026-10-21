import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import type { BrokerMapResult, RematchApplyIn, RematchRow } from "@/lib/types";

/** Broker Master: preview + apply of unlinked policies that now match a master after the cleaned-name rules. */
export function BrokerRematch() {
  const qc = useQueryClient();
  const preview = useQuery({ queryKey: ["policy-broker-rematch"], queryFn: () => apiGet<RematchRow[]>("/policy-brokers/rematch/preview") });
  const rows = preview.data ?? [];
  const [off, setOff] = useState<Set<string>>(new Set()); // printed names the admin unticked
  const picked = rows.filter((r) => !off.has(r.text));
  const apply = useMutation({
    mutationFn: () => apiPost<BrokerMapResult>("/policy-brokers/rematch/apply", { texts: picked.map((r) => r.text) } satisfies RematchApplyIn),
    onSuccess: (r) => {
      ["policy-brokers", "policy-broker-review", "policy-broker-rematch", "policies"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      setOff(new Set());
      toast.success(`${r.policies_linked} policies linked (${r.linked_groups} spelling${r.linked_groups === 1 ? "" : "s"}) · printed names left unchanged`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (preview.isLoading || !rows.length) return null;
  const total = picked.reduce((n, r) => n + r.count, 0);
  return (
    <section data-testid="broker-rematch" className="space-y-2 rounded-lg border border-sky-500/40 bg-sky-500/5 p-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><Wand2 className="size-4 text-sky-300" /> Re-match unlinked policies — preview ({rows.length} spelling{rows.length === 1 ? "" : "s"})</h3>
      <p className="text-xs text-muted-foreground">
        After removing PVT LTD / PRIVATE LIMITED / P LTD / LTD / LIMITED, "- HO" / HO, branch codes like _16 and trailing punctuation, these printed names equal a Broker Master name or alias. Untick any you don't want; only these policies' Broker ID link is set.
      </p>
      <div className="max-h-72 overflow-y-auto rounded border border-border">
        <table className="w-full text-xs">
          <thead className="bg-muted/40 text-left text-muted-foreground">
            <tr><th className="w-8 p-1.5" /><th className="p-1.5">Printed on policy</th><th className="p-1.5">Compared as</th><th className="p-1.5">→ Broker</th><th className="p-1.5 text-right">Policies</th></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.text} className="border-t border-border" data-testid={`broker-rematch-row-${i}`}>
                <td className="p-1.5"><Checkbox checked={!off.has(r.text)} data-testid={`broker-rematch-pick-${i}`}
                  onCheckedChange={(v) => setOff((s) => { const n = new Set(s); if (v) n.delete(r.text); else n.add(r.text); return n; })} /></td>
                <td className="p-1.5 font-mono">{r.text}</td>
                <td className="p-1.5 text-muted-foreground">{r.cleaned}</td>
                <td className="p-1.5"><span className="font-mono text-muted-foreground">{r.code}</span> {r.name}{r.via !== r.name && <span className="text-muted-foreground"> (via "{r.via}")</span>}</td>
                <td className="p-1.5 text-right">{r.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex justify-end">
        <Button size="sm" disabled={!picked.length || apply.isPending} onClick={() => apply.mutate()} data-testid="broker-rematch-apply">
          Link {total} polic{total === 1 ? "y" : "ies"}
        </Button>
      </div>
    </section>
  );
}
