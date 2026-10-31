import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { apiGet } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { MonthExtBanner as Banner } from "@/lib/types";

const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
const dmy = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });

function left(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return d > 0 ? `${d}d ${h}h ${mm}m` : h > 0 ? `${h}h ${mm}m` : `${mm}m`;
}

/** Partners & back office: remaining time to upload last month's policies under the active Month Extension. */
export function MonthExtBanner() {
  const q = useQuery({ queryKey: ["month-ext-banner"], queryFn: () => apiGet<Banner>("/month-extension/banner"), refetchInterval: 5 * 60_000, staleTime: 60_000 });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const b = q.data;
  if (!b?.open || !b.deadline_at || !b.accounting_month || !b.issue_from || !b.issue_to) return null;
  const ms = new Date(b.deadline_at).getTime() - now;
  if (ms <= 0) return null;
  const urgent = ms < 12 * 3600_000;
  const dl = new Date(b.deadline_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
  return (
    <div data-testid="month-ext-banner" role="status"
      className={cn("mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-2.5 text-[13px] shadow-sm transition-colors duration-300",
        urgent ? "border-[#FCA5A5] bg-[#FEF2F2] text-[#991B1B]" : "border-[#BFDBFE] bg-[#EFF6FF] text-[#1E3A8A]")}>
      <CalendarClock className="size-5 shrink-0" />
      <span><b>{monthLabel(b.accounting_month)} Month Extension is open</b> — upload policies issued {dmy(b.issue_from)} – {dmy(b.issue_to)} before <b>{dl}</b> to count them in {monthLabel(b.accounting_month)} MIS &amp; commission.</span>
      <span data-testid="month-ext-banner-countdown" className={cn("ml-auto rounded-md px-2 py-0.5 font-mono text-[13px] font-bold tabular-nums", urgent ? "bg-[#FEE2E2]" : "bg-[#DBEAFE]")}>{left(ms)} left</span>
    </div>
  );
}
