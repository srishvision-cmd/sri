import { useState } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { CheckCircle2, Circle, ShieldCheck, XCircle } from "lucide-react";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { TrackOut, TrackSelectIn } from "@/lib/types";

const inr = (n: number | null | undefined) => (n == null ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);
const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/** Public, read-only customer view of one Quote Request (no login). Refreshes every minute. */
export default function Track() {
  const { token = "" } = useParams();
  const q = useQuery({ queryKey: ["track", token], queryFn: () => apiGet<TrackOut>(`/track/${encodeURIComponent(token)}`), refetchInterval: 60_000, retry: false });
  const d = q.data;
  const qc = useQueryClient();
  const [pick, setPick] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const select = useMutation({
    mutationFn: (b: TrackSelectIn) => apiPost<TrackOut>(`/track/${encodeURIComponent(token)}/select`, b),
    onSuccess: (r) => { qc.setQueryData(["track", token], r); setPick(null); setNote(""); toast.success("Thank you — your advisor has been notified"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const chosen = d?.quotes.find((x) => x.id === pick);

  return (
    <div className="min-h-screen bg-[#F4F7FC]" data-testid="track-page">
      <Toaster richColors position="top-center" />
      <header className="border-b border-[#E6ECF7] bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          <span className="grid size-9 place-items-center rounded-xl bg-[#1D3FD1] text-white"><ShieldCheck className="size-5" /></span>
          <div><div className="font-heading text-[15px] font-bold leading-tight tracking-wide text-[#0B1B3F]">SRISH VISION</div>
            <div className="text-[10px] font-semibold tracking-[0.2em] text-[#1D3FD1]">INSURANCE 360</div></div>
          <span className="ml-auto text-[12px] text-muted-foreground">Quotation tracking</span>
        </div>
      </header>
      <main className="mx-auto max-w-3xl space-y-4 px-4 py-6">
        {q.isLoading && <p className="py-16 text-center text-muted-foreground">Loading…</p>}
        {q.isError && <div className="nx-card p-8 text-center" data-testid="track-error"><XCircle className="mx-auto mb-2 size-8 text-red-500" /><p className="font-medium">{errorMessage(q.error)}</p>
          <p className="mt-1 text-sm text-muted-foreground">Please ask your insurance advisor for a new link.</p></div>}
        {d && <>
          <section className="nx-card p-5" data-testid="track-summary">
            <p className="text-[12px] text-muted-foreground">Hello {d.customer_name}</p>
            <h1 className="font-heading text-2xl font-semibold text-[#0B1B3F]" data-testid="track-status">{d.status}</h1>
            <p className="mt-1 text-[13px] text-muted-foreground"><span className="font-mono" data-testid="track-number">{d.number}</span>{d.product ? ` · ${d.product}` : ""}{d.reg_no ? ` · ${d.reg_no}` : ""} · updated {when(d.updated_at)}</p>
          </section>
          <section className="nx-card p-5" data-testid="track-steps">
            <h2 className="mb-3 font-semibold text-[#0F2747]">Progress</h2>
            <ol className="space-y-3">{d.steps.map((s, i) => (
              <li key={s.label} className="flex items-start gap-3" data-testid={`track-step-${i}`}>
                {s.done ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-[#16A34A]" /> : <Circle className="mt-0.5 size-5 shrink-0 text-[#CBD5E1]" />}
                <div><div className={cn("text-[14px]", s.done ? "font-medium text-[#0B1B3F]" : "text-muted-foreground")}>{s.label}</div>{s.done && s.at && <div className="text-[11px] text-muted-foreground">{when(s.at)}</div>}</div>
              </li>
            ))}</ol>
            {d.cancelled && <p className="mt-3 rounded-md bg-[#FEE2E2] p-2 text-[13px] text-[#B91C1C]">This request was cancelled. Please contact your advisor.</p>}
          </section>
          <section className="nx-card p-5" data-testid="track-quotes">
            <h2 className="mb-3 font-semibold text-[#0F2747]">Quotations</h2>
            {d.quotes.length === 0 ? <p className="text-sm text-muted-foreground">Your advisor will share the quotations here as soon as they are ready.</p> : (
              <div className="grid gap-3 sm:grid-cols-2">{d.quotes.map((x, i) => (
                <div key={x.insurer + i} className={cn("rounded-xl border p-4", x.selected ? "border-[#16A34A] bg-[#F0FDF4]" : "border-[#E6ECF7] bg-white")} data-testid={`track-quote-${i}`}>
                  <div className="flex items-center gap-2"><b className="text-[15px]">{x.insurer}</b>{x.selected && <span className="rounded bg-[#16A34A] px-1.5 py-0.5 text-[10px] font-semibold text-white">Selected</span>}
                    {i === 0 && !x.selected && <span className="rounded bg-[#DCFCE7] px-1.5 py-0.5 text-[10px] font-semibold text-[#15803D]">Lowest</span>}</div>
                  <div className="mt-1 font-heading text-2xl font-semibold text-[#0B1B3F]">{inr(x.total_premium)}</div>
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[12px]">
                    {([["OD", x.od_premium], ["TP", x.tp_premium], ["Add-ons", x.addon_premium], ["GST", x.gst], ["IDV", x.idv]] as [string, number | null][]).filter(([, n]) => n != null).map(([k, n]) => (
                      <div key={k} className="flex justify-between"><dt className="text-muted-foreground">{k}</dt><dd className="font-mono">{inr(n)}</dd></div>))}
                  </dl>
                  {(x.policy_type || x.covers.length > 0) && <p className="mt-2 text-[12px] text-muted-foreground">{[x.policy_type, ...x.covers].filter(Boolean).join(" · ")}</p>}
                  {x.valid_until && <p className="mt-1 text-[11px] text-muted-foreground">Valid until {x.valid_until}</p>}
                  {d.can_select && !x.selected && <Button size="sm" variant={pick === x.id ? "default" : "outline"} className="mt-3 w-full" data-testid={`track-choose-${i}`} onClick={() => setPick(x.id)}>
                    {pick === x.id ? "Chosen — confirm below" : "Choose this quotation"}</Button>}
                </div>
              ))}</div>
            )}
            {chosen && (
              <div className="mt-4 space-y-2 rounded-xl border border-[#93C5FD] bg-[#EFF6FF] p-4" data-testid="track-confirm">
                <p className="text-[14px]">You are choosing <b>{chosen.insurer}</b> at <b>{inr(chosen.total_premium)}</b>. Your advisor will contact you to complete payment and policy issuance.</p>
                <Textarea data-testid="track-note" rows={2} placeholder="Message for your advisor (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
                <div className="flex justify-end gap-2"><Button variant="outline" size="sm" data-testid="track-cancel" onClick={() => setPick(null)}>Back</Button>
                  <Button size="sm" data-testid="track-confirm-button" disabled={select.isPending} onClick={() => select.mutate({ quote_id: chosen.id, note: note.trim() || null })}>{select.isPending ? "Sending…" : "Confirm my choice"}</Button></div>
              </div>
            )}
            {d.selected_by_customer && <p className="mt-3 text-[13px] text-[#15803D]" data-testid="track-selected-note">You chose {d.quotes.find((x) => x.selected)?.insurer}. {d.can_select ? "You can still change it until your advisor starts the policy issuance." : ""}</p>}
            <p className="mt-3 text-[11px] text-muted-foreground">{d.can_select ? "Choosing a quotation notifies your advisor straight away." : "To change the quotation or ask a question, please contact your insurance advisor."}</p>
          </section>
        </>}
      </main>
    </div>
  );
}
