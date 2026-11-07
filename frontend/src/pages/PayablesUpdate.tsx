import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Copy, Download, FileUp, History, Shuffle, ListChecks, Minus, Plus, RotateCcw, Save, Star, TriangleAlert, Trash2, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SimpleSelect } from "@/components/SimpleSelect";
import { useCommissionMasters } from "@/components/RuleDialog";
import { apiDelete, apiGet, apiPost, apiPut, apiUpload } from "@/lib/api";
import { useAgentOptions, useBrokers } from "@/lib/auth";
import { errorMessage } from "@/lib/fields";
import { productLabel } from "@/lib/productNames";
import { cn } from "@/lib/utils";
import type { AgentOption, AutoBatch, CardApplyOut, CardCeiling, CardRow, CopyMonthOut, GroupMoveOut, PartnerUploadOut, RateCardIn, RateCardView } from "@/lib/types";

const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const blankCard = (): RateCardIn => ({ name: "New card", description: null, insurer: null, broker_id: null, valid_from: `${today().slice(0, 7)}-01`, is_default: false, rows: [], partner_ids: [], overrides: {} });
const num = (v: string) => (v === "" ? null : Number(v));
const rowKey = (r: { insurer?: string | null; product_type: string; product: string | null; business_type?: string | null }) => `${r.insurer ?? ""}|${r.product_type}|${r.product ?? ""}|${r.business_type ?? ""}`;
const BUSINESS = ["New", "Renewal", "Rollover", "Used"];

/** Payable cell above the receivable of any rule it covers (lowest receivable) → red; needs a reason. */
function over(r: CardRow, c?: CardCeiling) {
  if (!c || r.mode !== "rate") return { od: false, tp: false, net: false };
  const gt = (v: number | null, lim?: number | null) => v != null && lim != null && v > lim;
  return { od: gt(r.od_percent, c.od_min), tp: gt(r.tp_percent, c.tp_min), net: gt(r.net_percent, c.net_min) };
}

function RatesTable({ rows, onChange, ceilings, testPrefix, productTypes }: {
  rows: CardRow[]; onChange: (rows: CardRow[]) => void; ceilings: CardCeiling[]; testPrefix: string; productTypes: Record<string, string[]>;
}) {
  const [addType, setAddType] = useState("");
  const [addProduct, setAddProduct] = useState("");
  const [addBiz, setAddBiz] = useState("");
  const set = (i: number, patch: Partial<CardRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const ceil = (r: CardRow) => ceilings.find((c) => rowKey(c) === rowKey(r));
  const cell = (i: number, k: "od_percent" | "tp_percent" | "net_percent" | "margin", bad = false) => (
    <Input type="number" step="0.01" value={rows[i][k] ?? ""} onChange={(e) => set(i, { [k]: num(e.target.value) } as Partial<CardRow>)}
      className={cn("h-8 w-20 font-mono", bad && "border-red-500 bg-red-50 text-red-700")} data-testid={`${testPrefix}-${k}-${i}`} />
  );
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-sm" data-testid={`${testPrefix}-table`}>
          <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
            <tr><th className="px-3 py-2">Product type</th><th className="px-2">Product</th><th className="px-2">Business</th><th className="px-2">Cell holds</th><th className="px-2">Payable OD %</th><th className="px-2">Payable TP %</th><th className="px-2">Payable Net %</th><th className="px-2">Points below receivable</th><th className="px-2">Receivable (ceiling)</th><th /></tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={10} className="px-3 py-4 text-center text-xs text-muted-foreground">No products yet — add one below.</td></tr>}
            {rows.map((r, i) => {
              const c = ceil(r);
              const o = over(r, c);
              return (
                <tr key={rowKey(r)} className="border-t border-border/60" data-testid={`${testPrefix}-row-${i}`}>
                  <td className="px-3 py-2 font-medium">{r.product_type}{r.insurer && <div className="text-[11px] font-normal text-muted-foreground">{r.insurer} only</div>}</td>
                  <td className="px-2">{r.product ? productLabel(r.product) : `All ${r.product_type}`}</td>
                  <td className="px-2" data-testid={`${testPrefix}-business-${i}`}>{r.business_type ?? <span className="text-muted-foreground">All</span>}</td>
                  <td className="px-2">
                    <SimpleSelect value={r.mode} onChange={(v) => set(i, { mode: v as CardRow["mode"] })} options={[{ value: "rate", label: "Payable %" }, { value: "margin", label: "Points below receivable" }]} placeholder="Cell holds" testId={`${testPrefix}-mode-${i}`} className="w-48" />
                  </td>
                  {r.mode === "rate" ? <><td className="px-2">{cell(i, "od_percent", o.od)}</td><td className="px-2">{cell(i, "tp_percent", o.tp)}</td><td className="px-2">{cell(i, "net_percent", o.net)}</td><td className="px-2 text-xs text-muted-foreground">—</td></>
                    : <><td className="px-2 text-xs text-muted-foreground" colSpan={3}>receivable of each rule − points</td><td className="px-2">{cell(i, "margin")}</td></>}
                  <td className="max-w-64 px-2 text-xs" data-testid={`${testPrefix}-ceiling-${i}`}>
                    <span className={cn(o.od || o.tp || o.net ? "font-semibold text-red-700" : "text-muted-foreground")}>{c ? `${c.text} · ${c.rules} rules` : "—"}</span>
                    {(o.od || o.tp || o.net) && (
                      <div className="mt-1 space-y-1">
                        <div className="flex items-center gap-1 text-red-700"><TriangleAlert className="size-3" /> above receivable — {r.override_reason?.trim() ? "allowed with your reason" : "type a reason to allow"}</div>
                        <Input value={r.override_reason ?? ""} onChange={(e) => set(i, { override_reason: e.target.value || null })} placeholder="Reason (kept in history)" maxLength={300} className="h-7 text-xs" data-testid={`${testPrefix}-reason-${i}`} />
                      </div>
                    )}
                  </td>
                  <td className="px-2"><Button size="icon" variant="ghost" aria-label="Remove product" onClick={() => onChange(rows.filter((_, j) => j !== i))} data-testid={`${testPrefix}-remove-${i}`}><Trash2 className="size-4" /></Button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SimpleSelect value={addType} onChange={(v) => { setAddType(v); setAddProduct(""); }} options={Object.keys(productTypes).map((t) => ({ value: t, label: t }))} placeholder="Product type" testId={`${testPrefix}-add-type`} className="w-44" />
        <SimpleSelect value={addProduct} onChange={setAddProduct} allLabel={addType ? `All ${addType}` : "All products"} options={(productTypes[addType] ?? []).map((p) => ({ value: p, label: p }))} placeholder="Product" testId={`${testPrefix}-add-product`} className="w-56" />
        <SimpleSelect value={addBiz} onChange={setAddBiz} allLabel="All business" options={BUSINESS.map((b) => ({ value: b, label: b }))} placeholder="Business" testId={`${testPrefix}-add-business`} className="w-36" />
        <Button size="sm" variant="outline" disabled={!addType || rows.some((r) => rowKey(r) === `|${addType}|${addProduct}|${addBiz}`)} data-testid={`${testPrefix}-add`}
          onClick={() => { onChange([...rows, { insurer: null, product_type: addType, product: addProduct || null, business_type: addBiz || null, mode: "rate", od_percent: null, tp_percent: null, net_percent: null, margin: null }]); setAddProduct(""); }}><Plus className="size-3.5" /> Add product</Button>
        <span className="mx-1 h-5 w-px bg-border" />
        {[1, -1].map((d) => (
          <Button key={d} size="sm" variant="outline" data-testid={`${testPrefix}-all-${d > 0 ? "plus" : "minus"}`} disabled={!rows.length}
            onClick={() => onChange(rows.map((r) => r.mode === "margin" ? { ...r, margin: Math.max(0, (r.margin ?? 0) - d) }
              : { ...r, od_percent: r.od_percent == null ? null : Math.max(0, r.od_percent + d), tp_percent: r.tp_percent == null ? null : Math.max(0, r.tp_percent + d), net_percent: r.net_percent == null ? null : Math.max(0, r.net_percent + d) }))}>
            {d > 0 ? <Plus className="size-3.5" /> : <Minus className="size-3.5" />} All {d > 0 ? "+1%" : "−1%"}</Button>
        ))}
      </div>
    </div>
  );
}

export default function PayablesUpdate() {
  const qc = useQueryClient();
  const masters = useCommissionMasters();
  const agents = useAgentOptions();
  const brokers = useBrokers();
  const cards = useQuery({ queryKey: ["rate-cards"], queryFn: () => apiGet<RateCardView[]>("/commission/rate-cards") });
  const batches = useQuery({ queryKey: ["auto-upload-batches"], queryFn: () => apiGet<AutoBatch[]>("/commission/auto-upload/batches") });
  const [selId, setSelId] = useState<string | null>(null);
  const [draft, setDraft] = useState<(RateCardIn & { id?: string }) | null>(null);
  const [review, setReview] = useState<CardApplyOut | null>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignPick, setAssignPick] = useState<string[]>([]);
  const [overrideFor, setOverrideFor] = useState<AgentOption | null>(null);
  const [search, setSearch] = useState("");
  const [groupPlan, setGroupPlan] = useState<GroupMoveOut | null>(null);
  const [change, setChange] = useState("0");
  const [upload, setUpload] = useState<{ file: File; out: PartnerUploadOut } | null>(null);

  const list = cards.data ?? [];
  const current = list.find((c) => c.id === selId) ?? null;
  const pick = (c: RateCardView | null) => { setSelId(c?.id ?? null); setDraft(c ? { ...c } : null); setReview(null); };
  if (!draft && !selId && list.length) pick(list[0]);
  const edit = (patch: Partial<RateCardIn>) => { setDraft((d) => (d ? { ...d, ...patch } : d)); setReview(null); };
  const agentById = useMemo(() => Object.fromEntries((agents.data ?? []).map((a) => [a.id, a])), [agents.data]);
  const onAnyCard = new Set(list.flatMap((c) => c.partner_ids));
  const unassigned = (agents.data ?? []).filter((a) => !onAnyCard.has(a.id));
  const dirty = !!draft && (!current || JSON.stringify(pickIn(draft)) !== JSON.stringify(pickIn(current)));
  const overAny = (draft?.rows ?? []).some((r) => { const o = over(r, current?.ceilings.find((c) => rowKey(c) === rowKey(r))); return (o.od || o.tp || o.net) && !r.override_reason?.trim(); });

  const invalidate = () => ["rate-cards", "commission-rules", "policies", "commission", "my-rates", "auto-upload-batches"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const saveCard = useMutation({
    mutationFn: async (): Promise<RateCardView> => {
      const body = pickIn(draft!);
      const saved = draft!.id ? await apiPut<RateCardView>(`/commission/rate-cards/${draft!.id}`, body) : await apiPost<RateCardView>("/commission/rate-cards", body);
      return saved;
    },
    onSuccess: async (saved) => {
      await qc.invalidateQueries({ queryKey: ["rate-cards"] });
      setSelId(saved.id); setDraft({ ...pickIn(saved), id: saved.id });
      const r = await apiPost<CardApplyOut>(`/commission/rate-cards/${saved.id}/apply?preview=true`, {});
      setReview(r);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const applyCard = useMutation({
    mutationFn: () => apiPost<CardApplyOut>(`/commission/rate-cards/${draft!.id}/apply?preview=false`, {}),
    onSuccess: (r) => { invalidate(); setReview(null); toast.success(`Payables saved for ${r.partners} partners — ${r.rules.created} new, ${r.rules.updated} updated${r.ended.length ? `, ${r.ended.length} stopped` : ""}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const removeCard = useMutation({
    mutationFn: (id: string) => apiDelete(`/commission/rate-cards/${id}`),
    onSuccess: () => { invalidate(); pick(null); toast.success("Card deleted"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const copyMonth = useMutation({
    mutationFn: () => apiPost<CopyMonthOut>("/commission/rate-cards/copy-next-month", { change: Number(change) || 0 }),
    onSuccess: (r) => { invalidate(); toast.success(`${r.cards} cards copied to a draft from ${r.valid_from} — applied automatically on that day`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const applyDue = useMutation({
    mutationFn: () => apiPost<CopyMonthOut>("/commission/rate-cards/apply-next-month", {}),
    onSuccess: (r) => { invalidate(); setSelId(null); setDraft(null); toast.success(r.applied.length ? `Applied: ${r.applied.join(" · ")}` : "No draft is due yet"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const cancelDraft = useMutation({
    mutationFn: (id: string) => apiDelete(`/commission/rate-cards/${id}/next-month`),
    onSuccess: () => { invalidate(); toast.success("Next-month draft removed"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const groups = useMutation({
    mutationFn: (preview: boolean) => apiPost<GroupMoveOut>(`/commission/rate-cards/from-groups?preview=${preview}`, {}),
    onSuccess: (r) => {
      if (r.preview) { setGroupPlan(r); return; }
      invalidate(); setGroupPlan(null);
      toast.success(r.applied.length ? `Moved ${r.applied.length} groups to cards` : "Nothing to move — every group already has a card");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const partnerUpload = useMutation({
    mutationFn: ({ file, preview }: { file: File; preview: boolean }) => { const fd = new FormData(); fd.append("file", file); return apiUpload<PartnerUploadOut>(`/commission/rate-cards/partner-upload?preview=${preview}`, fd); },
    onSuccess: (r, v) => {
      if (r.preview) { setUpload({ file: v.file, out: r }); return; }
      invalidate(); setUpload(null);
      toast.success(`Partner grid saved — ${r.applied.length} card${r.applied.length === 1 ? "" : "s"} updated`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rollback = useMutation({
    mutationFn: (id: string) => apiPost<AutoBatch>(`/commission/auto-upload/batches/${id}/rollback`, {}),
    onSuccess: () => { invalidate(); toast.success("Rolled back — payable rules are back to before that save"); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const pt = masters.data?.product_types ?? {};
  const members = (draft?.partner_ids ?? []).map((id) => agentById[id]).filter(Boolean) as AgentOption[];
  const shown = members.filter((a) => `${a.full_name} ${a.username} ${a.branch ?? ""}`.toLowerCase().includes(search.toLowerCase()));
  const cardBatches = (batches.data ?? []).filter((b) => b.file_name.startsWith("Rate card:"));

  return (
    <div className="space-y-5" data-testid="payables-update-page">
      <div>
        <Link to="/commission?tab=payable" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" data-testid="payables-update-back"><ArrowLeft className="size-3" /> Commission Grid</Link>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">Payables Update — Partner Rate Cards</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">Money out to partners. Set a payable % (or points below the receivable) once per product on a card — every partner on the card gets it on <b>every receivable rule</b> of that product, with the same GVW, RTO, make, age, NCB and exclusion conditions. A partner who differs gets an override. Receivables are never touched here; saved commissions on existing policies never change.</p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
        <aside className="space-y-3">
          <div className="flex items-center justify-between"><h2 className="font-heading text-sm font-semibold">Rate cards <span className="font-mono text-muted-foreground">{list.length}</span></h2>
            <Button size="sm" variant="outline" onClick={() => { setSelId(null); setDraft(blankCard()); setReview(null); }} data-testid="rate-card-new"><Plus className="size-3.5" /> New card</Button></div>
          {list.map((c) => (
            <button key={c.id} type="button" onClick={() => pick(c)} data-testid={`rate-card-${c.id}`}
              className={cn("w-full rounded-xl border px-3 py-2 text-left transition-colors", c.id === selId ? "border-teal-600 bg-teal-50" : "border-border hover:bg-muted/40")}>
              <div className="flex items-center justify-between gap-2"><b className="text-sm">{c.name}</b><span className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{c.members} partners</span></div>
              <div className="text-xs text-muted-foreground">{c.is_default ? "Default for new partners · " : ""}{c.insurer ?? "All companies"} · {c.rows.length} products</div>
              {c.next_month && <div className="mt-0.5 text-[11px] text-sky-800" data-testid={`rate-card-next-${c.id}`}>Next month draft from {c.next_month.valid_from}{c.next_month.change ? ` (${c.next_month.change > 0 ? "+" : ""}${c.next_month.change}%)` : ""}</div>}
            </button>
          ))}
          <div className="space-y-2 rounded-xl border border-border p-3" data-testid="rate-cards-tools">
            <Button size="sm" variant="outline" className="w-full justify-start" disabled={groups.isPending} onClick={() => groups.mutate(true)} data-testid="rate-cards-move-groups"><Shuffle className="size-3.5" /> Move groups to cards</Button>
            <label className={cn("flex h-8 w-full cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm transition-colors hover:bg-muted/40", partnerUpload.isPending && "pointer-events-none opacity-60")}>
              <FileUp className="size-3.5" /> {partnerUpload.isPending ? "Reading…" : "Upload partner grid"}
              <input type="file" accept=".xlsx,.xlsm" className="hidden" data-testid="rate-cards-partner-upload" onChange={(e) => { const f = e.target.files?.[0]; if (f) partnerUpload.mutate({ file: f, preview: true }); e.target.value = ""; }} />
            </label>
            <div className="space-y-1 border-t border-border pt-2">
              <div className="flex items-center gap-2">
                <Input type="number" step="0.5" value={change} onChange={(e) => setChange(e.target.value)} className="h-8 w-20 font-mono" aria-label="Change % for next month" data-testid="rate-cards-copy-change" />
                <span className="text-xs text-muted-foreground">% change (+ / −)</span>
              </div>
              <Button size="sm" variant="outline" className="w-full justify-start" disabled={copyMonth.isPending || !list.length}
                onClick={() => { if (window.confirm(`Copy every card into next month${Number(change) ? ` with ${Number(change) > 0 ? "+" : ""}${Number(change)}%` : ""}? Today's rates do not change.`)) copyMonth.mutate(); }} data-testid="rate-cards-copy-month"><Copy className="size-3.5" /> Copy all cards to next month</Button>
            </div>
            <a href="/api/commission/rate-cards/partner-template" className="flex items-center gap-1 text-xs text-teal-700 hover:underline" data-testid="rate-cards-partner-template"><Download className="size-3" /> Partner grid template</a>
          </div>
          <div className="rounded-xl border border-amber-500/40 bg-amber-50 p-3 text-xs" data-testid="rate-cards-attention">
            <div className="mb-1 font-semibold text-amber-800">Needs attention</div>
            <div>{unassigned.length} partner{unassigned.length === 1 ? "" : "s"} not on any card{list.some((c) => c.is_default) ? " (follow the Default card unless already in an old partner group)" : " — mark one card as Default"}</div>
          </div>
        </aside>

        {draft ? (
          <section className="space-y-4" data-testid="rate-card-editor">
            <div className="grid gap-3 rounded-2xl border border-border bg-card p-4 md:grid-cols-4">
              <div className="space-y-1"><Label htmlFor="rc-name">Card name</Label><Input id="rc-name" value={draft.name} onChange={(e) => edit({ name: e.target.value })} data-testid="rate-card-name" /></div>
              <div className="space-y-1"><Label>Insurance company</Label><SimpleSelect value={draft.insurer ?? ""} onChange={(v) => edit({ insurer: v || null })} allLabel="All companies" options={(masters.data?.insurers ?? []).map((x) => ({ value: x, label: x }))} placeholder="Company" testId="rate-card-insurer" /></div>
              <div className="space-y-1"><Label>Broker</Label><SimpleSelect value={draft.broker_id ?? ""} onChange={(v) => edit({ broker_id: v || null })} allLabel="All brokers" options={(brokers.data ?? []).map((b) => ({ value: b.id, label: b.name }))} placeholder="Broker" testId="rate-card-broker" /></div>
              <div className="space-y-1"><Label htmlFor="rc-from">Effective from <span className="text-red-500">*</span></Label><Input id="rc-from" type="date" value={draft.valid_from} onChange={(e) => edit({ valid_from: e.target.value })} data-testid="rate-card-from" /></div>
              <label className="flex items-center gap-2 text-sm md:col-span-2"><Checkbox checked={draft.is_default} onCheckedChange={(v) => edit({ is_default: !!v })} data-testid="rate-card-default" /><Star className="size-3.5 text-amber-600" /> Default card — new partners (on no card) get these rates automatically</label>
              <div className="flex items-center justify-end gap-2 md:col-span-2">
                {draft.id && <Button size="sm" variant="outline" onClick={() => { setSelId(null); setDraft({ ...pickIn(draft), name: `${draft.name} (copy)`, partner_ids: [], is_default: false, overrides: {} }); }} data-testid="rate-card-duplicate"><Copy className="size-3.5" /> Duplicate</Button>}
                {draft.id && <Button size="sm" variant="ghost" onClick={() => { if (window.confirm("Delete this card?")) removeCard.mutate(draft.id!); }} data-testid="rate-card-delete"><Trash2 className="size-3.5" /> Delete</Button>}
              </div>
            </div>

            {current?.next_month && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-300 bg-sky-50 px-3 py-2 text-xs" data-testid="rate-card-next-banner">
                <span className="mr-auto">Next-month draft by {current.next_month.by_name}: {current.next_month.rows.length} lines from <b>{current.next_month.valid_from}</b>{current.next_month.change ? ` · ${current.next_month.change > 0 ? "+" : ""}${current.next_month.change}%` : ""} — applied automatically on that day.</span>
                {current.next_month.valid_from.slice(0, 7) <= today().slice(0, 7) && <Button size="sm" onClick={() => applyDue.mutate()} disabled={applyDue.isPending} data-testid="rate-card-next-apply">Apply now</Button>}
                <Button size="sm" variant="ghost" onClick={() => cancelDraft.mutate(current.id)} data-testid="rate-card-next-cancel">Cancel draft</Button>
              </div>
            )}
            <div className="space-y-2">
              <h3 className="font-heading text-sm font-semibold">Card rates — one line per product</h3>
              <RatesTable rows={draft.rows} onChange={(rows) => edit({ rows })} ceilings={current?.ceilings ?? []} testPrefix="rate-card" productTypes={pt} />
            </div>

            <div className="space-y-2 rounded-2xl border border-border p-4">
              <div className="flex flex-wrap items-center gap-2"><h3 className="mr-auto font-heading text-sm font-semibold">Partners on this card <span className="font-mono text-muted-foreground">{members.length}</span></h3>
                <Input placeholder="Search partner" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 w-48" data-testid="rate-card-partner-search" />
                <Button size="sm" onClick={() => { setAssignPick([]); setAssignOpen(true); }} data-testid="rate-card-assign"><UserPlus className="size-3.5" /> Assign partners</Button></div>
              {members.length === 0 && <p className="text-xs text-muted-foreground">No partners yet{draft.is_default ? " — partners on no card follow this Default card" : ""}.</p>}
              <div className="grid gap-2 md:grid-cols-2">
                {shown.map((a) => {
                  const ov = draft.overrides[a.id] ?? [];
                  return (
                    <div key={a.id} className={cn("flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm", ov.length ? "border-pink-300 bg-pink-50" : "border-border")} data-testid={`rate-card-partner-${a.username}`}>
                      <div><b>{a.full_name || a.username}</b> <span className="text-xs text-muted-foreground">{a.username.toUpperCase()}{a.branch ? ` · ${a.branch}` : ""}</span>
                        {ov.length > 0 && <div className="text-xs text-pink-800">Override: {ov.map((r) => `${r.product ?? r.product_type} ${r.mode === "margin" ? `−${r.margin} pts` : [r.od_percent != null && `OD ${r.od_percent}%`, r.tp_percent != null && `TP ${r.tp_percent}%`, r.net_percent != null && `Net ${r.net_percent}%`].filter(Boolean).join(" ")}`).join(" · ")}</div>}</div>
                      <div className="flex gap-1">
                        <Button size="sm" variant="outline" onClick={() => setOverrideFor(a)} data-testid={`rate-card-override-${a.username}`}>Override…</Button>
                        <Button size="icon" variant="ghost" aria-label="Remove from card" onClick={() => { const o = { ...draft.overrides }; delete o[a.id]; edit({ partner_ids: draft.partner_ids.filter((x) => x !== a.id), overrides: o }); }} data-testid={`rate-card-unassign-${a.username}`}><X className="size-4" /></Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {review && (
              <div className="space-y-1 rounded-xl border border-sky-300 bg-sky-50 p-3 text-sm" data-testid="rate-card-review">
                <div className="font-semibold">“{draft.name}” affects {review.partners} partners · from {draft.valid_from}: {review.rules.created} new · {review.rules.updated} changed · {review.rules.unchanged} unchanged payable rules{review.ended.length ? ` · ${review.ended.length} stopped` : ""}</div>
                {review.rules.rows.filter((r) => r.action === "update").slice(0, 12).map((r) => <div key={`${r.sheet}-${r.row}`} className="text-xs text-sky-800">{r.sheet}: {r.name} — {r.changes.join(", ")}</div>)}
                {review.overrides.slice(0, 8).map((e) => <div key={e} className="text-xs text-pink-800" data-testid="rate-card-review-override">Above receivable (approved): {e}</div>)}
                {review.ended.slice(0, 8).map((e) => <div key={e} className="text-xs text-muted-foreground">Stopped: {e}</div>)}
                {review.rules.errors.slice(0, 8).map((e, i) => <div key={i} className="text-xs text-red-700" data-testid={`rate-card-review-error-${i}`}>{e.sheet} · line {e.row}: {e.error}</div>)}
              </div>
            )}

            <div className="sticky bottom-0 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-background/95 p-3 backdrop-blur">
              <span className="mr-auto text-xs text-muted-foreground">{dirty ? "Unsaved changes" : "No changes"} · Card: {draft.name} · From {draft.valid_from} · Receivables are NOT touched{overAny ? " · some cells are above the receivable with no reason" : ""}</span>
              <Button variant="ghost" onClick={() => pick(current)} data-testid="rate-card-discard"><X className="size-4" /> Discard</Button>
              <Button variant="outline" disabled={saveCard.isPending} onClick={() => saveCard.mutate()} data-testid="rate-card-review-button"><ListChecks className="size-4" /> {saveCard.isPending ? "Checking…" : "Review"}</Button>
              <Button disabled={!review || dirty || review.rules.errors.length > 0 || applyCard.isPending} onClick={() => applyCard.mutate()} data-testid="rate-card-save"><Save className="size-4" /> {applyCard.isPending ? "Saving…" : "Save payables"}</Button>
            </div>
          </section>
        ) : <p className="text-sm text-muted-foreground">Create your first rate card.</p>}
      </div>

      <section className="space-y-2" data-testid="payables-update-history">
        <h2 className="flex items-center gap-2 font-heading text-lg font-semibold"><History className="size-4" /> Save history</h2>
        {cardBatches.length === 0 && <p className="text-sm text-muted-foreground">No card saves yet.</p>}
        {cardBatches.map((b) => (
          <div key={b.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border px-3 py-2 text-xs" data-testid={`pu-batch-${b.id}`}>
            <span className="font-medium">{b.file_name}</span><span className="text-muted-foreground">from {b.valid_from} · {b.by_name} · {new Date(b.at).toLocaleString("en-IN")}</span><span className="mr-auto">{b.summary}</span>
            {b.rolled_back_at ? <span className="rounded bg-muted px-1.5 py-0.5">Rolled back</span> : b.can_rollback &&
              <Button size="sm" variant="outline" onClick={() => { if (window.confirm("Roll back this card save?")) rollback.mutate(b.id); }} data-testid={`pu-batch-rollback-${b.id}`}><RotateCcw className="size-3.5" /> Rollback</Button>}
          </div>
        ))}
      </section>

      <Dialog open={!!groupPlan} onOpenChange={(o) => !o && setGroupPlan(null)}>
        <DialogContent className="sm:max-w-2xl" data-testid="rate-cards-groups-dialog">
          <DialogHeader><DialogTitle>Move partner groups to rate cards</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Each group becomes a card with the same points below receivable per company and product, and all its partners move onto it. Their payables are written from the 1st of this month. Groups stay as they are (unused once partners are on cards).</p>
          <ul className="max-h-80 space-y-2 overflow-y-auto text-sm">
            {(groupPlan?.plans ?? []).length === 0 && <li className="text-muted-foreground">No partner groups.</li>}
            {groupPlan?.plans.map((g) => (
              <li key={g.group} className={cn("rounded-lg border px-3 py-2", g.exists && "opacity-60")} data-testid={`rate-cards-group-${g.group}`}>
                <b>{g.group}</b> → card “{g.card}” · {g.partners} partners · {g.rows} product lines{g.exists ? " · card already exists — skipped" : g.rows === 0 ? " · no margins — skipped" : ""}
                {g.skipped.map((x) => <div key={x} className="text-xs text-amber-800">Not moved: {x}</div>)}
              </li>
            ))}
          </ul>
          <DialogFooter><Button variant="ghost" onClick={() => setGroupPlan(null)}>Cancel</Button>
            <Button disabled={groups.isPending || !groupPlan?.plans.some((g) => !g.exists && g.rows > 0)} onClick={() => groups.mutate(false)} data-testid="rate-cards-groups-confirm">{groups.isPending ? "Moving…" : "Move all"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!upload} onOpenChange={(o) => !o && setUpload(null)}>
        <DialogContent className="sm:max-w-2xl" data-testid="rate-cards-upload-dialog">
          <DialogHeader><DialogTitle>Partner grid — {upload?.file.name}</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Each partner is matched to the card named in the file, else the card with exactly their rates, else their current card, else the Default card. Lines that differ become their override.</p>
          <ul className="max-h-80 space-y-1 overflow-y-auto text-sm">
            {upload?.out.lines.map((l, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2" data-testid={`rate-cards-upload-line-${i}`}>
                <span className={cn("rounded px-1.5 py-0.5 text-xs font-semibold", l.action === "error" ? "bg-red-100 text-red-700" : l.action === "unchanged" ? "bg-muted text-muted-foreground" : l.action === "override" ? "bg-pink-100 text-pink-800" : "bg-teal-100 text-teal-800")}>
                  {l.action === "join" ? "Join" : l.action === "override" ? "Override" : l.action === "unchanged" ? "No change" : "Error"}</span>
                <b>{l.partner.toUpperCase()}</b>{l.name && <span className="text-muted-foreground">{l.name}</span>}<span className="text-xs">{l.detail || l.card}</span>
              </li>
            ))}
          </ul>
          <DialogFooter><Button variant="ghost" onClick={() => setUpload(null)}>Cancel</Button>
            <Button disabled={partnerUpload.isPending || !upload?.out.lines.some((l) => l.action === "join" || l.action === "override")} onClick={() => upload && partnerUpload.mutate({ file: upload.file, preview: false })} data-testid="rate-cards-upload-confirm">{partnerUpload.isPending ? "Saving…" : "Save & write payables"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={assignOpen} onOpenChange={setAssignOpen}>
        <DialogContent className="sm:max-w-lg" data-testid="rate-card-assign-dialog">
          <DialogHeader><DialogTitle>Assign partners to {draft?.name}</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Ticked partners inherit this card's rates from {draft?.valid_from}. A partner on another card moves here.</p>
          <div className="max-h-80 space-y-1 overflow-y-auto">
            {(agents.data ?? []).filter((a) => !draft?.partner_ids.includes(a.id)).map((a) => {
              const on = list.find((c) => c.partner_ids.includes(a.id));
              return (
                <label key={a.id} className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted/40">
                  <Checkbox checked={assignPick.includes(a.id)} onCheckedChange={(v) => setAssignPick((p) => (v ? [...p, a.id] : p.filter((x) => x !== a.id)))} data-testid={`rate-card-assign-pick-${a.username}`} />
                  <b>{a.full_name || a.username}</b><span className="text-xs text-muted-foreground">{a.username.toUpperCase()} · {on ? on.name : "no card"}</span>
                </label>
              );
            })}
          </div>
          <DialogFooter><Button variant="ghost" onClick={() => setAssignOpen(false)}>Cancel</Button>
            <Button disabled={!assignPick.length} onClick={() => { edit({ partner_ids: [...(draft?.partner_ids ?? []), ...assignPick] }); setAssignOpen(false); }} data-testid="rate-card-assign-confirm">Assign {assignPick.length}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!overrideFor} onOpenChange={(o) => !o && setOverrideFor(null)}>
        <DialogContent className="sm:max-w-5xl" data-testid="rate-card-override-dialog">
          <DialogHeader><DialogTitle>Override for {overrideFor?.full_name || overrideFor?.username} — only the products that differ</DialogTitle></DialogHeader>
          {overrideFor && draft && (
            <RatesTable rows={draft.overrides[overrideFor.id] ?? []} ceilings={current?.ceilings ?? []} testPrefix="rate-card-ov" productTypes={pt}
              onChange={(rows) => { const o = { ...draft.overrides }; if (rows.length) o[overrideFor.id] = rows; else delete o[overrideFor.id]; edit({ overrides: o }); }} />
          )}
          <DialogFooter><Button onClick={() => setOverrideFor(null)} data-testid="rate-card-override-done">Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function pickIn(c: RateCardIn): RateCardIn {
  return { name: c.name, description: c.description ?? null, insurer: c.insurer ?? null, broker_id: c.broker_id ?? null, valid_from: c.valid_from, is_default: c.is_default,
    rows: c.rows, partner_ids: c.partner_ids, overrides: c.overrides };
}
