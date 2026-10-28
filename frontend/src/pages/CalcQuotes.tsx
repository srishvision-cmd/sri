import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useOutletContext } from "react-router-dom";
import { BadgeCheck, FileDown, MessageCircle, Pencil, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SimpleSelect } from "@/components/SimpleSelect";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiGet, apiGetDownload, apiPost } from "@/lib/api";
import { quoteMessage, shareQuoteOnWhatsApp, waNumber } from "@/lib/whatsapp";
import { errorMessage, money } from "@/lib/fields";
import type { Quotation, User } from "@/lib/types";

const CONV: Record<string, string> = { not_checked: "Not checked", not_found: "Not in MIS", converted: "Converted", review: "Review" };

export default function CalcQuotes() {
  const me = useOutletContext<User>();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["calc-quotes"], queryFn: () => apiGet<Quotation[]>("/calculator/quotes") });
  const [pick, setPick] = useState<Record<string, string>>({});
  const done = (msg: string) => () => { qc.invalidateQueries({ queryKey: ["calc-quotes"] }); toast.success(msg); };
  const onError = (e: unknown) => toast.error(errorMessage(e));
  const finalise = useMutation({ mutationFn: ({ id, insurer }: { id: string; insurer: string }) => apiPost<Quotation>(`/calculator/quotes/${id}/finalise`, { insurer }), onSuccess: done("Quotation finalised"), onError });
  const verify = useMutation({ mutationFn: (id: string) => apiPost<Quotation>(`/calculator/quotes/${id}/verify`, {}), onSuccess: done("Quotation verified"), onError });
  const convert = useMutation({ mutationFn: (id: string) => apiPost<Quotation>(`/calculator/quotes/${id}/conversion`, {}), onSuccess: (q) => { qc.invalidateQueries({ queryKey: ["calc-quotes"] }); toast.info(`${q.number}: ${CONV[q.conversion.status]}${q.conversion.note ? ` — ${q.conversion.note}` : ""}`); }, onError });
  const rows = list.data ?? [];
  return (
    <div className="space-y-4 animate-rise">
      <div className="flex items-end justify-between">
        <div>
          <h2 className="font-heading text-2xl font-bold tracking-tight text-blue-900">Quote List</h2>
          <p className="text-sm text-slate-500">Saved quotations — edit (keeps every revision), finalise one insurer, download the PDF again from saved data, check Policy MIS conversion.</p>
        </div>
        <Link to="/calculator"><Button className="bg-[#1D4ED8] hover:bg-[#1E40AF]" data-testid="quotes-new">New Quotation</Button></Link>
      </div>
      <div className="overflow-hidden rounded-xl border border-blue-100 bg-white">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Quote</TableHead><TableHead>Customer</TableHead><TableHead>Partner</TableHead><TableHead>Vehicle</TableHead><TableHead>Insurers</TableHead><TableHead>Status</TableHead><TableHead>Conversion</TableHead><TableHead className="text-right">Actions</TableHead>
          </TableRow></TableHeader>
          <TableBody data-testid="quotes-table">
            {rows.map((q) => {
              const low = q.quotes.filter((x) => x.lowest_premium).map((x) => x.insurer);
              const okIns = q.quotes.filter((x) => x.status === "ok").map((x) => x.insurer);
              return (
                <TableRow key={q.id} data-testid={`quote-row-${q.number}`}>
                  <TableCell className="font-mono text-xs">{q.number}<div className="text-[10px] text-slate-500">rev {q.revision} · {new Date(q.updated_at).toLocaleDateString("en-IN")} · {q.created_by_name}</div></TableCell>
                  <TableCell>{q.vehicle.customer_name}<div className="text-[11px] text-slate-500">{q.vehicle.customer_type}</div></TableCell>
                  <TableCell className="text-xs" data-testid={`quote-partner-${q.number}`}>{q.agent_name ?? "—"}</TableCell>
                  <TableCell className="text-xs">{q.vehicle.reg_no ?? "—"}<div className="text-slate-500">{q.vehicle.product_type} · {q.vehicle.policy_type}</div></TableCell>
                  <TableCell className="text-xs">
                    {q.quotes.map((x) => <div key={x.insurer} className={x.status === "ok" ? "" : "text-red-600"}>{x.insurer}: {x.status === "ok" || x.status === "incomplete" ? money(x.breakdown.final_premium) : x.status.toUpperCase()}{low.includes(x.insurer) && <span className="ml-1 rounded bg-[#DCFCE7] px-1 text-[10px] text-[#166534]">Lowest</span>}</div>)}
                  </TableCell>
                  <TableCell className="text-xs" data-testid={`quote-status-${q.number}`}>{q.status === "finalised" ? <b className="text-teal-700">Finalised · {q.finalised_insurer}</b> : "Draft"}{q.verified_by_name && <div className="text-blue-700">Verified by {q.verified_by_name}</div>}</TableCell>
                  <TableCell className="text-xs" data-testid={`quote-conversion-${q.number}`}>{CONV[q.conversion.status]}{q.conversion.policy_number && <div className="font-mono">{q.conversion.policy_number}</div>}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap justify-end gap-1">
                      <Link to={`/calculator?id=${q.id}`}><Button size="sm" variant="outline" data-testid={`quote-edit-${q.number}`}><Pencil className="size-3.5" /> Edit</Button></Link>
                      <Button size="sm" variant="outline" data-testid={`quote-pdf-${q.number}`} onClick={() => apiGetDownload(`/calculator/quotes/${q.id}/pdf`, `${q.number}.pdf`).catch((e) => toast.error(errorMessage(e)))}><FileDown className="size-3.5" /> PDF</Button>
                      <Button size="sm" variant="outline" data-testid={`quote-whatsapp-${q.number}`} title={waNumber(q.vehicle.mobile) ? `Send to ${q.vehicle.mobile}` : "No valid customer mobile — pick the contact in WhatsApp"}
                        className="border-[#16A34A] text-[#15803D] hover:bg-[#F0FDF4]"
                        onClick={() => shareQuoteOnWhatsApp(`/calculator/quotes/${q.id}/pdf?sheet=single`, q.number, q.vehicle.mobile, quoteMessage(q.number, q.vehicle, q.quotes))
                          .then((how) => how === "opened" && toast.success("PDF downloaded — attach it in the WhatsApp chat that just opened")).catch((e) => toast.error(errorMessage(e)))}>
                        <MessageCircle className="size-3.5" /> WhatsApp</Button>
                      {q.status === "draft" && okIns.length > 0 && (
                        <>
                          <SimpleSelect testId={`quote-finalise-pick-${q.number}`} value={pick[q.id] ?? ""} onChange={(x) => setPick((p) => ({ ...p, [q.id]: x }))} placeholder="Insurer" className="min-w-28" options={okIns.map((n) => ({ value: n, label: n }))} />
                          <Button size="sm" data-testid={`quote-finalise-${q.number}`} disabled={!pick[q.id]} onClick={() => finalise.mutate({ id: q.id, insurer: pick[q.id] })}>Finalise</Button>
                        </>
                      )}
                      {me.role !== "agent" && !q.verified_by_name && <Button size="sm" variant="outline" data-testid={`quote-verify-${q.number}`} onClick={() => verify.mutate(q.id)}><BadgeCheck className="size-3.5" /> Verify</Button>}
                      <Button size="sm" variant="outline" data-testid={`quote-convert-${q.number}`} onClick={() => convert.mutate(q.id)}><Search className="size-3.5" /> MIS match</Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
            {!list.isLoading && rows.length === 0 && <TableRow><TableCell colSpan={8} className="py-10 text-center text-sm text-slate-500">No quotations yet.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
