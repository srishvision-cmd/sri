import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MultiSelect } from "@/components/MultiSelect";
import { QuoteDocsPanel } from "@/components/QuoteDocsPanel";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { DocBundle, QuoteRequest, QuoteRequestIn, VehicleDetails } from "@/lib/types";

/** Quote Request — send to Backoffice (separate from the App Quote). Vehicle details come from the quotation form; documents from Step 1. */
export function QuoteRequestDialog({ open, onOpenChange, v, bundleId, setBundleId, agentId, needAgent, insurers, preselected = [], addonCovers }: {
  open: boolean; onOpenChange: (o: boolean) => void; v: VehicleDetails; bundleId: string | null; setBundleId?: (id: string | null) => void; agentId: string; needAgent: boolean; insurers: string[]; preselected?: string[]; addonCovers: string[];
}) {
  const nav = useNavigate();
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [email, setEmail] = useState("");
  const [pref, setPref] = useState<string[]>([]);
  const [addons, setAddons] = useState<string[]>([]);
  const [remarks, setRemarks] = useState("");
  const [priority, setPriority] = useState<"Normal" | "High">("Normal");
  useEffect(() => { if (open) { setName(v.customer_name ?? ""); setMobile(v.mobile ?? ""); setEmail(v.email ?? ""); setPref((p) => (p.length ? p : preselected)); } }, [open, v.customer_name, v.mobile, v.email]);  // eslint-disable-line react-hooks/exhaustive-deps
  const send = useMutation({
    mutationFn: (b: QuoteRequestIn) => apiPost<QuoteRequest>("/quote-requests", b),
    onSuccess: (r) => { toast.success(`Quote Request ${r.number} sent to Backoffice`); onOpenChange(false); nav(`/quote-requests/${r.id}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const docs = useQuery({ queryKey: ["quote-docs", bundleId], queryFn: () => apiGet<DocBundle>(`/quote-docs/${bundleId}`), enabled: !!bundleId && open });
  const nDocs = docs.data?.files.length ?? 0;  // only files the server confirmed as stored count
  const reg = (v.reg_no ?? "").trim() || (v.rto_code ?? "").trim();
  const docErr = "Please upload at least one supporting document (RC / Previous Insurance / KYC / Other Documents) before submitting the Quote Request.";
  const err = !nDocs ? docErr : needAgent && !agentId ? "Select the partner (Quote Issued for Partner) first" : !reg ? "Enter the Registration No. or RTO Code in the form" : name.trim().length < 2 ? "Enter the customer name" : !pref.length ? "Select at least one insurance company" : null;
  const vehicle = { product_type: v.product_type, product_code: v.product_code, vehicle_status: v.vehicle_status, reg_no: v.reg_no, rto_code: v.rto_code, rto_location: v.rto_location,
    registration_date: v.registration_date, manufacture_year: v.manufacture_year, make: v.make, model: v.model, variant: v.variant, fuel: v.fuel, cc: v.cc, seating: v.seating, gvw: v.gvw,
    policy_type: v.policy_type, idv: v.idv, previous_ncb: v.previous_ncb, claim_last_year: v.claim_last_year, name_transfer: v.name_transfer, previous_policy_expiry: v.previous_policy_expiry,
    engine_no: v.engine_no, chassis_no: v.chassis_no, policy_expired: v.policy_expired ?? false, expired_over_90: v.expired_over_90 ?? null,  // Policy Expired → inspection type choice after finalising
    gcv_carrier: v.gcv_carrier, pcv_kind: v.pcv_kind, electric: v.electric };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl" data-testid="qr-dialog">
        <DialogHeader>
          <DialogTitle>Quick Quote Request — send to Backoffice</DialogTitle>
          <DialogDescription>Backoffice gets the quotations from the insurers and uploads them here for you to compare. No policy is issued from this request.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1 sm:col-span-1"><Label htmlFor="qr-name">Customer name *</Label><Input id="qr-name" data-testid="qr-customer-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="qr-mobile">Mobile</Label><Input id="qr-mobile" data-testid="qr-customer-mobile" value={mobile} onChange={(e) => setMobile(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="qr-email">Email</Label><Input id="qr-email" data-testid="qr-customer-email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        </div>
        <div className="rounded-md bg-[#F8FAFC] p-2 text-[12px] text-[#334155]" data-testid="qr-vehicle-summary">
          <b>Vehicle:</b> {v.product_code ?? v.product_type} · {reg || "no Reg. No."} · {v.vehicle_status ?? "—"} · {v.policy_type}{v.make ? ` · ${v.make} ${v.model ?? ""}` : ""}{v.manufacture_year ? ` · ${v.manufacture_year}` : ""} · previous NCB {v.previous_ncb}%
          <span className="block text-[11px] text-[#64748B]">{nDocs ? `${nDocs} uploaded document(s) will be attached for Backoffice.` : "No document uploaded yet."}</span>
        </div>
        {setBundleId && <div className="max-h-[38vh] overflow-y-auto rounded-md border border-border p-2" data-testid="qr-docs-upload">
          <QuoteDocsPanel bundleId={bundleId} setBundleId={setBundleId} agentId={agentId} product={v.product_type} vehicleStatus={v.vehicle_status} />
        </div>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label>Insurance companies *</Label><MultiSelect testId="qr-insurers" options={insurers} value={pref} onChange={setPref} placeholder="Any company" /></div>
          <div className="space-y-1"><Label>Add-ons / coverage needed</Label><MultiSelect testId="qr-addons" options={addonCovers} value={addons} onChange={setAddons} placeholder="None" /></div>
        </div>
        <div className="space-y-1"><Label htmlFor="qr-remarks">Customer requirements / remarks</Label><Textarea id="qr-remarks" data-testid="qr-remarks" rows={3} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></div>
        <div className="flex items-center gap-2" role="radiogroup" aria-label="Priority">
          <span className="text-sm font-medium">Priority</span>
          {(["Normal", "High"] as const).map((p) => (
            <button key={p} type="button" role="radio" aria-checked={priority === p} data-testid={`qr-priority-${p.toLowerCase()}`} onClick={() => setPriority(p)}
              className={cn("rounded-md border px-3 py-1 text-sm transition-colors duration-150", priority === p ? (p === "High" ? "border-red-600 bg-red-600 text-white" : "border-[#1D4ED8] bg-[#1D4ED8] text-white") : "border-border bg-white")}>{p}</button>
          ))}
        </div>
        {err && <p className="text-xs text-red-600" data-testid="qr-error">{err}</p>}
        <DialogFooter>
          <Button data-testid="qr-submit" disabled={!!err || send.isPending || docs.isFetching} onClick={() => send.mutate({ agent_id: agentId || null, bundle_id: bundleId, customer: { name: name.trim(), mobile: mobile || null, email: email || null, customer_type: v.customer_type },
            vehicle, preferred_insurers: pref, addons, remarks: remarks || null, priority })}><Send className="size-4" /> {send.isPending ? "Sending…" : "Send to Backoffice"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
