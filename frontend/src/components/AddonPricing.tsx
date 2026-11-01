import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Calculator as CalcIcon, CheckCircle2, Clock, FileUp, Info, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiPost, apiUpload } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { AddonExtractOut, AddonCond, AddonHoldIn, AddonMatchLine, AddonMatchOut, AddonMemory, AddonPriceLine, AddonPricing, Availability, InsurerInputs, InsurerQuote } from "@/lib/types";

const fmt = (n: number | null | undefined) => (n == null ? "—" : Math.round(n).toLocaleString("en-IN"));
const num = (s: string) => (s.trim() === "" ? null : Number(s));
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const BUNDLE = "Bundle: ";

/** Estimated premium at the customer IDV: % of IDV → IDV × held rate ÷ 100 · Flat → the amount unchanged. */
export const estimate = (l: AddonPriceLine | undefined, idv: number | null | undefined): number | null => {
  if (!l) return null;
  if (l.basis === "flat") return l.portal_premium ?? null;
  return l.rate_percent != null && idv ? Math.round((idv * l.rate_percent) / 100) : null;
};

/** Writes the card estimates into the insurer's addon_premiums (the existing premium formula does the rest). */
export function applyPricing(i: InsurerInputs, pricing: AddonPricing): Partial<InsurerInputs> {
  const prem = { ...i.addon_premiums };
  const avail = { ...i.addon_availability };
  for (const [cover, l] of Object.entries(pricing.lines)) {
    const e = estimate(l, pricing.calc_idv);
    if (e != null && e > 0) { prem[cover] = e; avail[cover] = "available"; } else delete prem[cover];
  }
  return { addon_pricing: pricing, addon_premiums: prem, addon_availability: avail, selected_addons: Object.keys(prem) };
}

export const ageBand = (year: number | null | undefined, regDate: string | null | undefined): string | null => {
  const y = year ?? (regDate ? Number(regDate.slice(0, 4)) : null);
  if (!y) return null;
  const a = new Date().getFullYear() - y;
  return a < 1 ? "Below 1 yr" : a < 2 ? "1–2 yrs" : a < 3 ? "2–3 yrs" : a < 5 ? "3–5 yrs" : "Above 5 yrs";
};

type Props = {
  cols: string[];
  inp: (n: string) => InsurerInputs;
  setIn: (n: string, patch: Partial<InsurerInputs>) => void;
  qOf: (n: string) => InsurerQuote | undefined;
  covers: string[];
  idv: number | null | undefined;
  setIdv: (n: number | null) => void;
  cond: AddonCond;
  quoteId: string | null;
  head: (n: string) => React.ReactNode;
  addInsurer: (n: string) => InsurerInputs | null;  // selects an insurer found in an imported quotation (null = restricted)
};

/** Multi-insurer add-on pricing: one Customer Requested IDV + Recalculate All, one card per insurer with its own Hold & Save. */
export function AddonPricingSection({ cols, inp, setIn, qOf, covers, idv, setIdv, cond, quoteId, head, addInsurer }: Props) {
  const condKey = JSON.stringify(cond);
  const match = useQuery({
    queryKey: ["addon-memory", "match", condKey, cols.join("|")],
    queryFn: () => apiPost<AddonMatchOut>("/calculator/addon-memory/match", { cond, insurers: cols }),
    enabled: cols.length > 0 && !!cond.product_code,
  });
  const byIns = match.data?.by_insurer;

  // Auto-apply exact matches only; memory lines whose conditions no longer match are cleared.
  useEffect(() => {
    if (!byIns) return;
    for (const n of cols) {
      const i = inp(n);
      const p: AddonPricing = i.addon_pricing ?? { lines: {}, calc_idv: idv ?? null };
      const exact = new Map((byIns[n] ?? []).filter((m) => m.status === "matched").map((m) => [m.cover, m.memory]));
      const lines = { ...p.lines };
      let changed = false;
      for (const [cover, l] of Object.entries(lines)) {
        if (l.source === "memory" && l.saved && l.memory_id && exact.get(cover)?.id !== l.memory_id) { delete lines[cover]; changed = true; }
      }
      for (const [cover, m] of exact) {
        const cur = lines[cover];
        if (cur && (cur.source !== "memory" || cur.memory_id === m.id)) continue;  // user's own entry wins
        lines[cover] = fromMemory(m, true);
        changed = true;
      }
      if (changed) setIn(n, applyPricing(i, { ...p, calc_idv: p.calc_idv ?? idv ?? null, lines }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byIns]);

  const stale = cols.some((n) => { const p = inp(n).addon_pricing; return !!p && Object.keys(p.lines).length > 0 && (p.calc_idv ?? null) !== (idv ?? null); });
  const recalcAll = () => {
    for (const n of cols) {
      const i = inp(n);
      const p = i.addon_pricing ?? { lines: {} };
      setIn(n, applyPricing(i, { ...p, calc_idv: idv ?? null }));
    }
    toast.success("Recalculated % of IDV add-ons for every insurer — flat amounts unchanged");
  };

  // Insurer quotation PDF → each insurer's portal IDV + add-on premiums (review, then Hold & Save per insurer)
  const file = useRef<HTMLInputElement>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const imp = useMutation({
    mutationFn: (f: File) => { const fd = new FormData(); fd.append("file", f); return apiUpload<AddonExtractOut>("/calculator/addon-memory/extract", fd); },
    onSuccess: (r) => {
      const filled: string[] = [];
      const miss: string[] = [];
      for (const x of r.insurers) {
        const n = x.matched_insurer;
        const base = n ? (cols.includes(n) ? inp(n) : addInsurer(n)) : null;
        if (!n || !base) { miss.push(x.insurer); continue; }
        const pidv = x.idv ?? null;
        const line = (premium: number): AddonPriceLine => ({ basis: "percent", portal_premium: premium, rate_percent: pidv ? Math.round((premium / pidv) * 1e8) / 1e6 : null, source: "manual", saved: false });
        const lines: Record<string, AddonPriceLine> = {};
        for (const c of x.covers) lines[covers.find((k) => k.toLowerCase() === c.name.toLowerCase()) ?? c.name] = line(c.premium);
        if (!x.covers.length && x.addon_total) {
          const names = x.bundled_covers;
          lines[`${BUNDLE}${names.length ? `${names.slice(0, 3).join(" + ")}${names.length > 3 ? ` +${names.length - 3}` : ""}` : "Add-on package"}`] = line(x.addon_total);
        }
        if (!Object.keys(lines).length) { miss.push(`${x.insurer} (no add-on premium printed)`); continue; }
        setIn(n, applyPricing(base, { portal_idv: pidv, calc_idv: (base.addon_pricing?.calc_idv ?? idv) ?? null, lines: { ...(base.addon_pricing?.lines ?? {}), ...lines } }));
        filled.push(n);
      }
      setSkipped(miss);
      if (filled.length) toast.success(`Filled ${filled.join(", ")} from ${r.file_name} — review, then Hold & Save each insurer`);
      else toast.error("No insurer add-on premiums could be read from this quotation — enter the portal values manually");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!cols.length) return null;
  return (
    <section className="mt-3 rounded-lg border border-[#BFDBFE] bg-[#F8FBFF] p-3" data-testid="calc-addon-pricing">
      <h3 className="text-[15px] font-semibold text-[#0F2747]">Add-on Pricing — Multi-Insurer</h3>
      <p className="mb-2 text-[11px] text-[#64748B]">Each insurer's portal IDV and add-on rates are held and saved separately.</p>
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-[#E2E8F0] bg-white px-3 py-2">
        <span className="text-[13px] font-semibold text-[#0F2747]">Customer Requested IDV (₹)</span>
        <Input data-testid="addon-customer-idv" type="number" className="h-9 w-44 font-mono text-[14px] font-bold" value={idv ?? ""} onChange={(e) => setIdv(num(e.target.value))} />
        <Button data-testid="addon-recalc-all" onClick={recalcAll} className="h-9 gap-1.5 bg-[#1D4ED8] text-white transition-colors duration-150 hover:bg-[#1E40AF]"><CalcIcon className="size-4" />Recalculate All Premiums</Button>
        <input ref={file} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" className="hidden" data-testid="addon-import-file" onChange={(e) => { const f = e.target.files?.[0]; if (f) imp.mutate(f); e.target.value = ""; }} />
        <Button data-testid="addon-import-quote" variant="outline" className="h-9 gap-1.5 border-[#1D4ED8]/40 text-[#1D4ED8]" disabled={imp.isPending} onClick={() => file.current?.click()}>
          <FileUp className="size-4" />{imp.isPending ? "Reading quotation…" : "Import insurer quote PDF"}</Button>
        <span className={cn("flex items-center gap-1.5 text-[11px]", stale ? "font-medium text-[#B45309]" : "text-[#64748B]")} data-testid="addon-idv-note">
          <Info className="size-3.5" />{stale ? "IDV changed — click Recalculate All Premiums to update % of IDV add-ons." : "Changing the IDV updates % of IDV add-ons on Recalculate; flat amounts stay unchanged."}
        </span>
      </div>
      {skipped.length > 0 && <p className="mb-2 rounded-md border border-[#FCD34D] bg-[#FFFBEB] px-2 py-1 text-[11px] text-[#92400E]" data-testid="addon-import-skipped">Not filled from the quotation: {skipped.join(", ")} — not in the insurer list, restricted, or no add-on premium printed.</p>}
      <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {cols.map((n) => <InsurerCard key={n} name={n} i={inp(n)} q={qOf(n)} covers={covers} matches={byIns?.[n] ?? []} matched={!!byIns} rtoBase={match.data?.rto_base?.[n] ?? null}
          setIn={(patch) => setIn(n, patch)} idv={idv} cond={cond} quoteId={quoteId} head={head(n)} />)}
      </div>
    </section>
  );
}

const fromMemory = (m: AddonMemory, saved: boolean): AddonPriceLine => ({
  basis: m.basis, rate_percent: m.rate_percent, portal_premium: m.basis === "flat" ? m.flat_amount : m.portal_premium,
  source: "memory", memory_id: m.id, saved_at: m.saved_at, saved_by_name: m.saved_by_name, saved,
});

function InsurerCard({ name, i, q, covers, matches, matched, rtoBase, setIn, idv, cond, quoteId, head }: {
  name: string; i: InsurerInputs; q: InsurerQuote | undefined; covers: string[]; matches: AddonMatchLine[]; matched: boolean; rtoBase: string | null;
  setIn: (p: Partial<InsurerInputs>) => void; idv: number | null | undefined; cond: AddonCond; quoteId: string | null; head: React.ReactNode;
}) {
  const p: AddonPricing = i.addon_pricing ?? { lines: {}, calc_idv: idv ?? null };
  const calcIdv = p.calc_idv ?? idv ?? null;
  const [bundle, setBundle] = useState("");
  const partial = useMemo(() => new Map(matches.filter((m) => m.status === "partial").map((m) => [m.cover, m])), [matches]);
  const availOf = (c: string): Availability => i.addon_availability[c] ?? q?.availability[c] ?? "unknown";
  const rows = [...new Set([...covers.filter((c) => availOf(c) !== "not_available"), ...Object.keys(p.lines), ...partial.keys()])];
  const update = (lines: Record<string, AddonPriceLine>, extra: Partial<AddonPricing> = {}) => setIn(applyPricing(i, { ...p, calc_idv: calcIdv, ...extra, lines }));
  const editLine = (cover: string, patch: Partial<AddonPriceLine>) => {
    const cur: AddonPriceLine = p.lines[cover] ?? { basis: "percent" };
    const next: AddonPriceLine = { ...cur, ...patch, source: "manual", memory_id: null, saved: false, saved_at: null, saved_by_name: null };
    next.rate_percent = next.basis === "percent" && next.portal_premium && p.portal_idv ? Math.round((next.portal_premium / p.portal_idv) * 1e8) / 1e6 : null;
    const lines = { ...p.lines, [cover]: next };
    if (next.portal_premium == null && next.basis === "percent" && !patch.basis) delete lines[cover];
    update(lines);
  };
  const setPortalIdv = (val: number | null) => {
    const lines = Object.fromEntries(Object.entries(p.lines).map(([c, l]) => [c, l.source === "manual" && l.basis === "percent"
      ? { ...l, saved: false, rate_percent: l.portal_premium && val ? Math.round((l.portal_premium / val) * 1e8) / 1e6 : null } : l]));
    update(lines, { portal_idv: val });
  };
  const valued = Object.entries(p.lines).filter(([, l]) => (l.basis === "flat" ? (l.portal_premium ?? 0) > 0 : (l.rate_percent ?? 0) > 0));
  const unsaved = valued.filter(([, l]) => !l.saved);
  const fromMem = valued.filter(([, l]) => l.source === "memory" && l.saved);
  const last = [...valued].map(([, l]) => l).filter((l) => l.saved_at).sort((a, b) => (b.saved_at ?? "").localeCompare(a.saved_at ?? ""))[0];

  const hold = useMutation({
    mutationFn: () => {
      const body: AddonHoldIn = { insurer: name, cond, portal_idv: p.portal_idv ?? null, quote_id: quoteId,
        lines: valued.map(([cover, l]) => ({ cover, basis: l.basis, portal_premium: l.portal_premium ?? 0, rate_percent: l.source === "memory" && l.basis === "percent" ? l.rate_percent : null })) };
      return apiPost<AddonMemory[]>("/calculator/addon-memory/hold", body);
    },
    onSuccess: (rows) => {
      const lines = { ...p.lines };
      for (const m of rows) lines[m.cover] = { ...fromMemory(m, true), source: lines[m.cover]?.source === "memory" ? "memory" : "manual" };
      update(lines);
      toast.success(`${name}: ${rows.length} add-on rate${rows.length === 1 ? "" : "s"} saved to Insurer Quote Memory`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const status = valued.length && !unsaved.length
    ? { tone: "green", icon: CheckCircle2, t: fromMem.length ? "Applied from memory" : "Saved to memory", s: fromMem.length ? "Add-on rates applied" : "Rates held" }
    : unsaved.length ? { tone: "blue", icon: Clock, t: "Ready to save", s: "Rates calculated" }
    : partial.size ? { tone: "amber", icon: AlertTriangle, t: "Partial memory match", s: "Confirm or enter values" }
    : { tone: "amber", icon: AlertTriangle, t: matched ? "No memory match" : "Checking memory…", s: "Enter portal values" };
  const tone = { green: "border-[#86EFAC] bg-[#F0FDF4] text-[#166534]", blue: "border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8]", amber: "border-[#FCD34D] bg-[#FFFBEB] text-[#92400E]" }[status.tone];
  const addons = q?.breakdown.addons ?? 0;
  const final = q?.breakdown.final_premium;

  return (
    <article className={cn("rounded-lg border-2 bg-white p-3", status.tone === "green" ? "border-[#86EFAC]" : status.tone === "blue" ? "border-[#BFDBFE]" : "border-[#FCD34D]")} data-testid={`addon-card-${slug(name)}`}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">{head}</div>
        <span className={cn("flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-[11px]", tone)} data-testid={`addon-status-${slug(name)}`}>
          <status.icon className="size-4" /><span><b className="block leading-tight">{status.t}</b>{status.s}</span>
        </span>
      </div>
      <p className="mb-1 text-[11px] text-[#475569]" data-testid={`addon-rto-base-${slug(name)}`}>RTO Base (App Master): <b>{rtoBase ?? (cond.rto_code ? `${cond.rto_code} not in any RTO group` : "—")}</b>{cond.rto_code ? ` · RTO ${cond.rto_code}` : ""}</p>
      <label className="mb-2 flex items-center gap-2 text-[12px] text-[#334155]">Insurer Portal IDV (₹)
        <Input data-testid={`addon-portal-idv-${slug(name)}`} type="number" className="h-8 w-36 font-mono" value={p.portal_idv ?? ""} onChange={(e) => setPortalIdv(num(e.target.value))} />
      </label>
      <table className="w-full border-collapse text-[11px]">
        <thead><tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#334155]">
          <th className="px-1.5 py-1 text-left font-semibold">Add-on Cover</th><th className="px-1.5 py-1 text-left font-semibold">Pricing Basis</th>
          <th className="px-1.5 py-1 font-semibold">Portal Amount (₹)</th><th className="px-1.5 py-1 font-semibold">Rate (% of IDV)</th><th className="px-1.5 py-1 font-semibold">Premium at Required IDV (₹)</th>
        </tr></thead>
        <tbody>
          {rows.map((c) => {
            const l = p.lines[c];
            const basis = l?.basis ?? "percent";
            const pm = partial.get(c);
            const e = estimate(l, calcIdv);
            const id = `${slug(c)}-${slug(name)}`;
            return (
              <tr key={c} className="border-b border-[#F1F5F9] align-top">
                <td className="px-1.5 py-1 text-[#1E293B]">{c}{l?.source === "memory" && <span className="ml-1 rounded bg-[#DCFCE7] px-1 text-[9px] font-semibold text-[#166534]" data-testid={`addon-src-${id}`}>memory</span>}
                  {pm && !l && <div className="mt-0.5 text-[10px] text-[#92400E]" data-testid={`addon-partial-${id}`}>Partial: {pm.memory.basis === "flat" ? `₹${fmt(pm.memory.flat_amount)} flat` : `${pm.memory.rate_percent}%`} · differs {pm.differs.join(", ")}
                    <button type="button" className="ml-1 font-semibold text-[#1D4ED8] underline" data-testid={`addon-partial-use-${id}`} onClick={() => update({ ...p.lines, [c]: fromMemory(pm.memory, false) })}>Use</button></div>}
                </td>
                <td className="px-1.5 py-1">
                  {(["percent", "flat"] as const).map((b) => (
                    <label key={b} className="flex cursor-pointer items-center gap-1 whitespace-nowrap text-[#334155]">
                      <input type="radio" className="accent-[#1D4ED8]" name={`basis-${id}`} checked={basis === b} data-testid={`addon-basis-${b}-${id}`} onChange={() => editLine(c, { basis: b })} />{b === "percent" ? "% of IDV" : "Flat Amount"}
                    </label>
                  ))}
                </td>
                <td className="px-1.5 py-1 text-center">
                  <Input data-testid={`addon-portal-amount-${id}`} type="number" placeholder="₹" className="h-7 w-20 px-1 text-center text-[11px]" value={l?.portal_premium ?? ""}
                    onChange={(ev) => editLine(c, { basis, portal_premium: num(ev.target.value) })} />
                </td>
                <td className="px-1.5 py-1 text-center font-mono" data-testid={`addon-rate-${id}`}>{basis === "flat" ? "N/A" : l?.rate_percent != null ? `${l.rate_percent.toFixed(2)}%` : l?.portal_premium && !p.portal_idv ? <span className="text-[#B45309]">Portal IDV?</span> : "—"}</td>
                <td className="px-1.5 py-1 text-center font-mono font-semibold" data-testid={`addon-estimate-${id}`}>{e != null ? fmt(e) : "—"}</td>
              </tr>
            );
          })}
          <tr><td colSpan={5} className="px-1.5 py-1.5">
            <div className="flex items-center gap-1.5">
              <Input data-testid={`addon-bundle-name-${slug(name)}`} placeholder="Bundled premium only? Bundle name (e.g. Zero Dep + RSA)" className="h-7 flex-1 text-[11px]" value={bundle} onChange={(e) => setBundle(e.target.value)} />
              <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={!bundle.trim()} data-testid={`addon-bundle-add-${slug(name)}`}
                onClick={() => { update({ ...p.lines, [`${BUNDLE}${bundle.trim()}`]: { basis: "percent" } }); setBundle(""); }}>Add bundle</Button>
            </div>
          </td></tr>
        </tbody>
      </table>
      <div className="mt-2 grid grid-cols-2 gap-2 rounded-md bg-[#F8FAFC] px-3 py-2 text-[12px]">
        <div><span className="text-[#475569]">Final Premium (with add-ons)</span><div className="font-heading text-[20px] font-bold text-[#0F2747]" data-testid={`addon-final-${slug(name)}`}>{q?.status === "ok" ? `₹ ${fmt(final)}` : "—"}</div>
          {q && q.status !== "ok" && <span className="text-[10px] text-[#B45309]" data-testid={`addon-final-note-${slug(name)}`}>Quote {q.status} — see the comparison table</span>}</div>
        <div className="space-y-0.5 text-[11px]">
          <div className="flex justify-between"><span>Total Add-on Premium</span><b className="font-mono" data-testid={`addon-total-${slug(name)}`}>₹ {fmt(addons)}</b></div>
          <div className="flex justify-between text-[#64748B]"><span>Add-ons priced at IDV</span><span className="font-mono">₹ {fmt(calcIdv)}</span></div>
        </div>
      </div>
      <Button data-testid={`addon-hold-${slug(name)}`} disabled={!valued.length || hold.isPending} onClick={() => hold.mutate()} className="mt-2 h-9 w-full gap-1.5 bg-[#1D4ED8] text-white transition-colors duration-150 hover:bg-[#1E40AF]">
        <Save className="size-4" />{hold.isPending ? "Saving…" : `Hold & Save Add-ons (${name})`}
      </Button>
      <p className={cn("mt-2 rounded-md border px-2 py-1.5 text-[11px]", tone)} data-testid={`addon-memory-note-${slug(name)}`}>
        {status.tone === "green" ? <>This rate is {fromMem.length ? "applied from" : "saved to"} Insurer Quote Memory{rtoBase ? ` · matched on RTO Base ${rtoBase}` : ""}.{last && <span className="block text-[10px] opacity-80">Saved on {new Date(last.saved_at!).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}{last.saved_by_name ? ` · Updated by ${last.saved_by_name}` : ""}</span>}</>
          : status.tone === "blue" ? "Rate calculated and ready to save for this insurer. Saved only after Hold & Save."
          : partial.size ? "Only a partial match was found — confirm with Use, or enter portal values."
          : "No matching rate found in Insurer Quote Memory. Enter portal add-on premiums and save for future quotes."}
      </p>
    </article>
  );
}
