import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, Download, FileUp, History, ListChecks, RotateCcw, Save, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SimpleSelect } from "@/components/SimpleSelect";
import { useCommissionMasters } from "@/components/RuleDialog";
import { apiGet, apiGetDownload, apiPost, apiUpload } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { AutoAction, AutoApplyIn, AutoApplyOut, AutoBatch, AutoDeclined, AutoRead, AutoRule, AutoZone } from "@/lib/types";

type Tab = "rules" | "zones" | "declined" | "confirm" | "notes";
const ACT: Record<AutoAction["action"], string> = {
  create: "bg-teal-500/15 text-teal-700", update: "bg-sky-500/15 text-sky-700", unchanged: "bg-muted text-muted-foreground", error: "bg-red-500/15 text-red-700",
};
const RATE_KEYS = ["net_percent", "od_percent", "tp_percent", "odtp_percent"] as const;
const RATE_LABEL: Record<(typeof RATE_KEYS)[number], string> = { net_percent: "% PO / Net", od_percent: "OD %", tp_percent: "TP %", odtp_percent: "OD+TP %" };

function Count({ n, label, testId, warn }: { n: number; label: string; testId: string; warn?: boolean }) {
  return (
    <div data-testid={testId} className={cn("rounded-xl border px-3 py-2", warn && n > 0 ? "border-amber-500/40 bg-amber-500/10" : "border-border bg-muted/20")}>
      <div className={cn("font-mono text-2xl font-semibold", warn && n > 0 ? "text-amber-700" : "text-foreground")}>{n}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

function ActionList({ items, testId }: { items: AutoAction[]; testId: string }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-1 text-xs" data-testid={testId}>
      {items.map((a, i) => (
        <li key={i} className="flex flex-wrap items-center gap-2">
          <span className={cn("rounded px-1.5 py-0.5 font-semibold", ACT[a.action])}>{a.action === "create" ? "New" : a.action === "update" ? "Update" : a.action === "unchanged" ? "No change" : "Error"}</span>
          <span>{a.label}</span>{a.detail && <span className="text-muted-foreground">— {a.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

export default function ReceivablesUpdate() {
  const qc = useQueryClient();
  const [insurer, setInsurer] = useState("");
  const [validFrom, setValidFrom] = useState("");
  const [read, setRead] = useState<AutoRead | null>(null);
  const [rules, setRules] = useState<AutoRule[]>([]);
  const [zones, setZones] = useState<AutoZone[]>([]);
  const [declined, setDeclined] = useState<AutoDeclined[]>([]);
  const [tab, setTab] = useState<Tab>("rules");
  const [check, setCheck] = useState<AutoApplyOut | null>(null);
  const batches = useQuery({ queryKey: ["auto-upload-batches"], queryFn: () => apiGet<AutoBatch[]>("/commission/auto-upload/batches") });

  const upload = useMutation({
    mutationFn: (f: File) => { const fd = new FormData(); fd.append("file", f); fd.append("insurer", insurer); return apiUpload<AutoRead>("/commission/auto-upload/read", fd); },
    onSuccess: (r) => {
      setRead(r); setRules(r.rules); setZones(r.zones); setDeclined(r.declined); setCheck(null); setTab("rules");
      if (!insurer && r.insurer) setInsurer(r.insurer);
      if (!validFrom) setValidFrom(r.default_from);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const body = (preview: boolean): AutoApplyIn => ({ file_name: read?.file_name ?? "", insurer, valid_from: validFrom, preview, rules, zones, declined });
  const preview = useMutation({
    mutationFn: () => apiPost<AutoApplyOut>("/commission/auto-upload/apply", body(true)),
    onSuccess: (r) => { setCheck(r); toast.success(`Checked — ${r.rules.created} new · ${r.rules.updated} changed · ${r.rules.unchanged} unchanged rules`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const save = useMutation({
    mutationFn: () => apiPost<AutoApplyOut>("/commission/auto-upload/apply", body(false)),
    onSuccess: (r) => {
      ["commission-rules", "policies", "commission", "my-rates", "commission-compare", "auto-upload-batches", "declined-rtos", "company-zones", "brokers"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast.success(`Saved — ${r.rules.created} new, ${r.rules.updated} updated rules${r.rules.errors.length ? `, ${r.rules.errors.length} rows skipped` : ""}`);
      if (r.rate_alerts) toast.info(`${r.alert_partners} partner${r.alert_partners === 1 ? "" : "s"} notified — ${r.rate_alerts} payable rate change${r.rate_alerts === 1 ? "" : "s"} (old → new)`);
      qc.invalidateQueries({ queryKey: ["rate-change-alerts"] });
      setRead(null); setCheck(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rollback = useMutation({
    mutationFn: (id: string) => apiPost<AutoBatch>(`/commission/auto-upload/batches/${id}/rollback`, {}),
    onSuccess: () => { ["commission-rules", "auto-upload-batches", "declined-rtos", "company-zones", "brokers"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); toast.success("Upload rolled back — rules, declined lists and RTO groups are back to before it"); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const masters = useCommissionMasters();
  const sheets = [...new Set(rules.map((r) => r.sheet).filter(Boolean))];
  /** Product picker per sheet: every rule from the sheet gets this product (rule names follow); a guessed product counts as confirmed. */
  const pickProduct = (sheet: string, ptype: string, product: string | null) => {
    if (!ptype) return;
    const products = product ? [product] : [...(masters.data?.product_types[ptype] ?? [])];
    setRules((rs) => rs.map((r) => {
      if (r.sheet !== sheet) return r;
      const label = product ?? ptype;
      const name = r.product_guess || !r.ptype ? r.name.replace(/^(\S+) (GCV|Private Car|Two Wheeler|PCV|Misc D)?\s*/, `$1 ${label} `).slice(0, 120) : r.name;
      return { ...r, ptype, products, product_guess: null, name, include: r.unparsed.length === 0 && [r.net_percent, r.od_percent, r.tp_percent, r.odtp_percent].some((v) => v != null) };
    }));
    setCheck(null);
    toast.success(`${sheet}: product set to ${product ?? `all ${ptype}`}`);
  };
  const editRule = (i: number, patch: Partial<AutoRule>) => { setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r))); setCheck(null); };
  const rowCheck = (i: number) => (rules[i].include ? check?.rules.rows.find((x) => x.row === i + 1) : undefined);
  const c = read?.counts;
  const blocking = !!check && (check.rules.errors.length > 0 || [...check.zones, ...check.declined].some((a) => a.action === "error"));
  const TABS: { id: Tab; label: string; n: number }[] = [
    { id: "rules", label: "Rules", n: rules.length }, { id: "zones", label: "RTO groups", n: zones.length },
    { id: "declined", label: "Declined RTO / Model / Vehicle", n: declined.length }, { id: "confirm", label: "Needs confirmation", n: read?.confirmations.length ?? 0 },
    { id: "notes", label: "Notes", n: read?.notes.length ?? 0 },
  ];

  return (
    <div className="space-y-5" data-testid="receivables-update-page">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto">
          <Link to="/commission" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" data-testid="receivables-update-back"><ArrowLeft className="size-3" /> Commission Grid</Link>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Receivables Update — from insurer grid</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">Upload any insurer's grid (Excel, CSV, PDF or image). Receivable rules, RTO groups and declined RTO / model / vehicle lists are created automatically — you only review, then save. Payables are not touched here. Commission already saved on policies never changes.</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Button variant="outline" data-testid="receivables-update-sample" onClick={() => apiGetDownload(`/commission/auto-upload/sample${insurer ? `?insurer=${encodeURIComponent(insurer)}` : ""}`, "Sample-Insurer-Grid.xlsx").catch((e) => toast.error(errorMessage(e)))}>
            <Download className="size-4" /> Download sample grid
          </Button>
          <p className="max-w-56 text-right text-[11px] text-muted-foreground">Share with branches — files in this layout read with no confirmations.</p>
        </div>
      </div>

      <section className="grid gap-3 rounded-2xl border border-border bg-card/60 p-4 backdrop-blur md:grid-cols-[1fr_1fr_auto]" data-testid="receivables-update-context">
        <div className="space-y-1">
          <Label>Insurance company (auto-detected — change if wrong)</Label>
          <SimpleSelect value={insurer} onChange={(v) => { setInsurer(v); setCheck(null); }} options={(read?.insurers ?? []).map((x) => ({ value: x, label: x }))} placeholder="Detected from the file" testId="receivables-update-insurer" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="ru-from">Effective from (risk start) <span className="text-red-400">*</span></Label>
          <Input id="ru-from" type="date" value={validFrom} onChange={(e) => { setValidFrom(e.target.value); setCheck(null); }} data-testid="receivables-update-from" />
          <p className="text-[11px] text-muted-foreground">Within the current month. A changed rate starts here; the old rate ends the day before.</p>
        </div>
        <label className={cn("inline-flex h-10 cursor-pointer items-center gap-2 self-center rounded-md bg-teal-600 px-4 text-sm font-medium text-white transition-colors hover:bg-teal-500", upload.isPending && "pointer-events-none opacity-60")}>
          <FileUp className="size-4" /> {upload.isPending ? "Reading…" : "Upload insurer grid"}
          <input type="file" accept=".xlsx,.xlsm,.csv,.pdf,.png,.jpg,.jpeg,.webp" className="hidden" data-testid="receivables-update-file"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ""; }} />
        </label>
      </section>

      {read && c && (
        <section className="space-y-4" data-testid="receivables-update-review">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <b data-testid="receivables-update-file-name">{read.file_name}</b>
            {read.new_brokers.length > 0 && <span className="rounded bg-sky-500/15 px-2 py-0.5 text-xs text-sky-700" data-testid="receivables-update-new-brokers">New broker created on save: {read.new_brokers.join(", ")}</span>}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            <Count n={c.receivable} label="Receivable rules" testId="count-receivable" />
            <Count n={c.rto_groups} label={`RTO groups (${c.rto_group_codes} codes)`} testId="count-rto-groups" />
            <Count n={c.declined_rtos} label="Declined RTOs" testId="count-declined-rtos" />
            <Count n={c.declined_models} label="Declined models" testId="count-declined-models" />
            <Count n={c.declined_vehicles} label="Declined vehicles" testId="count-declined-vehicles" />
            <Count n={c.adjustments} label="Hazardous adjustments" testId="count-adjustments" />
            <Count n={c.payable} label="Payable (not on this page)" testId="count-payable" />
            <Count n={c.needs_confirmation} label="Need confirmation" testId="count-confirm" warn />
          </div>

          <div role="tablist" className="flex flex-wrap gap-1 border-b border-border">
            {TABS.map((t) => (
              <button key={t.id} role="tab" aria-selected={tab === t.id} data-testid={`receivables-update-tab-${t.id}`} onClick={() => setTab(t.id)}
                className={cn("-mb-px border-b-2 px-3 py-2 text-sm transition-colors", tab === t.id ? "border-teal-400 text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {t.label} <span className="ml-1 font-mono text-xs">{t.n}</span>
              </button>
            ))}
          </div>

          {sheets.length > 0 && (
            <div className="space-y-2 rounded-xl border border-border bg-card p-3" data-testid="receivables-update-sheet-products">
              <div className="text-sm font-semibold">Product per sheet <span className="font-normal text-muted-foreground">— set once for every rule read from that sheet</span></div>
              {sheets.map((sh) => {
                const mine = rules.filter((r) => r.sheet === sh);
                const types = [...new Set(mine.map((r) => r.ptype ?? ""))];
                const prods = [...new Set(mine.map((r) => r.products.join(", ")))];
                const guessed = mine.some((r) => r.product_guess || !r.ptype);
                const pt = types.length === 1 ? types[0] : "";
                const pr = pt && prods.length === 1 && mine[0].products.length === 1 ? mine[0].products[0] : "";
                return (
                  <div key={sh} className={cn("flex flex-wrap items-center gap-2 rounded-lg px-2 py-1.5 text-sm", guessed && "bg-amber-50")} data-testid={`ru-sheet-${sh}`}>
                    <b className="w-40 truncate">{sh}</b><span className="text-xs text-muted-foreground">{mine.length} rules{guessed ? " · product not stated in the file" : ""}</span>
                    <SimpleSelect value={pt} onChange={(v) => pickProduct(sh, v, null)} options={Object.keys(masters.data?.product_types ?? {}).map((t) => ({ value: t, label: t }))} placeholder="Product type" testId={`ru-sheet-ptype-${sh}`} className="w-44" />
                    <SimpleSelect value={pr} onChange={(v) => pickProduct(sh, pt, v || null)} allLabel={pt ? `All ${pt}` : "All products"} options={(masters.data?.product_types[pt] ?? []).map((p) => ({ value: p, label: p }))} placeholder="Product" testId={`ru-sheet-product-${sh}`} className="w-56" />
                  </div>
                );
              })}
            </div>
          )}
          {rules.some((r) => r.product_guess) && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-50 px-3 py-2 text-sm" data-testid="receivables-update-product-guess">
              <TriangleAlert className="size-4 text-amber-700" />
              <span className="mr-auto">{rules.filter((r) => r.product_guess).length} rules: the file never names the product — the GVW slabs suggest <b>GCV (goods carrying)</b>. They stay unticked until you confirm.</span>
              <Button size="sm" onClick={() => { setRules((rs) => rs.map((r) => (r.product_guess ? { ...r, product_guess: null, include: r.unparsed.length === 0 } : r))); setCheck(null); }} data-testid="receivables-update-confirm-gcv">Confirm GCV for these rules</Button>
            </div>
          )}
          {tab === "rules" && (
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full text-xs" data-testid="receivables-update-rules">
                <thead className="bg-muted/30 text-left text-muted-foreground">
                  <tr><th className="px-2 py-2">Save</th><th className="px-2">Rule (product / GVW / age)</th><th className="px-2">DIS % (ref)</th><th className="px-2">Receivable %</th><th className="px-2">Conditions decoded</th><th className="px-2">UW remark (verbatim)</th><th className="px-2">Check</th></tr>
                </thead>
                <tbody>
                  {rules.map((r, i) => {
                    const res = rowCheck(i);
                    return (
                      <tr key={i} data-testid={`ru-rule-${i}`} className={cn("border-t border-border/60 align-top", !r.include && "opacity-60", r.unparsed.length > 0 && "bg-amber-500/5")}>
                        <td className="px-2 py-2"><Checkbox aria-label={`Save rule ${i + 1}`} checked={r.include} onCheckedChange={(v) => editRule(i, { include: !!v })} data-testid={`ru-rule-include-${i}`} /></td>
                        <td className="max-w-72 px-2 py-2"><div className="font-medium" data-testid={`ru-rule-name-${i}`}>{r.name}</div><div className="text-muted-foreground">{r.source_ref}</div></td>
                        <td className="px-2 py-2 font-mono">{r.dis_percent ?? "—"}</td>
                        <td className="px-2 py-2">
                          <div className="flex flex-col gap-1">
                            {RATE_KEYS.filter((k) => r[k] != null || k === "net_percent").map((k) => (
                              <label key={k} className="flex items-center gap-1"><span className="w-16 text-muted-foreground">{RATE_LABEL[k]}</span>
                                <Input type="number" step="0.01" className="h-7 w-20 font-mono" value={r[k] ?? ""} data-testid={`ru-rule-${k}-${i}`}
                                  onChange={(e) => editRule(i, { [k]: e.target.value === "" ? null : Number(e.target.value) } as Partial<AutoRule>)} /></label>
                            ))}
                          </div>
                        </td>
                        <td className="max-w-80 px-2 py-2"><div className="flex flex-wrap gap-1">{r.conditions.map((x, j) => <span key={j} className="rounded bg-muted px-1.5 py-0.5">{x}</span>)}</div>
                          {r.unparsed.length > 0 && <div className="mt-1 flex items-start gap-1 text-amber-700"><TriangleAlert className="mt-0.5 size-3 shrink-0" /> Not converted: {r.unparsed.join(" · ")}</div>}</td>
                        <td className="max-w-64 px-2 py-2 text-muted-foreground">{r.uw_remarks ?? "—"}</td>
                        <td className="min-w-40 px-2 py-2" data-testid={`ru-rule-check-${i}`}>
                          {res?.action === "error" && <span className="text-red-700">{res.error}</span>}
                          {res && res.action !== "error" && <span className={cn("rounded px-1.5 py-0.5", ACT[res.action])}>{res.action === "create" ? "New rule" : res.action === "update" ? res.changes.join(", ") : "No change"}</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {tab === "zones" && (
            <div className="grid gap-3 md:grid-cols-2" data-testid="receivables-update-zones">
              {zones.length === 0 && <p className="text-sm text-muted-foreground">No RTO lists in this file.</p>}
              {zones.map((z, i) => (
                <div key={i} className="rounded-xl border border-border p-3" data-testid={`ru-zone-${i}`}>
                  <label className="flex items-center gap-2 font-medium"><Checkbox checked={z.include} onCheckedChange={(v) => { setZones((zs) => zs.map((x, j) => (j === i ? { ...x, include: !!v } : x))); setCheck(null); }} data-testid={`ru-zone-include-${i}`} /> {z.name} <span className="font-mono text-xs text-muted-foreground">{z.rtos.length} codes</span></label>
                  <div className="mt-2 flex flex-wrap gap-1 font-mono text-[11px]">{z.rtos.map((r) => <span key={r} className="rounded bg-muted px-1.5 py-0.5">{r}</span>)}</div>
                </div>
              ))}
            </div>
          )}

          {tab === "declined" && (
            <div className="space-y-2" data-testid="receivables-update-declined">
              {declined.length === 0 && <p className="text-sm text-muted-foreground">No declined lists in this file.</p>}
              {declined.map((d, i) => (
                <div key={i} className={cn("rounded-xl border border-border p-3 text-xs", !d.include && "opacity-60")} data-testid={`ru-declined-${i}`}>
                  <label className="flex flex-wrap items-center gap-2 text-sm"><Checkbox checked={d.include} onCheckedChange={(v) => { setDeclined((ds) => ds.map((x, j) => (j === i ? { ...x, include: !!v } : x))); setCheck(null); }} data-testid={`ru-declined-include-${i}`} />
                    <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-xs font-semibold uppercase text-red-700">{d.kind === "rto" ? "Declined RTO" : d.kind === "model" ? "Declined model" : "Declined vehicle"}</span> {d.summary}</label>
                  <div className="mt-1 text-muted-foreground">{[d.product_type, d.gvw_min != null || d.gvw_max != null ? `GVW ${d.gvw_min ?? 0}–${d.gvw_max ?? "∞"}` : null, d.age_min != null ? `age > ${Math.floor(d.age_min)} yrs` : null, d.note].filter(Boolean).join(" · ")} · {d.source_ref}</div>
                  {d.rtos.length > 0 && <div className="mt-1 flex flex-wrap gap-1 font-mono">{d.rtos.map((r) => <span key={r} className="rounded bg-muted px-1.5 py-0.5">{r}</span>)}</div>}
                </div>
              ))}
              <p className="text-[11px] text-muted-foreground">“Except New &lt;Make&gt;” is saved as a rule condition (Exclude new make) — never also as a declined model.</p>
            </div>
          )}

          {tab === "confirm" && (
            <ul className="space-y-2" data-testid="receivables-update-confirmations">
              {read.confirmations.length === 0 && <li className="text-sm text-muted-foreground">Nothing needs confirmation.</li>}
              {read.confirmations.map((x, i) => (
                <li key={i} className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs" data-testid={`ru-confirm-${i}`}>
                  <div className="font-semibold text-amber-800">“{x.text}”</div>
                  <div>{x.reason}</div>
                  <div className="text-muted-foreground">{x.source_ref}{x.suggestions.length > 0 && ` · suggestions: ${x.suggestions.join(" / ")}`}</div>
                </li>
              ))}
            </ul>
          )}

          {tab === "notes" && <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground" data-testid="receivables-update-notes">{read.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}

          {check && (
            <div className="space-y-2 rounded-xl border border-border bg-muted/10 p-3" data-testid="receivables-update-check-result">
              <div className="text-sm font-semibold">{check.rules.created} new · {check.rules.updated} changed · {check.rules.unchanged} unchanged rules{check.rules.errors.length ? ` · ${check.rules.errors.length} with problems` : ""}</div>
              {check.rules.rows.filter((r) => r.action === "update").map((r) => <div key={r.row} className="text-xs text-sky-700" data-testid={`ru-diff-${r.row}`}>{r.name}: {r.changes.join(", ")} (from {r.effective_from})</div>)}
              {check.rules.errors.map((e) => <div key={e.row} className="text-xs text-red-700">Rule {e.row}: {e.error}</div>)}
              <ActionList items={[...check.brokers, ...check.zones, ...check.declined]} testId="receivables-update-actions" />
            </div>
          )}

          <div className="sticky bottom-0 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-background/90 p-3 backdrop-blur">
            <span className="mr-auto text-xs text-muted-foreground">{rules.filter((r) => r.include).length} rules · {insurer || "pick the company"} · from {validFrom || "—"} · Payables are not touched</span>
            <Button variant="ghost" onClick={() => { setRead(null); setCheck(null); }} data-testid="receivables-update-discard"><X className="size-4" /> Discard</Button>
            <Button variant="outline" disabled={!insurer || !validFrom || preview.isPending} onClick={() => preview.mutate()} data-testid="receivables-update-check"><ListChecks className="size-4" /> {preview.isPending ? "Checking…" : "Check changes"}</Button>
            <Button disabled={!check || blocking || save.isPending} onClick={() => save.mutate()} data-testid="receivables-update-save"><Save className="size-4" /> {save.isPending ? "Saving…" : "Save all approved"}</Button>
          </div>
        </section>
      )}

      <section className="space-y-2" data-testid="receivables-update-history">
        <h2 className="flex items-center gap-2 font-heading text-lg font-semibold"><History className="size-4" /> Upload history</h2>
        {(batches.data ?? []).length === 0 && <p className="text-sm text-muted-foreground">No uploads yet.</p>}
        {(batches.data ?? []).map((b) => (
          <div key={b.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border px-3 py-2 text-xs" data-testid={`ru-batch-${b.id}`}>
            <span className="font-medium">{b.file_name}</span><span>{b.insurer}</span><span className="text-muted-foreground">from {b.valid_from} · {b.by_name} · {new Date(b.at).toLocaleString("en-IN")}</span>
            <span className="mr-auto">{b.summary}</span>
            {b.rolled_back_at ? <span className="rounded bg-muted px-1.5 py-0.5">Rolled back {new Date(b.rolled_back_at).toLocaleString("en-IN")}</span>
              : b.can_rollback ? <Button size="sm" variant="outline" disabled={rollback.isPending} onClick={() => { if (window.confirm("Roll back this upload? Its new rules, declined entries and RTO groups are removed and changed ones restored.")) rollback.mutate(b.id); }} data-testid={`ru-batch-rollback-${b.id}`}><RotateCcw className="size-3.5" /> Rollback this upload</Button>
                : <span className="flex items-center gap-1 text-muted-foreground"><CheckCircle2 className="size-3" /> saved</span>}
          </div>
        ))}
      </section>
    </div>
  );
}
