import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Copy, ExternalLink, Link2, MessageCircle, Unlink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiDelete, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import type { QuoteRequest, TrackLinkOut } from "@/lib/types";

/** Customer tracking link — progress + shared quotations, no customer login. */
export function TrackLinkCard({ qr, onChange }: { qr: QuoteRequest; onChange: () => void }) {
  const url = qr.track_token ? `${window.location.origin}/track/${qr.track_token}` : null;
  const make = useMutation({ mutationFn: () => apiPost<TrackLinkOut>(`/quote-requests/${qr.id}/track-link`), onSuccess: () => { onChange(); toast.success("Tracking link ready"); }, onError: (e) => toast.error(errorMessage(e)) });
  const off = useMutation({ mutationFn: () => apiDelete<{ ok: boolean }>(`/quote-requests/${qr.id}/track-link`), onSuccess: () => { onChange(); toast.success("Tracking link turned off"); }, onError: (e) => toast.error(errorMessage(e)) });
  const text = url ? `Dear ${qr.customer.name}, track your motor insurance quotation ${qr.number} here: ${url}` : "";
  const mobile = (qr.customer.mobile ?? "").replace(/\D/g, "").slice(-10);

  return (
    <section className="rounded-xl border border-border bg-white p-4" data-testid="qr-track-card">
      <h3 className="mb-1 flex items-center gap-2 font-semibold"><Link2 className="size-4 text-[#1D4ED8]" /> Customer tracking link</h3>
      <p className="mb-2 text-[11px] text-muted-foreground">The customer sees progress and the quotations shared with the partner — no login, no documents or internal notes.</p>
      {!url ? <Button size="sm" data-testid="qr-track-create" disabled={make.isPending} onClick={() => make.mutate()}>Create tracking link</Button> : (
        <div className="space-y-2">
          <p className="truncate rounded bg-[#F8FAFC] px-2 py-1 font-mono text-[11px]" data-testid="qr-track-url" title={url}>{url}</p>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="outline" className="h-7 text-xs" data-testid="qr-track-copy" onClick={() => navigator.clipboard.writeText(url).then(() => toast.success("Link copied"), () => toast.error("Copy failed — select the link and copy it"))}><Copy className="size-3.5" /> Copy</Button>
            <a className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium transition-colors duration-150 hover:bg-[#F8FAFC]" data-testid="qr-track-whatsapp" target="_blank" rel="noreferrer"
              href={`https://wa.me/${mobile ? `91${mobile}` : ""}?text=${encodeURIComponent(text)}`}><MessageCircle className="size-3.5 text-[#16A34A]" /> WhatsApp</a>
            <a className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium transition-colors duration-150 hover:bg-[#F8FAFC]" data-testid="qr-track-open" href={url} target="_blank" rel="noreferrer"><ExternalLink className="size-3.5" /> Open</a>
            <Button size="sm" variant="outline" className="h-7 text-xs text-red-600" data-testid="qr-track-off" disabled={off.isPending} onClick={() => off.mutate()}><Unlink className="size-3.5" /> Turn off</Button>
          </div>
        </div>
      )}
    </section>
  );
}
