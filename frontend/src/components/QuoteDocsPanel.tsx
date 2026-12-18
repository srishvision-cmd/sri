import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Download, Eye, FileUp, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiGetOpen, apiPost, apiUpload, apiDelete, apiGet } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { CalcProduct, DocBundle, DocSlot } from "@/lib/types";

/** Documents generally needed per product (guidance only — never blocks an App Quote; a Quote Request needs at least one document). */
type Need = { slots: DocSlot[]; label: string; when?: "new" | "registered" };
const COMMON: Need[] = [
  { slots: ["rc_front"], label: "RC Front", when: "registered" }, { slots: ["rc_back"], label: "RC Back", when: "registered" },
  { slots: ["previous_policy"], label: "Previous Insurance Policy", when: "registered" }, { slots: ["invoice"], label: "Vehicle Invoice", when: "new" },
];
const CHECKLIST: Record<CalcProduct, Need[]> = {
  "Two Wheeler": COMMON,
  "Private Car": COMMON,
  PCV: [...COMMON, { slots: ["permit"], label: "Permit" }, { slots: ["fitness"], label: "Fitness Certificate", when: "registered" }],
  GCV: [...COMMON, { slots: ["permit"], label: "Permit" }, { slots: ["fitness"], label: "Fitness Certificate", when: "registered" }],
  "Misc D": [...COMMON, { slots: ["fitness"], label: "Fitness Certificate (where applicable)", when: "registered" }],
};

export function checklistFor(product: string | null | undefined, vehicleStatus: string | null | undefined): Need[] {
  const list = CHECKLIST[product as CalcProduct];
  if (!list) return [];
  const isNew = vehicleStatus === "New";
  return list.filter((n) => !n.when || (n.when === "new") === isNew);
}

export function DocChecklist({ product, vehicleStatus, files }: { product: CalcProduct | null | undefined; vehicleStatus: string | null | undefined; files: DocSlot[] }) {
  if (!product || !CHECKLIST[product]) return null;
  const isNew = vehicleStatus === "New";
  const items = CHECKLIST[product].filter((n) => !n.when || (n.when === "new") === isNew);
  const have = new Set(files);
  return (
    <div className="rounded-lg border border-[#E2E8F0] bg-white p-2" data-testid="docs-checklist">
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">Usually required · {product} · {isNew ? "new vehicle" : "registered vehicle"}</p>
      <ul className="flex flex-wrap gap-1.5">
        {items.map((n) => {
          const ok = n.slots.some((x) => have.has(x));
          return (
            <li key={n.label} data-testid={`docs-checklist-${n.slots[0]}`} data-done={ok}
              className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors duration-150", ok ? "border-green-300 bg-green-50 text-green-700" : "border-[#CBD5E1] bg-[#F8FAFC] text-[#475569]")}>
              {ok ? <CheckCircle2 className="size-3" /> : <span className="size-2 rounded-full border border-[#94A3B8]" />}{n.label}
            </li>
          );
        })}
      </ul>
      <p className="mt-1 text-[10px] text-[#64748B]">Guidance only — insurers may ask for more (e.g. PUC, inspection). At least one document is needed to send a Quote Request.</p>
    </div>
  );
}

const OTHER: { slot: DocSlot; label: string }[] = [
  { slot: "staff_bus_permit", label: "Staff Bus Permit" }, { slot: "fitness", label: "Fitness Certificate" }, { slot: "permit", label: "Permit" }, { slot: "puc", label: "PUC" },
  { slot: "invoice", label: "Invoice" }, { slot: "other", label: "Other Supporting Documents" },
];
export const SLOT_LABEL: Record<DocSlot, string> = { rc_front: "RC Front", rc_back: "RC Back", previous_policy: "Previous Insurance", kyc: "KYC", pan: "PAN", aadhaar: "Aadhaar", staff_bus_permit: "Staff Bus Permit", fitness: "Fitness Certificate", permit: "Permit",
  puc: "PUC", invoice: "Invoice", inspection: "Inspection", other: "Other Supporting Document" };
const ACCEPT = ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";
const OK_TYPES = ["application/pdf", "image/jpeg", "image/png"];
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

/** Upload Documents – RC / Previous Insurance / Other Documents (normal upload: stored and attached to the Quote Request — no AI reading). */
export function QuoteDocsPanel({ bundleId, setBundleId, agentId, product, vehicleStatus, hideChecklist = false, maxMb = 15 }: {
  bundleId: string | null; setBundleId: (id: string) => void; agentId: string; product?: CalcProduct | null; vehicleStatus?: string | null;
  hideChecklist?: boolean; maxMb?: number;  // Quick Quote shows the Admin document rules instead of the generic checklist
}) {
  const qc = useQueryClient();
  const bundle = useQuery({ queryKey: ["quote-docs", bundleId], queryFn: () => apiGet<DocBundle>(`/quote-docs/${bundleId}`), enabled: !!bundleId });
  const [otherSlot, setOtherSlot] = useState<DocSlot>("fitness");
  const [busy, setBusy] = useState(0);
  const put = (b: DocBundle) => qc.setQueryData(["quote-docs", b.id], b);

  const ensure = async () => bundleId ?? (await apiPost<DocBundle>("/quote-docs", { agent_id: agentId || null }).then((b) => { put(b); setBundleId(b.id); return b.id; }));
  const upload = async (slot: DocSlot, files: File[], replaceId = "") => {
    const good = files.filter((f) => OK_TYPES.includes(f.type) || /\.(pdf|jpe?g|png)$/i.test(f.name));
    files.filter((f) => !good.includes(f)).forEach((f) => toast.error(`${f.name}: only PDF, JPG, JPEG or PNG files are accepted`));
    if (!good.length) return;
    setBusy((n) => n + good.length);
    try {
      const id = await ensure();
      for (const f of good) {
        const fd = new FormData();
        fd.append("slot", slot); fd.append("file", f); if (replaceId) fd.append("replace_id", replaceId);
        try { put(await apiUpload<DocBundle>(`/quote-docs/${id}/files`, fd)); } catch (e) { toast.error(`${f.name}: ${errorMessage(e)}`); }
      }
      qc.invalidateQueries({ queryKey: ["quote-docs", id] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy((n) => n - good.length);
    }
  };
  const del = useMutation({ mutationFn: (fid: string) => apiDelete<DocBundle>(`/quote-docs/${bundleId}/files/${fid}`), onSuccess: put, onError: (e) => toast.error(errorMessage(e)) });
  const b = bundle.data;
  const replaceRef = useRef<HTMLInputElement>(null);
  const [replacing, setReplacing] = useState<{ id: string; slot: DocSlot } | null>(null);

  return (
    <div className="space-y-2" data-testid="quote-docs-panel">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Drop testId="docs-rc" title="A. RC Documents" hint="RC Front · RC Back" onFiles={(f) => upload("rc_front", f)}>
          <div className="mt-1 flex gap-1">
            {(["rc_front", "rc_back"] as DocSlot[]).map((s) => (
              <label key={s} className="cursor-pointer rounded border border-[#BFD3F2] bg-white px-2 py-0.5 text-[11px] font-medium text-[#1D4ED8] hover:bg-[#EFF6FF]" data-testid={`docs-${s}-browse`}>
                {SLOT_LABEL[s]}<input type="file" multiple accept={ACCEPT} hidden data-testid={`docs-${s}-input`} onChange={(e) => { upload(s, [...(e.target.files ?? [])]); e.target.value = ""; }} />
              </label>
            ))}
          </div>
        </Drop>
        <Drop testId="docs-previous" title="B. Previous Insurance" hint="Previous Insurance Policy PDF / Image" onFiles={(f) => upload("previous_policy", f)} />
        <Drop testId="docs-kyc" title="C. KYC" hint="PAN · Aadhaar (drop = PAN)" onFiles={(f) => upload("pan", f)}>
          <div className="mt-1 flex gap-1">
            {(["pan", "aadhaar"] as DocSlot[]).map((s) => (
              <label key={s} className="cursor-pointer rounded border border-[#BFD3F2] bg-white px-2 py-0.5 text-[11px] font-medium text-[#1D4ED8] hover:bg-[#EFF6FF]" data-testid={`docs-${s}-browse`}>
                {SLOT_LABEL[s]}<input type="file" multiple accept={ACCEPT} hidden data-testid={`docs-${s}-input`} onChange={(e) => { upload(s, [...(e.target.files ?? [])]); e.target.value = ""; }} />
              </label>
            ))}
          </div>
        </Drop>
        <Drop testId="docs-other" title="D. Other Documents" hint="Staff Bus Permit / Fitness / Permit / PUC / Invoice / Other" onFiles={(f) => upload(otherSlot, f)}>
          <div className="mt-1 flex items-center gap-1">
            <select data-testid="docs-other-type" value={otherSlot} onChange={(e) => setOtherSlot(e.target.value as DocSlot)} className="h-7 rounded border border-[#BFD3F2] bg-white px-1 text-[11px]">
              {OTHER.map((o) => <option key={o.slot} value={o.slot}>{o.label}</option>)}
            </select>
            <label className="cursor-pointer rounded border border-[#BFD3F2] bg-white px-2 py-0.5 text-[11px] font-medium text-[#1D4ED8]" data-testid="docs-other-browse">
              Browse<input type="file" multiple accept={ACCEPT} hidden data-testid="docs-other-browse-input" onChange={(e) => { upload(otherSlot, [...(e.target.files ?? [])]); e.target.value = ""; }} />
            </label>
          </div>
        </Drop>
      </div>
      {!hideChecklist && <DocChecklist product={product} vehicleStatus={vehicleStatus} files={(b?.files ?? []).map((f) => f.slot)} />}
      <p className="text-[11px] text-[#64748B]">PDF, JPG, JPEG or PNG · up to {maxMb} MB each. Drag files onto a box or browse — RC drops go to RC Front; use the buttons for the back.</p>
      {(b?.files.length || busy > 0) ? (
        <ul className="divide-y divide-[#E2E8F0] rounded-lg border border-[#E2E8F0] bg-white" data-testid="docs-file-list">
          {b?.files.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 text-[12px]" data-testid={`docs-file-${f.id}`}>
              <span className="rounded bg-[#EFF6FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D4ED8]">{SLOT_LABEL[f.slot]}</span>
              <span className="min-w-0 flex-1 truncate font-medium" data-testid={`docs-file-name-${f.id}`}>{f.file_name}</span>
              <span className="text-[#64748B]">{kb(f.size)}</span>
              <span data-testid={`docs-file-status-${f.id}`} className="inline-flex items-center gap-1 font-medium text-green-700"><CheckCircle2 className="size-3" /> Uploaded</span>
              <button type="button" aria-label="Preview" data-testid={`docs-file-preview-${f.id}`} className="text-[#1D4ED8]" onClick={() => apiGetOpen(`/quote-docs/${b.id}/files/${f.id}/content`, f.file_name).catch((e) => toast.error(errorMessage(e)))}><Eye className="size-4" /></button>
              <a aria-label="Download" data-testid={`docs-file-download-${f.id}`} className="text-[#1D4ED8]" href={`/api/quote-docs/${b.id}/files/${f.id}/content?download=true`}><Download className="size-4" /></a>
              <button type="button" aria-label="Replace" data-testid={`docs-file-replace-${f.id}`} className="text-[#475569]" onClick={() => { setReplacing({ id: f.id, slot: f.slot }); replaceRef.current?.click(); }}><RefreshCw className="size-3.5" /></button>
              <button type="button" aria-label="Remove" data-testid={`docs-file-delete-${f.id}`} className="text-red-600" disabled={del.isPending} onClick={() => del.mutate(f.id)}><Trash2 className="size-4" /></button>
            </li>
          ))}
          {busy > 0 && <li className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-[#64748B]" data-testid="docs-uploading"><Loader2 className="size-3 animate-spin" /> Uploading {busy} file(s)…</li>}
        </ul>
      ) : null}
      <input ref={replaceRef} type="file" accept={ACCEPT} hidden data-testid="docs-replace-input" onChange={(e) => { if (replacing) upload(replacing.slot, [...(e.target.files ?? [])].slice(0, 1), replacing.id); e.target.value = ""; setReplacing(null); }} />
    </div>
  );
}
