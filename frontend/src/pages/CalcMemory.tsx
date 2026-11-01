import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiDelete, apiGet, apiPut, apiUpload } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { AddonBasis, AddonMemory, VehicleImportOut, VehicleMasterRow } from "@/lib/types";

const inr = (n: number | null | undefined) => (n == null ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const NO_BASE = "No RTO Base";
const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

/** Admin: Insurer Quote Memory (saved add-on rates) and the vehicle price master. */
export default function CalcMemory() {
  const [tab, setTab] = useState<"addons" | "vehicles">("addons");
  return (
    <div className="space-y-4" data-testid="calc-memory-page">
      <div>
        <h1 className="font-heading text-[22px] font-bold text-[#0F2747]">Quote Memory Manager</h1>
        <p className="text-[13px] text-[#64748B]">Saved add-on rates per insurer and the Make / Model price master used by the calculator.</p>
      </div>
      <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-white p-1" role="tablist">
        {([["addons", "Add-on Rates"], ["vehicles", "Vehicle Price Master"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} data-testid={`memory-tab-${k}`} onClick={() => setTab(k)}
            className={cn("rounded-md px-3 py-1.5 text-[13px] transition-colors duration-150", tab === k ? "bg-[#0F2747] font-semibold text-white" : "text-[#0F2747] hover:bg-[#F1F5F9]")}>{l}</button>
        ))}
      </div>
      {tab === "addons" ? <AddonTab /> : <VehicleTab />}
    </div>
  );
}

type Draft = { basis: AddonBasis; rate: string; flat: string; expires: string };

function AddonTab() {
  const qc = useQueryClient();
  const [insurer, setInsurer] = useState("");
  const [base, setBase] = useState("");
  const list = useQuery({ queryKey: ["addon-memory", "list"], queryFn: () => apiGet<AddonMemory[]>("/calculator/addon-memory") });
  const [edit, setEdit] = useState<string | null>(null);
  const [d, setD] = useState<Draft>({ basis: "percent", rate: "", flat: "", expires: "" });
  const rows = list.data ?? [];
  const insurers = useMemo(() => [...new Set(rows.map((r) => r.insurer))].sort(), [rows]);
  const bases = useMemo(() => [...new Set(rows.map((r) => r.rto_base ?? NO_BASE))].sort(), [rows]);
  const shown = rows.filter((r) => (!insurer || r.insurer === insurer) && (!base || (r.rto_base ?? NO_BASE) === base));
  const groups = useMemo(() => [...new Set(shown.map((r) => r.insurer))].sort().map((n) => [n, shown.filter((r) => r.insurer === n)] as const), [shown]);
  const invalidate = () => qc.invalidateQueries({ queryKey: ["addon-memory"] });
  const save = useMutation({
    mutationFn: (id: string) => apiPut<AddonMemory>(`/calculator/addon-memory/${id}`, { basis: d.basis, rate_percent: d.basis === "percent" ? Number(d.rate) || null : null,
      flat_amount: d.basis === "flat" ? Number(d.flat) || null : null, expires_on: d.expires || null }),
    onSuccess: () => { setEdit(null); invalidate(); toast.success("Saved rate updated"); },
    onError: (e: Error) => toast.error(e.message),
  });
  const del = useMutation({
    mutationFn: (id: string) => apiDelete(`/calculator/addon-memory/${id}`),
    onSuccess: () => { invalidate(); toast.success("Saved rate deleted — it will no longer be applied"); },
    onError: (e: Error) => toast.error(e.message),
  });
  const start = (r: AddonMemory) => { setEdit(r.id); setD({ basis: r.basis, rate: r.rate_percent != null ? String(r.rate_percent) : "", flat: r.flat_amount != null ? String(r.flat_amount) : "", expires: r.expires_on ?? "" }); };

  return (
    <section className="card-soft p-4" data-testid="memory-addons">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <SimpleSelect testId="memory-filter-insurer" className="h-9 w-64" value={insurer} onChange={setInsurer} allLabel="All insurers" placeholder="All insurers" options={insurers.map((n) => ({ value: n, label: n }))} />
        <SimpleSelect testId="memory-filter-rto-base" className="h-9 w-52" value={base} onChange={setBase} allLabel="All RTO Bases" placeholder="All RTO Bases" options={bases.map((b) => ({ value: b, label: b }))} />
        <span className="text-[12px] text-[#64748B]" data-testid="memory-count">{shown.length} saved rate{shown.length === 1 ? "" : "s"}</span>
      </div>
      {list.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !groups.length ? (
        <p className="py-10 text-center text-sm text-muted-foreground" data-testid="memory-empty">No add-on rates saved yet — use Hold &amp; Save on a quotation.</p>
      ) : groups.map(([name, items]) => (
        <div key={name} className="mb-4" data-testid={`memory-group-${slug(name)}`}>
          <h3 className="mb-1.5 text-[14px] font-semibold text-[#0F2747]">{name} <span className="font-normal text-[#64748B]">· {items.length}</span></h3>
          <div className="overflow-x-auto rounded-md border border-[#E2E8F0]">
            <table className="w-full min-w-[980px] text-[12px]">
              <thead className="bg-[#F8FAFC] text-left text-[#475569]"><tr>
                {["Cover / Bundle", "Basis", "Rate / Amount", "Product · Sub category", "Make · Model", "Fuel · Age · Zone · RTO Base", "Expiry", "Saved", ""].map((h) => <th key={h} className="px-2 py-1.5 font-semibold">{h}</th>)}
              </tr></thead>
              <tbody>
                {items.map((r) => {
                  const expired = !!r.expires_on && r.expires_on < today();
                  return (
                    <tr key={r.id} className="border-t border-[#F1F5F9] align-top" data-testid={`memory-row-${r.id}`}>
                      <td className="px-2 py-1.5 font-medium">{r.cover}</td>
                      {edit === r.id ? (
                        <>
                          <td className="px-2 py-1"><SimpleSelect testId="memory-edit-basis" className="h-8 w-28" searchable={false} value={d.basis} onChange={(x) => setD({ ...d, basis: x as AddonBasis })} placeholder="Basis"
                            options={[{ value: "percent", label: "% of IDV" }, { value: "flat", label: "Flat Amount" }]} /></td>
                          <td className="px-2 py-1">{d.basis === "percent"
                            ? <Input data-testid="memory-edit-rate" type="number" step="0.01" className="h-8 w-24" value={d.rate} onChange={(e) => setD({ ...d, rate: e.target.value })} placeholder="%" />
                            : <Input data-testid="memory-edit-flat" type="number" className="h-8 w-24" value={d.flat} onChange={(e) => setD({ ...d, flat: e.target.value })} placeholder="₹" />}</td>
                        </>
                      ) : (
                        <>
                          <td className="px-2 py-1.5">{r.basis === "percent" ? "% of IDV" : "Flat Amount"}</td>
                          <td className="px-2 py-1.5 font-mono" data-testid={`memory-value-${r.id}`}>{r.basis === "percent" ? `${r.rate_percent}%` : inr(r.flat_amount)}</td>
                        </>
                      )}
                      <td className="px-2 py-1.5">{r.product_type}<div className="text-[11px] text-[#64748B]">{r.product_code ?? "—"}</div></td>
                      <td className="px-2 py-1.5">{r.make ?? "—"}<div className="text-[11px] text-[#64748B]">{r.model ?? "—"}</div></td>
                      <td className="px-2 py-1.5 text-[11px]">{r.fuel ?? "—"} · {r.age_band ?? "—"} · {r.zone ? `Zone ${r.zone}` : "—"}<div data-testid={`memory-rto-base-${r.id}`}>RTO Base: {r.rto_base ?? "—"}{r.rto_code ? ` (${r.rto_code})` : ""}</div></td>
                      <td className="px-2 py-1.5">{edit === r.id ? <Input data-testid="memory-edit-expiry" type="date" className="h-8 w-36" value={d.expires} onChange={(e) => setD({ ...d, expires: e.target.value })} />
                        : <span className={cn(expired && "font-semibold text-[#DC2626]")} data-testid={`memory-expiry-${r.id}`}>{r.expires_on ? `${r.expires_on}${expired ? " (expired)" : ""}` : "No expiry"}</span>}</td>
                      <td className="px-2 py-1.5 text-[11px] text-[#64748B]">{new Date(r.saved_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}<div>{r.saved_by_name} · {r.source}</div></td>
                      <td className="whitespace-nowrap px-2 py-1">
                        {edit === r.id ? (
                          <span className="flex gap-1">
                            <Button size="sm" className="h-7 bg-[#16A34A] text-white hover:bg-[#15803D]" data-testid="memory-edit-save" disabled={save.isPending} onClick={() => save.mutate(r.id)}>Save</Button>
                            <Button size="sm" variant="outline" className="h-7" data-testid="memory-edit-cancel" onClick={() => setEdit(null)}>Cancel</Button>
                          </span>
                        ) : (
                          <span className="flex gap-1">
                            <Button size="icon" variant="ghost" className="size-7" aria-label="Edit" data-testid={`memory-edit-${r.id}`} onClick={() => start(r)}><Pencil className="size-3.5" /></Button>
                            <Button size="icon" variant="ghost" className="size-7 text-[#DC2626]" aria-label="Delete" data-testid={`memory-delete-${r.id}`}
                              onClick={() => { if (window.confirm(`Delete the saved ${r.cover} rate for ${r.insurer}?`)) del.mutate(r.id); }}><Trash2 className="size-3.5" /></Button>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </section>
  );
}

function VehicleTab() {
  const qc = useQueryClient();
  const [product, setProduct] = useState("");
  const [q, setQ] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const list = useQuery({ queryKey: ["vehicle-master", "all"], queryFn: () => apiGet<VehicleMasterRow[]>("/calculator/vehicle-master") });
  const rows = (list.data ?? []).filter((r) => (!product || r.product_type === product) && (!q || `${r.make} ${r.model}`.toLowerCase().includes(q.toLowerCase())));
  const products = [...new Set((list.data ?? []).map((r) => r.product_type))].sort();
  const imp = useMutation({
    mutationFn: (f: File) => { const fd = new FormData(); fd.append("file", f); return apiUpload<VehicleImportOut>("/calculator/vehicle-master/import", fd); },
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["vehicle-master"] }); toast.success(`Imported: ${r.added} added, ${r.updated} updated${r.skipped.length ? ` · ${r.skipped.length} skipped` : ""}`); },
    onError: (e: Error) => toast.error(e.message),
  });
  const del = useMutation({
    mutationFn: (id: string) => apiDelete(`/calculator/vehicle-master/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["vehicle-master"] }); toast.success("Vehicle removed from the dropdowns"); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <section className="card-soft p-4" data-testid="memory-vehicles">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <SimpleSelect testId="vehicle-filter-product" className="h-9 w-44" value={product} onChange={setProduct} allLabel="All products" placeholder="All products" options={products.map((p) => ({ value: p, label: p }))} />
        <Input data-testid="vehicle-search" className="h-9 w-56" placeholder="Search make or model" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="text-[12px] text-[#64748B]" data-testid="vehicle-count">{rows.length} vehicles</span>
        <input ref={file} type="file" accept=".xlsx" className="hidden" data-testid="vehicle-import-file" onChange={(e) => { const f = e.target.files?.[0]; if (f) imp.mutate(f); e.target.value = ""; }} />
        <Button data-testid="vehicle-import" variant="outline" className="ml-auto h-9 gap-1.5" disabled={imp.isPending} onClick={() => file.current?.click()}><Upload className="size-4" />{imp.isPending ? "Importing…" : "Import price list (.xlsx)"}</Button>
      </div>
      <p className="mb-2 text-[11px] text-[#64748B]">Sheets: Passenger Cars, Goods Carrying 4W, Three Wheelers (3W), Two Wheelers (2W) · columns Make, Model, Fuel Type, Ex-Showroom Price ("₹ 4.2L - ₹ 5.8L"). Re-importing updates prices; manual entries are kept.</p>
      <div className="max-h-[60vh] overflow-auto rounded-md border border-[#E2E8F0]">
        <table className="w-full text-[12px]">
          <thead className="sticky top-0 bg-[#F8FAFC] text-left text-[#475569]"><tr>{["Product", "Make", "Model", "Fuel", "Ex-showroom (TN approx.)", "Last manual price", "Source", ""].map((h) => <th key={h} className="px-2 py-1.5 font-semibold">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-[#F1F5F9]" data-testid={`vehicle-row-${r.id}`}>
                <td className="px-2 py-1">{r.product_type}</td><td className="px-2 py-1 font-medium">{r.make}</td><td className="px-2 py-1">{r.model}</td><td className="px-2 py-1">{r.fuel ?? "—"}</td>
                <td className="px-2 py-1 font-mono">{r.price_min != null ? `${inr(r.price_min)} – ${inr(r.price_max)}` : "—"}</td>
                <td className="px-2 py-1 font-mono">{inr(r.manual_ex_showroom)}</td>
                <td className="px-2 py-1 text-[11px] text-[#64748B]">{r.source}{r.updated_by_name ? ` · ${r.updated_by_name}` : ""}</td>
                <td className="px-2 py-1"><Button size="icon" variant="ghost" className="size-7 text-[#DC2626]" aria-label="Delete" data-testid={`vehicle-delete-${r.id}`}
                  onClick={() => { if (window.confirm(`Remove ${r.make} ${r.model} from the dropdowns?`)) del.mutate(r.id); }}><Trash2 className="size-3.5" /></Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
