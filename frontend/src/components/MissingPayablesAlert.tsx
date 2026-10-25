import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertCircle, ChevronUp, X } from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import type { MissingPayables } from "@/lib/types";

/** Admin dashboard: agents with no payable on receivable rules uploaded since the last dismiss (clears itself once rates exist). */
export function MissingPayablesAlert() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["missing-payables"], queryFn: () => apiGet<MissingPayables>("/commission/missing-payables") });
  const dismiss = useMutation({
    mutationFn: () => apiPost<MissingPayables>("/commission/missing-payables/dismiss", {}),
    onSuccess: (d) => {
      qc.setQueryData(["missing-payables"], d);
      toast.success("Alert dismissed — it returns with the next receivable upload");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const d = q.data;
  if (!d || d.agents.length === 0) return null;
  const shown = d.agents.slice(0, 8);
  return (
    <div role="alert" data-testid="missing-payables-alert" className="relative rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] px-4 py-3 animate-rise">
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#DC2626] text-white"><AlertCircle className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-[#DC2626]" data-testid="missing-payables-title">
            {d.agents.length} partner{d.agents.length === 1 ? "" : "s"} have no payable rate on {d.rule_count} newly uploaded receivable rule{d.rule_count === 1 ? "" : "s"}
          </p>
          <p className="text-xs text-[#0F2747]/80">These partners would be paid ₹0 on matching policies. The alert clears by itself once their payables are set.</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="missing-payables-view-details"
          className="border-[#E2E8F0] bg-white font-semibold text-[#166534] hover:bg-[#F0FDF4]">
          {open ? <><ChevronUp className="size-3.5" /> Hide Details</> : "View Details"}
        </Button>
      </div>
      {open && (
        <div className="mt-3 pl-11" data-testid="missing-payables-details">
          <ul className="grid gap-1.5 sm:grid-cols-2" data-testid="missing-payables-list">
            {shown.map((a) => (
              <li key={a.agent_id} data-testid={`missing-payables-agent-${a.agent_id}`} className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <b className="truncate text-foreground">{a.agent_label}</b>
                  <span className="shrink-0 rounded bg-red-500/10 px-1.5 py-0.5 font-mono text-red-600">{a.missing_count} missing</span>
                </div>
                <div className="truncate text-muted-foreground" title={a.receivables.join(", ")}>{a.receivables.join(", ")}</div>
              </li>
            ))}
          </ul>
          {d.agents.length > shown.length && <p className="mt-1 text-xs text-muted-foreground">+ {d.agents.length - shown.length} more partners</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <Link to="/commission?tab=agent-payables" data-testid="missing-payables-fix-link" className={buttonVariants({ size: "sm" })}>Set payables</Link>
            <Button size="sm" variant="outline" onClick={() => dismiss.mutate()} disabled={dismiss.isPending} data-testid="missing-payables-dismiss-button">
              <X className="size-3.5" /> Dismiss
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
