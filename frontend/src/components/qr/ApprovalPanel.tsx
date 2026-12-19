import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Eye, FileUp, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiGetOpen, apiPost, apiPut, apiUpload } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { INSP_MODE, INSP_REASON, INSP_STATUS, METHOD_LABEL, QBadge, inr } from "@/components/qr/qrMeta";
import type { QInspMode, InspReason, QInspStatus, InspectionIn, InsurerQuoteFile, QStatusIn, QuoteRequest } from "@/lib/types";

const ACTIONS: [QStatusIn["status"], string][] = [["submitted_to_insurer", "Submitted to Insurer"], ["response_pending", "Insurer Response Pending"], ["approval_pending", "Approval Pending"],
  ["approved", "Approved"], ["rejected", "Rejected"], ["ready_to_share", "Ready to Share"]];
const LOCKED = ["shared", "partner_selected", "expired"];

function QuoteApproval({ qr, q, onChange }: { qr: QuoteRequest; q: InsurerQuoteFile; onChange: (r: QuoteRequest) => void }) {
  const [st, setSt] = useState<QStatusIn["status"] | "">("");
  const [why, setWhy] = useState("");
  const i = q.inspection;
  const [ins, setIns] = useState<InspectionIn>({ required: i.required, reasons: i.reasons, other_reason: i.other_reason, mode: i.mode, status: i.status, remarks: i.remarks });
  const err = (e: unknown) => toast.error(errorMessage(e));
  const status = useMutation({ mutationFn: (b: QStatusIn) => apiPost<QuoteRequest>(`/quote-requests/${qr.id}/quotes/${q.id}/status`, b), onSuccess: (r) => { onChange(r); setSt(""); setWhy(""); toast.success("Status updated"); }, onError: err });
  const insp = useMutation({ mutationFn: (b: InspectionIn) => apiPut<QuoteRequest>(`/quote-requests/${qr.id}/quotes/${q.id}/inspection`, b), onSuccess: (r) => { onChange(r); toast.success("Inspection saved"); }, onError: err });
  const ev = useMutation({ mutationFn: (f: File) => { const fd = new FormData(); fd.append("file", f); return apiUpload<QuoteRequest>(`/quote-requests/${qr.id}/quotes/${q.id}/inspection/evidence`, fd); }, onSuccess: (r) => { onChange(r); toast.success("Evidence uploaded"); }, onError: err });
  const locked = LOCKED.includes(q.qstatus);
  const opts = ACTIONS.filter(([s]) => s !== "ready_to_share" || q.method === "external" || q.qstatus === "approved");
  const hrs = q.approval_requested_at ? Math.floor((Date.now() - new Date(q.approval_requested_at).getTime()) / 3.6e6) : null;

  return (
    <div className="rounded-xl border border-border bg-white p-3" data-testid={`qr-approval-card-${q.id}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <b className="text-sm">{q.insurer}</b>
        <span className="text-[11px] text-muted-foreground">{METHOD_LABEL[q.method]} · {inr(q.total_premium)}</span>
        <QBadge s={q.qstatus} testId={`qr-approval-status-${q.id}`} />
        {hrs != null && ["submitted_to_insurer", "response_pending", "approval_pending"].includes(q.qstatus) && <span className="text-[11px] text-amber-700">waiting {hrs} h · hourly reminder on</span>}
      </div>
      {q.method === "internal" && !["approved", "ready_to_share", "shared", "partner_selected"].includes(q.qstatus) && <p className="mb-2 text-[11px] text-violet-800">Internal calculation — needs insurer approval before it can be shared.</p>}
      {!locked && (
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <div className="space-y-0.5"><Label className="text-[11px]">Update approval status</Label>
            <select data-testid={`qr-approval-select-${q.id}`} className="h-8 rounded-md border border-input bg-white px-2 text-[13px]" value={st} onChange={(e) => setSt(e.target.value as QStatusIn["status"])}>
              <option value="">Select…</option>{opts.map(([s, l]) => <option key={s} value={s}>{l}</option>)}</select></div>
          <Input data-testid={`qr-approval-remarks-${q.id}`} className="h-8 min-w-40 flex-1 text-[13px]" placeholder={st === "rejected" ? "Rejection reason *" : "Remarks / insurer reference"} value={why} onChange={(e) => setWhy(e.target.value)} />
          <Button size="sm" data-testid={`qr-approval-update-${q.id}`} disabled={!st || status.isPending} onClick={() => st && status.mutate({ status: st, remarks: why.trim() || null })}>Update</Button>
        </div>
      )}
      <div className="rounded-lg bg-[#F8FAFC] p-2">
        <div className="mb-1 flex items-center gap-2"><ShieldCheck className="size-4 text-[#1D4ED8]" /><b className="text-[13px]">Inspection</b>
          <label className="ml-auto flex items-center gap-1.5 text-[12px]"><Checkbox data-testid={`qr-insp-required-${q.id}`} checked={ins.required} onCheckedChange={(c) => setIns((p) => ({ ...p, required: !!c, status: c ? (p.status === "not_required" ? "pending" : p.status) : "not_required" }))} /> Inspection required</label></div>
        {ins.required && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-x-3 gap-y-1">{(Object.keys(INSP_REASON) as InspReason[]).map((r) => (
              <label key={r} className="flex items-center gap-1 text-[12px]"><Checkbox data-testid={`qr-insp-reason-${q.id}-${r}`} checked={ins.reasons.includes(r)} onCheckedChange={(c) => setIns((p) => ({ ...p, reasons: c ? [...p.reasons, r] : p.reasons.filter((x) => x !== r) }))} /> {INSP_REASON[r]}</label>
            ))}</div>
            {ins.reasons.includes("other") && <Input data-testid={`qr-insp-other-${q.id}`} className="h-8 text-[13px]" placeholder="Other reason *" value={ins.other_reason ?? ""} onChange={(e) => setIns((p) => ({ ...p, other_reason: e.target.value }))} />}
            <div className="grid gap-2 sm:grid-cols-3">
              <select data-testid={`qr-insp-mode-${q.id}`} className="h-8 rounded-md border border-input bg-white px-2 text-[13px]" value={ins.mode ?? ""} onChange={(e) => setIns((p) => ({ ...p, mode: (e.target.value || null) as QInspMode | null }))}>
                <option value="">Inspection mode…</option>{(Object.keys(INSP_MODE) as QInspMode[]).map((m) => <option key={m} value={m}>{INSP_MODE[m]}</option>)}</select>
              <select data-testid={`qr-insp-status-${q.id}`} className="h-8 rounded-md border border-input bg-white px-2 text-[13px]" value={ins.status} onChange={(e) => setIns((p) => ({ ...p, status: e.target.value as QInspStatus }))}>
                {(Object.keys(INSP_STATUS) as QInspStatus[]).filter((s) => s !== "not_required").map((s) => <option key={s} value={s}>{INSP_STATUS[s]}</option>)}</select>
              <Input data-testid={`qr-insp-remarks-${q.id}`} className="h-8 text-[13px]" placeholder={ins.status === "not_recommended" ? "Reason *" : "Remarks"} value={ins.remarks ?? ""} onChange={(e) => setIns((p) => ({ ...p, remarks: e.target.value }))} />
            </div>
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {i.evidence.map((e) => <button key={e.id} type="button" className="inline-flex items-center gap-1 rounded border border-border bg-white px-1.5 py-0.5 text-[11px] text-[#1D4ED8]" data-testid={`qr-insp-evidence-${e.id}`}
            onClick={() => apiGetOpen(`/quote-requests/${qr.id}/quotes/${q.id}/inspection/evidence/${e.id}`, e.file_name).catch(err)}><Eye className="size-3" />{e.file_name}</button>)}
          {ins.required && <label className={cn("inline-flex cursor-pointer items-center gap-1 rounded border border-dashed border-[#BFD3F2] bg-white px-2 py-0.5 text-[11px] text-[#1D4ED8]", ev.isPending && "opacity-50")} data-testid={`qr-insp-evidence-label-${q.id}`}>
            <FileUp className="size-3" /> {ev.isPending ? "Uploading…" : "Upload evidence"}<input type="file" hidden accept=".pdf,image/*" data-testid={`qr-insp-evidence-input-${q.id}`} onChange={(e) => { const f = e.target.files?.[0]; if (f) ev.mutate(f); e.target.value = ""; }} /></label>}
          {i.updated_by_name && <span className="text-[10px] text-muted-foreground">Updated by {i.updated_by_name} · {new Date(i.updated_at ?? "").toLocaleString("en-IN")}</span>}
          <Button size="sm" variant="outline" className="ml-auto h-7 text-xs" data-testid={`qr-insp-save-${q.id}`} disabled={insp.isPending || locked} onClick={() => insp.mutate(ins)}>Save inspection</Button>
        </div>
      </div>
    </div>
  );
}

export function ApprovalPanel({ qr, onChange }: { qr: QuoteRequest; onChange: (r: QuoteRequest) => void }) {
  if (!qr.quotes.length) return <p className="py-6 text-center text-sm text-muted-foreground" data-testid="qr-approval-empty">No quotations yet — calculate or upload one first.</p>;
  return <div className="space-y-3" data-testid="qr-approval-panel">{qr.quotes.map((q) => <QuoteApproval key={`${q.id}-${q.inspection.updated_at ?? ""}`} qr={qr} q={q} onChange={onChange} />)}</div>;
}
