import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Check, TrendingDown, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiGet, apiPost } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { AlertReadIn, RateChangeAlert, RateValues } from "@/lib/types";

const LBL: [keyof RateValues, string][] = [["net_percent", "Net"], ["od_percent", "OD"], ["tp_percent", "TP"], ["odtp_percent", "OD+TP"]];
const txt = (v: RateValues | null) => (v ? LBL.filter(([k]) => v[k] != null).map(([k, l]) => `${v[k]}% ${l}`).join(" + ") : "") || "—";
const WORD: Record<RateChangeAlert["kind"], string> = { up: "Increased", down: "Reduced", new: "New rate", removed: "Withdrawn", changed: "Changed" };

/** Partner: unread alerts created when an insurer grid upload / RTO group sync changed their payable %. */
export function PartnerRateChanges({ max = 8 }: { max?: number }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["rate-change-alerts"], queryFn: () => apiGet<RateChangeAlert[]>("/commission/rate-change-alerts") });
  const read = useMutation({
    mutationFn: (b: AlertReadIn) => apiPost("/commission/rate-change-alerts/read", b),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["rate-change-alerts"] }),
  });
  const items = q.data ?? [];
  if (!items.length) return null;
  return (
    <section data-testid="partner-rate-changes" className="rounded-xl border border-sky-500/30 bg-sky-50 p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <BellRing className="size-4 text-sky-700" />
        <h3 className="font-heading text-sm font-semibold text-sky-900">Your commission rates changed ({items.length})</h3>
        <Button size="sm" variant="outline" className="ml-auto h-7" data-testid="partner-rate-changes-read-all" disabled={read.isPending} onClick={() => read.mutate({ ids: [] })}>
          <Check className="size-3.5" /> Mark all read
        </Button>
      </div>
      <ul className="space-y-1.5">
        {items.slice(0, max).map((a) => (
          <li key={a.id} data-testid={`partner-rate-change-${a.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-white px-3 py-2 text-sm shadow-sm">
            <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold",
              a.kind === "up" || a.kind === "new" ? "bg-green-100 text-green-700" : a.kind === "changed" ? "bg-slate-100 text-slate-700" : "bg-red-100 text-red-700")}>
              {a.kind === "up" || a.kind === "new" ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}{WORD[a.kind]}
            </span>
            <span className="font-medium">{a.insurer ?? "Any company"}</span>
            <span className="text-xs text-muted-foreground">{a.conditions}</span>
            <span className="ml-auto whitespace-nowrap font-mono text-xs" data-testid={`partner-rate-change-values-${a.id}`}>
              <span className="text-muted-foreground line-through">{txt(a.old)}</span> → <b>{txt(a.new)}</b>
            </span>
            <span className="text-[11px] text-muted-foreground">from {a.effective_from}</span>
          </li>
        ))}
      </ul>
      {items.length > max && <p className="mt-1 text-xs text-muted-foreground">+{items.length - max} more</p>}
    </section>
  );
}
