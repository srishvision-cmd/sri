import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Eye, FileUp, Loader2, RefreshCw, ScanText, ShieldCheck, Trash2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGetOpen, apiPost, apiPut, apiUpload, apiDelete, apiGet } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { DocBundle, DocSlot, FieldsIn, OcrField } from "@/lib/types";

const OTHER: { slot: DocSlot; label: string }[] = [
  { slot: "fitness", label: "Fitness Certificate" }, { slot: "permit", label: "Permit" }, { slot: "puc", label: "PUC" },
  { slot: "invoice", label: "Invoice" }, { slot: "inspection", label: "Previous inspection" }, { slot: "other", label: "Other" },
];
const SLOT_LABEL: Record<DocSlot, string> = { rc_front: "RC Front", rc_back: "RC Back", previous_policy: "Previous Insurance", fitness: "Fitness", permit: "Permit",
  puc: "PUC", invoice: "Invoice", inspection: "Inspection", other: "Other" };
const ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/*";
const kb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function Drop({ testId, title, hint, onFiles, children }: { testId: string; title: string; hint: string; onFiles: (f: File[]) => void; children?: React.ReactNode }) {
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div data-testid={testId} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFiles([...e.dataTransfer.files]); }}
      className={cn("flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed p-3 text-center transition-colors duration-150", over ? "border-[#2563EB] bg-[#EFF6FF]" : "border-[#BFD3F2] bg-[#F8FAFF]")}>
      <FileUp className="size-6 text-[#1D4ED8]" />
      <b className="text-[13px] text-[#1E3A8A]">{title}</b>
      <span className="text-[11px] text-[#64748B]">{hint}</span>
      {children ?? <Button type="button" size="sm" variant="outline" className="mt-1 h-7 text-xs" data-testid={`${testId}-browse`} onClick={() => ref.current?.click()}>Browse</Button>}
      <input ref={ref} type="file" multiple accept={ACCEPT} hidden data-testid={`${testId}-input`} onChange={(e) => { onFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
    </div>
  );
}

/** Step 1 — RC / previous insurance / other documents → AI OCR → editable verification → fill the quotation form. */
export function QuoteDocsPanel({ bundleId, setBundleId, agentId, onApply }: {
  bundleId: string | null; setBundleId: (id: string) => void; agentId: string; onApply: (fields: OcrField[]) => void;
}) {
  const qc = useQueryClient();
  const bundle = useQuery({
    queryKey: ["quote-docs", bundleId], queryFn: () => apiGet<DocBundle>(`/quote-docs/${bundleId}`), enabled: !!bundleId,
    refetchInterval: (q) => (q.state.data?.processing ? 3000 : false),
  });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [otherSlot, setOtherSlot] = useState<DocSlot>("fitness");
  const [busy, setBusy] = useState(0);
  const put = (b: DocBundle) => qc.setQueryData(["quote-docs", b.id], b);

  const ensure = async () => bundleId ?? (await apiPost<DocBundle>("/quote-docs", { agent_id: agentId || null }).then((b) => { put(b); setBundleId(b.id); return b.id; }));
  const upload = async (slot: DocSlot, files: File[], replaceId = "") => {
    if (!files.length) return;
    setBusy((n) => n + files.length);
    try {
      const id = await ensure();
      for (const f of files) {
        const fd = new FormData();
        fd.append("slot", slot); fd.append("file", f); if (replaceId) fd.append("replace_id", replaceId);
        try { put(await apiUpload<DocBundle>(`/quote-docs/${id}/files`, fd)); } catch (e) { toast.error(`${f.name}: ${errorMessage(e)}`); }
      }
      qc.invalidateQueries({ queryKey: ["quote-docs", id] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy((n) => n - files.length);
    }
  };
  const del = useMutation({ mutationFn: (fid: string) => apiDelete<DocBundle>(`/quote-docs/${bundleId}/files/${fid}`), onSuccess: put, onError: (e) => toast.error(errorMessage(e)) });
  const save = useMutation({ mutationFn: (b: FieldsIn) => apiPut<DocBundle>(`/quote-docs/${bundleId}/fields`, b), onSuccess: (b) => { put(b); setEdits({}); } });
  const verify = useMutation({
    mutationFn: async () => {
      if (Object.keys(edits).length) put(await apiPut<DocBundle>(`/quote-docs/${bundleId}/fields`, { values: edits }));
      return apiPost<DocBundle>(`/quote-docs/${bundleId}/verify`);
    },
    onSuccess: (b) => { put(b); setEdits({}); onApply(b.fields); toast.success("Details verified and filled into the quotation form"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const b = bundle.data;
  const replaceRef = useRef<HTMLInputElement>(null);
  const [replacing, setReplacing] = useState<{ id: string; slot: DocSlot } | null>(null);
  const fieldsWithValue = (b?.fields ?? []).filter((f) => f.value || f.original || f.missing || edits[f.key] !== undefined);
  const groups: [OcrField["group"], string][] = [["vehicle", "Vehicle"], ["previous", "Previous insurance"], ["other", "Other documents"]];

  return (
    <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]" data-testid="quote-docs-panel">
      <div className="space-y-2">
        <div className="grid gap-2 sm:grid-cols-3">
          <Drop testId="docs-rc" title="RC (Front & Back)" hint="PDF / JPG / PNG · multi-page" onFiles={() => {}}>
            <div className="mt-1 flex gap-1">
              {(["rc_front", "rc_back"] as DocSlot[]).map((s) => (
                <label key={s} className="cursor-pointer rounded border border-[#BFD3F2] bg-white px-2 py-0.5 text-[11px] font-medium text-[#1D4ED8] hover:bg-[#EFF6FF]" data-testid={`docs-${s}-browse`}>
                  {SLOT_LABEL[s]}<input type="file" multiple accept={ACCEPT} hidden data-testid={`docs-${s}-input`} onChange={(e) => { upload(s, [...(e.target.files ?? [])]); e.target.value = ""; }} />
                </label>
              ))}
            </div>
          </Drop>
          <Drop testId="docs-previous" title="Previous Insurance" hint="Policy PDF / image" onFiles={(f) => upload("previous_policy", f)} />
          <Drop testId="docs-other" title="Other Documents" hint="Fitness / Permit / PUC / Invoice…" onFiles={(f) => upload(otherSlot, f)}>
            <div className="mt-1 flex items-center gap-1">
              <select data-testid="docs-other-type" value={otherSlot} onChange={(e) => setOtherSlot(e.target.value as DocSlot)} className="h-7 rounded border border-[#BFD3F2] bg-white px-1 text-[11px]">
                {OTHER.map((o) => <option key={o.slot} value={o.slot}>{o.label}</option>)}
              </select>
              <label className="cursor-pointer rounded border border-[#BFD3F2] bg-white px-2 py-0.5 text-[11px] font-medium text-[#1D4ED8]" data-testid="docs-other-browse">
                Browse<input type="file" multiple accept={ACCEPT} hidden data-testid="docs-other-input" onChange={(e) => { upload(otherSlot, [...(e.target.files ?? [])]); e.target.value = ""; }} />
              </label>
            </div>
          </Drop>
        </div>
        <p className="text-[11px] text-[#64748B]">Drag files onto a box or browse. Up to 15 MB each. RC drops go to the RC Front slot — use the buttons for the back.</p>
        {(b?.files.length || busy > 0) ? (
          <ul className="divide-y divide-[#E2E8F0] rounded-lg border border-[#E2E8F0] bg-white" data-testid="docs-file-list">
            {b?.files.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 text-[12px]" data-testid={`docs-file-${f.id}`}>
                <span className="rounded bg-[#EFF6FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D4ED8]">{SLOT_LABEL[f.slot]}</span>
                <span className="min-w-0 flex-1 truncate font-medium">{f.file_name}</span>
                <span className="text-[#64748B]">{kb(f.size)}</span>
                <span data-testid={`docs-file-status-${f.id}`} className={cn("inline-flex items-center gap-1 font-medium", f.ocr_status === "done" ? "text-green-700" : f.ocr_status === "failed" ? "text-red-600" : "text-amber-700")}>
                  {f.ocr_status === "pending" ? <><Loader2 className="size-3 animate-spin" /> AI reading…</> : f.ocr_status === "done" ? <><CheckCircle2 className="size-3" /> OCR completed</> : <><TriangleAlert className="size-3" /> OCR failed</>}
                </span>
                <button type="button" aria-label="Preview" data-testid={`docs-file-preview-${f.id}`} className="text-[#1D4ED8]" onClick={() => apiGetOpen(`/quote-docs/${b.id}/files/${f.id}/content`, f.file_name).catch((e) => toast.error(errorMessage(e)))}><Eye className="size-4" /></button>
                <button type="button" aria-label="Replace" data-testid={`docs-file-replace-${f.id}`} className="text-[#475569]" onClick={() => { setReplacing({ id: f.id, slot: f.slot }); replaceRef.current?.click(); }}><RefreshCw className="size-3.5" /></button>
                <button type="button" aria-label="Delete" data-testid={`docs-file-delete-${f.id}`} className="text-red-600" onClick={() => del.mutate(f.id)}><Trash2 className="size-4" /></button>
              </li>
            ))}
            {busy > 0 && <li className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-[#64748B]"><Loader2 className="size-3 animate-spin" /> Uploading {busy} file(s)…</li>}
          </ul>
        ) : null}
        <input ref={replaceRef} type="file" accept={ACCEPT} hidden onChange={(e) => { if (replacing) upload(replacing.slot, [...(e.target.files ?? [])].slice(0, 1), replacing.id); e.target.value = ""; setReplacing(null); }} />
      </div>

      <div className="rounded-lg border border-[#E2E8F0] bg-white p-2" data-testid="docs-verify-panel">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <ScanText className="size-4 text-[#1D4ED8]" /><b className="text-[13px] text-[#1E3A8A]">Extracted Details (AI read)</b>
          {b?.verified && <span data-testid="docs-verified-badge" className="rounded bg-green-100 px-1.5 py-0.5 text-[10px] font-semibold text-green-700">Verified by {b.verified_by_name}</span>}
          {b?.processing && <span className="text-[11px] text-amber-700">AI is still reading…</span>}
        </div>
        {!b?.files.length ? <p className="py-6 text-center text-[12px] text-[#64748B]">Upload the RC / previous policy — the AI fills these details for you to check.</p> : (
          <>
            {groups.map(([g, label]) => {
              const rows = fieldsWithValue.filter((f) => f.group === g);
              if (!rows.length) return null;
              return (
                <div key={g} className="mb-1.5">
                  <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">{label}</p>
                  <div className="grid gap-x-3 gap-y-1 sm:grid-cols-2">
                    {rows.map((f) => {
                      const val = edits[f.key] ?? f.value ?? "";
                      return (
                        <label key={f.key} className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-1 text-[12px]" data-testid={`ocr-field-${f.key}`}>
                          <span className={cn("truncate text-[#475569]", f.missing && !val && "font-semibold text-red-600")}>{f.label}</span>
                          <span className="flex min-w-0 items-center gap-1">
                            <Input data-testid={`ocr-input-${f.key}`} value={val} onChange={(e) => setEdits((p) => ({ ...p, [f.key]: e.target.value }))}
                              className={cn("h-7 min-w-0 text-[12px]", f.missing && !val && "border-red-400", f.uncertain && "border-amber-400 bg-amber-50", (f.corrected || edits[f.key] !== undefined) && "border-[#2563EB]")} />
                            {f.confidence != null && <span title={f.source ? `Read from ${f.source}` : undefined} className={cn("shrink-0 text-[10px] font-mono", f.confidence < 0.7 ? "text-amber-700" : "text-green-700")}>{Math.round(f.confidence * 100)}%</span>}
                          </span>
                          {f.corrected && f.original && <span className="col-start-2 text-[10px] text-[#64748B]">AI read: {f.original}</span>}
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            <p className="text-[10px] text-[#64748B]"><span className="text-red-600">Red</span> = missing · <span className="text-amber-700">amber</span> = AI unsure · blue = corrected (AI value kept). Nothing is written to customer or policy records.</p>
            <div className="mt-2 flex flex-wrap justify-end gap-2">
              {Object.keys(edits).length > 0 && <Button size="sm" variant="outline" data-testid="docs-save-corrections" disabled={save.isPending} onClick={() => save.mutate({ values: edits })}>Save corrections</Button>}
              <Button size="sm" data-testid="docs-verify-apply" disabled={!b || b.processing || verify.isPending} onClick={() => verify.mutate()} className="bg-[#16A34A] text-white hover:bg-[#15803D]">
                <ShieldCheck className="size-4" /> {verify.isPending ? "Verifying…" : "Verify & fill quotation form"}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
