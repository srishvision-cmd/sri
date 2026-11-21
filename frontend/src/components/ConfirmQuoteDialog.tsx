import { useNavigate } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import type { ConfirmIn, IssuanceRequest } from "@/lib/types";

export type ConfirmSummary = { customer: string; mobile?: string | null; email?: string | null; reg: string; insurer: string; policyType?: string | null; idv?: number | null; total: number; covers: string[]; validUntil?: string | null };
const inr = (n: number | null | undefined) => (n == null ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);

/** "Confirm Selected Quote & Initiate Policy Issuance" — shows the quote being locked, then creates the Policy Issuance Request. */
export function ConfirmQuoteDialog({ open, onOpenChange, body, s }: { open: boolean; onOpenChange: (o: boolean) => void; body: ConfirmIn | null; s: ConfirmSummary | null }) {
  const nav = useNavigate();
  const go = useMutation({
    mutationFn: (b: ConfirmIn) => apiPost<IssuanceRequest>("/issuance", b),
    onSuccess: (r) => { toast.success(`Quote confirmed — ${r.number} created`); onOpenChange(false); nav(`/issuance/${r.id}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rows: [string, string][] = s ? [["Customer", s.customer], ["Registration No.", s.reg], ["Insurance Company", s.insurer], ["Policy Type", s.policyType ?? "—"],
    ["IDV", inr(s.idv)], ["Total Premium", inr(s.total)], ["Add-ons", s.covers.join(", ") || "—"], ["Customer contact", [s.mobile, s.email].filter(Boolean).join(" · ") || "— (add before sending)"],
    ["Quote validity", s.validUntil ?? "—"]] : [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="confirm-quote-dialog">
        <DialogHeader>
          <DialogTitle>Confirm Selected Quote & Initiate Policy Issuance</DialogTitle>
          <DialogDescription>This quotation is locked into a Policy Issuance Request. The original quotation and premiums are not changed; no policy is issued yet.</DialogDescription>
        </DialogHeader>
        <dl className="divide-y divide-border rounded-lg border border-border text-sm" data-testid="confirm-quote-summary">
          {rows.map(([k, v]) => <div key={k} className="grid grid-cols-[140px_1fr] gap-2 px-3 py-1.5"><dt className="text-muted-foreground">{k}</dt><dd className={k === "Total Premium" ? "font-mono text-base font-bold" : "font-medium"}>{v}</dd></div>)}
        </dl>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="confirm-quote-cancel">Back</Button>
          <Button data-testid="confirm-quote-submit" disabled={!body || go.isPending} onClick={() => body && go.mutate(body)} className="bg-[#16A34A] text-white hover:bg-[#15803D]">
            <CheckCircle2 className="size-4" /> {go.isPending ? "Confirming…" : "Confirm Quote & Initiate Policy"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
