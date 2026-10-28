import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import { Bike, Bus, Car, Check, ChevronDown, FileDown, FileText, FolderOpen, HelpCircle, Info, MessageCircle, Save, Send, ShieldCheck, Tractor, Truck, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiGet, apiGetDownload, apiGetOpen, apiPost, apiPut } from "@/lib/api";
import { quoteMessage, shareQuoteOnWhatsApp, waNumber } from "@/lib/whatsapp";
import { useAgentOptions } from "@/lib/auth";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { Availability, CalcMeta, CalcProduct, InsurerInputs, InsurerQuote, MasterRow, PreviewOut, Quotation, QuoteIn, User, VehicleDetails } from "@/lib/types";

const PCV_KIND_OF: Record<string, VehicleDetails["pcv_kind"]> = { "PCV - Taxi": "Taxi", "PCV - Bus": "Bus", "PCV - School Bus": "School Bus", "PCV - 3W Auto": "3W" };
const PRODUCTS: { key: CalcProduct; label: string; icon: typeof Car; color: string }[] = [
  { key: "Two Wheeler", label: "Two Wheeler", icon: Bike, color: "text-[#1E293B]" }, { key: "Private Car", label: "Private Car", icon: Car, color: "text-[#2563EB]" },
  { key: "PCV", label: "PCV (Bus/Taxi)", icon: Bus, color: "text-[#475569]" }, { key: "GCV", label: "GCV (Truck)", icon: Truck, color: "text-[#EA580C]" },
  { key: "Misc D", label: "MISC-D / Tractor", icon: Tractor, color: "text-[#15803D]" },
];
const BLANK: VehicleDetails = { product_type: "Private Car", policy_type: "Package", customer_type: "Individual", customer_name: "", electric: false, pcv_kind: "Taxi",
  gcv_carrier: "Public", previous_ncb: 0, claim_last_year: false };
const newInputs = (insurer: string): InsurerInputs => ({ insurer, addon_premiums: {}, addon_availability: {}, selected_addons: [], pa_owner: true, pa_owner_si: 1500000, unnamed_pa: false,
  unnamed_pa_si: 100000, tppd_restricted: false, ll_paid_driver: true, override_decline: false });
const STATUS_LABEL: Record<string, string> = { declined: "DECLINED", restricted: "RESTRICTED", ineligible: "NOT ELIGIBLE", incomplete: "INCOMPLETE" };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const num = (s: string) => (s === "" ? null : Number(String(s).replace(/,/g, "")));
const inr = (n: number | null | undefined) => (n == null ? "—" : Math.round(n).toLocaleString("en-IN"));
const logoUrl = (n: string) => `/api/calculator/insurers/${encodeURIComponent(n)}/logo`;

function Card({ n, title, sub, right, children, className, testId }: { n?: number; title: string; sub?: string; right?: React.ReactNode; children: React.ReactNode; className?: string; testId: string }) {
  return (
    <section data-testid={testId} className={cn("rounded-lg border border-[#DBE4F3] bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]", className)}>
      <div className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {n && <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[#1D4ED8] text-sm font-semibold text-white">{n}</span>}
        <h3 className={cn("text-[15px] font-semibold text-[#1E3A8A]", !sub && "whitespace-nowrap")}>{title}{sub && <span className="font-normal text-[#2563EB]"> {sub}</span>}</h3>
        {right && <div className="ml-auto">{right}</div>}
      </div>
      {children}
    </section>
  );
}

function Field({ label, req, err, children, className }: { label: string; req?: boolean; err?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <label data-missing={err ? "true" : undefined} className={cn("block min-w-0 space-y-1 text-[12px] text-[#334155]", err && "text-[#DC2626] [&_button]:border-[#DC2626] [&_input]:border-[#DC2626] [&_input]:bg-[#FEF2F2] [&>div]:border-[#DC2626]", className)}>
      <span className="block truncate leading-4" title={err ? `${label} is required to calculate the premium` : label}>{label}{req && <span className="text-[#DC2626]"> *</span>}{err && <span className="ml-1 text-[10px] font-semibold">Required</span>}</span>{children}
    </label>
  );
}

function Logo({ name, has, className }: { name: string; has: boolean; className?: string }) {
  return has ? <img src={logoUrl(name)} alt="" className={cn("object-contain", className)} /> : null;
}

function Mark({ a, onClick, testId }: { a: Availability; onClick?: () => void; testId: string }) {
  const cls = a === "available" ? "bg-[#16A34A] text-white" : a === "not_available" ? "bg-[#DC2626] text-white" : "bg-[#E2E8F0] text-[#64748B]";
  const Icon = a === "available" ? Check : a === "not_available" ? X : HelpCircle;
  return (
    <button type="button" data-testid={testId} onClick={onClick} disabled={!onClick} title={a === "unknown" ? "Unknown / unverified" : a === "available" ? "Available" : "Not available"}
      className={cn("inline-flex size-[18px] items-center justify-center rounded-full transition-transform duration-150 enabled:hover:scale-110", cls)}>
      <Icon className="size-3" strokeWidth={3} />
    </button>
  );
}

function Toggle({ on, onChange, disabled, testId }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; testId: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} data-testid={testId} disabled={disabled} onClick={() => onChange(!on)}
      className={cn("relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 disabled:opacity-50", on ? "bg-[#2563EB]" : "bg-[#CBD5E1]")}>
      <span className={cn("absolute left-0.5 top-0.5 block size-4 rounded-full bg-white shadow transition-transform duration-200", on ? "translate-x-4" : "translate-x-0")} />
    </button>
  );
}

function InsurerHead({ name, has, compact }: { name: string; has: boolean; compact?: boolean }) {
  return compact ? (
    <div className="flex items-center justify-center gap-1.5"><Logo name={name} has={has} className="h-6 max-w-14" /><span className="text-[12px] font-semibold text-[#0F172A]">{name}</span></div>
  ) : (
    <div className="flex flex-col items-center gap-0.5"><Logo name={name} has={has} className="h-7 max-w-24" /><span className="text-[12px] font-semibold leading-tight text-[#0F172A]">{name}</span></div>
  );
}

export default function Calculator() {
  const me = useOutletContext<User>();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const editId = params.get("id");
  const meta = useQuery({ queryKey: ["calc-meta"], queryFn: () => apiGet<CalcMeta>("/calculator/meta"), staleTime: 0, refetchOnMount: "always" });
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
  const [portalEdit, setPortalEdit] = useState(false);
  const [addonEdit, setAddonEdit] = useState(false);
  const [openOther, setOpenOther] = useState(false);
  const [viewProducts, setViewProducts] = useState<string | null>(null);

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
    enabled: debounced.insurers.length > 0 && !!debounced.vehicle.product_code && debounced.vehicle.customer_name.trim().length >= 2,
    placeholderData: (p) => p,
  });
  const quotes: InsurerQuote[] = preview.data?.quotes ?? [];
  const qOf = (name: string) => quotes.find((q) => q.insurer === name);
  const insurers = meta.data?.insurers ?? [];
  const hasLogo = (n: string) => !!insurers.find((i) => i.name === n)?.has_logo;
  const restrictedFor = (n: string) => {
    const r = insurers.find((i) => i.name === n);
    if (!r || r.status !== "restricted" || !r.restriction) return null;
    if (r.restriction.effective_from > new Date().toISOString().slice(0, 10)) return null;
    return r.restriction.scope === "global" || r.restriction.product_types.includes(v.product_type) ? r.restriction.reason : null;
  };
  const cols = ins.map((i) => i.insurer);
  const toggleInsurer = (n: string) => {
    if (cols.includes(n)) return setIns((p) => p.filter((i) => i.insurer !== n));
    const why = restrictedFor(n);
    if (why) return toast.error(`This insurance company is currently restricted. Please select another company. (${why})`);
    setIns((p) => [...p, newInputs(n)]);
  };
  const selectable = insurers.filter((i) => !restrictedFor(i.name)).map((i) => i.name);
  const allSelected = selectable.length > 0 && selectable.every((n) => cols.includes(n));
  const selectAll = (on: boolean) => setIns(on ? [...ins, ...selectable.filter((n) => !cols.includes(n)).map(newInputs)] : []);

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
    onSuccess: (q) => { setSavedId(q.id); setAgentId(q.agent_id ?? ""); qc.invalidateQueries({ queryKey: ["calc-quotes"] }); qc.invalidateQueries({ queryKey: ["calc-analysis"] }); qc.setQueryData(["calc-quote", q.id], q); toast.success(`${q.number} saved · revision ${q.revision}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const doSave = () => {
    if (!v.product_code) {
      toast.error("Select the Product Sub Category before calculating premiums");
      return;
    }
    if (me.role !== "agent" && !agentId) {
      toast.error("Select the partner this quotation is issued for");
      document.querySelector("[data-testid='calc-partner-box']")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    save.mutate();
  };
  const [pdfBusy, setPdfBusy] = useState(false);
  const getPdf = async (inline: boolean) => {
    const path = pdfUrl(inline)?.replace(/^\/api/, "");
    if (!path) return;
    const sel = pdfPick.length ? pdfPick : cols;
    const skipped = sel.filter((n) => preview.data?.quotes.find((q) => q.insurer === n)?.status === "incomplete");
    setPdfBusy(true);
    try {
      await (inline ? apiGetOpen : apiGetDownload)(path, "Quotation.pdf");
      if (skipped.length) toast.warning(`Left out of the PDF (incomplete premium): ${skipped.join(", ")}`);
      else if (!inline) toast.success("Quotation PDF downloaded");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPdfBusy(false);
    }
  };
  const savedNo = savedId ? qc.getQueryData<Quotation>(["calc-quote", savedId])?.number ?? null : null;
  const shareWa = async () => {
    const path = pdfUrl(false)?.replace(/^\/api/, "");
    if (!path || !savedId) return;
    if (!waNumber(v.mobile)) toast.warning("No valid customer mobile — pick the contact in WhatsApp");
    const sel = pdfPick.length ? pdfPick : cols;
    const qs = (preview.data?.quotes ?? []).filter((q) => sel.includes(q.insurer));
    setPdfBusy(true);
    try {
      const how = await shareQuoteOnWhatsApp(`${path}&sheet=single`, savedNo ?? "Quotation", v.mobile, quoteMessage(savedNo ?? "", v, qs));
      if (how === "opened") toast.success("PDF downloaded — attach it in the WhatsApp chat that just opened");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPdfBusy(false);
    }
  };
  const pdfUrl = (inline: boolean) => savedId ? `/api/calculator/quotes/${savedId}/pdf?insurers=${encodeURIComponent((pdfPick.length ? pdfPick : cols).join("|"))}${inline ? "&inline=true" : ""}` : null;
  const reset = () => { setV(BLANK); setIns([]); setSavedId(null); setPdfPick([]); nav("/calculator"); };
  const showComm = meta.data?.can_see_commission ?? false;
  const covers = meta.data?.addon_covers ?? [];
  const isTW = v.product_type === "Two Wheeler";
  const setReg = (raw: string) => {
    const reg = raw.toUpperCase();
    const c = reg.replace(/[^A-Z0-9]/g, "");
    const m = /^([A-Z]{2})(\d{1,2})/.exec(c);
    const code = m ? `${m[1]}${m[2].padStart(2, "0")}` : null;
    const loc = code ? meta.data?.rto_locations?.[code] ?? meta.data?.rto_states?.[code.slice(0, 2)] ?? null : null;
    setV((p) => ({ ...p, reg_no: reg, rto_code: code, rto_location: loc }));
  };
  const subcats = meta.data?.product_subcategories?.[v.product_type] ?? [];
  // fields the premium engine needs — highlighted once insurers are being compared
  const hasOD = v.policy_type !== "SATP";
  const chk = cols.length > 0;
  const miss = {
    sub: chk && !v.product_code, name: chk && v.customer_name.trim().length < 2, reg: chk && !(v.reg_no ?? "").trim(),
    cc: chk && v.cc == null && (v.product_type === "Private Car" || v.product_type === "Two Wheeler" || (v.product_type === "PCV" && v.pcv_kind === "Taxi")),
    gvw: chk && v.product_type === "GCV" && v.gvw == null, idv: chk && hasOD && !v.idv, year: chk && hasOD && !v.manufacture_year,
  };
  const coverFixed = v.product_type === "Private Car" || v.product_type === "Two Wheeler";
  const pickSub = (code: string) => setV((p) => ({ ...p, product_code: code || null,
    ...(coverFixed && code ? { policy_type: code.endsWith("SAOD") ? "SAOD" : code.endsWith("SATP") ? "SATP" : "Package" } : {}),
    ...(PCV_KIND_OF[code] ? { pcv_kind: PCV_KIND_OF[code] } : {}) }));
  const isGCV = v.product_type === "GCV";
  const settings = meta.data?.settings;
  const bundleOpts = (n: string) => (bundles.data ?? []).filter((b) => b.active && b.data.insurer === n && b.data.product_type === v.product_type);
  const anyBundles = cols.some((n) => bundleOpts(n).length > 0);
  const inp = (n: string) => ins.find((x) => x.insurer === n)!;

  const cell = (n: string, k: keyof InsurerQuote["breakdown"]) => {
    const q = qOf(n);
    if (!q) return "—";
    if (q.status !== "ok" && q.status !== "incomplete") return <span className="text-[11px] font-semibold text-[#DC2626]">{STATUS_LABEL[q.status]}</span>;
    if (k === "final_premium" && q.status === "incomplete") return <span data-testid={`calc-final-incomplete-${slug(n)}`} title={q.reasons.join("\n")} className="text-[12px] font-semibold text-[#B45309]">INCOMPLETE</span>;
    return inr(q.breakdown[k] as number);
  };
  const gstLabel = isGCV ? `GST (${settings?.gst_tp_gcv_percent ?? 5}% TP · ${settings?.gst_od_percent ?? 18}% OD + Add-ons) (₹)` : `GST @ ${settings?.gst_od_percent ?? 18}% (on OD + Add-ons) (₹)`;
  const ROWS: [string, keyof InsurerQuote["breakdown"], boolean?][] = [["Basic OD Premium (₹)", "basic_od"], ["OD Discount (₹)", "od_discount"], ["No Claim Bonus (₹)", "ncb"],
    ["Net OD Premium (₹)", "net_od", true], ["Third Party Premium (₹)", "tp"], ["Add-on Premium (₹)", "addons"], [gstLabel, "gst"]];
  const extraRows = ([["TPPD discount (₹)", "tppd_discount"], ["PA to Owner (₹)", "pa_owner"], ["Unnamed PA (₹)", "unnamed_pa"], ["Paid driver PA / LL (₹)", "paid_driver"]] as [string, keyof InsurerQuote["breakdown"]][])
    .filter(([, k]) => quotes.some((q) => (q.breakdown[k] as number) > 0));
  const allRows: [string, keyof InsurerQuote["breakdown"], boolean?][] = [...ROWS.slice(0, 5), ...extraRows, ...ROWS.slice(5)];
  const td = "border-l border-[#E2E8F0] px-2 text-center font-mono text-[13px] tabular-nums";

  return (
    <div className="-m-2 space-y-3 bg-[#F4F7FC] p-2 animate-rise" data-testid="calculator-page">
      {/* header */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg bg-white px-3 py-2 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <FileText className="size-9 text-[#1D4ED8]" strokeWidth={1.6} />
        <div className="mr-auto min-w-0 flex-1">
          <h2 className="text-[19px] font-bold leading-tight text-[#1E3A8A]">Motor Insurance Quotation</h2>
          <p className="text-[13px] text-[#475569]">Create quotation for one or more insurance companies and generate a single PDF {existing.data && <b data-testid="calc-editing-number" className="text-[#1D4ED8]">· Editing {existing.data.number} (rev {existing.data.revision})</b>}</p>
        </div>
        <div className="flex max-w-full flex-wrap gap-2">
        <Button variant="outline" size="sm" data-testid="calc-save-draft-top" disabled={!ins.length || save.isPending} onClick={doSave}><Save className="size-4" /> Save Draft</Button>
        <Button variant="outline" size="sm" data-testid="calc-load-previous" onClick={() => nav("/calculator/quotes")}><FolderOpen className="size-4" /> Load from Previous</Button>
        {pdfUrl(false) ? <Button size="sm" data-testid="calc-pdf-top" disabled={pdfBusy} onClick={() => getPdf(false)} className="bg-[#1D4ED8] text-white hover:bg-[#1E40AF]"><FileDown className="size-4" /> {pdfBusy ? "Preparing…" : "Generate PDF (Selected)"}</Button>
          : <Button size="sm" disabled className="bg-[#1D4ED8] text-white" data-testid="calc-pdf-top-disabled" title="Save the quotation first"><FileDown className="size-4" /> Generate PDF (Selected)</Button>}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px] 2xl:grid-cols-[minmax(0,1fr)_330px_270px]">
        {/* 1 — Vehicle & Customer */}
        <Card n={1} title="Vehicle & Customer Details" testId="calc-vehicle-card" className="lg:row-span-2 2xl:row-span-1"
          right={<div className="flex items-center gap-3"><label className="flex items-center gap-1.5 text-[12px] text-[#334155]"><Checkbox data-testid="calc-use-master" checked={useMaster} onCheckedChange={(c) => setUseMaster(!!c)} /> Use Make &amp; Model Master (Optional)</label>
            <Button size="sm" variant="outline" className="h-7 text-xs" data-testid="calc-clear-all" onClick={() => setV({ ...BLANK, product_type: v.product_type })}>Clear All</Button></div>}>
          <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
            <div className="min-w-[300px] flex-1">
              <p className="mb-1 text-[12px] text-[#334155]">Product Category <span className="text-[#DC2626]">*</span></p>
              <div className="grid grid-cols-5 gap-1.5">
                {PRODUCTS.map((p) => (
                  <button key={p.key} type="button" data-testid={`calc-product-${slug(p.key)}`} onClick={() => setV((x) => (x.product_type === p.key ? x : { ...x, product_type: p.key, product_code: null }))}
                    className={cn("flex min-w-0 flex-col items-center gap-0.5 rounded-md border px-1 py-1.5 text-center text-[11px] font-semibold leading-tight transition-colors duration-150",
                      v.product_type === p.key ? "border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8]" : "border-[#E2E8F0] text-[#1E293B] hover:border-[#93C5FD]")}>
                    <p.icon className={cn("size-8", p.color)} strokeWidth={1.7} />{p.label}
                  </button>
                ))}
              </div>
              <Field label="Product Sub Category" req err={miss.sub} className="mt-2">
                {subcats.length ? <SimpleSelect testId="calc-product-subcategory" searchable className="w-full" value={v.product_code ?? ""} onChange={pickSub} placeholder="Select product"
                  options={subcats.map((c) => ({ value: c, label: c }))} />
                  : <p data-testid="calc-subcategory-unmapped" className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[12px] text-amber-800">No Product Master product is mapped to {v.product_type} — ask Admin to review the product mapping.</p>}
              </Field>
              {subcats.length > 0 && !v.product_code && <p data-testid="calc-subcategory-required" className="mt-1 text-[11px] text-[#DC2626]">Select the Product Sub Category to calculate premiums.</p>}
            </div>
            <div className="shrink-0 pb-1">
              <p className="mb-1.5 text-[12px] text-[#334155]">Customer Type <span className="text-[#DC2626]">*</span></p>
              <div className="flex gap-4">
                {(["Individual", "Corporate"] as const).map((t) => (
                  <label key={t} className="flex items-center gap-1.5 text-[13px]"><input type="radio" className="size-4 accent-[#2563EB]" data-testid={`calc-customer-type-${t.toLowerCase()}`} checked={v.customer_type === t} onChange={() => set("customer_type", t)} /> {t}</label>
                ))}
              </div>
            </div>
          </div>
          {me.role !== "agent" && (
            <div className="mt-3 flex flex-wrap items-end gap-3 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 py-2" data-testid="calc-partner-box">
              <Field label="Quote issued for Partner" req className="min-w-64 flex-1"><SimpleSelect testId="calc-agent" className="w-full" value={agentId} onChange={setAgentId} placeholder="Select partner"
                options={(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.full_name} (${a.username})` }))} /></Field>
              <p className="pb-2 text-[11px] text-[#1E40AF]">Partner contact is printed under "For Assistance" on the PDF and the quote counts in that partner's conversion.</p>
            </div>
          )}
          <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] items-end gap-x-3 gap-y-2.5">
            <Field label="Customer Name" req err={miss.name}><Input data-testid="calc-customer-name" className="h-9" value={v.customer_name} onChange={(e) => set("customer_name", e.target.value)} /></Field>
            <Field label="Mobile No."><Input data-testid="calc-mobile" className="h-9" value={v.mobile ?? ""} onChange={(e) => set("mobile", e.target.value)} /></Field>
            <Field label="Registration No." req err={miss.reg}>
              <div className="flex h-9 overflow-hidden rounded-md border border-input focus-within:ring-2 focus-within:ring-[#93C5FD]">
                <input data-testid="calc-reg-no" className="min-w-0 flex-1 px-3 text-sm outline-none" value={v.reg_no ?? ""} onChange={(e) => setReg(e.target.value)} />
                {v.rto_code && <span data-testid="calc-rto-auto" title={`RTO ${v.rto_code}${v.rto_location ? ` · ${v.rto_location}` : ""} (auto from registration no.)`} className="flex items-center border-l bg-[#EFF6FF] px-2 text-xs font-semibold text-[#1D4ED8]">{v.rto_code}</span>}
              </div>
            </Field>
            <Field label="Make" req>{useMaster && makeList.length ? <SimpleSelect testId="calc-make" className="w-full" value={v.make ?? ""} onChange={(x) => set("make", x)} placeholder="Make" options={makeList.map((m) => ({ value: m, label: m }))} />
              : <Input data-testid="calc-make-input" className="h-9" value={v.make ?? ""} onChange={(e) => set("make", e.target.value)} />}</Field>
            <Field label="Model" req>{useMaster && modelList.length ? <SimpleSelect testId="calc-model" className="w-full" value={v.model ?? ""} onChange={pickModel} placeholder="Model" options={modelList.map((m) => ({ value: String(m.data.model), label: String(m.data.model) }))} />
              : <Input data-testid="calc-model-input" className="h-9" value={v.model ?? ""} onChange={(e) => set("model", e.target.value)} />}</Field>
            <Field label="Variant"><Input data-testid="calc-variant" className="h-9" value={v.variant ?? ""} onChange={(e) => set("variant", e.target.value)} /></Field>
            <Field label={v.electric ? "Battery Capacity (kW)" : "Cubic Capacity (CC)"} req={!isGCV} err={miss.cc}>
              <div className="flex h-9 overflow-hidden rounded-md border border-input focus-within:ring-2 focus-within:ring-[#93C5FD]">
                <input data-testid="calc-cc" type="number" className="min-w-0 flex-1 px-3 text-sm outline-none" value={v.cc ?? ""} onChange={(e) => set("cc", num(e.target.value))} />
                <span className="flex items-center border-l bg-[#F1F5F9] px-2 text-xs text-[#64748B]">{v.electric ? "kW" : "CC"}</span>
              </div>
            </Field>
            <Field label="IDV (₹)" req={hasOD} err={miss.idv}><Input data-testid="calc-idv" type="number" className="h-9" value={v.idv ?? ""} onChange={(e) => set("idv", num(e.target.value))} /></Field>
          </div>
          <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] items-end gap-x-3 gap-y-2.5">
            <Field label="Policy Type" req>{coverFixed ? <Input data-testid="calc-policy-type-fixed" className="h-9 bg-[#F1F5F9]" readOnly value={{ Package: "Package (OD + TP)", SAOD: "Standalone OD", SATP: "Liability only (SATP)" }[v.policy_type]} title="Set by the Product Sub Category" /> : <SimpleSelect testId="calc-policy-type" className="w-full" value={v.policy_type} onChange={(x) => set("policy_type", x as VehicleDetails["policy_type"])} placeholder="Policy type"
              options={[{ value: "Package", label: "Package (OD + TP)" }, { value: "SAOD", label: "Standalone OD" }, { value: "SATP", label: "Liability only (SATP)" }]} />}</Field>
            <Field label="Manufacture Year" req={hasOD} err={miss.year}><Input data-testid="calc-year" type="number" className="h-9" value={v.manufacture_year ?? ""} onChange={(e) => set("manufacture_year", num(e.target.value))} /></Field>
            <Field label="Fuel"><SimpleSelect testId="calc-fuel" className="w-full" value={v.fuel ?? ""} onChange={(x) => setV((p) => ({ ...p, fuel: x, electric: x === "Electric" }))} placeholder="Fuel" options={["Petrol", "Diesel", "CNG", "LPG", "Electric"].map((f) => ({ value: f, label: f }))} /></Field>
            {isGCV ? <Field label="GVW (kg)" req err={miss.gvw}><Input data-testid="calc-gvw" type="number" className="h-9" value={v.gvw ?? ""} onChange={(e) => set("gvw", num(e.target.value))} /></Field>
              : v.product_type === "PCV" ? <Field label="PCV type"><SimpleSelect testId="calc-pcv-kind" className="w-full" value={v.pcv_kind} onChange={(x) => set("pcv_kind", x as VehicleDetails["pcv_kind"])} placeholder="Type" options={["Taxi", "Bus", "School Bus", "3W"].map((k) => ({ value: k, label: k }))} /></Field>
              : <Field label="Seating (passengers)"><Input data-testid="calc-seating" type="number" className="h-9" value={v.seating ?? ""} onChange={(e) => set("seating", num(e.target.value))} /></Field>}
            {isGCV && <Field label="Carrier"><SimpleSelect testId="calc-gcv-carrier" className="w-full" value={v.gcv_carrier} onChange={(x) => set("gcv_carrier", x as VehicleDetails["gcv_carrier"])} placeholder="Carrier" options={[{ value: "Public", label: "Public carrier" }, { value: "Private", label: "Private carrier" }]} /></Field>}
            {(isGCV || v.product_type === "PCV") && <Field label="Seating (passengers)"><Input data-testid="calc-seating-cv" type="number" className="h-9" value={v.seating ?? ""} onChange={(e) => set("seating", num(e.target.value))} /></Field>}
          </div>
          <div className="mt-3 rounded-md border border-[#DBE4F3] p-2.5" data-testid="calc-additional-card">
            <h3 className="mb-2 flex flex-wrap items-center gap-2 text-[14px] font-semibold text-[#1E3A8A]"><span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#1D4ED8] text-xs font-semibold text-white">4</span>Additional Details<span className="font-normal text-[#2563EB]">(Optional) – Coverage options, TPPD limit and other details (Per Insurance Company)</span></h3>
          {cols.length === 0 ? <p className="text-sm text-[#64748B]">Select insurers first.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12px]" data-testid="calc-additional-table">
                <thead><tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A]"><th className="whitespace-nowrap px-2 py-1.5 text-left font-semibold">Particulars</th><th className="whitespace-nowrap px-2 text-left font-semibold">Applicable Products</th><th className="min-w-[230px] px-2 text-left font-semibold">Rules / Remarks</th>{cols.map((n) => <th key={n} className="min-w-40 border-l border-[#E2E8F0] px-2 py-1"><InsurerHead name={n} has={hasLogo(n)} compact /></th>)}</tr></thead>
                <tbody>
                  <tr className="border-b border-[#F1F5F9]"><td className="whitespace-nowrap px-2 py-1.5">PA to Owner Cover</td><td className="whitespace-nowrap px-2">All (individual owner)</td><td className="px-2">Optional. Not allowed for Corporate customers.</td>
                    {cols.map((n) => { const i = inp(n); const corp = v.customer_type === "Corporate"; return <td key={n} className="border-l border-[#F1F5F9] px-2"><div className="flex items-center justify-center gap-2"><Toggle testId={`calc-pa-owner-${slug(n)}`} disabled={corp} on={i.pa_owner && !corp} onChange={(x) => setIn(n, { pa_owner: x })} /><Input data-testid={`calc-pa-owner-si-${slug(n)}`} disabled={corp || !i.pa_owner} className="h-7 w-[84px] px-1 text-center text-xs" value={corp ? 0 : (i.pa_owner_si ?? 1500000).toLocaleString("en-IN")} onChange={(e) => setIn(n, { pa_owner_si: num(e.target.value) })} /></div></td>; })}</tr>
                  <tr className="border-b border-[#F1F5F9]"><td className="whitespace-nowrap px-2 py-1.5">Unnamed PA Cover</td><td className="whitespace-nowrap px-2">All (global rule)</td><td className="px-2">Optional. (SI ÷ ₹10,000) × global rate × covered seats.</td>
                    {cols.map((n) => { const i = inp(n); return <td key={n} className="border-l border-[#F1F5F9] px-2"><div className="flex items-center justify-center gap-2"><Toggle testId={`calc-unnamed-pa-${slug(n)}`} on={i.unnamed_pa} onChange={(x) => setIn(n, { unnamed_pa: x })} />
                      <SimpleSelect testId={`calc-unnamed-pa-si-${slug(n)}`} className="w-[92px]" value={String(i.unnamed_pa_si)} onChange={(x) => setIn(n, { unnamed_pa_si: Number(x) })} placeholder="SI"
                        options={[10000, 25000, 50000, 100000, 200000].map((x) => ({ value: String(x), label: `₹${x.toLocaleString("en-IN")}` }))} />
                      <Input data-testid={`calc-unnamed-pa-seats-${slug(n)}`} type="number" min={1} title="Covered seats" placeholder="seats" disabled={!i.unnamed_pa} className="h-7 w-14 px-1 text-center text-xs" value={i.unnamed_pa_seats ?? v.seating ?? ""} onChange={(e) => setIn(n, { unnamed_pa_seats: num(e.target.value) })} /></div></td>; })}</tr>
                  <tr className="border-b border-[#F1F5F9]"><td className="whitespace-nowrap px-2 py-1.5">TPPD Limit</td><td className="whitespace-nowrap px-2">All products</td><td className="px-2">Optional. Select applicable TPPD limit.</td>
                    {cols.map((n) => { const i = inp(n); const ok = qOf(n)?.applied.tppd_available !== false; return <td key={n} className="border-l border-[#F1F5F9] px-2 py-1"><SimpleSelect testId={`calc-tppd-${slug(n)}`} value={i.tppd_restricted ? "r" : "d"} onChange={(x) => setIn(n, { tppd_restricted: x === "r" })} placeholder="TPPD"
                      options={[{ value: "d", label: `Default (${settings?.tppd_default_limit ?? "7.5 Lakh"})` }, ...(ok || i.tppd_restricted ? [{ value: "r", label: "Restricted (₹6,000)" }] : [])]} />{!ok && <p className="mt-0.5 text-[10px] text-[#B45309]" data-testid={`calc-tppd-na-${slug(n)}`}>₹6,000 option not configured for this insurer / product</p>}</td>; })}</tr>
                  <tr className="border-b border-[#F1F5F9]"><td className="whitespace-nowrap px-2 py-1.5">LL or PA to Paid Driver</td><td className="whitespace-nowrap px-2">Except GCV</td><td className="px-2">{isTW ? `Two Wheeler: ₹${settings?.tw_pa_paid_driver ?? 50} PA to Paid Driver, compulsory.` : "Required for all products except Goods Carrying Vehicles."}</td>
                    {cols.map((n) => { const i = inp(n); return <td key={n} className="border-l border-[#F1F5F9] px-2 py-1" data-testid={`calc-paid-driver-${slug(n)}`}>{isTW ? <span className="block text-center">Compulsory (₹{settings?.tw_pa_paid_driver ?? 50})</span> : isGCV ? <span className="block text-center text-[#64748B]">Not applicable</span>
                      : <SimpleSelect testId={`calc-ll-${slug(n)}`} value={i.ll_paid_driver ? "y" : "n"} onChange={(x) => setIn(n, { ll_paid_driver: x === "y" })} placeholder="LL" options={[{ value: "y", label: "Default (As per policy)" }, { value: "n", label: "Not opted" }]} />}</td>; })}</tr>
                  {anyBundles && (
                    <tr className="border-b border-[#F1F5F9]"><td className="px-2 py-1.5">Add-on Bundle</td><td className="px-2">As configured</td><td className="px-2">Bundle covers are never charged twice.</td>
                      {cols.map((n) => { const i = inp(n); const opts = bundleOpts(n); return <td key={n} className="border-l border-[#F1F5F9] px-2 py-1">{opts.length ? <SimpleSelect testId={`calc-bundle-${slug(n)}`} value={i.bundle_id ?? ""} onChange={(x) => setIn(n, { bundle_id: x || null })} allLabel="No bundle" placeholder="Bundle" options={opts.map((b) => ({ value: b.id, label: String(b.data.name) }))} /> : <span className="block text-center text-[#94A3B8]">—</span>}</td>; })}</tr>
                  )}
                  {me.role === "admin" && quotes.some((q) => q.status === "declined" || q.inputs.override_decline) && (
                    <tr><td className="px-2 py-1.5 text-[#B91C1C]">Override declined RTO</td><td className="px-2">Admin only</td><td className="px-2">Audited. Give a reason.</td>
                      {cols.map((n) => { const i = inp(n); const dec = qOf(n)?.status === "declined" || i.override_decline; return <td key={n} className="border-l border-[#F1F5F9] px-2">{dec ? <div className="flex items-center gap-1"><Checkbox data-testid={`calc-override-${slug(n)}`} checked={i.override_decline} onCheckedChange={(c) => setIn(n, { override_decline: !!c })} /><Input data-testid={`calc-override-reason-${slug(n)}`} placeholder="reason" className="h-6 text-xs" value={i.override_reason ?? ""} onChange={(e) => setIn(n, { override_reason: e.target.value })} /></div> : null}</td>; })}</tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          </div>
          <div className="mt-2.5 rounded-md bg-[#F8FAFC]" data-testid="calc-other-details">
            <button type="button" data-testid="calc-other-toggle" onClick={() => setOpenOther((o) => !o)} className="flex w-full items-center gap-2 px-2 py-1.5 text-[12px] font-semibold text-[#1D4ED8]">
              <ChevronDown className={cn("size-4 transition-transform duration-200", openOther ? "" : "-rotate-90")} /> Other Vehicle Details (Optional)
            </button>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] items-end gap-x-3 gap-y-2 px-2 pb-2">
              <Field label="Engine No."><Input data-testid="calc-engine" className="h-8" value={v.engine_no ?? ""} onChange={(e) => set("engine_no", e.target.value)} /></Field>
              <Field label="Chassis No."><Input data-testid="calc-chassis" className="h-8" value={v.chassis_no ?? ""} onChange={(e) => set("chassis_no", e.target.value)} /></Field>
              <Field label="Previous Year NCB"><SimpleSelect testId="calc-prev-ncb" className="w-full" value={String(v.previous_ncb)} onChange={(x) => set("previous_ncb", Number(x))} placeholder="NCB" options={(settings?.ncb_slabs ?? [0]).map((n) => ({ value: String(n), label: `${n}%` }))} /></Field>
              {openOther && <>
                <Field label="Zone"><SimpleSelect testId="calc-zone" className="w-full" value={v.zone ?? ""} onChange={(x) => set("zone", (x || null) as VehicleDetails["zone"])} allLabel={`Auto (${preview.data?.zone ?? "—"})`} placeholder="Zone" options={["A", "B", "C"].map((z) => ({ value: z, label: `Zone ${z}` }))} /></Field>
                <label className="flex h-8 items-center gap-2 text-[12px]"><Checkbox data-testid="calc-claim" checked={v.claim_last_year} onCheckedChange={(c) => set("claim_last_year", !!c)} /> Claim last year</label>
                <Field label="Policy start"><Input data-testid="calc-policy-start" type="date" className="h-8" value={v.policy_start ?? ""} onChange={(e) => set("policy_start", e.target.value || null)} /></Field>
                <Field label="Existing TP insurer"><Input data-testid="calc-existing-tp" className="h-8" value={v.existing_tp_insurer ?? ""} onChange={(e) => set("existing_tp_insurer", e.target.value)} /></Field>
                <Field label="Existing TP expiry"><Input data-testid="calc-existing-tp-expiry" type="date" className="h-8" value={v.existing_tp_expiry ?? ""} onChange={(e) => set("existing_tp_expiry", e.target.value || null)} /></Field>
                <Field label="Customer Email"><Input data-testid="calc-email" className="h-8" value={v.email ?? ""} onChange={(e) => set("email", e.target.value)} /></Field>
                <Field label="Customer Address" className="col-span-2"><Input data-testid="calc-address" className="h-8" value={v.address ?? ""} onChange={(e) => set("address", e.target.value)} /></Field>
              </>}
            </div>
          </div>
        </Card>

        {/* 2 — Select Insurance Companies */}
        <Card n={2} title="Select Insurance Companies" testId="calc-insurer-card"
          right={<label className="flex items-center gap-1.5 whitespace-nowrap text-[12px] text-[#334155]"><Checkbox data-testid="calc-select-all" checked={allSelected} onCheckedChange={(c) => selectAll(!!c)} /> Select All</label>}>
          <ul className="max-h-[392px] divide-y divide-[#F1F5F9] overflow-auto pr-1">
            {insurers.filter((i) => !restrictedFor(i.name) || cols.includes(i.name)).map((i) => {
              const why = restrictedFor(i.name);
              return (
                <li key={i.name} className={cn(why && "opacity-60")}>
                  <div className="flex items-center gap-2 py-1.5">
                    <Checkbox data-testid={`calc-insurer-${slug(i.name)}`} checked={cols.includes(i.name)} onCheckedChange={() => toggleInsurer(i.name)} />
                    <span className="flex h-7 w-12 shrink-0 items-center justify-center">{i.has_logo ? <img src={logoUrl(i.name)} alt="" className="max-h-7 max-w-12 object-contain" /> : <span className="text-[9px] font-bold text-[#94A3B8]">{i.name.slice(0, 4).toUpperCase()}</span>}</span>
                    <span className="flex-1 text-[12px] leading-tight text-[#0F172A]">{i.name}{why && <span className="ml-1 rounded bg-[#FEE2E2] px-1 text-[10px] font-semibold text-[#B91C1C]" title={why}>Restricted</span>}</span>
                    <button type="button" data-testid={`calc-view-products-${slug(i.name)}`} onClick={() => setViewProducts(viewProducts === i.name ? null : i.name)} className="text-[11px] text-[#2563EB] hover:underline">View Products</button>
                  </div>
                  {viewProducts === i.name && (
                    <p data-testid={`calc-products-${slug(i.name)}`} className="mb-1.5 ml-6 rounded bg-[#F8FAFC] px-2 py-1 text-[11px] text-[#475569]">
                      {(meta.data?.products ?? []).map((p) => {
                        const r = i.status === "restricted" && i.restriction && (i.restriction.scope === "global" || i.restriction.product_types.includes(p));
                        return <span key={p} className={cn("mr-2 inline-block", r ? "text-[#B91C1C] line-through" : "text-[#166534]")}>{p}</span>;
                      })}
                      {i.restriction && i.status === "restricted" && <span className="block text-[#B91C1C]">Restricted: {i.restriction.reason}</span>}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>

        {/* right column: summary + quick actions */}
        <div className="space-y-3 2xl:row-span-2">
          <Card title="Customer & Vehicle Summary" testId="calc-summary-card" right={<button type="button" data-testid="calc-summary-edit" className="text-[12px] text-[#2563EB] underline" onClick={() => document.querySelector("[data-testid='calc-customer-name']")?.scrollIntoView({ behavior: "smooth", block: "center" })}>Edit</button>}>
            <dl className="grid grid-cols-[104px_10px_1fr] gap-y-1.5 text-[13px]">
              {([["Customer Type", v.customer_type], ["Customer Name", v.customer_name], ["Mobile No.", v.mobile], ["Vehicle No.", v.reg_no], ["RTO", v.rto_code ? `${v.rto_code}${v.rto_location ? ` · ${v.rto_location}` : ""}` : null], ["Product", v.product_code ? `${v.product_type} · ${v.product_code}` : v.product_type],
                ["Make & Model", [v.make, v.model].filter(Boolean).join(" - ")], ["Variant", v.variant], ["Year", v.manufacture_year], ["Fuel Type", v.fuel], [v.electric ? "kW" : "CC", v.cc],
                ["IDV", v.idv != null ? `₹ ${inr(v.idv)}` : null], ["Policy Type", v.policy_type]] as [string, unknown][]).map(([k, val]) => (
                <div key={k} className="contents"><dt className="text-[#334155]">{k}</dt><dd className="text-[#64748B]">:</dd><dd data-testid={`calc-summary-${slug(k)}`} className={cn("text-[#0F172A]", (k === "Mobile No." || k === "Vehicle No." || k === "IDV") && "font-semibold")}>{val != null && val !== "" ? String(val) : "—"}</dd></div>
              ))}
            </dl>
          </Card>
          <Card title="Quick Actions" testId="calc-actions-card">
            <div className="space-y-2">
              {cols.length > 1 && (
                <div className="rounded border border-[#E2E8F0] p-2 text-[11px]">
                  <p className="mb-1 text-[#64748B]">Insurers in the PDF (none ticked = all)</p>
                  {cols.map((n) => <label key={n} className="flex items-center gap-2 py-0.5"><Checkbox data-testid={`calc-pdf-pick-${slug(n)}`} checked={pdfPick.includes(n)} onCheckedChange={(c) => setPdfPick((p) => (c ? [...p, n] : p.filter((x) => x !== n)))} /> {n}</label>)}
                </div>
              )}
              {pdfUrl(false) ? <Button data-testid="calc-generate-pdf" disabled={pdfBusy} onClick={() => getPdf(false)} className="w-full bg-[#1D4ED8] text-white hover:bg-[#1E40AF]">{pdfBusy ? "Preparing…" : "Generate PDF (Selected)"}</Button>
                : <Button disabled className="w-full bg-[#1D4ED8] text-white" data-testid="calc-generate-pdf-disabled" title="Save the quotation first">Generate PDF (Selected)</Button>}
              <Button data-testid="calc-whatsapp-share" disabled={!savedId || pdfBusy} onClick={shareWa} title={savedId ? "Send the quote PDF to the customer on WhatsApp" : "Save the quotation first"}
                className="w-full bg-[#16A34A] text-white transition-colors duration-150 hover:bg-[#15803D]"><MessageCircle className="size-4" /> Share on WhatsApp</Button>
              {pdfUrl(true) ? <Button variant="outline" data-testid="calc-preview-pdf" disabled={pdfBusy} onClick={() => getPdf(true)} className="w-full border-[#2563EB] text-[#1D4ED8]">Preview PDF</Button>
                : <Button variant="outline" disabled className="w-full border-[#2563EB] text-[#1D4ED8]" data-testid="calc-preview-pdf-disabled">Preview PDF</Button>}
              <Button variant="outline" className="w-full border-[#2563EB] text-[#1D4ED8]" data-testid="calc-save-draft" disabled={!ins.length || save.isPending} onClick={doSave}>{savedId ? "Save Changes (new revision)" : "Save Draft"}</Button>
              <Button variant="outline" className="w-full border-[#2563EB] text-[#1D4ED8]" data-testid="calc-reset" onClick={reset}>Reset Form</Button>
              <Button variant="outline" className="w-full text-xs" disabled data-testid="calc-send-quote-request" title="Disabled until separately approved"><Send className="size-3.5" /> Send Quote Request (not enabled)</Button>
              <Button variant="outline" className="w-full text-xs" disabled data-testid="calc-issuance-request" title="Disabled until separately approved"><ShieldCheck className="size-3.5" /> Policy Issuance Request (not enabled)</Button>
            </div>
          </Card>
        </div>

        {/* 3 — Premium comparison + add-on availability */}
        <Card n={3} title="Premium Comparison" sub="(Per Insurance Company)" testId="calc-comparison-card" className="lg:col-span-2"
          right={cols.length > 0 && <label className="flex items-center gap-1.5 text-[12px] text-[#334155]"><Checkbox data-testid="calc-portal-edit" checked={portalEdit || v.product_type === "Private Car"} disabled={v.product_type === "Private Car"} onCheckedChange={(c) => setPortalEdit(!!c)} /> Enter insurer portal values</label>}>
          {cols.length === 0 ? <p className="py-6 text-center text-sm text-[#64748B]">Select one or more insurance companies.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse" data-testid="calc-comparison-table">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]">
                    <th className="w-60 px-2 py-2 text-left text-[13px] font-semibold text-[#0F172A]">Particulars</th>
                    {cols.map((n) => {
                      const q = qOf(n);
                      return (
                        <th key={n} className="min-w-36 border-l border-[#E2E8F0] px-2 py-1.5" data-testid={`calc-col-${slug(n)}`}>
                          <InsurerHead name={n} has={hasLogo(n)} />
                          {(q?.lowest_premium || (showComm && q?.highest_commission)) && (
                            <div className="mt-1 flex flex-wrap justify-center gap-1">
                              {q?.lowest_premium && <span data-testid={`calc-lowest-${slug(n)}`} className="rounded bg-[#DCFCE7] px-1.5 text-[10px] font-semibold text-[#166534]">Lowest Premium</span>}
                              {showComm && q?.highest_commission && <span data-testid={`calc-highest-comm-${slug(n)}`} className="rounded bg-[#EDE9FE] px-1.5 text-[10px] font-semibold text-[#5B21B6]">Highest Commission</span>}
                            </div>
                          )}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="text-[13px]">
                  {(portalEdit || v.product_type === "Private Car") && v.policy_type !== "SATP" && (
                    <>
                      <tr className="bg-[#EFF6FF]">
                        <td className="px-2 py-1 text-[12px] text-[#1E3A8A]">OD Discount % {v.product_type === "Private Car" ? <b className="text-[#DC2626]">(insurer portal) *</b> : "(blank = master)"}</td>
                        {cols.map((n) => <td key={n} className="border-l border-[#E2E8F0] px-2 py-1"><Input data-testid={`calc-od-discount-${slug(n)}`} type="number" className="h-7 text-center" value={inp(n).od_discount_percent ?? ""} onChange={(e) => setIn(n, { od_discount_percent: num(e.target.value) })} /></td>)}
                      </tr>
                      <tr className="bg-[#EFF6FF]">
                        <td className="px-2 py-1 text-[12px] text-[#1E3A8A]">Basic OD from portal (optional)</td>
                        {cols.map((n) => <td key={n} className="border-l border-[#E2E8F0] px-2 py-1"><Input data-testid={`calc-basic-od-override-${slug(n)}`} type="number" placeholder="tariff" className="h-7 text-center" value={inp(n).basic_od_override ?? ""} onChange={(e) => setIn(n, { basic_od_override: num(e.target.value) })} /></td>)}
                      </tr>
                    </>
                  )}
                  {allRows.map(([label, k, bold]) => (
                    <tr key={k} className={cn("border-b border-[#F1F5F9]", bold && "bg-[#EFF6FF] font-semibold")}>
                      <td className="px-2 py-[3px] text-[#1E293B]">{label}</td>
                      {cols.map((n) => <td key={n} data-testid={`calc-${k}-${slug(n)}`} className={cn(td, bold && "font-semibold")}>{cell(n, k)}</td>)}
                    </tr>
                  ))}
                  <tr className="bg-[#FEF3C7]" data-testid="calc-final-row">
                    <td className="px-2 py-2 text-[16px] font-bold text-[#0F172A]">Final Premium (₹)</td>
                    {cols.map((n) => {
                      const q = qOf(n);
                      return <td key={n} data-testid={`calc-final-${slug(n)}`} className={cn(td, "py-2 text-[18px] font-bold text-[#0F172A]", q?.lowest_premium && "bg-[#BBF7D0]", showComm && q?.highest_commission && "ring-2 ring-inset ring-[#8B5CF6]")}>{cell(n, "final_premium")}</td>;
                    })}
                  </tr>
                  {showComm && (
                    <tr className="text-[11px] text-[#5B21B6]" data-testid="calc-commission-row">
                      <td className="px-2 py-1">Expected commission (internal)</td>
                      {cols.map((n) => <td key={n} data-testid={`calc-commission-${slug(n)}`} className="border-l border-[#E2E8F0] px-2 py-1 text-center font-mono">{qOf(n)?.commission != null ? `₹ ${inr(qOf(n)!.commission)}` : "—"}</td>)}
                    </tr>
                  )}
                </tbody>
              </table>
              {quotes.filter((q) => q.reasons.length).map((q) => (
                <p key={q.insurer} data-testid={`calc-reasons-${slug(q.insurer)}`} className={cn("mt-1 text-[11px]", q.status === "ok" ? "text-[#64748B]" : "text-[#DC2626]")}><b>{q.insurer}:</b> {q.reasons.join(" · ")}</p>
              ))}

              {/* Add-on Coverage Availability — mandatory, immediately below Final Premium */}
              <div className="mt-2 rounded-lg border-2 border-[#E879F9] p-2" data-testid="calc-addon-availability">
                <div className="mb-1 flex items-center">
                  <p className="text-[14px] font-semibold text-[#1E3A8A]">Add-on Coverage Availability <span className="font-normal text-[#2563EB]">(Yes / No)</span></p>
                  {v.policy_type !== "SATP" && <label className="ml-auto flex items-center gap-1.5 text-[11px] text-[#334155]"><Checkbox data-testid="calc-addon-edit" checked={addonEdit} onCheckedChange={(c) => setAddonEdit(!!c)} /> Enter add-on premiums from portal</label>}
                </div>
                <table className="w-full border-collapse text-[12px]">
                  <thead><tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]"><th className="w-60 px-2 py-1 text-left font-semibold text-[#0F172A]">Add-on Cover</th>{cols.map((n) => <th key={n} className="min-w-36 border-l border-[#E2E8F0] px-2 py-1"><InsurerHead name={n} has={hasLogo(n)} compact /></th>)}</tr></thead>
                  <tbody>
                    {covers.map((c) => (
                      <tr key={c} className="border-b border-[#F8FAFC]">
                        <td className="px-2 py-[3px] text-[#1E293B]">{c}</td>
                        {cols.map((n) => {
                          const i = inp(n);
                          const a = qOf(n)?.availability[c] ?? i.addon_availability[c] ?? "unknown";
                          const next: Availability = a === "available" ? "not_available" : a === "not_available" ? "unknown" : "available";
                          return (
                            <td key={n} className="border-l border-[#F1F5F9] px-2 py-[3px]">
                              <div className="flex items-center justify-center gap-1.5">
                                <Mark a={a} testId={`calc-avail-${slug(c)}-${slug(n)}`} onClick={() => setIn(n, { addon_availability: { ...i.addon_availability, [c]: next } })} />
                                {addonEdit && v.policy_type !== "SATP" && (
                                  <Input data-testid={`calc-addon-premium-${slug(c)}-${slug(n)}`} type="number" placeholder="₹" className="h-6 w-20 px-1 text-center text-xs" value={i.addon_premiums[c] ?? ""}
                                    onChange={(e) => {
                                      const val = num(e.target.value);
                                      const prem = { ...i.addon_premiums };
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
                <p className="mt-1.5 flex justify-center gap-6 text-[11px] text-[#334155]"><span className="flex items-center gap-1"><Mark a="available" testId="calc-legend-yes" /> Available (Yes)</span><span className="flex items-center gap-1"><Mark a="not_available" testId="calc-legend-no" /> Not Available (No)</span><span className="flex items-center gap-1"><Mark a="unknown" testId="calc-legend-unknown" /> Unknown / Unverified</span></p>
              </div>
            </div>
          )}
        </Card>


        <section data-testid="calc-rules-card" className="self-start rounded-lg lg:col-span-2 2xl:col-span-1 border border-[#BFDBFE] bg-[#F5F9FF] p-3">
          <h3 className="mb-2 flex items-center gap-2 text-[15px] font-semibold text-[#1E3A8A]"><Info className="size-5 text-[#2563EB]" /> Important Rules</h3>
          <ul className="list-disc space-y-1 pl-4 text-[12px] text-[#1D4ED8]">
            <li>GST @ {settings?.gst_tp_gcv_percent ?? 5}% on TP is applicable only for GCV (Goods Carrying Vehicle).</li>
            <li>GST @ {settings?.gst_od_percent ?? 18}% on OD + Add-ons for all products.</li>
            <li>PA to Owner Cover is not allowed for Corporate customers.</li>
            <li>PA to Paid Driver (₹{settings?.tw_pa_paid_driver ?? 50}) is applicable only for Two Wheelers and compulsory.</li>
            <li>LL or PA to Paid Driver is required for all products except GCV.</li>
            <li>TPPD limit is optional and configurable in Admin Master.</li>
            <li>Coverage options are subject to insurer availability and policy type.</li>
            <li>OD discount comes from the matching OD Discount rule (Commission Grid matching); a typed portal discount overrides it.</li>
            <li>Declined / excluded RTOs come from Commission Grid → Declined RTOs.</li>
            {settings && !settings.tax_verified && <li className="text-[#B45309]">Tax rules not yet marked verified by Admin.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}
