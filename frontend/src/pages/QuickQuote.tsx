import { useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, FileText, Inbox, RefreshCw, Send } from "lucide-react";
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
import type { CalcMeta, CalcProduct, DocBundle, QRPage, QuoteRequest, QuoteRequestIn, User } from "@/lib/types";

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
  const err = staff && !agentId ? "Select the partner" : name.trim().length < 2 ? "Enter the customer name" : !product ? "Select the product"
    : subs.length && !sub ? "Select the product type" : !insurers.length ? "Select at least one insurance company" : !nDocs ? DOC_ERR : null;

  const reset = () => { setName(""); setProduct(""); setSub(""); setInsurers([]); setExpired(false); setBundleId(null); setTried(false); };
  const send = useMutation({
    mutationFn: (b: QuoteRequestIn) => apiPost<QuoteRequest>("/quote-requests", b),
    onSuccess: (r) => { toast.success(`Quote Request ${r.number} sent to Backoffice`); reset(); qc.invalidateQueries({ queryKey: ["quote-requests"] }); qc.invalidateQueries({ queryKey: ["notifications"] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const submit = () => {
    setTried(true);
    if (err) { toast.error(err); return; }
    send.mutate({ agent_id: staff ? agentId : null, bundle_id: bundleId, customer: { name: name.trim(), mobile: null, email: null, customer_type: "Individual" },
      vehicle: { source: "quick", product_type: product, product_code: sub || null, vehicle_status: "Registered", policy_expired: expired }, preferred_insurers: insurers, addons: [], remarks: null, priority: "Normal" });
  };
  const box = "rounded-xl border border-border bg-white p-4 shadow-[0_1px_2px_rgba(15,39,71,0.04)]";

  return (
    <div className="space-y-4" data-testid="quick-quote-page">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-2xl font-bold text-[#0F2747]">Quick Quote Request</h2>
          <p className="text-sm text-muted-foreground">Enter the customer and product, choose the insurance companies, upload the documents and send. Backoffice uploads each company's quote here for you to finalise.</p>
        </div>
      </div>

      <section className={box} data-testid="qq-form">
        <h3 className="mb-3 flex items-center gap-2 font-semibold text-[#0F2747]"><span className="grid size-6 place-items-center rounded-full bg-[#1D4ED8] text-xs text-white">1</span> Customer &amp; product</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {staff && <div className="space-y-1"><Label>Partner *</Label>
            <SimpleSelect testId="qq-partner" className="w-full" value={agentId} onChange={setAgentId} placeholder="Select partner" searchable
              options={(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.full_name} (${a.username})` }))} /></div>}
          <div className="space-y-1"><Label htmlFor="qq-name">Customer name *</Label>
            <Input id="qq-name" data-testid="qq-customer-name" className={cn(tried && name.trim().length < 2 && "border-red-500")} value={name} onChange={(e) => setName(e.target.value)} /></div>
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
                  className={cn("flex-1 transition-colors duration-150", expired === b ? "bg-[#1D4ED8] font-semibold text-white" : "bg-white text-[#334155] hover:bg-[#F1F5F9]")}>{b ? "Yes" : "No"}</button>))}
            </div>
            {expired && <span className="block text-[11px] text-[#B45309]" data-testid="qq-expired-note">Inspection type is chosen after you finalise a quote.</span>}</div>
        </div>
      </section>

      <section className={box} data-testid="qq-docs">
        <h3 className="mb-3 flex items-center gap-2 font-semibold text-[#0F2747]"><span className="grid size-6 place-items-center rounded-full bg-[#1D4ED8] text-xs text-white">2</span> Upload documents — RC / Previous Insurance / KYC / Other</h3>
        <QuoteDocsPanel bundleId={bundleId} setBundleId={setBundleId} agentId={staff ? agentId : me.id} product={product || null} vehicleStatus="Registered" />
        <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
          {tried && err && <span className="text-xs text-red-600" data-testid="qq-error">{err}</span>}
          <span className="text-xs text-muted-foreground" data-testid="qq-doc-count">{nDocs} document(s) uploaded</span>
          <Button size="lg" data-testid="qq-send" disabled={send.isPending || docs.isFetching} onClick={submit} className="bg-[#1D4ED8] text-white transition-colors duration-150 hover:bg-[#1E40AF]">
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
