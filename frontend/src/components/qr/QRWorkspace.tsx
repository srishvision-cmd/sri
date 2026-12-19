import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Calculator, Check, CheckCircle2, FileUp, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DocViewer } from "@/components/DocViewer";
import { SLOT_LABEL } from "@/components/QuoteDocsPanel";
import { VehicleVerify } from "@/components/qr/VehicleVerify";
import { CalcPanel } from "@/components/qr/CalcPanel";
import { ExternalQuoteForm } from "@/components/qr/ExternalQuoteForm";
import { CompareTable } from "@/components/qr/CompareTable";
import { ApprovalPanel } from "@/components/qr/ApprovalPanel";
import { SharePanel } from "@/components/qr/SharePanel";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { CalcMeta, DocBundle, DocCheckIn, QuoteRequest } from "@/lib/types";

export type WsTab = "details" | "documents" | "quotes" | "approval" | "share";
const TABS: [WsTab, string][] = [["details", "Request Details"], ["documents", "Documents"], ["quotes", "Calculate & Compare Quotes"], ["approval", "Insurer Approval & Inspection"], ["share", "Submit Quotes to Partner"]];

/** Backoffice Quotation Processing workspace — everything happens on the same Quote Request page. */
export function QRWorkspace({ qr, bundle, tab, setTab, viewId, setViewId, onChange }: {
  qr: QuoteRequest; bundle: DocBundle | null; tab: WsTab; setTab: (t: WsTab) => void; viewId: string | null; setViewId: (id: string) => void; onChange: (r: QuoteRequest) => void;
}) {
  const meta = useQuery({ queryKey: ["calc-meta"], queryFn: () => apiGet<CalcMeta>("/calculator/meta") });
  const [method, setMethod] = useState<"internal" | "external">("internal");
  const [picked, setPicked] = useState<string[]>([]);
  const [rejectWhy, setRejectWhy] = useState("");
  const closed = qr.status === "completed" || qr.status === "cancelled";
  const files = bundle?.files ?? [];
  const cur = files.find((f) => f.id === (viewId ?? files[0]?.id));
  const checked = files.filter((f) => qr.doc_checks[f.id]?.status === "verified").length;
  const pendingAppr = qr.quotes.filter((q) => ["submitted_to_insurer", "response_pending", "approval_pending"].includes(q.qstatus)).length;
  const shared = qr.quotes.filter((q) => q.qstatus === "shared" || q.qstatus === "partner_selected").length;
  const check = useMutation({
    mutationFn: ({ fid, b }: { fid: string; b: DocCheckIn }) => apiPost<QuoteRequest>(`/quote-requests/${qr.id}/docs/${fid}/check`, b),
    onSuccess: (r) => { onChange(r); setRejectWhy(""); toast.success("Document status saved"); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const steps: [string, boolean, string][] = [["Documents verified", files.length > 0 && checked === files.length, `${checked}/${files.length}`], ["Vehicle verified", !!qr.vehicle_verified, ""],
    ["Quotations", qr.quotes.length > 0, String(qr.quotes.length)], ["Approvals", pendingAppr === 0 && qr.quotes.some((q) => q.method === "external" || ["approved", "ready_to_share", "shared", "partner_selected"].includes(q.qstatus)), pendingAppr ? `${pendingAppr} pending` : ""], ["Sent to partner", shared > 0, shared ? String(shared) : ""]];
  const go = (m: "internal" | "external") => { setMethod(m); setTab("quotes"); };

  return (
    <div className="space-y-3" data-testid="qr-workspace">
      <section className="nx-card p-4" data-testid="qr-processing-cta">
        <div className="flex flex-wrap items-center gap-3">
          <div className="mr-auto"><h3 className="font-heading text-lg font-semibold text-[#0B1B3F]">Quotation Processing</h3>
            <p className="text-[12px] text-muted-foreground">Compare quotations → Manage approval → Send to Partner</p></div>
          <Button data-testid="qr-cta-calculate" className="h-auto flex-col items-start gap-0 px-4 py-2 text-left" onClick={() => go("internal")}>
            <span className="flex items-center gap-1.5 font-semibold"><Calculator className="size-4" /> Calculate Premium</span><span className="text-[11px] font-normal opacity-80">Use existing GI-MIS calculator</span></Button>
          <Button data-testid="qr-cta-upload" variant="outline" className="h-auto flex-col items-start gap-0 border-[#1D4ED8] px-4 py-2 text-left text-[#1D4ED8]" onClick={() => go("external")}>
            <span className="flex items-center gap-1.5 font-semibold"><FileUp className="size-4" /> Upload Insurer Quote</span><span className="text-[11px] font-normal opacity-80">Upload received insurer PDF</span></Button>
        </div>
        <ol className="mt-3 flex flex-wrap gap-2" data-testid="qr-steps">
          {steps.map(([l, ok, extra], i) => (
            <li key={l} className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px]", ok ? "border-green-300 bg-green-50 text-green-800" : "border-border bg-white text-muted-foreground")} data-testid={`qr-step-${i}`}>
              {ok ? <Check className="size-3" /> : <span className="font-semibold">{i + 1}</span>} {l}{extra ? ` · ${extra}` : ""}</li>
          ))}
        </ol>
      </section>

      <section className="nx-card overflow-hidden">
        <div className="flex overflow-x-auto border-b border-border" role="tablist" data-testid="qr-ws-tabs">
          {TABS.map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} data-testid={`qr-ws-tab-${k}`} onClick={() => setTab(k)}
              className={cn("relative whitespace-nowrap px-4 py-2.5 text-[13px] transition-colors duration-150", tab === k ? "font-semibold text-[#1D4ED8]" : "text-[#475569] hover:bg-[#F8FAFC]")}>
              {l}{tab === k && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-[#1D4ED8]" />}</button>
          ))}
        </div>
        <div className="p-4">
          {tab === "details" && <VehicleVerify key={qr.vehicle_verified_at ?? "new"} qr={qr} bundle={bundle} meta={meta.data} onChange={onChange} />}

          {tab === "documents" && (
            <div className="space-y-2">
              {cur && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[#F8FAFC] px-3 py-2 text-[12px]" data-testid="qr-doc-check-bar">
                  <span className="rounded bg-[#EFF6FF] px-1.5 font-semibold text-[#1D4ED8]">{SLOT_LABEL[cur.slot]}</span>
                  {qr.doc_checks[cur.id] ? <span className={qr.doc_checks[cur.id].status === "verified" ? "text-green-700" : "text-red-700"} data-testid="qr-doc-check-status">
                    {qr.doc_checks[cur.id].status === "verified" ? "Verified" : "Rejected"} by {qr.doc_checks[cur.id].by_name}{qr.doc_checks[cur.id].remarks ? ` — ${qr.doc_checks[cur.id].remarks}` : ""}</span>
                    : <span className="text-muted-foreground" data-testid="qr-doc-check-status">Not verified</span>}
                  <Input data-testid="qr-doc-reject-reason" className="ml-auto h-7 w-52 text-[12px]" placeholder="Reason (to reject)" value={rejectWhy} onChange={(e) => setRejectWhy(e.target.value)} />
                  <Button size="sm" variant="outline" className="h-7 text-red-600" data-testid="qr-doc-reject" disabled={!rejectWhy.trim() || check.isPending} onClick={() => check.mutate({ fid: cur.id, b: { status: "rejected", remarks: rejectWhy } })}><XCircle className="size-3.5" /> Reject</Button>
                  <Button size="sm" className="h-7 bg-[#16A34A] text-white hover:bg-[#15803D]" data-testid="qr-doc-verify" disabled={check.isPending} onClick={() => check.mutate({ fid: cur.id, b: { status: "verified" } })}><CheckCircle2 className="size-3.5" /> Verify</Button>
                </div>
              )}
              {!!qr.missing_docs.length && <p className="text-[12px] text-amber-800" data-testid="qr-ws-missing-docs"><b>Missing (optional for this product):</b> {qr.missing_docs.join(", ")}</p>}
              <DocViewer bundle={bundle} fileId={cur?.id ?? null} onPick={setViewId} />
            </div>
          )}

          {tab === "quotes" && (
            <div className="space-y-4">
              <div className="inline-flex overflow-hidden rounded-lg border border-input text-[13px]" data-testid="qr-method-toggle">
                {([["internal", "A · Internal calculation"], ["external", "B · External insurer quotation"]] as const).map(([m, l]) => (
                  <button key={m} type="button" data-testid={`qr-method-${m}`} onClick={() => setMethod(m)} className={cn("px-3 py-1.5 transition-colors duration-150", method === m ? "bg-[#1D4ED8] font-semibold text-white" : "bg-white hover:bg-[#F1F5F9]")}>{l}</button>
                ))}
              </div>
              {closed ? <p className="text-sm text-muted-foreground">This request is {qr.status} — no new quotations can be added.</p>
                : method === "internal" ? <CalcPanel qr={qr} meta={meta.data} onChange={onChange} onGoDetails={() => setTab("details")} />
                : <ExternalQuoteForm qr={qr} insurers={(meta.data?.insurers ?? []).map((i) => i.name)} onChange={onChange} />}
              <div><h4 className="mb-1 font-semibold text-[#0F2747]">Premium comparison</h4>
                <CompareTable qr={qr} staff closed={closed} picked={picked} setPicked={setPicked} onChange={onChange} />
                {picked.length > 0 && <div className="mt-2 flex justify-end"><Button size="sm" data-testid="qr-compare-to-share" onClick={() => setTab("share")}>Continue to share {picked.length} quotation(s)</Button></div>}</div>
            </div>
          )}

          {tab === "approval" && <ApprovalPanel qr={qr} onChange={onChange} />}
          {tab === "share" && <SharePanel qr={qr} closed={closed} picked={picked} setPicked={setPicked} onChange={onChange} />}
        </div>
      </section>
    </div>
  );
}
