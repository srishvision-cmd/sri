import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiDelete, apiGet, apiPost } from "@/lib/api";
import { useAgentOptions } from "@/lib/auth";
import { MultiSelect } from "@/components/MultiSelect";
import { errorMessage } from "@/lib/fields";
import type { CalcMeta, InspMethod, InspectionRule, InspectionRuleIn } from "@/lib/types";

const PRODUCTS = ["All", "Two Wheeler", "Private Car", "PCV", "GCV", "Misc D"];
const COND = { always: "Always", break_in: "Only when previous policy has expired (break-in)", never: "Never" } as const;
const METHOD: Record<InspMethod, string> = { self: "Self-inspection photos", app: "Insurance company app / link only", vendor: "Vendor inspection (Backoffice arranges)", waiver: "Inspection waiver" };
const OPTS: [InspMethod, string][] = [["self", "Self Inspection"], ["vendor", "Vendor Inspection"], ["app", "Inspection Link"], ["waiver", "Inspection Waiver"]];
const VIEWS = "Front, Rear, Left side, Right side, Dashboard / Odometer, Chassis / Engine No.";
const blank = (): InspectionRuleIn & { viewsText: string } => ({ insurer: "", product_type: "All", condition: "break_in", method: "self", min_photos: 6, max_photos: 14, views: [], notes: "", options: ["self", "vendor", "app"], option_users: {}, viewsText: VIEWS });

/** Admin: per insurer + product — when inspection is needed and how (self photos 6–14 / insurer app only). No rule = Backoffice confirms per case. */
export default function InspectionRules() {
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ["inspection-rules"], queryFn: () => apiGet<InspectionRule[]>("/inspection-rules") });
  const meta = useQuery({ queryKey: ["calc-meta"], queryFn: () => apiGet<CalcMeta>("/calculator/meta") });
  const agents = useAgentOptions(true);
  const agentLabel = (id: string) => { const a = agents.data?.find((x) => x.id === id); return a ? `${a.full_name} (${a.username})` : id; };
  const agentByLabel = new Map((agents.data ?? []).map((a) => [`${a.full_name} (${a.username})`, a.id]));
  const [f, setF] = useState(blank());
  const [editId, setEditId] = useState("");
  const save = useMutation({
    mutationFn: () => apiPost<InspectionRule>(`/inspection-rules${editId ? `?id=${editId}` : ""}`, { ...f, views: f.viewsText.split(",").map((x) => x.trim()).filter(Boolean) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inspection-rules"] }); toast.success("Inspection rule saved"); setF(blank()); setEditId(""); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({ mutationFn: (id: string) => apiDelete(`/inspection-rules/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ["inspection-rules"] }), onError: (e) => toast.error(errorMessage(e)) });
  const sel = "h-9 w-full rounded-md border border-input bg-white px-2 text-sm";
  return (
    <div className="space-y-4" data-testid="inspection-rules-page">
      <div>
        <h2 className="font-heading text-2xl font-bold text-[#0F2747]">Inspection Rules</h2>
        <p className="text-sm text-muted-foreground">Set for each insurance company and product whether inspection is needed and how. A product rule beats the company's "All products" rule. With no rule, Backoffice confirms with the insurer case by case — nothing is assumed.</p>
      </div>
      <section className="grid gap-3 rounded-xl border border-border bg-white p-4 md:grid-cols-4" data-testid="inspection-rule-form">
        <div className="space-y-1"><Label className="text-xs">Insurance company</Label>
          <select data-testid="insp-rule-insurer" className={sel} value={f.insurer} onChange={(e) => setF({ ...f, insurer: e.target.value })}><option value="">Select…</option>{(meta.data?.insurers ?? []).map((i) => <option key={i.name}>{i.name}</option>)}</select></div>
        <div className="space-y-1"><Label className="text-xs">Product</Label>
          <select data-testid="insp-rule-product" className={sel} value={f.product_type} onChange={(e) => setF({ ...f, product_type: e.target.value })}>{PRODUCTS.map((p) => <option key={p} value={p}>{p === "All" ? "All products" : p}</option>)}</select></div>
        <div className="space-y-1"><Label className="text-xs">Inspection needed</Label>
          <select data-testid="insp-rule-condition" className={sel} value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value as InspectionRuleIn["condition"] })}>{Object.entries(COND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="space-y-1"><Label className="text-xs">How</Label>
          <select data-testid="insp-rule-method" className={sel} disabled={f.condition === "never"} value={f.method} onChange={(e) => setF({ ...f, method: e.target.value as InspectionRuleIn["method"] })}>{Object.entries(METHOD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        {f.method === "self" && f.condition !== "never" && <>
          <div className="space-y-1"><Label className="text-xs">Min photos (6–14)</Label><Input data-testid="insp-rule-min" type="number" min={6} max={14} value={f.min_photos} onChange={(e) => setF({ ...f, min_photos: Number(e.target.value) })} /></div>
          <div className="space-y-1"><Label className="text-xs">Max photos (6–14)</Label><Input data-testid="insp-rule-max" type="number" min={6} max={14} value={f.max_photos} onChange={(e) => setF({ ...f, max_photos: Number(e.target.value) })} /></div>
          <div className="space-y-1 md:col-span-2"><Label className="text-xs">Required views (comma separated, as per insurer guidelines)</Label><Input data-testid="insp-rule-views" value={f.viewsText} onChange={(e) => setF({ ...f, viewsText: e.target.value })} /></div>
        </>}
        <div className="space-y-2 rounded-lg border border-[#FED7AA] bg-[#FFF7ED] p-3 md:col-span-4" data-testid="insp-rule-options">
          <Label className="text-xs font-semibold text-[#9A3412]">Inspection types partners can choose when "Policy Expired" is Yes (Quick Quote Request)</Label>
          <div className="grid gap-2 md:grid-cols-2">
            {OPTS.map(([k, l]) => { const on = f.options.includes(k); const users = f.option_users[k] ?? []; return (
              <div key={k} className="flex flex-wrap items-center gap-2 rounded-md bg-white p-2" data-testid={`insp-rule-opt-${k}`}>
                <label className="flex min-w-40 items-center gap-2 text-sm"><input type="checkbox" data-testid={`insp-rule-opt-${k}-on`} checked={on}
                  onChange={(e) => setF({ ...f, options: e.target.checked ? [...f.options, k] : f.options.filter((x) => x !== k) })} />{l}</label>
                {on && <MultiSelect testId={`insp-rule-opt-${k}-users`} className="min-w-56 flex-1" options={(agents.data ?? []).map((a) => `${a.full_name} (${a.username})`)} value={users.map(agentLabel)}
                  onChange={(xs) => setF({ ...f, option_users: { ...f.option_users, [k]: xs.map((x) => agentByLabel.get(x) ?? x) } })} placeholder="All partners" countLabel="partners" />}
              </div>); })}
          </div>
          <p className="text-[11px] text-[#9A3412]">Leave the partner list empty to allow every partner; pick partners to limit that type to them only.</p>
        </div>
        <div className="space-y-1 md:col-span-3"><Label className="text-xs">Notes</Label><Input data-testid="insp-rule-notes" value={f.notes ?? ""} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
        <div className="flex items-end gap-2">
          <Button data-testid="insp-rule-save" disabled={!f.insurer || save.isPending} onClick={() => save.mutate()}><Plus className="size-4" /> {editId ? "Save changes" : "Add rule"}</Button>
          {editId && <Button variant="outline" onClick={() => { setF(blank()); setEditId(""); }}>Cancel</Button>}
        </div>
      </section>
      <div className="overflow-x-auto rounded-xl border border-border bg-white">
        <table className="w-full text-sm" data-testid="inspection-rules-table">
          <thead className="bg-[#F8FAFC] text-left text-xs text-muted-foreground"><tr>{["Insurance company", "Product", "Inspection needed", "How", "Partner choices (policy expired)", "Photos", "Views", "Updated", ""].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {rules.data?.length === 0 && <tr><td colSpan={9} className="py-10 text-center text-muted-foreground" data-testid="inspection-rules-empty"><ShieldCheck className="mx-auto mb-1 size-6" />No rules yet — every inspection is confirmed by Backoffice.</td></tr>}
            {rules.data?.map((r) => (
              <tr key={r.id} className="border-t border-border/60" data-testid={`insp-rule-${r.id}`}>
                <td className="px-3 py-2 font-medium">{r.insurer}</td><td className="px-3 py-2">{r.product_type === "All" ? "All products" : r.product_type}</td>
                <td className="px-3 py-2">{COND[r.condition]}</td><td className="px-3 py-2">{r.condition === "never" ? "—" : METHOD[r.method]}</td>
                <td className="px-3 py-2 text-xs" data-testid={`insp-rule-options-${r.id}`}>{(r.options ?? []).map((o) => `${OPTS.find(([k]) => k === o)?.[1]}${r.option_users?.[o]?.length ? ` (${r.option_users[o].length} partner${r.option_users[o].length > 1 ? "s" : ""})` : ""}`).join(", ") || "—"}</td>
                <td className="px-3 py-2">{r.method === "self" && r.condition !== "never" ? `${r.min_photos}–${r.max_photos}` : "—"}</td>
                <td className="max-w-64 px-3 py-2 text-xs">{r.method === "self" && r.condition !== "never" ? r.views.join(", ") : "—"}</td>
                <td className="px-3 py-2 text-xs text-muted-foreground">{r.updated_by_name}</td>
                <td className="whitespace-nowrap px-3 py-2">
                  <Button size="icon" variant="ghost" aria-label="Edit" data-testid={`insp-rule-edit-${r.id}`} onClick={() => { setEditId(r.id); setF({ ...r, options: r.options ?? ["self", "vendor", "app"], option_users: r.option_users ?? {}, viewsText: r.views.join(", ") }); }}><Pencil className="size-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label="Delete" data-testid={`insp-rule-delete-${r.id}`} onClick={() => del.mutate(r.id)}><Trash2 className="size-4 text-red-600" /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
