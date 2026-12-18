import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileCheck2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiGet, apiPut } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { CalcMeta, DocRule, DocRules } from "@/lib/types";

const SLOT_ORDER = ["rc", "previous_policy", "staff_bus_permit", "pan", "aadhaar", "permit", "fitness", "puc", "invoice", "other"];
type Need = "required" | "optional" | "none";

/** Admin: product-wise documents for the Quick Quote Request (required ones block sending, optional ones are only shown to Backoffice). */
export function DocRulesEditor() {
  const qc = useQueryClient();
  const meta = useQuery({ queryKey: ["calc-meta"], queryFn: () => apiGet<CalcMeta>("/calculator/meta") });
  const q = useQuery({ queryKey: ["doc-rules"], queryFn: () => apiGet<DocRules>("/doc-rules") });
  const [rules, setRules] = useState<Record<string, DocRule>>({});
  const [maxMb, setMaxMb] = useState("15");
  const [add, setAdd] = useState("");
  useEffect(() => { if (q.data) { setRules(q.data.rules); setMaxMb(String(q.data.max_upload_mb)); } }, [q.data]);
  const save = useMutation({
    mutationFn: () => apiPut<DocRules>("/doc-rules", { rules, slots: {}, max_upload_mb: Number(maxMb) || 15 } satisfies DocRules),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["doc-rules"] }); toast.success("Document requirements saved"); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const need = (k: string, s: string): Need => (rules[k]?.required.includes(s) ? "required" : rules[k]?.optional.includes(s) ? "optional" : "none");
  const setNeed = (k: string, s: string, n: Need) => setRules((r) => {
    const cur = r[k] ?? { required: [], optional: [] };
    const strip = (l: string[]) => l.filter((x) => x !== s);
    return { ...r, [k]: { required: n === "required" ? [...strip(cur.required), s] : strip(cur.required), optional: n === "optional" ? [...strip(cur.optional), s] : strip(cur.optional) } };
  });
  const keys = Object.keys(rules);
  const options = [...(meta.data?.products ?? []), ...Object.values(meta.data?.product_subcategories ?? {}).flat()].filter((p) => !keys.includes(p));
  const label = (s: string) => q.data?.slots[s] ?? s;

  return (
    <section className="nx-card p-4" data-testid="doc-rules-editor">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <FileCheck2 className="size-4 text-[#1D3FD1]" />
        <h3 className="text-[13px] font-semibold uppercase tracking-[0.06em] text-[#0B1B3F]">Quick Quote documents by product</h3>
        <span className="text-xs text-muted-foreground">Required documents block sending; optional ones are shown to Backoffice as missing. A product type (e.g. PCV - Staff Bus) overrides its product.</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-[12px]" data-testid="doc-rules-table">
          <thead><tr className="bg-[#F5F7FC] text-left text-[11px] uppercase tracking-[0.04em] text-[#475569]">
            <th className="rounded-l-lg px-3 py-2 font-medium">Product</th>{SLOT_ORDER.map((s) => <th key={s} className="px-2 py-2 font-medium">{label(s)}</th>)}<th className="rounded-r-lg" /></tr></thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k} className="border-b border-[#EEF2F7]" data-testid={`doc-rule-${k}`}>
                <td className="px-3 py-1.5 font-medium text-[#0B1B3F]">{k}</td>
                {SLOT_ORDER.map((s) => (
                  <td key={s} className="px-1 py-1.5">
                    <select value={need(k, s)} onChange={(e) => setNeed(k, s, e.target.value as Need)} data-testid={`doc-rule-${k}-${s}`}
                      className={cn("h-7 rounded border px-1 text-[11px]", need(k, s) === "required" ? "border-red-300 bg-red-50 text-red-700" : need(k, s) === "optional" ? "border-[#BFD0FA] bg-[#EEF2FF] text-[#1D3FD1]" : "border-input bg-white text-muted-foreground")}>
                      <option value="required">Required</option><option value="optional">Optional</option><option value="none">—</option>
                    </select>
                  </td>))}
                <td className="px-2"><button type="button" aria-label={`Remove ${k}`} data-testid={`doc-rule-remove-${k}`} className="text-muted-foreground hover:text-red-600"
                  onClick={() => setRules((r) => { const n = { ...r }; delete n[k]; return n; })}><Trash2 className="size-3.5" /></button></td>
              </tr>))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <SimpleSelect value={add} onChange={setAdd} placeholder="Add a product / product type" testId="doc-rule-add-select" className="w-64" searchable options={options.map((p) => ({ value: p, label: p }))} />
        <Button size="sm" variant="outline" disabled={!add} data-testid="doc-rule-add" onClick={() => { setRules((r) => ({ ...r, [add]: { required: ["rc"], optional: ["previous_policy"] } })); setAdd(""); }}><Plus className="size-3.5" /> Add</Button>
        <label className="ml-auto flex items-center gap-2 text-[12px]">Max file size (MB)
          <Input value={maxMb} onChange={(e) => setMaxMb(e.target.value.replace(/\D/g, ""))} className="h-8 w-16" data-testid="doc-rule-max-mb" /></label>
        <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()} data-testid="doc-rules-save" className="rounded-full bg-[#1D3FD1] px-5 text-white hover:bg-[#1733B0]">{save.isPending ? "Saving…" : "Save"}</Button>
      </div>
    </section>
  );
}
