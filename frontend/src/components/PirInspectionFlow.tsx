import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Banknote, CheckCircle2, Clock, FileCheck2, Truck, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiGet, apiGetOpen, apiPost, apiUpload } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { InspChooseIn, InspOption, IssuanceRequest, OutcomeIn, VendorIn } from "@/lib/types";

const err = (e: unknown) => toast.error(errorMessage(e));

/** Partner picks the inspection type (Admin-allowed options) — first time, or again after Not Recommended. */
export function InspectionChooser({ pir, onChange }: { pir: IssuanceRequest; onChange: (r: IssuanceRequest) => void }) {
  const i = pir.inspection;
  const opts = useQuery({ queryKey: ["insp-options", pir.id], queryFn: () => apiGet<{ options: InspOption[] }>(`/issuance/${pir.id}/inspection/options`) });
  const choose = useMutation({ mutationFn: (b: InspChooseIn) => apiPost<IssuanceRequest>(`/issuance/${pir.id}/inspection/choose`, b),
    onSuccess: (r) => { onChange(r); toast.success(r.inspection.method === "waiver" ? "Inspection waiver approved automatically" : "Inspection type saved"); }, onError: err });
  return (
    <div className="space-y-2 rounded-lg border border-[#FDBA74] bg-[#FFF7ED] p-3" data-testid="pir-insp-choose">
      {i.status === "not_recommended" && <p className="flex items-start gap-1 text-[13px] text-red-700" data-testid="pir-not-recommended"><XCircle className="mt-0.5 size-4 shrink-0" />
        <span>Inspection <b>Not Recommended</b> by {i.outcome_by_name}: {i.outcome_reason}. Choose an inspection type below to ask for a re-inspection.</span></p>}
      <p className="text-[13px] font-medium text-[#9A3412]">{i.status === "not_recommended" ? "Re-inspection type" : "Previous policy expired — choose the inspection type"}</p>
      <div className="flex flex-wrap gap-2">
        {opts.data?.options.length === 0 && <span className="text-xs text-muted-foreground" data-testid="pir-insp-no-options">No inspection type is enabled for you — contact Backoffice.</span>}
        {opts.data?.options.map((o) => (
          <Button key={o.method} size="sm" variant="outline" data-testid={`pir-insp-choose-${o.method}`} disabled={choose.isPending} onClick={() => choose.mutate({ method: o.method })}
            className="border-[#FB923C] bg-white text-[#9A3412] transition-colors duration-150 hover:bg-[#FFEDD5]">{o.label}</Button>))}
      </div>
    </div>
  );
}

/** Vendor inspection: Backoffice arranges it and keeps the status + TAT updated; the partner sees both. */
export function VendorInspection({ pir, staff, onChange }: { pir: IssuanceRequest; staff: boolean; onChange: (r: IssuanceRequest) => void }) {
  const i = pir.inspection;
  const [f, setF] = useState<VendorIn>({ vendor_name: i.vendor?.vendor_name ?? "", status_text: "", tat_hours: i.vendor?.tat_hours ?? null });
  const save = useMutation({ mutationFn: (b: VendorIn) => apiPost<IssuanceRequest>(`/issuance/${pir.id}/inspection/vendor`, b), onSuccess: (r) => { onChange(r); setF((x) => ({ ...x, status_text: "" })); toast.success("Vendor inspection updated — partner notified"); }, onError: err });
  const open = i.status === "vendor_pending" || i.status === "vendor_arranged";
  return (
    <div className="space-y-2" data-testid="pir-vendor-inspection">
      <p className="flex items-center gap-1 rounded-lg bg-[#EFF6FF] p-2 text-[13px] text-[#1E40AF]"><Truck className="size-4" /> Vendor inspection — arranged by Backoffice.</p>
      {i.vendor ? <p className="text-[13px]" data-testid="pir-vendor-info"><b>{i.vendor.status_text}</b>{i.vendor.vendor_name && ` · ${i.vendor.vendor_name}`}
        {i.vendor.tat_due && <span className="ml-1 inline-flex items-center gap-1 text-[#B45309]"><Clock className="size-3.5" />TAT {i.vendor.tat_hours}h · due {new Date(i.vendor.tat_due).toLocaleString("en-IN")}</span>}
        {i.vendor.tat_due && i.status === "vendor_arranged" && new Date(i.vendor.tat_due) < new Date() && <span className="ml-2 rounded bg-red-100 px-1.5 text-[11px] font-semibold text-red-700" data-testid="pir-vendor-overdue">TAT overdue</span>}
        <span className="block text-[11px] text-muted-foreground">Updated by {i.vendor.by_name} · {new Date(i.vendor.at ?? "").toLocaleString("en-IN")}</span></p>
        : i.status === "vendor_pending" && <p className="text-[13px] text-amber-700" data-testid="pir-vendor-waiting">Waiting for Backoffice to arrange the vendor.</p>}
      {staff && open && (
        <div className="grid gap-2 rounded-lg border border-dashed border-[#BFD3F2] p-3 sm:grid-cols-4" data-testid="pir-vendor-form">
          <div className="space-y-1"><Label className="text-xs">Vendor</Label><Input data-testid="pir-vendor-name" value={f.vendor_name ?? ""} onChange={(e) => setF({ ...f, vendor_name: e.target.value })} /></div>
          <div className="space-y-1 sm:col-span-2"><Label className="text-xs">Inspection status *</Label><Input data-testid="pir-vendor-status" placeholder="e.g. Surveyor assigned, visit at 4 pm" value={f.status_text} onChange={(e) => setF({ ...f, status_text: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">TAT (hours)</Label><Input data-testid="pir-vendor-tat" type="number" min={0} value={f.tat_hours ?? ""} onChange={(e) => setF({ ...f, tat_hours: e.target.value ? Number(e.target.value) : null })} /></div>
          <div className="flex justify-end sm:col-span-4"><Button size="sm" data-testid="pir-vendor-save" disabled={f.status_text.trim().length < 2 || save.isPending} onClick={() => save.mutate({ ...f, vendor_name: f.vendor_name || null })}>Update status</Button></div>
        </div>)}
    </div>
  );
}

/** Backoffice verdict after the inspection: Recommended / Not Recommended (reason required). */
export function InspectionOutcome({ pir, onChange }: { pir: IssuanceRequest; onChange: (r: IssuanceRequest) => void }) {
  const [why, setWhy] = useState("");
  const save = useMutation({ mutationFn: (b: OutcomeIn) => apiPost<IssuanceRequest>(`/issuance/${pir.id}/inspection/outcome`, b), onSuccess: (r) => { onChange(r); setWhy(""); toast.success(`Inspection ${r.inspection.outcome === "recommended" ? "Recommended" : "Not Recommended"} — partner notified`); }, onError: err });
  return (
    <div className="mt-3 flex flex-wrap items-end gap-2 rounded-lg bg-[#F0FDF4] p-3" data-testid="pir-insp-outcome">
      <div className="min-w-56 flex-1 space-y-1"><Label className="text-xs">Remarks / reason (required for Not Recommended)</Label><Input data-testid="pir-insp-outcome-reason" value={why} onChange={(e) => setWhy(e.target.value)} /></div>
      <Button data-testid="pir-insp-recommended" disabled={save.isPending} onClick={() => save.mutate({ recommended: true, reason: why || null })} className="bg-[#16A34A] text-white hover:bg-[#15803D]"><CheckCircle2 className="size-4" /> Recommended</Button>
      <Button data-testid="pir-insp-not-recommended" variant="outline" disabled={save.isPending || why.trim().length < 3} onClick={() => save.mutate({ recommended: false, reason: why })} className="border-red-500 text-red-700 hover:bg-red-50"><XCircle className="size-4" /> Not Recommended</Button>
    </div>
  );
}

const MODES = ["Cheque", "On-spot", "Cash"] as const;

/** Partner → Backoffice payment once the inspection is Recommended: Cheque copy · On-spot screenshot · Cash (amount, date, received by). */
export function PaymentToBackoffice({ pir, editable, onChange }: { pir: IssuanceRequest; editable: boolean; onChange: (r: IssuanceRequest) => void }) {
  const p = pir.payment;
  const [mode, setMode] = useState<(typeof MODES)[number]>((MODES as readonly string[]).includes(p.mode ?? "") ? (p.mode as (typeof MODES)[number]) : "Cheque");
  const [amount, setAmount] = useState<string>(p.amount ? String(p.amount) : "");
  const [date, setDate] = useState(p.date ?? "");
  const [by, setBy] = useState(p.received_by ?? "");
  const [ref, setRef] = useState(p.reference ?? "");
  const [file, setFile] = useState<File | null>(null);
  const save = useMutation({
    mutationFn: () => { const fd = new FormData(); fd.append("mode", mode); if (amount) fd.append("amount", amount); if (date) fd.append("date", date); if (by) fd.append("received_by", by); if (ref) fd.append("reference", ref); if (file) fd.append("file", file); return apiUpload<IssuanceRequest>(`/issuance/${pir.id}/payment-proof`, fd); },
    onSuccess: (r) => { onChange(r); setFile(null); toast.success("Payment recorded — Backoffice notified"); }, onError: err,
  });
  const need = mode === "Cash" ? !(Number(amount) > 0 && date && by.trim()) : !file;
  return (
    <div className="space-y-2" data-testid="pir-payment">
      <h3 className="flex items-center gap-2 font-semibold"><Banknote className="size-4 text-[#1D4ED8]" /> Payment to Backoffice</h3>
      {p.mode && <div className="rounded-lg bg-[#F0FDF4] p-2 text-[13px] text-green-800" data-testid="pir-payment-recorded">
        <FileCheck2 className="mr-1 inline size-4" /><b>{p.mode}</b>{p.amount ? ` · ₹${Math.round(p.amount).toLocaleString("en-IN")}` : ""}{p.date ? ` · ${p.date}` : ""}{p.received_by ? ` · received by ${p.received_by}` : ""}{p.reference ? ` · ${p.reference}` : ""}
        {p.proof_name && <button type="button" data-testid="pir-payment-proof-view" className="ml-2 font-medium text-[#1D4ED8] underline" onClick={() => apiGetOpen(`/issuance/${pir.id}/payment-proof`, p.proof_name ?? "proof").catch(err)}>View {p.mode === "Cheque" ? "cheque copy" : "screenshot"}</button>}
        {p.recorded_by_name && <span className="block text-[11px] text-green-700/80">Recorded by {p.recorded_by_name} · {new Date(p.recorded_at ?? "").toLocaleString("en-IN")}</span>}</div>}
      {!editable && !p.mode && <p className="text-[12px] text-muted-foreground" data-testid="pir-payment-locked">Payment is recorded once the inspection is Recommended.</p>}
      {editable && <>
        <div className="flex overflow-hidden rounded-md border border-input text-[13px]" role="radiogroup" data-testid="pir-pay-modes">
          {MODES.map((m) => <button key={m} type="button" role="radio" aria-checked={mode === m} data-testid={`pir-pay-mode-${m.toLowerCase()}`} onClick={() => setMode(m)}
            className={cn("flex-1 py-1.5 transition-colors duration-150", mode === m ? "bg-[#1D4ED8] font-semibold text-white" : "bg-white hover:bg-[#F1F5F9]")}>{m}</button>)}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input data-testid="pir-pay-amount" type="number" min={0} placeholder={`Amount${mode === "Cash" ? " *" : ""}`} value={amount} onChange={(e) => setAmount(e.target.value)} />
          {mode === "Cash" ? <>
            <Input data-testid="pir-pay-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            <Input data-testid="pir-pay-received-by" className="sm:col-span-2" placeholder="Received by (name) *" value={by} onChange={(e) => setBy(e.target.value)} />
          </> : <>
            <Input data-testid="pir-pay-ref" placeholder={mode === "Cheque" ? "Cheque no." : "Transaction / UTR no."} value={ref} onChange={(e) => setRef(e.target.value)} />
            <label className="flex cursor-pointer items-center gap-2 rounded-md border border-dashed border-[#BFD3F2] px-3 py-2 text-[13px] text-[#1D4ED8] sm:col-span-2" data-testid="pir-pay-file-label">
              <FileCheck2 className="size-4" />{file ? file.name : mode === "Cheque" ? "Upload cheque copy *" : "Upload on-spot payment screenshot *"}
              <input type="file" hidden accept=".pdf,.jpg,.jpeg,.png,image/*,application/pdf" data-testid="pir-pay-file" onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ""; }} />
            </label>
          </>}
        </div>
        <div className="flex justify-end"><Button size="sm" data-testid="pir-pay-save" disabled={need || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : p.mode ? "Update payment" : "Record payment"}</Button></div>
      </>}
    </div>
  );
}
