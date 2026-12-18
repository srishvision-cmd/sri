import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { enterToNext } from "@/lib/enterToNext";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import { Bike, Bus, Car, Check, ChevronDown, Eye, FileDown, FileText, FolderOpen, HelpCircle, Info, MessageCircle, Save, Send, ShieldCheck, Tractor, Truck, X, Zap , Image as ImageIcon } from "lucide-react";
import { QuoteDocsPanel } from "@/components/QuoteDocsPanel";
import { QuoteRequestDialog } from "@/components/QuoteRequestDialog";
import { ConfirmQuoteDialog } from "@/components/ConfirmQuoteDialog";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SimpleSelect } from "@/components/SimpleSelect";
import { ApiError, apiGet, apiGetBlob, apiGetDownload, apiGetOpen, apiPost, apiPut } from "@/lib/api";
import { downloadAndOpenWhatsApp, pdfState, preparePdf, quoteMessage, shareQuoteOnWhatsApp, shareToast, subscribePdf, getPdfVersion, waNumber } from "@/lib/whatsapp";
import { useAgentOptions } from "@/lib/auth";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { mismatchHints } from "@/lib/mismatch";
import { eligibleList } from "@/lib/types";
import type { DocBundle, VehicleMasterRow, GcvRuleInfo, Availability, CalcMeta, CalcProduct, InsurerInputs, InsurerQuote, MasterRow, NcbProof, PreviewOut, Quotation, QuoteIn, User, VehicleDetails } from "@/lib/types";
import { activeProducts, productLabel, pcvKindLabel } from "@/lib/productNames";
import { AddonPricingSection, ageBand } from "@/components/AddonPricing";
import { depreciationFor, idvFrom, vehicleAgeMonths } from "@/lib/depreciation";

// fallback only — the server map (meta.pcv_kind_of) is the source of truth and is applied to every calculation / save
const PCV_KIND_FALLBACK: Record<string, VehicleDetails["pcv_kind"]> = { "PCV - Taxi": "Taxi", "PCV - Bus": "Bus", "PCV - School Bus": "School Bus", "PCV - 3W Auto": "3W", "PCV - Staff Bus": "Bus", "PCV - Maxi Cab": "Bus" };
const PRODUCTS: { key: CalcProduct; label: string; icon: typeof Car; color: string }[] = [
  { key: "Two Wheeler", label: "Two Wheeler", icon: Bike, color: "text-[#1E293B]" }, { key: "Private Car", label: "Private Car", icon: Car, color: "text-[#2563EB]" },
  { key: "PCV", label: "PCV (Bus/Taxi)", icon: Bus, color: "text-[#475569]" }, { key: "GCV", label: "GCV (Truck)", icon: Truck, color: "text-[#EA580C]" },
  { key: "Misc D", label: "MISC-D / Tractor", icon: Tractor, color: "text-[#15803D]" },
];
const BLANK: VehicleDetails = { product_type: "Private Car", vehicle_status: "New", policy_type: "Package", customer_type: "Individual", customer_name: "", electric: false, pcv_kind: "Taxi",
  gcv_carrier: "Public", previous_ncb: 0, claim_last_year: false, name_transfer: false };
/** New Vehicle defaults: 0% previous NCB (Manufacturing Year is never pre-filled — it follows the Registration Date or is typed). */
const newVehicleDefaults = (): Pick<VehicleDetails, "previous_ncb"> => ({ previous_ncb: 0 });
/** Year of a complete ISO date (yyyy-mm-dd); null while the date is still being typed. */
const yearOf = (d: string | null | undefined) => { const y = Number((d ?? "").slice(0, 4)); return y >= 1900 ? y : null; };
const blankQuote = (): VehicleDetails => ({ ...BLANK, ...newVehicleDefaults() });
/** New Vehicle: RTO Code required (Reg. No. optional). Registered Vehicle: Reg. No. or RTO Code — not both. */
const vehicleIdError = (v: VehicleDetails): string | null => {
  const rto = (v.rto_code ?? "").trim(), reg = (v.reg_no ?? "").trim();
  if (v.vehicle_status === "New" && !rto) return "New Vehicle: enter the RTO Code (Registration No. is optional)";
  if (v.vehicle_status === "Registered" && !rto && !reg) return "Registered Vehicle: enter the Registration No. or the RTO Code";
  return null;
};
const newInputs = (insurer: string): InsurerInputs => ({ insurer, addon_premiums: {}, addon_availability: {}, selected_addons: [], pa_owner: false, pa_owner_si: 1500000, unnamed_pa: false,
  unnamed_pa_si: 100000, tppd_restricted: false, ll_paid_driver: true, imt23: false, ll_employees: 0, override_decline: false });
const STATUS_LABEL: Record<string, string> = { declined: "DECLINED", restricted: "RESTRICTED", ineligible: "NOT ELIGIBLE", incomplete: "INCOMPLETE" };
const OTHER = "__other__";
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const num = (s: string) => (s === "" ? null : Number(String(s).replace(/,/g, "")));
const inr = (n: number | null | undefined) => (n == null ? "—" : Math.round(n).toLocaleString("en-IN"));
const logoUrl = (n: string) => `/api/calculator/insurers/${encodeURIComponent(n)}/logo`;

/** AI flat illustration of the make / model (cached; also printed on the quotation PDF). */
function VehiclePic({ make, model, product }: { make: string; model: string; product: string }) {
  const q = useQuery({ queryKey: ["vehicle-image", make, model], staleTime: Infinity, retry: false,
    queryFn: () => apiGetBlob(`/vehicle-image?${new URLSearchParams({ make, model, product_type: product })}`, "vehicle.jpg").then(({ blob }) => URL.createObjectURL(blob)) });
  if (q.isError) return null;
  return (
    <div className="col-span-full flex items-center gap-3 rounded-md border border-[#E2E8F0] bg-white p-1.5" data-testid="calc-vehicle-pic">
      {q.data ? <img src={q.data} alt={`${make} ${model}`} className="h-16 w-28 object-contain" /> : <div className="h-16 w-28 animate-pulse rounded bg-slate-100" />}
      <span className="text-[11px] text-[#64748B]">{q.data ? `${make} ${model} — illustration printed on the quotation PDF` : "Drawing the vehicle picture…"}</span>
    </div>
  );
}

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

function YesNo({ value, onChange, testId, small }: { value: boolean; onChange: (v: boolean) => void; testId: string; small?: boolean }) {
  return (
    <div className={cn("flex overflow-hidden rounded-md border border-input text-[12px]", small ? "h-7 w-24 shrink-0" : "h-9")} data-testid={testId}>
      {[false, true].map((b) => (
        <button key={String(b)} type="button" data-testid={`${testId}-${b ? "yes" : "no"}`} onClick={() => onChange(b)}
          className={cn("flex-1 transition-colors duration-150", value === b ? "bg-[#1D4ED8] font-semibold text-white" : "bg-white text-[#334155] hover:bg-[#F1F5F9]")}>{b ? "Yes" : "No"}</button>
      ))}
    </div>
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

/** Select Insurance Companies — one multi-select under Product Category; only insurers Admin enabled for the product (and not restricted). */
function InsurerPicker({ selectable, selected, onToggle, onAll, allSelected, none, product, hasLogo }: {
  selectable: string[]; selected: string[]; onToggle: (n: string) => void; onAll: (on: boolean) => void; allSelected: boolean; none: boolean; product: string; hasLogo: (n: string) => boolean;
}) {
  const [q, setQ] = useState("");
  const shown = selectable.filter((n) => n.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="mt-3 max-w-[620px]" data-testid="calc-insurer-picker">
      <p className="mb-1 text-[12px] text-[#334155]">Select Insurance Companies <span className="text-[#DC2626]">*</span></p>
      {none ? (
        <p data-testid="calc-insurer-none" className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[12px] text-amber-800">No insurance company is enabled for {product} — please contact Admin.</p>
      ) : (
        <Popover onOpenChange={(o) => !o && setQ("")}>
          <PopoverTrigger data-testid="calc-insurer-dropdown" className={cn("flex min-h-9 w-full items-center gap-1.5 rounded-md border bg-white px-2 py-1 text-left text-[12px] transition-[border-color] duration-150 hover:border-[#93C5FD]", selected.length ? "border-[#2563EB]/50" : "border-input")}>
            <span className="flex min-w-0 flex-1 flex-wrap gap-1">
              {selected.length === 0 && <span className="text-muted-foreground">Select insurance companies ({selectable.length} available)</span>}
              {selected.slice(0, 4).map((n) => <span key={n} className="rounded bg-[#EFF6FF] px-1.5 py-0.5 text-[11px] font-medium text-[#1D4ED8]" data-testid={`calc-insurer-chip-${slug(n)}`}>{n}</span>)}
              {selected.length > 4 && <span className="rounded bg-[#E2E8F0] px-1.5 py-0.5 text-[11px] text-[#334155]">+{selected.length - 4} more</span>}
            </span>
            <span className="shrink-0 text-[11px] font-semibold text-[#1D4ED8]" data-testid="calc-insurer-count">{selected.length} selected</span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-72 p-2">
            <Input data-testid="calc-insurer-search" className="mb-1.5 h-8" placeholder="Search insurance company…" value={q} onChange={(e) => setQ(e.target.value)} />
            <label className="flex items-center gap-2 border-b border-[#F1F5F9] px-1.5 py-1.5 text-[12px] font-semibold text-[#1E3A8A]">
              <Checkbox data-testid="calc-select-all" checked={allSelected} onCheckedChange={(c) => onAll(!!c)} /> Select All ({selectable.length})
            </label>
            <ul className="max-h-72 overflow-y-auto">
              {shown.map((n) => (
                <li key={n}>
                  <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[12px] transition-colors duration-100 hover:bg-[#F1F5F9]">
                    <Checkbox data-testid={`calc-insurer-${slug(n)}`} checked={selected.includes(n)} onCheckedChange={() => onToggle(n)} />
                    <span className="flex h-6 w-10 shrink-0 items-center justify-center">{hasLogo(n) ? <img src={logoUrl(n)} alt="" className="max-h-6 max-w-10 object-contain" /> : <span className="text-[9px] font-bold text-[#94A3B8]">{n.slice(0, 4).toUpperCase()}</span>}</span>
                    {n}
                  </label>
                </li>
              ))}
              {!shown.length && <li className="px-1.5 py-2 text-[12px] text-muted-foreground">No insurance company found</li>}
            </ul>
          </PopoverContent>
        </Popover>
      )}
      {!none && selected.length === 0 && <p className="mt-1 text-[11px] text-[#DC2626]" data-testid="calc-insurer-required">Select at least one insurance company to compare and generate the quotation.</p>}
    </div>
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
  const [idvManual, setIdvManual] = useState(!!editId);  // a typed IDV is never replaced by the ex-showroom calculation
  const bundles = useQuery({ queryKey: ["calc-master", "addon_bundles"], queryFn: () => apiGet<MasterRow[]>("/calculator/masters/addon_bundles") });
  const agents = useAgentOptions(me.role !== "agent");
  const existing = useQuery({ queryKey: ["calc-quote", editId], queryFn: () => apiGet<Quotation>(`/calculator/quotes/${editId}`), enabled: !!editId });
  const [v, setV] = useState<VehicleDetails>(blankQuote);
  const vm = useQuery({ queryKey: ["vehicle-master", v.product_type], queryFn: () => apiGet<VehicleMasterRow[]>(`/calculator/vehicle-master?product_type=${encodeURIComponent(v.product_type)}`) });
  const [ins, setIns] = useState<InsurerInputs[]>([]);
  const [agentId, setAgentId] = useState("");
  const [pdfPick, setPdfPick] = useState<string[]>([]);
  const [savedId, setSavedId] = useState<string | null>(editId);
  const [portalEdit, setPortalEdit] = useState(false);
  const [addonEdit, setAddonEdit] = useState(false);
  const [yearAuto, setYearAuto] = useState(true);
  const [bundleId, setBundleIdRaw] = useState<string | null>(() => (editId ? null : sessionStorage.getItem("calc-docs-bundle")));  // Step 1 documents (AI OCR) — survive a page refresh
  const setBundleId = (id: string | null) => { setBundleIdRaw(id); if (id) sessionStorage.setItem("calc-docs-bundle", id); else sessionStorage.removeItem("calc-docs-bundle"); };
  const docsQ = useQuery({ queryKey: ["quote-docs", bundleId], queryFn: () => apiGet<DocBundle>(`/quote-docs/${bundleId}`), enabled: !!bundleId });
  const docsCount = docsQ.data?.files.length ?? 0;
  const [qrOpen, setQrOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pickedQuote, setPickedQuote] = useState<string | null>(null);  // App Quote: insurer chosen in the comparison
  const skipLoad = useRef(false);  // Manufacturing Year is blank or still derived from the Registration Date

  useEffect(() => {
    if (existing.data && skipLoad.current) { skipLoad.current = false; return; }  // Undo of Clear All restored the unsaved form — keep it
    if (existing.data && restoreDraft(existing.data.updated_at)) return;  // unsaved changes from before a refresh win over the saved revision
    if (existing.data) {
      const ev = existing.data.vehicle;
      setYearAuto(ev.manufacture_year == null || ev.manufacture_year === yearOf(ev.registration_date));
      setV({ ...existing.data.vehicle, vehicle_status: existing.data.vehicle.vehicle_status ?? ((existing.data.vehicle.reg_no ?? "").trim() ? "Registered" : "New") });
      setIns(existing.data.quotes.map((q) => q.inputs));
      setAgentId(existing.data.agent_id ?? "");
      setSavedId(existing.data.id);
    }
  }, [existing.data]);

  const set = <K extends keyof VehicleDetails>(k: K, val: VehicleDetails[K]) => setV((p) => ({ ...p, [k]: val }));
  const idErr = vehicleIdError(v);
  const dep = depreciationFor(vehicleAgeMonths(v.vehicle_status === "New", v.registration_date, v.manufacture_year, v.policy_start));
  const autoIdv = v.ex_showroom && dep ? idvFrom(v.ex_showroom, dep.pct) : null;
  useEffect(() => {
    if (autoIdv != null && !idvManual && v.policy_type !== "SATP") setV((p) => (p.idv === autoIdv ? p : { ...p, idv: autoIdv }));
  }, [autoIdv, idvManual, v.policy_type]);
  // Product change = clean quotation: only customer / registration / NCB history carries over; vehicle, sub category,
  // cover and every insurer's portal values, add-ons, bundles and PA/LL choices are reset (selected insurers stay ticked).
  const switchProduct = (pt: VehicleDetails["product_type"]) => {
    if (pt === v.product_type) return;
    const { vehicle_status, customer_type, customer_name, mobile, email, address, reg_no, rto_code, rto_location, zone, registration_date, manufacture_year,
      previous_ncb, claim_last_year, name_transfer, policy_start, previous_policy_expiry, policy_expired, expired_over_90, engine_no, chassis_no } = v;
    const kept = ins.filter((i) => !restrictedFor(i.insurer, pt) && isEligible(i.insurer, pt, null)).map((i) => i.insurer);
    const dropped = ins.map((i) => i.insurer).filter((n) => !kept.includes(n));
    setV({ ...BLANK, product_type: pt, product_code: null, vehicle_status, customer_type, customer_name, mobile, email, address, reg_no, rto_code, rto_location, zone,
      registration_date, manufacture_year, previous_ncb, claim_last_year, name_transfer, policy_start, previous_policy_expiry, policy_expired, expired_over_90, engine_no, chassis_no });
    setIns(kept.map(newInputs));
    clearExtras();
    toast.info(`Switched to ${PRODUCTS.find((x) => x.key === pt)?.label ?? pt} — previous quotation cleared. Select the Product Sub Category to calculate.`);
    if (dropped.length) toast.warning(`Removed for ${pt} (not enabled / restricted for this product): ${dropped.join(", ")} — select another insurance company.`);
  };
  const setIn = (name: string, patch: Partial<InsurerInputs>) => setIns((p) => p.map((i) => (i.insurer === name ? { ...i, ...patch } : i)));
  const body: QuoteIn = { vehicle: v, insurers: ins, agent_id: agentId || null };
  const [debounced, setDebounced] = useState(body);
  const key = JSON.stringify(body);
  useEffect(() => { const t = setTimeout(() => setDebounced(JSON.parse(key) as QuoteIn), 400); return () => clearTimeout(t); }, [key]);
  const preview = useQuery({
    queryKey: ["calc-preview", JSON.stringify(debounced)],
    queryFn: () => apiPost<PreviewOut>("/calculator/preview", debounced),
    enabled: debounced.insurers.length > 0 && !!debounced.vehicle.product_code && debounced.vehicle.customer_name.trim().length >= 2 && !vehicleIdError(debounced.vehicle),
    placeholderData: (p, pq) => {
      const pv = pq ? (JSON.parse(String(pq.queryKey[1])) as QuoteIn).vehicle : null;
      return pv && pv.product_type === debounced.vehicle.product_type && pv.product_code === debounced.vehicle.product_code && pv.vehicle_status === debounced.vehicle.vehicle_status ? p : undefined;
    },
  });
  // results are shown only for the product currently on screen (never a previous product's quotes)
  const sameProduct = debounced.vehicle.product_type === v.product_type && debounced.vehicle.product_code === v.product_code && !!v.product_code
    && debounced.vehicle.vehicle_status === v.vehicle_status;  // New ↔ Registered switch: never show the other type's NCB / quotes
  const quotes: InsurerQuote[] = sameProduct ? preview.data?.quotes ?? [] : [];
  const qOf = (name: string) => quotes.find((q) => q.insurer === name);
  const insurers = meta.data?.insurers ?? [];
  const hasLogo = (n: string) => !!insurers.find((i) => i.name === n)?.has_logo;
  const restrictedFor = (n: string, pt: VehicleDetails["product_type"] = v.product_type) => {
    const r = insurers.find((i) => i.name === n);
    if (!r || r.status !== "restricted" || !r.restriction) return null;
    if (r.restriction.effective_from > new Date().toISOString().slice(0, 10)) return null;
    return r.restriction.scope === "global" || r.restriction.product_types.includes(pt) ? r.restriction.reason : null;
  };
  const isEligible = (n: string, pt: string = v.product_type, code: string | null | undefined = v.product_code) => {
    const l = eligibleList(meta.data?.eligibility, pt, code);
    return l === null || l.includes(n);
  };
  const eligibleNone = eligibleList(meta.data?.eligibility, v.product_type, v.product_code)?.length === 0;
  const cols = ins.map((i) => i.insurer);
  const toggleInsurer = (n: string) => {
    if (cols.includes(n)) return setIns((p) => p.filter((i) => i.insurer !== n));
    if (!isEligible(n)) return toast.error(`${n} is not enabled by Admin for this product`);
    const why = restrictedFor(n);
    if (why) return toast.error(`This insurance company is currently restricted. Please select another company. (${why})`);
    setIns((p) => [...p, newInputs(n)]);
  };
  const selectable = insurers.filter((i) => !restrictedFor(i.name) && isEligible(i.name)).map((i) => i.name);
  const allSelected = selectable.length > 0 && selectable.every((n) => cols.includes(n));
  const selectAll = (on: boolean) => setIns(on ? [...ins, ...selectable.filter((n) => !cols.includes(n)).map(newInputs)] : []);

  const modelRows = (makes.data ?? []).filter((r) => r.active && r.data.product_type === v.product_type);
  const vmRows = vm.data ?? [];
  const makeList = [...new Set([...modelRows.map((r) => String(r.data.make)), ...vmRows.map((r) => r.make)])].sort((a, b) => a.localeCompare(b));
  const vmModels = vmRows.filter((r) => r.make === v.make);
  const vmPicked = vmModels.find((r) => r.model === v.model && (r.fuel ?? null) === (v.fuel ?? null)) ?? vmModels.find((r) => r.model === v.model);
  const modelList = modelRows.filter((r) => r.data.make === v.make);
  // "Other / Not Listed" → manual entry; a value not in the master (old quote, future OCR suggestion) opens the manual box for review
  const [otherMake, setOtherMake] = useState(false);
  const [otherModel, setOtherModel] = useState(false);

  // ---- Draft auto-save: the form is kept in this browser every few seconds, so a refresh / closed tab loses nothing.
  // Local only (no new server revision or quote number); cleared on Save Draft, Reset and Clear All.
  type Draft = { v: VehicleDetails; ins: InsurerInputs[]; agentId: string; pdfPick: string[]; yearAuto: boolean; idvManual: boolean; otherMake: boolean; otherModel: boolean; savedId: string | null; at: string };
  const draftKey = `calc-autosave:${me.id}:${editId ?? "new"}`;
  const core = JSON.stringify({ v, ins, agentId, pdfPick, otherMake, otherModel });
  const baseline = useRef<string | null>(null);  // form state when the user first touched it (= saved / blank state)
  const restored = useRef(false);
  const touched = useRef(false);  // only the user's own edits are auto-saved (not defaults filled in on load)
  const touch = () => { if (!touched.current) { touched.current = true; if (baseline.current == null) baseline.current = core; } };
  const [autoSavedAt, setAutoSavedAt] = useState<string | null>(null);
  const dropDraft = () => { localStorage.removeItem(draftKey); setAutoSavedAt(null); touched.current = false; baseline.current = null; };
  const restoreDraft = (serverUpdatedAt?: string): boolean => {
    if (restored.current) return false;
    restored.current = true;
    let d: Draft | null = null;
    try { d = JSON.parse(localStorage.getItem(draftKey) ?? "null"); } catch { d = null; }
    if (!d || (serverUpdatedAt && d.at <= serverUpdatedAt)) return false;
    setV(d.v); setIns(d.ins); setAgentId(d.agentId); setPdfPick(d.pdfPick); setYearAuto(d.yearAuto); setIdvManual(d.idvManual);
    setOtherMake(d.otherMake); setOtherModel(d.otherModel); setSavedId(d.savedId ?? editId);
    setAutoSavedAt(d.at);
    touched.current = true;
    baseline.current = "__restored__";
    toast.info(`Restored your unsaved quote from ${new Date(d.at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}`, {
      duration: 10000, action: { label: "Discard", onClick: () => { dropDraft(); if (editId) { restored.current = true; qc.invalidateQueries({ queryKey: ["calc-quote", editId] }); window.location.reload(); } else { setV(blankQuote()); setIns([]); setAgentId(""); setPdfPick([]); setOtherMake(false); setOtherModel(false); setSavedId(null); } } },
    });
    return true;
  };
  useEffect(() => { if (!editId) restoreDraft(); }, []);  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!touched.current || baseline.current == null) return;
    const t = setTimeout(() => {
      if (core === baseline.current) { localStorage.removeItem(draftKey); return; }
      const at = new Date().toISOString();
      const d: Draft = { v, ins, agentId, pdfPick, yearAuto, idvManual, otherMake, otherModel, savedId, at };
      try { localStorage.setItem(draftKey, JSON.stringify(d)); setAutoSavedAt(at); } catch { /* storage full — ignore */ }
    }, 3000);
    return () => clearTimeout(t);
  }, [core, existing.data]);  // eslint-disable-line react-hooks/exhaustive-deps
  const makeOther = otherMake || (!!v.make && !makeList.includes(v.make));
  const modelOther = makeOther || otherModel || (!!v.model && !modelList.some((m) => m.data.model === v.model) && !vmPicked);
  const vmPrice = (r: VehicleMasterRow) => r.manual_ex_showroom ?? r.price_min;
  const pickVm = (id: string) => {
    const r = vmRows.find((x) => x.id === id);
    if (!r) return;
    setIdvManual(false);
    setV((p) => ({ ...p, model: r.model, fuel: r.fuel ?? p.fuel, electric: r.fuel === "Electric" ? true : r.fuel ? false : p.electric, ex_showroom: vmPrice(r) ?? p.ex_showroom ?? null }));
  };
  const pickModel = (model: string) => {
    const r = modelList.find((x) => x.data.model === model);
    setV((p) => ({ ...p, model, ...(r ? { variant: (r.data.variant as string) ?? p.variant, cc: (r.data.cc as number) ?? p.cc, fuel: (r.data.fuel as string) ?? p.fuel,
      seating: (r.data.seating as number) ?? p.seating, idv: (r.data.default_idv as number) ?? p.idv,
      ...(p.product_type === "GCV" && r.data.gvw != null ? { gvw: Number(r.data.gvw), gvw_actual: p.gvw_actual ?? Number(r.data.gvw) } : {}) } : {}) }));  // GVW from Make & Model → GVW band auto-selected
  };

  /** Manual Make / Model or a changed ex-showroom price is kept in the vehicle master memory for the next quote. */
  const rememberVehicle = () => {
    if (!v.make?.trim() || !v.model?.trim()) return;
    if (vmPicked && (v.ex_showroom ?? null) === (vmPrice(vmPicked) ?? null)) return;
    if (!vmPicked && modelList.some((m) => m.data.model === v.model) && !v.ex_showroom) return;
    apiPost<VehicleMasterRow>("/calculator/vehicle-master/remember", { product_type: v.product_type, make: v.make.trim(), model: v.model.trim(), fuel: v.fuel ?? null, ex_showroom: v.ex_showroom ?? null })
      .then(() => qc.invalidateQueries({ queryKey: ["vehicle-master"] })).catch(() => undefined);
  };
  const save = useMutation({
    mutationFn: () => (savedId ? apiPut<Quotation>(`/calculator/quotes/${savedId}`, body) : apiPost<Quotation>("/calculator/quotes", body)),
    onSuccess: (q) => { dropDraft(); setSavedId(q.id); setAgentId(q.agent_id ?? ""); qc.invalidateQueries({ queryKey: ["calc-quotes"] }); qc.invalidateQueries({ queryKey: ["calc-analysis"] }); qc.setQueryData(["calc-quote", q.id], q); rememberVehicle(); toast.success(`${q.number} saved · revision ${q.revision}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const doSave = () => {
    if (!v.product_code) {
      toast.error("Select the Product Sub Category before calculating premiums");
      return;
    }
    if (idErr) {
      toast.error(idErr);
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
  // PDF / WhatsApp use the SAVED quotation — insurers ticked after the last save are not in it yet
  const unsavedInsurers = () => {
    const savedQ = savedId ? qc.getQueryData<Quotation>(["calc-quote", savedId]) : undefined;
    const have = new Set(savedQ?.quotes.map((q) => q.insurer) ?? []);
    return (pdfPick.length ? pdfPick : cols).filter((n) => !have.has(n));
  };
  const needSave = () => {
    const miss = unsavedInsurers();
    if (!miss.length) return false;
    toast.error(`Save Changes (new revision) first — not in the saved quote yet: ${miss.join(", ")}`);
    return true;
  };
  const getPdf = async (inline: boolean) => {
    const path = pdfUrl(inline)?.replace(/^\/api/, "");
    if (!path || needSave()) return;
    const sel = pdfPick.length ? pdfPick : cols;
    const skipped = sel.filter((n) => quotes.find((q) => q.insurer === n)?.status === "incomplete");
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
    if (!path || !savedId || needSave()) return;
    if (!waNumber(v.mobile)) toast.warning("No valid customer mobile — pick the contact in WhatsApp");
    const sel = pdfPick.length ? pdfPick : cols;
    const qs = quotes.filter((q) => sel.includes(q.insurer));
    setPdfBusy(true);
    try {
      const args = [waPath ?? `${path}&sheet=single`, savedNo ?? "Quotation", v.mobile, quoteMessage(savedNo ?? "", v, qs)] as const;
      const how = await shareQuoteOnWhatsApp(...args);
      shareToast(how, toast, () => { downloadAndOpenWhatsApp(...args).then((h) => shareToast(h, toast, () => {})).catch((e) => toast.error(errorMessage(e))); });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPdfBusy(false);
    }
  };
  const pdfUrl = (inline: boolean) => savedId ? `/api/calculator/quotes/${savedId}/pdf?insurers=${encodeURIComponent((pdfPick.length ? pdfPick : cols).join("|"))}${inline ? "&inline=true" : ""}` : null;
  const savedRev = savedId ? qc.getQueryData<Quotation>(["calc-quote", savedId])?.revision : undefined;
  const waPath = (() => { const p = pdfUrl(false)?.replace(/^\/api/, ""); return p ? `${p}&sheet=single&rev=${savedRev ?? 0}` : null; })();
  useSyncExternalStore(subscribePdf, getPdfVersion);
  const waState = waPath ? pdfState(waPath) : "idle";
  const waPreparing = !!savedId && (waState === "idle" || waState === "preparing");
  useEffect(() => { if (waPath && savedId && savedNo && waState === "idle") preparePdf(waPath, savedNo); }, [waPath, savedId, savedNo, waState]);  // PDF ready before the WhatsApp tap (and again after a share)
  const imgPath = waPath ? `${waPath}&format=png` : null;
  const imgState = imgPath ? pdfState(imgPath) : "idle";
  const shareImg = async () => {
    if (!imgPath || !savedId || needSave()) return;
    if (!waNumber(v.mobile)) toast.warning("No valid customer mobile — pick the contact in WhatsApp");
    const sel = pdfPick.length ? pdfPick : cols;
    const args = [imgPath, savedNo ?? "Quotation", v.mobile, quoteMessage(savedNo ?? "", v, quotes.filter((q) => sel.includes(q.insurer)), true)] as const;
    try {
      const how = await shareQuoteOnWhatsApp(...args);
      shareToast(how, toast, () => { downloadAndOpenWhatsApp(...args).then((h) => shareToast(h, toast, () => {}, "image")).catch((e) => toast.error(errorMessage(e))); }, "image");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  /** Everything derived from the previous product / form: PDF picks, open editors, manual Make/Model boxes, typed IDV flag, calculated results. */
  const clearExtras = () => {
    setPdfPick([]); setPortalEdit(false); setAddonEdit(false); setOtherMake(false); setOtherModel(false); setIdvManual(false); setYearAuto(true);
    qc.removeQueries({ queryKey: ["calc-preview"] });
  };
  const reset = () => { dropDraft(); setV(blankQuote()); setIns([]); setSavedId(null); clearExtras(); setBundleId(null); setPickedQuote(null); nav("/calculator"); };
  /** Clear All: clean new quotation for the current product — the active form only; saved quotes, masters and insurer memory are untouched. */
  const clearAll = () => {
    const snap = { v, ins, savedId, agentId, pdfPick, yearAuto, idvManual, otherMake, otherModel, editId };
    dropDraft();
    setV({ ...blankQuote(), product_type: v.product_type });
    setIns([]);
    setSavedId(null);
    if (me.role !== "agent") setAgentId("");
    clearExtras();
    if (editId) nav("/calculator");
    toast.success("Form cleared — new quotation", { duration: 8000, action: { label: "Undo", onClick: () => {
      setV(snap.v); setIns(snap.ins); setSavedId(snap.savedId); setAgentId(snap.agentId); setPdfPick(snap.pdfPick);
      setYearAuto(snap.yearAuto); setIdvManual(snap.idvManual); setOtherMake(snap.otherMake); setOtherModel(snap.otherModel);
      if (snap.editId) { skipLoad.current = true; nav(`/calculator?id=${snap.editId}`); }
      toast.info("Clear All undone — form restored");
    } } });
  };
  const showComm = meta.data?.can_see_commission ?? false;
  const covers = meta.data?.addon_covers ?? [];
  const isTW = v.product_type === "Two Wheeler";
  const setReg = (raw: string) => {
    const reg = raw.toUpperCase();
    const c = reg.replace(/[^A-Z0-9]/g, "");
    const m = /^([A-Z]{2})(\d{1,2})[A-Z]{0,3}\d{4}$/.exec(c); // complete number only — never guessed from a partial one
    const code = m ? `${m[1]}${m[2].padStart(2, "0")}` : null;
    const loc = code ? meta.data?.rto_locations?.[code] ?? meta.data?.rto_states?.[code.slice(0, 2)] ?? null : null;
    setV((p) => ({ ...p, reg_no: reg, rto_code: code, rto_location: loc, zone: code !== p.rto_code ? null : p.zone }));  // new RTO → zone re-derived (Auto)
  };
  const subcats = meta.data?.product_subcategories?.[v.product_type] ?? [];
  // rating inputs built from the TP master in force (1-year rows): CC / kW bands and GVW bands
  // one option per band even if the master holds identical copies (same product / segment / fuel / band / label)
  const tpBands = (meta.data?.tp_bands ?? []).filter((r, i, all) => all.findIndex((x) => x.product_type === r.product_type && x.segment === r.segment && x.electric === r.electric
    && x.label === r.label && x.min_cc === r.min_cc && x.max_cc === r.max_cc && x.min_gvw === r.min_gvw && x.max_gvw === r.max_gvw) === i);
  const rep = (lo: number, hi: number) => (hi < 999999 ? hi : lo + 1); // representative value inside the band ("not exceeding hi")
  const ccBands = tpBands.filter((r) => r.product_type === v.product_type && r.electric === v.electric && (v.product_type !== "PCV" || r.segment === "Taxi") && (r.min_cc > 0 || r.max_cc < 999999))
    .sort((x, y) => x.min_cc - y.min_cc);
  const ccBand = v.cc == null ? undefined : ccBands.find((r) => (r.min_cc < v.cc! || (r.min_cc === 0 && v.cc === 0)) && v.cc! <= r.max_cc);
  const ccShown = v.product_type === "Private Car" || v.product_type === "Two Wheeler" || (v.product_type === "PCV" && v.pcv_kind === "Taxi" && (v.seating ?? 0) <= 10);
  const gvw3w = (v.product_code ?? "").includes("3W");
  const gvwBands = tpBands.filter((r) => r.product_type === "GCV" && r.electric === v.electric && (r.segment ?? "").startsWith("3W") === gvw3w && (r.min_gvw > 0 || r.max_gvw < 9999999)).sort((x, y) => x.min_gvw - y.min_gvw);
  const gvwBand = v.gvw == null ? undefined : gvwBands.find((r) => (r.min_gvw < v.gvw! || r.min_gvw === 0) && v.gvw! <= r.max_gvw);
  const imt23Shown = v.policy_type !== "SATP" && (v.product_type === "GCV" || v.product_type === "Misc D" || (v.product_type === "PCV" && (v.pcv_kind === "3W" || (v.pcv_kind !== "Taxi" && (v.seating ?? 0) > 7))));
  const amt = (n: string, k: keyof InsurerQuote["breakdown"]) => { const x = qOf(n)?.breakdown[k] as number | undefined; return x ? <span className="font-mono text-[11px] text-[#0F172A]">₹{inr(x)}</span> : null; };
  const pcvFixed = v.product_type === "PCV" && !!v.product_code && v.product_code !== "PCV - Others";
  const st = meta.data?.settings;
  const largePcv = v.product_type === "PCV" && (v.seating ?? 0) - 1 > 6;  // same rule as the engine's zone_of()
  const inList = (l?: string[]) => !!v.rto_code && (l ?? []).some((z) => v.rto_code!.startsWith(z));
  const engineZone = quotes.find((q) => typeof q.applied?.zone === "string")?.applied.zone as string | undefined;  // RTO Zone Master result from the engine
  const zoneShown = v.zone ?? (!v.rto_code ? "—" : engineZone ? engineZone : largePcv ? (inList(st?.pcv_large_zone_a_rtos) ? "A" : inList(st?.pcv_large_zone_b_rtos) ? "B" : "C") : inList(st?.zone_a_rtos) ? "A" : "B");
  const canFixRto = me.role !== "agent";
  const rtoEditable = canFixRto || v.vehicle_status === "New" || !(v.reg_no ?? "").trim();  // partners type the RTO when there is no reg. no. to read it from
  const q0Ncb = quotes.find((q) => q.applied?.ncb_percent !== undefined)?.applied.ncb_percent as number | undefined;
  const ncbNote = quotes.find((q) => q.applied?.ncb_note)?.applied.ncb_note as string | undefined;
  const gap = quotes.find((q) => q.applied?.renewal_gap)?.applied.renewal_gap as { days: number | null; expired: boolean; within_90: boolean; previous_expiry: string | null } | undefined;
  const lapseBy = gap?.previous_expiry ? new Date(new Date(`${gap.previous_expiry}T00:00:00`).getTime() + 90 * 864e5).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "";
  // fields the premium engine needs — highlighted once insurers are being compared
  const hasOD = v.policy_type !== "SATP";
  const inspectionNote = quotes.find((q) => q.applied?.inspection_note)?.applied.inspection_note as string | undefined;
  const regKey = (v.reg_no ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const proof = useQuery({
    queryKey: ["ncb-proof", regKey, v.previous_ncb, v.previous_policy_expiry ?? ""],
    queryFn: () => apiGet<NcbProof>(`/calculator/ncb-proof?${new URLSearchParams({ reg_no: regKey, previous_ncb: String(v.previous_ncb ?? 0), ...(v.previous_policy_expiry ? { previous_policy_expiry: v.previous_policy_expiry } : {}) })}`),
    enabled: regKey.length >= 6,  // NCB proof (OD) + kit proof (OD and TP)
    staleTime: 60_000,
  });
  const is3w = v.product_type === "PCV" && v.pcv_kind === "3W";
  const kitFuel = v.fuel === "CNG" || v.fuel === "LPG";
  // Private Car / PCV Taxi / GCV Truck: kit rules independent of PCV 3W Auto (kit status and fuel kept separate; petrol + fitted kit allowed)
  const kitExt = v.product_type === "Private Car" || (v.product_type === "PCV" && v.pcv_kind === "Taxi") || (v.product_type === "GCV" && !(v.product_code ?? "").includes("3W"));
  const kitTpAmt = meta.data?.settings.kit_tp_liability ?? 60;
  const kitExtMsg = !kitExt || v.electric ? "" : kitFuel && !v.cng_kit ? `Fuel is ${v.fuel} but CNG/LPG Kit = No — please verify (the compulsory ₹${kitTpAmt} kit TP liability applies to CNG/LPG).`
    : kitFuel || v.cng_kit ? `CNG/LPG kit TP liability ₹${kitTpAmt} (compulsory, all insurers) is added under Third Party.` : "";
  const pf = (proof.data?.policy_fuel ?? "").toUpperCase();
  const kitProof = (is3w || kitExt) && !v.electric && !v.cng_kit && (pf === "CNG" || pf === "LPG")
    ? `Uploaded previous policy ${proof.data?.policy_number ?? ""} (${proof.data?.insurer ?? "Policy MIS"}) shows fuel ${pf} — a CNG/LPG kit — but this quote says Kit = No. Verify the RC / policy and set the kit (₹${kitTpAmt} kit TP liability and kit OD depend on it).` : "";
  const kitMismatch = kitExt ? kitExtMsg : !is3w || v.electric ? "" : kitFuel && !v.cng_kit ? `Fuel is ${v.fuel} but CNG/LPG Kit = No — please verify (the compulsory ₹${meta.data?.settings.kit_tp_liability ?? 60} kit TP liability applies to CNG/LPG).`
    : v.cng_kit && !kitFuel ? "CNG/LPG Kit = Yes — select CNG or LPG as the fuel." : kitFuel && v.cng_kit ? `CNG/LPG kit TP liability ₹${meta.data?.settings.kit_tp_liability ?? 60} (compulsory, all insurers) is added under Third Party.` : "";
  const chk = cols.length > 0;
  const miss = {
    sub: chk && !v.product_code, name: chk && v.customer_name.trim().length < 2, reg: chk && !(v.reg_no ?? "").trim(),
    cc: chk && v.cc == null && (v.product_type === "Private Car" || v.product_type === "Two Wheeler" || (v.product_type === "PCV" && v.pcv_kind === "Taxi" && (v.seating ?? 0) <= 10)),
    seats: chk && v.product_type === "PCV" && !v.seating, misc: chk && v.product_type === "Misc D" && !v.misc_class,
    gvw: chk && v.product_type === "GCV" && v.gvw == null, idv: chk && hasOD && !v.idv, year: chk && !v.manufacture_year && !v.registration_date,
  };
  const coverFixed = v.product_type === "Private Car" || v.product_type === "Two Wheeler";
  const odYears = Number(/(\d)\s*\+\s*\d/.exec(v.product_code ?? "")?.[1] ?? 1);  // same rule as the engine's terms_of()
  const kindOf = (code: string | null | undefined) => (code ? (meta.data?.pcv_kind_of ?? PCV_KIND_FALLBACK)[code] : undefined);
  // keep PCV Type in step with the sub category everywhere (pick, load / edit of a saved quote, meta arriving late);
  // a stale Taxi CC / kW band is cleared so no hidden Taxi value reaches the quote
  const syncKind = v.product_type === "PCV" ? kindOf(v.product_code) : undefined;
  const subName = productLabel(v.product_code ?? "").replace(/^PCV - /, "");
  const pcvFixedLabel = !subName || subName === pcvKindLabel(v.pcv_kind) ? pcvKindLabel(v.pcv_kind) : `${subName} · ${v.pcv_kind} tariff`;
  useEffect(() => {
    if (syncKind) setV((p) => (p.pcv_kind === syncKind ? p : { ...p, pcv_kind: syncKind, cc: null }));
  }, [syncKind]);
  const pickSub = (code: string) => {
    const drop = cols.filter((n) => !isEligible(n, v.product_type, code || null));
    if (drop.length) { setIns((p) => p.filter((i) => !drop.includes(i.insurer))); setPdfPick((p) => p.filter((n) => !drop.includes(n))); toast.warning(`Removed (not enabled for ${code}): ${drop.join(", ")}`); }
    setV((p) => ({ ...p, product_code: code || null,
    ...(coverFixed && code ? { policy_type: code.endsWith("SAOD") ? "SAOD" : code.endsWith("SATP") ? "SATP" : "Package" } : {}),
    ...(kindOf(code) ? { pcv_kind: kindOf(code)! } : {}), ...(p.product_code !== code ? { cc: null } : {}) }));  // subtype change clears the CC / kW band
  };
  const isGCV = v.product_type === "GCV";
  const settings = meta.data?.settings;
  const evTpRaw = v.electric && v.product_type === "PCV" ? quotes.find((q) => q.applied?.tp_rate)?.applied.tp_rate : undefined;
  const evTp = evTpRaw as { label: string; premium: number; per_passenger: number | null; passengers: number } | undefined;
  const bundleOpts = (n: string) => (bundles.data ?? []).filter((b) => b.active && b.data.insurer === n && b.data.product_type === v.product_type);
  const anyBundles = cols.some((n) => bundleOpts(n).length > 0);
  const inp = (n: string) => ins.find((x) => x.insurer === n)!;

  const cell = (n: string, k: keyof InsurerQuote["breakdown"] | "net_od_incl" | "net_premium") => {
    const q = qOf(n);
    if (!q) return "—";
    if (q.status !== "ok" && q.status !== "incomplete") return <span className="text-[11px] font-semibold text-[#DC2626]">{STATUS_LABEL[q.status]}</span>;
    if (k === "final_premium" && q.status === "incomplete") return <span data-testid={`calc-final-incomplete-${slug(n)}`} title={q.reasons.join("\n")} className="text-[12px] font-semibold text-[#B45309]">INCOMPLETE</span>;
    if (k === "net_premium") return inr(q.breakdown.final_premium - q.breakdown.gst);  // = Net OD (incl. add-ons) + Net TP — existing values, display only
    return inr(k === "net_od_incl" ? q.breakdown.net_od + q.breakdown.addons : (q.breakdown[k] as number));  // add-ons sit under OD (counted once in the final premium)
  };
  const gstLabel = isGCV ? `GST (${settings?.gst_tp_gcv_percent ?? 5}% TP · ${settings?.gst_od_percent ?? 18}% OD + Add-ons) (₹)` : `GST @ ${settings?.gst_od_percent ?? 18}% (on OD + Add-ons) (₹)`;
  const q0 = quotes.find((q) => q.applied?.ncb_percent !== undefined);
  const ncbLabel = q0 ? `No Claim Bonus (₹) — prev ${v.previous_ncb}% → ${q0.applied.ncb_percent}%` : "No Claim Bonus (₹)";
  const hasImt = quotes.some((q) => q.breakdown.imt23 > 0);
  const kitAfter = quotes.some((q) => (q.applied?.kit as { basis?: string } | undefined)?.basis === "after_discount");
  const kitBefore = quotes.some((q) => (q.breakdown.kit_od ?? 0) > 0 && (q.applied?.kit as { basis?: string } | undefined)?.basis !== "after_discount");
  const anyLoad = quotes.some((q) => q.breakdown.gvw_loading > 0 || q.breakdown.capacity_loading > 0) || kitBefore;
  const kitLabel = kitExt ? (v.cng_kit && v.kit_type === "External" && v.kit_idv ? "External CNG/LPG Kit OD Premium — 4% of kit IDV (₹)" : "CNG/LPG Kit OD Loading — 5% of Basic OD (₹)") : v.kit_type === "External" ? (v.kit_idv ? "External CNG/LPG Kit OD Premium (₹)" : "Undeclared CNG/LPG Kit OD Loading (₹)") : "Internal CNG/LPG Kit OD Loading (₹)";
  type RowKey = keyof InsurerQuote["breakdown"] | "net_od_incl" | "net_premium";
  const hasOdSide = v.policy_type !== "SATP";
  const ROWS: [string, RowKey, boolean?][] = [
    ...(hasOdSide ? [
      ...(anyLoad ? [["Basic OD Premium (₹)", "base_od"],
        ...(quotes.some((q) => q.breakdown.gvw_loading > 0) ? [["GVW Loading (₹)", "gvw_loading"]] : []),
        ...(quotes.some((q) => q.breakdown.capacity_loading > 0) ? [["Carrying Capacity Loading (₹)", "capacity_loading"]] : []),
        ...(kitBefore && !kitAfter ? [[kitLabel, "kit_od"]] : [])] as [string, RowKey][] : []),
      [anyLoad ? "Adjusted Basic OD Premium (₹)" : "Basic OD Premium (₹)", "basic_od"], ["OD Discount (₹)", "od_discount"],
      ...(kitAfter ? [[kitBefore ? `${kitLabel.replace(" (₹)", "")} — basis per insurer (₹)` : `${kitLabel.replace(" (₹)", "")} — after OD discount (₹)`, "kit_od"]] as [string, RowKey][] : []), [ncbLabel, "ncb"],
      ...(hasImt ? [["IMT 23 (₹) — IMT Covers", "imt23"]] as [string, RowKey][] : []), ["Selected Add-on Premiums (₹)", "addons"],
      [hasImt ? "Net OD Premium (₹) — incl. Add-ons & IMT" : "Net OD Premium (₹) — incl. Add-ons", "net_od_incl", true]] as [string, RowKey, boolean?][] : []),
    [evTp ? `Third Party Premium (₹) — ${evTp.label}: ₹${inr(evTp.premium)} + ₹${inr(evTp.per_passenger ?? 0)} × ${evTp.passengers} passenger(s)`
      : v.product_type === "PCV" && v.seating ? `Third Party Premium (₹) — incl. passenger liability ${Math.max(v.seating - 1, 0)} passenger(s)` : "Third Party Premium (₹)", "tp"], ["Net Premium (₹) — Net OD + Net TP", "net_premium", true], [gstLabel, "gst"]];
  const extraRows = ([["TPPD discount (₹)", "tppd_discount"], ["PA to Owner (₹)", "pa_owner"], ["Unnamed PA (₹)", "unnamed_pa"], ["Paid driver PA / LL (₹)", "paid_driver"], ["LL to coolies / cleaners (₹)", "ll_employees"], ["CNG/LPG Kit TP Liability (₹)", "kit_tp"]] as [string, RowKey][])
    .filter(([, k]) => quotes.some((q) => (q.breakdown[k as keyof InsurerQuote["breakdown"]] as number) > 0));
  const canDiscount = me.role !== "agent";
  const cdOf = (n: string) => inp(n).customer_discount ?? null;
  const cdBad = (n: string) => { const c = cdOf(n); const q = qOf(n); return c != null && (c < 0 || (q?.status === "ok" && c > q.breakdown.final_premium)); };
  const anyCd = cols.some((n) => (cdOf(n) ?? 0) > 0);
  const tpAt = ROWS.findIndex(([, k]) => k === "tp") + 1;
  const allRows: [string, RowKey, boolean?][] = [...ROWS.slice(0, tpAt), ...extraRows, ...ROWS.slice(tpAt)];
  const td = "border-l border-[#E2E8F0] px-2 text-center font-mono text-[13px] tabular-nums";

  return (
    <div className="-m-2 space-y-3 bg-[#F4F7FC] p-2 animate-rise" data-testid="calculator-page" onKeyDown={enterToNext}
      onPointerDownCapture={touch} onKeyDownCapture={touch} onInputCapture={touch}>
      <QuoteRequestDialog open={qrOpen} onOpenChange={setQrOpen} v={v} bundleId={bundleId} agentId={agentId} needAgent={me.role !== "agent"}
        insurers={insurers.map((i) => i.name)} addonCovers={meta.data?.addon_covers ?? []} />
      {/* header */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg bg-white px-3 py-2 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <FileText className="size-9 text-[#1D4ED8]" strokeWidth={1.6} />
        <div className="mr-auto min-w-0 flex-1">
          <h2 className="text-[19px] font-bold leading-tight text-[#1E3A8A]">Motor Insurance Quotation</h2>
          <p className="text-[11px] text-[#64748B]" data-testid="calc-form-hints">Press <kbd className="rounded border border-[#CBD5E1] bg-[#F8FAFC] px-1 font-mono text-[10px]">Enter</kbd> to move to the next field{autoSavedAt && <span data-testid="calc-autosave-status"> · Auto-saved in this browser {new Date(autoSavedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>}</p>
          <p className="text-[13px] text-[#475569]">Create quotation for one or more insurance companies and generate a single PDF {existing.data && <b data-testid="calc-editing-number" className="text-[#1D4ED8]">· Editing {existing.data.number} (rev {existing.data.revision})</b>}</p>
        </div>
        <div className="flex max-w-full flex-wrap gap-2">
        <Button variant="outline" size="sm" data-testid="calc-save-draft-top" disabled={!ins.length || save.isPending} onClick={doSave}><Save className="size-4" /> Save Draft</Button>
        <Button variant="outline" size="sm" data-testid="calc-load-previous" onClick={() => nav("/calculator/quotes")}><FolderOpen className="size-4" /> Load from Previous</Button>
        <Button size="sm" data-testid="calc-new-quote-request" onClick={() => setQrOpen(true)} className="bg-[#0F2747] text-white hover:bg-[#1E3A8A]"><Send className="size-4" /> New Quote Request</Button>
        {pdfUrl(false) ? <Button size="sm" data-testid="calc-pdf-top" disabled={pdfBusy} onClick={() => getPdf(false)} className="bg-[#1D4ED8] text-white hover:bg-[#1E40AF]"><FileDown className="size-4" /> {pdfBusy ? "Preparing…" : "Generate PDF (Selected)"}</Button>
          : <Button size="sm" disabled className="bg-[#1D4ED8] text-white" data-testid="calc-pdf-top-disabled" title="Save the quotation first"><FileDown className="size-4" /> Generate PDF (Selected)</Button>}
        </div>
      </div>

      {/* workflow steps (Phase 1 live: 1–3; Confirm / Inspection / Issued come in the next phases) */}
      <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 xl:grid-cols-6" data-testid="calc-steps">
        {([["Upload Documents", docsCount > 0, true], ["Vehicle Details & Quote", !!v.product_code && quotes.some((q) => q.status === "ok"), true],
          ["Compare Insurance Companies", !!pickedQuote, true], ["Confirm Quote & Policy Issuance", false, true], ["Inspection & Approval", false, false], ["Policy Issued", false, false]] as [string, boolean, boolean][]).map(([t, ok, live], i) => (
          <li key={t} data-testid={`calc-step-${i + 1}`} className={cn("flex items-center gap-2 rounded-lg border px-2.5 py-2 text-[12px] transition-colors duration-150", ok ? "border-green-300 bg-green-50" : live ? "border-[#BFD3F2] bg-white" : "border-dashed border-[#CBD5E1] bg-[#F8FAFC] text-[#94A3B8]")}>
            <span className={cn("grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold", ok ? "bg-green-600 text-white" : live ? "bg-[#1D4ED8] text-white" : "bg-[#CBD5E1] text-white")}>{ok ? <Check className="size-3.5" /> : i + 1}</span>
            <span className="font-semibold leading-tight">{t}{!live && <span className="block text-[10px] font-normal">next phase</span>}</span>
          </li>
        ))}
      </ol>

      <Card title="Upload Documents – RC / Previous Insurance / Other Documents" sub="Required for a Quote Request · optional for an App Quote" testId="calc-docs-card"
        right={<div className="flex rounded-md border border-[#BFD3F2] p-0.5" role="radiogroup" aria-label="Quotation mode">
          <span role="radio" aria-checked="true" data-testid="calc-mode-app" className="inline-flex items-center gap-1 rounded bg-[#1D4ED8] px-2.5 py-1 text-[12px] font-semibold text-white"><Zap className="size-3.5" /> App Quote (Compare & Generate)</span>
          <button type="button" role="radio" aria-checked="false" data-testid="calc-mode-request" onClick={() => setQrOpen(true)} className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[12px] font-semibold text-[#1D4ED8] transition-colors duration-150 hover:bg-[#EFF6FF]"><Send className="size-3.5" /> Quote Request (Send to Backoffice)</button>
        </div>}>
        <QuoteDocsPanel bundleId={bundleId} setBundleId={setBundleId} agentId={agentId} product={v.product_type} vehicleStatus={v.vehicle_status} />
      </Card>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
        {/* 1 — Vehicle & Customer */}
        <Card n={1} title="Vehicle & Customer Details" testId="calc-vehicle-card" className="lg:row-span-2"
          right={<div className="flex items-center gap-3">
            <Button size="sm" variant="outline" className="h-7 text-xs" data-testid="calc-clear-all" onClick={clearAll}>Clear All</Button></div>}>
          <div className="min-w-0">
            <p className="mb-1 text-[12px] text-[#334155]">Product Category <span className="text-[#DC2626]">*</span></p>
                <div className="grid max-w-[620px] grid-cols-5 gap-1.5">
                {PRODUCTS.map((p) => (
                  <button key={p.key} type="button" data-testid={`calc-product-${slug(p.key)}`} onClick={() => switchProduct(p.key)}
                    className={cn("flex min-w-0 flex-col items-center gap-0.5 rounded-md border px-1 py-1.5 text-center text-[11px] font-semibold leading-tight transition-colors duration-150",
                      v.product_type === p.key ? "border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8]" : "border-[#E2E8F0] text-[#1E293B] hover:border-[#93C5FD]")}>
                    <p.icon className={cn("size-8", p.color)} strokeWidth={1.7} />{p.label}
                  </button>
                ))}
              </div>
            <InsurerPicker selectable={selectable} selected={cols} onToggle={toggleInsurer} onAll={selectAll} allSelected={allSelected} none={eligibleNone}
              product={v.product_code ?? productLabel(v.product_type)} hasLogo={hasLogo} />
          </div>
          {/* common top section — same order and positions for every product category */}
          <div className="mt-3 grid items-start gap-x-4 gap-y-3 md:grid-cols-3" data-testid="calc-top-row">
            <div className="min-w-0">
              <Field label="Quote Issued for Partner" req err={chk && me.role !== "agent" && !agentId}>
                {me.role !== "agent" ? <SimpleSelect testId="calc-agent" searchable className="w-full" value={agentId} onChange={setAgentId} placeholder="Select partner"
                  options={(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.full_name} (${a.username})` }))} />
                  : <Input data-testid="calc-agent-self" readOnly className="h-9 bg-[#F1F5F9]" value={`${me.full_name} (${me.username})`} />}
              </Field>
              <p className="mt-1.5 flex gap-1.5 rounded-md bg-[#EFF6FF] px-2 py-1.5 text-[11px] leading-snug text-[#1E40AF]" data-testid="calc-partner-note"><Info className="mt-px size-3.5 shrink-0" />Partner contact is printed under "For Assistance" on the PDF and the quote counts in that partner's conversion.</p>
            </div>
            <div className="min-w-0">
              <Field label="Product Sub Category" req err={miss.sub}>
                {subcats.length ? <SimpleSelect testId="calc-product-subcategory" searchable className="w-full" value={v.product_code ?? ""} onChange={pickSub} placeholder="Select product"
                  options={activeProducts(subcats, v.product_code).map((c) => ({ value: c, label: c }))} />
                  : <p data-testid="calc-subcategory-unmapped" className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[12px] text-amber-800">No Product Master product is mapped to {v.product_type} — ask Admin to review the product mapping.</p>}
              </Field>
              {subcats.length > 0 && !v.product_code && <p data-testid="calc-subcategory-required" className="mt-1 text-[11px] text-[#DC2626]">Select the Product Sub Category to calculate premiums.</p>}
            </div>
            <div className="min-w-0">
              <Field label="Vehicle Type" req>
                <div role="radiogroup" className="grid h-9 grid-cols-2 overflow-hidden rounded-md border border-[#2563EB]/50" data-testid="calc-vehicle-type">
                  {(["New", "Registered"] as const).map((k) => (
                    <button key={k} type="button" role="radio" aria-checked={v.vehicle_status === k} data-testid={`calc-vehicle-type-${k.toLowerCase()}`} onClick={() => setV((p) => ({ ...p, vehicle_status: k, ...(k === "New" && p.vehicle_status !== "New" ? newVehicleDefaults() : {}) }))}
                      className={cn("text-[13px] transition-colors duration-150", v.vehicle_status === k ? "bg-[#1D4ED8] font-semibold text-white" : "bg-white text-[#1E293B] hover:bg-[#EFF6FF]")}>{k} Vehicle</button>
                  ))}
                </div>
              </Field>
            </div>
          </div>
          <div className="mt-3 grid items-start gap-x-4 gap-y-2 md:grid-cols-2" data-testid="calc-id-row">
            <div className="min-w-0">
              <Field label="Registration No." req={v.vehicle_status === "Registered" && !(v.rto_code ?? "").trim()} err={chk && !!idErr && v.vehicle_status === "Registered"}>
                <div className="flex h-9 overflow-hidden rounded-md border border-input focus-within:ring-2 focus-within:ring-[#93C5FD]">
                  <input data-testid="calc-reg-no" className="min-w-0 flex-1 px-3 text-sm outline-none" placeholder="TN09AB1234" value={v.reg_no ?? ""} onChange={(e) => setReg(e.target.value)} />
                {v.rto_code && <span data-testid="calc-rto-auto" title={`RTO ${v.rto_code}${v.rto_location ? ` · ${v.rto_location}` : ""} · Zone ${zoneShown}`} className="flex items-center border-l bg-[#EFF6FF] px-2 text-xs font-semibold text-[#1D4ED8]">{v.rto_code} · {zoneShown}</span>}
              </div>
              </Field>
            </div>
            <div className="min-w-0">
              <Field label="RTO Code / Zone" req={v.vehicle_status === "New" || !(v.reg_no ?? "").trim()} err={chk && !!idErr}>
                {rtoEditable ? (
                  <div className="flex gap-2">
                    <Input data-testid="calc-rto-edit" className="h-9 min-w-0 flex-1 uppercase" placeholder="TN09" value={v.rto_code ?? ""} title="RTO Code (correct it if the lookup is wrong)"
                      onChange={(e) => { const c = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4); setV((p) => ({ ...p, rto_code: c || null, zone: (c || null) !== p.rto_code ? null : p.zone, rto_location: c.length === 4 ? meta.data?.rto_locations?.[c] ?? meta.data?.rto_states?.[c.slice(0, 2)] ?? null : null })); }} />
                    {canFixRto ? <SimpleSelect testId="calc-zone" className="min-w-0 flex-1" value={v.zone ?? ""} onChange={(x) => set("zone", (x || null) as VehicleDetails["zone"])} allLabel={`Auto ${zoneShown}`} placeholder="Zone" options={(v.product_type === "Private Car" || v.product_type === "Two Wheeler" ? ["A", "B"] : ["A", "B", "C"]).map((z) => ({ value: z, label: z }))} />
                      : <Input data-testid="calc-zone-readonly" readOnly className="h-9 min-w-0 flex-1 bg-[#F1F5F9]" value={`Zone ${zoneShown}`} />}
                  </div>
                ) : <Input data-testid="calc-rto-readonly" readOnly className="h-9 bg-[#F1F5F9]" value={v.rto_code ? `${v.rto_code} · Zone ${zoneShown}` : "From registration no."} />}
              </Field>
              <span data-testid="calc-rto-location" className="mt-1 block truncate text-[11px] text-[#64748B]">{v.rto_code ? v.rto_location ?? "Location not in RTO master" : (v.reg_no ?? "").length > 3 && !v.rto_code ? "Enter the full registration no. to detect the RTO" : "\u00a0"}</span>
              {chk && idErr && <p className="mt-0.5 text-[11px] font-medium text-[#DC2626]" data-testid="calc-vehicle-id-error">{idErr}</p>}
            </div>
          </div>
          <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] items-start gap-x-3 gap-y-2.5">
            <Field label="Registration Date" err={miss.year}><Input data-testid="calc-reg-date" type="date" className="h-9" value={v.registration_date ?? ""} onChange={(e) => { const d = e.target.value || null; const y = yearOf(d);
              setV((p) => ({ ...p, registration_date: d, ...((yearAuto || p.manufacture_year == null) && (y != null || !d) ? { manufacture_year: y } : {}) }));
              if (yearAuto || v.manufacture_year == null) setYearAuto(true); }} /></Field>
            <Field label="Manufacturing Year" err={miss.year}><Input data-testid="calc-year" type="number" className="h-9" placeholder="or Reg. date" value={v.manufacture_year ?? ""} onChange={(e) => { const y = num(e.target.value); set("manufacture_year", y); setYearAuto(y == null); }} /></Field>
            {ccShown && (
              <Field label={v.electric ? "Battery (kW) band" : "Engine Capacity (CC)"} req err={miss.cc}>
                <SimpleSelect testId="calc-cc-band" className="w-full" value={ccBand?.id ?? ""} onChange={(id) => { const r = ccBands.find((x) => x.id === id); set("cc", r ? rep(r.min_cc, r.max_cc) : null); }} placeholder="Select band"
                  options={ccBands.map((r) => ({ value: r.id, label: r.label }))} />
              </Field>
            )}
            {isGCV && <Field label="GVW (kg)" req err={miss.gvw}><SimpleSelect testId="calc-gvw-band" className="w-full" value={gvwBand?.id ?? ""} onChange={(id) => { const r = gvwBands.find((x) => x.id === id); set("gvw", r ? rep(r.min_gvw, r.max_gvw) : null); }} placeholder="Select GVW band"
              options={gvwBands.map((r) => ({ value: r.id, label: r.label }))} /></Field>}
            {isGCV && !gvw3w && <Field label="Actual GVW (kg) — from RC"><Input data-testid="calc-gvw-actual" type="number" min={0} className="h-9" placeholder="e.g. 16200" value={v.gvw_actual ?? ""} onChange={(e) => set("gvw_actual", num(e.target.value))} /></Field>}
            {isGCV && !gvw3w && <Field label="GCV Class (insurer sheet)"><SimpleSelect testId="calc-gcv-class" className="w-full" value={v.gcv_class ?? ""} onChange={(x) => set("gcv_class", (x || null) as VehicleDetails["gcv_class"])} placeholder="LCV / MCV / HCV" options={[{ value: "", label: "Not specified" }, ...["LCV", "MCV", "HCV"].map((k) => ({ value: k, label: k }))]} /></Field>}
            {isGCV && !gvw3w && <Field label="Hazardous goods"><SimpleSelect testId="calc-gcv-hazardous" className="w-full" value={v.hazardous == null ? "" : v.hazardous ? "yes" : "no"} onChange={(x) => set("hazardous", x === "" ? null : x === "yes")} placeholder="Not specified" options={[{ value: "", label: "Not specified" }, { value: "no", label: "No" }, { value: "yes", label: "Yes" }]} /></Field>}
            {isGCV && <Field label="Carrier"><SimpleSelect testId="calc-gcv-carrier" className="w-full" value={v.gcv_carrier} onChange={(x) => set("gcv_carrier", x as VehicleDetails["gcv_carrier"])} placeholder="Carrier" options={[{ value: "Public", label: "Public carrier" }, { value: "Private", label: "Private carrier" }]} /></Field>}
            {v.product_type === "PCV" && <Field label="PCV Type" req>{pcvFixed ? <Input data-testid="calc-pcv-kind-fixed" readOnly className="h-9 bg-[#F1F5F9]" value={pcvFixedLabel} title="Set by the Product Sub Category" />
              : <SimpleSelect testId="calc-pcv-kind" className="w-full" value={v.pcv_kind} onChange={(x) => setV((p) => ({ ...p, pcv_kind: x as VehicleDetails["pcv_kind"], cc: null }))} placeholder="Type" options={["Taxi", "Bus", "School Bus", "3W"].map((k) => ({ value: k, label: pcvKindLabel(k) }))} />}</Field>}
            {v.product_type === "PCV" && <Field label="Seating as per RC (incl. driver)" req err={miss.seats}><Input data-testid="calc-seating-cv" type="number" min={1} className="h-9" value={v.seating ?? ""} onChange={(e) => set("seating", num(e.target.value))} />
              {!!v.seating && <span data-testid="calc-passengers" className="block text-[10px] text-[#64748B]">{Math.max(v.seating - 1, 0)} passenger(s) + 1 driver for TP</span>}</Field>}
            {v.product_type === "Misc D" && <Field label="Vehicle Classification" req err={miss.misc}><SimpleSelect testId="calc-misc-class" className="w-full" value={v.misc_class ?? ""} onChange={(x) => set("misc_class", (x || null) as VehicleDetails["misc_class"])} placeholder="Tractor / Other"
              options={[{ value: "Tractor", label: "Tractor" }, { value: "Other Than Tractor", label: "Other Than Tractor" }]} /></Field>}
            <Field label="Fuel"><SimpleSelect testId="calc-fuel" className="w-full" value={v.fuel ?? ""} onChange={(x) => setV((p) => ({ ...p, fuel: x, electric: x === "Electric", cc: p.electric === (x === "Electric") ? p.cc : null,
              ...(x === "CNG" || x === "LPG" || (kitExt && x !== "Electric") ? {} : { cng_kit: false, kit_type: null, kit_idv: null }) }))} placeholder="Fuel" options={["Petrol", "Diesel", "CNG", "LPG", "Electric", "Hybrid"].map((f) => ({ value: f, label: f }))} /></Field>
            {is3w && <Field label="Vehicle Type"><Input data-testid="calc-3w-class" readOnly className="h-9 bg-[#F1F5F9]" value={v.electric ? "Electric / E-Rickshaw" : "Non-Electric"} title="From the fuel: Electric = E-Rickshaw tariff" /></Field>}
            {(is3w || kitExt) && !v.electric && <Field label="CNG/LPG Kit"><YesNo testId="calc-cng-kit" value={!!v.cng_kit} onChange={(x) => setV((p) => ({ ...p, cng_kit: x, kit_type: x ? p.kit_type ?? null : null, kit_idv: x ? p.kit_idv ?? null : null }))} /></Field>}
            {(is3w || kitExt) && !v.electric && v.cng_kit && <Field label="Kit Type" req err={!v.kit_type}><SimpleSelect testId="calc-kit-type" className="w-full" value={v.kit_type ?? ""} onChange={(x) => setV((p) => ({ ...p, kit_type: (x || null) as VehicleDetails["kit_type"], kit_idv: x === "External" ? p.kit_idv ?? null : null }))} placeholder="Internal / External"
              options={[{ value: "Internal", label: "Internal – Factory-fitted" }, { value: "External", label: "External – Retrofitted" }]} /></Field>}
            {(is3w || kitExt) && !v.electric && v.cng_kit && v.kit_type === "External" && <Field label="External CNG/LPG Kit IDV (₹)" req err={!v.kit_idv}><Input data-testid="calc-kit-idv" type="number" min={0} className="h-9" value={v.kit_idv ?? ""} onChange={(e) => set("kit_idv", num(e.target.value))} />
              <span data-testid="calc-total-idv" className="block text-[10px] text-[#64748B]">Total IDV ₹{((v.idv ?? 0) + (v.kit_idv ?? 0)).toLocaleString("en-IN")} (vehicle + kit)</span></Field>}
            {(is3w || kitExt) && kitMismatch && <p data-testid="calc-kit-warning" className="col-span-full rounded-md border border-[#F59E0B] bg-[#FFFBEB] px-3 py-1.5 text-[11px] text-[#92400E]">{kitMismatch}</p>}
            <Field label="Policy Type" req>{coverFixed ? <Input data-testid="calc-policy-type-fixed" className="h-9 bg-[#F1F5F9]" readOnly value={{ Package: "Package (OD + TP)", SAOD: "Standalone OD", SATP: "Liability only (SATP)" }[v.policy_type]} title="Set by the Product Sub Category" /> : <SimpleSelect testId="calc-policy-type" className="w-full" value={v.policy_type} onChange={(x) => set("policy_type", x as VehicleDetails["policy_type"])} placeholder="Policy type"
              options={[{ value: "Package", label: "Package (OD + TP)" }, { value: "SAOD", label: "Standalone OD" }, { value: "SATP", label: "Liability only (SATP)" }]} />}</Field>
            {v.make && v.model && <VehiclePic make={v.make} model={v.model} product={v.product_type} />}
            <Field label="Make (optional)">
              <SimpleSelect testId="calc-make" searchable className="w-full" value={makeOther ? OTHER : v.make ?? ""} placeholder="Search make"
                onChange={(x) => { setOtherMake(x === OTHER); setOtherModel(x === OTHER); setV((p) => ({ ...p, make: x && x !== OTHER ? x : null, model: null })); }}
                options={[...makeList.map((m) => ({ value: m, label: m })), { value: OTHER, label: "Other / Not Listed" }]} />
              {makeOther && <Input data-testid="calc-make-input" className="mt-1 h-8" placeholder="Type the make" value={v.make ?? ""} onChange={(e) => set("make", e.target.value || null)} />}
            </Field>
            <Field label="Model (optional)">
              <SimpleSelect testId="calc-model" searchable className="w-full" value={modelOther ? OTHER : vmPicked && !modelList.some((m) => m.data.model === v.model) ? `vm:${vmPicked.id}` : v.model ?? ""} placeholder={v.make || makeOther ? "Search model" : "Select the make first"}
                onChange={(x) => { setOtherModel(x === OTHER); if (x === OTHER) set("model", null); else if (x.startsWith("vm:")) pickVm(x.slice(3)); else pickModel(x); }}
                options={[...(makeOther ? [] : [...modelList.map((m) => ({ value: String(m.data.model), label: String(m.data.model) })),
                  ...vmModels.filter((r) => !modelList.some((m) => m.data.model === r.model)).map((r) => ({ value: `vm:${r.id}`, label: `${r.model}${r.fuel ? ` · ${r.fuel}` : ""}` }))]), { value: OTHER, label: "Other / Not Listed" }]} />
              {modelOther && <Input data-testid="calc-model-input" className="mt-1 h-8" placeholder="Type the model" value={v.model ?? ""} onChange={(e) => set("model", e.target.value || null)} />}
            </Field>
            {hasOD && <Field label="Ex-showroom Price (₹)"><Input data-testid="calc-ex-showroom" type="number" min={0} className="h-9" value={v.ex_showroom ?? ""} onChange={(e) => { setIdvManual(false); set("ex_showroom", num(e.target.value)); }} />
              <span data-testid="calc-ex-showroom-range" className="block text-[10px] text-[#64748B]">{vmPicked?.price_min ? `TN approx. ₹${inr(vmPicked.price_min)} – ₹${inr(vmPicked.price_max)}${vmPicked.manual_ex_showroom ? ` · last used ₹${inr(vmPicked.manual_ex_showroom)}` : ""}` : vmPicked?.manual_ex_showroom ? `Last used ₹${inr(vmPicked.manual_ex_showroom)}` : "\u00a0"}</span></Field>}
            {hasOD && <Field label="IDV (₹)" req err={miss.idv}><Input data-testid="calc-idv" type="number" className="h-9 border-[#93C5FD] bg-[#EFF6FF] font-mono text-[15px] font-bold text-[#1D4ED8]" value={v.idv ?? ""} onChange={(e) => { setIdvManual(true); set("idv", num(e.target.value)); }} />
              {dep && v.ex_showroom ? <span data-testid="calc-idv-auto" className="block text-[10px] text-[#64748B]">{idvManual ? <>Typed IDV · <button type="button" className="font-semibold text-[#1D4ED8] underline" data-testid="calc-idv-reset" onClick={() => { setIdvManual(false); set("idv", idvFrom(v.ex_showroom!, dep.pct)); }}>use ₹{inr(idvFrom(v.ex_showroom, dep.pct))}</button></> : <>Ex-showroom − {dep.pct}% ({dep.label}){dep.beyond5 ? " — edit if agreed" : ""}</>}</span> : null}</Field>}
            {hasOD && <Field label="Previous Year NCB"><SimpleSelect testId="calc-prev-ncb" className="w-full" value={String(v.previous_ncb)} onChange={(x) => set("previous_ncb", Number(x))} placeholder="NCB" options={(settings?.ncb_slabs ?? [0]).map((n) => ({ value: String(n), label: `${n}%` }))} /></Field>}
            {hasOD && <Field label="Claim in Previous Year"><YesNo testId="calc-claim" value={v.claim_last_year} onChange={(x) => set("claim_last_year", x)} /></Field>}
            {hasOD && <Field label="Policy Expired"><YesNo testId="calc-policy-expired" value={v.policy_expired ?? !!gap?.expired} onChange={(x) => setV((p) => ({ ...p, policy_expired: x, expired_over_90: x ? p.expired_over_90 ?? false : null, previous_policy_expiry: null, policy_start: null }))} /></Field>}
            {hasOD && v.policy_expired && <Field label="Expired more than 90 days?"><YesNo testId="calc-expired-over-90" value={!!v.expired_over_90} onChange={(x) => set("expired_over_90", x)} /></Field>}
            {hasOD && <Field label="Name Transfer (12 months)"><YesNo testId="calc-name-transfer" value={!!v.name_transfer} onChange={(x) => set("name_transfer", x)} /></Field>}
          </div>
          {hasOD && gap && gap.days != null && gap.days > 75 && gap.within_90 && !v.claim_last_year && (
            <div data-testid="calc-ncb-lapse-banner" role="alert" className="mt-2 flex items-start gap-2 rounded-lg border border-[#F59E0B] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E]">
              <span className="font-bold">NCB about to lapse:</span>
              <span>previous policy expired {gap.days} day(s) before the proposed start. The policy must start by <b>{lapseBy}</b> (day 90) or the NCB resets to 0%. {90 - gap.days === 0 ? "Today's start date is the last eligible day." : `${90 - gap.days} day(s) of grace left.`}</span>
            </div>)}
          {hasOD && <p data-testid="calc-ncb-note" className="mt-1.5 text-[11px] text-[#475569]">NCB: previous <b>{v.previous_ncb}%</b> → <span data-testid="calc-eligible-ncb" className="ml-0.5 inline-flex items-center rounded-md bg-[#DBEAFE] px-1.5 py-0.5 text-[13px] font-bold text-[#1D4ED8] ring-1 ring-[#93C5FD]">Eligible NCB: {q0Ncb ?? "—"}{q0Ncb != null ? "%" : ""}</span>{ncbNote ? ` · ${ncbNote}` : ""}
            {gap?.expired && <span data-testid="calc-ncb-gap" className="ml-1 font-semibold text-[#B45309]">· {gap.days != null ? `Renewal ${gap.days} day(s) after expiry (${gap.within_90 ? "within" : "beyond"} 90 days)` : (gap.within_90 ? "Previous policy expired within the last 90 days" : "Previous policy expired more than 90 days ago")} — vehicle NOT insured during the gap; insurer may require inspection.</span>}</p>}
          {hasOD && inspectionNote && (
            <div data-testid="calc-inspection-warning" role="alert" className="mt-2 flex items-start gap-2 rounded-lg border border-[#FDBA74] bg-[#FFF7ED] px-3 py-2 text-[12px] text-[#9A3412]">
              <span className="font-bold">Inspection may be required:</span><span>{inspectionNote} Vehicle is not insured from the day after expiry until the new policy starts.</span>
            </div>)}
          {hasOD && proof.data && proof.data.status !== "not_found" && (
            <div data-testid="calc-ncb-proof" data-status={proof.data.status} role={proof.data.status === "mismatch" || proof.data.expiry_mismatch ? "alert" : undefined}
              className={cn("mt-2 flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px] transition-colors duration-200",
                proof.data.status === "match" && !proof.data.expiry_mismatch ? "border-[#86EFAC] bg-[#F0FDF4] text-[#166534]"
                  : proof.data.status === "mismatch" || proof.data.expiry_mismatch ? "border-[#FCA5A5] bg-[#FEF2F2] text-[#991B1B]" : "border-[#CBD5E1] bg-[#F8FAFC] text-[#334155]")}>
              <span className="font-bold">NCB proof check:</span>
              <span data-testid="calc-ncb-proof-message">{proof.data.message}{proof.data.insurer ? ` (${proof.data.insurer}${proof.data.end_date ? `, expiry ${proof.data.end_date}` : ""})` : ""}</span>
            </div>)}
          {kitProof && (
            <div data-testid="calc-kit-proof" role="alert" className="mt-2 flex items-start gap-2 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-3 py-2 text-[12px] text-[#991B1B]">
              <span className="font-bold">Kit proof check:</span>
              <span data-testid="calc-kit-proof-message">{kitProof}</span>
              <Button type="button" size="sm" data-testid="calc-kit-proof-apply" className="ml-auto h-7 shrink-0 bg-[#DC2626] text-[11px] text-white transition-colors duration-150 hover:bg-[#B91C1C]"
                onClick={() => setV((p) => ({ ...p, fuel: pf === "LPG" ? "LPG" : "CNG", electric: false, cng_kit: true }))}>Set Kit = Yes &amp; fuel {pf}</Button>
            </div>)}
          {hasOD && proof.data?.status === "not_found" && <p data-testid="calc-ncb-proof-none" className="mt-1 text-[11px] text-[#64748B]">NCB proof check: {proof.data.message}</p>}
          <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] items-end gap-x-3 gap-y-2.5 border-t border-[#F1F5F9] pt-2.5">
            <div className="col-span-1">
              <p className="mb-1.5 text-[12px] text-[#334155]">Customer Type <span className="text-[#DC2626]">*</span></p>
              <div className="flex h-9 items-center gap-4">
                {(["Individual", "Corporate"] as const).map((t) => (
                  <label key={t} className="flex items-center gap-1.5 text-[13px]"><input type="radio" className="size-4 accent-[#2563EB]" data-testid={`calc-customer-type-${t.toLowerCase()}`} checked={v.customer_type === t} onChange={() => set("customer_type", t)} /> {t}</label>
                ))}
              </div>
            </div>
            <Field label="Customer Name" req err={miss.name}><Input data-testid="calc-customer-name" className="h-9" value={v.customer_name} onChange={(e) => set("customer_name", e.target.value)} /></Field>
            <Field label="Mobile No."><Input data-testid="calc-mobile" className="h-9" value={v.mobile ?? ""} onChange={(e) => set("mobile", e.target.value)} /></Field>
          </div>
          <div className="mt-3 rounded-md border border-[#DBE4F3] p-2.5" data-testid="calc-additional-card">
            <h3 className="mb-2 flex flex-wrap items-center gap-2 text-[14px] font-semibold text-[#1E3A8A]"><span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#1D4ED8] text-xs font-semibold text-white">4</span>Additional Details<span className="font-normal text-[#2563EB]">(Optional) – Coverage options, TPPD limit and other details (Per Insurance Company)</span></h3>
          {cols.length === 0 ? <p className="text-sm text-[#64748B]">Select insurers first.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[12px]" data-testid="calc-additional-table">
                <thead><tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A]"><th className="whitespace-nowrap px-2 py-1.5 text-left font-semibold">Particulars</th>{cols.map((n) => <th key={n} className="min-w-40 border-l border-[#E2E8F0] px-2 py-1"><InsurerHead name={n} has={hasLogo(n)} compact /></th>)}</tr></thead>
                <tbody>
                  <tr className="border-b border-[#F1F5F9]"><td className="whitespace-nowrap px-2 py-1.5">PA to Owner</td>
                    {cols.map((n) => { const i = inp(n); const corp = v.customer_type === "Corporate"; return <td key={n} className="border-l border-[#F1F5F9] px-2 py-1"><div className="flex items-center justify-center gap-2">{corp ? <span className="text-[11px] text-[#64748B]" data-testid={`calc-pa-owner-na-${slug(n)}`}>Not for Corporate</span> : <YesNo small testId={`calc-pa-owner-${slug(n)}`} value={i.pa_owner} onChange={(x) => setIn(n, { pa_owner: x })} />}{amt(n, "pa_owner")}</div></td>; })}</tr>
                  {!isGCV && (
                    <tr className="border-b border-[#F1F5F9]"><td className="whitespace-nowrap px-2 py-1.5">Unnamed Passenger PA</td>
                      {cols.map((n) => { const i = inp(n); return <td key={n} className="border-l border-[#F1F5F9] px-2 py-1"><div className="flex flex-wrap items-center justify-center gap-1.5"><YesNo small testId={`calc-unnamed-pa-${slug(n)}`} value={i.unnamed_pa} onChange={(x) => setIn(n, { unnamed_pa: x })} />
                        {i.unnamed_pa && <><SimpleSelect testId={`calc-unnamed-pa-si-${slug(n)}`} className="w-[96px]" value={String(i.unnamed_pa_si)} onChange={(x) => setIn(n, { unnamed_pa_si: Number(x) })} placeholder="SI / seat"
                          options={[10000, 25000, 50000, 100000, 200000].map((x) => ({ value: String(x), label: `₹${x.toLocaleString("en-IN")}` }))} />
                        <Input data-testid={`calc-unnamed-pa-seats-${slug(n)}`} type="number" min={1} title="Covered seats" placeholder="seats" className="h-7 w-14 px-1 text-center text-xs" value={i.unnamed_pa_seats ?? v.seating ?? ""} onChange={(e) => setIn(n, { unnamed_pa_seats: num(e.target.value) })} /></>}{amt(n, "unnamed_pa")}</div></td>; })}</tr>
                  )}
                  <tr className="border-b border-[#F1F5F9]"><td className="whitespace-nowrap px-2 py-1.5">TPPD Limit</td>
                    {cols.map((n) => { const i = inp(n); const ok = qOf(n)?.applied.tppd_available !== false; return <td key={n} className="border-l border-[#F1F5F9] px-2 py-1"><div className="flex items-center justify-center gap-2"><SimpleSelect testId={`calc-tppd-${slug(n)}`} className="w-40" value={i.tppd_restricted ? "r" : "d"} onChange={(x) => setIn(n, { tppd_restricted: x === "r" })} placeholder="TPPD"
                      options={[{ value: "d", label: `₹${settings?.tppd_default_limit ?? "7.5 Lakh"}` }, ...(ok || i.tppd_restricted ? [{ value: "r", label: "₹6,000 (restricted)" }] : [])]} />{amt(n, "tppd_discount")}</div></td>; })}</tr>
                  {!isTW && (
                    <tr className="border-b border-[#F1F5F9]"><td className="whitespace-nowrap px-2 py-1.5">LL to Paid Driver{isGCV ? " (compulsory)" : ""}</td>
                      {cols.map((n) => { const i = inp(n); return <td key={n} className="border-l border-[#F1F5F9] px-2 py-1" data-testid={`calc-paid-driver-${slug(n)}`}><div className="flex items-center justify-center gap-2">
                        <YesNo small testId={`calc-ll-${slug(n)}`} value={i.ll_paid_driver} onChange={(x) => setIn(n, { ll_paid_driver: x })} />{amt(n, "paid_driver")}</div></td>; })}</tr>
                  )}
                  {isGCV && (
                    <tr className="border-b border-[#F1F5F9]"><td className="whitespace-nowrap px-2 py-1.5">LL to Coolies / Cleaners (excl. driver)</td>
                      {cols.map((n) => { const i = inp(n); return <td key={n} className="border-l border-[#F1F5F9] px-2 py-1" data-testid={`calc-ll-employees-cell-${slug(n)}`}><div className="flex items-center justify-center gap-2">
                        <Input data-testid={`calc-ll-employees-${slug(n)}`} type="number" min={0} className="h-7 w-14 px-1 text-center text-xs" value={i.ll_employees ?? 0} onChange={(e) => setIn(n, { ll_employees: num(e.target.value) ?? 0 })} /><span className="text-[11px]">person(s)</span>{amt(n, "ll_employees")}</div></td>; })}</tr>
                  )}
                  {imt23Shown && (
                    <tr className="border-b border-[#F1F5F9]" data-testid="calc-imt23-row"><td className="whitespace-nowrap px-2 py-1.5">IMT 23</td>
                      {cols.map((n) => { const i = inp(n); return <td key={n} className="border-l border-[#F1F5F9] px-2 py-1"><div className="flex items-center justify-center gap-2"><YesNo small testId={`calc-imt23-${slug(n)}`} value={!!i.imt23} onChange={(x) => setIn(n, { imt23: x })} />{amt(n, "imt23")}</div></td>; })}</tr>
                  )}
                  {anyBundles && (
                    <tr className="border-b border-[#F1F5F9]"><td className="px-2 py-1.5">Add-on Bundle</td>
                      {cols.map((n) => { const i = inp(n); const opts = bundleOpts(n); return <td key={n} className="border-l border-[#F1F5F9] px-2 py-1">{opts.length ? <SimpleSelect testId={`calc-bundle-${slug(n)}`} value={i.bundle_id ?? ""} onChange={(x) => setIn(n, { bundle_id: x || null })} allLabel="No bundle" placeholder="Bundle" options={opts.map((b) => ({ value: b.id, label: String(b.data.name) }))} /> : <span className="block text-center text-[#94A3B8]">—</span>}</td>; })}</tr>
                  )}
                  {me.role === "admin" && quotes.some((q) => q.status === "declined" || q.inputs.override_decline) && (
                    <tr><td className="px-2 py-1.5 text-[#B91C1C]">Override declined RTO</td>
                      {cols.map((n) => { const i = inp(n); const dec = qOf(n)?.status === "declined" || i.override_decline; return <td key={n} className="border-l border-[#F1F5F9] px-2">{dec ? <div className="flex items-center gap-1"><Checkbox data-testid={`calc-override-${slug(n)}`} checked={i.override_decline} onCheckedChange={(c) => setIn(n, { override_decline: !!c })} /><Input data-testid={`calc-override-reason-${slug(n)}`} placeholder="reason" className="h-6 text-xs" value={i.override_reason ?? ""} onChange={(e) => setIn(n, { override_reason: e.target.value })} /></div> : null}</td>; })}</tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          </div>
        </Card>

        {/* right column: summary + quick actions */}
        <div className="space-y-3">
          {/* Customer & Vehicle Summary is printed in the quotation PDF (Customer / Vehicle / Policy Details) — not shown on the input page */}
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
              <Button data-testid="calc-whatsapp-share" disabled={!savedId || pdfBusy || waPreparing} onClick={shareWa} title={savedId ? "Send the quote PDF to the customer on WhatsApp" : "Save the quotation first"}
                className="w-full bg-[#16A34A] text-white transition-colors duration-150 hover:bg-[#15803D]"><MessageCircle className="size-4" /> {waPreparing ? "Preparing PDF…" : "Share on WhatsApp"}</Button>
              <Button data-testid="calc-whatsapp-image" variant="outline" disabled={!savedId || imgState === "preparing"} onClick={shareImg}
                onPointerEnter={() => { if (imgPath && savedNo && imgState === "idle") preparePdf(imgPath, savedNo); }} onFocus={() => { if (imgPath && savedNo && imgState === "idle") preparePdf(imgPath, savedNo); }}
                title={savedId ? "Send the quotation as a picture on WhatsApp — customers see it without opening a PDF" : "Save the quotation first"}
                className="w-full border-[#16A34A] text-[#15803D] transition-colors duration-150 hover:bg-[#F0FDF4]"><ImageIcon className="size-4" /> {imgState === "preparing" ? "Preparing image…" : "Share as Image"}</Button>
              {pdfUrl(true) ? <Button variant="outline" data-testid="calc-preview-pdf" disabled={pdfBusy} onClick={() => getPdf(true)} className="w-full border-[#2563EB] text-[#1D4ED8]">Preview PDF</Button>
                : <Button variant="outline" disabled className="w-full border-[#2563EB] text-[#1D4ED8]" data-testid="calc-preview-pdf-disabled">Preview PDF</Button>}
              <Button variant="outline" className="w-full border-[#2563EB] text-[#1D4ED8]" data-testid="calc-save-draft" disabled={!ins.length || save.isPending} onClick={doSave}>{savedId ? "Save Changes (new revision)" : "Save Draft"}</Button>
              <Button variant="outline" className="w-full border-[#2563EB] text-[#1D4ED8]" data-testid="calc-reset" onClick={reset}>Reset Form</Button>
              <Button variant="outline" className="w-full border-[#0F2747] text-[#0F2747]" data-testid="calc-send-quote-request" onClick={() => setQrOpen(true)}><Send className="size-3.5" /> Send Quote Request to Backoffice</Button>
              <Button variant="outline" className="w-full text-xs" disabled data-testid="calc-issuance-request" title="Policy Issuance Request comes in Phase 2"><ShieldCheck className="size-3.5" /> Policy Issuance Request (Phase 2)</Button>
            </div>
          </Card>
        </div>

        {/* App Quote: compact comparison + select one insurer */}
        {quotes.some((q) => q.status === "ok") && (
          <Card title="Quotation Comparison" sub={`(${quotes.filter((q) => q.status === "ok").length} Insurance Companies)`} testId="calc-quote-compare" className="lg:col-span-2">
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]" data-testid="calc-quote-compare-table">
                <thead className="bg-[#F8FAFC] text-left text-[11px] text-[#64748B]"><tr>{["", "Insurance Company", "IDV (₹)", "OD Premium (net, ₹)", "TP Premium (₹)", "Add-on Premium (₹)", "GST (₹)", "Total Premium (₹)", "Important Covers", ""].map((h, i) => <th key={i} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
                <tbody>
                  {[...quotes].filter((q) => q.status === "ok").sort((a, b) => a.breakdown.final_premium - b.breakdown.final_premium).map((q) => (
                    <tr key={q.insurer} className={cn("cursor-pointer border-t border-[#E2E8F0] transition-colors duration-150 hover:bg-[#F8FAFF]", pickedQuote === q.insurer && "bg-[#EFF6FF]")} data-testid={`calc-compare-row-${slug(q.insurer)}`} onClick={() => setPickedQuote(q.insurer)}>
                      <td className="px-2 py-1.5"><input type="radio" name="calc-pick" aria-label={`Select ${q.insurer}`} data-testid={`calc-compare-select-${slug(q.insurer)}`} checked={pickedQuote === q.insurer} onChange={() => setPickedQuote(q.insurer)} /></td>
                      <td className="px-2 py-1.5 font-semibold">{q.insurer}{q.lowest_premium && <span className="ml-1 rounded bg-green-100 px-1 text-[10px] font-semibold text-green-700">Lowest</span>}</td>
                      <td className="px-2 py-1.5 font-mono">{inr(v.idv ?? 0)}</td>
                      <td className="px-2 py-1.5 font-mono">{inr(q.breakdown.net_od)}</td>
                      <td className="px-2 py-1.5 font-mono">{inr(q.breakdown.tp)}</td>
                      <td className="px-2 py-1.5 font-mono">{inr(q.breakdown.addons)}</td>
                      <td className="px-2 py-1.5 font-mono">{inr(q.breakdown.gst)}</td>
                      <td className="px-2 py-1.5 font-mono text-[14px] font-bold">{inr(q.breakdown.final_premium)}</td>
                      <td className="px-2 py-1.5 text-[11px]">{q.inputs.selected_addons.join(", ") || "—"}</td>
                      <td className="px-2 py-1.5">{savedId && <button type="button" aria-label="View PDF" data-testid={`calc-compare-pdf-${slug(q.insurer)}`} className="text-[#1D4ED8]" onClick={(e) => { e.stopPropagation(); apiGetOpen(`/calculator/quotes/${savedId}/pdf?insurers=${encodeURIComponent(q.insurer)}&inline=true`, "Quotation.pdf").catch((er) => toast.error(errorMessage(er))); }}><Eye className="size-4" /></button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pickedQuote && (() => { const q = qOf(pickedQuote); return q ? (
              <div className="mt-2 flex flex-wrap items-center gap-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2" data-testid="calc-selected-quote">
                <span className="text-[12px] text-[#475569]">Selected quote</span><b>{q.insurer}</b>
                <span className="font-mono text-[16px] font-bold text-[#0F2747]">₹{inr(q.breakdown.final_premium)}</span>
                <span className="text-[11px] text-[#64748B]">{savedId ? "Save Changes first if you edited the form after saving." : "Save Draft (with the partner selected) to confirm and generate the PDF."}</span>
                <Button size="sm" data-testid="calc-confirm-quote" disabled={!savedId} onClick={() => setConfirmOpen(true)} className="ml-auto bg-[#16A34A] text-white hover:bg-[#15803D]"><Check className="size-4" /> Confirm Quote & Initiate Policy</Button>
                <ConfirmQuoteDialog open={confirmOpen} onOpenChange={setConfirmOpen} body={savedId ? { source: "app", calc_quote_id: savedId, insurer: q.insurer } : null}
                  s={{ customer: v.customer_name, mobile: v.mobile, email: v.email, reg: v.reg_no || v.rto_code || "", insurer: q.insurer, policyType: v.policy_type, idv: v.idv, total: q.breakdown.final_premium, covers: q.inputs.selected_addons }} />
              </div>) : null; })()}
          </Card>
        )}

        {/* 3 — Premium comparison + add-on availability */}
        <Card n={3} title="Premium Comparison" sub="(Per Insurance Company)" testId="calc-comparison-card" className="lg:col-span-2"
          right={cols.length > 0 && <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <label className="flex items-center gap-1.5 text-[12px] text-[#334155]"><Checkbox data-testid="calc-portal-edit" checked={portalEdit || v.product_type === "Private Car"} disabled={v.product_type === "Private Car"} onCheckedChange={(c) => setPortalEdit(!!c)} /> Enter insurer portal values</label>
            {v.policy_type !== "SATP" && <label className="flex items-center gap-1.5 text-[12px] text-[#334155]"><Checkbox data-testid="calc-addon-edit" checked={addonEdit} onCheckedChange={(c) => setAddonEdit(!!c)} /> Enter add-on premiums from portal</label>}
          </div>}>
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
                  {cols.length > 0 && !preview.isError && !quotes.length && !preview.isFetching && (
                    <tr><td colSpan={cols.length + 1} data-testid="calc-preview-waiting" className="bg-[#FFFBEB] px-2 py-2 text-[12px] font-semibold text-[#B45309]">
                      To calculate, {[!v.product_code && "select the Product Sub Category", v.customer_name.trim().length < 2 && "enter the Customer Name"].filter(Boolean).join(" and ") || "wait a moment…"}
                    </td></tr>
                  )}
                  {preview.isError && (
                    <tr><td colSpan={cols.length + 1} data-testid="calc-preview-error" className="bg-[#FEF2F2] px-2 py-2 text-[12px] font-semibold text-[#B91C1C]">Premium not calculated: {preview.error instanceof ApiError && preview.error.status === 401
                      ? <>your session has expired. <a className="underline" href="/login" target="_blank" rel="noreferrer" data-testid="calc-relogin">Sign in again in a new tab</a>, then come back — your entries here are kept.</>
                      : errorMessage(preview.error)}</td></tr>
                  )}
                  {v.policy_type !== "SATP" && (
                    <tr className="bg-[#EFF6FF]" data-testid="calc-od-discount-row">
                      <td className="px-2 py-1 text-[12px] text-[#1E3A8A]">OD Discount % <span className="block text-[10px] text-[#64748B]">auto from master · type the insurer-confirmed % when no rule</span></td>
                      {cols.map((n) => {
                        const q = qOf(n); const i = inp(n);
                        const od = q?.applied?.od_discount as { percent?: number; source?: string; rule?: string } | undefined;
                        const noRule = !!q?.reasons.some((r) => r.startsWith("No OD discount rule"));
                        const manual = i.od_discount_percent != null;
                        const bad = manual && (i.od_discount_percent! < 0 || i.od_discount_percent! > 95);
                        return (
                          <td key={n} className="border-l border-[#E2E8F0] px-2 py-1 text-center">
                            {manual || noRule || portalEdit ? (
                              <div className="flex items-center justify-center gap-1">
                                <Input data-testid={`calc-od-discount-${slug(n)}`} type="number" min={0} max={95} placeholder="insurer %" className={cn("h-7 w-20 text-center", (noRule && !manual) || bad ? "border-[#DC2626] bg-[#FEF2F2]" : "")}
                                  value={i.od_discount_percent ?? ""} onChange={(e) => setIn(n, { od_discount_percent: num(e.target.value) })} />
                                {manual && <button type="button" data-testid={`calc-od-discount-clear-${slug(n)}`} title="Use the master rule" onClick={() => setIn(n, { od_discount_percent: null })} className="text-[11px] text-[#2563EB] hover:underline">master</button>}
                              </div>
                            ) : null}
                            <span data-testid={`calc-od-source-${slug(n)}`} className={cn("block text-[10px]", od?.source?.startsWith("manual") ? "text-[#B45309]" : od ? "text-[#166534]" : "text-[#DC2626]")}>
                              {bad ? "Enter 0–95 %" : od?.source?.startsWith("manual") ? `Manual ${od.percent}% (insurer-confirmed)` : od ? `Master ${od.percent}%${od.rule ? ` · ${od.rule}` : ""}` : noRule ? `No master rule — enter the insurer %${(() => { const m = /\((.+)\)$/.exec(q?.reasons.find((r) => r.startsWith("No OD discount rule")) ?? ""); return m ? ` · ${m[1]}` : ""; })()}` : ""}
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  )}
                  {(portalEdit || v.product_type === "Private Car" || odYears > 1) && v.policy_type !== "SATP" && (
                    <>
                      <tr className="bg-[#EFF6FF]">
                        <td className="px-2 py-1 text-[12px] text-[#1E3A8A]" data-testid="calc-basic-od-override-label">{odYears > 1 ? `Insurer-confirmed ${odYears}-year Basic OD Premium (required)` : "Basic OD from portal (optional)"}</td>
                        {cols.map((n) => <td key={n} className="border-l border-[#E2E8F0] px-2 py-1"><Input data-testid={`calc-basic-od-override-${slug(n)}`} type="number" min={0} placeholder={odYears > 1 ? `${odYears}-yr OD ₹` : "tariff"} className={cn("h-7 text-center", odYears > 1 && !(inp(n).basic_od_override! > 0) && "border-[#DC2626] bg-[#FEF2F2]")} value={inp(n).basic_od_override ?? ""} onChange={(e) => { const x = num(e.target.value); setIn(n, { basic_od_override: x != null && x < 0 ? null : x }); }} /></td>)}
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
                  {(canDiscount || anyCd) && (
                    <tr className="border-b border-[#E2E8F0] bg-[#F0FDF4]" data-testid="calc-customer-discount-row">
                      <td className="px-2 py-1 text-[13px] font-semibold text-[#166534]">Customer Discount (₹) <span className="block text-[10px] font-normal text-[#64748B]">internal concession · insurer Final Premium unchanged</span></td>
                      {cols.map((n) => (
                        <td key={n} className="border-l border-[#E2E8F0] px-2 py-1 text-center">
                          <Input data-testid={`calc-customer-discount-${slug(n)}`} type="number" min={0} step="any" placeholder="0" disabled={!canDiscount}
                            className={cn("mx-auto h-7 w-28 text-center font-mono transition-colors duration-150", cdBad(n) && "border-[#DC2626] bg-[#FEF2F2]")}
                            value={cdOf(n) ?? ""} onChange={(e) => { const x = num(e.target.value); setIn(n, { customer_discount: x != null && x >= 0 ? x : null }); }} />
                          {cdBad(n) && <span data-testid={`calc-customer-discount-error-${slug(n)}`} className="block text-[10px] font-semibold text-[#DC2626]">Cannot exceed the Final Premium</span>}
                        </td>
                      ))}
                    </tr>
                  )}
                  {anyCd && (
                    <tr className="border-b border-[#BBF7D0] bg-[#DCFCE7]" data-testid="calc-total-payable-row">
                      <td className="px-2 py-1.5 text-[14px] font-bold text-[#14532D]">Total Payable by Customer (₹)</td>
                      {cols.map((n) => { const q = qOf(n); const c = cdOf(n) ?? 0;
                        return <td key={n} data-testid={`calc-total-payable-${slug(n)}`} className={cn(td, "py-1.5 text-[16px] font-bold text-[#14532D]")}>
                          {c > 0 && q?.status === "ok" && !cdBad(n) ? inr(q.breakdown.final_premium - c) : "—"}</td>; })}
                    </tr>
                  )}
                  {(v.product_type === "PCV" || v.product_type === "GCV") && (
                    <tr className="border-b border-[#F1F5F9] text-[11.5px]" data-testid="calc-rating-basis-row">
                      <td className="px-2 py-1 text-[#1E3A8A]">{v.product_type} rating basis</td>
                      {cols.map((n) => { const rb = qOf(n)?.applied?.rating_basis as Record<string, unknown> | undefined; return (
                        <td key={n} className="border-l border-[#E2E8F0] px-2 py-1 text-center text-[#334155]" data-testid={`calc-rating-basis-${slug(n)}`}>
                          {rb ? <><span className={rb.zone === "REVIEW_REQUIRED" ? "font-bold text-[#B91C1C]" : ""}>Zone <b>{String(rb.zone)}</b></span> · {String(rb.age_slab ?? "—")}{rb.passengers != null ? ` · ${String(rb.passengers)} pax (${String(rb.passenger_slab ?? "—")})` : ""} · OD <b>{rb.od_rate != null ? `${Number(rb.od_rate).toFixed(3)}%` : "—"}</b> · Basic OD ₹{inr(Number(rb.base_od ?? 0))}{Number(rb.loading ?? 0) > 0 ? ` · loading ₹${inr(Number(rb.loading))}` : ""}<div className="text-[10.5px] text-[#64748B]">{String(rb.zone_rule ?? "")}</div></> : "—"}
                        </td>); })}
                    </tr>
                  )}
                  {isGCV && !gvw3w && (
                    <tr className="border-b border-[#F1F5F9] text-[11.5px]" data-testid="calc-gcv-rule-row">
                      <td className="px-2 py-1 text-[#1E3A8A]">Insurer GCV rule (actual GVW){v.gvw_actual ? ` — ${inr(v.gvw_actual)} kg` : ""}</td>
                      {cols.map((n) => { const g = qOf(n)?.applied?.gcv_rule as GcvRuleInfo | undefined; return (
                        <td key={n} data-testid={`calc-gcv-rule-${slug(n)}`} data-status={g?.status} className={cn("border-l border-[#E2E8F0] px-2 py-1 text-center",
                          g?.status === "matched" ? "text-[#166534]" : g?.status === "ambiguous" ? "font-semibold text-[#B91C1C]" : "text-[#B45309]")}>
                          {!g ? "—" : g.status === "matched" ? <><b>{g.band}</b>{g.source_percent ? <div className="text-[10.5px] text-[#475569]">Sheet: {g.source_percent} (not applied)</div> : null}{g.remarks ? <div className="text-[10.5px] text-[#475569]">Remarks: {g.remarks}</div> : null}</>
                            : <>{g.message}{g.bands?.length ? <div className="text-[10.5px]">{g.bands.join(" | ")}</div> : null}</>}
                        </td>); })}
                    </tr>
                  )}
                  <tr className="border-b border-[#F1F5F9] text-[12px]" data-testid="calc-portal-check-row">
                    <td className="px-2 py-1 text-[#1E3A8A]">Portal Final Premium (₹) — match check</td>
                    {cols.map((n) => {
                      const q = qOf(n);
                      const typed = inp(n).portal_final_premium;
                      const diff = q && q.status === "ok" && typed != null && typed > 0 ? Math.round(q.breakdown.final_premium - typed) : null;
                      const ok = diff != null && Math.abs(diff) <= 1;
                      return (
                        <td key={n} className="border-l border-[#E2E8F0] px-2 py-1">
                          <div className="flex items-center justify-center gap-2">
                            <Input data-testid={`calc-portal-final-${slug(n)}`} type="number" min={0} placeholder="from portal" className="h-7 w-28 text-center"
                              value={typed ?? ""} onChange={(e) => { const x = num(e.target.value); setIn(n, { portal_final_premium: x != null && x >= 0 ? x : null }); }} />
                            {diff != null && (ok
                              ? <span data-testid={`calc-portal-match-${slug(n)}`} className="inline-flex items-center gap-1 rounded-full bg-[#DCFCE7] px-2 py-0.5 text-[11px] font-semibold text-[#15803D] transition-opacity duration-200"><Check className="size-3.5" strokeWidth={3} /> Matches portal</span>
                              : <span data-testid={`calc-portal-mismatch-${slug(n)}`} className="inline-flex items-center gap-1 rounded-full bg-[#FEE2E2] px-2 py-0.5 text-[11px] font-semibold text-[#B91C1C] transition-opacity duration-200"><X className="size-3.5" strokeWidth={3} /> {diff > 0 ? "₹" + inr(diff) + " higher" : "₹" + inr(-diff) + " lower"} than portal</span>)}
                            {typed != null && typed > 0 && q && q.status !== "ok" && <span data-testid={`calc-portal-pending-${slug(n)}`} className="text-[11px] text-[#64748B]">complete the quote to compare</span>}
                          </div>
                          {diff != null && !ok && q && (
                            <ul data-testid={`calc-portal-hints-${slug(n)}`} className="mx-auto mt-1 max-w-[280px] space-y-0.5 text-left text-[10.5px] leading-snug text-[#7F1D1D]">
                              {mismatchHints(q, diff, v.product_type).map((h, k) => <li key={k} data-testid={`calc-portal-hint-${slug(n)}-${k}`} className="flex gap-1"><span className="shrink-0 whitespace-nowrap font-semibold text-[#B91C1C]">{k === 0 ? "Most likely:" : "Or:"}</span>
                                <span>{h.text}{h.applyPct != null && (
                                  <button type="button" data-testid={`calc-portal-apply-od-${slug(n)}`} title={h.applyPct > 95 ? "OD discount is capped at 95%" : `Set ${n}'s OD discount to ${h.applyPct}%`} disabled={h.applyPct > 95}
                                    onClick={() => { setIn(n, { od_discount_percent: h.applyPct! }); toast.success(`${n}: OD discount set to ${h.applyPct}% — recalculating`); }}
                                    className="ml-1 inline-flex items-center rounded-full bg-[#166534] px-2 py-0.5 text-[10px] font-semibold text-white transition-[background-color,transform] duration-150 hover:bg-[#15803D] active:scale-95 disabled:cursor-not-allowed disabled:bg-[#94A3B8]">Apply {h.applyPct}%</button>)}</span></li>)}
                            </ul>
                          )}
                        </td>
                      );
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
              {quotes.filter((q) => q.grid_rule).map((q) => (
                <p key={`g-${q.insurer}`} data-testid={`calc-grid-rule-${slug(q.insurer)}`} className={cn("mt-1 text-[11px]", q.grid_rule!.startsWith("Declined") ? "text-[#DC2626]" : "text-[#0F766E]")}><b>{q.insurer}:</b> {q.grid_rule}</p>
              ))}
              {quotes.filter((q) => q.reasons.length).map((q) => (
                <p key={q.insurer} data-testid={`calc-reasons-${slug(q.insurer)}`} className={cn("mt-1 text-[11px]", q.status === "ok" ? "text-[#64748B]" : "text-[#DC2626]")}><b>{q.insurer}:</b> {q.reasons.join(" · ")}</p>
              ))}

              {/* Add-on Coverage Availability — mandatory, immediately below Final Premium */}
              <div className="mt-2 rounded-lg border-2 border-[#E879F9] p-2" data-testid="calc-addon-availability">
                <div className="mb-1 flex items-center">
                  <p className="text-[14px] font-semibold text-[#1E3A8A]">Add-on Coverage Availability <span className="font-normal text-[#2563EB]">(Yes / No)</span></p>
                </div>
                <table className="w-full border-collapse text-[12px]">
                  <thead><tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]"><th className="w-60 px-2 py-1 text-left font-semibold text-[#0F172A]">Add-on Cover</th>{cols.map((n) => <th key={n} className="min-w-36 border-l border-[#E2E8F0] px-2 py-1"><InsurerHead name={n} has={hasLogo(n)} compact /></th>)}</tr></thead>
                  <tbody>
                    {covers.map((c) => (
                      <tr key={c} className="border-b border-[#F8FAFC]">
                        <td className="px-2 py-[3px] text-[#1E293B]">{c}</td>
                        {cols.map((n) => {
                          const i = inp(n);
                          const a = i.addon_availability[c] ?? qOf(n)?.availability[c] ?? "unknown";  // the user's own click wins immediately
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
                                      // entering a premium marks the cover Yes (available) automatically
                                      const avail = val !== null && val > 0 ? { ...i.addon_availability, [c]: "available" as Availability } : i.addon_availability;
                                      setIn(n, { addon_premiums: prem, selected_addons: Object.keys(prem), addon_availability: avail });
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
              {hasOD && <AddonPricingSection cols={cols} inp={inp} setIn={setIn} qOf={qOf} covers={covers} idv={v.idv} setIdv={(x) => { setIdvManual(true); set("idv", x); }} quoteId={savedId}
                cond={{ product_type: v.product_type, product_code: v.product_code ?? null, make: v.make ?? null, model: v.model ?? null, fuel: v.fuel ?? null, age_band: ageBand(v.manufacture_year, v.registration_date), zone: zoneShown === "—" ? null : zoneShown, rto_code: v.rto_code ?? null }}
                head={(n) => <InsurerHead name={n} has={hasLogo(n)} />}
                addInsurer={(n) => { if (restrictedFor(n) || !isEligible(n)) return null; const x = newInputs(n); setIns((p) => (p.some((i) => i.insurer === n) ? p : [...p, x])); return x; }} />}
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
