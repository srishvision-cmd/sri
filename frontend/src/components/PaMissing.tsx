import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { eligibleList } from "@/lib/types";
import type { CalcMeta, MasterIn, MasterRow } from "@/lib/types";

const PRODUCTS = ["Two Wheeler", "Private Car", "PCV", "GCV", "Misc D"];
const today = () => new Date().toISOString().slice(0, 10);

function AddPa({ insurer, missing, onDone }: { insurer: string; missing: string[]; onDone: () => void }) {
  const [premium, setPremium] = useState("");
  const [product, setProduct] = useState("");
  const slug = insurer.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const add = useMutation({
    mutationFn: (b: MasterIn) => apiPost<MasterRow>("/calculator/masters/pa_owner_rates", b),
    onSuccess: () => { toast.success(`PA to Owner ₹${premium} added for ${insurer}${product ? ` · ${product}` : " · all products"}`); setPremium(""); onDone(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select data-testid={`pa-missing-product-${slug}`} className="h-8 rounded-md border border-input bg-white px-2 text-[13px]" value={product} onChange={(e) => setProduct(e.target.value)}>
        <option value="">All products</option>{missing.map((p) => <option key={p} value={p}>{p}</option>)}</select>
      <Input data-testid={`pa-missing-premium-${slug}`} type="number" min={1} placeholder="₹ premium" className="h-8 w-28 text-[13px]" value={premium} onChange={(e) => setPremium(e.target.value)} />
      <Button size="sm" className="h-8" data-testid={`pa-missing-add-${slug}`} disabled={!(Number(premium) > 0) || add.isPending}
        onClick={() => add.mutate({ data: { insurer, product_type: product || null, premium: Number(premium) }, effective_from: today(), active: true })}><Plus className="size-3.5" /> Add</Button>
    </div>
  );
}

/** Insurers (active, enabled for the product) that still have no PA to Owner rate in force — quick add per insurer. */
export function PaMissing({ meta }: { meta: CalcMeta }) {
  const qc = useQueryClient();
  const rows = useQuery({ queryKey: ["calc-master", "pa_owner_rates"], queryFn: () => apiGet<MasterRow[]>("/calculator/masters/pa_owner_rates") });
  const t = today();
  const live = (rows.data ?? []).filter((r) => r.active && r.effective_from <= t && (!r.effective_to || r.effective_to >= t));
  const covered = (ins: string, p: string) => live.some((r) => r.data.insurer === ins && (!r.data.product_type || r.data.product_type === p));
  const list = meta.insurers.filter((i) => i.status === "active").map((i) => {
    const relevant = PRODUCTS.filter((p) => { const l = eligibleList(meta.eligibility, p, null); return l === null || l.includes(i.name); });
    return { name: i.name, missing: relevant.filter((p) => !covered(i.name, p)) };
  }).filter((x) => x.missing.length > 0);
  const done = () => { qc.invalidateQueries({ queryKey: ["calc-master", "pa_owner_rates"] }); qc.invalidateQueries({ queryKey: ["calc-rate-coverage"] }); };

  return (
    <section className="mb-3 rounded-lg border border-blue-100 bg-white" data-testid="pa-missing">
      <div className="flex flex-wrap items-center gap-2 border-b border-blue-100 px-3 py-2">
        {list.length ? <AlertTriangle className="size-4 text-[#D97706]" /> : <CheckCircle2 className="size-4 text-[#16A34A]" />}
        <b className="text-sm">Insurers missing PA to Owner rates</b>
        <span className="rounded-full bg-[#FEF3C7] px-2 text-[11px] font-semibold text-[#92400E]" data-testid="pa-missing-count">{rows.isLoading ? "…" : list.length}</span>
        <span className="text-[11px] text-slate-500">Without a rate, Calculate Premium shows these insurers as Incomplete when PA to Owner is ticked.</span>
      </div>
      {!rows.isLoading && list.length === 0 && <p className="px-3 py-3 text-sm text-slate-500" data-testid="pa-missing-none">Every active insurer has a PA to Owner rate in force.</p>}
      {list.length > 0 && (
        <div className="max-h-[420px] overflow-auto">
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 z-10 bg-[#F8FAFC] text-left text-[11px] text-slate-500"><tr><th className="px-3 py-1.5 font-medium">Insurer</th><th className="px-3 py-1.5 font-medium">Missing for</th><th className="px-3 py-1.5 font-medium">Quick add</th></tr></thead>
            <tbody>{list.map((x) => (
              <tr key={x.name} className="border-t border-blue-50" data-testid={`pa-missing-row-${x.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>
                <td className="px-3 py-1.5 font-medium">{x.name}</td>
                <td className="px-3 py-1.5 text-[12px] text-slate-600">{x.missing.length === PRODUCTS.length ? "All products" : x.missing.join(", ")}</td>
                <td className="px-3 py-1.5"><AddPa key={x.missing.join()} insurer={x.name} missing={x.missing} onDone={done} /></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
