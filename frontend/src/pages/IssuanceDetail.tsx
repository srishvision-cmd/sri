import { useEffect, useRef, useState } from "react";
import { Link, useOutletContext, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Camera, CheckCircle2, ImagePlus, Link2, MessageCircle, Send, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiGetBlob, apiPost, apiPut, apiDelete, apiUpload, apiGet } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { PirDocuments, PirFinalPolicy } from "@/components/PirFinalPolicy";
import { InspectionChooser, InspectionOutcome, PaymentToBackoffice, VendorInspection } from "@/components/PirInspectionFlow";
import type { CustomerIn, InspDecideIn, InspPhoto, InspStatus, IssuanceRequest, LinkIn, Payment, RemarksIn, User } from "@/lib/types";

const inr = (n: number | null | undefined) => (n == null ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);
export const INSP: Record<InspStatus, { label: string; cls: string }> = {
  not_required: { label: "Not required", cls: "bg-slate-100 text-slate-700" }, undecided: { label: "Backoffice to confirm", cls: "bg-amber-100 text-amber-800" },
  photos_pending: { label: "Photos pending", cls: "bg-amber-100 text-amber-800" }, photos_submitted: { label: "Photos submitted", cls: "bg-blue-100 text-blue-700" },
  link_requested: { label: "Insurer link requested", cls: "bg-amber-100 text-amber-800" }, link_sent: { label: "Insurer link sent", cls: "bg-blue-100 text-blue-700" },
  completed: { label: "Inspection completed", cls: "bg-green-100 text-green-700" },
  choose: { label: "Choose inspection type", cls: "bg-orange-100 text-orange-800" }, vendor_pending: { label: "Vendor to be arranged", cls: "bg-amber-100 text-amber-800" },
  vendor_arranged: { label: "Vendor inspection in progress", cls: "bg-blue-100 text-blue-700" }, not_recommended: { label: "Not Recommended", cls: "bg-red-100 text-red-700" },
};

function Thumb({ pirId, p, onRemove }: { pirId: string; p: InspPhoto; onRemove?: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null;
    apiGetBlob(`/issuance/${pirId}/photos/${p.id}`, p.file_name).then(({ blob }) => { u = URL.createObjectURL(blob); setUrl(u); }).catch(() => setUrl(null));
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [pirId, p.id, p.file_name]);
  return (
    <figure className="relative overflow-hidden rounded-lg border border-border bg-[#F8FAFC]" data-testid={`insp-photo-${p.id}`}>
      {url ? <img src={url} alt={p.view} className="h-24 w-full object-cover" /> : <div className="h-24 animate-pulse bg-slate-200" />}
      <figcaption className="flex items-center gap-1 px-1.5 py-1 text-[11px] font-medium"><CheckCircle2 className="size-3 text-green-600" />{p.view}</figcaption>
      {onRemove && <button type="button" aria-label="Remove photo" data-testid={`insp-photo-remove-${p.id}`} onClick={onRemove} className="absolute right-1 top-1 rounded-full bg-white/90 p-1 text-red-600 shadow"><Trash2 className="size-3.5" /></button>}
    </figure>
  );
}

export default function IssuanceDetail() {
  const { id = "" } = useParams();
  const me = useOutletContext<User>();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["issuance", id], queryFn: () => apiGet<IssuanceRequest>(`/issuance/${id}`), refetchInterval: 20_000 });  // Backoffice updates appear without a reload
  const done = (r: IssuanceRequest) => { qc.setQueryData(["issuance", id], r); qc.invalidateQueries({ queryKey: ["notifications"] }); };
  const err = (e: unknown) => toast.error(errorMessage(e));
  const staff = me.role === "admin" || me.role === "backoffice";
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState("");
  const [busy, setBusy] = useState(false);
  const [cust, setCust] = useState<CustomerIn>({});
  const [pay, setPay] = useState<Payment>({ mode: null, reference: null, amount: null });
  const [link, setLink] = useState<LinkIn>({ sent_via: "WhatsApp" });
  const [remarks, setRemarks] = useState("");
  const [decideWhy, setDecideWhy] = useState("");
  const d = q.data;
  useEffect(() => { if (d) { setCust({ mobile: d.customer.mobile, email: d.customer.email }); setPay(d.payment); setLink((l) => ({ ...l, sent_to: d.customer.mobile })); } }, [d?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const remove = useMutation({ mutationFn: (pid: string) => apiDelete<IssuanceRequest>(`/issuance/${id}/photos/${pid}`), onSuccess: done, onError: err });
  const submitPhotos = useMutation({ mutationFn: () => apiPost<IssuanceRequest>(`/issuance/${id}/photos/submit`), onSuccess: (r) => { done(r); toast.success("Inspection photos submitted"); }, onError: err });
  const saveCust = useMutation({ mutationFn: (b: CustomerIn) => apiPut<IssuanceRequest>(`/issuance/${id}/customer`, b), onSuccess: (r) => { done(r); toast.success("Contact saved"); }, onError: err });
  const savePay = useMutation({ mutationFn: (b: Payment) => apiPut<IssuanceRequest>(`/issuance/${id}/payment`, b), onSuccess: (r) => { done(r); toast.success("Payment details saved"); }, onError: err });
  const sendLink = useMutation({ mutationFn: (b: LinkIn) => apiPost<IssuanceRequest>(`/issuance/${id}/inspection/link`, b), onSuccess: (r) => { done(r); toast.success("Inspection link recorded — partner notified"); }, onError: err });
  const complete = useMutation({ mutationFn: (b: RemarksIn) => apiPost<IssuanceRequest>(`/issuance/${id}/inspection/complete`, b), onSuccess: (r) => { done(r); toast.success("Inspection marked completed"); }, onError: err });
  const decide = useMutation({ mutationFn: (b: InspDecideIn) => apiPost<IssuanceRequest>(`/issuance/${id}/inspection/decide`, b), onSuccess: done, onError: err });
  const submit = useMutation({ mutationFn: () => apiPost<IssuanceRequest>(`/issuance/${id}/submit`), onSuccess: (r) => { done(r); toast.success(`${r.number} sent to Backoffice`); }, onError: err });

  const addPhotos = async (files: File[]) => {
    if (!d || !files.length) return;
    const left = d.inspection.max_photos - d.inspection.photos.length;
    if (files.length > left) toast.error(`Only ${left} more photo(s) allowed (maximum ${d.inspection.max_photos}) — extra files were not added`);
    setBusy(true);
    let latest: IssuanceRequest | null = null;
    const taken = new Set(d.inspection.photos.map((p) => p.view));
    for (const [k, f] of files.slice(0, Math.max(left, 0)).entries()) {
      const nextView = view || d.inspection.views.find((x) => !taken.has(x)) || `Additional ${d.inspection.photos.length + k + 1}`;
      taken.add(nextView);
      const fd = new FormData(); fd.append("view", nextView); fd.append("file", f);
      try { latest = await apiUpload<IssuanceRequest>(`/issuance/${id}/photos`, fd); } catch (e) { toast.error(`${f.name}: ${errorMessage(e)}`); }
    }
    if (latest) done(latest);
    setView(""); setBusy(false);
  };

  if (q.isLoading) return <p className="py-10 text-center text-muted-foreground">Loading…</p>;
  if (!d) return <p className="py-10 text-center text-red-600">{errorMessage(q.error)}</p>;
  const i = d.inspection;
  const editable = d.status === "confirmed";
  const n = i.photos.length;
  const v = d.vehicle as Record<string, string | number | boolean | null>;
  const quick = v.policy_expired != null;  // Quick Quote flow: partner chooses the type; Backoffice marks Recommended / Not Recommended
  const waText = encodeURIComponent(`Dear ${d.customer.name ?? "Customer"}, please complete the vehicle inspection for ${v.reg_no ?? ""} using the ${d.quote.insurer} link: ${link.link_url ?? ""}`);
  const waNo = (link.sent_to ?? "").replace(/\D/g, "").replace(/^(\d{10})$/, "91$1");

  return (
    <div className="space-y-4" data-testid="issuance-page">
      <Link to={d.quote_request_id ? `/quote-requests/${d.quote_request_id}` : "/calculator/quotes"} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline"><ArrowLeft className="size-3" /> {d.quote_ref}</Link>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-heading text-2xl font-bold text-[#0F2747]" data-testid="pir-number">{d.number}</h2>
        <span data-testid="pir-status" className={cn("rounded px-2 py-0.5 text-xs font-semibold", d.status === "open" ? "bg-blue-100 text-blue-700" : "bg-amber-100 text-amber-800")}>{d.status === "open" ? "Open — with Backoffice" : "Confirmed — complete & send"}</span>
        <span data-testid="pir-inspection-status" className={cn("rounded px-2 py-0.5 text-xs font-semibold", INSP[i.status].cls)}>{INSP[i.status].label}</span>
        <span className="text-xs text-muted-foreground">Quote {d.quote_ref} · partner {d.agent_name} · confirmed by {d.confirmed_by_name} {new Date(d.confirmed_at).toLocaleString("en-IN")}</span>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <section className="rounded-xl border border-border bg-white p-4" data-testid="pir-quote">
            <h3 className="mb-2 font-semibold">Locked quotation · {d.quote.insurer}</h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[13px] sm:grid-cols-4">
              {([["Policy type", d.quote.policy_type], ["IDV", inr(d.quote.idv)], ["OD premium", inr(d.quote.od_premium)], ["TP premium", inr(d.quote.tp_premium)], ["Add-ons", inr(d.quote.addon_premium)],
                ["GST", inr(d.quote.gst)], ["Total premium", inr(d.quote.total_premium)], ["Covers", d.quote.covers.join(", ") || "—"], ["Customer", d.customer.name], ["Reg. No.", v.reg_no ?? v.rto_code],
                ["Product", v.product_code ?? v.product_type], quick ? ["Policy expired", v.policy_expired ? "Yes" : "No"] : ["Previous expiry", v.previous_policy_expiry ?? "—"]] as [string, unknown][]).map(([k, x]) => (
                <div key={k}><dt className="text-[11px] text-muted-foreground">{k}</dt><dd className={cn("font-medium", k === "Total premium" && "font-mono text-base font-bold")}>{String(x ?? "—")}</dd></div>))}
            </dl>
          </section>

          <section className="rounded-xl border border-border bg-white p-4" data-testid="pir-inspection">
            <h3 className="mb-1 flex items-center gap-2 font-semibold"><ShieldCheck className="size-4 text-[#1D4ED8]" /> Inspection requirement</h3>
            <p className="mb-3 text-[13px] text-[#475569]" data-testid="pir-inspection-reason">{i.reason}</p>

            {(i.status === "choose" || i.status === "not_recommended") && (editable && !(staff && me.id !== d.agent_id && me.role !== "admin")
              ? <InspectionChooser pir={d} onChange={done} />
              : <p className="rounded-lg bg-orange-50 p-3 text-[13px] text-orange-800" data-testid="pir-insp-waiting-partner">{i.status === "not_recommended" ? `Not Recommended: ${i.outcome_reason} — waiting for the partner to ask for a re-inspection.` : "Waiting for the partner to choose the inspection type."}</p>)}
            {i.outcome && <p data-testid="pir-insp-outcome-badge" className={cn("mb-2 inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold", i.outcome === "recommended" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700")}>
              {i.outcome === "recommended" ? "Recommended" : "Not Recommended"}{i.outcome_by_name ? ` · ${i.outcome_by_name}` : ""}{i.outcome_reason ? ` · ${i.outcome_reason}` : ""}</p>}
            {i.method === "vendor" && i.status !== "not_recommended" && <VendorInspection pir={d} staff={staff} onChange={done} />}
            {i.method === "waiver" && <p className="text-[13px] text-green-700" data-testid="pir-insp-waiver"><CheckCircle2 className="mr-1 inline size-4" />Inspection waiver — approved automatically.</p>}
            {i.status === "undecided" && (staff ? (
              <div className="flex flex-wrap items-end gap-2 rounded-lg bg-amber-50 p-3" data-testid="pir-decide">
                <div className="min-w-56 flex-1 space-y-1"><Label className="text-xs">What did the insurer confirm?</Label><Input data-testid="pir-decide-reason" value={decideWhy} onChange={(e) => setDecideWhy(e.target.value)} placeholder="e.g. Insurer UW confirmed by phone" /></div>
                {([[null, "No inspection"], ["self", "Self photos"], ["app", "Insurer app only"]] as const).map(([m, l]) => (
                  <Button key={l} size="sm" variant="outline" data-testid={`pir-decide-${m ?? "none"}`} disabled={decideWhy.trim().length < 3 || decide.isPending} onClick={() => decide.mutate({ method: m, reason: decideWhy })}>{l}</Button>))}
              </div>) : <p className="rounded-lg bg-amber-50 p-3 text-[13px] text-amber-800">Backoffice is confirming the inspection requirement with {d.quote.insurer}.</p>)}

            {i.method === "self" && i.status !== "not_recommended" && (
              <div data-testid="pir-self-inspection">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <b className="text-sm">Inspection photos</b><span className="text-xs text-muted-foreground">(min {i.min_photos} – max {i.max_photos})</span>
                  <span data-testid="pir-photo-count" className={cn("ml-auto rounded px-2 py-0.5 font-mono text-sm font-bold", n >= i.min_photos ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-800")}>{n} / {i.max_photos}</span>
                </div>
                <p className="mb-2 text-[11px] text-muted-foreground">Required views: {i.views.join(" · ")}</p>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                  {i.photos.map((p) => <Thumb key={p.id} pirId={d.id} p={p} onRemove={i.status === "photos_pending" ? () => remove.mutate(p.id) : undefined} />)}
                  {i.status === "photos_pending" && n < i.max_photos && (
                    <div className="flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-[#BFD3F2] p-2 text-center">
                      <select data-testid="pir-photo-view" value={view} onChange={(e) => setView(e.target.value)} className="h-7 w-full rounded border border-[#BFD3F2] bg-white px-1 text-[11px]">
                        <option value="">Next view (auto)</option>{i.views.map((x) => <option key={x}>{x}</option>)}<option>Additional</option>
                      </select>
                      <div className="flex gap-1">
                        <Button type="button" size="sm" variant="outline" className="h-7 px-2" data-testid="pir-photo-camera" disabled={busy} onClick={() => camRef.current?.click()}><Camera className="size-3.5" /></Button>
                        <Button type="button" size="sm" variant="outline" className="h-7 px-2" data-testid="pir-photo-upload" disabled={busy} onClick={() => fileRef.current?.click()}><ImagePlus className="size-3.5" /></Button>
                      </div>
                      <span className="text-[10px] text-muted-foreground">{busy ? "Uploading…" : "Camera / upload"}</span>
                    </div>
                  )}
                </div>
                <input ref={fileRef} type="file" accept="image/*" multiple hidden data-testid="pir-photo-input" onChange={(e) => { addPhotos([...(e.target.files ?? [])]); e.target.value = ""; }} />
                <input ref={camRef} type="file" accept="image/*" capture="environment" hidden data-testid="pir-photo-camera-input" onChange={(e) => { addPhotos([...(e.target.files ?? [])]); e.target.value = ""; }} />
                {i.status === "photos_pending" && (
                  <div className="mt-3 flex items-center justify-end gap-2">
                    {n < i.min_photos && <span className="text-xs text-amber-700" data-testid="pir-photo-min-note">{i.min_photos - n} more photo(s) needed</span>}
                    <Button data-testid="pir-photos-submit" disabled={n < i.min_photos || n > i.max_photos || submitPhotos.isPending} onClick={() => submitPhotos.mutate()}>Submit Inspection Photos</Button>
                  </div>
                )}
              </div>
            )}

            {i.method === "app" && i.status !== "not_recommended" && (
              <div className="space-y-2" data-testid="pir-app-inspection">
                <p className="rounded-lg bg-[#EFF6FF] p-2 text-[13px] text-[#1E40AF]">{d.quote.insurer} inspects only through its own app / link — self-inspection photos are not accepted.</p>
                {i.link && <p className="text-[13px]" data-testid="pir-link-info"><Link2 className="mr-1 inline size-3.5" />{i.link.link_url && <a href={i.link.link_url} target="_blank" rel="noreferrer" className="text-[#1D4ED8] underline">{i.link.link_url}</a>} {i.link.reference && `· ref ${i.link.reference}`} · {i.link.delivery} · {i.link.by_name}</p>}
                {staff && (i.status === "link_requested" || i.status === "link_sent") && (
                  <div className="grid gap-2 rounded-lg border border-dashed border-[#BFD3F2] p-3 sm:grid-cols-2" data-testid="pir-link-form">
                    <div className="space-y-1"><Label className="text-xs">Insurer inspection link (from the insurer)</Label><Input data-testid="pir-link-url" placeholder="https://…" value={link.link_url ?? ""} onChange={(e) => setLink({ ...link, link_url: e.target.value })} /></div>
                    <div className="space-y-1"><Label className="text-xs">Insurer reference no.</Label><Input data-testid="pir-link-ref" value={link.reference ?? ""} onChange={(e) => setLink({ ...link, reference: e.target.value })} /></div>
                    <div className="space-y-1"><Label className="text-xs">Sent via</Label>
                      <select data-testid="pir-link-via" value={link.sent_via} onChange={(e) => setLink({ ...link, sent_via: e.target.value as LinkIn["sent_via"] })} className="h-9 w-full rounded-md border border-input bg-white px-2 text-sm">
                        {["In app", "WhatsApp", "SMS", "Email", "Phone call", "Insurer sent directly"].map((x) => <option key={x}>{x}</option>)}
                      </select></div>
                    <div className="space-y-1"><Label className="text-xs">Sent to (customer)</Label><Input data-testid="pir-link-to" value={link.sent_to ?? ""} onChange={(e) => setLink({ ...link, sent_to: e.target.value })} /></div>
                    <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
                      {link.sent_via === "WhatsApp" && link.link_url && waNo.length >= 12 && <a data-testid="pir-link-whatsapp" href={`https://wa.me/${waNo}?text=${waText}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1 rounded-md border border-green-600 px-3 text-sm font-medium text-green-700"><MessageCircle className="size-4" /> Open WhatsApp</a>}
                      <Button data-testid="pir-link-save" disabled={sendLink.isPending || !(link.link_url || link.reference)} onClick={() => sendLink.mutate({ ...link, link_url: link.link_url || null, reference: link.reference || null })}>Record link as sent</Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {staff && quick && (["link_sent", "photos_submitted", "vendor_arranged", "vendor_pending"] as InspStatus[]).includes(i.status) && <InspectionOutcome pir={d} onChange={done} />}
            {staff && !quick && (i.status === "link_sent" || i.status === "photos_submitted") && (
              <div className="mt-3 flex flex-wrap items-end gap-2 rounded-lg bg-green-50 p-3" data-testid="pir-insp-complete">
                <div className="min-w-56 flex-1 space-y-1"><Label className="text-xs">Insurer confirmation remarks</Label><Input data-testid="pir-insp-remarks" value={remarks} onChange={(e) => setRemarks(e.target.value)} /></div>
                <Button data-testid="pir-insp-complete-button" disabled={complete.isPending} onClick={() => complete.mutate({ remarks: remarks || null })} className="bg-[#16A34A] text-white hover:bg-[#15803D]">Mark inspection completed</Button>
              </div>
            )}
            {i.status === "not_required" && <p className="text-[13px] text-green-700" data-testid="pir-no-inspection"><CheckCircle2 className="mr-1 inline size-4" />No inspection needed — continue to send the request.</p>}
          </section>

          <section className="grid gap-4 rounded-xl border border-border bg-white p-4 sm:grid-cols-2" data-testid="pir-contact-payment">
            <div className="space-y-2">
              <h3 className="font-semibold">Customer contact</h3>
              <Input data-testid="pir-mobile" placeholder="Mobile *" disabled={!editable} value={cust.mobile ?? ""} onChange={(e) => setCust({ ...cust, mobile: e.target.value })} />
              <Input data-testid="pir-email" placeholder="Email" disabled={!editable} value={cust.email ?? ""} onChange={(e) => setCust({ ...cust, email: e.target.value })} />
              {editable && <Button size="sm" variant="outline" data-testid="pir-contact-save" onClick={() => saveCust.mutate(cust)}>Save contact</Button>}
            </div>
            {quick ? <PaymentToBackoffice pir={d} editable={editable && (i.outcome === "recommended" || i.status === "not_required")} onChange={done} />
              : <div className="space-y-2">
              <h3 className="font-semibold">Payment details (if applicable)</h3>
              <select data-testid="pir-pay-mode" disabled={!editable} value={pay.mode ?? ""} onChange={(e) => setPay({ ...pay, mode: e.target.value || null })} className="h-9 w-full rounded-md border border-input bg-white px-2 text-sm">
                <option value="">Not yet / not applicable</option>{["Online (insurer payment link)", "Cheque", "Bank transfer / UPI", "Cash", "Float / CD account"].map((x) => <option key={x}>{x}</option>)}
              </select>
              <Input data-testid="pir-pay-ref" placeholder="Reference / UTR / cheque no." disabled={!editable} value={pay.reference ?? ""} onChange={(e) => setPay({ ...pay, reference: e.target.value || null })} />
              <Input data-testid="pir-pay-amount" type="number" placeholder="Amount" disabled={!editable} value={pay.amount ?? ""} onChange={(e) => setPay({ ...pay, amount: e.target.value ? Number(e.target.value) : null })} />
              {editable && <Button size="sm" variant="outline" data-testid="pir-pay-save" onClick={() => savePay.mutate(pay)}>Save payment</Button>}
            </div>}
          </section>

          <PirDocuments pir={d} />
          {d.status === "open" && <PirFinalPolicy pir={d} me={me} onChange={done} />}

          {editable && (
            <div className="flex justify-end">
              <Button size="lg" data-testid="pir-submit" disabled={submit.isPending} onClick={() => submit.mutate()} className="bg-[#1D4ED8] text-white hover:bg-[#1E40AF]"><Send className="size-4" /> {submit.isPending ? "Sending…" : "Send Policy Issuance Request"}</Button>
            </div>
          )}
          {d.status === "open" && <p className="rounded-lg bg-blue-50 p-3 text-[13px] text-blue-800" data-testid="pir-open-note">Sent to Backoffice by {d.submitted_by_name} on {new Date(d.submitted_at ?? "").toLocaleString("en-IN")}. Backoffice tracks the insurer approval and uploads the final issued policy below.</p>}
        </div>

        <section className="h-fit rounded-xl border border-border bg-white p-4" data-testid="pir-timeline">
          <h3 className="mb-2 font-semibold">Activity timeline</h3>
          <ol className="relative space-y-3 border-l border-[#CBD5E1] pl-4">
            {d.timeline.map((t, k) => (
              <li key={k} className="text-[13px]" data-testid={`pir-timeline-${k}`}>
                <span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full bg-[#1D4ED8]" />
                <div className="font-medium">{t.event}</div>
                <div className="text-[11px] text-muted-foreground">{t.by_name} ({t.role}) · {new Date(t.at ?? "").toLocaleString("en-IN")}</div>
                {t.remarks && <div className="text-[12px] text-[#334155]">{t.remarks}</div>}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
