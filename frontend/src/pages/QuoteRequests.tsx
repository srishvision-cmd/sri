import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Inbox, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { QRPage, QRStatus } from "@/lib/types";

export const QR_STATUS: Record<QRStatus, { label: string; cls: string }> = {
  open: { label: "Open", cls: "bg-blue-100 text-blue-700" },
  working: { label: "Working on it", cls: "bg-violet-100 text-violet-700" },
  info_needed: { label: "Waiting for partner", cls: "bg-amber-100 text-amber-800" },
  completed: { label: "Quotes ready", cls: "bg-green-100 text-green-700" },
  cancelled: { label: "Cancelled", cls: "bg-slate-200 text-slate-600" },
};

export default function QuoteRequests() {
  const [status, setStatus] = useState<QRStatus | "">("");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [priority, setPriority] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), limit: "20", ...(status ? { status } : {}), ...(term ? { q: term } : {}), ...(priority ? { priority } : {}) });
  const list = useQuery({ queryKey: ["quote-requests", params.toString()], queryFn: () => apiGet<QRPage>(`/quote-requests?${params}`), refetchInterval: 30000 });
  const counts = list.data?.counts ?? {};
  const all = Object.values(counts).reduce((a, b) => a + b, 0);
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / 20));

  return (
    <div className="space-y-4" data-testid="quote-requests-page">
      <div>
        <h2 className="font-heading text-2xl font-bold text-[#0F2747]">Quote Requests</h2>
        <p className="text-sm text-muted-foreground">Manual quotation requests sent to Backoffice. Backoffice uploads the insurer quotations; the partner compares and selects one.</p>
      </div>
      <div className="flex flex-wrap gap-2" data-testid="qr-status-tabs">
        {([["", "All", all], ...Object.entries(QR_STATUS).map(([k, s]) => [k, s.label, counts[k] ?? 0])] as [string, string, number][]).map(([k, label, n]) => (
          <button key={k || "all"} type="button" data-testid={`qr-tab-${k || "all"}`} onClick={() => { setStatus(k as QRStatus | ""); setPage(1); }}
            className={cn("rounded-full border px-3 py-1 text-sm transition-colors duration-150", status === k ? "border-[#1D4ED8] bg-[#1D4ED8] text-white" : "border-border bg-white hover:border-[#93C5FD]")}>
            {label} <span className="ml-1 rounded-full bg-black/10 px-1.5 text-[11px] font-semibold">{n}</span>
          </button>
        ))}
      </div>
      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); setPage(1); }}>
        <div className="relative w-72"><Search className="absolute left-2 top-2.5 size-4 text-muted-foreground" /><Input data-testid="qr-search" className="pl-8" placeholder="Request ID, customer, Reg. No., partner" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select data-testid="qr-priority-filter" value={priority} onChange={(e) => { setPriority(e.target.value); setPage(1); }} className="h-9 rounded-md border border-input bg-white px-2 text-sm">
          <option value="">Any priority</option><option value="High">High</option><option value="Normal">Normal</option>
        </select>
        <Button type="submit" variant="outline" data-testid="qr-search-button">Search</Button>
      </form>
      <div className="overflow-x-auto rounded-xl border border-border bg-white">
        <table className="w-full text-sm" data-testid="qr-table">
          <thead className="bg-[#F8FAFC] text-left text-xs text-muted-foreground">
            <tr>{["Request ID", "Customer", "Reg. No.", "Product", "Partner", "Assigned", "Priority", "Status", "Quotes", "Updated", ""].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={11} className="py-10 text-center text-muted-foreground">Loading…</td></tr>}
            {list.data?.items.length === 0 && <tr><td colSpan={11} className="py-12 text-center text-muted-foreground" data-testid="qr-empty"><Inbox className="mx-auto mb-1 size-6" />No quote requests</td></tr>}
            {list.data?.items.map((r) => (
              <tr key={r.id} className="border-t border-border/60" data-testid={`qr-row-${r.id}`}>
                <td className="px-3 py-2 font-mono text-xs font-semibold">{r.number}</td>
                <td className="px-3 py-2">{r.customer_name}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.reg_no ?? "—"}</td>
                <td className="px-3 py-2 text-xs">{r.product ?? "—"}</td>
                <td className="px-3 py-2 text-xs">{r.agent_name ?? "—"}</td>
                <td className="px-3 py-2 text-xs">{r.assigned_to_name ?? "—"}</td>
                <td className="px-3 py-2"><span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", r.priority === "High" ? "bg-[#FEE2E2] text-[#B91C1C]" : "bg-slate-100 text-slate-600")}>{r.priority}</span></td>
                <td className="px-3 py-2"><span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", QR_STATUS[r.status].cls)}>{QR_STATUS[r.status].label}</span>{r.selected_insurer && <div className="text-[10px] text-green-700">Selected: {r.selected_insurer}</div>}</td>
                <td className="px-3 py-2 text-center">{r.quotes}</td>
                <td className="px-3 py-2 text-xs text-muted-foreground">{new Date(r.updated_at).toLocaleString("en-IN")}</td>
                <td className="px-3 py-2"><Link to={`/quote-requests/${r.id}`} data-testid={`qr-open-${r.id}`} className="inline-flex h-7 items-center rounded-md border border-border px-3 text-xs font-medium transition-colors duration-150 hover:bg-[#F8FAFC]">Open</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-end gap-2 text-sm">
        <span className="text-muted-foreground" data-testid="qr-total">{list.data?.total ?? 0} request(s) · page {page} / {pages}</span>
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)} data-testid="qr-prev">Prev</Button>
        <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)} data-testid="qr-next">Next</Button>
      </div>
    </div>
  );
}
