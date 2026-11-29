import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Download, ExternalLink, Eye, FileText, Loader2, RefreshCw, ScanText, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiGet, apiPost, apiPut, apiUpload } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { useBrokers } from "@/lib/auth";
import type { Handlers, BrokerDefault, FinalField, FinalSubmitIn, FinalSubmitOut, IssuanceRequest, MisMatch, PirDoc, PirStage, User } from "@/lib/types";

const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");
const docUrl = (pir: string, id: string, dl = false) => `/api/issuance/${pir}/documents/${encodeURIComponent(id)}${dl ? "?download=true" : ""}`;
const OCR_CLS: Record<string, string> = { done: "bg-green-100 text-green-700", pending: "bg-amber-100 text-amber-800", failed: "bg-red-100 text-red-700" };

/** All documents on the request — partner documents, inspection photos, final policy files — with view / download / new tab. */
export function PirDocuments({ pir }: { pir: IssuanceRequest }) {
  const q = useQuery({ queryKey: ["issuance-docs", pir.id, pir.updated_at], queryFn: () => apiGet<PirDoc[]>(`/issuance/${pir.id}/documents`) });
  const [selId, setSelId] = useState<string | null>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const docs = q.data ?? [];
  const preview = docs.find((x) => x.id === selId) ?? docs[0] ?? null;
  const show = (d: PirDoc) => { setSelId(d.id); viewerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); };
  return (
    <section className="rounded-xl border border-border bg-white p-4" data-testid="pir-documents">
      <h3 className="mb-1 flex items-center gap-2 font-semibold"><FileText className="size-4 text-[#1D4ED8]" /> Documents & AI-read details</h3>
      <p className="mb-3 text-[12px] text-muted-foreground">Everything the partner attached stays here for the whole quotation and issuance — no need to upload it again.</p>
      {q.isLoading ? <p className="text-sm text-muted-foreground">Loading documents…</p> : !docs.length ? (
        <p className="rounded-lg bg-[#F8FAFC] p-3 text-[13px] text-muted-foreground" data-testid="pir-documents-empty">No documents are attached to this request.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-[13px]">
            <thead><tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted-foreground">
              <th className="py-1.5 pr-2">Document</th><th className="pr-2">File</th><th className="pr-2">Uploaded</th><th className="pr-2">AI read</th><th className="pr-2">Verified</th><th className="text-right">Actions</th></tr></thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id} onClick={() => show(d)} className={cn("cursor-pointer border-b transition-colors duration-150 last:border-0 hover:bg-[#F8FAFF]", preview?.id === d.id && "bg-[#EFF6FF]")} data-testid={`pir-doc-row-${d.id}`}>
                  <td className="py-2 pr-2 font-medium">{d.doc_type}<div className="text-[10px] font-normal uppercase text-muted-foreground">{d.source === "partner" ? "Partner" : d.source === "inspection" ? "Inspection" : "Final policy"}</div></td>
                  <td className="max-w-48 truncate pr-2" title={d.file_name} data-testid={`pir-doc-name-${d.id}`}>{d.file_name}</td>
                  <td className="pr-2 text-[12px]">{when(d.uploaded_at)}<div className="text-muted-foreground">{d.uploaded_by_name ?? "—"}</div></td>
                  <td className="pr-2">{d.ocr_status ? <span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", OCR_CLS[d.ocr_status] ?? "bg-slate-100")}>{d.ocr_status === "done" ? "Read" : d.ocr_status === "pending" ? "Reading…" : "Failed"}</span> : <span className="text-muted-foreground">—</span>}</td>
                  <td className="pr-2">{d.verified == null ? "—" : d.verified ? <span className="text-green-700">Yes</span> : <span className="text-amber-700">Not yet</span>}</td>
                  <td className="whitespace-nowrap text-right">
                    <Button size="sm" variant="ghost" className="h-7 px-2" data-testid={`pir-doc-view-${d.id}`} onClick={(e) => { e.stopPropagation(); show(d); }}><Eye className="size-3.5" /> View</Button>
                    <a className="inline-flex h-7 items-center gap-1 rounded px-2 text-[13px] hover:bg-muted" data-testid={`pir-doc-download-${d.id}`} onClick={(e) => e.stopPropagation()} href={docUrl(pir.id, d.id, true)}><Download className="size-3.5" /> Download</a>
                    <a className="inline-flex h-7 items-center rounded px-2 hover:bg-muted" aria-label="Open in new tab" data-testid={`pir-doc-newtab-${d.id}`} onClick={(e) => e.stopPropagation()} href={docUrl(pir.id, d.id)} target="_blank" rel="noreferrer"><ExternalLink className="size-3.5" /></a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {preview && (
        <div ref={viewerRef} className="mt-3 flex h-[600px] flex-col overflow-hidden rounded-xl border border-border bg-muted" data-testid="pir-doc-viewer">
          <div className="flex items-center justify-between gap-3 border-b border-border bg-white px-4 py-2">
            <span className="truncate text-[13px]" data-testid="pir-doc-viewer-name"><b>{preview.doc_type}</b> <span className="font-mono text-xs text-muted-foreground">· {preview.file_name}</span></span>
            <div className="flex shrink-0 items-center gap-3 text-xs">
              <a href={docUrl(pir.id, preview.id)} target="_blank" rel="noreferrer" className="text-[#1D4ED8] hover:underline" data-testid="pir-doc-viewer-open">Open</a>
              <a href={docUrl(pir.id, preview.id, true)} className="inline-flex items-center gap-1 text-[#1D4ED8] hover:underline" data-testid="pir-doc-viewer-download"><Download className="size-3.5" /> Download</a>
            </div>
          </div>
          <div className="relative flex-1">
            {preview.mime === "application/pdf"
              ? <iframe key={preview.id} title={preview.file_name} src={docUrl(pir.id, preview.id)} className="absolute inset-0 h-full w-full" data-testid="pir-doc-viewer-pdf" />
              : <div className="absolute inset-0 overflow-auto p-4"><img key={preview.id} src={docUrl(pir.id, preview.id)} alt={preview.doc_type} className="mx-auto max-w-full rounded" data-testid="pir-doc-viewer-image" /></div>}
          </div>
        </div>
      )}
    </section>
  );
}

const STAGES: [PirStage, string][] = [["working", "Working on it"], ["waiting_approval", "Waiting for insurer approval"], ["issued", "Policy issued by insurer"]];
const GROUPS: [FinalField["group"], string][] = [["policy", "Policy details"], ["customer", "Customer details"], ["vehicle", "Vehicle details"], ["premium", "Premium details"]];

/** Final Issued Policy – Upload & Process to Policy MIS (Backoffice / Admin). */
export function PirFinalPolicy({ pir, me, onChange }: { pir: IssuanceRequest; me: User; onChange: (r: IssuanceRequest) => void }) {
  const qc = useQueryClient();
  const f = pir.final;
  const hq = useQuery({ queryKey: ["pir-handlers", pir.id], queryFn: () => apiGet<Handlers>(`/issuance/${pir.id}/handlers`), enabled: me.role !== "agent" });
  const canAct = me.role !== "agent" && !!hq.data?.can_process;
  const handledBy = hq.data?.names.join(", ") || "";
  const policyRef = useRef<HTMLInputElement>(null);
  const otherRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const [pay, setPay] = useState<FinalSubmitIn["payment_mode"]>("Online");
  const [cheque, setCheque] = useState("");
  const [note, setNote] = useState("");
  const [match, setMatch] = useState<MisMatch | null>(null);
  const [broker, setBroker] = useState("");
  const verifying = f.status === "verification_pending" && canAct;
  const bdef = useQuery({ queryKey: ["pir-broker-default", pir.id], queryFn: () => apiGet<BrokerDefault>(`/issuance/${pir.id}/broker-default`), enabled: verifying });
  const brokers = useBrokers(verifying && !!bdef.data?.required);
  const err = (e: unknown) => toast.error(errorMessage(e));
  const done = (r: IssuanceRequest) => { onChange(r); qc.invalidateQueries({ queryKey: ["issuance-docs", pir.id] }); };

  // poll while the AI reads the policy
  const poll = useQuery({ queryKey: ["issuance", pir.id, "ocr-poll"], queryFn: () => apiGet<IssuanceRequest>(`/issuance/${pir.id}`), enabled: f.ocr_status === "processing", refetchInterval: 4000 });
  useEffect(() => { if (poll.data && poll.data.final.ocr_status !== "processing") { done(poll.data); if (poll.data.final.ocr_status === "failed") toast.error("AI OCR failed — retry or enter the details manually"); } }, [poll.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setEdits({}); }, [f.ocr_at, f.status]);

  const stage = useMutation({ mutationFn: (s: PirStage) => apiPost<IssuanceRequest>(`/issuance/${pir.id}/stage`, { stage: s }), onSuccess: done, onError: err });
  const ocr = useMutation({ mutationFn: () => apiPost<IssuanceRequest>(`/issuance/${pir.id}/final/ocr`), onSuccess: done, onError: err });
  const manual = useMutation({ mutationFn: () => apiPost<IssuanceRequest>(`/issuance/${pir.id}/final/manual`), onSuccess: done, onError: err });
  const save = useMutation({ mutationFn: () => apiPut<IssuanceRequest>(`/issuance/${pir.id}/final/fields`, { values: edits }), onSuccess: (r) => { done(r); toast.success("Corrections saved"); }, onError: err });
  const submit = useMutation({
    mutationFn: () => apiPost<FinalSubmitOut>(`/issuance/${pir.id}/final/submit`, { payment_mode: pay, cheque_number: cheque || null, broker_id: broker || null, confirm_mismatch: confirm, note: note || null }),
    onSuccess: (r) => { done(r.pir); if (r.result === "duplicate") { setMatch(r.match); toast.warning("This policy is already in Policy MIS — no duplicate was created"); } else toast.success("Policy MIS updated"); },
    onError: err,
  });
  const link = useMutation({ mutationFn: (id: string) => apiPost<FinalSubmitOut>(`/issuance/${pir.id}/final/link-existing`, { policy_id: id }), onSuccess: (r) => { done(r.pir); setMatch(null); toast.success("Final policy attached to the existing Policy MIS record"); }, onError: err });

  const upload = async (file: File | undefined, kind: "policy" | "other") => {
    if (!file) return;
    const fd = new FormData(); fd.append("kind", kind); fd.append("file", file);
    setProgress(10);
    const t = setInterval(() => setProgress((p) => (p == null ? p : Math.min(90, p + 15))), 300);
    try { done(await apiUpload<IssuanceRequest>(`/issuance/${pir.id}/final/files`, fd)); toast.success(kind === "policy" ? "Final policy uploaded — AI OCR is reading it" : "Insurer document uploaded"); }
    catch (e) { err(e); } finally { clearInterval(t); setProgress(null); }
  };

  const fields = f.fields.map((x) => ({ ...x, value: x.key in edits ? edits[x.key] || null : x.value }));
  const dirty = Object.keys(edits).length > 0;
  const crit = f.fields.filter((x) => x.critical);
  const locked = ["submitted", "mis_updated", "linked"].includes(f.status);
  const policyFile = f.files.find((x) => x.kind === "policy" && !x.superseded);
  const ready = pir.status === "open";

  return (
    <section className="rounded-xl border-2 border-[#BFD3F2] bg-white p-4" data-testid="pir-final">
      <h3 className="mb-1 flex items-center gap-2 font-semibold text-[#0F2747]"><ScanText className="size-4 text-[#1D4ED8]" /> Final Issued Policy – Upload & Process to Policy MIS</h3>
      {!ready ? <p className="text-[13px] text-muted-foreground">Available after the partner sends the request to Backoffice.</p> : <>
        <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="pir-stage">
          <span className="text-xs text-muted-foreground">Progress:</span>
          {STAGES.map(([s, l]) => (
            <Button key={s} size="sm" variant={pir.stage === s ? "default" : "outline"} className="h-7 text-xs" data-testid={`pir-stage-${s}`} disabled={!canAct || stage.isPending || pir.stage === s} onClick={() => stage.mutate(s)}>{l}</Button>))}
          <span className="text-xs text-muted-foreground" data-testid="pir-handled-by">· handled by {handledBy || "any Backoffice user"}</span>
        </div>
        {!canAct && !hq.isLoading && <p className="mb-2 rounded-lg bg-amber-50 p-2 text-[12px] text-amber-800" data-testid="pir-final-readonly">{me.role === "agent" ? "Backoffice uploads the insurer's final policy here." : `Partner ${pir.agent_name ?? ""} is handled by ${handledBy} (Users & Access) — only they or Admin can process the final policy.`}</p>}

        {canAct && !locked && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-[#BFD3F2] bg-[#F8FAFF] p-3" data-testid="pir-final-upload">
            <Button size="sm" data-testid="pir-final-upload-policy" disabled={progress != null || f.ocr_status === "processing"} onClick={() => policyRef.current?.click()}><Upload className="size-4" /> {policyFile ? "Replace final policy" : "Upload Final Policy PDF"}</Button>
            <Button size="sm" variant="outline" data-testid="pir-final-upload-other" disabled={progress != null} onClick={() => otherRef.current?.click()}>Add insurer document (optional)</Button>
            {policyFile && f.ocr_status !== "processing" && <Button size="sm" variant="outline" data-testid="pir-final-ocr" disabled={ocr.isPending} onClick={() => ocr.mutate()}><RefreshCw className="size-4" /> {f.ocr_status === "failed" ? "Retry AI OCR" : "Process with AI OCR"}</Button>}
            {policyFile && f.ocr_status === "failed" && <Button size="sm" variant="ghost" data-testid="pir-final-manual" disabled={manual.isPending} onClick={() => manual.mutate()}>Enter manually</Button>}
            <span className="text-[11px] text-muted-foreground">PDF, JPG, PNG or WEBP · up to 15 MB · uploading does not mark the policy as issued</span>
            {progress != null && <div className="h-1.5 w-full overflow-hidden rounded bg-slate-200" data-testid="pir-final-progress"><div className="h-full bg-[#1D4ED8] transition-[width] duration-300" style={{ width: `${progress}%` }} /></div>}
            <input ref={policyRef} type="file" hidden accept="application/pdf,image/jpeg,image/png,image/webp" data-testid="pir-final-policy-input" onChange={(e) => { upload(e.target.files?.[0], "policy"); e.target.value = ""; }} />
            <input ref={otherRef} type="file" hidden accept="application/pdf,image/jpeg,image/png,image/webp" data-testid="pir-final-other-input" onChange={(e) => { upload(e.target.files?.[0], "other"); e.target.value = ""; }} />
          </div>
        )}

        <div className="mb-3 text-[13px]" data-testid="pir-final-status">
          {f.ocr_status === "processing" && <p className="flex items-center gap-2 text-[#1D4ED8]"><Loader2 className="size-4 animate-spin" /> AI OCR is reading {policyFile?.file_name}…</p>}
          {f.ocr_status === "failed" && <p className="flex items-center gap-2 text-red-700" data-testid="pir-final-ocr-failed"><AlertTriangle className="size-4" /> OCR failed: {f.ocr_error} — the uploaded file is kept. Retry or enter the details manually.</p>}
          {f.status === "mis_updated" && <p className="flex items-center gap-2 font-medium text-green-700" data-testid="pir-final-mis-ok"><CheckCircle2 className="size-4" /> Policy MIS updated successfully · {f.mis_note} · by {f.submitted_by_name} {when(f.submitted_at)}</p>}
          {f.status === "linked" && <p className="flex items-center gap-2 font-medium text-green-700" data-testid="pir-final-mis-linked"><CheckCircle2 className="size-4" /> Final policy attached to the existing Policy MIS record (no duplicate created)</p>}
          {f.mis_policy_id && me.role !== "agent" && <Link to={`/policies/${f.mis_policy_id}`} className="text-[#1D4ED8] underline" data-testid="pir-final-mis-link">Open Policy MIS record</Link>}
        </div>

        {match && (
          <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[13px]" data-testid="pir-final-duplicate">
            <p className="font-semibold text-amber-900">Already in Policy MIS — {match.reason}</p>
            <p>Policy {match.policy_number ?? "—"} · {match.insurer ?? "—"} · {match.reg_no ?? "—"} · {match.insured_name ?? "—"} · partner {match.agent_name ?? "—"} · status {match.status}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" data-testid="pir-final-link-existing" disabled={link.isPending} onClick={() => link.mutate(match.policy_id)}>Attach final policy to this record</Button>
              <Link to={`/policies/${match.policy_id}`} className="inline-flex h-8 items-center rounded-md border px-3 text-sm" data-testid="pir-final-open-existing">Open record to correct it</Link>
            </div>
          </div>
        )}

        {f.fields.length > 0 && (
          <div data-testid="pir-final-verify">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <b className="text-sm">{locked ? "Submitted details" : "Verify extracted details"}</b>
              {crit.length > 0 && !locked && <span className="rounded bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700" data-testid="pir-final-critical-count">{crit.length} to check</span>}
            </div>
            {GROUPS.map(([g, title]) => (
              <div key={g} className="mb-3">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</div>
                <div className="grid gap-x-3 gap-y-2 sm:grid-cols-2">
                  {fields.filter((x) => x.group === g).map((x) => (
                    <div key={x.key} className={cn("rounded-md border p-2", x.critical ? "border-red-300 bg-red-50/60" : x.mismatch ? "border-amber-300 bg-amber-50/60" : "border-border")} data-testid={`pir-final-field-${x.key}`}>
                      <div className="mb-1 flex items-center gap-1 text-[11px]">
                        <Label className="text-[11px]">{x.label}{x.required && " *"}</Label>
                        {x.confidence != null && <span className={cn("ml-auto rounded px-1 font-mono", x.confidence < 0.7 ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600")}>{Math.round(x.confidence * 100)}%</span>}
                        {x.mismatch && <span className="rounded bg-amber-200 px-1 font-semibold text-amber-900" data-testid={`pir-final-mismatch-${x.key}`}>Mismatch</span>}
                      </div>
                      <Input className="h-8 text-[13px]" disabled={locked || !canAct} data-testid={`pir-final-input-${x.key}`} value={x.value ?? ""} placeholder={x.original == null ? "Not on the policy" : ""} onChange={(e) => setEdits({ ...edits, [x.key]: e.target.value })} />
                      <div className="mt-0.5 text-[10px] text-muted-foreground">
                        {x.request_value != null && <>Request: <b>{x.request_value}</b> · </>}{x.original != null ? <>AI: {x.original}{x.source && ` (${x.source})`}</> : "AI: not found"}{x.corrected && " · corrected"}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {!locked && canAct && (
              <div className="sticky bottom-0 space-y-2 rounded-lg border bg-white/95 p-3 backdrop-blur">
                {dirty && <Button size="sm" variant="outline" data-testid="pir-final-save" disabled={save.isPending} onClick={() => save.mutate()}>Save corrections</Button>}
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1"><Label className="text-xs">Premium paid by</Label>
                    <select data-testid="pir-final-paymode" value={pay} onChange={(e) => setPay(e.target.value as FinalSubmitIn["payment_mode"])} className="h-9 rounded-md border border-input bg-white px-2 text-sm">
                      {["Online", "Cash", "Cheque"].map((x) => <option key={x}>{x}</option>)}
                    </select></div>
                  {pay === "Cheque" && <div className="space-y-1"><Label className="text-xs">Cheque no.</Label><Input data-testid="pir-final-cheque" className="h-9 w-36" value={cheque} onChange={(e) => setCheque(e.target.value)} /></div>}
                  <div className="space-y-1" data-testid="pir-final-broker-box"><Label className="text-xs">Broker</Label>
                    {bdef.data?.broker_id ? <p className="flex h-9 items-center rounded-md bg-[#F1F5F9] px-2 text-sm" data-testid="pir-final-broker-default">{bdef.data.broker_name} <span className="ml-1 text-[11px] text-muted-foreground">(partner default)</span></p>
                      : bdef.data?.required ? (
                        <select data-testid="pir-final-broker" value={broker} onChange={(e) => setBroker(e.target.value)} className="h-9 rounded-md border border-red-300 bg-white px-2 text-sm">
                          <option value="">Select broker *</option>{(brokers.data ?? []).filter((b) => b.active !== false).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                        </select>) : <p className="flex h-9 items-center text-sm text-muted-foreground">Not needed</p>}
                  </div>
                  <div className="min-w-48 flex-1 space-y-1"><Label className="text-xs">Note (optional)</Label><Input data-testid="pir-final-note" className="h-9" value={note} onChange={(e) => setNote(e.target.value)} /></div>
                </div>
                {crit.length > 0 && (
                  <label className="flex items-start gap-2 text-[12px] text-red-800" data-testid="pir-final-confirm-label">
                    <input type="checkbox" className="mt-0.5" data-testid="pir-final-confirm" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
                    I checked {crit.map((x) => x.label).join(", ")} against the insurer's policy and the values above are correct.
                  </label>
                )}
                <Button data-testid="pir-final-submit" disabled={dirty || submit.isPending || (crit.length > 0 && !confirm) || (!!bdef.data?.required && !broker)} onClick={() => submit.mutate()} className="bg-[#16A34A] text-white hover:bg-[#15803D]">
                  <CheckCircle2 className="size-4" /> {submit.isPending ? "Saving to Policy MIS…" : "Verify & Submit to Policy MIS"}
                </Button>
                {dirty && <span className="ml-2 text-[11px] text-amber-700">Save corrections first</span>}
              </div>
            )}
          </div>
        )}
      </>}
    </section>
  );
}
