import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Eye, Trash2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { apiDelete, apiGetOpen } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { INSP_STATUS, METHOD_LABEL, QBadge, inr, shareBlock } from "@/components/qr/qrMeta";
import type { InsurerQuoteFile, QuoteRequest } from "@/lib/types";

export function openQuoteDoc(qr: QuoteRequest, q: InsurerQuoteFile) {
  const p = q.method === "internal" && q.calc_id ? `/calculator/quotes/${q.calc_id}/pdf?insurers=${encodeURIComponent(q.insurer)}&inline=true` : `/quote-requests/${qr.id}/quotes/${q.id}/file`;
  apiGetOpen(p, q.file_name ?? "quotation.pdf").catch((e) => toast.error(errorMessage(e)));
}

/** Coverage differences between quotations — shown so materially different covers are never compared as equal. */
export function coverageDiff(qs: InsurerQuoteFile[]): string[] {
  if (qs.length < 2) return [];
  const all = [...new Set(qs.flatMap((q) => q.covers))];
  const out = qs.map((q) => ({ q, miss: all.filter((c) => !q.covers.includes(c)) })).filter((x) => x.miss.length).map((x) => `${x.q.insurer} has no ${x.miss.join(", ")}`);
  const typed = qs.filter((q) => q.policy_type);  // blanks are unknown, not a difference
  if (new Set(typed.map((q) => q.policy_type)).size > 1) out.push(`Policy types differ: ${typed.map((q) => `${q.insurer} ${q.policy_type}`).join(" · ")}`);
  const withIdv = qs.filter((q) => q.idv != null);
  if (new Set(withIdv.map((q) => q.idv)).size > 1) out.push(`IDV differs: ${withIdv.map((q) => `${q.insurer} ${inr(q.idv)}`).join(" · ")}`);
  return out;
}

export function CompareTable({ qr, staff, closed, picked, setPicked, onChange }: {
  qr: QuoteRequest; staff: boolean; closed: boolean; picked: string[]; setPicked: (ids: string[]) => void; onChange: (r: QuoteRequest) => void;
}) {
  const remove = useMutation({ mutationFn: (qid: string) => apiDelete<QuoteRequest>(`/quote-requests/${qr.id}/quotes/${qid}`), onSuccess: onChange, onError: (e) => toast.error(errorMessage(e)) });
  const qs = [...qr.quotes].sort((a, b) => a.total_premium - b.total_premium);
  const pending = qr.preferred_insurers.filter((n) => !qr.quotes.some((q) => q.insurer === n));
  const diff = coverageDiff(picked.length > 1 ? qs.filter((q) => picked.includes(q.id)) : qs);
  const low = qs.find((q) => q.qstatus !== "rejected" && q.qstatus !== "expired")?.id;

  return (
    <div className="space-y-2" data-testid="qr-ws-compare">
      {diff.length > 0 && <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[12px] text-amber-900" data-testid="qr-coverage-diff">
        <p className="flex items-center gap-1 font-semibold"><AlertTriangle className="size-3.5" /> Coverage differs — compare with care</p>
        <ul className="ml-5 list-disc">{diff.map((d) => <li key={d}>{d}</li>)}</ul></div>}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-[12px]" data-testid="qr-compare-table">
          <thead className="bg-[#F8FAFC] text-left text-[11px] text-muted-foreground">
            <tr>{["", "Insurance Company", "Method", "OD", "TP", "Add-on", "GST", "Total", "Inspection", "Approval Status", "Validity", "Action"].map((h, i) => <th key={i} className="whitespace-nowrap px-2 py-1.5 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {qs.length === 0 && pending.length === 0 && <tr><td colSpan={12} className="py-6 text-center text-muted-foreground">No quotations yet — calculate a premium or upload an insurer quote.</td></tr>}
            {qs.map((q) => {
              const block = shareBlock(q);
              return (
                <tr key={q.id} className={cn("border-t border-border/60", picked.includes(q.id) && "bg-[#EFF6FF]", q.qstatus === "partner_selected" && "bg-green-50")} data-testid={`qr-cmp-${q.id}`}>
                  <td className="px-2 py-1.5">{staff && <Checkbox data-testid={`qr-cmp-pick-${q.id}`} disabled={!!block} title={block ?? "Select for sharing"} checked={picked.includes(q.id)}
                    onCheckedChange={(c) => setPicked(c ? [...picked, q.id] : picked.filter((x) => x !== q.id))} />}</td>
                  <td className="px-2 py-1.5 font-medium">{q.insurer}{q.id === low && <span className="ml-1 rounded bg-green-100 px-1 text-[10px] font-semibold text-green-700">Lowest</span>}
                    {q.insurer_ref && <div className="text-[10px] text-muted-foreground">Ref {q.insurer_ref}</div>}{q.covers.length > 0 && <div className="text-[10px] text-muted-foreground">{q.covers.join(", ")}</div>}</td>
                  <td className="px-2 py-1.5"><span className={cn("whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold", q.method === "internal" ? "bg-[#EDE9FE] text-violet-800" : "bg-teal-50 text-teal-800")} data-testid={`qr-cmp-method-${q.id}`}>{METHOD_LABEL[q.method]}</span>
                    {q.calc_number && <div className="font-mono text-[10px] text-muted-foreground">{q.calc_number}</div>}</td>
                  <td className="px-2 py-1.5 font-mono">{inr(q.od_premium)}</td><td className="px-2 py-1.5 font-mono">{inr(q.tp_premium)}</td><td className="px-2 py-1.5 font-mono">{inr(q.addon_premium)}</td>
                  <td className="px-2 py-1.5 font-mono">{inr(q.gst)}</td><td className="px-2 py-1.5 font-mono font-bold">{inr(q.total_premium)}</td>
                  <td className="px-2 py-1.5 text-[11px]">{q.inspection.required ? <span className="text-amber-800">Required · {INSP_STATUS[q.inspection.status]}</span> : "Not required"}</td>
                  <td className="px-2 py-1.5"><QBadge s={q.qstatus} testId={`qr-cmp-status-${q.id}`} /></td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-[11px]">{q.valid_until ?? "—"}</td>
                  <td className="whitespace-nowrap px-2 py-1.5">
                    {(q.has_file || q.calc_id) && <button type="button" className="mr-2 text-[#1D4ED8]" aria-label="View" data-testid={`qr-cmp-view-${q.id}`} onClick={() => openQuoteDoc(qr, q)}><Eye className="inline size-4" /></button>}
                    {staff && !closed && !["shared", "partner_selected"].includes(q.qstatus) && <button type="button" className="text-red-600" aria-label="Remove" data-testid={`qr-cmp-remove-${q.id}`} onClick={() => remove.mutate(q.id)}><Trash2 className="inline size-4" /></button>}
                  </td>
                </tr>
              );
            })}
            {pending.map((n) => (
              <tr key={`p-${n}`} className="border-t border-border/60 text-muted-foreground" data-testid={`qr-cmp-pending-${n}`}>
                <td /><td className="px-2 py-1.5 font-medium text-[#334155]">{n}</td><td className="px-2 py-1.5 text-[11px]">Requested by partner</td>
                <td colSpan={6} className="px-2 py-1.5 text-center">—</td><td className="px-2 py-1.5"><QBadge s="not_calculated" /></td><td colSpan={2} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
