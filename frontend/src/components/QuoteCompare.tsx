import { CheckCircle2, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { InsurerQuoteFile } from "@/lib/types";

const inr = (n: number | null | undefined) => (n == null ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);
const ROWS: [string, (q: InsurerQuoteFile) => string][] = [
  ["IDV", (q) => inr(q.idv)], ["OD premium", (q) => inr(q.od_premium)], ["TP premium", (q) => inr(q.tp_premium)],
  ["Add-on premium", (q) => inr(q.addon_premium)], ["GST", (q) => inr(q.gst)],
];

/** Insurer quotations side by side (one column per company, lowest total first) so the partner can finalise at a glance. */
export function QuoteCompare({ quotes, selectedId, canSelect, pending, onSelect, onView }: {
  quotes: InsurerQuoteFile[]; selectedId: string | null; canSelect: boolean; pending: boolean; onSelect: (id: string) => void; onView: (q: InsurerQuoteFile) => void;
}) {
  const qs = [...quotes].sort((a, b) => a.total_premium - b.total_premium);
  const low = qs[0]?.total_premium ?? 0;
  const highIdv = Math.max(...qs.map((q) => q.idv ?? 0));
  const allCovers = [...new Set(qs.flatMap((q) => q.covers))];
  return (
    <div className="overflow-x-auto pb-1" data-testid="qr-compare">
      <div className="grid min-w-max gap-x-3" style={{ gridTemplateColumns: `9rem repeat(${qs.length}, minmax(11rem, 1fr))` }}>
        <div />
        {qs.map((q, i) => (
          <div key={q.id} data-testid={`qr-compare-col-${q.id}`} className={cn("rounded-t-xl border-x border-t px-3 pt-3 transition-shadow duration-200",
            selectedId === q.id ? "border-green-500 bg-green-50" : i === 0 ? "border-[#93C5FD] bg-[#EFF6FF]" : "border-border bg-white")}>
            <div className="flex items-center gap-1 text-[11px] font-semibold">
              {selectedId === q.id ? <span className="inline-flex items-center gap-1 text-green-700"><CheckCircle2 className="size-3.5" /> Finalised</span>
                : i === 0 ? <span className="rounded bg-green-100 px-1.5 text-green-700">Lowest premium</span> : <span className="text-muted-foreground">+{inr(q.total_premium - low)} vs lowest</span>}
            </div>
            <p className="mt-1 font-heading text-[15px] font-bold leading-tight text-[#0F2747]" data-testid={`qr-compare-insurer-${q.id}`}>{q.insurer}</p>
            <p className="mt-1 font-mono text-xl font-bold text-[#1D4ED8]" data-testid={`qr-compare-total-${q.id}`}>{inr(q.total_premium)}</p>
            <p className="text-[10px] text-muted-foreground">Total premium{q.valid_until ? ` · valid until ${q.valid_until}` : ""}</p>
          </div>))}
        {ROWS.map(([label, val]) => (
          <div key={label} className="contents">
            <div className="flex items-center text-[12px] font-medium text-muted-foreground">{label}</div>
            {qs.map((q) => (
              <div key={q.id} className={cn("border-x px-3 py-1.5 font-mono text-[13px]", selectedId === q.id ? "border-green-500 bg-green-50/60" : "border-border bg-white",
                label === "IDV" && q.idv != null && q.idv === highIdv && qs.length > 1 && "font-semibold text-green-700")}>{val(q)}</div>))}
          </div>))}
        <div className="flex items-start pt-1.5 text-[12px] font-medium text-muted-foreground">Covers</div>
        {qs.map((q) => (
          <div key={q.id} className={cn("border-x px-3 py-1.5 text-[11px]", selectedId === q.id ? "border-green-500 bg-green-50/60" : "border-border bg-white")} data-testid={`qr-compare-covers-${q.id}`}>
            {allCovers.length ? allCovers.map((c) => <div key={c} className={cn(q.covers.includes(c) ? "text-[#0F2747]" : "text-muted-foreground/60 line-through")}>{q.covers.includes(c) ? "✓" : "✗"} {c}</div>) : "—"}
          </div>))}
        <div />
        {qs.map((q) => (
          <div key={q.id} className={cn("flex flex-wrap items-center gap-2 rounded-b-xl border-x border-b px-3 py-2", selectedId === q.id ? "border-green-500 bg-green-50" : "border-border bg-white")}>
            {q.has_file && <button type="button" data-testid={`qr-compare-view-${q.id}`} onClick={() => onView(q)} className="inline-flex items-center gap-1 text-[12px] font-medium text-[#1D4ED8] hover:underline"><Eye className="size-3.5" /> Quote PDF</button>}
            {canSelect && selectedId !== q.id && <Button size="sm" data-testid={`qr-compare-select-${q.id}`} disabled={pending} onClick={() => onSelect(q.id)}
              className="ml-auto h-7 bg-[#16A34A] text-white transition-colors duration-150 hover:bg-[#15803D]">Finalise</Button>}
          </div>))}
      </div>
    </div>
  );
}
