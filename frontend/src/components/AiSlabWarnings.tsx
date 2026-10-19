import { TriangleAlert } from "lucide-react";
import type { KeyedRow } from "@/lib/aiGrid";
import type { AiGridRow } from "@/lib/types";

type Slab = { dim: "GVW" | "CC"; lo: keyof AiGridRow; hi: keyof AiGridRow };
const SLABS: Slab[] = [{ dim: "GVW", lo: "gvw_min", hi: "gvw_max" }, { dim: "CC", lo: "cc_min", hi: "cc_max" }];
// a slab series = rows with every other condition equal; the rates (and name) differ per slab by nature
const IGNORE = new Set<string>(["_key", "name", "needs_review", "review_note", "od_percent", "tp_percent", "net_percent", "odtp_percent", "flat_amount"]);
const num = (v: unknown) => (typeof v === "number" ? v : null);

export type SlabIssue = { dim: "GVW" | "CC"; kind: "gap" | "overlap"; label: string; text: string };

/** Gaps (a range nobody covers) and overlaps (two slabs both cover) in each GVW / CC slab series of the rows. */
export function slabIssues(rows: KeyedRow[]): SlabIssue[] {
  const out: SlabIssue[] = [];
  for (const s of SLABS) {
    const series = new Map<string, KeyedRow[]>();
    for (const r of rows) {
      if (num(r[s.lo]) == null && num(r[s.hi]) == null) continue; // "All" — not a slab
      const key = JSON.stringify(Object.entries(r).filter(([k]) => !IGNORE.has(k) && k !== s.lo && k !== s.hi).map(([k, v]) => [k, typeof v === "string" ? v.trim().toLowerCase() : v]));
      series.set(key, [...(series.get(key) ?? []), r]);
    }
    for (const list of series.values()) {
      if (list.length < 2) continue;
      const sorted = [...list].sort((a, b) => (num(a[s.lo]) ?? 0) - (num(b[s.lo]) ?? 0));
      const f = sorted[0];
      const label = [f.insurer, f.products || f.ptype, f.business_types, f.ncb && `NCB ${f.ncb}`, f.rtos && `RTO ${f.rtos}`].filter(Boolean).join(" · ");
      for (let i = 1; i < sorted.length; i++) {
        const prevHi = num(sorted[i - 1][s.hi]) ?? Infinity;
        const lo = num(sorted[i][s.lo]) ?? 0;
        const range = (r: KeyedRow) => `${num(r[s.lo]) ?? 0}–${num(r[s.hi]) ?? "∞"}`;
        if (lo < prevHi) out.push({ dim: s.dim, kind: "overlap", label, text: `${s.dim} ${range(sorted[i - 1])} and ${range(sorted[i])} overlap (${lo}–${Math.min(prevHi, num(sorted[i][s.hi]) ?? Infinity)} is in both)` });
        else if (lo - prevHi > 1) out.push({ dim: s.dim, kind: "gap", label, text: `${s.dim} ${prevHi}–${lo} is not covered (between ${range(sorted[i - 1])} and ${range(sorted[i])})` });
      }
    }
  }
  return out;
}

/** Warning box on the AI check screen; recalculated on every edit. Saving is not blocked. */
export function AiSlabWarnings({ rows }: { rows: KeyedRow[] }) {
  const issues = slabIssues(rows);
  if (!issues.length) return null;
  return (
    <div data-testid="grid-ai-slab-warnings" className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100">
      <div className="flex items-center gap-2 font-semibold text-amber-200">
        <TriangleAlert className="size-4" /> {issues.length} GVW / CC slab problem{issues.length === 1 ? "" : "s"} — check these against the file before saving
      </div>
      <ul className="space-y-0.5">
        {issues.map((x, i) => (
          <li key={i} data-testid={`grid-ai-slab-${x.kind}-${i}`}>
            <span className={x.kind === "overlap" ? "font-semibold text-red-300" : "font-semibold text-amber-300"}>{x.kind === "overlap" ? "Overlap" : "Gap"}</span> · {x.label}: {x.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
