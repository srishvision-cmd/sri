import { useState } from "react";
import { Link, useOutletContext, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ArrowLeft, CheckCircle2, Download, Eye, Lock, MessageSquare, ScanText, Trash2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiGet, apiPost, apiDelete } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { QR_STATUS } from "@/pages/QuoteRequests";
import { QuoteCompare } from "@/components/QuoteCompare";
import { ConfirmQuoteDialog } from "@/components/ConfirmQuoteDialog";
import { SLOT_LABEL } from "@/components/QuoteDocsPanel";
import { QRDocsRequest } from "@/components/QRDocsRequest";
import { DocViewer } from "@/components/DocViewer";
import { QRWorkspace, type WsTab } from "@/components/qr/QRWorkspace";
import { openQuoteDoc } from "@/components/qr/CompareTable";
import { QBadge } from "@/components/qr/qrMeta";
import { TrackLinkCard } from "@/components/qr/TrackLinkCard";
import type { DocBundle, IssuanceRow, QRMessageIn, QRSelectIn, QRStatusIn, QuoteRequest, User } from "@/lib/types";

const inr = (n: number | null | undefined) => (n == null ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);

export default function QuoteRequestDetail() {
  const { id = "" } = useParams();
  const me = useOutletContext<User>();
  const [view, setView] = useState<"compare" | "table">("compare");
  const qc = useQueryClient();
  const qr = useQuery({ queryKey: ["quote-request", id], queryFn: () => apiGet<QuoteRequest>(`/quote-requests/${id}`), refetchInterval: 20_000 });  // new insurer quotes appear without a reload
  const d = qr.data;
  const pir = useQuery({ queryKey: ["qr-pir", id, d?.status], queryFn: () => apiGet<IssuanceRow | null>(`/issuance/by-quote-request/${id}`), enabled: !!d?.selected_quote_id });
  const docs = useQuery({ queryKey: ["quote-docs", d?.bundle_id], queryFn: () => apiGet<DocBundle>(`/quote-docs/${d?.bundle_id}`), enabled: !!d?.bundle_id });
  const done = (r: QuoteRequest) => { qc.setQueryData(["quote-request", id], r); qc.invalidateQueries({ queryKey: ["quote-requests"] }); qc.invalidateQueries({ queryKey: ["notifications"] }); };
  const [msg, setMsg] = useState("");
  const [cancelWhy, setCancelWhy] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [viewId, setViewId] = useState<string | null>(null);
  const [tab, setTab] = useState<WsTab>("details");
  const [msgTab, setMsgTab] = useState<"partner" | "internal">("partner");
  const staff = me.role === "admin" || me.role === "backoffice";
  const post = useMutation({ mutationFn: (b: QRMessageIn) => apiPost<QuoteRequest>(`/quote-requests/${id}/messages`, b), onSuccess: (r) => { done(r); setMsg(""); }, onError: (e) => toast.error(errorMessage(e)) });
  const cancel = useMutation({ mutationFn: (b: QRStatusIn) => apiPost<QuoteRequest>(`/quote-requests/${id}/cancel`, b), onSuccess: (r) => { done(r); toast.success("Request cancelled"); }, onError: (e) => toast.error(errorMessage(e)) });
  const select = useMutation({ mutationFn: (b: QRSelectIn) => apiPost<QuoteRequest>(`/quote-requests/${id}/select`, b), onSuccess: (r) => { done(r); toast.success("Preferred quotation selected — Backoffice notified"); }, onError: (e) => toast.error(errorMessage(e)) });
  const remove = useMutation({ mutationFn: (qid: string) => apiDelete<QuoteRequest>(`/quote-requests/${id}/quotes/${qid}`), onSuccess: done, onError: (e) => toast.error(errorMessage(e)) });
  if (qr.isLoading) return <p className="py-10 text-center text-muted-foreground">Loading…</p>;
  if (!d) return <p className="py-10 text-center text-red-600">{errorMessage(qr.error)}</p>;
  const closed = d.status === "completed" || d.status === "cancelled";
  const v = (d.vehicle_verified ?? d.vehicle) as Record<string, string | number | boolean | null>;
  const pendingAppr = d.quotes.filter((q) => ["submitted_to_insurer", "response_pending", "approval_pending"].includes(q.qstatus));
  const shownMsgs = d.messages.filter((m) => (msgTab === "internal") === (m.kind === "internal"));
  const isRequester = me.role === "agent" || me.id === d.created_by_id || me.role === "admin";
  const vrows: [string, unknown][] = [["Product", v.product_code ?? v.product_type], ["Vehicle type", v.vehicle_status], ["Reg. No. / RTO", v.reg_no || v.rto_code], ["Registration date", v.registration_date],
    ["Mfg year", v.manufacture_year], ["Engine / Chassis", [v.engine_no, v.chassis_no].filter(Boolean).join(" / ")], ["Make / Model", [v.make, v.model, v.variant].filter(Boolean).join(" ")], ["Fuel", v.fuel], ["CC / Seats / GVW", [v.cc, v.seating, v.gvw].filter(Boolean).join(" / ")],
    ["Policy type", v.policy_type], ["Previous NCB", v.previous_ncb != null ? `${v.previous_ncb}%` : null], ["Claim last year", v.claim_last_year ? "Yes" : "No"], ["Previous expiry", v.previous_policy_expiry]];

  return (
    <div className="space-y-4" data-testid="qr-detail-page">
      <Link to="/quote-requests" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline"><ArrowLeft className="size-3" /> Quote Requests</Link>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-heading text-2xl font-bold text-[#0F2747]" data-testid="qr-number">{d.number}</h2>
        <span data-testid="qr-status" className={cn("rounded px-2 py-0.5 text-xs font-semibold", QR_STATUS[d.status].cls)}>{QR_STATUS[d.status].label}</span>
        <span className={cn("rounded px-2 py-0.5 text-xs font-semibold", d.priority === "High" ? "bg-[#FEE2E2] text-[#B91C1C]" : "bg-[#F1F5F9] text-[#475569]")}>{d.priority} priority</span>
        <span className="text-xs text-muted-foreground">Partner {d.agent_name} · raised by {d.created_by_name} · {new Date(d.created_at).toLocaleString("en-IN")}{d.assigned_to_name ? ` · Backoffice: ${d.assigned_to_name}` : ""}</span>
      </div>

      {!!d.duplicate_of?.length && <p className="flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] text-amber-900" data-testid="qr-duplicate-banner">
        <AlertTriangle className="size-4" /> Possible duplicate — open request(s) {d.duplicate_of.join(", ")} already existed for this Reg. No. when this one was sent.</p>}

      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)_340px]" data-testid="qr-three-panel">
        <div className="space-y-4" data-testid="qr-panel-left">
          <section className="rounded-xl border border-border bg-white p-4" data-testid="qr-details">
            <h3 className="mb-2 font-semibold">Customer & vehicle</h3>
            <p className="mb-1 text-sm"><b>{d.customer.name}</b> · {d.customer.customer_type}{d.customer.mobile ? ` · ${d.customer.mobile}` : ""}{d.customer.email ? ` · ${d.customer.email}` : ""}</p>
            <p className="mb-2 text-[12px] text-muted-foreground" data-testid="qr-partner-line">Partner: <b className="text-[#334155]">{d.agent_name ?? "—"}</b>{d.branch ? ` · ${d.branch}` : ""}</p>
            <p className="mb-2" data-testid="qr-left-vehicle-state">{d.vehicle_verified ? <span className="rounded bg-green-100 px-1.5 py-0.5 text-[10px] font-semibold text-green-800">Vehicle data verified · {d.vehicle_verified_by_name}</span>
              : <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">Vehicle data as submitted (not verified)</span>}</p>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[13px]">
              {vrows.filter(([, x]) => x !== null && x !== undefined && x !== "").map(([k, x]) => <div key={k}><dt className="text-[11px] text-muted-foreground">{k}</dt><dd className="font-medium">{String(x)}</dd></div>)}
            </dl>
            <div className="mt-2 grid gap-2 text-[13px]">
              <div><span className="text-[11px] text-muted-foreground">Preferred companies</span><div>{d.preferred_insurers.join(", ") || "Any"}</div></div>
              <div><span className="text-[11px] text-muted-foreground">Add-ons needed</span><div>{d.addons.join(", ") || "—"}</div></div>
            </div>
            {d.remarks && <p className="mt-2 rounded bg-[#F8FAFC] p-2 text-[13px]"><span className="text-[11px] text-muted-foreground">Remarks: </span>{d.remarks}</p>}
            {!!d.missing_docs?.length && <p className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-[12px] text-amber-800" data-testid="qr-missing-docs"><b>Not uploaded (optional for this product):</b> {d.missing_docs.join(", ")}</p>}
          </section>

          {d.bundle_id && (
            <section className="rounded-xl border border-border bg-white p-4" data-testid="qr-documents">
              <h3 className="mb-2 flex items-center gap-2 font-semibold"><ScanText className="size-4 text-[#1D4ED8]" /> Uploaded documents ({docs.data?.files.length ?? 0})</h3>
              <ul className="mb-2 space-y-1 text-[13px]">
                {docs.data?.files.map((f) => {
                  const on = (viewId ?? docs.data?.files[0]?.id) === f.id;
                  return (
                    <li key={f.id} className={cn("flex items-start gap-2 rounded-lg border px-2 py-1.5 transition-colors duration-150", on ? "border-[#93C5FD] bg-[#EFF6FF]" : "border-transparent hover:bg-[#F8FAFC]")}>
                      <button type="button" className="min-w-0 flex-1 text-left" data-testid={`qr-doc-view-${f.id}`} onClick={() => { setViewId(f.id); if (staff) setTab("documents"); }}>
                        <span className="rounded bg-[#EFF6FF] px-1.5 text-[10px] font-semibold text-[#1D4ED8]">{SLOT_LABEL[f.slot]}</span>
                        {staff && <span data-testid={`qr-doc-check-${f.id}`} className={cn("ml-1 rounded px-1.5 text-[10px] font-semibold", d.doc_checks[f.id]?.status === "verified" ? "bg-green-100 text-green-800" : d.doc_checks[f.id]?.status === "rejected" ? "bg-[#FEE2E2] text-red-700" : "bg-[#F1F5F9] text-[#475569]")}>
                          {d.doc_checks[f.id]?.status === "verified" ? "Verified" : d.doc_checks[f.id]?.status === "rejected" ? "Rejected" : "Not verified"}</span>}
                        <span className="block truncate" data-testid={`qr-doc-name-${f.id}`} title={f.file_name}>{f.file_name}</span>
                        <span className="block text-[11px] text-muted-foreground">{new Date(f.uploaded_at).toLocaleString("en-IN")} · {f.uploaded_by_name ?? "—"}</span>
                      </button>
                      <Eye className={cn("mt-1 size-4 shrink-0", on ? "text-[#1D4ED8]" : "text-muted-foreground")} />
                      <a className="mt-1 text-[#1D4ED8]" aria-label="Download" data-testid={`qr-doc-download-${f.id}`} href={`/api/quote-docs/${docs.data?.id}/files/${f.id}/content?download=true`}><Download className="size-4" /></a>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <QRDocsRequest qr={d} bundle={docs.data ?? null} staff={staff} closed={closed} onChange={done} />
        </div>

        <div className="min-w-0 space-y-4" data-testid="qr-panel-center">
          {staff && <QRWorkspace qr={d} bundle={docs.data ?? null} tab={tab} setTab={setTab} viewId={viewId} setViewId={setViewId} onChange={done} />}
          {!staff && d.bundle_id && <DocViewer bundle={docs.data ?? null} fileId={viewId ?? docs.data?.files[0]?.id ?? null} onPick={setViewId} />}

          {(!staff || me.role === "admin") && <section className="rounded-xl border border-border bg-white p-4" data-testid="qr-quotes">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h3 className="font-semibold">Insurer quotations ({d.quotes.length})</h3>
              {d.quotes.length > 0 && <div className="ml-auto flex overflow-hidden rounded-md border border-input text-[12px]" data-testid="qr-view-toggle">
                {(["compare", "table"] as const).map((m) => <button key={m} type="button" data-testid={`qr-view-${m}`} onClick={() => setView(m)}
                  className={cn("px-3 py-1 transition-colors duration-150", view === m ? "bg-[#1D4ED8] font-semibold text-white" : "bg-white hover:bg-[#F1F5F9]")}>{m === "compare" ? "Side by side" : "Table"}</button>)}
              </div>}
            </div>
            {d.quotes.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">No quotations uploaded yet.</p> : view === "compare" ? (
              <QuoteCompare quotes={d.quotes} selectedId={d.selected_quote_id} canSelect={isRequester && d.status !== "cancelled"} pending={select.isPending}
                onSelect={(qid) => select.mutate({ quote_id: qid })} onView={(q) => openQuoteDoc(d, q)} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]" data-testid="qr-quotes-table">
                  <thead className="bg-[#F8FAFC] text-left text-[11px] text-muted-foreground"><tr>{["", "Insurance Company", "IDV", "OD", "TP", "Add-on", "GST", "Total", "Covers", ""].map((h, i) => <th key={i} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
                  <tbody>
                    {[...d.quotes].sort((a, b) => a.total_premium - b.total_premium).map((q, i) => (
                      <tr key={q.id} className={cn("border-t border-border/60", d.selected_quote_id === q.id && "bg-green-50")} data-testid={`qr-quote-${q.id}`}>
                        <td className="px-2 py-1.5">{d.selected_quote_id === q.id ? <CheckCircle2 className="size-4 text-green-600" /> : i === 0 ? <span className="rounded bg-green-100 px-1 text-[10px] font-semibold text-green-700">Lowest</span> : null}</td>
                        <td className="px-2 py-1.5 font-medium">{q.insurer} <QBadge s={q.qstatus} />{q.valid_until && <div className="text-[10px] text-muted-foreground">valid until {q.valid_until}</div>}</td>
                        <td className="px-2 py-1.5 font-mono">{inr(q.idv)}</td><td className="px-2 py-1.5 font-mono">{inr(q.od_premium)}</td><td className="px-2 py-1.5 font-mono">{inr(q.tp_premium)}</td>
                        <td className="px-2 py-1.5 font-mono">{inr(q.addon_premium)}</td><td className="px-2 py-1.5 font-mono">{inr(q.gst)}</td>
                        <td className="px-2 py-1.5 font-mono font-bold">{inr(q.total_premium)}</td>
                        <td className="px-2 py-1.5 text-[11px]">{q.covers.join(", ") || "—"}</td>
                        <td className="whitespace-nowrap px-2 py-1.5">
                          {(q.has_file || q.calc_id) && <button type="button" className="mr-2 text-[#1D4ED8]" aria-label="View PDF" data-testid={`qr-quote-file-${q.id}`} onClick={() => openQuoteDoc(d, q)}><Eye className="inline size-4" /></button>}
                          {staff && !closed && <button type="button" className="text-red-600" aria-label="Remove" data-testid={`qr-quote-remove-${q.id}`} onClick={() => remove.mutate(q.id)}><Trash2 className="inline size-4" /></button>}
                          {isRequester && d.status !== "cancelled" && d.selected_quote_id !== q.id && <Button size="sm" className="h-7 bg-[#16A34A] text-white hover:bg-[#15803D]" data-testid={`qr-select-${q.id}`} disabled={select.isPending} onClick={() => select.mutate({ quote_id: q.id })}>Select</Button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {d.selected_quote_id && (() => { const sq = d.quotes.find((x) => x.id === d.selected_quote_id); return (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <p className="text-[12px] text-green-700" data-testid="qr-selected-note">Selected by {d.selected_by_name} on {new Date(d.selected_at ?? "").toLocaleString("en-IN")}.</p>
                {isRequester && sq && <Button size="sm" data-testid="qr-confirm-quote" className="ml-auto bg-[#16A34A] text-white hover:bg-[#15803D]" onClick={() => setConfirmOpen(true)}><CheckCircle2 className="size-4" /> Confirm Selected Quote & Initiate Policy Issuance</Button>}
                {sq && <ConfirmQuoteDialog open={confirmOpen} onOpenChange={setConfirmOpen} body={{ source: "qr", quote_request_id: d.id, quote_id: sq.id }}
                  s={{ customer: d.customer.name, mobile: d.customer.mobile, email: d.customer.email, reg: String(v.reg_no ?? v.rto_code ?? ""), insurer: sq.insurer, policyType: sq.policy_type ?? String(v.policy_type ?? ""), idv: sq.idv, total: sq.total_premium, covers: sq.covers, validUntil: sq.valid_until }} />}
              </div>); })()}

          </section>}
        </div>

        <div className="space-y-4 lg:col-span-2 xl:col-span-1" data-testid="qr-panel-right">
          <section className="rounded-xl border border-border bg-white p-4" data-testid="qr-status-card">
            <div className="flex items-center justify-between text-[13px]"><span className="text-muted-foreground">Request status</span><span data-testid="qr-status-card-status" className={cn("rounded px-2 py-0.5 text-xs font-semibold", QR_STATUS[d.status].cls)}>{QR_STATUS[d.status].label}</span></div>
            <div className="mt-1.5 flex items-center justify-between text-[13px]"><span className="text-muted-foreground">Assigned Backoffice</span><b data-testid="qr-status-card-assigned">{d.assigned_to_name ?? "Unassigned"}</b></div>
            <div className="mt-1.5 flex items-center justify-between text-[13px]"><span className="text-muted-foreground">Quotations</span><b>{d.quotes.length}{d.selected_quote_id ? " · partner selected" : ""}</b></div>
            {pir.data && (
              <Link to={`/issuance/${pir.data.id}`} data-testid="qr-pir-link" className="mt-3 flex items-center gap-2 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3 py-2 text-[13px] transition-colors duration-150 hover:bg-[#DCFCE7]">
                <Lock className="size-4 shrink-0 text-[#15803D]" />
                <span className="min-w-0 flex-1"><b className="block text-[#14532D]">Locked quotation · {pir.data.number}</b>
                  <span className="block truncate text-[12px] text-[#166534]">{pir.data.insurer} · ₹{pir.data.total_premium.toLocaleString("en-IN")} · {pir.data.status.replace(/_/g, " ")}</span></span>
                <span className="text-[12px] font-semibold text-[#15803D]">Open →</span>
              </Link>
            )}
          </section>

          <TrackLinkCard qr={d} onChange={() => qc.invalidateQueries({ queryKey: ["quote-request", id] })} />

          {staff && (
            <section className="rounded-xl border border-border bg-white p-4" data-testid="qr-reminders">
              <h3 className="mb-1 font-semibold">Approval reminders</h3>
              {pendingAppr.length === 0 ? <p className="text-[12px] text-muted-foreground">No insurer approval pending.</p> : (
                <ul className="space-y-1 text-[12px]">{pendingAppr.map((q) => (
                  <li key={q.id} className="flex items-center gap-2" data-testid={`qr-reminder-${q.id}`}><b>{q.insurer}</b><QBadge s={q.qstatus} />
                    <span className="ml-auto text-amber-700">{q.approval_requested_at ? `${Math.floor((Date.now() - new Date(q.approval_requested_at).getTime()) / 3.6e6)} h` : ""}</span></li>
                ))}</ul>
              )}
              <p className="mt-1.5 text-[11px] text-muted-foreground">Hourly bell reminder to the assigned Backoffice user while work is pending; Admins are reminded of pending insurer approvals.</p>
            </section>
          )}

          <section className="rounded-xl border border-border bg-white p-4" data-testid="qr-messages">
            <div className="mb-2 flex items-center gap-2"><h3 className="flex items-center gap-2 font-semibold"><MessageSquare className="size-4" /> Messages</h3>
              {staff && <div className="ml-auto flex overflow-hidden rounded-md border border-input text-[11px]" data-testid="qr-msg-tabs">
                {([["partner", "Partner messages"], ["internal", "Internal notes"]] as const).map(([k, l]) => <button key={k} type="button" data-testid={`qr-msg-tab-${k}`} onClick={() => setMsgTab(k)}
                  className={cn("px-2 py-1 transition-colors duration-150", msgTab === k ? "bg-[#1D4ED8] font-semibold text-white" : "bg-white hover:bg-[#F1F5F9]")}>{l}</button>)}</div>}</div>
            <ul className="mb-2 max-h-72 space-y-2 overflow-y-auto">
              {shownMsgs.length === 0 && <li className="text-sm text-muted-foreground">{msgTab === "internal" ? "No internal notes." : "No messages."}</li>}
              {shownMsgs.map((m) => (
                <li key={m.id} className={cn("rounded-lg px-2 py-1.5 text-[13px]", m.kind === "query" ? "bg-amber-50" : m.kind === "internal" ? "bg-violet-50" : m.role === "agent" ? "bg-blue-50" : "bg-slate-50")} data-testid={`qr-message-${m.id}`}>
                  <div className="text-[11px] text-muted-foreground">{m.by_name} · {m.kind === "query" ? "needs information" : m.kind} · {new Date(m.at).toLocaleString("en-IN")}</div>{m.text}
                </li>
              ))}
            </ul>
            {d.status !== "cancelled" && (
              <div className="space-y-2">
                <Textarea data-testid="qr-message-text" rows={2} placeholder={msgTab === "internal" ? "Internal note — Backoffice / Admin only" : staff ? "Ask the partner / add a note" : "Reply to Backoffice"} value={msg} onChange={(e) => setMsg(e.target.value)} />
                {staff && msgTab === "internal" ? <div className="flex justify-end"><Button size="sm" data-testid="qr-add-internal-note" disabled={!msg.trim() || post.isPending} onClick={() => post.mutate({ kind: "internal", text: msg })}>Add internal note</Button></div> :
                <div className="flex flex-wrap justify-end gap-2">
                  {staff && !closed && <Button size="sm" variant="outline" data-testid="qr-ask-partner" disabled={!msg.trim() || post.isPending} onClick={() => post.mutate({ kind: "query", text: msg })}>Ask partner for information</Button>}
                  <Button size="sm" data-testid="qr-send-message" disabled={!msg.trim() || post.isPending} onClick={() => post.mutate({ kind: staff ? "note" : "reply", text: msg })}>{staff ? "Add note" : "Send reply"}</Button>
                </div>}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-border bg-white p-4" data-testid="qr-timeline">
            <h3 className="mb-2 font-semibold">Activity timeline</h3>
            <ol className="relative space-y-3 border-l border-[#CBD5E1] pl-4">
              {d.timeline.map((t, i) => (
                <li key={i} className="text-[13px]" data-testid={`qr-timeline-${i}`}>
                  <span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full bg-[#1D4ED8]" />
                  <div className="font-medium">{t.event}{t.to_status && <span className="ml-1 text-[11px] text-muted-foreground">→ {QR_STATUS[t.to_status as keyof typeof QR_STATUS]?.label ?? t.to_status}</span>}</div>
                  <div className="text-[11px] text-muted-foreground">{t.by_name} ({t.role}) · {new Date(t.at).toLocaleString("en-IN")}</div>
                  {t.remarks && <div className="text-[12px] text-[#334155]">{t.remarks}</div>}
                </li>
              ))}
            </ol>
          </section>

          {!d.selected_quote_id && d.status !== "cancelled" && (
            <section className="rounded-xl border border-border bg-white p-4" data-testid="qr-cancel">
              <Label htmlFor="qr-cancel-why" className="text-xs">Cancel this request (reason)</Label>
              <div className="mt-1 flex gap-2"><Input id="qr-cancel-why" data-testid="qr-cancel-reason" value={cancelWhy} onChange={(e) => setCancelWhy(e.target.value)} />
                <Button variant="outline" className="text-red-600" data-testid="qr-cancel-button" disabled={!cancelWhy.trim() || cancel.isPending} onClick={() => cancel.mutate({ remarks: cancelWhy })}><XCircle className="size-4" /> Cancel</Button></div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
