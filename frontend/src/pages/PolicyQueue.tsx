import { useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ListChecks, Search, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { AssignIn, IssuanceRequest, QueueBucket, QueuePage, User } from "@/lib/types";

const TABS: [QueueBucket, string][] = [["all", "All"], ["new", "New"], ["working", "Working"], ["waiting_approval", "Waiting insurer approval"], ["issued", "Issued by insurer"],
  ["mis_pending", "Policy MIS pending"], ["completed", "Completed"], ["with_partner", "With partner"]];
const BUCKET_CLS: Record<string, string> = {
  new: "bg-blue-100 text-blue-700", working: "bg-indigo-100 text-indigo-700", waiting_approval: "bg-amber-100 text-amber-800", issued: "bg-teal-100 text-teal-700",
  mis_pending: "bg-orange-100 text-orange-800", completed: "bg-green-100 text-green-700", with_partner: "bg-slate-100 text-slate-700",
};
const LABEL = Object.fromEntries(TABS) as Record<string, string>;
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const age = (h: number | null) => (h == null ? "—" : h < 24 ? `${Math.round(h)} h` : `${Math.floor(h / 24)} d ${Math.round(h % 24)} h`);

export default function PolicyQueue() {
  const me = useOutletContext<User>();
  const qc = useQueryClient();
  const [bucket, setBucket] = useState<QueueBucket>("all");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [insurer, setInsurer] = useState("");
  const [assigned, setAssigned] = useState(me.role === "backoffice" ? "" : "");
  const [inspection, setInspection] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ bucket, q: search, insurer, assigned, inspection, page: String(page), limit: "20" });
  const data = useQuery({ queryKey: ["policy-queue", params.toString()], queryFn: () => apiGet<QueuePage>(`/policy-queue?${params}`), placeholderData: keepPreviousData, refetchInterval: 30000 });
  const users = useQuery({ queryKey: ["users"], queryFn: () => apiGet<User[]>("/users"), enabled: me.role === "admin" });
  const backoffice = (users.data ?? []).filter((u) => u.role === "backoffice" && u.active);
  const refresh = () => qc.invalidateQueries({ queryKey: ["policy-queue"] });
  const take = useMutation({ mutationFn: (id: string) => apiPost<IssuanceRequest>(`/issuance/${id}/take`), onSuccess: (r) => { refresh(); toast.success(`${r.number} is yours now`); }, onError: (e) => toast.error(errorMessage(e)) });
  const assign = useMutation({ mutationFn: ({ id, b }: { id: string; b: AssignIn }) => apiPost<IssuanceRequest>(`/issuance/${id}/assign`, b), onSuccess: (r) => { refresh(); toast.success(r.assigned_to_name ? `Assigned to ${r.assigned_to_name}` : "Unassigned"); }, onError: (e) => toast.error(errorMessage(e)) });
  const d = data.data;
  const set = (fn: () => void) => { fn(); setPage(1); };

  return (
    <div className="space-y-4" data-testid="policy-queue-page">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-heading text-2xl font-bold text-[#0F2747]"><ListChecks className="size-6 text-[#1D4ED8]" /> Policy Queue</h2>
          <p className="text-[13px] text-muted-foreground">Every Policy Issuance Request from confirmation to Policy MIS — insurer approval tracked per request.</p>
        </div>
        <form className="ml-auto flex gap-2" onSubmit={(e) => { e.preventDefault(); set(() => setSearch(q)); }}>
          <div className="relative"><Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input data-testid="queue-search" className="w-72 pl-8" placeholder="Request / quote / customer / reg. / policy no." value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <Button type="submit" variant="outline" data-testid="queue-search-button">Search</Button>
        </form>
      </div>

      <div className="flex flex-wrap gap-1.5" data-testid="queue-tabs">
        {TABS.map(([k, l]) => (
          <button key={k} type="button" data-testid={`queue-tab-${k}`} onClick={() => set(() => setBucket(k))}
            className={cn("rounded-full border px-3 py-1 text-[13px] font-medium transition-colors duration-150", bucket === k ? "border-[#1D4ED8] bg-[#1D4ED8] text-white" : "border-border bg-white hover:bg-[#F1F5F9]")}>
            {l} <span className={cn("ml-1 rounded-full px-1.5 font-mono text-[11px]", bucket === k ? "bg-white/25 text-white" : "bg-[#E2E8F0] text-[#0F172A]")} data-testid={`queue-count-${k}`}>{d?.counts[k] ?? 0}</span>
          </button>))}
      </div>

      <div className="flex flex-wrap gap-2 text-sm" data-testid="queue-filters">
        <select data-testid="queue-filter-insurer" value={insurer} onChange={(e) => set(() => setInsurer(e.target.value))} className="h-9 rounded-md border border-input bg-white px-2">
          <option value="">All insurers</option>{(d?.insurers ?? []).map((x) => <option key={x}>{x}</option>)}
        </select>
        {me.role !== "agent" && (
          <select data-testid="queue-filter-assigned" value={assigned} onChange={(e) => set(() => setAssigned(e.target.value))} className="h-9 rounded-md border border-input bg-white px-2">
            <option value="">Anyone</option>{me.role === "backoffice" && <option value="me">Assigned to me</option>}<option value="unassigned">Unassigned</option>
            {backoffice.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
          </select>)}
        <select data-testid="queue-filter-inspection" value={inspection} onChange={(e) => set(() => setInspection(e.target.value))} className="h-9 rounded-md border border-input bg-white px-2">
          <option value="">Any inspection</option>
          {[["not_required", "Not required"], ["undecided", "Backoffice to confirm"], ["photos_pending", "Photos pending"], ["photos_submitted", "Photos submitted"], ["link_requested", "Insurer link requested"], ["link_sent", "Insurer link sent"], ["completed", "Inspection completed"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-white">
        <table className="w-full min-w-[1000px] text-[13px]">
          <thead><tr className="border-b bg-[#F8FAFC] text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <th className="px-3 py-2">Request</th><th>Customer / Reg.</th><th>Insurer</th><th className="text-right">Premium</th><th className="pl-3">Partner</th><th>Status</th><th>Age</th><th>Assigned</th><th className="pr-3 text-right">Action</th></tr></thead>
          <tbody>
            {data.isLoading ? <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">Loading…</td></tr> : !d?.items.length ? (
              <tr><td colSpan={9} className="p-6 text-center text-muted-foreground" data-testid="queue-empty">No requests here.</td></tr>
            ) : d.items.map((r) => (
              <tr key={r.id} className="border-b last:border-0 hover:bg-[#F8FAFF]" data-testid={`queue-row-${r.id}`}>
                <td className="px-3 py-2"><Link to={`/issuance/${r.id}`} className="font-semibold text-[#1D4ED8] hover:underline" data-testid={`queue-open-${r.id}`}>{r.number}</Link><div className="text-[11px] text-muted-foreground">{r.quote_ref}</div></td>
                <td>{r.customer_name ?? "—"}<div className="font-mono text-[11px] text-muted-foreground">{r.reg_no ?? "—"}</div></td>
                <td>{r.insurer}<div className="text-[11px] text-muted-foreground">{r.product ?? ""}</div></td>
                <td className="text-right font-mono">{inr(r.total_premium)}</td>
                <td className="pl-3">{r.agent_name ?? "—"}<div className="text-[11px] text-muted-foreground">{r.branch ?? ""}</div></td>
                <td><span className={cn("rounded px-2 py-0.5 text-[11px] font-semibold", BUCKET_CLS[r.bucket])} data-testid={`queue-status-${r.id}`}>{LABEL[r.bucket] ?? r.bucket}</span></td>
                <td className={cn("font-mono text-[12px]", (r.age_hours ?? 0) > 48 && "font-bold text-red-600")}>{age(r.age_hours)}</td>
                <td data-testid={`queue-assigned-${r.id}`}>
                  {me.role === "admin" && r.bucket !== "completed" ? (
                    <select data-testid={`queue-assign-${r.id}`} value={r.assigned_to_id ?? ""} disabled={assign.isPending} onChange={(e) => assign.mutate({ id: r.id, b: { user_id: e.target.value || null } })} className="h-8 max-w-40 rounded border border-input bg-white px-1 text-[12px]">
                      <option value="">Unassigned</option>
                      {backoffice.filter((u) => !u.assigned_agent_ids?.length || u.assigned_agent_ids.includes(r.agent_id ?? "") || u.id === r.assigned_to_id).map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
                    </select>
                  ) : r.assigned_to_name ?? <span className="text-muted-foreground">Unassigned</span>}
                </td>
                <td className="pr-3 text-right">
                  {me.role === "backoffice" && !r.assigned_to_id && r.bucket !== "with_partner" && r.bucket !== "completed" &&
                    <Button size="sm" variant="outline" className="h-7" data-testid={`queue-take-${r.id}`} disabled={take.isPending} onClick={() => take.mutate(r.id)}><UserCheck className="size-3.5" /> Take</Button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d && d.pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm" data-testid="queue-pagination">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)} data-testid="queue-prev">Previous</Button>
          <span>Page {d.page} of {d.pages} · {d.total} requests</span>
          <Button size="sm" variant="outline" disabled={page >= d.pages} onClick={() => setPage(page + 1)} data-testid="queue-next">Next</Button>
        </div>)}
    </div>
  );
}
