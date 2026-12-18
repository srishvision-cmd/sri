import { useDeferredValue, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, FileText, Inbox, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MultiSelect } from "@/components/MultiSelect";
import { SimpleSelect } from "@/components/SimpleSelect";
import { QuoteDocsPanel } from "@/components/QuoteDocsPanel";
import { apiGet, apiPost } from "@/lib/api";
import { useAgentOptions } from "@/lib/auth";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { eligibleList } from "@/lib/types";
import { QR_STATUS } from "@/pages/QuoteRequests";
import type { CalcMeta, CalcProduct, DocBundle, QRPage, QuoteRequest, QuoteRequestIn, User, DocRules, DocSlot, DupList } from "@/lib/types";

const BADGE: Record<string, string> = { open: "bg-[#DBEAFE] text-[#1D4ED8]", working: "bg-[#EDE9FE] text-[#5B21B6]", info_needed: "bg-[#FEF3C7] text-[#92400E]",
  completed: "bg-[#DCFCE7] text-[#15803D]", cancelled: "bg-[#E2E8F0] text-[#475569]" };
const DOC_ERR = "Please upload at least one supporting document (RC / Previous Insurance / KYC / Other Documents) before sending the Quote Request.";

/** Quick Quote Request — one flow for every user: customer + product + insurers + documents → Backoffice uploads each insurer's quote → partner finalises one.
 * Data refreshes in place (documents, list, statuses); the form being filled is never reset by a refresh. */
export default function QuickQuote() {
  const me = useOutletContext<User>();
  const qc = useQueryClient();
  const staff = me.role !== "agent";
  const meta = useQuery({ queryKey: ["calc-meta"], queryFn: () => apiGet<CalcMeta>("/calculator/meta") });
  const agents = useAgentOptions(staff);
  const [agentId, setAgentId] = useState("");
  const [name, setName] = useState("");
  const [product, setProduct] = useState<CalcProduct | "">("");
  const [sub, setSub] = useState("");
  const [insurers, setInsurers] = useState<string[]>([]);
  const [expired, setExpired] = useState(false);
  const [mobile, setMobile] = useState("");
  const [email, setEmail] = useState("");
  const [regNo, setRegNo] = useState("");
  const [remarks, setRemarks] = useState("");
  const regKey = useDeferredValue(regNo.replace(/[^A-Za-z0-9]/g, "").toUpperCase());
  const dups = useQuery({ queryKey: ["qr-duplicates", regKey], queryFn: () => apiGet<DupList>(`/quote-requests/duplicates?reg_no=${encodeURIComponent(regKey)}`), enabled: regKey.length >= 6, staleTime: 30_000 });
  const dupItems = regKey.length >= 6 ? dups.data?.items ?? [] : [];
  const rulesQ = useQuery({ queryKey: ["doc-rules"], queryFn: () => apiGet<DocRules>("/doc-rules") });
  const [bundleId, setBundleId] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const docs = useQuery({ queryKey: ["quote-docs", bundleId], queryFn: () => apiGet<DocBundle>(`/quote-docs/${bundleId}`), enabled: !!bundleId });
  const list = useQuery({ queryKey: ["quote-requests", "quick-mine"], queryFn: () => apiGet<QRPage>("/quote-requests?page=1&limit=15"), refetchInterval: 15_000 });

  const subs = product ? meta.data?.product_subcategories?.[product] ?? [] : [];
  const today = new Date().toISOString().slice(0, 10);
  const okFor = (n: string, sc: string) => {  // same Admin eligibility + insurer restriction as the old App Quote
    const l = eligibleList(meta.data?.eligibility, product, sc || null);
    const r = meta.data?.insurers.find((i) => i.name === n)?.restriction;
    const blocked = r && r.effective_from <= today && (r.scope === "global" || r.product_types.includes(product as CalcProduct));
    return (l === null || l.includes(n)) && !blocked;
  };
  const insurerOpts = product ? (meta.data?.insurers ?? []).map((i) => i.name).filter((n) => okFor(n, sub)) : [];
  const nDocs = docs.data?.files.length ?? 0;
  const have = new Set((docs.data?.files ?? []).map((f) => f.slot));
  const rule = product ? rulesQ.data?.rules[sub] ?? rulesQ.data?.rules[product] : undefined;  // product-wise document requirements (Admin)
  const hasSlot = (s: string) => (s === "rc" ? have.has("rc_front") || have.has("rc_back") : have.has(s as DocSlot));
  const reqMissing = (rule?.required ?? []).filter((s) => !hasSlot(s)).map((s) => rulesQ.data?.slots[s] ?? s);
  const badMobile = mobile.trim() !== "" && !/^[6-9]\d{9}$/.test(mobile.replace(/\D/g, "").slice(-10));
  const badEmail = email.trim() !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const err = staff && !agentId ? "Select the partner" : name.trim().length < 2 ? "Enter the customer name" : badMobile ? "Enter a valid 10-digit mobile number" : badEmail ? "Enter a valid email address"
    : !product ? "Select the product" : subs.length && !sub ? "Select the product type" : !insurers.length ? "Select at least one insurance company" : !nDocs ? DOC_ERR
    : reqMissing.length ? `Upload the required document(s): ${reqMissing.join(", ")}` : null;

  const reset = () => { qc.invalidateQueries({ queryKey: ["qr-duplicates"] }); setName(""); setMobile(""); setEmail(""); setRegNo(""); setRemarks(""); setProduct(""); setSub(""); setInsurers([]); setExpired(false); setBundleId(null); setTried(false); };
  const send = useMutation({
    mutationFn: (b: QuoteRequestIn) => apiPost<QuoteRequest>("/quote-requests", b),
    onSuccess: (r) => { toast.success(`Quote Request ${r.number} sent to Backoffice`); reset(); qc.invalidateQueries({ queryKey: ["quote-requests"] }); qc.invalidateQueries({ queryKey: ["notifications"] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const submit = () => {
    setTried(true);
    if (err) { toast.error(err); return; }
    send.mutate({ agent_id: staff ? agentId : null, bundle_id: bundleId, customer: { name: name.trim(), mobile: mobile.replace(/\D/g, "").slice(-10) || null, email: email.trim() || null, customer_type: "Individual" },
      vehicle: { source: "quick", product_type: product, product_code: sub || null, vehicle_status: "Registered", policy_expired: expired, reg_no: regNo.replace(/[^A-Za-z0-9]/g, "").toUpperCase() || null },
      preferred_insurers: insurers, addons: [], remarks: remarks.trim() || null, priority: "Normal" });
  };
  const box = "nx-card p-5";

  return (
    <div className="space-y-4" data-testid="quick-quote-page">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-[26px] font-medium tracking-tight text-[#0B1B3F]">Quick Quote Request</h2>
          <p className="text-sm text-muted-foreground">Enter the customer and product, choose the insurance companies, upload the documents and send. Backoffice uploads each company's quote here for you to finalise.</p>
        </div>
      </div>

      <section className={box} data-testid="qq-form">
        <h3 className="mb-3 flex items-center gap-2 font-semibold text-[#0F2747]"><span className="grid size-6 place-items-center rounded-full bg-[#1D3FD1] text-xs text-white">1</span> Customer &amp; product</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {staff && <div className="space-y-1"><Label>Partner *</Label>
            <SimpleSelect testId="qq-partner" className="w-full" value={agentId} onChange={setAgentId} placeholder="Select partner" searchable
              options={(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.full_name} (${a.username})` }))} /></div>}
          <div className="space-y-1"><Label htmlFor="qq-name">Customer name *</Label>
            <Input id="qq-name" data-testid="qq-customer-name" className={cn(tried && name.trim().length < 2 && "border-red-500")} value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="qq-mobile">Customer mobile</Label>
            <Input id="qq-mobile" inputMode="tel" data-testid="qq-customer-mobile" placeholder="10-digit mobile" className={cn(tried && badMobile && "border-red-500")} value={mobile} onChange={(e) => setMobile(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="qq-email">Customer email</Label>
            <Input id="qq-email" type="email" data-testid="qq-customer-email" placeholder="name@example.com" className={cn(tried && badEmail && "border-red-500")} value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="qq-reg">Registration No. (if available)</Label>
            <Input id="qq-reg" data-testid="qq-reg-no" placeholder="TN09AB1234" className={cn("uppercase", dupItems.length > 0 && "border-amber-500")} value={regNo} onChange={(e) => setRegNo(e.target.value)} />
            {dupItems.length > 0 && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[12px] text-amber-900" data-testid="qq-duplicate-warning">
                <p className="flex items-center gap-1 font-semibold"><AlertTriangle className="size-3.5" /> {dupItems.length === 1 ? "An open request already exists" : `${dupItems.length} open requests already exist`} for this Reg. No.</p>
                <ul className="mt-1 space-y-0.5">
                  {dupItems.map((x) => (
                    <li key={x.number} data-testid={`qq-duplicate-${x.number}`}>
                      {x.visible && x.id ? <Link to={`/quote-requests/${x.id}`} className="font-mono font-semibold underline">{x.number}</Link> : <span className="font-mono font-semibold">{x.number}</span>}
                      {" · "}{QR_STATUS[x.status as keyof typeof QR_STATUS]?.label ?? x.status}{" · "}{x.visible ? x.agent_name ?? "" : "raised by another partner"}{" · "}{new Date(x.created_at).toLocaleDateString("en-IN")}
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-amber-800">You can still send this request — Backoffice will see it is flagged as a duplicate.</p>
              </div>
            )}</div>
          <div className="space-y-1"><Label>Product *</Label>
            <SimpleSelect testId="qq-product" className="w-full" value={product} onChange={(x) => { setProduct(x as CalcProduct); setSub(""); setInsurers([]); }} placeholder="Select product"
              options={(meta.data?.products ?? []).map((p) => ({ value: p, label: p }))} /></div>
          <div className="space-y-1"><Label>Product type {subs.length ? "*" : ""}</Label>
            <SimpleSelect testId="qq-product-type" className="w-full" value={sub} onChange={(x) => { setSub(x); setInsurers((s) => s.filter((n) => okFor(n, x))); }}
              placeholder={product ? (subs.length ? "Select product type" : "No types for this product") : "Select product first"} options={subs.map((s) => ({ value: s, label: s }))} /></div>
          <div className="space-y-1 lg:col-span-1"><Label>Insurance companies *</Label>
            <MultiSelect testId="qq-insurers" options={insurerOpts} value={insurers} onChange={setInsurers} placeholder={product ? "Select one or more" : "Select product first"} /></div>
          <div className="space-y-1"><Label>Policy Expired</Label>
            <div className="flex h-9 overflow-hidden rounded-md border border-input text-[13px]" data-testid="qq-policy-expired">
              {[false, true].map((b) => (
                <button key={String(b)} type="button" data-testid={`qq-policy-expired-${b ? "yes" : "no"}`} onClick={() => setExpired(b)}
                  className={cn("flex-1 transition-colors duration-150", expired === b ? "bg-[#1D3FD1] font-semibold text-white" : "bg-white text-[#334155] hover:bg-[#F1F5F9]")}>{b ? "Yes" : "No"}</button>))}
            </div>
            {expired && <span className="block text-[11px] text-[#B45309]" data-testid="qq-expired-note">Inspection type is chosen after you finalise a quote.</span>}</div>
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="qq-remarks">Remarks</Label>
            <Input id="qq-remarks" data-testid="qq-remarks" placeholder="Anything Backoffice should know (optional)" value={remarks} onChange={(e) => setRemarks(e.target.value)} /></div>
        </div>
      </section>

      <section className={box} data-testid="qq-docs">
        <h3 className="mb-3 flex items-center gap-2 font-semibold text-[#0F2747]"><span className="grid size-6 place-items-center rounded-full bg-[#1D3FD1] text-xs text-white">2</span> Upload documents — RC / Previous Insurance / KYC / Other</h3>
        {rule && <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[12px]" data-testid="qq-doc-rules">
          <span className="font-semibold text-[#0B1B3F]">Documents for {sub || product}:</span>
          {rule.required.map((s) => <span key={s} data-testid={`qq-doc-req-${s}`} className={cn("rounded-full px-2 py-0.5 font-medium", hasSlot(s) ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700")}>{hasSlot(s) ? "✓" : "•"} {rulesQ.data?.slots[s] ?? s} · required</span>)}
          {rule.optional.map((s) => <span key={s} data-testid={`qq-doc-opt-${s}`} className={cn("rounded-full px-2 py-0.5", hasSlot(s) ? "bg-emerald-50 text-emerald-700" : "bg-[#F1F5F9] text-[#475569]")}>{hasSlot(s) ? "✓" : "○"} {rulesQ.data?.slots[s] ?? s} · optional</span>)}
        </div>}
        <QuoteDocsPanel bundleId={bundleId} setBundleId={setBundleId} agentId={staff ? agentId : me.id} product={product || null} vehicleStatus="Registered" hideChecklist={!!rule} maxMb={rulesQ.data?.max_upload_mb ?? 15} />
        <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
          {tried && err && <span className="text-xs text-red-600" data-testid="qq-error">{err}</span>}
          <span className="text-xs text-muted-foreground" data-testid="qq-doc-count">{nDocs} document(s) uploaded</span>
          <Button size="lg" data-testid="qq-send" disabled={send.isPending || docs.isFetching} onClick={submit} className="rounded-full bg-[#1D3FD1] px-6 text-white transition-colors duration-150 hover:bg-[#1733B0]">
            <Send className="size-4" /> {send.isPending ? "Sending…" : "Send Quote Request"}</Button>
        </div>
      </section>

      <section className={box} data-testid="qq-list">
        <div className="mb-2 flex items-center gap-2">
          <h3 className="font-semibold text-[#0F2747]">{staff ? "Latest Quote Requests" : "My Quote Requests"}</h3>
          <span className="flex items-center gap-1 text-[11px] text-muted-foreground" data-testid="qq-list-refresh"><RefreshCw className={cn("size-3", list.isFetching && "animate-spin")} /> updates automatically</span>
          <Link to="/quote-requests" className="ml-auto text-xs font-medium text-[#1D4ED8] hover:underline" data-testid="qq-all-link">View all</Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F8FAFC] text-left text-xs text-muted-foreground"><tr>{["Request", "Customer", "Product", ...(staff ? ["Partner"] : []), "Quotes", "Status", ""].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {list.data?.items.length === 0 && <tr><td colSpan={7} className="py-8 text-center text-muted-foreground" data-testid="qq-list-empty"><Inbox className="mx-auto mb-1 size-6" />No quote requests yet.</td></tr>}
              {list.data?.items.map((r) => (
                <tr key={r.id} className="border-t border-border/60 transition-colors duration-150 hover:bg-[#F8FAFF]" data-testid={`qq-row-${r.id}`}>
                  <td className="px-3 py-2 font-mono text-xs font-semibold">{r.number}</td>
                  <td className="px-3 py-2">{r.customer_name}</td>
                  <td className="px-3 py-2 text-xs">{r.product ?? "—"}</td>
                  {staff && <td className="px-3 py-2 text-xs">{r.agent_name}</td>}
                  <td className="px-3 py-2" data-testid={`qq-row-quotes-${r.id}`}><span className="inline-flex items-center gap-1"><FileText className="size-3.5 text-[#1D4ED8]" />{r.quotes}</span>{r.selected_insurer && <span className="ml-1 text-[11px] text-green-700">· {r.selected_insurer}</span>}</td>
                  <td className="px-3 py-2"><span data-testid={`qq-row-status-${r.id}`} className={cn("rounded px-2 py-0.5 text-xs font-semibold", BADGE[r.status])}>{QR_STATUS[r.status].label}</span></td>
                  <td className="px-3 py-2 text-right"><Link to={`/quote-requests/${r.id}`} data-testid={`qq-row-open-${r.id}`} className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline">{r.quotes && !r.selected_insurer && !staff ? "View & finalise" : "Open"} <ArrowRight className="size-3" /></Link></td>
                </tr>))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
