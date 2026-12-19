import { useState } from "react";
import { cn } from "@/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, CheckCircle2, FileDown, Plus, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SimpleSelect } from "@/components/SimpleSelect";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiDelete, apiGet, apiGetDownload, apiGetOpen, apiPost, apiPut, apiUpload } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { EligibilityIn, EligibilityRow, GcvRuleFlag, GcvRuleImportOut, BulkRateResult, CoverageRow, RuleTestOut, VehicleDetails, CalcAuditEntry, CalcInsurer, CalcInsurerIn, CalcMeta, CalcProduct, CommissionMasters, CalcSettings, MasterIn, MasterKind, MasterRow } from "@/lib/types";
import { productLabel } from "@/lib/productNames";
import { PaMissing } from "@/components/PaMissing";

type Src = "ages" | "fuels" | "makes" | "subcats" | "covers" | "models";
type F = { key: string; label: string; type: "text" | "number" | "bool" | "list" | "select" | "multi"; options?: string[]; src?: Src; allowNew?: boolean; show?: (form: Record<string, unknown>) => boolean };
const P = ["Two Wheeler", "Private Car", "PCV", "GCV", "Misc D"];
const COVERS = ["Nil Depreciation", "Consumables", "Engine Protector", "Tyre Cover", "Return to Invoice", "Key Replacement", "Roadside Assistance"];
const prod: F = { key: "product_type", label: "Product", type: "select", options: P };
const insF: F = { key: "insurer", label: "Insurer", type: "select" };
type Kind = Exclude<MasterKind, "rto_declines" | "unnamed_pa_rates">;  // Unnamed PA is the global rule in GST / PA / TPPD Rules
const FIELDS: Record<Kind, { title: string; fields: F[] }> = {
  od_discounts: { title: "OD Discount", fields: [insF, { ...prod, label: "Product (blank = all)", options: ["", ...P] }, { key: "name", label: "Rule name", type: "text" },
    { key: "products", label: "Grid products (blank = all)", type: "multi", src: "subcats" }, { key: "rtos", label: "RTOs (TN / TN09, comma)", type: "list" }, { key: "ncb", label: "NCB", type: "select", options: ["any", "with", "without"] },
    { key: "ncb_exact", label: "Exact NCB % (blank = any)", type: "select", options: ["", "20", "25", "35", "45", "50"], show: (f) => f.ncb !== "without" },
    { key: "makes", label: "Makes (blank = all)", type: "multi", src: "makes" }, { key: "model", label: "Model (blank = all)", type: "select", src: "models" }, { key: "fuel_types", label: "Fuel (blank = all)", type: "multi", src: "fuels" },
    { key: "vehicle_ages", label: "Age bands (blank = all)", type: "multi", src: "ages" }, { key: "cover", label: "Cover", type: "select", options: ["any", "package", "saod", "satp"] },
    { key: "cc_min", label: "CC from", type: "number" }, { key: "cc_max", label: "CC to", type: "number" }, { key: "gvw_min", label: "GVW from", type: "number" }, { key: "gvw_max", label: "GVW to", type: "number" },
    { key: "discount_percent", label: "OD Discount %", type: "number" }, { key: "source", label: "Source", type: "text" }] },
  pa_owner_rates: { title: "PA to Owner (company-wise)", fields: [insF, { ...prod, label: "Product (blank = All)", options: ["", ...P] }, { key: "premium", label: "PA to Owner premium ₹", type: "number" }] },
  tppd_discounts: { title: "TPPD Discount", fields: [{ ...insF, label: "Insurer (blank = all)" }, prod, { key: "segment", label: "Segment (3W / Taxi / Bus / Public…)", type: "text" },
    { key: "tppd_limit", label: "TPPD limit ₹", type: "select", options: ["6000"] }, { key: "discount", label: "Discount ₹", type: "number" }] },
  addon_rates: { title: "Add-on Rates", fields: [insF, prod, { key: "cover", label: "Add-on name", type: "text" }, { key: "availability", label: "Availability", type: "select", options: ["available", "not_available", "unknown"] },
    { key: "rate_percent_idv", label: "% of IDV", type: "number" }, { key: "flat_amount", label: "Flat ₹", type: "number" }, { key: "max_age", label: "Max age", type: "number" }] },
  addon_bundles: { title: "Add-on Bundles", fields: [insF, prod, { key: "name", label: "Bundle name", type: "text" }, { key: "covers", label: "Included covers", type: "multi", src: "covers", allowNew: true },
    { key: "rate_percent_idv", label: "% of IDV", type: "number" }, { key: "flat_amount", label: "Flat ₹", type: "number" }] },
  make_models: { title: "Make & Model", fields: [prod, { key: "make", label: "Make *", type: "select", src: "makes" }, { key: "model", label: "Model *", type: "text" }, { key: "variant", label: "Variant", type: "text" },
    { key: "cc", label: "CC / kW", type: "number" }, { key: "fuel", label: "Fuel type *", type: "select", src: "fuels" },
    { key: "gvw", label: "GVW (kg) *", type: "number", show: (f) => f.product_type === "GCV" }, { key: "seating", label: "Seating capacity *", type: "number", show: (f) => f.product_type === "PCV" },
    { key: "default_idv", label: "Default IDV", type: "number" }] },
  eligibility: { title: "Vehicle Eligibility", fields: [{ ...insF, options: undefined }, prod, { key: "max_age", label: "Max age (yrs)", type: "number" }, { key: "min_cc", label: "Min CC", type: "number" },
    { key: "max_cc", label: "Max CC", type: "number" }, { key: "max_gvw", label: "Max GVW", type: "number" }, { key: "note", label: "Note", type: "text" }] },
  od_rates: { title: "OD Tariff Rates", fields: [prod, { key: "zone", label: "Zone", type: "select", options: ["A", "B", "C"] }, { key: "segment", label: "Segment", type: "text" },
    { key: "min_cc", label: "CC >", type: "number" }, { key: "max_cc", label: "CC ≤", type: "number" }, { key: "min_age", label: "Age ≥", type: "number" }, { key: "max_age", label: "Age <", type: "number" },
    { key: "rate_percent", label: "Rate % of IDV", type: "number" }, { key: "term_years", label: "OD term (years)", type: "select", options: ["1", "3", "5"] },
    { ...insF, label: "Insurer (long-term; blank = all)" }, { key: "min_passengers", label: "PCV passengers >", type: "number" }, { key: "max_passengers", label: "PCV passengers ≤", type: "number" },
    { key: "gcv_3w", label: "GCV 3-Wheeler (blank = any)", type: "bool" }, { key: "electric", label: "Electric only (blank = any; PCV 3W: E-Rickshaw)", type: "bool" }] },
  rto_zones: { title: "RTO Zone Master", fields: [{ key: "products", label: "Products (own zone per product)", type: "multi", options: ["Private Car", "Two Wheeler", "GCV", "GCV 3W", "PCV", "Misc D", "Tractor"] },
    { key: "state", label: "State", type: "text" }, { key: "rto_code", label: "RTO Code (e.g. TN01)", type: "text" }, { key: "rto_name", label: "RTO Name", type: "text" },
    { key: "city", label: "City / District", type: "text" }, { key: "zone", label: "Zone", type: "select", options: ["A", "B", "C"] }] },
  pcv_capacity_loadings: { title: "PCV Carrying Capacity Loading", fields: [{ ...insF, label: "Insurer (blank = all)" }, { key: "segments", label: "PCV kinds (comma; blank = all)", type: "list" },
    { key: "min_passengers", label: "Passengers above", type: "number" }, { key: "max_passengers", label: "Passengers up to", type: "number" },
    { key: "amount", label: "Loading ₹", type: "number" }, { key: "note", label: "Note / source", type: "text" }] },
  gvw_loadings: { title: "GVW Loading (GCV OD)", fields: [{ ...insF, label: "Insurer (blank = all)" }, { key: "threshold_kg", label: "Free up to GVW (kg)", type: "number" },
    { key: "step_kg", label: "Per every (kg) or part", type: "number" }, { key: "amount_per_step", label: "Loading ₹ per step", type: "number" }, { key: "note", label: "Note / source", type: "text" }] },
  gcv_insurer_rules: { title: "GCV Insurer Rules", fields: [insF, { key: "gcv_class", label: "GCV class (blank = any)", type: "select", options: ["", "LCV", "MCV", "HCV"] },
    { key: "min_gvw", label: "GVW min kg (incl.)", type: "number" }, { key: "max_gvw", label: "GVW max kg (incl., blank = no limit)", type: "number" },
    { key: "rto_condition", label: "State / RTO (blank = any)", type: "list" }, { key: "min_age", label: "Age min yrs", type: "number" }, { key: "max_age", label: "Age max yrs", type: "number" },
    { key: "makes", label: "Makes (blank = any)", type: "list" }, { key: "ncb", label: "NCB", type: "select", options: ["any", "with", "without"] },
    { key: "hazardous", label: "Hazardous use", type: "select", options: ["any", "yes", "no"] }, { key: "source_percent", label: "Sheet % (e.g. DIS %) — not applied", type: "text" },
    { key: "remarks", label: "Remarks (as in sheet) — not applied", type: "text" }, { key: "source", label: "Source sheet / version", type: "text" }] },
  tp_rates: { title: "TP / Statutory Rates", fields: [prod, { key: "label", label: "Label", type: "text" }, { key: "segment", label: "Segment", type: "text" }, { key: "electric", label: "Electric", type: "bool" },
    { key: "min_cc", label: "CC/kW >", type: "number" }, { key: "max_cc", label: "CC/kW ≤", type: "number" }, { key: "min_gvw", label: "GVW >", type: "number" }, { key: "max_gvw", label: "GVW ≤", type: "number" },
    { key: "min_seats", label: "Seats ≥", type: "number" }, { key: "max_seats", label: "Seats ≤", type: "number" }, { key: "premium", label: "TP ₹", type: "number" }, { key: "per_passenger", label: "Per passenger ₹", type: "number" },
    { key: "term_years", label: "TP term (years)", type: "number" }] },
};
const today = () => new Date().toISOString().slice(0, 10);
const onError = (e: unknown) => toast.error(errorMessage(e));

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block space-y-1 text-xs text-slate-600"><span>{label}</span>{children}</label>;
}

const firstOf = (x: unknown) => (Array.isArray(x) && x.length ? String(x[0]) : null);

function RuleTest({ rule, onClose }: { rule: MasterRow; onClose: () => void }) {
  const meta = useQuery({ queryKey: ["calc-meta"], queryFn: () => apiGet<CalcMeta>("/calculator/meta") });
  const d = rule.data as Record<string, unknown>;
  const pt = (d.product_type as CalcProduct) ?? "Private Car";
  const subs = meta.data?.product_subcategories?.[pt] ?? [];
  const mid = (lo: unknown, hi: unknown, dflt: number) => (hi != null ? Number(hi) : lo != null ? Number(lo) + 1 : dflt);
  const [v, setV] = useState<VehicleDetails>({
    product_type: pt, product_code: firstOf(d.products) ?? null, customer_name: "Rule test", reg_no: `${firstOf(d.rtos) ?? "TN09"}AB1234`,
    manufacture_year: new Date().getFullYear() - 3, fuel: firstOf(d.fuel_types), make: firstOf(d.makes), model: (d.model as string) ?? null,
    cc: pt === "GCV" || pt === "Misc D" ? null : mid(d.cc_min, d.cc_max, pt === "Two Wheeler" ? 110 : 1197), gvw: pt === "GCV" ? mid(d.gvw_min, d.gvw_max, 7500) : null,
    seating: pt === "PCV" ? mid(d.seating_min, d.seating_max, 5) : null, idv: 500000, previous_ncb: d.ncb_exact != null && d.ncb_exact !== "" ? ({ 20: 0, 25: 20, 35: 25, 45: 35, 50: 45 } as Record<number, number>)[Number(d.ncb_exact)] ?? 0 : d.ncb === "with" ? 20 : 0, claim_last_year: d.ncb === "without",
    customer_type: "Individual", policy_type: "Package", electric: false, pcv_kind: "Taxi", gcv_carrier: "Public",
  } as VehicleDetails);
  const set = <K extends keyof VehicleDetails>(k: K, x: VehicleDetails[K]) => setV((p) => ({ ...p, [k]: x }));
  const n = (s: string) => (s === "" ? null : Number(s));
  const run = useMutation({ mutationFn: () => apiPost<RuleTestOut>(`/calculator/masters/od_discounts/${rule.id}/test`, { vehicle: { ...v, product_code: v.product_code || subs[0] } }), onError });
  const r = run.data;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl sm:max-w-2xl" data-testid="rule-test-dialog">
        <DialogHeader><DialogTitle>Test rule: {String(d.name ?? `${d.discount_percent}%`)} · {String(d.insurer)} · {pt}</DialogTitle></DialogHeader>
        <p className="text-xs text-slate-500">Sample vehicle pre-filled from the rule — change any value and press Test. Uses the same matching as a real quote; nothing is saved.</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <F label="Product Sub Category"><SimpleSelect testId="rule-test-subcat" className="w-full" value={v.product_code || subs[0] || ""} onChange={(x) => set("product_code", x)} placeholder="Sub category" options={subs.map((x) => ({ value: x, label: x }))} /></F>
          <F label="Registration No."><Input data-testid="rule-test-reg" className="h-8" value={v.reg_no ?? ""} onChange={(e) => set("reg_no", e.target.value.toUpperCase())} /></F>
          <F label="Manufacturing Year"><Input data-testid="rule-test-year" type="number" className="h-8" value={v.manufacture_year ?? ""} onChange={(e) => set("manufacture_year", n(e.target.value))} /></F>
          {pt !== "GCV" && pt !== "Misc D" && <F label="CC"><Input data-testid="rule-test-cc" type="number" className="h-8" value={v.cc ?? ""} onChange={(e) => set("cc", n(e.target.value))} /></F>}
          {pt === "GCV" && <F label="GVW (kg)"><Input data-testid="rule-test-gvw" type="number" className="h-8" value={v.gvw ?? ""} onChange={(e) => set("gvw", n(e.target.value))} /></F>}
          {pt === "PCV" && <F label="Seating (RC)"><Input data-testid="rule-test-seating" type="number" className="h-8" value={v.seating ?? ""} onChange={(e) => set("seating", n(e.target.value))} /></F>}
          <F label="Fuel"><SimpleSelect testId="rule-test-fuel" className="w-full" value={v.fuel ?? ""} onChange={(x) => set("fuel", x || null)} allLabel="—" placeholder="Fuel" options={["Petrol", "Diesel", "CNG", "LPG", "Electric", "Hybrid"].map((x) => ({ value: x, label: x }))} /></F>
          <F label="Make"><Input data-testid="rule-test-make" className="h-8" value={v.make ?? ""} onChange={(e) => set("make", e.target.value || null)} /></F>
          <F label="Model"><Input data-testid="rule-test-model" className="h-8" value={v.model ?? ""} onChange={(e) => set("model", e.target.value || null)} /></F>
          <F label="Previous NCB %"><Input data-testid="rule-test-ncb" type="number" className="h-8" value={v.previous_ncb} onChange={(e) => set("previous_ncb", Number(e.target.value || 0))} /></F>
          <label className="flex items-center gap-2 pt-5 text-xs"><Checkbox data-testid="rule-test-claim" checked={v.claim_last_year} onCheckedChange={(c) => set("claim_last_year", !!c)} /> Claim last year</label>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" data-testid="rule-test-run" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? "Testing…" : "Test"}</Button>
          <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
        </div>
        {r && (
          <div data-testid="rule-test-result" className={r.matched ? "rounded-md border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-900" : "rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-800"}>
            <p className="font-semibold">{r.matched ? `MATCH — ${r.discount_percent}% OD discount applies` : "NO MATCH — failed condition(s):"}</p>
            {!r.matched && <ul className="ml-4 list-disc">{r.failures.map((f) => <li key={f}>{f}</li>)}</ul>}
            <p className="mt-1 text-slate-600">Vehicle: {productLabel(r.product_code)} · {r.policy_type} · age {r.vehicle_age} yrs</p>
            <p className="text-slate-600" data-testid="rule-test-ncb-class">NCB used for rule matching: previous {v.previous_ncb}%{v.claim_last_year ? " + claim" : ", no claim"} → <b>current eligible NCB {r.ncb_percent}%</b> → <b data-testid="rule-test-ncb-class-label" className={r.ncb_percent > 0 ? "text-emerald-700" : "text-slate-800"}>{r.ncb_percent > 0 ? "With NCB" : "Without NCB"}</b> ({r.ncb_note})</p>
            <p className="text-slate-600" data-testid="rule-test-winner">A real quote would use: {r.winning_rule ? <b>{r.winning_rule}</b> : "no rule (manual insurer % needed)"}{r.matched && r.winning_rule && r.winning_rule !== String(d.name ?? "") ? " — a more specific / newer rule wins over this one" : ""}</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function MasterTable({ kind, insurers }: { kind: Kind; insurers: string[] }) {
  const qc = useQueryClient();
  const { title, fields } = FIELDS[kind];
  const rows = useQuery({ queryKey: ["calc-master", kind], queryFn: () => apiGet<MasterRow[]>(`/calculator/masters/${kind}`) });
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [eff, setEff] = useState(today());
  const [effTo, setEffTo] = useState("");
  const [testing, setTesting] = useState<MasterRow | null>(null);
  const metaQ = useQuery({ queryKey: ["calc-meta"], queryFn: () => apiGet<CalcMeta>("/calculator/meta") });
  const allCovers = metaQ.data?.addon_covers ?? COVERS;
  const cm = useQuery({ queryKey: ["commission-masters"], queryFn: () => apiGet<CommissionMasters>("/commission/masters"), staleTime: Infinity });
  const mmQ = useQuery({ queryKey: ["calc-master", "make_models"], queryFn: () => apiGet<MasterRow[]>("/calculator/masters/make_models"), enabled: kind === "od_discounts" || kind === "make_models" });
  const pt = String(form.product_type ?? "");
  const uniq = (a: string[]) => [...new Set(a.filter(Boolean))];
  const mmRows = (mmQ.data ?? []).filter((r) => r.active && (!pt || r.data.product_type === pt));
  const pickedMakes = Array.isArray(form.makes) ? (form.makes as string[]) : [];
  const srcOpts = (src: Src): string[] => {
    const c = cm.data;
    if (src === "covers") return allCovers;
    if (src === "ages") return c?.age_bands ?? [];
    if (src === "subcats") return pt ? metaQ.data?.product_subcategories?.[pt] ?? [] : uniq(Object.values(metaQ.data?.product_subcategories ?? {}).flat());
    if (src === "fuels") return pt && c?.fuel_by_type[pt] ? c.fuel_by_type[pt] : uniq([...(c?.fuel_types ?? []), ...Object.values(c?.fuel_by_type ?? {}).flat()]);
    if (src === "makes") return uniq([...(pt ? c?.makes[pt] ?? [] : Object.values(c?.makes ?? {}).flat()), ...mmRows.map((r) => String(r.data.make ?? ""))]).sort();
    return uniq(mmRows.filter((r) => !pickedMakes.length || pickedMakes.includes(String(r.data.make))).map((r) => String(r.data.model ?? ""))).sort();
  };
  const visible = fields.filter((f) => !f.show || f.show(form));
  const [editing, setEditing] = useState<string | null>(null);
  const [newCover, setNewCover] = useState("");
  const refresh = () => { qc.invalidateQueries({ queryKey: ["calc-meta"] }); qc.invalidateQueries({ queryKey: ["calc-master", kind] }); setForm({}); setEditing(null); };
  const listKeys = new Set(fields.filter((f) => f.type === "list").map((f) => f.key));
  // list fields are typed as free text ("Nil Depreciation, Consumables") and split only when saving
  const hidden = new Set(fields.filter((f) => f.show && !f.show(form)).map((f) => f.key));
  const clean = () => Object.fromEntries(Object.entries(form).filter(([k]) => !hidden.has(k)).map(([k, v]) => [k, listKeys.has(k) && typeof v === "string" ? v.split(",").map((x) => x.trim()).filter(Boolean) : v])
    .filter(([, v]) => v !== "" && v !== null && v !== undefined));
  const save = useMutation({
    mutationFn: () => { const b: MasterIn = { data: clean(), effective_from: eff, effective_to: effTo || null, active: true }; return editing ? apiPut<MasterRow>(`/calculator/masters/${kind}/${editing}`, b) : apiPost<MasterRow>(`/calculator/masters/${kind}`, b); },
    onSuccess: () => { refresh(); toast.success(`${title} saved`); }, onError,
  });
  const off = useMutation({ mutationFn: (id: string) => apiDelete<MasterRow>(`/calculator/masters/${kind}/${id}`), onSuccess: () => { refresh(); toast.success("Row deactivated"); }, onError });
  const input = (f: F) => {
    const val = form[f.key];
    if (f.type === "bool") return <Checkbox data-testid={`master-${kind}-${f.key}`} checked={!!val} onCheckedChange={(c) => setForm((p) => ({ ...p, [f.key]: !!c }))} />;
    if (f.type === "select" || f.key === "insurer") {
      const cur = String(val ?? "");
      const base = f.key === "insurer" ? (kind === "tppd_discounts" || kind === "eligibility" || kind === "od_rates" || kind === "gvw_loadings" || kind === "pcv_capacity_loadings" ? ["", ...insurers] : insurers) : f.src ? [...(kind === "od_discounts" ? [""] : []), ...srcOpts(f.src)] : f.options ?? [];
      const opts = cur && !base.includes(cur) ? [...base, cur] : base;
      return <SimpleSelect testId={`master-${kind}-${f.key}`} className="w-full" value={String(val ?? "")} onChange={(x) => setForm((p) => ({ ...p, [f.key]: x }))} placeholder={f.label} options={opts.map((o) => ({ value: o, label: o || "All" }))} />;
    }
    const sugg = f.key === "cover" || (kind === "addon_bundles" && f.key === "covers") ? `master-${kind}-${f.key}-list` : undefined;
    return (
      <>
        <Input data-testid={`master-${kind}-${f.key}`} type={f.type === "number" ? "number" : "text"} className="h-9" list={sugg}
          placeholder={f.key === "cover" ? "Pick or type a new add-on name" : f.type === "list" ? (f.key === "rtos" ? "e.g. TN09, TN10 (blank = all)" : "Separate with commas") : undefined}
          value={Array.isArray(val) ? val.join(", ") : String(val ?? "")}
          onChange={(e) => setForm((p) => ({ ...p, [f.key]: f.type === "number" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value }))} />
        {sugg && <datalist id={sugg}>{allCovers.map((c) => <option key={c} value={c} />)}</datalist>}
      </>
    );
  };
  const multiPicker = (f: F) => {
    const raw = form[f.key];
    const picked = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(",").map((x) => x.trim()).filter(Boolean) : [];
    const src = f.options ?? srcOpts(f.src ?? "covers");
    const opts = [...src, ...picked.filter((c) => !src.includes(c))];
    const item = f.key === "covers" ? "cover" : f.key;
    const toggle = (c: string, on: boolean) => setForm((p) => ({ ...p, [f.key]: on ? [...picked, c] : picked.filter((x) => x !== c) }));
    const addNew = () => {
      const n = newCover.trim();
      if (!n) return;
      const existing = opts.find((c) => c.toLowerCase() === n.toLowerCase());
      if (!picked.includes(existing ?? n)) toggle(existing ?? n, true);
      setNewCover("");
    };
    return (
      <div key={f.key} className="col-span-full space-y-1 text-xs text-slate-600" data-testid={`master-${kind}-${f.key}-picker`}>
        <div className="flex items-center justify-between">
          <span>{f.label} <span className="text-slate-400">({picked.length ? `${picked.length} selected` : f.allowNew ? "0 selected" : "none = all"})</span></span>
          <span className="flex gap-2">
            <button type="button" className="text-blue-700 transition-colors hover:text-blue-900" data-testid={`master-${kind}-${f.key}-all`} onClick={() => setForm((p) => ({ ...p, [f.key]: [...opts] }))}>Select all</button>
            <button type="button" className="text-slate-500 transition-colors hover:text-slate-800" data-testid={`master-${kind}-${f.key}-clear`} onClick={() => setForm((p) => ({ ...p, [f.key]: [] }))}>Clear</button>
          </span>
        </div>
        <div className="grid max-h-32 grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-1 overflow-auto rounded-md border border-blue-100 bg-blue-50/40 p-2">
          {!opts.length && <span className="text-slate-400" data-testid={`master-${kind}-${f.key}-empty`}>{f.src === "subcats" ? "Pick a Product first" : "No options"}</span>}
          {opts.map((c) => {
            const id = `master-${kind}-${item}-${c.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
            return (
              <label key={c} htmlFor={id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-slate-700 transition-colors hover:bg-white">
                <Checkbox id={id} data-testid={id} checked={picked.includes(c)} onCheckedChange={(v) => toggle(c, !!v)} />
                <span className="truncate" title={c}>{c}</span>
              </label>
            );
          })}
        </div>
        {f.allowNew && <div className="flex items-center gap-2 pt-1">
          <Input data-testid={`master-${kind}-new-cover-input`} className="h-8 max-w-xs" placeholder="New add-on name, e.g. EV Secure" value={newCover}
            onChange={(e) => setNewCover(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addNew(); } }} />
          <Button type="button" size="sm" variant="outline" className="h-8" data-testid={`master-${kind}-new-cover-add`} disabled={!newCover.trim()} onClick={addNew}><Plus className="size-4" /> Add add-on</Button>
        </div>}
      </div>
    );
  };
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-blue-100 bg-white p-3">
        <p className="mb-2 text-sm font-semibold text-blue-800">{editing ? "Edit" : "Add"} {title} row</p>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] items-end gap-2">
          {visible.map((f) => f.type === "multi" ? multiPicker(f) : <label key={f.key} className="min-w-0 space-y-1 text-xs text-slate-600"><span className="block truncate" title={f.label}>{f.label}</span>{input(f)}</label>)}
          <label className="space-y-1 text-xs text-slate-600"><span>Effective from</span><Input data-testid={`master-${kind}-effective`} type="date" className="h-9" value={eff} onChange={(e) => setEff(e.target.value)} /></label>
          <label className="space-y-1 text-xs text-slate-600"><span>Effective to (optional)</span><Input data-testid={`master-${kind}-effective-to`} type="date" className="h-9" value={effTo} onChange={(e) => setEffTo(e.target.value)} /></label>
        </div>
        <div className="mt-2 flex gap-2">
          <Button size="sm" data-testid={`master-${kind}-save`} disabled={save.isPending} onClick={() => save.mutate()}><Plus className="size-4" /> {editing ? "Save changes" : "Add row"}</Button>
          {editing && <Button size="sm" variant="ghost" onClick={() => { setEditing(null); setForm({}); }}>Cancel</Button>}
        </div>
      </div>
      <div className="max-h-[520px] overflow-auto rounded-lg border border-blue-100 bg-white">
        <Table>
          <TableHeader><TableRow>{fields.map((f) => <TableHead key={f.key} className="text-xs">{f.label}</TableHead>)}<TableHead className="text-xs">Effective</TableHead><TableHead className="text-xs">By</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody data-testid={`master-${kind}-table`}>
            {testing && <tr><td><RuleTest rule={testing} onClose={() => setTesting(null)} /></td></tr>}
            {(rows.data ?? []).map((r) => (
              <TableRow key={r.id} className={r.active ? "" : "opacity-40"}>
                {fields.map((f) => { const v = r.data[f.key]; return <TableCell key={f.key} className="text-xs">{Array.isArray(v) ? v.join(", ") : v === true ? "Yes" : v === false ? "No" : String(v ?? "—")}</TableCell>; })}
                <TableCell className="whitespace-nowrap text-xs">{r.effective_from}{r.effective_to ? ` → ${r.effective_to}` : ""}{r.active ? "" : " (inactive)"}</TableCell>
                <TableCell className="text-xs">{r.updated_by_name} · v{r.version}</TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  {r.active && <>
                    <Button size="sm" variant="ghost" data-testid={`master-${kind}-edit-${r.id}`} onClick={() => { setEditing(r.id); setForm(r.data); setEff(r.effective_from); setEffTo(r.effective_to ?? ""); }}>Edit</Button>
                    {kind === "od_discounts" && <Button size="sm" variant="ghost" className="text-blue-700" data-testid={`master-od-test-${r.id}`} onClick={() => setTesting(r)}>Test this rule</Button>}
                    <Button size="sm" variant="ghost" className="text-red-600" data-testid={`master-${kind}-off-${r.id}`} onClick={() => off.mutate(r.id)}>Deactivate</Button>
                  </>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function InsurerRow({ i }: { i: CalcInsurer }) {
  const qc = useQueryClient();
  const [scope, setScope] = useState<"global" | "product">(i.restriction?.scope ?? "global");
  const [prods, setProds] = useState<CalcProduct[]>(i.restriction?.product_types ?? []);
  const [reason, setReason] = useState(i.restriction?.reason ?? "");
  const [eff, setEff] = useState(i.restriction?.effective_from ?? today());
  const slug = i.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const refresh = () => qc.invalidateQueries({ queryKey: ["calc-meta"] });
  const save = useMutation({
    mutationFn: (status: "active" | "restricted") => apiPut<CalcInsurer>(`/calculator/insurers/${encodeURIComponent(i.name)}`,
      { status, restriction: status === "restricted" ? { scope, product_types: scope === "product" ? prods : [], reason, effective_from: eff } : null } satisfies CalcInsurerIn),
    onSuccess: (r) => { refresh(); toast.success(`${r.name} ${r.status === "active" ? "enabled" : "restricted"}`); }, onError,
  });
  const logo = useMutation({
    mutationFn: (file: File) => { const fd = new FormData(); fd.append("file", file); return apiUpload<CalcInsurer>(`/calculator/insurers/${encodeURIComponent(i.name)}/logo`, fd); },
    onSuccess: () => { refresh(); toast.success("Logo uploaded"); }, onError,
  });
  return (
    <TableRow data-testid={`calc-insurer-row-${slug}`}>
      <TableCell className="font-medium">{i.has_logo && <img src={`/api/calculator/insurers/${encodeURIComponent(i.name)}/logo?v=${i.modified_at ?? ""}`} alt="" className="mb-1 h-6 max-w-24 object-contain" />}{i.name}</TableCell>
      <TableCell data-testid={`calc-insurer-status-${slug}`}>{i.status === "restricted" ? <span className="rounded bg-[#FEE2E2] px-2 py-0.5 text-xs font-semibold text-[#B91C1C]">Restricted</span> : <span className="rounded bg-[#DCFCE7] px-2 py-0.5 text-xs font-semibold text-[#166534]">Active</span>}
        {i.modified_by_name && <div className="mt-1 text-[10px] text-slate-500">{i.modified_by_name} · {i.modified_at ? new Date(i.modified_at).toLocaleString("en-IN") : ""}</div>}</TableCell>
      <TableCell>
        <div className="flex flex-wrap items-center gap-1.5">
          <SimpleSelect testId={`calc-insurer-scope-${slug}`} value={scope} onChange={(x) => setScope(x as "global" | "product")} placeholder="Scope" className="min-w-28" options={[{ value: "global", label: "All products" }, { value: "product", label: "Selected products" }]} />
          {scope === "product" && P.map((p) => <label key={p} className="flex items-center gap-1 text-[11px]"><Checkbox data-testid={`calc-insurer-prod-${slug}-${p.toLowerCase().replace(/\s+/g, "-")}`} checked={prods.includes(p as CalcProduct)} onCheckedChange={(c) => setProds((x) => (c ? [...x, p as CalcProduct] : x.filter((y) => y !== p)))} />{p}</label>)}
          <Input data-testid={`calc-insurer-reason-${slug}`} placeholder="Reason" className="h-8 w-40" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Input data-testid={`calc-insurer-effective-${slug}`} type="date" className="h-8 w-36" value={eff} onChange={(e) => setEff(e.target.value)} />
        </div>
      </TableCell>
      <TableCell className="whitespace-nowrap text-right">
        <Button size="sm" variant="outline" className="text-red-700" data-testid={`calc-insurer-restrict-${slug}`} title={reason.trim().length < 3 ? "Type a reason first" : undefined}
          disabled={reason.trim().length < 3 || (scope === "product" && prods.length === 0) || save.isPending} onClick={() => save.mutate("restricted")}><Ban className="size-3.5" /> Restrict</Button>
        {i.status === "restricted" && <Button size="sm" variant="outline" className="ml-1 text-green-700" data-testid={`calc-insurer-enable-${slug}`} onClick={() => save.mutate("active")}><CheckCircle2 className="size-3.5" /> Enable</Button>}
        <label className="ml-1 inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs" data-testid={`calc-insurer-logo-${slug}`}><Upload className="size-3.5" /> Logo
          <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => e.target.files?.[0] && logo.mutate(e.target.files[0])} /></label>
      </TableCell>
    </TableRow>
  );
}

const IMT_OPTS: [CalcSettings["imt23_basis"], string][] = [["base_od_after_discount", "Base OD × % × (1 − OD discount)"], ["gross_od", "% of gross Basic OD (before discount)"]];

const KIT_OPTS: [CalcSettings["kit_loading_basis"], string][] = [["before_discount", "Before OD discount (then discounted)"], ["after_discount", "After OD discount"]];

function SettingsForm({ meta }: { meta: CalcMeta }) {
  const qc = useQueryClient();
  const [s, setS] = useState<CalcSettings>(meta.settings);
  const save = useMutation({ mutationFn: () => apiPut(`/calculator/settings`, s), onSuccess: () => { qc.invalidateQueries({ queryKey: ["calc-meta"] }); toast.success("Rules saved as a new version"); }, onError });
  const n = (k: keyof CalcSettings) => <Input data-testid={`settings-${k}`} type="number" className="h-9" value={s[k] as number} onChange={(e) => setS((p) => ({ ...p, [k]: Number(e.target.value) }))} />;
  const map = (k: "pa_owner_premium" | "unnamed_pa_rate_per_10000" | "tppd_restricted_discount") => (
    <div className="grid grid-cols-5 gap-1">{P.map((p) => <label key={p} className="text-[10px] text-slate-500">{p}<Input data-testid={`settings-${k}-${p.toLowerCase().replace(/\s+/g, "-")}`} type="number" className="h-8" value={s[k][p] ?? 0} onChange={(e) => setS((x) => ({ ...x, [k]: { ...x[k], [p]: Number(e.target.value) } }))} /></label>)}</div>
  );
  return (
    <div className="space-y-3 rounded-lg border border-blue-100 bg-white p-4 text-xs">
      <p className="text-slate-500">Version {meta.settings.version} · effective {meta.settings.effective_from}{meta.settings.updated_by_name ? ` · ${meta.settings.updated_by_name}` : ""}. Saving creates a new version; saved quotations keep the version they used.</p>
      <div className="grid gap-3 md:grid-cols-3">
        <label>GST % on OD + add-ons {n("gst_od_percent")}</label><label>GST % on TP — GCV only {n("gst_tp_gcv_percent")}</label><label>GST % on TP — other products / PA / LL {n("gst_tp_other_percent")}</label>
        <label>PA to paid driver (Two Wheeler) ₹ {n("tw_pa_paid_driver")}</label><label>LL to paid driver ₹ (except GCV) {n("ll_paid_driver")}</label><label>PA owner sum insured ₹ {n("pa_owner_si")}</label>
      </div>
      <div className="space-y-2"><p className="font-medium">PA to owner premium ₹</p>{map("pa_owner_premium")}<label className="block max-w-sm font-medium">Unnamed PA ₹ per ₹1 lakh SI per seat (global){n("unnamed_pa_per_lakh")}<span className="block font-normal text-slate-500" data-testid="settings-unnamed-example">e.g. ₹{s.unnamed_pa_per_lakh}: 1 lakh = ₹{s.unnamed_pa_per_lakh}/seat · 2 lakh = ₹{s.unnamed_pa_per_lakh * 2}/seat · 5 seats × 1 lakh = ₹{s.unnamed_pa_per_lakh * 5}</span></label><p className="font-medium">TPPD restricted discount ₹</p>{map("tppd_restricted_discount")}</div>
      <div className="grid gap-3 rounded-md border border-blue-100 bg-blue-50/30 p-3 md:grid-cols-4" data-testid="settings-kit-section">
        <p className="font-medium md:col-span-4">CNG / LPG kit — IRDA tariff (fixed for every insurer and product; cannot be edited)</p>
        {([["kit_external_od_rate_percent", "Kit OD rate — % of declared kit IDV / value", "%"], ["kit_undeclared_od_loading_percent", "Kit OD loading — % of vehicle Basic OD (no kit value)", "%"],
           ["kit_internal_od_loading_percent", "PCV 3W internal kit OD loading — % of Basic OD", "%"], ["kit_tp_liability", "CNG/LPG kit TP liability ₹ / year (compulsory)", "₹"]] as const).map(([k, label, u]) => (
          <label key={k}>{label}
            <div data-testid={`settings-${k}`} aria-readonly="true" className="mt-1 flex h-9 items-center justify-between rounded-md border border-[#CBD5E1] !bg-[#F1F5F9] px-3 font-mono text-[14px] font-bold !text-[#0F172A]">
              {u === "₹" ? `₹${s[k]}` : `${s[k]}%`}<span className="rounded bg-blue-100 px-1.5 text-[10px] font-semibold tracking-wide text-blue-700">IRDA · LOCKED</span>
            </div>
          </label>
        ))}
        <div className="space-y-2 md:col-span-4" data-testid="settings-kit-basis-section">
          <label className="flex max-w-xl items-center gap-2 font-medium">5% kit loading (internal / undeclared) — default for all insurers
            <select data-testid="settings-kit-basis" className="h-8 flex-1 rounded-md border border-slate-200 bg-white px-2 font-normal transition-colors focus:border-blue-400" value={s.kit_loading_basis ?? "before_discount"} onChange={(e) => setS((p) => ({ ...p, kit_loading_basis: e.target.value as CalcSettings["kit_loading_basis"] }))}>
              {KIT_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select></label>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-x-4 gap-y-1">
            {meta.insurers.map((ins) => {
              const cur = s.kit_loading_basis_by_insurer?.[ins.name] ?? "";
              return (
                <label key={ins.name} className="flex items-center justify-between gap-2 text-[11px] text-slate-600">{ins.name}
                  <select data-testid={`settings-kit-basis-${ins.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} className={cn("h-7 w-40 rounded-md border bg-white px-1 transition-colors", cur ? "border-blue-400 text-blue-900" : "border-slate-200 text-slate-500")} value={cur}
                    onChange={(e) => setS((p) => { const m = { ...(p.kit_loading_basis_by_insurer ?? {}) }; if (e.target.value) m[ins.name] = e.target.value as CalcSettings["kit_loading_basis"]; else delete m[ins.name]; return { ...p, kit_loading_basis_by_insurer: m }; })}>
                    <option value="">Use default</option>
                    {KIT_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select></label>
              );
            })}
          </div>
        </div>
      </div>
      <div className="space-y-2 rounded-md border border-blue-100 bg-blue-50/30 p-3" data-testid="settings-imt23-section">
        <p className="font-medium">IMT 23 calculation method <span className="font-normal text-slate-500">({s.imt23_percent}% · counted in OD)</span></p>
        <label className="flex max-w-xl items-center gap-2">Default for all insurers
          <select data-testid="settings-imt23-basis" className="h-8 flex-1 rounded-md border border-slate-200 bg-white px-2 transition-colors focus:border-blue-400" value={s.imt23_basis} onChange={(e) => setS((p) => ({ ...p, imt23_basis: e.target.value as CalcSettings["imt23_basis"] }))}>
            {IMT_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-x-4 gap-y-1">
          {meta.insurers.map((ins) => {
            const cur = s.imt23_basis_by_insurer?.[ins.name] ?? "";
            return (
              <label key={ins.name} className="flex items-center justify-between gap-2 text-[11px] text-slate-600">{ins.name}
                <select data-testid={`settings-imt23-basis-${ins.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} className={cn("h-7 w-40 rounded-md border bg-white px-1 transition-colors", cur ? "border-blue-400 text-blue-900" : "border-slate-200 text-slate-500")} value={cur}
                  onChange={(e) => setS((p) => { const m = { ...(p.imt23_basis_by_insurer ?? {}) }; if (e.target.value) m[ins.name] = e.target.value as CalcSettings["imt23_basis"]; else delete m[ins.name]; return { ...p, imt23_basis_by_insurer: m }; })}>
                  <option value="">Use default</option>
                  {IMT_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select></label>
            );
          })}
        </div>
      </div>
      <label className="block">PCV above 6 passengers — Zone A RTO prefixes (Chennai, Delhi, Kolkata, Mumbai)<Input data-testid="settings-pcv-zone-a" value={(s.pcv_large_zone_a_rtos ?? []).join(", ")} onChange={(e) => setS((p) => ({ ...p, pcv_large_zone_a_rtos: e.target.value.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean) }))} /></label>
      <label className="block">PCV above 6 passengers — Zone B RTO prefixes (other State Capitals; everything else = Zone C)<Input data-testid="settings-pcv-zone-b" value={(s.pcv_large_zone_b_rtos ?? []).join(", ")} onChange={(e) => setS((p) => ({ ...p, pcv_large_zone_b_rtos: e.target.value.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean) }))} /></label>
      <label className="block">Zone A RTO prefixes (comma) — Private Car, Two Wheeler, PCV up to 6 passengers and others<Input data-testid="settings-zone-a" value={s.zone_a_rtos.join(", ")} onChange={(e) => setS((p) => ({ ...p, zone_a_rtos: e.target.value.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean) }))} /></label>
      <label className="block">PDF footer text<Input data-testid="settings-pdf-footer" value={s.pdf_footer} onChange={(e) => setS((p) => ({ ...p, pdf_footer: e.target.value }))} /></label>
      <label className="flex items-center gap-2"><Checkbox data-testid="settings-tax-verified" checked={s.tax_verified} onCheckedChange={(c) => setS((p) => ({ ...p, tax_verified: !!c }))} /> I have verified the current applicable tax treatment</label>
      <Button data-testid="settings-save" onClick={() => save.mutate()} disabled={save.isPending}>Save rules (new version)</Button>
    </div>
  );
}

const KIND_LABEL: Record<string, string> = { pa_owner_rates: "PA to Owner", unnamed_pa_global: "Unnamed PA (global)", od_discounts: "OD Discount", addon_rates: "Add-on Rates", make_models: "Make & Model", addon_bundles: "Add-on Bundles" };

function BulkRates({ unmapped }: { unmapped: string[] }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<BulkRateResult | null>(null);
  const up = useMutation({
    mutationFn: ({ f, commit }: { f: File; commit: boolean }) => { const fd = new FormData(); fd.append("file", f); return apiUpload<BulkRateResult>(`/calculator/masters-bulk?commit=${commit}`, fd); },
    onSuccess: (r) => {
      setResult(r);
      if (r.errors.length) return toast.error(`${r.errors.length} row(s) rejected — nothing imported. Fix and upload again.`);
      if (!r.committed) return toast.info(`${r.accepted.length} row(s) valid — review the preview and confirm.`);
      setFile(null);
      ["pa_owner_rates", "od_discounts"].forEach((k) => qc.invalidateQueries({ queryKey: ["calc-master", k] }));
      ["calc-settings", "calc-meta", "calc-audit", "calc-rate-coverage"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      const parts = Object.entries(r.imported).map(([k, n]) => `${n} ${KIND_LABEL[k] ?? k}`);
      toast.success(parts.length ? `Imported ${parts.join(", ")}` : "No changes — all rates already match");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const pending = result && !result.committed && !result.errors.length && file;
  return (
    <div className="space-y-2 rounded-lg border border-blue-100 bg-white p-3" data-testid="bulk-rates-box">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto min-w-0">
          <p className="text-sm font-semibold text-blue-900">Bulk Rate Upload</p>
          <p className="text-xs text-slate-500">PA to Owner (company-wise ₹), Unnamed PA (global rule), OD Discount (Commission Grid conditions) , Add-on Rates (company + product wise, new add-on names allowed), Add-on Bundles (included covers), Make & Model (make, model, CC, fuel; GVW for GCV, seating for PCV), PCV OD Rates (zone × age × passenger slab), PCV Capacity Loading and RTO Zones (product-wise RTO → zone). The whole workbook is checked and previewed first — nothing is saved until you confirm, and never if any row is rejected.</p>
        </div>
        <Button size="sm" variant="outline" data-testid="rto-zones-export" onClick={() => apiGetDownload("/calculator/rto-zones/export", "RTO_Zone_Master.xlsx").then(() => toast.success("RTO Zone Master downloaded — edit and upload it here")).catch(onError)}><FileDown className="size-4" /> Export RTO zones</Button>
        <a href="/api/calculator/masters-bulk/template" data-testid="bulk-rates-template"><Button size="sm" variant="outline"><FileDown className="size-4" /> Download template</Button></a>
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-blue-800" data-testid="bulk-rates-upload">
          <Upload className="size-4" /> {up.isPending ? "Checking…" : "Upload Excel"}
          <input type="file" accept=".xlsx" className="hidden" data-testid="bulk-rates-file" disabled={up.isPending}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); up.mutate({ f, commit: false }); } e.target.value = ""; }} />
        </label>
      </div>
      {result && !result.committed && (
        <div className="grid gap-2 lg:grid-cols-2" data-testid="bulk-rates-preview">
          <div className="rounded-md border border-emerald-200 bg-emerald-50 p-2 text-xs">
            <p className="mb-1 font-semibold text-emerald-800" data-testid="bulk-rates-accepted-count">Accepted rows ({result.accepted.length})</p>
            <ul className="max-h-48 space-y-0.5 overflow-auto text-emerald-900">
              {result.accepted.map((a, i) => <li key={i} data-testid={`bulk-rates-accepted-${i}`}><b>{a.sheet}</b> row {a.row}: {a.summary}{a.note && <span className="ml-1 text-amber-700">({a.note})</span>}</li>)}
            </ul>
          </div>
          <div className="rounded-md border border-red-200 bg-red-50 p-2 text-xs">
            <p className="mb-1 font-semibold text-red-800" data-testid="bulk-rates-rejected-count">Rejected rows ({result.errors.length})</p>
            <ul className="max-h-48 space-y-0.5 overflow-auto text-red-800" data-testid="bulk-rates-errors">
              {result.errors.map((er, i) => <li key={i}><b>{er.sheet}</b> row {er.row}{er.column ? ` · column "${er.column}"` : ""}: {er.error}</li>)}
              {!result.errors.length && <li>None</li>}
            </ul>
          </div>
          {pending && (
            <div className="flex gap-2 lg:col-span-2">
              <Button size="sm" data-testid="bulk-rates-confirm" disabled={up.isPending} onClick={() => up.mutate({ f: file, commit: true })}>Confirm import</Button>
              <Button size="sm" variant="outline" data-testid="bulk-rates-cancel" onClick={() => { setResult(null); setFile(null); }}>Cancel</Button>
            </div>
          )}
        </div>
      )}
      {unmapped.length > 0 && (
        <p className="text-xs text-amber-700" data-testid="unmapped-products-note">Product Master items with no calculator category (not offered in New Quote — Admin review): {unmapped.join(", ")}</p>
      )}
    </div>
  );
}

function RateCoverage() {
  const q = useQuery({ queryKey: ["calc-rate-coverage"], queryFn: () => apiGet<CoverageRow[]>("/calculator/rate-coverage") });
  const [onlyGaps, setOnlyGaps] = useState(true);
  const rows = (q.data ?? []).filter((r) => !onlyGaps || r.missing > 0);
  const prods = ["Two Wheeler", "Private Car", "PCV", "GCV", "Misc D"];
  return (
    <div className="space-y-2" data-testid="rate-coverage">
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
        <p className="mr-auto">Rates in force today for every enabled insurer × product (restricted pairs are skipped). A quote for a red cell shows INCOMPLETE until the rate is added.</p>
        <Button size="sm" variant="outline" data-testid="rate-coverage-export" onClick={() => apiGetDownload("/calculator/rate-coverage/excel", "Rate_Coverage_Gaps.xlsx").then(() => toast.success("Gaps Excel downloaded — one sheet per insurer")).catch(onError)}><FileDown className="size-4" /> Download gaps (Excel)</Button>
        <label className="flex items-center gap-1.5"><input type="checkbox" data-testid="rate-coverage-gaps-only" checked={onlyGaps} onChange={(e) => setOnlyGaps(e.target.checked)} /> Only insurers with gaps</label>
        <span data-testid="rate-coverage-summary">{(q.data ?? []).filter((r) => r.missing > 0).length} of {q.data?.length ?? 0} insurers have gaps</span>
      </div>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-xs">
          <thead className="bg-slate-50"><tr><th className="px-2 py-1.5 text-left">Insurer</th>{prods.map((p) => <th key={p} className="border-l px-2 py-1.5 text-left">{p}<span className="block font-normal text-slate-500">OD Discount · PA to Owner</span></th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.insurer} className="border-t" data-testid={`rate-coverage-row-${r.insurer.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>
                <td className="px-2 py-1.5 font-medium">{r.insurer}</td>
                {prods.map((p) => {
                  const c = r.cells.find((x) => x.product_type === p);
                  if (!c) return <td key={p} className="border-l px-2 text-slate-400">Restricted</td>;
                  return (
                    <td key={p} className="border-l px-2 py-1.5">
                      <span className={c.od_rules ? "text-emerald-700" : "font-semibold text-red-600"}>{c.od_rules ? `${c.od_rules} rule${c.od_rules > 1 ? "s" : ""}` : "No OD rule"}</span>
                      <span className="text-slate-400"> · </span>
                      <span className={c.pa_owner != null ? "text-emerald-700" : "font-semibold text-red-600"}>{c.pa_owner != null ? `₹${c.pa_owner.toLocaleString("en-IN")}` : "No PA"}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="px-2 py-4 text-center text-slate-500">{q.isLoading ? "Loading…" : "Every enabled insurer has OD Discount and PA to Owner rates."}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function CalcMasters() {
  const meta = useQuery({ queryKey: ["calc-meta"], queryFn: () => apiGet<CalcMeta>("/calculator/meta") });
  const audit = useQuery({ queryKey: ["calc-audit"], queryFn: () => apiGet<CalcAuditEntry[]>("/calculator/audit") });
  const names = (meta.data?.insurers ?? []).map((i) => i.name);
  return (
    <div className="space-y-4 animate-rise">
      <div>
        <h2 className="font-heading text-2xl font-bold tracking-tight text-blue-900">Calculator Masters</h2>
        <p className="text-sm text-slate-500">Insurance companies (enable / restrict, logo), rates, eligibility, declined RTOs and tax rules for the Motor Insurance Calculator. Every change is audited; saved quotations never change silently.</p>
      </div>
      <div className="flex justify-end">
        <Button size="sm" variant="outline" data-testid="tariff-card-button" className="transition-colors duration-150"
          onClick={() => apiGetOpen("/calculator/tariff-card.pdf", "IRDAI-TP-Tariff-Card.pdf").catch((e) => toast.error(errorMessage(e)))}>IRDAI Tariff Reference Card (PDF)</Button>
      </div>
      <BulkRates unmapped={meta.data?.unmapped_products ?? []} />
      <Tabs defaultValue="insurers">
        <TabsList className="!h-auto mb-3 flex w-full flex-wrap justify-start gap-1 p-1">
          <TabsTrigger value="insurers" className="flex-none" data-testid="masters-tab-insurers">Insurance Companies</TabsTrigger>
          <TabsTrigger value="product-insurers" className="flex-none" data-testid="masters-tab-product-insurers">Product-wise Insurers</TabsTrigger>
          {(Object.keys(FIELDS) as Kind[]).map((k) => <TabsTrigger key={k} value={k} className="flex-none" data-testid={`masters-tab-${k}`}>{FIELDS[k].title}</TabsTrigger>)}
          <TabsTrigger value="pcv-matrix" className="flex-none" data-testid="masters-tab-pcv-matrix">PCV Rate Matrix</TabsTrigger>
          <TabsTrigger value="settings" className="flex-none" data-testid="masters-tab-settings">GST / PA / TPPD Rules</TabsTrigger>
          <TabsTrigger value="coverage" className="flex-none" data-testid="masters-tab-coverage">Rate Coverage</TabsTrigger>
          <TabsTrigger value="audit" className="flex-none" data-testid="masters-tab-audit">Audit Log</TabsTrigger>
        </TabsList>
        <p className="mb-2 text-xs text-slate-500" data-testid="masters-declined-note">RTO Declined / Excluded rules are taken from <a className="text-blue-700 underline" href="/commission?tab=declined-rtos">Commission Grid → Declined RTOs</a> (one list for commission and the calculator).</p>
        <TabsContent value="insurers">
          <div className="overflow-hidden rounded-lg border border-blue-100 bg-white">
            <Table><TableHeader><TableRow><TableHead>Company</TableHead><TableHead>Status</TableHead><TableHead>Restriction (scope · reason · effective date)</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>{(meta.data?.insurers ?? []).map((i) => <InsurerRow key={`${i.name}-${i.modified_at}`} i={i} />)}</TableBody></Table>
          </div>
        </TabsContent>
        {(Object.keys(FIELDS) as Kind[]).map((k) => <TabsContent key={k} value={k}>{k === "gcv_insurer_rules" && <GcvRuleTools />}{k === "pa_owner_rates" && meta.data && <PaMissing meta={meta.data} />}<MasterTable kind={k} insurers={names} /></TabsContent>)}
        <TabsContent value="coverage"><RateCoverage /></TabsContent>
        <TabsContent value="product-insurers">{meta.data && <Eligibility meta={meta.data} />}</TabsContent>
        <TabsContent value="pcv-matrix"><PcvMatrix /></TabsContent>
        <TabsContent value="settings">{meta.data && <SettingsForm key={meta.data.settings.version} meta={meta.data} />}</TabsContent>
        <TabsContent value="audit">
          <div className="max-h-[560px] overflow-auto rounded-lg border border-blue-100 bg-white">
            <Table><TableHeader><TableRow><TableHead>When</TableHead><TableHead>Who</TableHead><TableHead>What</TableHead><TableHead>Details</TableHead></TableRow></TableHeader>
              <TableBody data-testid="calc-audit-table">{(audit.data ?? []).map((a, idx) => (
                <TableRow key={idx}><TableCell className="text-xs">{new Date(a.at).toLocaleString("en-IN")}</TableCell><TableCell className="text-xs">{a.by_name} ({a.by_role})</TableCell>
                  <TableCell className="text-xs">{a.entity} · {a.action}</TableCell><TableCell className="max-w-md truncate text-xs" title={a.note ?? ""}>{a.entity_id} {a.note}</TableCell></TableRow>
              ))}</TableBody></Table>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

const AGE_SLABS: [number, number, string][] = [[0, 5, "Less than 5 years"], [5, 7.001, "5–7 years"], [7.001, 99, "Above 7 years"]];
const PAX_SLABS: [number, number, string][] = [[0, 18, "Up to 18"], [18, 36, "Above 18–36"], [36, 60, "Above 36–60"], [60, 9999, "Above 60"]];
const near = (a: unknown, b: number) => Math.abs(Number(a ?? 0) - b) < 0.01;

function PcvMatrix() {
  const [kind, setKind] = useState("School Bus");
  const od = useQuery({ queryKey: ["calc-master", "od_rates"], queryFn: () => apiGet<MasterRow[]>("/calculator/masters/od_rates") });
  const ld = useQuery({ queryKey: ["calc-master", "pcv_capacity_loadings"], queryFn: () => apiGet<MasterRow[]>("/calculator/masters/pcv_capacity_loadings") });
  const today = new Date().toISOString().slice(0, 10);
  const live = (r: MasterRow) => r.active && r.effective_from <= today && (!r.effective_to || r.effective_to >= today);
  const rows = (od.data ?? []).filter((r) => live(r) && r.data.product_type === "PCV" && r.data.segment === kind && !r.data.insurer && Number(r.data.max_passengers ?? 9999) < 9999 + 1 && r.data.min_passengers != null);
  const cell = (z: string, a: [number, number, string], p: [number, number, string]) =>
    rows.find((r) => r.data.zone === z && near(r.data.min_age, a[0]) && near(r.data.max_age, a[1]) && near(r.data.min_passengers, p[0]) && near(r.data.max_passengers, p[1]));
  const loads = (ld.data ?? []).filter((r) => live(r));
  return (
    <div className="space-y-3" data-testid="pcv-matrix">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-100 bg-white p-3 text-sm">
        <span className="font-semibold text-blue-900">PCV above 6 passengers · all insurers</span>
        <SimpleSelect testId="pcv-matrix-kind" placeholder="PCV kind" className="w-40" value={kind} onChange={(x) => setKind(x || "School Bus")} options={["School Bus", "Bus"].map((k) => ({ value: k, label: k }))} />
        <span className="text-xs text-slate-500">Rates in force today · edit a cell in OD Tariff Rates (new version + effective date) or export → edit → upload in Bulk Rate Upload</span>
        <Button size="sm" variant="outline" className="ml-auto" data-testid="pcv-matrix-export" onClick={() => apiGetDownload("/calculator/pcv-matrix/export", "PCV_Rate_Matrix.xlsx").then(() => toast.success("PCV rate matrix downloaded — edit and upload it in Bulk Rate Upload")).catch(onError)}><FileDown className="size-4" /> Export matrix (Excel)</Button>
      </div>
      <div className="grid gap-3 xl:grid-cols-3">
        {["A", "B", "C"].map((z) => (
          <div key={z} className="overflow-x-auto rounded-lg border border-blue-100 bg-white" data-testid={`pcv-matrix-zone-${z}`}>
            <p className="bg-blue-50 px-3 py-1.5 text-sm font-semibold text-blue-900">Zone {z} — OD rate % of IDV</p>
            <Table><TableHeader><TableRow><TableHead className="text-xs">Vehicle age</TableHead>{PAX_SLABS.map((p) => <TableHead key={p[2]} className="text-center text-[11px]">{p[2]}</TableHead>)}</TableRow></TableHeader>
              <TableBody>{AGE_SLABS.map((a) => (
                <TableRow key={a[2]}><TableCell className="text-xs font-medium">{a[2]}</TableCell>
                  {PAX_SLABS.map((p) => { const r = cell(z, a, p); return <TableCell key={p[2]} className={cn("text-center text-xs tabular-nums", !r && "bg-red-50 text-red-700")} data-testid={`pcv-rate-${z}-${a[2].replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${p[2].replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`} title={r ? `v${r.version} · from ${r.effective_from}` : "No rate"}>{r ? `${Number(r.data.rate_percent).toFixed(3)}%` : "missing"}</TableCell>; })}
                </TableRow>))}</TableBody></Table>
          </div>
        ))}
      </div>
      <div className="max-w-xl overflow-hidden rounded-lg border border-blue-100 bg-white" data-testid="pcv-matrix-loading">
        <p className="bg-blue-50 px-3 py-1.5 text-sm font-semibold text-blue-900">Carrying Capacity Loading (all zones)</p>
        <Table><TableHeader><TableRow><TableHead className="text-xs">Passengers (excl. driver)</TableHead><TableHead className="text-xs">Insurer</TableHead><TableHead className="text-xs">PCV kinds</TableHead><TableHead className="text-right text-xs">Loading</TableHead><TableHead className="text-xs">From</TableHead></TableRow></TableHeader>
          <TableBody>{loads.sort((a, b) => Number(a.data.min_passengers) - Number(b.data.min_passengers)).map((r) => (
            <TableRow key={r.id} data-testid={`pcv-loading-${r.data.min_passengers}-${r.data.max_passengers}`}><TableCell className="text-xs">{PAX_SLABS.find((p) => near(r.data.min_passengers, p[0]) && near(r.data.max_passengers, p[1]))?.[2] ?? `${r.data.min_passengers}–${r.data.max_passengers}`}</TableCell>
              <TableCell className="text-xs">{String(r.data.insurer || "All")}</TableCell><TableCell className="text-xs">{((r.data.segments as string[]) ?? []).join(", ") || "All"}</TableCell>
              <TableCell className="text-right text-xs tabular-nums">₹{Number(r.data.amount).toLocaleString("en-IN")}</TableCell><TableCell className="text-xs">{r.effective_from}</TableCell></TableRow>))}</TableBody></Table>
      </div>
      <p className="text-xs text-slate-500">Zones are picked from the RTO lists in GST / PA / TPPD Rules (PCV above 6 passengers: A / B State Capitals / C; up to 6: A metros / B). Exactly 5 and exactly 7 years fall in the 5–7 years slab. Every change is versioned and listed in the Audit Log.</p>
    </div>
  );
}

/** Admin: import the insurer GCV worksheet (preview → commit, source values kept verbatim) and review overlaps / gaps (never auto-filled). */
function GcvRuleTools() {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [res, setRes] = useState<GcvRuleImportOut | null>(null);
  const review = useQuery({ queryKey: ["gcv-rule-review"], queryFn: () => apiGet<GcvRuleFlag[]>("/calculator/gcv-rules/review") });
  const run = useMutation({
    mutationFn: (commit: boolean) => { const f = new FormData(); f.append("file", file as File); return apiUpload<GcvRuleImportOut>(`/calculator/gcv-rules/import?commit=${commit}`, f); },
    onSuccess: (r, commit) => { setRes(r); if (commit) { toast.success(`${r.inserted} GCV rule(s) imported`); qc.invalidateQueries(); } },
    onError,
  });
  const bad = res?.rows.filter((r) => r.error) ?? [];
  return (
    <div className="mb-3 space-y-2 rounded-lg border border-blue-100 bg-white p-3 text-sm" data-testid="gcv-rule-tools">
      <p className="text-slate-600">Import the complete insurer GCV worksheet (.xlsx / .csv). Columns: <span className="font-mono text-[11px]">Insurer, State/RTO, GCV Class, GVW Min, GVW Max, Age Min, Age Max, Make, NCB, Hazardous, DIS %, Remarks, Source</span>. Ranges are inclusive as written; DIS % and remarks are stored for review only and never applied to premiums.</p>
      <div className="flex flex-wrap items-center gap-2">
        <input data-testid="gcv-rule-file" type="file" accept=".xlsx,.csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setRes(null); }} />
        <Button size="sm" variant="outline" data-testid="gcv-rule-preview" disabled={!file || run.isPending} onClick={() => run.mutate(false)}>Preview</Button>
        <Button size="sm" data-testid="gcv-rule-commit" disabled={!file || !res || bad.length > 0 || run.isPending} onClick={() => run.mutate(true)}>Import {res ? res.rows.length : ""} rule(s)</Button>
      </div>
      {res && <p data-testid="gcv-rule-preview-result" className={bad.length ? "text-red-600" : "text-emerald-700"}>{res.rows.length} row(s) read{bad.length ? ` · ${bad.length} error(s): ${bad.slice(0, 5).map((r) => `row ${r.row}: ${r.error}`).join("; ")}` : " · no errors"}{res.inserted ? ` · ${res.inserted} imported` : ""}</p>}
      <div data-testid="gcv-rule-review">
        <b className="text-blue-900">Admin review — overlapping / missing GVW ranges:</b>{" "}
        {!review.data?.length ? <span className="text-emerald-700" data-testid="gcv-rule-review-ok">none found</span>
          : <ul className="ml-4 list-disc text-[12px] text-red-700">{review.data.map((f, i) => <li key={i} data-testid={`gcv-rule-flag-${i}`}><b>{f.type}</b> — {f.message}</li>)}</ul>}
      </div>
    </div>
  );
}


/** Admin: which insurance companies can be quoted for each product category / sub category (quote page + API enforce it). */
function Eligibility({ meta }: { meta: CalcMeta }) {
  const qc = useQueryClient();
  const rows = useQuery({ queryKey: ["calc-eligibility"], queryFn: () => apiGet<EligibilityRow[]>("/calculator/eligibility") });
  const [pt, setPt] = useState<string>("GCV");
  const [code, setCode] = useState("");
  const [q, setQ] = useState("");
  const key = code ? `${pt}|${code}` : pt;
  const row = rows.data?.find((r) => r.key === key);
  const cat = rows.data?.find((r) => r.key === pt);
  const names = meta.insurers.map((i) => i.name);
  const [pick, setPick] = useState<string[] | null>(null);
  const current = pick ?? row?.insurers ?? (code && cat ? cat.insurers : names);
  const changeProduct = (p: string, c: string) => { setPt(p); setCode(c); setPick(null); };
  const done = (m: string) => { qc.invalidateQueries({ queryKey: ["calc-eligibility"] }); qc.invalidateQueries({ queryKey: ["calc-meta"] }); qc.invalidateQueries({ queryKey: ["calc-audit"] }); setPick(null); toast.success(m); };
  const save = useMutation({ mutationFn: () => apiPut<EligibilityRow>("/calculator/eligibility", { product_type: pt, product_code: code || null, insurers: current } satisfies EligibilityIn),
    onSuccess: (r) => done(`${r.insurers.length} insurance compan${r.insurers.length === 1 ? "y" : "ies"} enabled for ${code || pt}`), onError: (e) => toast.error(errorMessage(e)) });
  const clear = useMutation({ mutationFn: () => apiDelete<{ ok: boolean }>(`/calculator/eligibility?product_type=${encodeURIComponent(pt)}${code ? `&product_code=${encodeURIComponent(code)}` : ""}`),
    onSuccess: () => done(code ? `${code} now follows the ${pt} list` : `${pt} now allows every insurer that is not restricted`), onError: (e) => toast.error(errorMessage(e)) });
  const shown = names.filter((n) => n.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (n: string, on: boolean) => setPick(on ? [...new Set([...current, n])] : current.filter((x) => x !== n));
  const source = row ? `Own list · set by ${row.updated_by_name ?? "—"}${row.updated_at ? ` on ${new Date(row.updated_at).toLocaleDateString("en-IN")}` : ""}` : code && cat ? `No own list — follows the ${pt} category list` : "No list — every insurer that is not restricted can be quoted";
  return (
    <div className="space-y-3 rounded-lg border border-blue-100 bg-white p-3" data-testid="eligibility-panel">
      <div className="flex flex-wrap items-end gap-3">
        <div><p className="mb-1 text-xs text-slate-500">Product Category</p>
          <SimpleSelect testId="eligibility-product" className="h-9 w-48" value={pt} onChange={(v) => changeProduct(v || "GCV", "")} placeholder="Product"
            options={meta.products.map((p) => ({ value: p, label: productLabel(p) }))} /></div>
        <div><p className="mb-1 text-xs text-slate-500">Product Sub Category</p>
          <SimpleSelect testId="eligibility-subcategory" className="h-9 w-64" value={code} onChange={(v) => changeProduct(pt, v)} allLabel="Whole category" placeholder="Whole category" searchable
            options={(meta.product_subcategories[pt] ?? []).map((c) => ({ value: c, label: c }))} /></div>
        <p className="text-xs text-slate-500" data-testid="eligibility-source">{source}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="h-8 w-64" placeholder="Search insurance company…" value={q} onChange={(e) => setQ(e.target.value)} data-testid="eligibility-search" />
        <label className="flex items-center gap-1.5 text-xs"><Checkbox data-testid="eligibility-select-all" checked={names.length > 0 && names.every((n) => current.includes(n))} onCheckedChange={(c) => setPick(c ? names : [])} />Select All</label>
        <span className="text-xs font-semibold text-blue-800" data-testid="eligibility-count">{current.length} of {names.length} enabled</span>
        <Button size="sm" className="ml-auto" disabled={save.isPending} onClick={() => save.mutate()} data-testid="eligibility-save">Save list for {code || pt}</Button>
        {row && <Button size="sm" variant="outline" disabled={clear.isPending} onClick={() => clear.mutate()} data-testid="eligibility-clear">{code ? "Use category list" : "Allow all insurers"}</Button>}
      </div>
      {current.length === 0 && <p className="text-xs text-amber-700" data-testid="eligibility-empty-warning">Saving an empty list blocks quotes for {code || pt} — users will be asked to contact Admin.</p>}
      <div className="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((n) => (
          <label key={n} className="flex items-center gap-2 rounded px-1.5 py-1 text-[13px] hover:bg-slate-50" data-testid={`eligibility-insurer-${n.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>
            <Checkbox checked={current.includes(n)} onCheckedChange={(c) => toggle(n, !!c)} />{n}
          </label>
        ))}
      </div>
      <p className="text-xs text-slate-500">A sub-category list overrides the category list. Restricted companies (Insurance Companies tab) stay blocked even if ticked here. Saved quotations keep their insurers.</p>
    </div>
  );
}
