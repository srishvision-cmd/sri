import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Eye, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { BlobFrame } from "@/components/DocViewer";
import { apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { coverageDiff } from "@/components/qr/CompareTable";
import { METHOD_LABEL, QBadge, inr, shareBlock } from "@/components/qr/qrMeta";
import type { InsurerQuoteFile, QRStatusIn, QuoteRequest, ShareIn } from "@/lib/types";

const docPath = (qr: QuoteRequest, q: InsurerQuoteFile) =>
  q.method === "internal" && q.calc_id ? `/calculator/quotes/${q.calc_id}/pdf?insurers=${encodeURIComponent(q.insurer)}&inline=true` : q.has_file ? `/quote-requests/${qr.id}/quotes/${q.id}/file` : null;

export function SharePanel({ qr, closed, picked, setPicked, onChange }: { qr: QuoteRequest; closed: boolean; picked: string[]; setPicked: (ids: string[]) => void; onChange: (r: QuoteRequest) => void }) {
  const [msg, setMsg] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const share = useMutation({
    mutationFn: (b: ShareIn) => apiPost<QuoteRequest>(`/quote-requests/${qr.id}/share`, b),
    onSuccess: (r) => { onChange(r); setPicked([]); setMsg(""); toast.success("Quotations shared with the partner"); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const complete = useMutation({ mutationFn: (b: QRStatusIn) => apiPost<QuoteRequest>(`/quote-requests/${qr.id}/complete`, b), onSuccess: (r) => { onChange(r); toast.success("Marked completed — partner notified"); }, onError: (e) => toast.error(errorMessage(e)) });
  const pv = qr.quotes.find((q) => q.id === preview);
  const pvPath = pv ? docPath(qr, pv) : null;
  const diff = coverageDiff(qr.quotes.filter((q) => picked.includes(q.id)));

  return (
    <div className="space-y-3" data-testid="qr-share-panel">
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <ul className="space-y-1.5">
          {qr.quotes.length === 0 && <li className="py-4 text-center text-sm text-muted-foreground">No quotations yet.</li>}
          {qr.quotes.map((q) => {
            const block = shareBlock(q);
            const path = docPath(qr, q);
            return (
              <li key={q.id} className={cn("flex items-center gap-2 rounded-lg border px-2 py-1.5 transition-colors duration-150", picked.includes(q.id) ? "border-[#93C5FD] bg-[#EFF6FF]" : "border-border")} data-testid={`qr-share-row-${q.id}`}>
                <Checkbox data-testid={`qr-share-pick-${q.id}`} disabled={!!block || closed} checked={picked.includes(q.id)} onCheckedChange={(c) => setPicked(c ? [...picked, q.id] : picked.filter((x) => x !== q.id))} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[13px]"><b>{q.insurer}</b><span className="font-mono">{inr(q.total_premium)}</span><QBadge s={q.qstatus} /></div>
                  <div className="text-[11px] text-muted-foreground">{METHOD_LABEL[q.method]}{path ? ` · ${q.method === "internal" ? "quotation PDF generated" : "insurer PDF attached"}` : " · no document"}{block ? ` · ${block}` : ""}{q.shared_at ? ` · shared ${new Date(q.shared_at).toLocaleString("en-IN")}` : ""}</div>
                </div>
                {path && <button type="button" className={cn("text-[#1D4ED8]", preview === q.id && "rounded bg-[#DBEAFE]")} aria-label="Preview" data-testid={`qr-share-preview-${q.id}`} onClick={() => setPreview(preview === q.id ? null : q.id)}><Eye className="size-4" /></button>}
              </li>
            );
          })}
        </ul>
        <div>{pv && pvPath ? <BlobFrame path={pvPath} name={pv.file_name ?? "quotation.pdf"} testId="qr-share-preview-frame" />
          : <p className="grid h-[460px] place-items-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">Tap the eye to preview the final document.</p>}</div>
      </div>
      {diff.length > 0 && <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[12px] text-amber-900" data-testid="qr-share-diff"><b>Coverage differs:</b> {diff.join(" · ")}</p>}
      <Textarea data-testid="qr-share-message" rows={2} placeholder="Message to the partner (optional)" value={msg} onChange={(e) => setMsg(e.target.value)} />
      <div className="flex flex-wrap justify-end gap-2">
        {!closed && <Button variant="outline" size="sm" data-testid="qr-complete" disabled={!qr.quotes.length || complete.isPending} onClick={() => complete.mutate({})}><CheckCircle2 className="size-4" /> Mark request completed</Button>}
        <Button size="sm" data-testid="qr-share-send" disabled={!picked.length || share.isPending || closed} onClick={() => share.mutate({ quote_ids: picked, message: msg.trim() || null })}>
          <Send className="size-4" /> Send {picked.length || ""} quotation(s) to partner</Button>
      </div>
      {qr.shares.length > 0 && (
        <div className="rounded-lg border border-border" data-testid="qr-share-history">
          <p className="border-b border-border bg-[#F8FAFC] px-3 py-1.5 text-[12px] font-semibold">Share history</p>
          <ul className="divide-y divide-border/60 text-[12px]">{[...qr.shares].reverse().map((s) => (
            <li key={s.id} className="px-3 py-1.5" data-testid={`qr-share-${s.id}`}><b>{s.insurers.join(", ")}</b> · by {s.by_name} · {new Date(s.at).toLocaleString("en-IN")} · <span className="text-green-700">{s.delivery}</span>
              <div className="text-muted-foreground">Documents: {s.documents.join("; ") || "—"}{s.message ? ` · “${s.message}”` : ""}</div></li>
          ))}</ul>
        </div>
      )}
    </div>
  );
}
