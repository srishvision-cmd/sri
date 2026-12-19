import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Camera, CheckCircle2, Clock, ImagePlus, RefreshCw, Trash2, XCircle, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiDelete, apiGetBlob, apiPost, apiUpload } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { InspPhoto, IssuanceRequest, PhotoReturnIn, PhotoReviewIn, User } from "@/lib/types";

const err = (e: unknown) => toast.error(errorMessage(e));

function usePhotoUrl(pirId: string, p: InspPhoto) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null;
    apiGetBlob(`/issuance/${pirId}/photos/${p.id}`, p.file_name).then(({ blob }) => { u = URL.createObjectURL(blob); setUrl(u); }).catch(() => setUrl(null));
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [pirId, p.id, p.file_name]);
  return url;
}

function Thumb({ pirId, p, onOpen, onRemove, onReplace }: { pirId: string; p: InspPhoto; onOpen: (url: string) => void; onRemove?: () => void; onReplace?: () => void }) {
  const url = usePhotoUrl(pirId, p);
  return (
    <figure className={cn("relative overflow-hidden rounded-lg border bg-[#F8FAFC]", p.review === "rejected" ? "border-red-400" : p.review === "accepted" ? "border-green-400" : "border-border")} data-testid={`insp-photo-${p.id}`}>
      <button type="button" className="block w-full" aria-label={`Open ${p.view}`} data-testid={`insp-photo-open-${p.id}`} onClick={() => url && onOpen(url)}>
        {url ? <img src={url} alt={p.view} className="h-24 w-full object-cover" /> : <div className="h-24 animate-pulse bg-[#E2E8F0]" />}
      </button>
      <figcaption className="space-y-0.5 px-1.5 py-1 text-[11px]">
        <div className="flex items-center gap-1 font-medium">
          {p.review === "accepted" ? <CheckCircle2 className="size-3 text-green-600" /> : p.review === "rejected" ? <XCircle className="size-3 text-red-600" /> : <Clock className="size-3 text-[#64748B]" />}{p.view}</div>
        <div className="truncate text-[10px] text-muted-foreground" title={`${p.uploaded_by_name ?? ""} ${new Date(p.uploaded_at).toLocaleString("en-IN")}`}>{p.uploaded_by_name ?? "—"} · {new Date(p.uploaded_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</div>
        {p.review === "rejected" && <div className="text-[10px] font-medium text-red-700" data-testid={`insp-photo-reject-reason-${p.id}`}>Rejected: {p.review_reason}</div>}
        {p.review === "accepted" && <div className="text-[10px] text-green-700">Accepted · {p.reviewed_by_name}</div>}
        {onReplace && <button type="button" className="mt-0.5 inline-flex items-center gap-1 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white" data-testid={`insp-photo-replace-${p.id}`} onClick={onReplace}><RefreshCw className="size-3" /> Replace</button>}
      </figcaption>
      {onRemove && <button type="button" aria-label="Remove photo" data-testid={`insp-photo-remove-${p.id}`} onClick={onRemove} className="absolute right-1 top-1 rounded-full bg-white/90 p-1 text-red-600 shadow"><Trash2 className="size-3.5" /></button>}
    </figure>
  );
}

/** Self Inspection photos. Upload / replace / submit: ONLY the partner or the user who initiated the request.
 *  Backoffice: waits, then verifies (photo by photo or whole set), sends back with a reason, or asks for more photos — never uploads. */
export function SelfInspectionPhotos({ pir: d, me, onChange }: { pir: IssuanceRequest; me: User; onChange: (r: IssuanceRequest) => void }) {
  const i = d.inspection;
  const staff = me.role === "admin" || me.role === "backoffice";
  const owner = me.id === d.agent_id || (!!d.confirmed_by_id && me.id === d.confirmed_by_id);
  const pending = i.status === "photos_pending";
  const n = i.photos.length;
  const okViews = new Set(i.photos.filter((p) => p.review !== "rejected").map((p) => p.view));
  const missing = i.views.filter((v) => !okViews.has(v));
  const rejected = i.photos.filter((p) => p.review === "rejected");
  const unreviewed = i.photos.filter((p) => !p.review).length;
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState("");
  const [busy, setBusy] = useState(false);
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [zoom, setZoom] = useState<{ url: string; p: InspPhoto } | null>(null);
  const [scale, setScale] = useState(1);
  const [why, setWhy] = useState("");
  const [extra, setExtra] = useState("");

  const remove = useMutation({ mutationFn: (pid: string) => apiDelete<IssuanceRequest>(`/issuance/${d.id}/photos/${pid}`), onSuccess: onChange, onError: err });
  const submit = useMutation({ mutationFn: () => apiPost<IssuanceRequest>(`/issuance/${d.id}/photos/submit`), onSuccess: (r) => { onChange(r); toast.success("Inspection photos submitted — Backoffice notified"); }, onError: err });
  const review = useMutation({ mutationFn: ({ pid, b }: { pid: string; b: PhotoReviewIn }) => apiPost<IssuanceRequest>(`/issuance/${d.id}/photos/${pid}/review`, b), onSuccess: (r) => { onChange(r); setWhy(""); }, onError: err });
  const reviewAll = useMutation({ mutationFn: (b: PhotoReviewIn) => apiPost<IssuanceRequest>(`/issuance/${d.id}/photos/review-all`, b), onSuccess: (r) => { onChange(r); setWhy(""); toast.success(r.inspection.status === "photos_pending" ? "Photos sent back — partner notified" : "All photos accepted"); }, onError: err });
  const sendBack = useMutation({ mutationFn: (b: PhotoReturnIn) => apiPost<IssuanceRequest>(`/issuance/${d.id}/photos/return`, b), onSuccess: (r) => { onChange(r); setWhy(""); setExtra(""); toast.success("Sent back to the partner — notified"); }, onError: err });

  const addPhotos = async (files: File[]) => {
    if (!files.length) return;
    const rep = replaceId ? i.photos.find((p) => p.id === replaceId) : null;
    const left = rep ? 1 : i.max_photos - n;
    if (files.length > left) toast.error(`Only ${left} more photo(s) allowed (maximum ${i.max_photos}) — extra files were not added`);
    setBusy(true);
    let latest: IssuanceRequest | null = null;
    const taken = new Set(okViews);
    for (const [k, f] of files.slice(0, Math.max(left, 0)).entries()) {
      const nextView = rep?.view || view || missing.find((x) => !taken.has(x)) || `Additional ${n + k + 1}`;
      taken.add(nextView);
      const fd = new FormData(); fd.append("view", nextView); fd.append("file", f); if (rep) fd.append("replace_id", rep.id);
      try { latest = await apiUpload<IssuanceRequest>(`/issuance/${d.id}/photos`, fd); } catch (e) { toast.error(`${f.name}: ${errorMessage(e)}`); }
    }
    if (latest) onChange(latest);
    setView(""); setReplaceId(null); setBusy(false);
  };

  return (
    <div data-testid="pir-self-inspection">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <b className="text-sm">Self Inspection photos</b><span className="text-xs text-muted-foreground">(min {i.min_photos} – max {i.max_photos}, as per the insurer's inspection rule)</span>
        <span data-testid="pir-photo-count" className={cn("ml-auto rounded px-2 py-0.5 font-mono text-sm font-bold", n >= i.min_photos && !missing.length ? "bg-[#DCFCE7] text-green-700" : "bg-[#FEF3C7] text-[#92400E]")}>{n} / {i.max_photos}</span>
      </div>

      {pending && !owner && (
        <div className="mb-3 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-3 text-[13px]" data-testid="pir-awaiting-photos">
          <p className="flex items-center gap-1.5 font-semibold text-[#92400E]"><Clock className="size-4" /> Awaiting Self Inspection Photos from Partner / Policy Initiator.</p>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
            {([["Request ID", d.number], ["Partner", `${d.agent_name ?? "—"}${d.agent_code ? ` (${d.agent_code})` : ""}`], ["Initiated by", d.confirmed_by_name], ["Inspection mode", "Self Inspection"],
              ["Uploaded photos", `${n} of min ${i.min_photos}`], ["Submission status", i.photo_request ? "Sent back to partner" : "Not submitted yet"]] as [string, string][]).map(([k, x]) => (
              <div key={k}><dt className="text-[11px] text-[#92400E]/80">{k}</dt><dd className="font-medium text-[#0F2747]" data-testid={`pir-awaiting-${k.toLowerCase().replace(/\s+/g, "-")}`}>{x}</dd></div>))}
          </dl>
          {missing.length > 0 && <p className="mt-2 text-[12px] text-[#92400E]" data-testid="pir-awaiting-missing"><b>Missing photo categories:</b> {missing.join(", ")}</p>}
          {staff && <p className="mt-1 text-[11px] text-muted-foreground">Backoffice does not upload Self Inspection photos — the partner is reminded every hour until they are submitted.</p>}
        </div>
      )}

      {pending && owner && (
        <>
          {i.photo_request && <p className="mb-2 flex items-start gap-1.5 rounded-lg border border-red-200 bg-[#FEF2F2] p-2 text-[13px] text-red-800" data-testid="pir-photo-request">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" /><span><b>Backoffice ({i.photo_request_by_name}):</b> {i.photo_request}</span></p>}
          {missing.length > 0 ? <p className="mb-2 text-[12px] text-[#92400E]" data-testid="pir-photo-missing"><b>Still needed:</b> {missing.join(" · ")}</p>
            : <p className="mb-2 text-[12px] text-green-700" data-testid="pir-photo-missing">All required categories uploaded.</p>}
        </>
      )}

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {i.photos.map((p) => (
          <Thumb key={p.id} pirId={d.id} p={p} onOpen={(url) => { setZoom({ url, p }); setScale(1); }}
            onRemove={pending && owner && p.review !== "rejected" ? () => remove.mutate(p.id) : undefined}
            onReplace={pending && owner && p.review === "rejected" ? () => { setReplaceId(p.id); fileRef.current?.click(); } : undefined} />
        ))}
        {pending && owner && n < i.max_photos && (
          <div className="flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-[#BFD3F2] p-2 text-center" data-testid="pir-photo-add">
            <select data-testid="pir-photo-view" value={view} onChange={(e) => setView(e.target.value)} className="h-7 w-full rounded border border-[#BFD3F2] bg-white px-1 text-[11px]">
              <option value="">Next missing view (auto)</option>{i.views.map((x) => <option key={x}>{x}</option>)}<option>Additional</option>
            </select>
            <div className="flex gap-1">
              <Button type="button" size="sm" variant="outline" className="h-7 px-2" data-testid="pir-photo-camera" disabled={busy} onClick={() => { setReplaceId(null); camRef.current?.click(); }}><Camera className="size-3.5" /></Button>
              <Button type="button" size="sm" variant="outline" className="h-7 px-2" data-testid="pir-photo-upload" disabled={busy} onClick={() => { setReplaceId(null); fileRef.current?.click(); }}><ImagePlus className="size-3.5" /></Button>
            </div>
            <span className="text-[10px] text-muted-foreground">{busy ? "Uploading…" : "Camera / upload"}</span>
          </div>
        )}
      </div>
      {owner && <>
        <input ref={fileRef} type="file" accept="image/*" multiple={!replaceId} hidden data-testid="pir-photo-input" onChange={(e) => { addPhotos([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <input ref={camRef} type="file" accept="image/*" capture="environment" hidden data-testid="pir-photo-camera-input" onChange={(e) => { addPhotos([...(e.target.files ?? [])]); e.target.value = ""; }} />
      </>}

      {pending && owner && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {rejected.length > 0 && <span className="text-xs text-red-700" data-testid="pir-photo-rejected-note">Replace {rejected.length} rejected photo(s)</span>}
          {n < i.min_photos && <span className="text-xs text-[#92400E]" data-testid="pir-photo-min-note">{i.min_photos - n} more photo(s) needed</span>}
          <Button data-testid="pir-photos-submit" disabled={n < i.min_photos || n > i.max_photos || missing.length > 0 || rejected.length > 0 || submit.isPending} onClick={() => submit.mutate()}>Submit Inspection Photos</Button>
        </div>
      )}

      {staff && i.status === "photos_submitted" && (
        <div className="mt-3 space-y-2 rounded-lg border border-[#BFD3F2] bg-[#F8FAFF] p-3" data-testid="pir-photo-review">
          <p className="text-[13px] font-semibold text-[#0F2747]">Verify photos — {i.photos.filter((p) => p.review === "accepted").length} accepted · {rejected.length} rejected · {unreviewed} to check</p>
          <p className="text-[11px] text-muted-foreground">Tap a photo to zoom and accept / reject it, or decide the whole set. Recommend / complete the inspection once every photo is accepted.</p>
          <Input data-testid="pir-review-reason" className="h-8 text-[13px]" placeholder="Reason / instruction for the partner (required to reject or send back)" value={why} onChange={(e) => setWhy(e.target.value)} />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" className="bg-[#16A34A] text-white hover:bg-[#15803D]" data-testid="pir-review-accept-all" disabled={reviewAll.isPending} onClick={() => reviewAll.mutate({ status: "accepted" })}><CheckCircle2 className="size-4" /> Accept all</Button>
            <Button size="sm" variant="outline" className="text-red-600" data-testid="pir-review-reject-all" disabled={why.trim().length < 3 || reviewAll.isPending} onClick={() => reviewAll.mutate({ status: "rejected", reason: why })}><XCircle className="size-4" /> Reject all & send back</Button>
            <Input data-testid="pir-review-extra-views" className="h-8 w-56 text-[13px]" placeholder="Additional photos (comma separated)" value={extra} onChange={(e) => setExtra(e.target.value)} />
            <Button size="sm" variant="outline" data-testid="pir-review-send-back" disabled={why.trim().length < 3 || sendBack.isPending || (!rejected.length && !extra.trim())}
              onClick={() => sendBack.mutate({ reason: why, views: extra.split(",").map((x) => x.trim()).filter(Boolean) })}>Send back to partner{rejected.length ? ` (${rejected.length} rejected)` : ""}</Button>
          </div>
        </div>
      )}

      <Dialog open={!!zoom} onOpenChange={(o) => !o && setZoom(null)}>
        <DialogContent className="max-w-4xl" data-testid="pir-photo-zoom">
          <DialogHeader><DialogTitle>{zoom?.p.view} · {zoom?.p.file_name}</DialogTitle></DialogHeader>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" data-testid="pir-zoom-out" disabled={scale <= 0.5} onClick={() => setScale((s) => Math.max(0.5, s - 0.25))}><ZoomOut className="size-4" /></Button>
            <Button size="sm" variant="outline" data-testid="pir-zoom-in" disabled={scale >= 3} onClick={() => setScale((s) => Math.min(3, s + 0.25))}><ZoomIn className="size-4" /></Button>
            <span className="text-xs text-muted-foreground">Uploaded by {zoom?.p.uploaded_by_name ?? "—"} · {zoom ? new Date(zoom.p.uploaded_at).toLocaleString("en-IN") : ""}</span>
          </div>
          <div className="h-[60vh] overflow-auto rounded-lg bg-[#0F172A]">{zoom && <img src={zoom.url} alt={zoom.p.view} className="mx-auto origin-top transition-transform duration-200" style={{ transform: `scale(${scale})` }} />}</div>
          {staff && i.status === "photos_submitted" && zoom && (
            <div className="flex flex-wrap items-center gap-2">
              <Input data-testid="pir-zoom-reason" className="h-8 flex-1 text-[13px]" placeholder="Rejection reason (e.g. blurred chassis number)" value={why} onChange={(e) => setWhy(e.target.value)} />
              <Button size="sm" variant="outline" className="text-red-600" data-testid="pir-zoom-reject" disabled={why.trim().length < 3 || review.isPending} onClick={() => { review.mutate({ pid: zoom.p.id, b: { status: "rejected", reason: why } }); setZoom(null); }}><XCircle className="size-4" /> Reject</Button>
              <Button size="sm" className="bg-[#16A34A] text-white hover:bg-[#15803D]" data-testid="pir-zoom-accept" disabled={review.isPending} onClick={() => { review.mutate({ pid: zoom.p.id, b: { status: "accepted" } }); setZoom(null); }}><CheckCircle2 className="size-4" /> Accept</Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
