import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CheckCircle2, ChevronLeft, ChevronRight, Monitor, Smartphone, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiGet } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { LoginActivityPage, LoginAttempt } from "@/lib/types";

const REASON: Record<string, string> = { success: "Signed in", wrong_password: "Wrong password", unknown_user: "Unknown username", deactivated: "Account deactivated", locked: "Blocked — too many attempts" };

/** "Chrome · Windows" style label from the browser's user agent. */
function device(ua: string): { label: string; mobile: boolean } {
  const os = /Android/i.test(ua) ? "Android" : /iPhone|iPad|iPod/i.test(ua) ? "iOS" : /Windows/i.test(ua) ? "Windows" : /Mac OS X|Macintosh/i.test(ua) ? "macOS" : /Linux/i.test(ua) ? "Linux" : "Unknown OS";
  const br = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : ua ? "Other browser" : "Unknown";
  return { label: `${br} · ${os}`, mobile: /Android|iPhone|iPad|iPod|Mobile/i.test(ua) };
}

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export default function LoginActivity() {
  const [user, setUser] = useState("");
  const [applied, setApplied] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), size: "50", ...(applied ? { user: applied } : {}), ...(status ? { status } : {}) });
  const q = useQuery({ queryKey: ["login-activity", params.toString()], queryFn: () => apiGet<LoginActivityPage>(`/auth/activity?${params}`), placeholderData: keepPreviousData, refetchInterval: 60_000 });
  const d = q.data;
  const pages = Math.max(1, Math.ceil((d?.total ?? 0) / 50));
  const row = (a: LoginAttempt) => {
    const dv = device(a.user_agent);
    return (
      <tr key={a.id} data-testid={`login-row-${a.id}`} className="border-b border-[#EEF2F7] transition-colors duration-150 hover:bg-[#F8FAFF]">
        <td className="whitespace-nowrap px-3 py-1.5 text-[12.5px] text-[#0F172A]">{when(a.at)}</td>
        <td className="px-3 py-1.5"><div className="text-[12.5px] font-semibold text-[#0F172A]">{a.full_name ?? a.username}</div><div className="text-[11px] text-[#64748B]">{a.username}{a.role ? ` · ${a.role === "backoffice" ? "back office" : a.role}` : ""}</div></td>
        <td className="px-3 py-1.5"><span className={cn("inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] font-medium", a.ok ? "bg-[#DCFCE7] text-[#166534]" : "bg-[#FEE2E2] text-[#991B1B]")}>
          {a.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}{REASON[a.reason] ?? a.reason}</span></td>
        <td className="px-3 py-1.5 text-[12.5px] text-[#334155]"><span className="inline-flex items-center gap-1.5" title={a.user_agent}>{dv.mobile ? <Smartphone className="size-3.5" /> : <Monitor className="size-3.5" />}{dv.label}</span></td>
        <td className="px-3 py-1.5 font-mono text-[12px] text-[#334155]">{a.ip || "—"}</td>
      </tr>
    );
  };
  return (
    <div className="space-y-3 animate-rise" data-testid="login-activity-page">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-extrabold tracking-tight text-[#0F2D63]">Login Activity</h1>
          <p className="text-[13px] text-[#64748B]">Every sign-in and failed attempt, with time, device and IP (kept 180 days). 10 failures on one account lock it for 15 minutes.</p>
        </div>
        <div className="flex gap-2 text-[12.5px]">
          <span className="rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3 py-1.5 text-[#166534]" data-testid="login-success-24h">Sign-ins (24h): <b>{d?.success_24h ?? "—"}</b></span>
          <span className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-1.5 text-[#991B1B]" data-testid="login-failed-24h">Failed (24h): <b>{d?.failed_24h ?? "—"}</b></span>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-[#E2E8F0] bg-white p-3 shadow-sm">
        <label className="text-[12px] font-medium text-[#334155]">Username<Input data-testid="login-filter-user" className="mt-1 h-9 w-56" value={user} onChange={(e) => setUser(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (setApplied(user.trim()), setPage(1))} placeholder="e.g. agt1001" /></label>
        <label className="text-[12px] font-medium text-[#334155]">Result<SimpleSelect testId="login-filter-status" className="mt-1 h-9 w-40" value={status} onChange={(x) => { setStatus(x); setPage(1); }} allLabel="All" placeholder="All" options={[{ value: "success", label: "Signed in" }, { value: "failed", label: "Failed" }]} /></label>
        <Button data-testid="login-filter-apply" className="h-9 bg-[#1D4ED8] hover:bg-[#1E40AF]" onClick={() => { setApplied(user.trim()); setPage(1); }}>Search</Button>
        <Button data-testid="login-filter-clear" variant="outline" className="h-9" onClick={() => { setUser(""); setApplied(""); setStatus(""); setPage(1); }}>Clear</Button>
        <div className="ml-auto flex items-center gap-2 text-[12.5px] text-[#334155]">
          <span data-testid="login-total">Total: <b>{d?.total ?? 0}</b></span>
          <Button size="icon" variant="outline" className="size-8" data-testid="login-page-prev" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}><ChevronLeft className="size-4" /></Button>
          <span data-testid="login-page">{page} / {pages}</span>
          <Button size="icon" variant="outline" className="size-8" data-testid="login-page-next" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}><ChevronRight className="size-4" /></Button>
        </div>
      </div>
      <div className="overflow-x-auto rounded-xl border border-[#E2E8F0] bg-white shadow-sm">
        <table className={cn("w-full min-w-[720px] border-collapse", q.isFetching && "opacity-70")}>
          <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC]"><tr className="text-left text-[12px] font-semibold text-[#0F172A]">
            <th className="px-3 py-2">Time</th><th className="px-3 py-2">User</th><th className="px-3 py-2">Result</th><th className="px-3 py-2">Device</th><th className="px-3 py-2">IP address</th></tr></thead>
          <tbody data-testid="login-table">
            {(d?.items ?? []).map(row)}
            {!q.isLoading && !d?.items.length && <tr><td colSpan={5} className="py-8 text-center text-sm text-slate-500" data-testid="login-empty">No login activity recorded yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
