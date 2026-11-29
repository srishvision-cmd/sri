import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileWarning, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiPost, apiUpload, apiGet } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { SLOT_LABEL, checklistFor } from "@/components/QuoteDocsPanel";
import type { DocBundle, DocSlot, DocsRequestIn, QuoteRequest } from "@/lib/types";

const ALL: DocSlot[] = ["rc_front", "rc_back", "previous_policy", "invoice", "permit", "fitness", "puc", "other"];
const ACCEPT = ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";

/** Backoffice: ask the partner for missing documents (checklist gaps pre-ticked). Partner: upload what was asked for, right here. */
export function QRDocsRequest({ qr, bundle, staff, closed, onChange }: { qr: QuoteRequest; bundle: DocBundle | null; staff: boolean; closed: boolean; onChange: (r: QuoteRequest) => void }) {
  const qc = useQueryClient();
  const v = qr.vehicle as Record<string, string | null>;
  const have = new Set((bundle?.files ?? []).map((f) => f.slot));
  const missing = checklistFor(v.product_type, v.vehicle_status).flatMap((n) => n.slots).filter((x) => !have.has(x) && !qr.requested_docs.includes(x));
  const [pick, setPick] = useState<DocSlot[] | null>(null);
  const chosen = pick ?? missing;
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<DocSlot | null>(null);
  const ask = useMutation({
    mutationFn: (b: DocsRequestIn) => apiPost<QuoteRequest>(`/quote-requests/${qr.id}/request-docs`, b),
    onSuccess: (r) => { onChange(r); setPick(null); setNote(""); toast.success("Partner asked for the documents"); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const upload = async (slot: DocSlot, f: File | undefined) => {
    if (!f || !qr.bundle_id) return;
    setBusy(slot);
    try {
      const fd = new FormData(); fd.append("slot", slot); fd.append("file", f);
      qc.setQueryData(["quote-docs", qr.bundle_id], await apiUpload<DocBundle>(`/quote-docs/${qr.bundle_id}/files`, fd));
      onChange(await apiGet<QuoteRequest>(`/quote-requests/${qr.id}`));
      toast.success(`${SLOT_LABEL[slot]} uploaded — Backoffice notified`);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  if (closed && !qr.requested_docs.length) return null;

  return (
    <section className="rounded-xl border border-border bg-white p-4" data-testid="qr-docs-request">
      {qr.requested_docs.length > 0 && (
        <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3" data-testid="qr-requested-docs">
          <p className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-amber-900"><FileWarning className="size-4" /> Backoffice asked for {qr.requested_docs.length} document(s)</p>
          <ul className="space-y-1.5">
            {qr.requested_docs.map((s) => (
              <li key={s} className="flex flex-wrap items-center gap-2 text-[13px]" data-testid={`qr-requested-${s}`}>
                <span className="font-medium">{SLOT_LABEL[s]}</span>
                {!staff && !closed ? (
                  <label className={cn("ml-auto inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#1D4ED8] bg-white px-2 py-1 text-xs font-medium text-[#1D4ED8] transition-colors duration-150 hover:bg-[#EFF6FF]", busy && "pointer-events-none opacity-60")} data-testid={`qr-requested-upload-${s}`}>
                    <Upload className="size-3.5" /> {busy === s ? "Uploading…" : "Upload"}
                    <input type="file" accept={ACCEPT} hidden data-testid={`qr-requested-input-${s}`} onChange={(e) => { upload(s, e.target.files?.[0]); e.target.value = ""; }} />
                  </label>
                ) : <span className="ml-auto text-[11px] text-amber-800">waiting for the partner</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {staff && !closed && (
        <div data-testid="qr-ask-docs">
          <h3 className="mb-1 font-semibold">Ask the partner for documents</h3>
          <p className="mb-2 text-[12px] text-muted-foreground">{missing.length ? "Missing from the usual checklist are ticked." : "Everything on the usual checklist is uploaded — tick anything extra you need."}</p>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {ALL.map((s) => {
              const on = chosen.includes(s);
              const asked = qr.requested_docs.includes(s);
              return (
                <button key={s} type="button" disabled={asked} data-testid={`qr-ask-${s}`} aria-pressed={on} onClick={() => setPick(on ? chosen.filter((x) => x !== s) : [...chosen, s])}
                  className={cn("rounded-full border px-2.5 py-0.5 text-[12px] font-medium transition-colors duration-150", asked ? "border-amber-300 bg-amber-50 text-amber-800" : on ? "border-[#1D4ED8] bg-[#1D4ED8] text-white" : "border-border bg-white hover:bg-[#F1F5F9]", have.has(s) && !on && !asked && "text-green-700")}>
                  {SLOT_LABEL[s]}{asked ? " · asked" : have.has(s) ? " ✓" : ""}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-2">
            <Input data-testid="qr-ask-note" className="h-9 min-w-56 flex-1" placeholder="Note for the partner (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <Button data-testid="qr-ask-send" disabled={!chosen.length || ask.isPending} onClick={() => ask.mutate({ slots: chosen, note: note || null })}>Ask partner ({chosen.length})</Button>
          </div>
        </div>
      )}
    </section>
  );
}
