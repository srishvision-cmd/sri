import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOutletContext } from "react-router-dom";
import { CheckCircle2, ChevronDown, Pencil, Plus, Search, Trash2, UploadCloud, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiDelete, apiGet, apiPost, apiPut, apiUpload } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { ExtractOut, MemoryAddon, RateMemory, RateMemoryIn, RateMemoryPage, User } from "@/lib/types";
import { productLabel } from "@/lib/productNames";

const PRODUCTS = ["Private Car", "Two Wheeler", "PCV", "GCV", "Misc D"] as const;
const FUELS = ["Petrol", "Diesel", "CNG", "LPG", "Electric", "Hybrid"] as const;
const SLABS: [number, number, string][] = [[0, 1, "0–1 yr"], [1, 2, "1–2 yrs"], [2, 3, "2–3 yrs"], [3, 4, "3–4 yrs"], [4, 5, "4–5 yrs"], [5, 99, "Above 5 yrs"]];
const opt = (xs: readonly string[]) => xs.map((x) => ({ value: x, label: x }));
const today = () => new Date().toISOString().slice(0, 10);
const num = (x: unknown) => (x === null || x === undefined || x === "" || Number.isNaN(Number(x)) ? null : Number(x));
const str = (x: unknown) => (x === null || x === undefined || x === "" ? null : String(x));
const slabLabel = (a: number, b: number) => SLABS.find(([x, y]) => x === a && y === b)?.[2] ?? `${a}–${b} yrs`;
type Draft = Omit<RateMemoryIn, "product_type" | "policy_type" | "zone" | "fuel"> & { product_type: string; policy_type: string; zone: string; fuel: string };
const EMPTY: Draft = { insurer: "", product_type: "", product_code: "", policy_type: "", age_slab_min: 0, age_slab_max: 1, ncb_applicable: false, ncb_percent: 0, zone: "", make: "", model: "", fuel: "", addons: [], verification_date: today() };

/** OCR draft → form values; anything unclear stays blank for the verifier. */
function fromExtract(x: ExtractOut): Draft {
  const q = x.quote, v = x.vehicle;
  const pt = String(q.policy_type ?? "");
  const age = num(q.vehicle_age_years);
  const slab = age === null ? null : SLABS.find(([a, b]) => age >= a && age < b);
  const ncb = num(q.ncb_percent);
  const prod = String(q.product_category ?? v.product_category ?? "");
  return { ...EMPTY, insurer: str(q.insurer) ?? "", product_type: PRODUCTS.includes(prod as never) ? prod : "", product_code: str(q.product_subcategory ?? v.product_subcategory) ?? "",
    policy_type: /standalone|saod/i.test(pt) ? "SAOD" : /liab|satp|third/i.test(pt) ? "SATP" : /package|comprehensive/i.test(pt) ? "Package" : "",
    age_slab_min: slab?.[0] ?? 0, age_slab_max: slab?.[1] ?? 1, mfg_year: str(v.mfg_year), age_calc_date: str(q.quote_date),
    ncb_applicable: (ncb ?? 0) > 0, ncb_percent: ncb ?? 0, zone: ["A", "B", "C"].includes(String(v.zone)) ? String(v.zone) : "", make: str(v.make) ?? "", model: str(v.model) ?? "",
    variant: str(v.variant), fuel: FUELS.includes(String(v.fuel) as never) ? String(v.fuel) : "", od_discount_percent: num(q.od_discount_percent),
    basic_od_rate_percent: num(q.basic_od_rate_percent), loading_details: str(q.loading_details), other_discounts: str(q.other_discounts), basic_tp_premium: num(q.basic_tp_premium),
    addons: x.addons.map((a) => ({ name: String(a.name), basis: a.basis === "rate" ? "rate" : a.basis === "fixed" ? "fixed" : "unknown", rate_percent: num(a.rate_percent), premium: num(a.premium) })),
    reg_no: str(v.reg_no), idv: num(q.idv), source_ref: [str(q.quote_reference), x.file_name].filter(Boolean).join(" · ") || null, rate_source: "Insurer quotation PDF",
    original_extracted: x as unknown as Record<string, unknown> };
}

function Field({ label, children, req, className }: { label: string; children: React.ReactNode; req?: boolean; className?: string }) {
  return <label className={cn("block text-[12px] font-medium text-[#334155]", className)}>{label}{req && <span className="text-[#DC2626]"> *</span>}<div className="mt-1">{children}</div></label>;
}

function VerifyForm({ initial, extracted, editId, onDone }: { initial: Draft; extracted?: ExtractOut; editId?: string; onDone: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>(initial);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));
  const setAdd = (i: number, a: Partial<MemoryAddon>) => setD((p) => ({ ...p, addons: p.addons.map((x, j) => {
    if (j !== i) return x;
    const n = { ...x, ...a };
    return n.basis === "unknown" && a.rate_percent != null ? { ...n, basis: "rate" } : n;  // a typed % of IDV means rate basis
  }) }));
  const missing = (["insurer", "product_type", "product_code", "policy_type", "zone", "make", "model", "fuel"] as const).filter((k) => !d[k]);
  const save = useMutation({
    mutationFn: () => (editId ? apiPut<RateMemory>(`/rate-memory/${editId}`, d) : apiPost<RateMemory>("/rate-memory", d)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["rate-memory"] }); toast.success(editId ? "Memory record updated (change logged)" : "Approved — saved to Insurer Quote Memory"); onDone(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const inp = (k: keyof Draft, type = "text") => <Input data-testid={`rm-${String(k)}`} type={type} className="h-9" value={(d[k] as string | number | null | undefined) ?? ""}
    onChange={(e) => set(k, (type === "number" ? num(e.target.value) : e.target.value || null) as never)} />;
  const pv = extracted?.previous_policy ?? {}, vv = extracted?.vehicle ?? {};
  return (
    <div className="space-y-3 rounded-xl border border-[#BFDBFE] bg-white p-4 shadow-sm" data-testid="rm-verify-form">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-heading text-lg font-bold text-[#0F2D63]">{editId ? "Edit memory record" : "Verify extracted values"}</h3>
        {extracted && <span className="rounded-md bg-[#FEF3C7] px-2 py-0.5 text-[11.5px] font-medium text-[#92400E]" data-testid="rm-doc-kind">OCR draft · {extracted.doc_kind.replace("_", " ")} · not approved until you click Approve</span>}
      </div>
      {extracted && extracted.doc_kind !== "insurer_quote" && (
        <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-[12.5px]" data-testid="rm-vehicle-extract">
          <p className="mb-1 font-semibold text-[#0F172A]">Vehicle / previous policy details read from the document (verify before use)</p>
          <div className="grid gap-x-4 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-4">
            {[["Reg. No.", vv.reg_no], ["Registration date", vv.registration_date], ["Mfg. year", vv.mfg_year], ["Make / Model", [vv.make, vv.model].filter(Boolean).join(" ")], ["Category", vv.product_category], ["Fuel", vv.fuel],
              ["Seats / GVW", [vv.seating_capacity, vv.gvw].filter(Boolean).join(" / ")], ["Prev. policy no.", pv.policy_number], ["Prev. start", pv.start_date], ["Prev. expiry", pv.expiry_date], ["Prev. NCB %", pv.ncb_percent], ["Prev. insurer", pv.insurer]]
              .map(([l, x]) => <div key={String(l)}><span className="text-[#64748B]">{String(l)}: </span><b>{x === null || x === undefined || x === "" ? "— (not found)" : String(x)}</b></div>)}
          </div>
        </div>)}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Insurance company" req>{inp("insurer")}</Field>
        <Field label="Product category" req><SimpleSelect testId="rm-product_type" className="h-9 w-full" value={d.product_type} onChange={(x) => set("product_type", x)} placeholder="Select" options={opt(PRODUCTS)} /></Field>
        <Field label="Product subcategory" req>{inp("product_code")}</Field>
        <Field label="Policy type" req><SimpleSelect testId="rm-policy_type" className="h-9 w-full" value={d.policy_type} onChange={(x) => set("policy_type", x)} placeholder="Select" options={[{ value: "Package", label: "Package" }, { value: "SAOD", label: "Standalone OD" }, { value: "SATP", label: "Liability" }]} /></Field>
        <Field label="Vehicle age slab (insurer)" req><SimpleSelect testId="rm-age-slab" className="h-9 w-full" value={`${d.age_slab_min}-${d.age_slab_max}`} onChange={(x) => { const [a, b] = x.split("-").map(Number); setD((p) => ({ ...p, age_slab_min: a, age_slab_max: b })); }} placeholder="Select" options={SLABS.map(([a, b, l]) => ({ value: `${a}-${b}`, label: l }))} /></Field>
        <Field label="Mfg. year">{inp("mfg_year")}</Field>
        <Field label="Age worked out on">{inp("age_calc_date", "date")}</Field>
        <Field label="NCB" req><div className="flex h-9 items-center gap-2"><SimpleSelect testId="rm-ncb" className="h-9 w-36" value={d.ncb_applicable ? "with" : "without"} onChange={(x) => setD((p) => ({ ...p, ncb_applicable: x === "with", ncb_percent: x === "with" ? p.ncb_percent : 0 }))} placeholder="With / Without" options={[{ value: "without", label: "Without NCB" }, { value: "with", label: "With NCB" }]} />
          {d.ncb_applicable && <Input data-testid="rm-ncb_percent" type="number" className="h-9 w-20" value={d.ncb_percent} onChange={(e) => set("ncb_percent", num(e.target.value) ?? 0)} />}{d.ncb_applicable && "%"}</div></Field>
        <Field label="Zone" req><SimpleSelect testId="rm-zone" className="h-9 w-full" value={d.zone} onChange={(x) => set("zone", x)} placeholder="A / B / C" options={opt(["A", "B", "C"])} /></Field>
        <Field label="RTO Code">{inp("rto_code")}</Field>
        <Field label="Make" req>{inp("make")}</Field>
        <Field label="Model" req>{inp("model")}</Field>
        <Field label="Variant">{inp("variant")}</Field>
        <Field label="Fuel" req><SimpleSelect testId="rm-fuel" className="h-9 w-full" value={d.fuel} onChange={(x) => set("fuel", x)} placeholder="Select" options={opt(FUELS)} /></Field>
        <Field label="OD discount %">{inp("od_discount_percent", "number")}</Field>
        <Field label="Basic OD rate %">{inp("basic_od_rate_percent", "number")}</Field>
        <Field label="Basic TP premium ₹">{inp("basic_tp_premium", "number")}</Field>
        <Field label="Loading details">{inp("loading_details")}</Field>
        <Field label="Other discounts">{inp("other_discounts")}</Field>
        <Field label="Source quote reference">{inp("source_ref")}</Field>
        <Field label="Rate source">{inp("rate_source")}</Field>
        <Field label="Verification date">{inp("verification_date", "date")}</Field>
        <Field label="IDV ₹ (reference only — never matched)">{inp("idv", "number")}</Field>
      </div>
      <div>
        <div className="mb-1 flex items-center justify-between"><p className="text-[12.5px] font-semibold text-[#0F172A]">Individual add-ons</p>
          <Button size="sm" variant="outline" data-testid="rm-addon-add" onClick={() => set("addons", [...d.addons, { name: "", basis: "unknown" }])}><Plus className="size-4" /> Add-on</Button></div>
        <div className="space-y-1.5">
          {d.addons.map((a, i) => (
            <div key={i} className="grid grid-cols-[1fr_130px_100px_110px_32px] items-center gap-2" data-testid={`rm-addon-${i}`}>
              <Input className="h-8" value={a.name} placeholder="Add-on name" onChange={(e) => setAdd(i, { name: e.target.value })} data-testid={`rm-addon-name-${i}`} />
              <SimpleSelect testId={`rm-addon-basis-${i}`} className="h-8 w-full" value={a.basis} onChange={(x) => setAdd(i, { basis: (x || "unknown") as MemoryAddon["basis"] })} placeholder="Basis" options={[{ value: "rate", label: "% of IDV" }, { value: "fixed", label: "Fixed ₹" }, { value: "unknown", label: "Not clear" }]} />
              <Input className="h-8" type="number" placeholder="Rate %" value={a.rate_percent ?? ""} onChange={(e) => setAdd(i, { rate_percent: num(e.target.value) })} data-testid={`rm-addon-rate-${i}`} />
              <Input className="h-8" type="number" placeholder="Premium ₹" value={a.premium ?? ""} onChange={(e) => setAdd(i, { premium: num(e.target.value) })} data-testid={`rm-addon-premium-${i}`} />
              <button type="button" className="text-slate-400 transition-colors hover:text-[#DC2626]" aria-label="Remove" data-testid={`rm-addon-remove-${i}`} onClick={() => set("addons", d.addons.filter((_, j) => j !== i))}><X className="size-4" /></button>
            </div>))}
          {!d.addons.length && <p className="text-[12px] text-slate-500">No add-ons.</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#E2E8F0] pt-3">
        {missing.length > 0 && <span className="mr-auto text-[12px] text-[#B45309]" data-testid="rm-missing">Confirm before approving: {missing.join(", ")}</span>}
        <Button variant="outline" data-testid="rm-reject" onClick={() => { toast.info(editId ? "Edit cancelled" : "Extraction rejected — nothing saved"); onDone(); }}>{editId ? "Cancel" : "Reject"}</Button>
        <Button data-testid="rm-approve" disabled={missing.length > 0 || save.isPending} className="bg-[#16A34A] hover:bg-[#15803D]" onClick={() => save.mutate()}><CheckCircle2 className="size-4" /> {editId ? "Save changes" : "Approve & save to memory"}</Button>
      </div>
    </div>
  );
}

export default function RateMemoryScreen() {
  const me = useOutletContext<User>();
  const qc = useQueryClient();
  const [form, setForm] = useState<{ d: Draft; x?: ExtractOut; id?: string } | null>(null);
  const [f, setF] = useState({ q: "", product_type: "", age: "", ncb: "", zone: "", fuel: "" });
  const [open, setOpen] = useState<string | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
  const list = useQuery({ queryKey: ["rate-memory", params.toString()], queryFn: () => apiGet<RateMemoryPage>(`/rate-memory?${params}`) });
  const upload = useMutation({
    mutationFn: (file: File) => { const fd = new FormData(); fd.append("file", file); return apiUpload<ExtractOut>("/rate-memory/extract", fd); },
    onSuccess: (x) => { setForm({ d: fromExtract(x), x }); toast.success("Document read — verify every value before approving"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({ mutationFn: (id: string) => apiDelete(`/rate-memory/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ["rate-memory"] }); toast.success("Memory record deleted"); }, onError: (e) => toast.error(errorMessage(e)) });
  const bulk = useMutation({ mutationFn: () => apiPost<{ deleted: number }>("/rate-memory/bulk-delete", sel), onSuccess: (r) => { setSel([]); qc.invalidateQueries({ queryKey: ["rate-memory"] }); toast.success(`${r.deleted} record(s) deleted`); }, onError: (e) => toast.error(errorMessage(e)) });
  const rows = list.data?.items ?? [];
  return (
    <div className="space-y-3 animate-rise" data-testid="rate-memory-page">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-extrabold tracking-tight text-[#0F2D63]">Insurer Quote Memory</h1>
          <p className="text-[13px] text-[#64748B]">Verified OD discounts and add-on rates from insurer quotations. Separate from official Masters; files are read and discarded, never stored.</p>
        </div>
        <div className="flex gap-2">
          <label className={cn("inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md bg-[#1D4ED8] px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#1E40AF]", upload.isPending && "pointer-events-none opacity-60")} data-testid="rm-upload">
            <UploadCloud className="size-4" />{upload.isPending ? "Reading document…" : "Upload quotation / RC / policy"}
            <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" className="hidden" data-testid="rm-upload-input" onChange={(e) => { const file = e.target.files?.[0]; if (file) upload.mutate(file); e.target.value = ""; }} /></label>
          <Button variant="outline" className="h-9" data-testid="rm-manual" onClick={() => setForm({ d: EMPTY })}><Plus className="size-4" /> Manual entry</Button>
        </div>
      </div>
      {form && <VerifyForm key={form.id ?? form.x?.file_name ?? "manual"} initial={form.d} extracted={form.x} editId={form.id} onDone={() => setForm(null)} />}
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-[#E2E8F0] bg-white p-3 shadow-sm lg:grid-cols-[minmax(0,2fr)_repeat(5,minmax(0,1fr))]">
        <div className="relative col-span-2 lg:col-span-1"><Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" /><Input data-testid="rm-filter-q" className="h-9 pl-8" placeholder="Insurer, make, model, source…" value={f.q} onChange={(e) => setF((p) => ({ ...p, q: e.target.value }))} /></div>
        <div><SimpleSelect testId="rm-filter-product" className="h-9 w-full" value={f.product_type} onChange={(x) => setF((p) => ({ ...p, product_type: x }))} allLabel="All products" placeholder="All products" options={opt(PRODUCTS)} /></div>
        <div><SimpleSelect testId="rm-filter-age" className="h-9 w-full" value={f.age} onChange={(x) => setF((p) => ({ ...p, age: x }))} allLabel="Any age" placeholder="Any age" options={SLABS.map(([a, , l]) => ({ value: String(a + 0.5), label: l }))} /></div>
        <div><SimpleSelect testId="rm-filter-ncb" className="h-9 w-full" value={f.ncb} onChange={(x) => setF((p) => ({ ...p, ncb: x }))} allLabel="Any NCB" placeholder="Any NCB" options={[{ value: "without", label: "Without NCB" }, ...[20, 25, 35, 45, 50].map((n) => ({ value: String(n), label: `With NCB ${n}%` }))]} /></div>
        <div><SimpleSelect testId="rm-filter-zone" className="h-9 w-full" value={f.zone} onChange={(x) => setF((p) => ({ ...p, zone: x }))} allLabel="Any zone" placeholder="Any zone" options={opt(["A", "B", "C"])} /></div>
        <div><SimpleSelect testId="rm-filter-fuel" className="h-9 w-full" value={f.fuel} onChange={(x) => setF((p) => ({ ...p, fuel: x }))} allLabel="Any fuel" placeholder="Any fuel" options={opt(FUELS)} /></div>
      </div>
      <div className="flex items-center justify-between text-[13px] text-[#334155]">
        <span data-testid="rm-total">Records: <b>{list.data?.total ?? 0}</b></span>
        {me.role === "admin" && sel.length > 0 && <Button size="sm" variant="outline" data-testid="rm-bulk-delete" className="border-[#EF4444] text-[#DC2626] hover:bg-[#EF4444]/10" onClick={() => window.confirm(`Delete ${sel.length} memory record(s)? Quotations, policies and financial records are not affected.`) && bulk.mutate()}><Trash2 className="size-4" /> Delete selected ({sel.length})</Button>}
      </div>
      <div className="space-y-1.5" data-testid="rm-list">
        {rows.map((r) => (
          <div key={r.id} className="rounded-xl border border-[#E2E8F0] bg-white shadow-sm" data-testid={`rm-row-${r.id}`}>
            <div className="flex flex-wrap items-center gap-3 px-3 py-2">
              {me.role === "admin" && <Checkbox data-testid={`rm-select-${r.id}`} checked={sel.includes(r.id)} onCheckedChange={(c) => setSel((p) => (c ? [...p, r.id] : p.filter((x) => x !== r.id)))} />}
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(open === r.id ? null : r.id)} data-testid={`rm-toggle-${r.id}`}>
                <div className="text-[13px] font-semibold text-[#0F172A]">{r.insurer} · {productLabel(r.product_code)} · {r.policy_type}</div>
                <div className="text-[12px] text-[#475569]">{r.make} {r.model}{r.variant ? ` ${r.variant}` : ""} · {r.fuel} · {slabLabel(r.age_slab_min, r.age_slab_max)} · {r.ncb_applicable ? `NCB ${r.ncb_percent}%` : "Without NCB"} · Zone {r.zone}
                  {r.od_discount_percent != null && <> · <b>OD disc {r.od_discount_percent}%</b></>} · {r.addons.length} add-on(s)</div>
              </button>
              <span className="text-[11.5px] text-[#64748B]">Verified by {r.verified_by_name} · {new Date(r.verified_at).toLocaleDateString("en-GB")}</span>
              <Button size="sm" variant="outline" data-testid={`rm-edit-${r.id}`} onClick={() => setForm({ d: { ...r }, id: r.id })}><Pencil className="size-4" /></Button>
              <Button size="sm" variant="outline" data-testid={`rm-delete-${r.id}`} className="border-[#EF4444] text-[#DC2626] hover:bg-[#EF4444]/10" onClick={() => window.confirm("Delete this memory record? Quotations, policies and financial records are not affected.") && del.mutate(r.id)}><Trash2 className="size-4" /></Button>
              <ChevronDown className={cn("size-4 text-slate-400 transition-transform duration-200", open === r.id && "rotate-180")} />
            </div>
            {open === r.id && (
              <div className="grid gap-3 border-t border-[#E2E8F0] px-3 py-2 text-[12.5px] md:grid-cols-2" data-testid={`rm-details-${r.id}`}>
                <div><p className="mb-1 font-semibold">Add-ons</p>{r.addons.length ? r.addons.map((a) => <div key={a.name} className="flex justify-between gap-2 border-b border-dashed border-[#E2E8F0] py-0.5"><span>{a.name}</span>
                  <span className="text-[#334155]">{a.basis === "rate" || (a.basis === "unknown" && a.rate_percent != null) ? `${a.rate_percent ?? "—"}% of IDV` : a.basis === "fixed" ? `Fixed ₹${a.premium ?? "—"} (verify before reuse)` : `₹${a.premium ?? "—"} (basis not clear — verify)`}</span></div>) : <span className="text-slate-500">None</span>}</div>
                <div className="space-y-0.5"><p className="mb-1 font-semibold">Source & audit</p>
                  <div>Source: {r.source_ref ?? "—"} ({r.rate_source ?? "—"}) · verified {r.verification_date ?? "—"}</div>
                  <div>Basic OD rate: {r.basic_od_rate_percent ?? "—"}% · Basic TP: {r.basic_tp_premium ?? "—"} · Reg: {r.reg_no ?? "—"} · RTO: {r.rto_code ?? "—"} · <b data-testid={`rm-rto-base-${r.id}`}>RTO Base: {r.rto_base ?? "not in App Master"}</b> · IDV (ref only): {r.idv ?? "—"}</div>
                  {r.history.map((h, i) => <div key={i} className="text-[11.5px] text-[#64748B]">{new Date(h.at).toLocaleString("en-IN")} · {h.by_name} · {h.action}{Object.keys(h.changes).length ? ` (${Object.keys(h.changes).join(", ")})` : ""}</div>)}
                </div>
              </div>)}
          </div>))}
        {!list.isLoading && !rows.length && <p className="rounded-xl border border-dashed border-[#CBD5E1] bg-white py-8 text-center text-sm text-slate-500" data-testid="rm-empty">No verified records yet — upload an insurer quotation to start.</p>}
      </div>
    </div>
  );
}
