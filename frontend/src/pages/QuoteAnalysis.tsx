import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiGet, apiPost } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import type { QuoteAnalysis as Analysis, RefreshResult } from "@/lib/types";

const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString("en-IN", { month: "short", year: "numeric" });

export default function QuoteAnalysis() {
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ["calc-analysis"], queryFn: () => apiGet<Analysis>("/calculator/analysis?months=12") });
  const refresh = useMutation({
    mutationFn: () => apiPost<RefreshResult>("/calculator/analysis/refresh-conversions", {}),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["calc-analysis"] }); qc.invalidateQueries({ queryKey: ["calc-quotes"] }); toast.success(`Checked ${r.checked} quotation(s) · ${r.converted} converted`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const a = data.data;
  const max = Math.max(1, ...(a?.months ?? []).map((m) => m.quotes));
  return (
    <div className="space-y-4 animate-rise">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-heading text-2xl font-bold tracking-tight text-blue-900">Quote Analysis</h2>
          <p className="text-sm text-slate-500">Quotations per month and how many became policies in Policy MIS (matched by registration number, insurer and product). Last 12 months.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" data-testid="analysis-refresh" disabled={refresh.isPending} onClick={() => refresh.mutate()}><RefreshCw className={`size-4 ${refresh.isPending ? "animate-spin" : ""}`} /> Re-check conversions</Button>
          <a href="/api/calculator/analysis/excel?months=12" data-testid="analysis-excel"><Button className="bg-[#1D4ED8] hover:bg-[#1E40AF]"><FileSpreadsheet className="size-4" /> Download Excel</Button></a>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-3">
        {([["Quotes", a?.total_quotes, "total-quotes"], ["Converted", a?.total_converted, "total-converted"], ["Conversion %", a ? `${a.conversion_percent}%` : "—", "total-percent"]] as const).map(([l, v, id]) => (
          <div key={id} className="rounded-xl border border-blue-100 bg-white px-4 py-3">
            <div className="text-xs text-slate-500">{l}</div>
            <div data-testid={`analysis-${id}`} className="font-mono text-2xl font-semibold tabular text-blue-900">{v ?? "—"}</div>
          </div>
        ))}
      </div>
      {a && a.unchecked > 0 && <p data-testid="analysis-unchecked" className="text-xs text-amber-700">{a.unchecked} quotation(s) not yet matched against Policy MIS — tap “Re-check conversions”.</p>}
      <div className="overflow-hidden rounded-xl border border-blue-100 bg-white">
        <Table>
          <TableHeader><TableRow><TableHead>Month</TableHead><TableHead className="text-right">Quotes</TableHead><TableHead className="text-right">Converted</TableHead><TableHead className="text-right">Conversion %</TableHead><TableHead className="w-1/3" /></TableRow></TableHeader>
          <TableBody data-testid="analysis-table">
            {(a?.months ?? []).map((m) => (
              <TableRow key={m.month} data-testid={`analysis-row-${m.month}`}>
                <TableCell>{monthLabel(m.month)}</TableCell>
                <TableCell className="text-right font-mono">{m.quotes}</TableCell>
                <TableCell className="text-right font-mono text-[#166534]">{m.converted}</TableCell>
                <TableCell className="text-right font-mono font-semibold">{m.conversion_percent}%</TableCell>
                <TableCell>
                  <div className="h-2.5 w-full rounded-full bg-[#E2E8F0]">
                    <div className="relative h-2.5 rounded-full bg-[#93C5FD] transition-[width] duration-500" style={{ width: `${(m.quotes / max) * 100}%` }}>
                      <div className="absolute inset-y-0 left-0 rounded-full bg-[#16A34A]" style={{ width: `${m.quotes ? (m.converted / m.quotes) * 100 : 0}%` }} />
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {!data.isLoading && (a?.months.length ?? 0) === 0 && <TableRow><TableCell colSpan={5} className="py-10 text-center text-sm text-slate-500">No quotations yet.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
      {(a?.partners.length ?? 0) > 0 && (
        <div className="overflow-hidden rounded-xl border border-blue-100 bg-white" data-testid="analysis-partners">
          <p className="px-4 pt-3 text-sm font-semibold text-blue-900">Partner-wise conversion</p>
          <Table>
            <TableHeader><TableRow><TableHead>Partner</TableHead><TableHead className="text-right">Quotes</TableHead><TableHead className="text-right">Converted</TableHead><TableHead className="text-right">Conversion %</TableHead></TableRow></TableHeader>
            <TableBody>
              {a!.partners.map((p) => (
                <TableRow key={p.agent_id ?? "none"} data-testid={`analysis-partner-${p.agent_id ?? "none"}`}>
                  <TableCell>{p.agent_name}</TableCell><TableCell className="text-right font-mono">{p.quotes}</TableCell>
                  <TableCell className="text-right font-mono text-[#166534]">{p.converted}</TableCell><TableCell className="text-right font-mono font-semibold">{p.conversion_percent}%</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
