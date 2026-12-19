import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, History, ScanText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiPut } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { CalcMeta, DocBundle, QuoteRequest, VehicleVerifyIn } from "@/lib/types";

type Rec = Record<string, unknown>;
type F = { k: string; l: string; t: "text" | "number" | "date" | "yesno" | "select"; opts?: string[]; upper?: boolean; show?: (pt: string, v: Rec) => boolean; req?: (pt: string, v: Rec) => boolean };
const has = (x: unknown) => x !== null && x !== undefined && x !== "";
const ccPt = (pt: string) => pt === "Two Wheeler" || pt === "Private Car" || pt === "PCV";

export const VFIELDS: F[] = [
  { k: "vehicle_status", l: "Vehicle Type", t: "select", opts: ["Registered", "New"], req: () => true },
  { k: "policy_type", l: "Policy Type", t: "select", opts: ["Package", "SAOD", "SATP"], req: () => true },
  { k: "reg_no", l: "Registration Number", t: "text", upper: true, req: (_, v) => v.vehicle_status !== "New" && !has(v.rto_code) },
  { k: "rto_code", l: "RTO", t: "text", upper: true, req: (_, v) => !has(v.reg_no) },
  { k: "make", l: "Make", t: "text" },
  { k: "model", l: "Model", t: "text" },
  { k: "variant", l: "Variant", t: "text" },
  { k: "fuel", l: "Fuel", t: "text" },
  { k: "electric", l: "Electric vehicle", t: "yesno", show: (pt) => pt !== "Misc D" },
  { k: "manufacture_year", l: "Manufacturing Year", t: "number", req: (_, v) => !has(v.registration_date) },
  { k: "registration_date", l: "Registration Date", t: "date" },
  { k: "cc", l: "CC (kW if electric)", t: "number", show: (pt) => ccPt(pt), req: (pt) => pt === "Two Wheeler" || pt === "Private Car" },
  { k: "seating", l: "Seating Capacity (incl. driver)", t: "number", show: (pt) => pt === "PCV" || pt === "Private Car", req: (pt) => pt === "PCV" },
  { k: "gvw", l: "GVW (kg)", t: "number", show: (pt) => pt === "GCV", req: (pt) => pt === "GCV" },
  { k: "gcv_class", l: "GCV Class (as per RC)", t: "select", opts: ["LCV", "MCV", "HCV"], show: (pt) => pt === "GCV" },
  { k: "gcv_carrier", l: "Carrier", t: "select", opts: ["Public", "Private"], show: (pt) => pt === "GCV" },
  { k: "misc_class", l: "Vehicle Classification", t: "select", opts: ["Tractor", "Other Than Tractor"], show: (pt) => pt === "Misc D", req: (pt) => pt === "Misc D" },
  { k: "idv", l: "IDV (₹)", t: "number", req: (_, v) => v.policy_type !== "SATP" },
  { k: "previous_ncb", l: "Previous NCB %", t: "select", opts: ["0", "20", "25", "35", "45", "50"] },
  { k: "claim_last_year", l: "Claim last year", t: "yesno" },
  { k: "name_transfer", l: "Name transfer", t: "yesno" },
  { k: "policy_expired", l: "Policy expired", t: "yesno" },
  { k: "expired_over_90", l: "Expired more than 90 days", t: "yesno", show: (_, v) => v.policy_expired === true },
  { k: "engine_no", l: "Engine No.", t: "text", upper: true },
  { k: "chassis_no", l: "Chassis No.", t: "text", upper: true },
];
const NUMERIC = new Set(["manufacture_year", "cc", "seating", "gvw", "idv", "previous_ncb"]);
const OCR_MAP: Record<string, string> = { reg_no: "reg_no", registration_date: "registration_date", manufacture_year: "mfg_year", make: "make", model: "model", variant: "variant",
  engine_no: "engine_no", chassis_no: "chassis_no", cc: "cc", fuel: "fuel", seating: "seating_capacity", gvw: "gvw" };

function fromOcr(k: string, raw: string): unknown {
  const s = raw.trim();
  if (k === "registration_date") { const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s); return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; }
  if (k === "manufacture_year") { const m = /(19|20)\d{2}/.exec(s); return m ? Number(m[0]) : null; }
  if (NUMERIC.has(k)) { const n = Number(s.replace(/[^\d.]/g, "")); return Number.isFinite(n) && n > 0 ? n : null; }
  return k === "reg_no" || k === "engine_no" || k === "chassis_no" ? s.toUpperCase() : s;
}

/** Inputs the calculator needs that are still blank — shown, never assumed. */
export function missingInputs(v: Rec, meta?: CalcMeta): string[] {
  const pt = String(v.product_type ?? "");
  const out: string[] = [];
  if (!pt) out.push("Product");
  if (pt && (meta?.product_subcategories?.[pt] ?? []).length && !has(v.product_code)) out.push("Product type");
  for (const f of VFIELDS) if ((!f.show || f.show(pt, v)) && f.req?.(pt, v) && !has(v[f.k])) out.push(f.l);
  return out;
}

export function VehicleVerify({ qr, bundle, meta, onChange }: { qr: QuoteRequest; bundle: DocBundle | null; meta?: CalcMeta; onChange: (r: QuoteRequest) => void }) {
  const [form, setForm] = useState<Rec>(() => ({ policy_type: "Package", ...(qr.vehicle_verified ?? qr.vehicle) }));
  const [ocrKeys, setOcrKeys] = useState<string[]>([]);
  const [showHist, setShowHist] = useState(false);
  const pt = String(form.product_type ?? "");
  const subs = pt ? meta?.product_subcategories?.[pt] ?? [] : [];
  const set = (k: string, val: unknown) => { setForm((p) => ({ ...p, [k]: val })); setOcrKeys((o) => o.filter((x) => x !== k)); };
  const ocr = (bundle?.fields ?? []).filter((f) => f.value);
  const fills = Object.entries(OCR_MAP).map(([k, ok]) => [k, ocr.find((f) => f.key === ok)?.value] as const)
    .map(([k, raw]) => [k, raw ? fromOcr(k, raw) : null] as const).filter(([k, val]) => has(val) && !has(form[k]));
  const missing = missingInputs(form, meta);
  const save = useMutation({
    mutationFn: (b: VehicleVerifyIn) => apiPut<QuoteRequest>(`/quote-requests/${qr.id}/vehicle`, b),
    onSuccess: (r) => { onChange(r); setOcrKeys([]); toast.success("Vehicle data verified"); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const orig = qr.vehicle as Rec;

  return (
    <div className="space-y-3" data-testid="qr-vehicle-verify">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-semibold text-[#0F2747]">Vehicle data</h4>
        {qr.vehicle_verified ? <span className="inline-flex items-center gap-1 rounded bg-green-100 px-1.5 py-0.5 text-[11px] font-semibold text-green-800" data-testid="qr-vehicle-verified-badge"><CheckCircle2 className="size-3" /> Verified by {qr.vehicle_verified_by_name} · {new Date(qr.vehicle_verified_at ?? "").toLocaleString("en-IN")}</span>
          : <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[11px] font-semibold text-amber-800" data-testid="qr-vehicle-unverified-badge">Not verified yet</span>}
        {fills.length > 0 && <Button size="sm" variant="outline" className="ml-auto h-7 text-xs" data-testid="qr-vehicle-fill-ocr"
          onClick={() => { setForm((p) => ({ ...p, ...Object.fromEntries(fills) })); setOcrKeys(fills.map(([k]) => k)); toast.info(`${fills.length} blank field(s) filled from the RC reading — check each one`); }}>
          <ScanText className="size-3.5" /> Fill {fills.length} blank field(s) from RC reading</Button>}
      </div>
      {missing.length > 0 && <p className="flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 p-2 text-[12px] text-amber-900" data-testid="qr-vehicle-missing">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /><span><b>Missing calculator inputs:</b> {missing.join(", ")}</span></p>}
      <div className="grid gap-x-3 gap-y-2 sm:grid-cols-2 2xl:grid-cols-3">
        <div className="space-y-0.5"><Label className="text-[11px]">Product *</Label>
          <select data-testid="qr-v-product_type" className="h-8 w-full rounded-md border border-input bg-white px-2 text-[13px]" value={pt} onChange={(e) => { set("product_type", e.target.value); set("product_code", null); }}>
            <option value="">Select</option>{(meta?.products ?? []).map((p) => <option key={p}>{p}</option>)}</select></div>
        {subs.length > 0 && <div className="space-y-0.5"><Label className="text-[11px]">Product type *</Label>
          <select data-testid="qr-v-product_code" className={cn("h-8 w-full rounded-md border bg-white px-2 text-[13px]", !has(form.product_code) ? "border-amber-400" : "border-input")} value={String(form.product_code ?? "")} onChange={(e) => set("product_code", e.target.value || null)}>
            <option value="">Select</option>{subs.map((p) => <option key={p}>{p}</option>)}</select></div>}
        {VFIELDS.filter((f) => !f.show || f.show(pt, form)).map((f) => {
          const val = form[f.k];
          const req = f.req?.(pt, form);
          const miss = req && !has(val);
          const cls = cn("h-8 text-[13px]", miss && "border-amber-400", ocrKeys.includes(f.k) && "border-[#93C5FD] bg-[#EFF6FF]");
          return (
            <div key={f.k} className="space-y-0.5">
              <Label className="text-[11px]">{f.l}{req ? " *" : ""}{ocrKeys.includes(f.k) && <span className="ml-1 text-[10px] text-[#1D4ED8]">from RC — check</span>}</Label>
              {f.t === "yesno" ? (
                <div className="flex h-8 overflow-hidden rounded-md border border-input text-[12px]">
                  {[true, false].map((b) => <button key={String(b)} type="button" data-testid={`qr-v-${f.k}-${b ? "yes" : "no"}`} onClick={() => set(f.k, b)}
                    className={cn("flex-1 transition-colors duration-150", val === b ? "bg-[#1D4ED8] font-semibold text-white" : "bg-white hover:bg-[#F1F5F9]")}>{b ? "Yes" : "No"}</button>)}
                </div>
              ) : f.t === "select" ? (
                <select data-testid={`qr-v-${f.k}`} className={cn("w-full rounded-md border border-input bg-white px-2", cls)} value={has(val) ? String(val) : ""} onChange={(e) => set(f.k, e.target.value === "" ? null : NUMERIC.has(f.k) ? Number(e.target.value) : e.target.value)}>
                  <option value="">—</option>{f.opts?.map((o) => <option key={o}>{o}</option>)}</select>
              ) : (
                <Input data-testid={`qr-v-${f.k}`} type={f.t === "date" ? "date" : f.t === "number" ? "number" : "text"} className={cn(cls, f.upper && "uppercase")} value={has(val) ? String(val) : ""}
                  onChange={(e) => set(f.k, e.target.value === "" ? null : f.t === "number" ? Number(e.target.value) : f.upper ? e.target.value.toUpperCase() : e.target.value)} />
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {qr.vehicle_history.length > 0 && <button type="button" className="inline-flex items-center gap-1 text-[12px] text-[#1D4ED8] hover:underline" data-testid="qr-vehicle-history-toggle" onClick={() => setShowHist((x) => !x)}>
          <History className="size-3.5" /> {showHist ? "Hide" : "Show"} original data & correction history ({qr.vehicle_history.length})</button>}
        <Button size="sm" className="ml-auto bg-[#16A34A] text-white hover:bg-[#15803D]" data-testid="qr-vehicle-save" disabled={save.isPending || !pt} onClick={() => save.mutate({ vehicle: form })}>
          <CheckCircle2 className="size-4" /> {qr.vehicle_verified ? "Save corrections" : "Verify vehicle data"}</Button>
      </div>
      {showHist && (
        <div className="space-y-2 rounded-lg border border-border bg-[#F8FAFC] p-2 text-[12px]" data-testid="qr-vehicle-history">
          <p><b>Originally submitted:</b> {Object.entries(orig).filter(([k, x]) => has(x) && k !== "source").map(([k, x]) => `${k.replace(/_/g, " ")}: ${String(x)}`).join(" · ")}</p>
          {qr.vehicle_history.map((h, i) => (
            <p key={i}><b>{h.by_name}</b> · {new Date(h.at).toLocaleString("en-IN")} — {Object.entries(h.changes).map(([k, [o, n]]) => `${k.replace(/_/g, " ")}: ${has(o) ? String(o) : "—"} → ${has(n) ? String(n) : "—"}`).join(", ") || "verified without changes"}</p>
          ))}
        </div>
      )}
    </div>
  );
}
