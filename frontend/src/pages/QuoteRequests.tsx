import { useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, FileWarning, Flame, Inbox, Search, UserCheck, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { QRPage, QRStatus, User } from "@/lib/types";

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
  const [assigned, setAssigned] = useState("");
  const [page, setPage] = useState(1);
  const me = useOutletContext<User>();
  const staff = me.role === "admin" || me.role === "backoffice";
  const params = new URLSearchParams({ page: String(page), limit: "20", ...(status ? { status } : {}), ...(term ? { q: term } : {}), ...(priority ? { priority } : {}), ...(assigned ? { assigned } : {}) });
  const list = useQuery({ queryKey: ["quote-requests", params.toString()], queryFn: () => apiGet<QRPage>(`/quote-requests?${params}`), refetchInterval: 30000 });
  const counts = list.data?.counts ?? {};
  const all = Object.values(counts).reduce((a, b) => a + b, 0);
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / 20));
  const extra = list.data?.extra ?? {};
  const pick = (st: QRStatus | "", a = "", p = "") => { setStatus(st); setAssigned(a); setPriority(p); setPage(1); };
  const STATUS_ACCENT: Record<string, string> = { "": "#0B1B3F", open: "#1D4ED8", working: "#7C3AED", info_needed: "#D97706", completed: "#16A34A", cancelled: "#64748B" };
  const queues: { key: string; label: string; n: number; icon: typeof Flame; on: boolean; go: () => void; tone: string }[] = [
    { key: "high", label: "High priority", n: extra.high ?? 0, icon: Flame, on: priority === "High", go: () => pick("", "", priority === "High" ? "" : "High"), tone: "text-[#B91C1C]" },
    ...(staff ? [
      { key: "mine", label: "Assigned to me", n: extra.mine ?? 0, icon: UserCheck, on: assigned === "mine", go: () => pick("", assigned === "mine" ? "" : "mine"), tone: "text-[#1D4ED8]" },
      { key: "unassigned", label: "Unassigned", n: extra.unassigned ?? 0, icon: UserX, on: assigned === "unassigned", go: () => pick("", assigned === "unassigned" ? "" : "unassigned"), tone: "text-[#7C3AED]" },
    ] : []),
    { key: "docs_pending", label: "Documents pending", n: extra.docs_pending ?? 0, icon: FileWarning, on: assigned === "docs_pending", go: () => pick("", assigned === "docs_pending" ? "" : "docs_pending"), tone: "text-[#D97706]" },
  ];

  return (
    <div className="space-y-4" data-testid="quote-requests-page">
      <div>
        <h2 className="font-heading text-2xl font-bold text-[#0F2747]">Quote Requests</h2>
        <p className="text-sm text-muted-foreground">Manual quotation requests sent to Backoffice. Backoffice uploads the insurer quotations; the partner compares and selects one.</p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" data-testid="qr-status-cards">
        {([["", "All requests", all], ...Object.entries(QR_STATUS).map(([k, st]) => [k, st.label, counts[k] ?? 0])] as [string, string, number][]).map(([k, label, n]) => {
          const on = status === k && !assigned && !priority;
          return (
            <button key={k || "all"} type="button" data-testid={`qr-card-${k || "all"}`} onClick={() => pick(k as QRStatus | "")}
              className={cn("nx-card group relative overflow-hidden p-3 text-left transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:shadow-md", on && "ring-2 ring-[#1D4ED8]")}>
              <span className="absolute inset-y-0 left-0 w-1" style={{ background: STATUS_ACCENT[k] }} />
              <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
              <div className="mt-1 font-heading text-[26px] font-semibold tabular-nums text-[#0B1B3F]" data-testid={`qr-card-count-${k || "all"}`}>{n}</div>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2" data-testid="qr-queue-chips">
        {queues.map((x) => (
          <button key={x.key} type="button" data-testid={`qr-queue-${x.key}`} onClick={x.go}
            className={cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors duration-150", x.on ? "border-[#1D4ED8] bg-[#1D4ED8] text-white" : "border-border bg-white hover:border-[#93C5FD]")}>
            <x.icon className={cn("size-3.5", !x.on && x.tone)} /> {x.label} <span className="rounded-full bg-black/10 px-1.5 text-[11px] font-semibold" data-testid={`qr-queue-count-${x.key}`}>{x.n}</span>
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
                <td className="px-3 py-2 font-mono text-xs font-semibold">{r.number}
                  {r.duplicate && <span className="ml-1 inline-flex items-center gap-0.5 rounded bg-amber-100 px-1 font-sans text-[10px] font-semibold text-amber-800" data-testid={`qr-row-duplicate-${r.id}`}><AlertTriangle className="size-3" />Duplicate</span>}
                  {r.docs_pending > 0 && <div className="font-sans text-[10px] text-amber-700">{r.docs_pending} doc(s) requested</div>}</td>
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
