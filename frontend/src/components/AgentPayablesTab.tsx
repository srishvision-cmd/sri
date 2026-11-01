import { useMemo, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, ListChecks, Save, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MultiSelect } from "@/components/MultiSelect";
import { MarginFillBar } from "@/components/AgentMarginFill";
import { apiGet, apiPost } from "@/lib/api";
import { useAgentOptions } from "@/lib/auth";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { AgentPayableRow, AgentPayablesIn, AgentPayablesView, CommissionRule, CompareRates, RateKey, RuleToolResult } from "@/lib/types";
import { productLabel } from "@/lib/productNames";

const KEYS: { key: RateKey; label: string }[] = [
  { key: "od_percent", label: "OD %" }, { key: "tp_percent", label: "TP %" }, { key: "net_percent", label: "Net %" },
  { key: "odtp_percent", label: "OD+TP %" }, { key: "flat_amount", label: "Flat ₹" },
];
const SOURCE_TONE: Record<AgentPayableRow["source"], string> = {
  agent_rule: "text-sky-300", group_margin: "text-violet-300", group_rule: "text-teal-300", common_rule: "text-muted-foreground", missing: "text-red-300",
};
const rateText = (r: CompareRates | null) => (r ? KEYS.filter((k) => r[k.key] != null).map((k) => `${k.label.replace(" %", "")} ${r[k.key]}${k.key === "flat_amount" ? "" : "%"}`).join(" + ") || "—" : "—");

type Row = AgentPayableRow & { agent_id: string; agent_label: string; key: string };
const BROKER_ALL = "All brokers";

/** Pick one or more partners → every receivable (company × product) with what each gets; type payable rates in one table. */
export function AgentPayablesTab() {
  const qc = useQueryClient();
  const agents = useAgentOptions();
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [companiesSel, setCompaniesSel] = useState<string[]>([]);
  const [brokersSel, setBrokersSel] = useState<string[]>([]);
  const [productsSel, setProductsSel] = useState<string[]>([]);
  const [to, setTo] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [edits, setEdits] = useState<Record<string, Partial<Record<RateKey, string>>>>({}); // key = agent_id:receivable_id
  const [from, setFrom] = useState("");
  const [results, setResults] = useState<Record<string, RuleToolResult> | null>(null);
  const views = useQueries({
    queries: agentIds.map((id) => ({ queryKey: ["agent-payables", id], queryFn: () => apiGet<AgentPayablesView>(`/commission/agent-payables/${id}`) })),
  });
  const loaded = views.map((v) => v.data).filter((v): v is AgentPayablesView => !!v);
  const loading = views.some((v) => v.isLoading);
  const allRules = useQuery({ queryKey: ["commission-rules"], queryFn: () => apiGet<CommissionRule[]>("/commission/rules"), enabled: agentIds.length > 0 });

  const agentLabel = (a: { username: string; full_name: string }) => `${a.username.toUpperCase()} · ${a.full_name}`;
  const agentByLabel = useMemo(() => new Map((agents.data ?? []).map((a) => [agentLabel(a), a.id])), [agents.data]);
  const labelById = useMemo(() => new Map((agents.data ?? []).map((a) => [a.id, agentLabel(a)])), [agents.data]);
  const rows: Row[] = loaded.flatMap((v) => v.rows.map((r) => ({ ...r, agent_id: v.agent_id, agent_label: v.agent_label, key: `${v.agent_id}:${r.receivable_id}` })));
  const companies = [...new Set(rows.map((r) => r.insurer ?? "All companies"))].sort();
  // products with at least one receivable or payable rule for the selected companies (all companies when none picked)
  const products = useMemo(() => [...new Set((allRules.data ?? [])
    .filter((r) => !r.superseded_by && (!companiesSel.length || companiesSel.includes(r.insurer ?? "All companies")))
    .flatMap((r) => r.products))].sort(), [allRules.data, companiesSel]);
  const brokers = [...new Set(rows.flatMap((r) => (r.broker ? r.broker.split(", ") : [BROKER_ALL])))].sort();
  // any-of within each filter, all filters combined
  const shown = rows.filter((r) => (!companiesSel.length || companiesSel.includes(r.insurer ?? "All companies"))
    && (!brokersSel.length || (r.broker ? r.broker.split(", ") : [BROKER_ALL]).some((b) => brokersSel.includes(b)))
    && (!productsSel.length || r.products.length === 0 || r.products.some((p) => productsSel.includes(p)))
    && (!onlyMissing || r.source === "missing"));
  const missing = rows.filter((r) => r.source === "missing").length;
  const val = (r: Row, k: RateKey) => edits[r.key]?.[k] ?? (r.source === "agent_rule" && r.payable?.[k] != null ? String(r.payable[k]) : "");
  const changed = Object.keys(edits);
  const setVal = (key: string, k: RateKey, v: string) => { setResults(null); setEdits((s) => ({ ...s, [key]: { ...s[key], [k]: v } })); };
  const single = loaded.length === 1 && agentIds.length === 1 ? loaded[0] : null;
  // group presets apply when every selected partner is in the same group; otherwise only the "any partner" presets show
  const groups = new Set(loaded.map((v) => v.agent_group));
  const sharedGroup = groups.size === 1 ? loaded[0]?.agent_group ?? null : null;

  // one save call per partner (the endpoint is per partner)
  const bodies = (preview: boolean): AgentPayablesIn[] => [...new Set(changed.map((k) => k.split(":")[0]))].map((agent_id) => ({
    agent_id, valid_from: from || null, valid_to: to || null, preview,
    rows: changed.filter((k) => k.startsWith(`${agent_id}:`)).flatMap((k) => {
      const r = rows.find((x) => x.key === k);
      return r ? [{ receivable_id: r.receivable_id, rates: Object.fromEntries(KEYS.map((x) => [x.key, val(r, x.key) === "" ? null : Number(val(r, x.key))])) }] : [];
    }),
  }));
  const run = useMutation({
    mutationFn: async (preview: boolean) => Object.fromEntries(await Promise.all(bodies(preview).map(async (b) => [b.agent_id, await apiPost<RuleToolResult>("/commission/agent-payables", b)] as const))),
    onSuccess: (res, preview) => {
      setResults(res);
      const all = Object.values(res);
      const errors = all.reduce((n, r) => n + r.errors, 0);
      if (errors) toast.error(`${errors} row${errors === 1 ? "" : "s"} have a problem — fix and check again`);
      else if (!preview) {
        const who = all.length === 1 ? labelById.get(Object.keys(res)[0]) ?? "partner" : `${all.length} partners`;
        toast.success(`Saved for ${who}: ${all.reduce((n, r) => n + r.created, 0)} new, ${all.reduce((n, r) => n + r.updated, 0)} updated`);
        setEdits({});
        Object.keys(res).forEach((id) => qc.invalidateQueries({ queryKey: ["agent-payables", id] }));
        qc.invalidateQueries({ queryKey: ["commission-rules"] });
        qc.invalidateQueries({ queryKey: ["agent-groups"] });
        qc.invalidateQueries({ queryKey: ["agents"] });
      }
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const resOf = (r: Row) => results?.[r.agent_id]?.rows.find((x) => x.key === r.receivable_id);
  const totals = results && Object.values(results).reduce((t, r) => ({ preview: r.preview, errors: t.errors + r.errors, created: t.created + r.created, updated: t.updated + r.updated, unchanged: t.unchanged + r.unchanged }), { preview: true, errors: 0, created: 0, updated: 0, unchanged: 0 });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4">
        <div className="min-w-64 space-y-1">
          <Label className="text-xs">Partner</Label>
          <MultiSelect value={agentIds.map((id) => labelById.get(id) ?? id)} countLabel="partners" placeholder="Pick partners" testId="agent-payables-agent-select" className="w-full"
            onChange={(labels) => { setAgentIds(labels.map((l) => agentByLabel.get(l) ?? l)); setEdits({}); setResults(null); setCompaniesSel([]); setProductsSel([]); setBrokersSel([]); }}
            options={(agents.data ?? []).map(agentLabel)} />
        </div>
        {loaded.length > 0 && (
          <>
            <div className="min-w-48 space-y-1">
              <Label className="text-xs">Company</Label>
              <MultiSelect value={companiesSel} onChange={(v) => { setCompaniesSel(v); setProductsSel([]); }} countLabel="companies" placeholder="All companies" testId="agent-payables-company-select" className="w-full" options={companies} />
            </div>
            <div className="min-w-48 space-y-1">
              <Label className="text-xs">Product</Label>
              <MultiSelect value={productsSel} onChange={setProductsSel} countLabel="products" placeholder="All products" testId="agent-payables-product-select" className="w-full" options={products} />
            </div>
            <div className="min-w-44 space-y-1">
              <Label className="text-xs">Broker</Label>
              <MultiSelect value={brokersSel} onChange={setBrokersSel} countLabel="brokers" placeholder="All brokers" testId="agent-payables-partner-select" className="w-full" options={brokers} />
            </div>
            <Button size="sm" variant={onlyMissing ? "default" : "outline"} onClick={() => setOnlyMissing(!onlyMissing)} data-testid="agent-payables-missing-toggle">
              Only missing ({missing})
            </Button>
            <div className="space-y-1">
              <Label className="text-xs">New rates from (blank = today)</Label>
              <Input type="date" value={from} onChange={(e) => { setResults(null); setFrom(e.target.value); }} className="h-8 w-40 text-xs" data-testid="agent-payables-from" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">To (blank = open)</Label>
              <Input type="date" value={to} min={from || undefined} onChange={(e) => { setResults(null); setTo(e.target.value); }} className="h-8 w-40 text-xs" data-testid="agent-payables-to" />
            </div>
            <p data-testid="agent-payables-summary" className="ml-auto text-xs text-muted-foreground">
              {single ? <>{single.agent_label}{single.agent_group ? ` · Group ${single.agent_group}` : " · no group"}</> : `${loaded.length} partners`} · {rows.length} receivables · <span className={missing ? "font-semibold text-red-300" : ""}>{missing} missing payable</span>
            </p>
          </>
        )}
      </div>

      {!agentIds.length ? (
        <div data-testid="agent-payables-empty" className="grid place-items-center gap-2 rounded-xl border border-dashed border-border bg-card px-6 py-12 text-center text-sm text-muted-foreground">
          <UserRound className="size-6" /> Pick one or more partners to see every company / product they can sell and what they are paid.
        </div>
      ) : loading && !loaded.length ? (
        <div className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">Loading…</div>
      ) : (
        <div className="space-y-3 rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">
            Type the partner's rate in any row to give them their own payable for that receivable (rows without a value keep the current source). Red = partner gets nothing today. Saving moves the partner off their group: whatever the group gave them is copied into their own rules first, so no rate is lost.
          </p>
          <MarginFillBar rows={shown} rowKey={(r) => r.key} partners={new Set(shown.map((r) => r.agent_id)).size} group={sharedGroup}
            onFill={(fills) => { setResults(null); setEdits((e) => ({ ...e, ...fills })); }} />
          <div className="overflow-x-auto">
            <table data-testid="agent-payables-table" className="w-full text-xs">
              <thead className="bg-muted/60 text-left text-muted-foreground">
                <tr>
                  <th className="px-2 py-1.5">Company · product</th><th className="px-2 py-1.5">Receivable</th><th className="px-2 py-1.5">Partner gets today</th>
                  {KEYS.map((k) => <th key={k.key} className="px-1 py-1.5 text-center">{k.label}</th>)}<th className="px-2 py-1.5">Check</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const res = resOf(r);
                  return (
                    <tr key={r.key} data-testid={`agent-payable-row-${r.agent_id}-${r.receivable_id}`} className={cn("border-t border-border/60 align-top", r.source === "missing" && "bg-red-500/5")}>
                      <td className="max-w-64 px-2 py-1.5">
                        <div className="font-medium">{r.insurer ?? "All companies"} · {productLabel(r.product)}</div>
                        <div className="text-[10px] text-muted-foreground">{[!single && r.agent_label, r.broker && `via ${r.broker}`, ...r.conditions].filter(Boolean).join(" · ") || r.receivable_name}</div>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 font-mono">{rateText(r.receivable)}</td>
                      <td className="max-w-56 px-2 py-1.5" data-testid={`agent-payable-source-${r.agent_id}-${r.receivable_id}`}>
                        <div className={cn("font-mono", SOURCE_TONE[r.source])}>{r.source === "missing" ? "MISSING" : rateText(r.payable)}</div>
                        <div className="text-[10px] text-muted-foreground">{r.source_label}</div>
                      </td>
                      {KEYS.map((k) => (
                        <td key={k.key} className="px-0.5 py-1">
                          <Input type="number" min={0} step="0.01" value={val(r, k.key)} placeholder={r.receivable[k.key] != null ? `≤ ${r.receivable[k.key]}` : ""}
                            data-testid={`agent-payable-${r.agent_id}-${r.receivable_id}-${k.key}`} onChange={(e) => setVal(r.key, k.key, e.target.value)}
                            className={cn("mx-auto h-7 w-20 text-right font-mono text-xs", edits[r.key]?.[k.key] !== undefined && "border-amber-400", r.source === "missing" && "border-red-400/60")} />
                        </td>
                      ))}
                      <td className="min-w-40 px-2 py-1.5">
                        {res?.action === "error" && <span className="text-red-300">{res.error}</span>}
                        {res && res.action !== "error" && <span className="inline-flex items-center gap-1 text-emerald-300"><CheckCircle2 className="size-3" /> {res.action === "create" ? "new partner rule" : res.action}</span>}
                      </td>
                    </tr>
                  );
                })}
                {shown.length === 0 && <tr><td colSpan={9} className="px-3 py-8 text-center text-muted-foreground">Nothing to show for this filter.</td></tr>}
              </tbody>
            </table>
          </div>
          {totals && (
            <p data-testid="agent-payables-result" className={cn("text-sm", totals.errors ? "text-red-300" : "text-emerald-300")}>
              {totals.errors ? `${totals.errors} problem${totals.errors === 1 ? "" : "s"} — nothing saved for the partner with problems.` : totals.preview ? "Check passed:" : "Saved:"} {totals.created} new · {totals.updated} updated · {totals.unchanged} unchanged
            </p>
          )}
          <div className="flex gap-2">
            <Button variant="outline" disabled={!changed.length || run.isPending} onClick={() => run.mutate(true)} data-testid="agent-payables-check"><ListChecks className="size-4" /> Check {changed.length} row{changed.length === 1 ? "" : "s"}</Button>
            <Button disabled={!totals?.preview || totals.errors > 0 || run.isPending} onClick={() => run.mutate(false)} data-testid="agent-payables-save"><Save className="size-4" /> Save partner rates</Button>
          </div>
        </div>
      )}
    </div>
  );
}
