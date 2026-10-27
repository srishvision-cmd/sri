import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import { Bike, Car, Check, FileDown, Info, RotateCcw, Save, Send, ShieldCheck, Tractor, Truck, Bus, X, HelpCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiGet, apiPost, apiPut } from "@/lib/api";
import { useAgentOptions } from "@/lib/auth";
import { errorMessage, money } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { Availability, CalcMeta, CalcProduct, InsurerInputs, InsurerQuote, MasterRow, PreviewOut, Quotation, QuoteIn, User, VehicleDetails } from "@/lib/types";

const PRODUCTS: { key: CalcProduct; label: string; icon: typeof Car }[] = [
  { key: "Two Wheeler", label: "Two Wheeler", icon: Bike }, { key: "Private Car", label: "Private Car", icon: Car },
  { key: "PCV", label: "PCV (Bus/Taxi)", icon: Bus }, { key: "GCV", label: "GCV (Truck)", icon: Truck }, { key: "Misc D", label: "MISC-D / Tractor", icon: Tractor },
];
const BLANK: VehicleDetails = { product_type: "Private Car", policy_type: "Package", customer_type: "Individual", customer_name: "", electric: false, pcv_kind: "Taxi",
  gcv_carrier: "Public", previous_ncb: 0, claim_last_year: false };
const newInputs = (insurer: string): InsurerInputs => ({ insurer, addon_premiums: {}, addon_availability: {}, selected_addons: [], pa_owner: true, unnamed_pa: false,
  unnamed_pa_si: 100000, tppd_restricted: false, ll_paid_driver: true, override_decline: false });
const STATUS_LABEL: Record<string, string> = { declined: "DECLINED", restricted: "RESTRICTED", ineligible: "NOT ELIGIBLE", incomplete: "INCOMPLETE" };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const num = (s: string) => (s === "" ? null : Number(s));

function Card({ n, title, children, className, testId }: { n?: number; title: string; children: React.ReactNode; className?: string; testId: string }) {
  return (
    <section data-testid={testId} className={cn("rounded-xl border border-blue-100 bg-white p-4 shadow-sm", className)}>
      <div className="mb-3 flex items-center gap-2">
        {n && <span className="flex size-7 items-center justify-center rounded-full bg-[#1D4ED8] text-sm font-semibold text-white">{n}</span>}
        <h3 className="font-heading text-[15px] font-semibold text-blue-800">{title}</h3>
      </div>
      {children}
    </section>
  );
}

function Field({ label, req, children }: { label: string; req?: boolean; children: React.ReactNode }) {
  return <label className="block space-y-1 text-xs text-slate-600"><span>{label}{req && <span className="text-red-500"> *</span>}</span>{children}</label>;
}

function Logo({ name, has }: { name: string; has: boolean }) {
  return has ? <img src={`/api/calculator/insurers/${encodeURIComponent(name)}/logo`} alt={name} className="mx-auto h-7 max-w-24 object-contain" /> : null;
}

function Mark({ a, onClick, testId }: { a: Availability; onClick?: () => void; testId: string }) {
  const cls = a === "available" ? "bg-[#16A34A] text-white" : a === "not_available" ? "bg-[#DC2626] text-white" : "bg-[#E2E8F0] text-[#64748B]";
  const Icon = a === "available" ? Check : a === "not_available" ? X : HelpCircle;
  return (
    <button type="button" data-testid={testId} onClick={onClick} disabled={!onClick} title={a === "unknown" ? "Unknown / unverified" : a === "available" ? "Available" : "Not available"}
      className={cn("inline-flex size-5 items-center justify-center rounded-full transition-transform duration-150 enabled:hover:scale-110", cls)}>
      <Icon className="size-3" strokeWidth={3} />
    </button>
  );
}

export default function Calculator() {
  const me = useOutletContext<User>();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const editId = params.get("id");
  const meta = useQuery({ queryKey: ["calc-meta"], queryFn: () => apiGet<CalcMeta>("/calculator/meta") });
  const makes = useQuery({ queryKey: ["calc-master", "make_models"], queryFn: () => apiGet<MasterRow[]>("/calculator/masters/make_models") });
  const bundles = useQuery({ queryKey: ["calc-master", "addon_bundles"], queryFn: () => apiGet<MasterRow[]>("/calculator/masters/addon_bundles") });
  const agents = useAgentOptions(me.role !== "agent");
  const existing = useQuery({ queryKey: ["calc-quote", editId], queryFn: () => apiGet<Quotation>(`/calculator/quotes/${editId}`), enabled: !!editId });
  const [v, setV] = useState<VehicleDetails>(BLANK);
  const [ins, setIns] = useState<InsurerInputs[]>([]);
  const [agentId, setAgentId] = useState("");
  const [useMaster, setUseMaster] = useState(true);
  const [pdfPick, setPdfPick] = useState<string[]>([]);
  const [savedId, setSavedId] = useState<string | null>(editId);

  useEffect(() => {
    if (existing.data) {
      setV(existing.data.vehicle);
      setIns(existing.data.quotes.map((q) => q.inputs));
      setAgentId(existing.data.agent_id ?? "");
      setSavedId(existing.data.id);
    }
  }, [existing.data]);

  const set = <K extends keyof VehicleDetails>(k: K, val: VehicleDetails[K]) => setV((p) => ({ ...p, [k]: val }));
  const setIn = (name: string, patch: Partial<InsurerInputs>) => setIns((p) => p.map((i) => (i.insurer === name ? { ...i, ...patch } : i)));
  const body: QuoteIn = { vehicle: v, insurers: ins, agent_id: agentId || null };
  const [debounced, setDebounced] = useState(body);
  const key = JSON.stringify(body);
  useEffect(() => { const t = setTimeout(() => setDebounced(JSON.parse(key) as QuoteIn), 400); return () => clearTimeout(t); }, [key]);
  const preview = useQuery({
    queryKey: ["calc-preview", JSON.stringify(debounced)],
    queryFn: () => apiPost<PreviewOut>("/calculator/preview", debounced),
    enabled: debounced.insurers.length > 0 && debounced.vehicle.customer_name.trim().length >= 2,
    placeholderData: (p) => p,
  });
  const quotes: InsurerQuote[] = preview.data?.quotes ?? [];
  const qOf = (name: string) => quotes.find((q) => q.insurer === name);
  const insurers = meta.data?.insurers ?? [];
  const insMeta = (n: string) => insurers.find((i) => i.name === n);
  const restrictedFor = (n: string) => {
    const r = insMeta(n);
    if (!r || r.status !== "restricted" || !r.restriction) return null;
    if (r.restriction.effective_from > new Date().toISOString().slice(0, 10)) return null;
    return r.restriction.scope === "global" || r.restriction.product_types.includes(v.product_type) ? r.restriction.reason : null;
  };
  const toggleInsurer = (n: string) => {
    if (ins.some((i) => i.insurer === n)) return setIns((p) => p.filter((i) => i.insurer !== n));
    const why = restrictedFor(n);
    if (why) return toast.error(`This insurance company is currently restricted. Please select another company. (${why})`);
    setIns((p) => [...p, newInputs(n)]);
  };
  const modelRows = (makes.data ?? []).filter((r) => r.active && r.data.product_type === v.product_type);
  const makeList = [...new Set(modelRows.map((r) => String(r.data.make)))];
  const modelList = modelRows.filter((r) => r.data.make === v.make);
  const pickModel = (model: string) => {
    const r = modelList.find((x) => x.data.model === model);
    setV((p) => ({ ...p, model, ...(r ? { variant: (r.data.variant as string) ?? p.variant, cc: (r.data.cc as number) ?? p.cc, fuel: (r.data.fuel as string) ?? p.fuel,
      seating: (r.data.seating as number) ?? p.seating, idv: (r.data.default_idv as number) ?? p.idv } : {}) }));
  };

  const save = useMutation({
    mutationFn: () => (savedId ? apiPut<Quotation>(`/calculator/quotes/${savedId}`, body) : apiPost<Quotation>("/calculator/quotes", body)),
    onSuccess: (q) => { setSavedId(q.id); qc.invalidateQueries({ queryKey: ["calc-quotes"] }); qc.setQueryData(["calc-quote", q.id], q); toast.success(`${q.number} saved · revision ${q.revision}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const pdfHref = savedId ? `/api/calculator/quotes/${savedId}/pdf?insurers=${encodeURIComponent((pdfPick.length ? pdfPick : ins.map((i) => i.insurer)).join("|"))}` : null;
  const reset = () => { setV(BLANK); setIns([]); setSavedId(null); setPdfPick([]); nav("/calculator"); };
  const showComm = meta.data?.can_see_commission ?? false;
  const covers = meta.data?.addon_covers ?? [];
  const isTW = v.product_type === "Two Wheeler";
  const isGCV = v.product_type === "GCV";
  const settings = meta.data?.settings;
  const cols = ins.map((i) => i.insurer);
  const bundleOpts = (n: string) => (bundles.data ?? []).filter((b) => b.active && b.data.insurer === n && b.data.product_type === v.product_type);

  const cell = (n: string, k: keyof InsurerQuote["breakdown"]) => {
    const q = qOf(n);
    if (!q) return "—";
    if (q.status !== "ok" && q.status !== "incomplete") return <span className="text-xs font-semibold text-red-600">{STATUS_LABEL[q.status]}</span>;
    return money(q.breakdown[k] as number);
  };
  const ROWS: [string, keyof InsurerQuote["breakdown"], boolean?][] = [["Basic OD Premium", "basic_od"], ["OD Discount", "od_discount"], ["No Claim Bonus", "ncb"],
    ["Net OD Premium", "net_od", true], ["Third Party Premium", "tp"], ["TPPD discount", "tppd_discount"], ["PA to Owner", "pa_owner"], ["Unnamed PA", "unnamed_pa"],
    ["Paid driver (PA / LL)", "paid_driver"], ["Add-on Premium", "addons"], ["GST", "gst"]];

  return (
    <div className="space-y-4 animate-rise" data-testid="calculator-page">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-heading text-2xl font-bold tracking-tight text-blue-900">Motor Insurance Quotation</h2>
          <p className="text-sm text-slate-500">Create a quotation for one or more insurance companies and download a single PDF. {existing.data && <b data-testid="calc-editing-number">Editing {existing.data.number} (rev {existing.data.revision})</b>}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" data-testid="calc-save-draft-top" disabled={!ins.length || save.isPending} onClick={() => save.mutate()}><Save className="size-4" /> Save Draft</Button>
          <Button variant="outline" data-testid="calc-load-previous" onClick={() => nav("/calculator/quotes")}>Load from Previous</Button>
          {pdfHref ? <a href={pdfHref} data-testid="calc-pdf-top"><Button className="bg-[#1D4ED8] hover:bg-[#1E40AF]"><FileDown className="size-4" /> Generate PDF (Selected)</Button></a>
            : <Button disabled className="bg-[#1D4ED8]" data-testid="calc-pdf-top-disabled"><FileDown className="size-4" /> Save to generate PDF</Button>}
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
        <div className="space-y-4">
          <div>
            <Card n={1} title="Vehicle & Customer Details" testId="calc-vehicle-card">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-600">Product Category <span className="text-red-500">*</span></span>
                <label className="flex items-center gap-2 text-xs text-slate-600"><Checkbox data-testid="calc-use-master" checked={useMaster} onCheckedChange={(c) => setUseMaster(!!c)} /> Use Make &amp; Model Master (optional)</label>
              </div>
              <div className="mb-3 grid grid-cols-5 gap-2">
                {PRODUCTS.map((p) => (
                  <button key={p.key} type="button" data-testid={`calc-product-${slug(p.key)}`} onClick={() => set("product_type", p.key)}
                    className={cn("flex flex-col items-center gap-1 rounded-lg border px-2 py-2 text-[11px] font-medium transition-colors duration-150",
                      v.product_type === p.key ? "border-blue-600 bg-blue-50 text-blue-800" : "border-slate-200 text-slate-600 hover:border-blue-300")}>
                    <p.icon className="size-6" />{p.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-4">
                <Field label="Customer Type" req>
                  <div className="flex h-9 items-center gap-3">
                    {(["Individual", "Corporate"] as const).map((t) => (
                      <label key={t} className="flex items-center gap-1 text-sm"><input type="radio" data-testid={`calc-customer-type-${t.toLowerCase()}`} checked={v.customer_type === t} onChange={() => set("customer_type", t)} /> {t}</label>
                    ))}
                  </div>
                </Field>
                <Field label="Customer Name" req><Input data-testid="calc-customer-name" value={v.customer_name} onChange={(e) => set("customer_name", e.target.value)} /></Field>
                <Field label="Mobile No."><Input data-testid="calc-mobile" value={v.mobile ?? ""} onChange={(e) => set("mobile", e.target.value)} /></Field>
                <Field label="Policy Type" req><SimpleSelect testId="calc-policy-type" value={v.policy_type} onChange={(x) => set("policy_type", x as VehicleDetails["policy_type"])} placeholder="Policy type"
                  options={[{ value: "Package", label: "Package (OD + TP)" }, { value: "SAOD", label: "Standalone OD" }, { value: "SATP", label: "Liability only (SATP)" }]} /></Field>
                <Field label="Registration No."><Input data-testid="calc-reg-no" value={v.reg_no ?? ""} onChange={(e) => set("reg_no", e.target.value.toUpperCase())} /></Field>
                <Field label="Make" req>{useMaster && makeList.length ? <SimpleSelect testId="calc-make" value={v.make ?? ""} onChange={(x) => set("make", x)} placeholder="Make" options={makeList.map((m) => ({ value: m, label: m }))} />
                  : <Input data-testid="calc-make-input" value={v.make ?? ""} onChange={(e) => set("make", e.target.value)} />}</Field>
                <Field label="Model" req>{useMaster && modelList.length ? <SimpleSelect testId="calc-model" value={v.model ?? ""} onChange={pickModel} placeholder="Model" options={modelList.map((m) => ({ value: String(m.data.model), label: String(m.data.model) }))} />
                  : <Input data-testid="calc-model-input" value={v.model ?? ""} onChange={(e) => set("model", e.target.value)} />}</Field>
                <Field label="Variant"><Input data-testid="calc-variant" value={v.variant ?? ""} onChange={(e) => set("variant", e.target.value)} /></Field>
                <Field label={v.electric ? "Battery (kW)" : "Cubic Capacity (CC)"} req={!isGCV}><Input data-testid="calc-cc" type="number" value={v.cc ?? ""} onChange={(e) => set("cc", num(e.target.value))} /></Field>
                <Field label="IDV (₹)" req={v.policy_type !== "SATP"}><Input data-testid="calc-idv" type="number" value={v.idv ?? ""} onChange={(e) => set("idv", num(e.target.value))} /></Field>
                <Field label="Manufacture Year"><Input data-testid="calc-year" type="number" value={v.manufacture_year ?? ""} onChange={(e) => set("manufacture_year", num(e.target.value))} /></Field>
                <Field label="Fuel"><SimpleSelect testId="calc-fuel" value={v.fuel ?? ""} onChange={(x) => setV((p) => ({ ...p, fuel: x, electric: x === "Electric" }))} placeholder="Fuel"
                  options={["Petrol", "Diesel", "CNG", "LPG", "Electric"].map((f) => ({ value: f, label: f }))} /></Field>
                {(v.product_type === "PCV" || v.product_type === "GCV" || v.product_type === "Misc D") && (
                  <Field label="Seating (passengers)"><Input data-testid="calc-seating" type="number" value={v.seating ?? ""} onChange={(e) => set("seating", num(e.target.value))} /></Field>)}
                {isGCV && <Field label="GVW (kg)" req><Input data-testid="calc-gvw" type="number" value={v.gvw ?? ""} onChange={(e) => set("gvw", num(e.target.value))} /></Field>}
                {isGCV && <Field label="Carrier"><SimpleSelect testId="calc-gcv-carrier" value={v.gcv_carrier} onChange={(x) => set("gcv_carrier", x as VehicleDetails["gcv_carrier"])} placeholder="Carrier" options={[{ value: "Public", label: "Public carrier" }, { value: "Private", label: "Private carrier" }]} /></Field>}
                {v.product_type === "PCV" && <Field label="PCV type"><SimpleSelect testId="calc-pcv-kind" value={v.pcv_kind} onChange={(x) => set("pcv_kind", x as VehicleDetails["pcv_kind"])} placeholder="Type" options={["Taxi", "Bus", "School Bus", "3W"].map((k) => ({ value: k, label: k }))} /></Field>}
              </div>
              <details className="mt-3 rounded-md border border-slate-200 p-2 text-xs" data-testid="calc-other-details">
                <summary className="cursor-pointer font-medium text-blue-800">Other Vehicle Details (Optional)</summary>
                <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-4">
                  <Field label="Engine No."><Input data-testid="calc-engine" value={v.engine_no ?? ""} onChange={(e) => set("engine_no", e.target.value)} /></Field>
                  <Field label="Chassis No."><Input data-testid="calc-chassis" value={v.chassis_no ?? ""} onChange={(e) => set("chassis_no", e.target.value)} /></Field>
                  <Field label="RTO code"><Input data-testid="calc-rto" placeholder="from reg no." value={v.rto_code ?? ""} onChange={(e) => set("rto_code", e.target.value.toUpperCase())} /></Field>
                  <Field label="RTO location"><Input data-testid="calc-rto-location" value={v.rto_location ?? ""} onChange={(e) => set("rto_location", e.target.value)} /></Field>
                  <Field label="Zone"><SimpleSelect testId="calc-zone" value={v.zone ?? ""} onChange={(x) => set("zone", (x || null) as VehicleDetails["zone"])} allLabel={`Auto (${preview.data?.zone ?? "—"})`} placeholder="Zone" options={["A", "B", "C"].map((z) => ({ value: z, label: `Zone ${z}` }))} /></Field>
                  <Field label="Previous Year NCB"><SimpleSelect testId="calc-prev-ncb" value={String(v.previous_ncb)} onChange={(x) => set("previous_ncb", Number(x))} placeholder="NCB" options={(settings?.ncb_slabs ?? [0]).map((n) => ({ value: String(n), label: `${n}%` }))} /></Field>
                  <label className="flex items-center gap-2 pt-5"><Checkbox data-testid="calc-claim" checked={v.claim_last_year} onCheckedChange={(c) => set("claim_last_year", !!c)} /> Claim last year</label>
                  <Field label="Existing TP insurer"><Input data-testid="calc-existing-tp" value={v.existing_tp_insurer ?? ""} onChange={(e) => set("existing_tp_insurer", e.target.value)} /></Field>
                  <Field label="Existing TP expiry"><Input data-testid="calc-existing-tp-expiry" type="date" value={v.existing_tp_expiry ?? ""} onChange={(e) => set("existing_tp_expiry", e.target.value || null)} /></Field>
                  <Field label="Policy start"><Input data-testid="calc-policy-start" type="date" value={v.policy_start ?? ""} onChange={(e) => set("policy_start", e.target.value || null)} /></Field>
                  {me.role !== "agent" && <Field label="Partner (for commission)"><SimpleSelect testId="calc-agent" value={agentId} onChange={setAgentId} allLabel="None" placeholder="Partner" options={(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.full_name} (${a.username})` }))} /></Field>}
                </div>
              </details>
            </Card>

          </div>

          <Card n={3} title="Premium Comparison (per insurance company)" testId="calc-comparison-card">
            {cols.length === 0 ? <p className="py-6 text-center text-sm text-slate-500">Select one or more insurance companies.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="calc-comparison-table">
                  <thead>
                    <tr className="border-b border-blue-100">
                      <th className="w-52 py-2 text-left text-slate-700">Particulars</th>
                      {cols.map((n) => {
                        const q = qOf(n);
                        return (
                          <th key={n} className="min-w-36 px-2 py-2 text-center align-bottom" data-testid={`calc-col-${slug(n)}`}>
                            <Logo name={n} has={!!insMeta(n)?.has_logo} />
                            <div className="text-xs font-semibold text-slate-800">{n}</div>
                            <div className="mt-1 flex flex-wrap justify-center gap-1">
                              {q?.lowest_premium && <span data-testid={`calc-lowest-${slug(n)}`} className="rounded bg-[#DCFCE7] px-1.5 text-[10px] font-semibold text-[#166534]">Lowest Premium</span>}
                              {showComm && q?.highest_commission && <span data-testid={`calc-highest-comm-${slug(n)}`} className="rounded bg-[#EDE9FE] px-1.5 text-[10px] font-semibold text-[#5B21B6]">Highest Commission</span>}
                            </div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {v.policy_type !== "SATP" && (
                      <tr className="border-b border-slate-100 bg-blue-50/40">
                        <td className="py-1 text-xs text-slate-600">OD Discount % {v.product_type === "Private Car" ? <b className="text-red-500">(from insurer portal) *</b> : "(blank = master)"}</td>
                        {cols.map((n) => (
                          <td key={n} className="px-2 py-1"><Input data-testid={`calc-od-discount-${slug(n)}`} type="number" className="h-7 text-center" value={ins.find((i) => i.insurer === n)?.od_discount_percent ?? ""}
                            onChange={(e) => setIn(n, { od_discount_percent: num(e.target.value) })} /></td>
                        ))}
                      </tr>
                    )}
                    {ROWS.map(([label, k, bold]) => (
                      <tr key={k} className={cn("border-b border-slate-100", bold && "bg-blue-50 font-semibold")}>
                        <td className="py-1 text-slate-700">{label} (₹)</td>
                        {cols.map((n) => <td key={n} data-testid={`calc-${k}-${slug(n)}`} className="px-2 py-1 text-center font-mono tabular">{cell(n, k)}</td>)}
                      </tr>
                    ))}
                    <tr className="bg-[#FEF3C7] text-base font-bold" data-testid="calc-final-row">
                      <td className="py-2 pl-1 text-slate-900">Final Premium (₹)</td>
                      {cols.map((n) => {
                        const q = qOf(n);
                        return <td key={n} data-testid={`calc-final-${slug(n)}`} className={cn("px-2 py-2 text-center font-mono tabular", q?.lowest_premium && "bg-[#BBF7D0]", showComm && q?.highest_commission && "ring-2 ring-inset ring-[#8B5CF6]")}>{cell(n, "final_premium")}</td>;
                      })}
                    </tr>
                    {showComm && (
                      <tr className="text-xs text-[#5B21B6]" data-testid="calc-commission-row">
                        <td className="py-1">Expected commission (internal)</td>
                        {cols.map((n) => <td key={n} data-testid={`calc-commission-${slug(n)}`} className="px-2 py-1 text-center font-mono">{qOf(n)?.commission != null ? money(qOf(n)!.commission) : "—"}</td>)}
                      </tr>
                    )}
                    <tr><td colSpan={cols.length + 1}>
                      {quotes.filter((q) => q.reasons.length).map((q) => (
                        <p key={q.insurer} data-testid={`calc-reasons-${slug(q.insurer)}`} className={cn("mt-1 text-[11px]", q.status === "ok" ? "text-slate-500" : "text-red-600")}><b>{q.insurer}:</b> {q.reasons.join(" · ")}</p>
                      ))}
                    </td></tr>
                  </tbody>
                </table>

                {/* Add-on Coverage Availability — mandatory, immediately below Final Premium */}
                <div className="mt-3 rounded-lg border-2 border-blue-200 p-2" data-testid="calc-addon-availability">
                  <p className="mb-1 text-sm font-semibold text-blue-800">Add-on Coverage Availability <span className="text-xs font-normal text-slate-500">(tap the mark to set ✓ / ✕ / unknown · type the portal premium to include it)</span></p>
                  <table className="w-full text-xs">
                    <thead><tr className="text-slate-600"><th className="w-52 text-left">Add-on cover</th>{cols.map((n) => <th key={n} className="min-w-36 px-2 text-center">{n}</th>)}</tr></thead>
                    <tbody>
                      {covers.map((c) => (
                        <tr key={c} className="border-t border-slate-100">
                          <td className="py-1 text-slate-700">{c}</td>
                          {cols.map((n) => {
                            const inp = ins.find((i) => i.insurer === n)!;
                            const a = qOf(n)?.availability[c] ?? inp.addon_availability[c] ?? "unknown";
                            const next: Availability = a === "available" ? "not_available" : a === "not_available" ? "unknown" : "available";
                            return (
                              <td key={n} className="px-2 py-1">
                                <div className="flex items-center justify-center gap-1.5">
                                  <Mark a={a} testId={`calc-avail-${slug(c)}-${slug(n)}`} onClick={() => setIn(n, { addon_availability: { ...inp.addon_availability, [c]: next } })} />
                                  {v.policy_type !== "SATP" && (
                                    <Input data-testid={`calc-addon-premium-${slug(c)}-${slug(n)}`} type="number" placeholder="₹" className="h-6 w-20 px-1 text-center text-xs" value={inp.addon_premiums[c] ?? ""}
                                      onChange={(e) => {
                                        const val = num(e.target.value);
                                        const prem = { ...inp.addon_premiums };
                                        if (val === null) delete prem[c]; else prem[c] = val;
                                        setIn(n, { addon_premiums: prem, selected_addons: Object.keys(prem) });
                                      }} />
                                  )}
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="mt-1 flex gap-4 text-[11px] text-slate-500"><span className="flex items-center gap-1"><Mark a="available" testId="calc-legend-yes" /> Available</span><span className="flex items-center gap-1"><Mark a="not_available" testId="calc-legend-no" /> Not available</span><span className="flex items-center gap-1"><Mark a="unknown" testId="calc-legend-unknown" /> Unknown / unverified</span></p>
                </div>
              </div>
            )}
          </Card>

          <Card n={4} title="Additional Details (Optional) — coverage options, TPPD limit and other details" testId="calc-additional-card">
            {cols.length === 0 ? <p className="text-sm text-slate-500">Select insurers first.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs" data-testid="calc-additional-table">
                  <thead><tr className="border-b border-blue-100 text-slate-600"><th className="text-left">Particulars</th><th className="text-left">Applicable</th><th className="text-left">Rules / Remarks</th>{cols.map((n) => <th key={n} className="min-w-40 px-2 text-center">{n}</th>)}</tr></thead>
                  <tbody>
                    <tr className="border-b border-slate-100"><td className="py-1.5">PA to Owner Cover</td><td>All (individual owner)</td><td>Optional. Not allowed for Corporate customers.</td>
                      {cols.map((n) => { const i = ins.find((x) => x.insurer === n)!; return <td key={n} className="px-2 text-center"><label className="inline-flex items-center gap-1"><Checkbox data-testid={`calc-pa-owner-${slug(n)}`} disabled={v.customer_type === "Corporate"} checked={i.pa_owner && v.customer_type !== "Corporate"} onCheckedChange={(c) => setIn(n, { pa_owner: !!c })} /> {v.customer_type === "Corporate" ? "Not allowed" : "₹15 Lakh"}</label></td>; })}</tr>
                    <tr className="border-b border-slate-100"><td className="py-1.5">Unnamed PA Cover</td><td>As per insurer</td><td>Optional. Sum insured per person.</td>
                      {cols.map((n) => { const i = ins.find((x) => x.insurer === n)!; return <td key={n} className="px-2"><div className="flex items-center justify-center gap-1"><Checkbox data-testid={`calc-unnamed-pa-${slug(n)}`} checked={i.unnamed_pa} onCheckedChange={(c) => setIn(n, { unnamed_pa: !!c })} /><Input data-testid={`calc-unnamed-pa-si-${slug(n)}`} type="number" className="h-6 w-24 text-center text-xs" value={i.unnamed_pa_si} onChange={(e) => setIn(n, { unnamed_pa_si: Number(e.target.value) || 0 })} /></div></td>; })}</tr>
                    <tr className="border-b border-slate-100"><td className="py-1.5">TPPD Limit</td><td>All products</td><td>Optional. Restricting TPPD to ₹6,000 gives the master discount.</td>
                      {cols.map((n) => { const i = ins.find((x) => x.insurer === n)!; return <td key={n} className="px-2"><SimpleSelect testId={`calc-tppd-${slug(n)}`} value={i.tppd_restricted ? "r" : "d"} onChange={(x) => setIn(n, { tppd_restricted: x === "r" })} placeholder="TPPD" options={[{ value: "d", label: `Default (${settings?.tppd_default_limit ?? "7.5 Lakh"})` }, { value: "r", label: "Restricted (₹6,000)" }]} /></td>; })}</tr>
                    <tr className="border-b border-slate-100"><td className="py-1.5">LL / PA to Paid Driver</td><td>Except GCV</td><td>Two Wheeler: ₹{settings?.tw_pa_paid_driver ?? 50} PA to paid driver, compulsory. Others except GCV: LL to paid driver.</td>
                      {cols.map((n) => { const i = ins.find((x) => x.insurer === n)!; return <td key={n} className="px-2 text-center" data-testid={`calc-paid-driver-${slug(n)}`}>{isTW ? "Compulsory" : isGCV ? "Not applicable" : <label className="inline-flex items-center gap-1"><Checkbox checked={i.ll_paid_driver} onCheckedChange={(c) => setIn(n, { ll_paid_driver: !!c })} /> LL paid driver</label>}</td>; })}</tr>
                    <tr className="border-b border-slate-100"><td className="py-1.5">Add-on bundle</td><td>As configured</td><td>Bundle covers are never charged twice.</td>
                      {cols.map((n) => { const i = ins.find((x) => x.insurer === n)!; const opts = bundleOpts(n); return <td key={n} className="px-2">{opts.length ? <SimpleSelect testId={`calc-bundle-${slug(n)}`} value={i.bundle_id ?? ""} onChange={(x) => setIn(n, { bundle_id: x || null })} allLabel="No bundle" placeholder="Bundle" options={opts.map((b) => ({ value: b.id, label: String(b.data.name) }))} /> : <span className="block text-center text-slate-400">—</span>}</td>; })}</tr>
                    <tr><td className="py-1.5">Basic OD from portal</td><td>Optional</td><td>Use when the insurer quote differs from the tariff.</td>
                      {cols.map((n) => { const i = ins.find((x) => x.insurer === n)!; return <td key={n} className="px-2"><Input data-testid={`calc-basic-od-override-${slug(n)}`} type="number" placeholder="tariff" className="h-6 text-center text-xs" value={i.basic_od_override ?? ""} onChange={(e) => setIn(n, { basic_od_override: num(e.target.value) })} /></td>; })}</tr>
                    {me.role === "admin" && quotes.some((q) => q.status === "declined" || q.inputs.override_decline) && (
                      <tr><td className="py-1.5 text-red-700">Override declined RTO</td><td>Admin only</td><td>Audited. Give a reason.</td>
                        {cols.map((n) => { const i = ins.find((x) => x.insurer === n)!; const dec = qOf(n)?.status === "declined" || i.override_decline; return <td key={n} className="px-2">{dec ? <div className="flex items-center gap-1"><Checkbox data-testid={`calc-override-${slug(n)}`} checked={i.override_decline} onCheckedChange={(c) => setIn(n, { override_decline: !!c })} /><Input data-testid={`calc-override-reason-${slug(n)}`} placeholder="reason" className="h-6 text-xs" value={i.override_reason ?? ""} onChange={(e) => setIn(n, { override_reason: e.target.value })} /></div> : null}</td>; })}</tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          <Card n={2} title="Select Insurance Companies" testId="calc-insurer-card">
              <ul className="max-h-[360px] space-y-0.5 overflow-auto pr-1">
                {insurers.map((i) => {
                  const why = restrictedFor(i.name);
                  return (
                    <li key={i.name}>
                      <label data-testid={`calc-insurer-${slug(i.name)}`} className={cn("flex items-center gap-2 rounded px-2 py-1.5 text-sm transition-colors duration-150 hover:bg-blue-50", why && "opacity-60")}>
                        <Checkbox checked={cols.includes(i.name)} onCheckedChange={() => toggleInsurer(i.name)} />
                        {i.has_logo && <img src={`/api/calculator/insurers/${encodeURIComponent(i.name)}/logo`} alt="" className="h-5 w-10 object-contain" />}
                        <span className="flex-1">{i.name}</span>
                        {why && <span className="rounded bg-[#FEE2E2] px-1.5 text-[10px] font-semibold text-[#B91C1C]" title={why}>Restricted</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </Card>
          <Card title="Customer & Vehicle Summary" testId="calc-summary-card">
            <dl className="grid grid-cols-[120px_1fr] gap-y-1 text-sm">
              {([["Customer Type", v.customer_type], ["Customer Name", v.customer_name], ["Mobile No.", v.mobile], ["Vehicle No.", v.reg_no], ["Product", `${v.product_type} · ${v.policy_type}`],
                ["Make & Model", [v.make, v.model].filter(Boolean).join(" - ")], ["Variant", v.variant], ["Year", v.manufacture_year], ["Fuel Type", v.fuel], [v.electric ? "kW" : "CC", v.cc],
                ["IDV", v.idv != null ? money(v.idv) : null], ["Zone / Age", `${preview.data?.zone ?? "—"} / ${preview.data?.vehicle_age ?? "—"} yrs`]] as [string, unknown][]).map(([k, val]) => (
                <div key={k} className="contents"><dt className="text-slate-500">{k}</dt><dd data-testid={`calc-summary-${slug(k)}`} className="font-medium text-slate-900">{val != null && val !== "" ? String(val) : "—"}</dd></div>
              ))}
            </dl>
          </Card>
          <Card title="Quick Actions" testId="calc-actions-card">
            <div className="space-y-2">
              {cols.length > 1 && (
                <div className="rounded border border-slate-200 p-2 text-xs">
                  <p className="mb-1 text-slate-500">Insurers in the PDF (none ticked = all)</p>
                  {cols.map((n) => <label key={n} className="flex items-center gap-2"><Checkbox data-testid={`calc-pdf-pick-${slug(n)}`} checked={pdfPick.includes(n)} onCheckedChange={(c) => setPdfPick((p) => (c ? [...p, n] : p.filter((x) => x !== n)))} /> {n}</label>)}
                </div>
              )}
              {pdfHref ? <a href={pdfHref} className="block" data-testid="calc-generate-pdf"><Button className="w-full bg-[#1D4ED8] hover:bg-[#1E40AF]"><FileDown className="size-4" /> Generate PDF (Selected)</Button></a>
                : <Button disabled className="w-full bg-[#1D4ED8]" data-testid="calc-generate-pdf-disabled">Save the quotation to download the PDF</Button>}
              <Button variant="outline" className="w-full border-blue-600 text-blue-700" data-testid="calc-save-draft" disabled={!ins.length || save.isPending} onClick={() => save.mutate()}><Save className="size-4" /> {savedId ? "Save changes (new revision)" : "Save Draft"}</Button>
              <Button variant="outline" className="w-full border-blue-600 text-blue-700" data-testid="calc-reset" onClick={reset}><RotateCcw className="size-4" /> Reset Form</Button>
              <Button variant="outline" className="w-full" disabled data-testid="calc-send-quote-request" title="Disabled until separately approved"><Send className="size-4" /> Send Quote Request (not enabled)</Button>
              <Button variant="outline" className="w-full" disabled data-testid="calc-issuance-request" title="Disabled until separately approved"><ShieldCheck className="size-4" /> Policy Issuance Request (not enabled)</Button>
            </div>
          </Card>
          <Card title="Important Rules" testId="calc-rules-card">
            <ul className="list-disc space-y-1 pl-4 text-xs text-slate-600">
              <li>GST @ {settings?.gst_tp_gcv_percent ?? 5}% on TP applies only to GCV; {settings?.gst_od_percent ?? 18}% on OD + add-ons.</li>
              <li>PA to Owner Cover is not allowed for Corporate customers.</li>
              <li>PA to Paid Driver (₹{settings?.tw_pa_paid_driver ?? 50}) is compulsory for Two Wheelers only.</li>
              <li>LL / PA to Paid Driver applies to all products except GCV.</li>
              <li>Private Car OD discount must come from the insurer's portal / quotation.</li>
              <li>Declined, restricted, ineligible and incomplete quotes are left out of Lowest Premium and Highest Commission.</li>
              {settings && !settings.tax_verified && <li className="text-amber-700"><Info className="mr-1 inline size-3" />Tax rules not yet marked verified by Admin.</li>}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
