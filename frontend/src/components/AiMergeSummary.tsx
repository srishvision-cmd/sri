import { Layers, Split } from "lucide-react";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/aiGrid";
import type { AiGridMerge, AiGridRow } from "@/lib/types";

const rate = (r: AiGridRow) => [["OD", r.od_percent], ["TP", r.tp_percent], ["Net", r.net_percent], ["OD+TP", r.odtp_percent]]
  .filter(([, v]) => v != null).map(([k, v]) => `${k} ${v}%`).concat(r.flat_amount != null ? [`Flat ₹${r.flat_amount}`] : []).join(" + ");
const dimText = (r: AiGridRow) => [
  r.rtos && `RTO ${r.rtos}`,
  (r.cc_min != null || r.cc_max != null) && `CC ${r.cc_min ?? 0}–${r.cc_max ?? "∞"}`,
  (r.gvw_min != null || r.gvw_max != null) && `GVW ${r.gvw_min ?? 0}–${r.gvw_max ?? "∞"}`,
].filter(Boolean).join(" · ") || "—";

/** Consolidation summary on the AI check screen: what was collapsed and why; "Keep separate" puts the original rows back. */
export function AiMergeSummary({ merges, split, onSplit }: { merges: AiGridMerge[]; split: Set<number>; onSplit: (i: number) => void }) {
  const active = merges.filter((_, i) => !split.has(i));
  const saved = active.reduce((n, m) => n + m.sources.length - 1, 0);
  return (
    <div data-testid="grid-ai-merge-summary" className="space-y-2 rounded-lg border border-sky-500/30 bg-sky-500/5 p-3 text-xs">
      <div className="flex items-center gap-2 font-semibold text-foreground">
        <Layers className="size-4 text-sky-300" />
        Consolidation: {plural(active.length, "group")} collapsed · {plural(saved, "rule")} fewer
        <span className="font-normal text-muted-foreground">— only rows with the same company, product, business type, NCB and every other condition, exactly the same %, differing only in RTO / CC / GVW.</span>
      </div>
      {merges.map((m, i) => (
        <div key={i} data-testid={`grid-ai-merge-${i}`} className={split.has(i) ? "rounded-md border border-border/60 bg-card/50 p-2 opacity-60" : "rounded-md border border-border bg-card/70 p-2"}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-foreground" data-testid={`grid-ai-merge-reason-${i}`}>{m.reason}</div>
              <div className="text-muted-foreground">
                Merged rule: <b className="text-sky-200">{m.dims.map((d) => `All ${d === "RTO" ? "RTOs" : d}`).join(" · ") || "same row"}</b> · {rate(m.row)}
              </div>
            </div>
            {split.has(i) ? (
              <span className="text-amber-300" data-testid={`grid-ai-merge-split-${i}`}>Kept as {plural(m.sources.length, "separate row")}</span>
            ) : (
              <Button size="sm" variant="outline" className="h-7" onClick={() => onSplit(i)} data-testid={`grid-ai-merge-keep-separate-${i}`}>
                <Split className="size-3.5" /> Keep separate
              </Button>
            )}
          </div>
          <ul className="mt-1 grid gap-x-4 text-[11px] text-muted-foreground sm:grid-cols-2 lg:grid-cols-3">
            {m.sources.map((s, j) => <li key={j} data-testid={`grid-ai-merge-${i}-source-${j}`}>• {dimText(s)} — {rate(s)}</li>)}
          </ul>
        </div>
      ))}
    </div>
  );
}
