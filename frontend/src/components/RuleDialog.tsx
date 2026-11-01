import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Save, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SimpleSelect } from "@/components/SimpleSelect";
import { ComboBox, MultiSelect } from "@/components/MultiSelect";
import { RecalcDialog, ScopeBox } from "@/components/RecalcDialog";
import { apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import { useAgentGroups, useAgentOptions, useBrokers } from "@/lib/auth";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { COVER_OPTS, COVER_TYPES, NCB_OPTS, showsFor } from "@/lib/ruleShows";
import type { CommissionMasters, CommissionRule, CommissionRuleIn, CompanyZone, CompanyZoneIn, DeclinedRto, RangePolicies, RuleKind, VehicleModelIn } from "@/lib/types";
import { productLabel } from "@/lib/productNames";
import { activeProducts } from "@/lib/productNames";

export function useCommissionMasters() {
  return useQuery({ queryKey: ["commission-masters"], queryFn: () => apiGet<CommissionMasters>("/commission/masters"), staleTime: Infinity });
}

export function useCompanyZones() {
  return useQuery({ queryKey: ["company-zones"], queryFn: () => apiGet<CompanyZone[]>("/commission/zones") });
}

export function pctSummary(r: CommissionRuleIn): string {
  const parts: string[] = [];
  if (r.od_percent != null) parts.push(`OD ${r.od_percent}%`);
  if (r.tp_percent != null) parts.push(`TP ${r.tp_percent}%`);
  if (r.net_percent != null) parts.push(`Net ${r.net_percent}%`);
  if (r.odtp_percent != null) parts.push(`OD+TP ${r.odtp_percent}%`);
  if (r.flat_amount != null) parts.push(`₹${r.flat_amount} flat`);
  return parts.join(" · ") || "—";
}

const BLANK = (kind: RuleKind): CommissionRuleIn => ({
  kind, name: "", active: true, insurer: null, broker_ids: [], agent_group: null, agent_id: null, products: [], rtos: [], ncb: "any", cover: "any",
  vehicle_ages: [], fuel_types: [], tw_segments: [], business_types: [], gvw_min: null, gvw_max: null, cc_min: null, cc_max: null, seating_min: null, seating_max: null, makes: [], model: null,
  valid_from: null, valid_to: null, od_percent: null, tp_percent: null, net_percent: null, odtp_percent: null, flat_amount: null,
  terms: null, terms_all_agents: false,
});

// which extra conditions each product type uses — shared with the AI grid check screen

type NumKey = "gvw_min" | "gvw_max" | "cc_min" | "cc_max" | "seating_min" | "seating_max" | "od_percent" | "tp_percent" | "net_percent" | "odtp_percent" | "flat_amount";

function NumInput({ label, value, onChange, testId, suffix, required }: { label: string; value: number | null; onChange: (v: number | null) => void; testId: string; suffix?: string; required?: boolean }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}{required && <> <Req /></>}</Label>
      <div className="relative">
        <Input type="number" step="any" min="0" data-testid={testId} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} className={cn("font-mono", suffix && "pr-7")} />
        {suffix && <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">{suffix}</span>}
      </div>
    </div>
  );
}

function ChipGroup({ label, options, value, onChange, testId }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void; testId: string }) {
  return (
    <div className="space-y-1.5 sm:col-span-3">
      <Label className="text-xs">{label}</Label>
      <div className="flex flex-wrap gap-1.5" data-testid={testId}>
        <button type="button" data-testid={`${testId}-all`} onClick={() => onChange([])}
          className={cn("rounded-full border px-2.5 py-1 text-xs font-medium transition-[background-color,border-color,color] duration-150",
            value.length === 0 ? "border-primary bg-primary text-white" : "border-border text-muted-foreground hover:border-sky-500/40 hover:text-foreground")}>
          All
        </button>
        {options.map((o) => (
          <button key={o} type="button" data-testid={`${testId}-${o.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
            onClick={() => {
              const next = value.includes(o) ? value.filter((x) => x !== o) : [...value, o];
              onChange(options.every((x) => next.includes(x)) ? [] : next); // every option picked = All
            }}
            className={cn("rounded-full border px-2.5 py-1 text-xs transition-[background-color,border-color,color] duration-150",
              value.includes(o) ? "border-primary bg-primary text-white" : "border-border text-muted-foreground hover:border-sky-500/40 hover:text-foreground")}>
            {o}
          </button>
        ))}
      </div>
    </div>
  );
}

const firstWord = (v: string | null | undefined) => (v ?? "").trim().split(/\s+/)[0].toLowerCase();

/** RTO codes in the Declined RTOs master for this company + product (pure RTO entries) — always read live from the master. */
function useDeclinedCodes(insurer: string | null, ptype: string, products: string[]): string[] {
  const list = useQuery({ queryKey: ["declined-rtos"], queryFn: () => apiGet<DeclinedRto[]>("/commission/declined-rtos"), enabled: !!insurer });
  return useMemo(() => {
    if (!insurer) return [];
    const codes = (list.data ?? [])
      .filter((d) => firstWord(d.insurer) === firstWord(insurer) && d.rtos.length > 0 && !d.makes.length && !d.models.length
        && d.cc_min == null && d.cc_max == null && d.gvw_min == null && d.gvw_max == null)
      .filter((d) => !d.product_type || !ptype || (d.product_type === ptype && (!d.products.length || !products.length || d.products.some((x) => products.includes(x)))))
      .flatMap((d) => d.rtos.map((c) => c.toUpperCase()));
    return [...new Set(codes)].sort();
  }, [list.data, insurer, ptype, products]);
}

function RtoPicker({ value, onChange, insurer, ptype, products }: { value: string[]; onChange: (v: string[]) => void; insurer: string | null; ptype: string; products: string[] }) {
  const qc = useQueryClient();
  const masters = useCommissionMasters();
  const companyZones = useCompanyZones();
  const declined = useDeclinedCodes(insurer, ptype, products);
  const states = masters.data?.rto_states ?? [];
  const [stateCode, setStateCode] = useState(value[0]?.slice(0, 2) ?? "TN");
  const [zoneName, setZoneName] = useState("");
  const st = states.find((s) => s.code === stateCode);
  const inState = (rtos: string[]) => rtos.some((c) => c.startsWith(stateCode));
  // quick zones only for the state being viewed; the company's own zones come first
  // a hand-made zone called "Declined RTOs" is replaced by the live list from the Declined RTOs master
  const isDeclinedZone = (name: string) => /^declined( rtos?)?$/i.test(name.trim());
  const ownZones = (companyZones.data ?? []).filter((z) => (!z.insurer || z.insurer === insurer) && inState(z.rtos) && !isDeclinedZone(z.name));
  const stdZones = (masters.data?.rto_zones ?? []).filter((z) => inState(z.rtos));
  // a whole-state code (e.g. TN) and individual codes / zones of that state are mutually exclusive
  const toggle = (code: string) => {
    if (value.includes(code)) return onChange(value.filter((c) => c !== code));
    const next = code.length === 2 ? value.filter((c) => !c.startsWith(code)) : value.filter((c) => c !== code.slice(0, 2));
    onChange([...next, code].sort());
  };
  const zoneOn = (rtos: string[]) => rtos.every((c) => value.includes(c)) && !value.some((c) => c.length === 2 && rtos.some((x) => x.startsWith(c)));
  const toggleZone = (rtos: string[]) =>
    onChange(zoneOn(rtos) ? value.filter((c) => !rtos.includes(c)) : [...new Set([...value.filter((c) => c.length !== 2 || !rtos.some((x) => x.startsWith(c))), ...rtos])].sort());
  // Declined RTOs are EXCLUDED from the rule: "Whole TN" becomes every TN code except the declined ones (and back again)
  const declinedStates = [...new Set(declined.map((c) => c.slice(0, 2)))];
  const allOf = (code: string) => states.find((x) => x.code === code)?.rtos ?? [];
  const isMinusDeclined = (code: string) => {
    const keep = allOf(code).filter((c) => !declined.includes(c));
    return keep.length > 0 && keep.every((c) => value.includes(c)) && !value.some((c) => declined.includes(c) && c.startsWith(code));
  };
  const declinedOut = declinedStates.some(isMinusDeclined);
  const excludeDeclined = () => {
    if (declinedOut) {  // undo: back to the whole state
      const back = declinedStates.filter(isMinusDeclined);
      return onChange([...new Set([...value.filter((c) => !back.some((b) => c.startsWith(b))), ...back])].sort());
    }
    const whole = declinedStates.filter((code) => value.includes(code));
    if (!whole.length && !value.some((c) => declined.includes(c))) {
      return void toast.info(`Select Whole ${states.find((x) => x.code === declinedStates[0])?.name ?? declinedStates[0]} first — declined RTOs are then left out of it`);
    }
    const expanded = whole.flatMap((code) => allOf(code));
    onChange([...new Set([...value.filter((c) => !whole.includes(c)), ...expanded])].filter((c) => !declined.includes(c)).sort());
    if (!declinedStates.includes(stateCode)) setStateCode(declinedStates[0]);
  };
  const saveZone = useMutation({
    mutationFn: (body: CompanyZoneIn) => apiPost<CompanyZone>("/commission/zones", body),
    onSuccess: (z) => { qc.invalidateQueries({ queryKey: ["company-zones"] }); toast.success(`Zone "${z.name}" saved for ${z.insurer ?? "all companies"} (${z.rtos.length} RTOs)`); setZoneName(""); },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const delZone = useMutation({
    mutationFn: (id: string) => apiDelete(`/commission/zones/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["company-zones"] }); toast.success("Zone removed"); },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return (
    <div className="space-y-2 rounded-lg border border-border p-3" data-testid="rule-rto-picker">
      <div className="flex flex-wrap items-center gap-2">
        <Label className="text-xs">RTO wise (VAHAN codes)</Label>
        <SimpleSelect value={stateCode} onChange={setStateCode} placeholder="State" testId="rule-rto-state-select" className="min-w-52"
          options={states.map((s) => ({ value: s.code, label: `${s.code} · ${s.name}` }))} />
        {st && (
          <Button type="button" size="sm" variant={value.includes(st.code) ? "default" : "outline"} onClick={() => toggle(st.code)} data-testid="rule-rto-whole-state">
            Whole {st.name}
          </Button>
        )}
        <span className="text-xs text-muted-foreground">{value.length ? `${value.length} selected` : "None selected = all RTOs"}</span>
      </div>
      {(ownZones.length > 0 || stdZones.length > 0 || declined.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="rule-rto-zones">
          <span className="text-[11px] text-muted-foreground">Quick zones:</span>
          {declined.length > 0 && (
            <Button type="button" size="sm" variant={declinedOut ? "default" : "outline"} className={cn("border-red-400/60", declinedOut && "bg-red-600 hover:bg-red-700")} data-testid="rule-rto-zone-declined"
              title={`Excluded from this rule: ${declined.join(", ")}`} onClick={excludeDeclined}>
              {declinedOut ? "Declined RTOs excluded" : "Exclude declined RTOs"} <span className="font-mono text-[10px] opacity-70">({declined.length})</span>
            </Button>
          )}
          {ownZones.map((z) => (
            <span key={z.id} className="inline-flex items-center">
              <Button type="button" size="sm" variant={zoneOn(z.rtos) ? "default" : "outline"} className="rounded-r-none border-teal-500/50" data-testid={`rule-company-zone-${slug(z.name)}`} onClick={() => toggleZone(z.rtos)}
                title={z.rtos.join(", ")}>
                {z.name} <span className="font-mono text-[10px] opacity-70">({z.rtos.length})</span>
              </Button>
              <Button type="button" size="sm" variant="outline" className="rounded-l-none border-l-0 border-teal-500/50 px-1.5" aria-label={`Delete zone ${z.name}`} data-testid={`rule-company-zone-delete-${slug(z.name)}`}
                onClick={() => window.confirm(`Delete ${insurer} zone "${z.name}"? Rules already saved keep their RTOs.`) && delZone.mutate(z.id)}>
                <X className="size-3" />
              </Button>
            </span>
          ))}
          {stdZones.map((z) => (
            <Button key={z.name} type="button" size="sm" variant={zoneOn(z.rtos) ? "default" : "outline"} data-testid={`rule-rto-zone-${z.name.split(" ")[0].toLowerCase()}`} onClick={() => toggleZone(z.rtos)}>
              {z.name} <span className="font-mono text-[10px] opacity-70">({z.rtos.length})</span>
            </Button>
          ))}
        </div>
      )}
      {st && (
        <div className="grid max-h-28 grid-cols-6 gap-1 overflow-y-auto sm:grid-cols-10">
          {st.rtos.map((c) => (
            <button key={c} type="button" onClick={() => toggle(c)} data-testid={`rule-rto-${c.toLowerCase()}`}
              className={cn("rounded border px-1 py-0.5 font-mono text-[11px] transition-colors duration-150",
                value.includes(c) ? "border-primary bg-primary text-white" : declined.includes(c) ? "border-red-400/70 bg-red-500/10 text-red-600 line-through" : "border-border text-muted-foreground hover:text-foreground")}
              title={declined.includes(c) ? "Declined RTO — no commission for this company / product" : undefined}>
              {c}
            </button>
          ))}
        </div>
      )}
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1" data-testid="rule-rto-selected">
          {value.map((c) => (
            <span key={c} className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 font-mono text-[11px] text-sky-200">
              {c}
              <button type="button" aria-label={`Remove ${c}`} onClick={() => toggle(c)}><X className="size-3" /></button>
            </span>
          ))}
        </div>
      )}
      {value.length > 0 && (
        insurer ? (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2" data-testid="rule-zone-save">
            <span className="text-[11px] text-muted-foreground">Save these {value.length} RTOs as a {insurer} zone:</span>
            <Input data-testid="rule-zone-name-input" value={zoneName} onChange={(e) => setZoneName(e.target.value)} placeholder="Zone name, e.g. Chennai" className="h-8 w-44 text-xs" />
            <Button type="button" size="sm" variant="secondary" data-testid="rule-zone-save-button" disabled={!zoneName.trim() || saveZone.isPending}
              onClick={() => saveZone.mutate({ insurer, name: zoneName.trim(), rtos: value })}>
              <Save className="size-3.5" /> Save zone
            </Button>
          </div>
        ) : <p className="text-[11px] text-muted-foreground">Pick an insurance company to save these RTOs as that company's zone.</p>
      )}
    </div>
  );
}

export function RuleDialog({ kind, editing, preset, keepProducts, onClose, onSaved }: {
  kind: RuleKind; editing: CommissionRule | null; preset?: Partial<CommissionRuleIn>; keepProducts?: boolean; onClose: () => void; onSaved: (r: CommissionRule) => void;
}) {
  const qc = useQueryClient();
  const masters = useCommissionMasters();
  const brokers = useBrokers();
  const groups = useAgentGroups();
  const agents = useAgentOptions(kind === "payable");
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10); // IST
  const typesInit = masters.data?.product_types ?? {};
  const initial: CommissionRuleIn = editing
    ? { ...editing, makes: editing.makes ?? [], business_types: editing.business_types ?? [], valid_from: editing.valid_from ?? null, apply_to_past: false }
    : { ...BLANK(kind), ...preset, valid_from: null };
  const typeOfProducts = (products: string[]) => Object.keys(typesInit).find((t) => products.length > 0 && products.every((p) => typesInit[t].includes(p))) ?? "";
  const initType = typeOfProducts(initial.products);
  // PCV: product must be chosen — never default to every PCV product on a new rule
  if (!editing && !keepProducts && initType === "PCV" && initial.products.length === typesInit.PCV.length) initial.products = [];
  const [r, setR] = useState<CommissionRuleIn>(initial);
  const [ptype, setPtype] = useState(initType);
  // Insurer / product type start blank on a new rule; "All insurers" / "All products" are explicit choices the admin can pick
  const ALL_PICK = "*all*";
  const [insurerChosen, setInsurerChosen] = useState(!!editing || !!preset?.insurer);
  const [ptypeChosen, setPtypeChosen] = useState(!!editing || !!initType);
  const [coverChosen, setCoverChosen] = useState(!!editing);
  const rules = useQuery({ queryKey: ["commission-rules"], queryFn: () => apiGet<CommissionRule[]>("/commission/rules") });
  const set = <K extends keyof CommissionRuleIn>(k: K, v: CommissionRuleIn[K]) => setR((x) => ({ ...x, [k]: v }));
  const num = (k: NumKey) => ({ value: r[k], onChange: (v: number | null) => set(k, v) });

  const types = masters.data?.product_types ?? {};
  const show = showsFor(ptype);
  const ALL_OF_TYPE = "*all-of-type*";
  const subValue = !ptype || !r.products.length ? "" : r.products.length === 1 && types[ptype]?.length > 1 ? r.products[0]
    : types[ptype]?.length && types[ptype].every((x) => r.products.includes(x)) ? ALL_OF_TYPE : "";
  const insurerOptions = [...new Set([...(masters.data?.insurers ?? []), ...(r.insurer ? [r.insurer] : [])])];
  const makeOptions = [...new Set([...(ptype ? masters.data?.makes[ptype] ?? [] : []), ...r.makes])];
  const modelOptions = [...new Set(r.makes.flatMap((m) => masters.data?.models[m] ?? []))].sort();
  const fuelOptions = masters.data?.fuel_by_type[ptype] ?? masters.data?.fuel_types ?? [];
  const pcvMissing = ptype === "PCV" && r.products.length === 0;
  const gvwMissing = ptype === "GCV" && r.gvw_min == null && r.gvw_max == null;
  // mandatory fields — Save stays off until every one is filled
  const month = today.slice(0, 7);
  const productMissing = !!ptype && r.products.length === 0;  // "All products" (no type) needs no product
  const pctMissing = [r.od_percent, r.tp_percent, r.net_percent].every((v) => v == null);  // OD / TP / Net — at least one
  const coverMissing = COVER_TYPES.includes(ptype) && !coverChosen;  // Package / SATP must be picked ("Both" is a valid pick)
  const dateMissing = !r.valid_from;
  const dateOutside = !!r.valid_from && r.valid_from.slice(0, 7) !== month;
  const missing = {
    name: !r.name.trim(), insurer: !insurerChosen, ptype: !ptypeChosen, product: productMissing, pct: pctMissing, cover: coverMissing, date: dateMissing || dateOutside,
  };
  const blockers = [
    missing.insurer && "Insurance company", missing.ptype && "Product type", productMissing && (ptype === "PCV" ? "PCV product" : "Product"),
    missing.name && "Rule name", pctMissing && "Commission % (OD, TP or Net)", coverMissing && "Package / SATP",
    dateMissing && "Revised rate applicable from", dateOutside && "Rate effective date must be within the current month", gvwMissing && "GVW slab",
  ].filter(Boolean) as string[];
  const [tried, setTried] = useState(false);
  const [confirmNext, setConfirmNext] = useState<boolean | null>(null); // final-check step before saving (true = Save & add next)
  const bad = (k: keyof typeof missing) => missing[k] && "border-red-500/80 ring-1 ring-red-500/40";
  // auto-suggested rule name from the chosen conditions
  const zoneNames = (useCompanyZones().data ?? []).filter((z) => !z.insurer || z.insurer === r.insurer).concat((masters.data?.rto_zones ?? []).map((z) => ({ ...z, id: z.name, insurer: "", created_at: "" })));
  const rtoText = (() => {
    let rest = [...r.rtos];
    const parts: string[] = [];
    for (const z of zoneNames) if (z.rtos.length && z.rtos.every((c) => rest.includes(c))) { parts.push(z.name.replace(/ RTOs$/, "")); rest = rest.filter((c) => !z.rtos.includes(c)); }
    return [...parts, ...rest.slice(0, 4), ...(rest.length > 4 ? ["…"] : [])].join(", ");
  })();
  const suggestion = [
    (r.insurer ?? "All companies").split(" /")[0], ptype || "All products",
    ptype && r.products.length && r.products.length < (types[ptype]?.length ?? 0) ? r.products.filter((x) => x !== ptype).join(", ") : "",
    r.cover !== "any" && COVER_TYPES.includes(ptype) ? r.cover.toUpperCase() : "",
    r.gvw_min != null || r.gvw_max != null ? `GVW ${r.gvw_min ?? 0}-${r.gvw_max ?? "∞"}` : "",
    r.makes.join(", "), r.fuel_types.join("/"), rtoText,
  ].filter(Boolean).join(" · ");
  const usedNames = [...new Set((rules.data ?? []).filter((x) => x.kind === kind).map((x) => x.name))].sort();
  const addModel = useMutation({
    mutationFn: (body: VehicleModelIn) => apiPost("/commission/models", body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["commission-masters"] }),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const changeType = (t: string) => {
    setPtype(t);
    setR((x) => ({
      ...x,
      products: t && (types[t] ?? []).length === 1 ? [...types[t]] : [],  // several products → admin picks (or picks "All")
      makes: [], model: null, cc_min: null, cc_max: null, seating_min: null, seating_max: null, gvw_min: null, gvw_max: null,
      fuel_types: [],
      tw_segments: [],
      ...(showsFor(t).age === false ? { vehicle_ages: [] } : {}),
      ...(showsFor(t).rto === false ? { rtos: [] } : {}),
    }));
  };

  const [added, setAdded] = useState(0);
  const [rangeRule, setRangeRule] = useState<CommissionRule | null>(null);
  const save = useMutation({
    mutationFn: (_next: boolean) => {
      const body = { ...r, cover: COVER_TYPES.includes(ptype) ? r.cover : ("any" as const) };  // cover filter only for PCV / GCV / Misc D
      return editing ? apiPut<CommissionRule>(`/commission/rules/${editing.id}`, body) : apiPost<CommissionRule>("/commission/rules", body);
    },
    onSuccess: (saved, next) => {
      qc.invalidateQueries({ queryKey: ["commission-rules"] });
      qc.invalidateQueries({ queryKey: ["policies"] });
      qc.invalidateQueries({ queryKey: ["commission"] });
      const past = !!saved.valid_from && saved.valid_from < today;
      toast.success(`Rule "${saved.name}" ${editing ? "updated" : "saved"} — ${pctSummary(saved)} · applies to new policies${saved.valid_from ? ` from ${saved.valid_from}` : ""}${saved.valid_to ? ` to ${saved.valid_to}` : ""}; saved commission of existing policies is unchanged`);
      onSaved(saved);
      if (past && !next) setRangeRule(saved); // offer an explicit, admin-only recalculation of the range — never automatic
      else if (next) {
        // keep the conditions, clear name + values so the next slab can be keyed straight away
        setAdded((n) => n + 1);
        setR((x) => ({ ...x, name: "", od_percent: null, tp_percent: null, net_percent: null, odtp_percent: null, flat_amount: null, terms: null, terms_all_agents: false }));
      } else onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const isPayable = kind === "payable";
  const productText = !ptype ? "All products" : types[ptype]?.every((x) => r.products.includes(x)) ? `All ${ptype}` : productLabel(r.products.join(", "));
  const scopeText = [
    r.broker_ids.length ? `Brokers: ${r.broker_ids.map((id) => brokers.data?.find((b) => b.id === id)?.name ?? id).join(", ")}` : "All brokers",
    isPayable && (r.agent_id ? `Partner ${agents.data?.find((a) => a.id === r.agent_id)?.username.toUpperCase() ?? r.agent_id}` : r.agent_group ? `Group ${r.agent_group}` : "All partners"),
  ].filter(Boolean).join(" · ");
  const condText = [
    r.ncb !== "any" && (r.ncb === "with" ? "With NCB" : "Without NCB"), r.gvw_min != null || r.gvw_max != null ? `GVW ${r.gvw_min ?? 0}-${r.gvw_max ?? "∞"}` : "",
    r.vehicle_ages.length ? `Age ${r.vehicle_ages.join(", ")}` : "", r.business_types?.length ? r.business_types.join("/") : "",
    r.fuel_types.length ? r.fuel_types.join("/") : "", r.rtos.length ? `RTO ${rtoText}` : "", r.makes.join(", "), r.model ?? "",
  ].filter(Boolean).join(" · ");
  const summaryLine = `${r.name} — ${r.insurer ?? "All insurers"} · ${productText} · ${scopeText}${condText ? ` · ${condText}` : ""} · ${pctSummary(r)} · from ${r.valid_from}${r.valid_to ? ` to ${r.valid_to}` : ""}`;
  if (rangeRule) return <RangeRecalcPrompt rule={rangeRule} onClose={onClose} />;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="rule-dialog" className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="font-heading">{editing ? "Edit" : "New"} {isPayable ? "payable rule (to partners)" : "receivable rule (from broker)"}</DialogTitle>
          <DialogDescription>
            Leave a condition empty to apply to all. The rule matching the most conditions wins.{isPayable && " Payable can never exceed the matching receivable."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1 sm:col-span-2">
            <Label className="text-xs">Rule name <Req /> — pick the suggestion, an earlier name, or type a new one</Label>
            <div className={cn("rounded-md", tried && bad("name"))}><ComboBox value={r.name} onChange={(v) => set("name", v)} options={usedNames} suggestion={suggestion} placeholder="Select rule name" testId="rule-name-input" addLabel="Use new name" /></div>
          </div>
          <label className="flex items-end gap-2 pb-2 text-sm">
            <Checkbox data-testid="rule-active-checkbox" checked={r.active} onCheckedChange={(v) => set("active", !!v)} /> Active
          </label>

          <div className="space-y-1">
            <Label className="text-xs">1. Insurance company <Req /></Label>
            <SimpleSelect value={insurerChosen ? r.insurer ?? ALL_PICK : ""} onChange={(v) => { setInsurerChosen(!!v); set("insurer", v && v !== ALL_PICK ? v : null); }}
              placeholder="Select insurer" testId="rule-insurer-select" className={cn("w-full", tried && bad("insurer"))}
              options={[{ value: ALL_PICK, label: "All insurers" }, ...insurerOptions.map((i) => ({ value: i, label: i }))]} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">2. Brokers — none = all</Label>
            <MultiSelect value={r.broker_ids.map((id) => brokers.data?.find((b) => b.id === id)?.name ?? id)}
              onChange={(v) => set("broker_ids", v.map((n) => brokers.data?.find((b) => b.name === n)?.id ?? n))}
              options={(brokers.data ?? []).map((b) => b.name)} placeholder="All brokers" testId="rule-broker-select" />
          </div>
          {isPayable ? (
            <div className="space-y-1">
              <Label className="text-xs">Partner group / partner</Label>
              <div className="flex gap-1.5">
                <SimpleSelect value={r.agent_group ?? ""} onChange={(v) => set("agent_group", v || null)} allLabel="All groups" placeholder="Group" testId="rule-group-select" className="w-full min-w-0"
                  options={(groups.data ?? []).map((g) => ({ value: g.name, label: `Group ${g.name}` }))} />
                <SimpleSelect value={r.agent_id ?? ""} onChange={(v) => set("agent_id", v || null)} allLabel="All partners" placeholder="Partner" testId="rule-agent-select" className="w-full min-w-0" searchable
                  options={(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.full_name} · ${a.username.toUpperCase()}` }))} />
              </div>
            </div>
          ) : <div />}

          <div className="space-y-1">
            <Label className="text-xs">3. Product type <Req /></Label>
            <SimpleSelect value={ptypeChosen ? ptype || ALL_PICK : ""} onChange={(v) => { setPtypeChosen(!!v); changeType(v === ALL_PICK ? "" : v); }}
              placeholder="Select product type" testId="rule-product-type-select" className={cn("w-full", tried && bad("ptype"))}
              options={[{ value: ALL_PICK, label: "All products" }, ...Object.keys(types).map((t) => ({ value: t, label: t }))]} />
          </div>
          {ptype && types[ptype].length > 1 ? (
            <div className="space-y-1">
              <Label className="text-xs">Product <Req /></Label>
              {ptype === "PCV" ? (
                <MultiSelect value={r.products} onChange={(v) => set("products", v)} options={activeProducts(types[ptype], r.products)} placeholder="Select PCV product(s)" testId="rule-product-select"
                  className={cn(pcvMissing && "border-amber-400/70", tried && bad("product"))} />
              ) : (
                <SimpleSelect value={subValue} onChange={(v) => set("products", v === ALL_OF_TYPE ? [...types[ptype]] : v ? [v] : [])} placeholder="Select product" testId="rule-product-select"
                  className={cn("w-full", tried && bad("product"))} options={[{ value: ALL_OF_TYPE, label: `All ${ptype}` }, ...activeProducts(types[ptype], r.products).map((p) => ({ value: p, label: p }))]} />
              )}
            </div>
          ) : ptype ? (
            <div className="space-y-1">
              <Label className="text-xs">Product <Req /></Label>
              <Input disabled value={productLabel(r.products.join(", ")) || ptype} data-testid="rule-product-single" />
            </div>
          ) : (
            <div className="space-y-1">
              <Label className="text-xs">Product {!ptypeChosen && <Req />}</Label>
              <Input disabled value={ptypeChosen ? "All products" : ""} placeholder="Pick a product type first" data-testid="rule-product-single" />
            </div>
          )}
          {(
            <div className="space-y-1">
              <Label className="text-xs">NCB</Label>
              <SimpleSelect value={r.ncb} onChange={(v) => set("ncb", v === "with" || v === "without" ? v : "any")} placeholder="NCB" testId="rule-ncb-select" className="w-full"
                options={NCB_OPTS} />
            </div>
          )}
          {COVER_TYPES.includes(ptype) && (
            <div className="space-y-1">
              <Label className="text-xs">Package / SATP <Req /></Label>
              <SimpleSelect value={coverChosen ? r.cover : ""} onChange={(v) => { setCoverChosen(!!v); set("cover", v === "package" || v === "satp" ? v : "any"); }}
                placeholder="Select cover" testId="rule-cover-select" className={cn("w-full", tried && bad("cover"))}
                options={COVER_OPTS} />
            </div>
          )}

          {show.make && (
            <>
              <div className="space-y-1">
                <Label className="text-xs">Makes (pick one or more) — none = all</Label>
                <MultiSelect value={r.makes} onChange={(v) => setR((x) => ({ ...x, makes: v, model: v.length ? x.model : null }))} options={makeOptions} placeholder="All makes" testId="rule-make-select" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Model (optional)</Label>
                {r.makes.length ? (
                  <ComboBox value={r.model ?? ""} onChange={(v) => set("model", v || null)} options={modelOptions} placeholder="All models" testId="rule-model-input" addLabel="Add model"
                    onAdd={(m) => r.makes.length === 1 && addModel.mutate({ make: r.makes[0], model: m })} />
                ) : <Input data-testid="rule-model-input" disabled placeholder="Pick a make first" />}
              </div>
            </>
          )}
          {show.cc && (
            <div className="grid grid-cols-2 gap-1.5">
              <NumInput label="CC from" testId="rule-cc-min" {...num("cc_min")} />
              <NumInput label="CC to" testId="rule-cc-max" {...num("cc_max")} />
            </div>
          )}
          {show.seating && (
            <div className="grid grid-cols-2 gap-1.5">
              <NumInput label="Seating from" testId="rule-seating-min" {...num("seating_min")} />
              <NumInput label="Seating to" testId="rule-seating-max" {...num("seating_max")} />
            </div>
          )}
          {show.gvw && (
            <div className="grid grid-cols-2 gap-1.5">
              <NumInput label="GVW from (kg) *" testId="rule-gvw-min" {...num("gvw_min")} />
              <NumInput label="GVW to (kg) · capping *" testId="rule-gvw-max" {...num("gvw_max")} />
              {gvwMissing && <p className="col-span-2 text-[11px] text-amber-300" data-testid="rule-gvw-required">GVW is required for GCV rules.</p>}
            </div>
          )}
          <div className="space-y-1 sm:col-span-2" data-testid="rule-effective-from">
            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-1">
                <Label className="text-xs">{editing ? "Revised rate applicable from" : "Rate applicable from"} <Req /></Label>
                <Input type="date" data-testid="rule-valid-from" value={r.valid_from ?? ""} min={`${month}-01`} max={`${month}-${String(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()).padStart(2, "0")}`}
                  onChange={(e) => set("valid_from", e.target.value || null)} className={cn((tried || dateOutside) && bad("date"))} />
                {dateOutside && <p className="text-[11px] text-red-400" data-testid="rule-valid-from-error">Rate effective date must be within the current month</p>}
                {dateMissing && tried && <p className="text-[11px] text-red-400" data-testid="rule-valid-from-required">Select the date this rate applies from</p>}
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Applicable to (optional)</Label>
                <Input type="date" data-testid="rule-valid-to" value={r.valid_to ?? ""} min={r.valid_from ?? undefined} onChange={(e) => set("valid_to", e.target.value || null)} />
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground" data-testid="rule-date-help">
              {editing
                ? "Default: the revised rate applies to new policies from this date. Set a From–To range to revise ONLY that period — the old rate stays before and after it."
                : "Rates apply to new policies matched by risk start date, from the date you select (within the current month)."}{" "}
              <b className="text-foreground">Commission already saved on existing policies never changes</b> — an admin can recalculate selected policies explicitly.
            </p>
          </div>
          {show.age && (
            <ChipGroup label="Vehicle age (at risk start)" testId="rule-age" options={masters.data?.age_bands ?? []} value={r.vehicle_ages} onChange={(v) => set("vehicle_ages", v)} />
          )}
          <ChipGroup label="Business type" testId="rule-business-type"
            options={masters.data?.business_types ?? ["New", "Renewal", "Rollover", "Used"]}
            value={r.business_types ?? []} onChange={(v) => set("business_types", v)} />
          {show.fuel && (
            <ChipGroup label="Fuel type" testId="rule-fuel"
              options={fuelOptions}
              value={r.fuel_types} onChange={(v) => set("fuel_types", v)} />
          )}
          {show.segment && (
            <ChipGroup label="Two Wheeler segment (none = all segments)" testId="rule-tw-segment"
              options={masters.data?.tw_segments ?? ["Motorcycle", "Scooter", "Moped", "Moped/Motorcycle"]}
              value={r.tw_segments ?? []} onChange={(v) => set("tw_segments", v)} />
          )}
          {show.rto && <div className="sm:col-span-3"><RtoPicker value={r.rtos} onChange={(v) => set("rtos", v)} insurer={r.insurer} ptype={ptype} products={r.products} /></div>}
        </div>

        <div className={cn("rounded-lg border border-sky-500/30 bg-sky-500/5 p-3", tried && bad("pct"))} data-testid="rule-commission-section">
          <p className="label-caps mb-2 text-sky-300">Commission <Req /> — fill at least one of OD % / TP % / Net % (all are added together)</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <NumInput label="On OD premium" suffix="%" testId="rule-od-percent" required {...num("od_percent")} />
            <NumInput label="On TP premium" suffix="%" testId="rule-tp-percent" required {...num("tp_percent")} />
            <NumInput label="On Net premium" suffix="%" testId="rule-net-percent" required {...num("net_percent")} />
            <NumInput label="On OD + TP" suffix="%" testId="rule-odtp-percent" {...num("odtp_percent")} />
            <NumInput label="Flat amount" suffix="₹" testId="rule-flat-amount" {...num("flat_amount")} />
          </div>
        </div>

        {isPayable && (
          <div className="space-y-2 rounded-lg border border-border p-3" data-testid="rule-terms-section">
            <Label htmlFor="rule-terms" className="text-xs">Terms &amp; Conditions (shown on the partner rate card for this company, broker, product type and product only)</Label>
            <Textarea id="rule-terms" rows={3} maxLength={2000} value={r.terms ?? ""} onChange={(e) => set("terms", e.target.value || null)}
              placeholder="e.g. Valid only for policies with previous year's insurance copy" data-testid="rule-terms-input" />
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={!!r.terms_all_agents} onCheckedChange={(v) => set("terms_all_agents", v === true)} data-testid="rule-terms-all-agents-checkbox" />
              Apply this T&amp;C to all partners
              <span className="text-xs text-muted-foreground">(unticked = only the partner / group this rule is for)</span>
            </label>
          </div>
        )}

        {tried && blockers.length > 0 && (
          <div data-testid="rule-validation-summary" role="alert" className="rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-xs text-red-300">
            <p className="mb-1 font-semibold">Fill these before saving:</p>
            <ul className="list-disc pl-4">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          </div>
        )}
        {confirmNext !== null ? (
          <div data-testid="rule-confirm-panel" className="space-y-3 rounded-lg border border-sky-500/40 bg-sky-500/10 p-3 animate-rise">
            <p className="text-xs font-semibold text-sky-200">Final check — this {isPayable ? "payable" : "receivable"} rule will be saved as:</p>
            <p data-testid="rule-confirm-summary" className="font-mono text-[13px] leading-relaxed text-foreground">{summaryLine}</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setConfirmNext(null)} disabled={save.isPending} data-testid="rule-confirm-back">Back to edit</Button>
              <Button onClick={() => save.mutate(confirmNext, { onSettled: () => setConfirmNext(null) })} disabled={save.isPending || blockers.length > 0} data-testid="rule-confirm-save">
                {save.isPending ? "Saving…" : "Confirm & save"}
              </Button>
            </div>
          </div>
        ) : (
        <DialogFooter>
          <Button variant="outline" onClick={onClose} data-testid="rule-cancel-button">Cancel</Button>
          {blockers.length > 0 && <span data-testid="rule-required-hint" className="mr-auto self-center text-xs text-red-400">Required: {blockers.join(", ")}</span>}
          {added > 0 && <span data-testid="rule-added-count" className="mr-auto self-center text-xs text-teal-300">{added} rule{added > 1 ? "s" : ""} added in this session</span>}
          {!editing && (
            <span onClick={() => blockers.length > 0 && setTried(true)} data-testid="rule-save-next-wrap">
              <Button variant="secondary" onClick={() => setConfirmNext(true)} disabled={blockers.length > 0 || save.isPending} data-testid="rule-save-next-button">
                Save & add next
              </Button>
            </span>
          )}
          <span onClick={() => blockers.length > 0 && setTried(true)} data-testid="rule-save-wrap">
            <Button onClick={() => setConfirmNext(false)} disabled={blockers.length > 0 || save.isPending} data-testid="rule-save-button">{save.isPending ? "Saving…" : editing ? "Save rule" : "Save & close"}</Button>
          </span>
        </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Red "required" mark on mandatory rule fields. */
function Req() {
  return <span className="font-bold text-red-500" aria-label="required" title="Required">*</span>;
}

/** After a revision whose dates start in the past: existing policies of that range keep their saved commission unless the admin
 * explicitly reviews and recalculates them (preview + reason + audit). */
function RangeRecalcPrompt({ rule, onClose }: { rule: CommissionRule; onClose: () => void }) {
  const [recalc, setRecalc] = useState(false);
  const q = useQuery({ queryKey: ["range-policies", rule.id], queryFn: () => apiGet<RangePolicies>(`/commission/rules/${rule.id}/range-policies`) });
  const n = q.data?.count ?? 0;
  if (recalc && q.data) return <RecalcDialog policyIds={q.data.policy_ids} ruleId={rule.id} onClose={onClose} />;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="range-recalc-prompt" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-heading">Rate saved for {rule.valid_from} → {rule.valid_to ?? "onwards"}</DialogTitle>
          <DialogDescription>
            New policies in this range get the revised rate. {q.isLoading ? "Checking existing policies…" : `${n} existing polic${n === 1 ? "y" : "ies"} covered by this rule (same company, broker / partner, product and every other condition, risk start in this range) keep their saved commission.`}
            {" "}Only if the revision must also correct them, review the existing vs revised amounts and recalculate (admin, with a reason — every change is audited). Policies outside the range are never touched.
          </DialogDescription>
        </DialogHeader>
        {q.data?.scope && <ScopeBox scope={q.data.scope} testId="range-recalc-scope" />}
        {q.data && q.data.count === 0 && <p className="text-sm text-muted-foreground" data-testid="range-recalc-empty">No eligible policies found for the selected broker and commission grid.</p>}
        {!!q.data?.excluded && <p className="text-xs text-muted-foreground" data-testid="range-recalc-excluded">{q.data.excluded} other polic{q.data.excluded === 1 ? "y" : "ies"} in this date range are not covered by this rule (other broker, company, product…) and are left out.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} data-testid="range-recalc-skip">Keep existing policies unchanged</Button>
          <Button disabled={!n} onClick={() => setRecalc(true)} data-testid="range-recalc-review">Review & recalculate {n > 500 ? "first 500" : n}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
