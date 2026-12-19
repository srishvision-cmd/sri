import { Fragment, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Calculator, ChevronDown, ExternalLink, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { MultiSelect } from "@/components/MultiSelect";
import { apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { eligibleList } from "@/lib/types";
import { VFIELDS, missingInputs } from "@/components/qr/VehicleVerify";
import { inr } from "@/components/qr/qrMeta";
import type { CalcMeta, CalcSaveIn, CalcSaveOut, InsurerInputs, InsurerQuote, PreviewOut, QuoteRequest } from "@/lib/types";

type Row = { insurer: string; od_discount_percent: number | null; basic_od_override: number | null; selected_addons: string[]; pa_owner: boolean };
const STATUS_WORD: Record<string, string> = { ok: "Complete", declined: "Declined", restricted: "Restricted", ineligible: "Not eligible", incomplete: "Incomplete" };
const LINES: [string, string][] = [["base_od", "Basic OD (tariff / portal)"], ["gvw_loading", "GVW loading"], ["capacity_loading", "Capacity loading"], ["kit_od", "CNG/LPG kit OD"], ["basic_od", "Adjusted Basic OD"],
  ["od_discount", "OD discount"], ["ncb", "NCB"], ["imt23", "IMT 23"], ["net_od", "Net OD"], ["tp", "Third Party"], ["tppd_discount", "TPPD discount"], ["kit_tp", "Kit TP"], ["pa_owner", "PA to Owner"],
  ["unnamed_pa", "Unnamed PA"], ["paid_driver", "LL Paid Driver"], ["ll_employees", "LL Employees"], ["addons", "Add-ons"], ["gst_od", "GST on OD"], ["gst_tp", "GST on TP"], ["gst", "GST total"], ["final_premium", "Final premium"]];
const VEH_KEYS = new Set([...VFIELDS.map((f) => f.k), "product_type", "product_code", "zone", "pcv_kind", "gvw_actual", "hazardous", "ex_showroom", "cng_kit", "kit_type", "kit_idv"]);

const full = (r: Row): InsurerInputs => ({ insurer: r.insurer, od_discount_percent: r.od_discount_percent, basic_od_override: r.basic_od_override, selected_addons: r.selected_addons,
  addon_premiums: {}, addon_availability: {}, pa_owner: r.pa_owner, unnamed_pa: false, unnamed_pa_si: 100000, tppd_restricted: false, ll_paid_driver: true, override_decline: false });

/** Method A — premium from the EXISTING GI-MIS calculator (/calculator/preview + a saved calculator quotation). Nothing is calculated here. */
export function CalcPanel({ qr, meta, onChange, onGoDetails }: { qr: QuoteRequest; meta?: CalcMeta; onChange: (r: QuoteRequest) => void; onGoDetails: () => void }) {
  const v = qr.vehicle_verified;
  const pt = String(v?.product_type ?? "");
  const code = (v?.product_code as string | null | undefined) ?? null;
  const today = new Date().toISOString().slice(0, 10);
  const okFor = (n: string) => {
    const l = eligibleList(meta?.eligibility, pt, code);
    const r = meta?.insurers.find((i) => i.name === n)?.restriction;
    const blocked = r && r.effective_from <= today && (r.scope === "global" || r.product_types.includes(pt as never));
    return (l === null || l.includes(n)) && !blocked;
  };
  const opts = (meta?.insurers ?? []).map((i) => i.name).filter(okFor);
  const paDefault = qr.customer.customer_type !== "Corporate";
  const [rows, setRows] = useState<Row[]>(() => qr.preferred_insurers.map((n) => ({ insurer: n, od_discount_percent: null, basic_od_override: null, selected_addons: [], pa_owner: paDefault })));
  const [result, setResult] = useState<InsurerQuote[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const setRow = (n: string, p: Partial<Row>) => { setRows((rs) => rs.map((r) => (r.insurer === n ? { ...r, ...p } : r))); setResult(null); };
  const pickInsurers = (names: string[]) => { setRows((rs) => names.map((n) => rs.find((r) => r.insurer === n) ?? { insurer: n, od_discount_percent: null, basic_od_override: null, selected_addons: [], pa_owner: paDefault })); setResult(null); };
  const missing = v ? missingInputs(v, meta) : [];
  const vehicle = v ? { ...Object.fromEntries(Object.entries(v).filter(([k]) => VEH_KEYS.has(k))), customer_name: qr.customer.name, mobile: qr.customer.mobile ?? null, email: qr.customer.email ?? null, customer_type: qr.customer.customer_type } : null;
  const calc = useMutation({
    mutationFn: () => apiPost<PreviewOut>("/calculator/preview", { vehicle, insurers: rows.map(full), agent_id: qr.agent_id }),
    onSuccess: (r) => setResult(r.quotes), onError: (e) => toast.error(errorMessage(e)),
  });
  const save = useMutation({
    mutationFn: (b: CalcSaveIn) => apiPost<CalcSaveOut>(`/quote-requests/${qr.id}/calculations`, b),
    onSuccess: (r) => {
      onChange(r.request); setResult(null);
      if (r.saved.length) toast.success(`Saved ${r.calc_number} · ${r.saved.join(", ")} — marked Internally Calculated (not insurer-approved)`);
      r.skipped.forEach((s) => toast.warning(`${s.insurer}: ${s.status} — ${s.reasons.slice(0, 2).join("; ")}`));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!v) return (
    <div className="rounded-lg border border-dashed border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" data-testid="qr-calc-needs-vehicle">
      Verify the vehicle data first — the calculator uses the verified details only.
      <Button size="sm" variant="outline" className="ml-2 h-7" data-testid="qr-calc-go-details" onClick={onGoDetails}>Open Request Details</Button>
    </div>
  );
  const okCount = (result ?? []).filter((q) => q.status === "ok").length;

  return (
    <div className="space-y-3" data-testid="qr-calc-panel">
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
        <span className="rounded bg-[#EFF6FF] px-1.5 py-0.5 font-semibold text-[#1D4ED8]">{code ?? pt}</span>
        <span>{[v.reg_no ?? v.rto_code, v.make, v.model, v.manufacture_year, v.policy_type].filter(Boolean).join(" · ")}</span>
        <span>· uses existing calculator rates, rules & master data</span>
      </div>
      {missing.length > 0 && <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[12px] text-amber-900" data-testid="qr-calc-missing">
        <b>Missing calculator inputs:</b> {missing.join(", ")} — <button type="button" className="underline" onClick={onGoDetails}>complete them in Request Details</button>. Insurers will show Incomplete until then.</p>}
      <div className="space-y-1"><span className="text-[11px] text-muted-foreground">Insurance companies</span>
        <MultiSelect testId="qr-calc-insurers" value={rows.map((r) => r.insurer)} onChange={pickInsurers} options={[...new Set([...opts, ...rows.map((r) => r.insurer)])]} placeholder="Select insurance companies" /></div>
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-[12px]" data-testid="qr-calc-inputs">
            <thead className="bg-[#F8FAFC] text-left text-[11px] text-muted-foreground"><tr><th className="px-2 py-1.5 font-medium">Insurer</th><th className="px-2 py-1.5 font-medium">OD discount %</th><th className="px-2 py-1.5 font-medium">Portal Basic OD (₹, optional)</th><th className="px-2 py-1.5 font-medium">Add-ons</th><th className="px-2 py-1.5 font-medium">PA to Owner</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.insurer} className="border-t border-border/60" data-testid={`qr-calc-row-${r.insurer}`}>
                  <td className="px-2 py-1.5 font-medium">{r.insurer}{!okFor(r.insurer) && <div className="text-[10px] text-red-600">Not enabled / restricted for this product</div>}</td>
                  <td className="px-2 py-1.5"><Input type="number" min={0} max={95} className="h-7 w-24 text-[12px]" data-testid={`qr-calc-od-${r.insurer}`} value={r.od_discount_percent ?? ""} onChange={(e) => setRow(r.insurer, { od_discount_percent: e.target.value === "" ? null : Number(e.target.value) })} /></td>
                  <td className="px-2 py-1.5"><Input type="number" min={0} className="h-7 w-32 text-[12px]" data-testid={`qr-calc-basic-od-${r.insurer}`} value={r.basic_od_override ?? ""} onChange={(e) => setRow(r.insurer, { basic_od_override: e.target.value === "" ? null : Number(e.target.value) })} /></td>
                  <td className="px-2 py-1.5"><MultiSelect testId={`qr-calc-addons-${r.insurer}`} className="w-48" value={r.selected_addons} onChange={(x) => setRow(r.insurer, { selected_addons: x })} options={meta?.addon_covers ?? []} placeholder="None" /></td>
                  <td className="px-2 py-1.5"><Checkbox data-testid={`qr-calc-pa-${r.insurer}`} checked={r.pa_owner} onCheckedChange={(c) => setRow(r.insurer, { pa_owner: !!c })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" data-testid="qr-calc-calculate" disabled={!rows.length || calc.isPending} onClick={() => calc.mutate()}><Calculator className="size-4" /> {calc.isPending ? "Calculating…" : "Calculate Premium"}</Button>
        <Button size="sm" className="bg-[#16A34A] text-white hover:bg-[#15803D]" data-testid="qr-calc-save" disabled={!result || !okCount || save.isPending} onClick={() => save.mutate({ insurers: rows.map(full) })}>
          <Save className="size-4" /> Save Calculation{okCount ? ` (${okCount})` : ""}</Button>
        <span className="text-[11px] text-muted-foreground">Change any input → Calculate again (recalculation) before saving.</span>
      </div>
      {result && (
        <div className="overflow-x-auto rounded-lg border border-border" data-testid="qr-calc-result">
          <table className="w-full text-[12px]">
            <thead className="bg-[#F8FAFC] text-left text-[11px] text-muted-foreground"><tr>{["", "Insurer", "Status", "Net OD", "TP", "Add-ons", "GST", "Final premium"].map((h, i) => <th key={i} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {result.map((q) => (
                <Fragment key={q.insurer}>
                  <tr className="cursor-pointer border-t border-border/60 hover:bg-[#F8FAFC]" data-testid={`qr-calc-result-${q.insurer}`} onClick={() => setOpen(open === q.insurer ? null : q.insurer)}>
                    <td className="px-2 py-1.5"><ChevronDown className={cn("size-3.5 transition-transform duration-150", open === q.insurer && "rotate-180")} /></td>
                    <td className="px-2 py-1.5 font-medium">{q.insurer}</td>
                    <td className="px-2 py-1.5"><span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", q.status === "ok" ? "bg-green-100 text-green-800" : "bg-[#FEE2E2] text-red-700")}>{STATUS_WORD[q.status] ?? q.status}</span>
                      {q.status !== "ok" && <div className="mt-0.5 text-[10px] text-red-700">{q.reasons.slice(0, 3).join("; ")}</div>}</td>
                    <td className="px-2 py-1.5 font-mono">{q.status === "ok" ? inr(q.breakdown.net_od) : "—"}</td><td className="px-2 py-1.5 font-mono">{q.status === "ok" ? inr(q.breakdown.tp) : "—"}</td>
                    <td className="px-2 py-1.5 font-mono">{q.status === "ok" ? inr(q.breakdown.addons) : "—"}</td><td className="px-2 py-1.5 font-mono">{q.status === "ok" ? inr(q.breakdown.gst) : "—"}</td>
                    <td className="px-2 py-1.5 font-mono font-bold">{q.status === "ok" ? inr(q.breakdown.final_premium) : "—"}</td>
                  </tr>
                  {open === q.insurer && q.status === "ok" && (
                    <tr className="bg-[#F8FAFF]"><td colSpan={8} className="px-3 py-2" data-testid={`qr-calc-breakup-${q.insurer}`}>
                      <div className="grid gap-x-6 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-3">
                        {LINES.filter(([k]) => Number((q.breakdown as unknown as Record<string, number>)[k] ?? 0) !== 0).map(([k, l]) => (
                          <div key={k} className={cn("flex justify-between", k === "final_premium" && "font-bold")}><span className="text-muted-foreground">{l}</span><span className="font-mono">{inr((q.breakdown as unknown as Record<string, number>)[k])}</span></div>
                        ))}
                        {Object.entries(q.breakdown.addon_lines ?? {}).map(([k, x]) => <div key={k} className="flex justify-between text-[11px]"><span className="text-muted-foreground">· {k}</span><span className="font-mono">{inr(x)}</span></div>)}
                      </div>
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {qr.quotes.some((q) => q.calc_id) && (
        <p className="text-[11px] text-muted-foreground">Saved calculations: {[...new Map(qr.quotes.filter((q) => q.calc_id).map((q) => [q.calc_id, q.calc_number])).entries()].map(([id, n]) => (
          <a key={id} href={`/calculator/compare?id=${id}`} target="_blank" rel="noreferrer" className="mr-2 inline-flex items-center gap-0.5 font-mono text-[#1D4ED8] hover:underline" data-testid={`qr-calc-open-${n}`}>{n}<ExternalLink className="size-3" /></a>
        ))} (open in the full calculator for advanced inputs)</p>
      )}
    </div>
  );
}
