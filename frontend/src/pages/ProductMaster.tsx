import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Boxes, GitMerge, Pencil, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SimpleSelect } from "@/components/SimpleSelect";
import { DocRulesEditor } from "@/components/DocRulesEditor";
import { apiGet, apiPatch, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { DismissIn, DuplicatePair, ProductMergeIn, ProductMergeOut, ProductIn, ProductMasterList, ProductMasterRow, ProductPatch } from "@/lib/types";

const SRC: Record<string, string> = { builtin: "Built-in", auto: "Auto (from documents)", admin: "Added by Admin" };

/** Admin Product Master: built-in commission products (read-only) + products added by Admin or created automatically from policy documents. */
export default function ProductMaster() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["product-master"], queryFn: () => apiGet<ProductMasterList>("/product-master") });
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "custom" | "builtin" | "inactive">("all");
  const [edit, setEdit] = useState<ProductMasterRow | "new" | null>(null);
  const [merge, setMerge] = useState<ProductMasterRow | null>(null);
  const done = (msg: string) => { for (const k of ["product-master", "product-master-dups", "meta", "product-remap", "policies", "commission-masters"]) qc.invalidateQueries({ queryKey: [k] }); toast.success(msg); };
  const dups = useQuery({ queryKey: ["product-master-dups"], queryFn: () => apiGet<DuplicatePair[]>("/product-master/duplicates") });
  const quickMerge = useMutation({
    mutationFn: (p: { from: ProductMasterRow; into: ProductMasterRow }) => apiPost<ProductMergeOut>(`/product-master/${p.from.id}/merge`, { target: p.into.id ?? p.into.name } satisfies ProductMergeIn),
    onSuccess: (r, p) => done(`Merged "${p.from.name}" into "${p.into.name}" — ${r.moved} polic${r.moved === 1 ? "y" : "ies"} moved`), onError: (e) => toast.error(errorMessage(e)),
  });
  const dismiss = useMutation({
    mutationFn: (p: DuplicatePair) => apiPost<{ ok: boolean }>("/product-master/duplicates/dismiss", { a: p.a.id ?? p.a.name, b: p.b.id ?? p.b.name } satisfies DismissIn),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["product-master-dups"] }), onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = useMutation({
    mutationFn: (r: ProductMasterRow) => apiPatch<ProductMasterRow>(`/product-master/${r.id}`, { active: !r.active } satisfies ProductPatch),
    onSuccess: (r) => done(`${r.name} ${r.active ? "activated" : "deactivated"}`), onError: (e) => toast.error(errorMessage(e)),
  });
  const rows = useMemo(() => (list.data?.rows ?? []).filter((r) =>
    (show === "all" || (show === "custom" ? !r.builtin : show === "builtin" ? r.builtin : !r.active)) && (!q || `${r.name} ${r.product_type}`.toLowerCase().includes(q.toLowerCase()))), [list.data, show, q]);
  const counts = { all: list.data?.rows.length ?? 0, custom: list.data?.rows.filter((r) => !r.builtin).length ?? 0, builtin: list.data?.rows.filter((r) => r.builtin).length ?? 0, inactive: list.data?.rows.filter((r) => !r.active).length ?? 0 };

  return (
    <div className="space-y-5 animate-rise">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-heading text-[26px] font-medium tracking-tight text-[#0B1B3F]">Product Master</h2>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">Every policy is linked to a product here. Products read on policy documents with no confident match are added automatically (same product for case and spelling variants) — rename, re-type, deactivate or merge duplicates below. Built-in products drive the commission grid and are read-only.</p>
        </div>
        <Button onClick={() => setEdit("new")} data-testid="pm-add" className="rounded-full bg-[#1D3FD1] px-5 text-white hover:bg-[#1733B0]"><Plus className="size-4" /> Add product</Button>
      </div>
      {!!dups.data?.length && (
        <section className="nx-card p-4" data-testid="pm-dups">
          <h3 className="text-[13px] font-semibold uppercase tracking-[0.06em] text-[#0B1B3F]">Possible duplicates ({dups.data.length})</h3>
          <p className="mb-3 text-xs text-muted-foreground">Similar names — check and merge with one tap. Nothing merges on its own.</p>
          <div className="grid gap-3 xl:grid-cols-2">
            {dups.data.map((p) => {
              const k = `${p.a.id ?? p.a.name}-${p.b.id ?? p.b.name}`;
              const side = (r: ProductMasterRow) => (
                <div className="min-w-0 flex-1 rounded-lg border border-[#E6ECF7] bg-[#FAFBFE] px-3 py-2">
                  <p className="truncate text-[13px] font-semibold text-[#0B1B3F]" title={r.name}>{r.name}</p>
                  <p className="text-[11px] text-muted-foreground">{r.product_type} · {r.policies} polic{r.policies === 1 ? "y" : "ies"}{r.builtin ? " · built-in" : ""}</p>
                </div>);
              return (
                <div key={k} className="rounded-xl border border-[#BFD0FA] bg-white p-3" data-testid={`pm-dup-${k}`}>
                  <div className="flex items-stretch gap-2">{side(p.a)}<span className="self-center rounded-full bg-[#EEF2FF] px-2 py-0.5 text-[11px] font-semibold text-[#1D3FD1]">{p.score}%</span>{side(p.b)}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button size="sm" disabled={quickMerge.isPending} onClick={() => quickMerge.mutate({ from: p.a, into: p.b })} data-testid={`pm-dup-merge-${k}`}
                      className="rounded-full bg-[#1D3FD1] text-white hover:bg-[#1733B0]"><GitMerge className="size-3.5" /> Merge into "{p.b.name.length > 28 ? `${p.b.name.slice(0, 28)}…` : p.b.name}"</Button>
                    {!p.b.builtin && <Button size="sm" variant="outline" disabled={quickMerge.isPending} onClick={() => quickMerge.mutate({ from: p.b, into: p.a })} data-testid={`pm-dup-merge-rev-${k}`} className="rounded-full">Keep the left one</Button>}
                    <Button size="sm" variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate(p)} data-testid={`pm-dup-dismiss-${k}`} className="ml-auto">Not a duplicate</Button>
                  </div>
                </div>);
            })}
          </div>
        </section>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {(["all", "custom", "builtin", "inactive"] as const).map((k) => (
          <button key={k} type="button" data-testid={`pm-tab-${k}`} onClick={() => setShow(k)}
            className={cn("rounded-full border px-4 py-1.5 text-[13px] transition-colors duration-150", show === k ? "border-[#1D3FD1] bg-[#1D3FD1] font-semibold text-white" : "border-[#DCE4F5] bg-white text-[#334155] hover:bg-[#EEF2FF]")}>
            {{ all: "All", custom: "Added & auto", builtin: "Built-in", inactive: "Inactive" }[k]} ({counts[k]})
          </button>))}
        <div className="relative ml-auto w-64"><Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search product or type" className="pl-8" data-testid="pm-search" /></div>
      </div>
      <div className="nx-card overflow-x-auto p-2">
        <table className="w-full min-w-[820px] text-[13px]" data-testid="pm-table">
          <thead className="text-left text-[11px] uppercase tracking-[0.04em] text-[#475569]">
            <tr className="bg-[#F5F7FC]">{["Product", "Product type", "Source", "Policies", "Status", ""].map((h, i) => <th key={h || i} className="px-4 py-2.5 font-medium first:rounded-l-lg last:rounded-r-lg">{h}</th>)}</tr>
          </thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">Loading…</td></tr>}
            {rows.map((r, i) => (
              <tr key={r.id ?? r.name} data-testid={`pm-row-${r.id ?? r.name}`} className={cn("transition-colors duration-150 hover:bg-[#EEF2FF]/60", i % 2 === 1 && "bg-[#FAFBFE]", !r.active && "text-muted-foreground")}>
                <td className="px-4 py-2.5 font-medium text-[#0B1B3F]" data-testid={`pm-name-${r.id ?? r.name}`}>{r.name}{r.aliases > 1 && <span className="ml-2 text-[11px] font-normal text-muted-foreground">{r.aliases} spellings</span>}</td>
                <td className="px-4 py-2.5">{r.product_type}</td>
                <td className="px-4 py-2.5"><span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", r.builtin ? "bg-[#F1F5F9] text-[#475569]" : r.source === "auto" ? "bg-[#EEF2FF] text-[#1D3FD1]" : "bg-emerald-50 text-emerald-700")}>{SRC[r.source] ?? r.source}</span></td>
                <td className="px-4 py-2.5 tabular" data-testid={`pm-policies-${r.id ?? r.name}`}>{r.policies.toLocaleString("en-IN")}</td>
                <td className="px-4 py-2.5">{r.active ? <span className="text-emerald-700">Active</span> : <span className="text-amber-700">Inactive</span>}</td>
                <td className="px-4 py-2.5 text-right">
                  {!r.builtin && <div className="flex justify-end gap-1.5">
                    <Button size="sm" variant="outline" onClick={() => setEdit(r)} data-testid={`pm-edit-${r.id}`}><Pencil className="size-3.5" /> Edit</Button>
                    <Button size="sm" variant="outline" onClick={() => setMerge(r)} data-testid={`pm-merge-${r.id}`}><GitMerge className="size-3.5" /> Merge</Button>
                    <Button size="sm" variant="ghost" disabled={toggle.isPending} onClick={() => toggle.mutate(r)} data-testid={`pm-toggle-${r.id}`}>{r.active ? "Deactivate" : "Activate"}</Button>
                  </div>}
                </td>
              </tr>))}
            {!list.isLoading && !rows.length && <tr><td colSpan={6} className="px-4 py-8 text-center text-muted-foreground"><Boxes className="mx-auto mb-1 size-5" />No products here.</td></tr>}
          </tbody>
        </table>
      </div>
      <DocRulesEditor />
      {edit && <EditDialog row={edit === "new" ? null : edit} types={list.data?.types ?? []} onClose={() => setEdit(null)} onDone={done} />}
      {merge && <MergeDialog row={merge} rows={(list.data?.rows ?? []).filter((r) => r.active && (r.id ?? r.name) !== merge.id)} onClose={() => setMerge(null)} onDone={done} />}
    </div>
  );
}

function EditDialog({ row, types, onClose, onDone }: { row: ProductMasterRow | null; types: string[]; onClose: () => void; onDone: (m: string) => void }) {
  const [name, setName] = useState(row?.name ?? "");
  const [type, setType] = useState(row?.product_type ?? "");
  const save = useMutation({
    mutationFn: () => row ? apiPatch<ProductMasterRow>(`/product-master/${row.id}`, { name, product_type: type } satisfies ProductPatch) : apiPost<ProductMasterRow>("/product-master", { name, product_type: type } satisfies ProductIn),
    onSuccess: (r) => { onDone(row ? `Saved ${r.name}${row.name !== r.name ? ` — ${r.policies} polic${r.policies === 1 ? "y" : "ies"} now show the new name` : ""}` : `Added ${r.name}`); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="pm-edit-dialog" className="sm:max-w-md">
        <DialogHeader><DialogTitle>{row ? "Edit product" : "Add product"}</DialogTitle>
          {row && <DialogDescription>Renaming updates the product on its {row.policies} linked polic{row.policies === 1 ? "y" : "ies"}; nothing else on them changes.</DialogDescription>}</DialogHeader>
        <label className="text-sm font-medium">Product name<Input value={name} onChange={(e) => setName(e.target.value)} data-testid="pm-edit-name" className="mt-1" /></label>
        <div className="text-sm font-medium">Product type
          <Input list="pm-types" value={type} onChange={(e) => setType(e.target.value)} placeholder="Pick or type a product type" data-testid="pm-edit-type" className="mt-1" />
          <datalist id="pm-types">{types.map((t) => <option key={t} value={t} />)}</datalist></div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={name.trim().length < 2 || type.trim().length < 2 || save.isPending} onClick={() => save.mutate()} data-testid="pm-edit-save" className="bg-[#1D3FD1] text-white hover:bg-[#1733B0]">{save.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MergeDialog({ row, rows, onClose, onDone }: { row: ProductMasterRow; rows: ProductMasterRow[]; onClose: () => void; onDone: (m: string) => void }) {
  const [target, setTarget] = useState("");
  const go = useMutation({
    mutationFn: () => apiPost<ProductMergeOut>(`/product-master/${row.id}/merge`, { target } satisfies ProductMergeIn),
    onSuccess: (r) => { onDone(`Merged — ${r.moved} polic${r.moved === 1 ? "y" : "ies"} moved`); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const name = rows.find((r) => (r.id ?? r.name) === target)?.name;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="pm-merge-dialog" className="sm:max-w-md">
        <DialogHeader><DialogTitle>Merge duplicate product</DialogTitle>
          <DialogDescription>"{row.name}" ({row.policies} polic{row.policies === 1 ? "y" : "ies"}) is merged into the product you pick: its policies move there and future documents with its spellings map there.</DialogDescription></DialogHeader>
        <SimpleSelect value={target} onChange={setTarget} placeholder="Merge into…" testId="pm-merge-target" className="w-full" searchable
          options={rows.map((r) => ({ value: r.id ?? r.name, label: `${r.name} · ${r.product_type}${r.builtin ? " (built-in)" : ""}` }))} />
        {name && <p className="text-sm text-muted-foreground" data-testid="pm-merge-preview">{row.policies} polic{row.policies === 1 ? "y" : "ies"} will show <b className="text-foreground">{name}</b>. "{row.name}" is removed from the list.</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!target || go.isPending} onClick={() => go.mutate()} data-testid="pm-merge-confirm" className="bg-[#1D3FD1] text-white hover:bg-[#1733B0]">{go.isPending ? "Merging…" : "Merge"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
