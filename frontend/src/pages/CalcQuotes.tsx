import { useState, useSyncExternalStore } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import { ArrowUpDown, BadgeCheck, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Clock, FileText, MessageCircle, MoreVertical, Pencil, Phone, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SimpleSelect } from "@/components/SimpleSelect";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { apiGet, apiGetDownload, apiGetOpen, apiPost } from "@/lib/api";
import { useAgentOptions } from "@/lib/auth";
import { downloadAndOpenWhatsApp, getPdfVersion, pdfState, preparePdf, quoteMessage, shareQuoteOnWhatsApp, shareToast, subscribePdf, waNumber } from "@/lib/whatsapp";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { CalcMeta, Quotation, QuotePage, User } from "@/lib/types";
import { productLabel } from "@/lib/productNames";

type Filters = { date_from: string; date_to: string; product: string; insurer: string; partner: string; status: string; conversion: string };
const EMPTY: Filters = { date_from: "", date_to: "", product: "", insurer: "", partner: "", status: "", conversion: "" };
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const dmy = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB") : "");

/** Converted / Pending Match / Not Matched — same buckets as the server filter. */
function misState(q: Quotation): { key: "converted" | "pending" | "not_matched"; label: string; sub: string } {
  const c = q.conversion;
  const reg = (q.vehicle.reg_no ?? "").replace(/[^A-Za-z0-9]/g, "");
  if (c.status === "converted") return { key: "converted", label: "Converted", sub: c.policy_number ? `Policy No: ${c.policy_number}` : "" };
  if (c.status === "review") return { key: "pending", label: "Pending Match", sub: c.note ?? "Check manually" };
  if (c.status === "not_checked" && reg.length >= 6) return { key: "pending", label: "Pending Match", sub: "Auto checking…" };
  return { key: "not_matched", label: "Not matched", sub: reg.length >= 6 ? "" : "No registration no." };
}

function SortHead({ label, k, sort, order, onSort, sub, className }: { label: string; k: string; sort: string; order: string; onSort: (k: string) => void; sub?: string; className?: string }) {
  const on = sort === k;
  return (
    <th className={cn("px-2 py-2 text-left align-middle text-[12px] font-semibold text-[#0F172A] xl:px-3", className)}>
      <button type="button" data-testid={`quotes-sort-${k}`} onClick={() => onSort(k)} className="inline-flex items-center gap-1 text-left transition-colors duration-150 hover:text-[#1D4ED8]">
        {label}<ArrowUpDown className={cn("size-3.5 shrink-0", on ? "text-[#1D4ED8]" : "text-slate-400")} />{on && <span className="sr-only">{order}</span>}
      </button>
      {sub && <div className="text-[11px] font-medium text-[#475569]">{sub}</div>}
    </th>
  );
}

const iconBtn = "inline-flex size-7 shrink-0 items-center justify-center rounded-md border bg-white transition-colors duration-150 disabled:opacity-40";

export default function CalcQuotes() {
  useSyncExternalStore(subscribePdf, getPdfVersion);  // re-render when a PDF finishes preparing
  const me = useOutletContext<User>();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters>(EMPTY);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("created_at");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  const meta = useQuery({ queryKey: ["calc-meta"], queryFn: () => apiGet<CalcMeta>("/calculator/meta") });
  const agents = useAgentOptions(me.role !== "agent");
  const params = new URLSearchParams({ sort, order, page: String(page), size: String(size), ...(search ? { q: search } : {}),
    ...Object.fromEntries(Object.entries(applied).filter(([, v]) => v)) });
  const list = useQuery({ queryKey: ["calc-quotes-page", params.toString()], queryFn: () => apiGet<QuotePage>(`/calculator/quotes/page?${params}`), placeholderData: keepPreviousData });
  const refresh = () => qc.invalidateQueries({ queryKey: ["calc-quotes-page"] });
  const onError = (e: unknown) => toast.error(errorMessage(e));
  const finalise = useMutation({ mutationFn: ({ id, insurer }: { id: string; insurer: string }) => apiPost<Quotation>(`/calculator/quotes/${id}/finalise`, { insurer }), onSuccess: () => { refresh(); toast.success("Quotation finalised"); }, onError });
  const verify = useMutation({ mutationFn: (id: string) => apiPost<Quotation>(`/calculator/quotes/${id}/verify`, {}), onSuccess: () => { refresh(); toast.success("Quotation verified"); }, onError });
  const convert = useMutation({ mutationFn: (id: string) => apiPost<Quotation>(`/calculator/quotes/${id}/conversion`, {}), onSuccess: (x) => { refresh(); const m = misState(x); toast.info(`${x.number}: ${m.label}${m.sub ? ` — ${m.sub}` : ""}`); }, onError });
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / size));
  const onSort = (k: string) => { if (k === sort) setOrder((o) => (o === "asc" ? "desc" : "asc")); else { setSort(k); setOrder(k === "created_at" ? "desc" : "asc"); } setPage(1); };
  const doSearch = () => { setApplied(draft); setSearch(q.trim()); setPage(1); };
  const clear = () => { setDraft(EMPTY); setApplied(EMPTY); setQ(""); setSearch(""); setPage(1); };
  const setF = (k: keyof Filters) => (v: string) => setDraft((p) => ({ ...p, [k]: v }));
  const win = Array.from({ length: Math.min(5, pages) }, (_, i) => Math.min(Math.max(1, page - 2), Math.max(1, pages - 4)) + i);
  const waPath = (x: Quotation) => `/calculator/quotes/${x.id}/pdf?sheet=single&rev=${x.revision}`;
  const share = (x: Quotation) => {
    const args = [waPath(x), x.number, x.vehicle.mobile, quoteMessage(x.number, x.vehicle, x.quotes)] as const;
    shareQuoteOnWhatsApp(...args).then((how) => shareToast(how, toast, () => { downloadAndOpenWhatsApp(...args).then((h) => shareToast(h, toast, () => {})).catch(onError); })).catch(onError);
  };
  const renderActions = (x: Quotation, pre = "quote") => {
    const ok = x.quotes.filter((i) => i.status === "ok").sort((a, b) => a.breakdown.final_premium - b.breakdown.final_premium);
    const canEdit = !(x.status === "finalised" && me.role === "agent");
    return (
                      <div className="flex items-center gap-1">
        {canEdit ? <Link to={`/calculator/compare?id=${x.id}`} title="Edit" data-testid={`${pre}-edit-${x.number}`} className={cn(iconBtn, "border-[#E2E8F0] text-[#0F172A] hover:bg-slate-50")}><Pencil className="size-4" /></Link> : <span className="size-7" />}
        <button type="button" title="Download PDF" data-testid={`${pre}-pdf-${x.number}`} className={cn(iconBtn, "border-[#FECACA] text-[#DC2626] hover:bg-[#FEF2F2]")} onClick={() => apiGetDownload(`/calculator/quotes/${x.id}/pdf`, `Quotation_${x.number}.pdf`).catch(onError)}><FileText className="size-4" /></button>
        <button type="button" title={pdfState(waPath(x)) === "preparing" ? "Preparing PDF… tap again when ready" : waNumber(x.vehicle.mobile) ? `WhatsApp ${x.vehicle.mobile}` : "WhatsApp — pick the contact"} data-testid={`${pre}-whatsapp-${x.number}`} className={cn(iconBtn, "border-[#BBF7D0] text-[#16A34A] hover:bg-[#F0FDF4]", pdfState(waPath(x)) === "preparing" && "animate-pulse")} onPointerEnter={() => preparePdf(waPath(x), x.number)} onFocus={() => preparePdf(waPath(x), x.number)} onTouchStart={() => preparePdf(waPath(x), x.number)}
            onClick={() => share(x)}><MessageCircle className="size-4" /></button>
        <button type="button" title={x.verified_by_name ? `Verified by ${x.verified_by_name}` : me.role === "agent" ? "Verification by back office" : "Verify"} data-testid={`${pre}-verify-${x.number}`} disabled={me.role === "agent" || !!x.verified_by_name || verify.isPending}
          className={cn(iconBtn, "border-[#BFDBFE] text-[#1D4ED8] hover:bg-[#EFF6FF]")} onClick={() => verify.mutate(x.id)}><BadgeCheck className="size-4" /></button>
        <DropdownMenu>
          <DropdownMenuTrigger data-testid={`${pre}-more-${x.number}`} className={cn(iconBtn, "border-[#E2E8F0] text-[#0F172A] hover:bg-slate-50")}><MoreVertical className="size-4" /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-52">
            <DropdownMenuItem data-testid={`${pre}-preview-${x.number}`} onClick={() => apiGetOpen(`/calculator/quotes/${x.id}/pdf?inline=true`, `Quotation_${x.number}.pdf`).catch(onError)}>Preview PDF</DropdownMenuItem>
          <DropdownMenuItem data-testid={`${pre}-ai-explain-${x.number}`} onClick={() => nav(`/ai?mode=explain&quote=${x.id}`)}>Explain with AI</DropdownMenuItem>
          <DropdownMenuItem data-testid={`${pre}-ai-mismatch-${x.number}`} onClick={() => nav(`/ai?mode=mismatch&quote=${x.id}`)}>Portal mismatch (AI)</DropdownMenuItem>
          <DropdownMenuItem data-testid={`${pre}-convert-${x.number}`} onClick={() => convert.mutate(x.id)}>Re-check Policy MIS match</DropdownMenuItem>
            {x.status === "draft" && ok.length > 0 && <><DropdownMenuSeparator /><DropdownMenuGroup><DropdownMenuLabel className="text-[11px] text-slate-500">Finalise with</DropdownMenuLabel>
              {ok.map((i) => <DropdownMenuItem key={i.insurer} data-testid={`${pre}-finalise-${x.number}-${i.insurer.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} onClick={() => finalise.mutate({ id: x.id, insurer: i.insurer })}>{i.insurer} · {inr(i.breakdown.final_premium)}</DropdownMenuItem>)}</DropdownMenuGroup></>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  };
  const lbl = "mb-1 block text-[12px] font-medium text-[#334155]";
  return (
    <div className="space-y-3 animate-rise" data-testid="quotes-page">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <div className="relative min-w-[260px] flex-1 md:max-w-xl">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <Input data-testid="quotes-search" className="h-10 pl-9" placeholder="Search quote no., customer, vehicle no., partner, policy no..." value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && doSearch()} />
        </div>
        <Link to="/calculator/compare"><Button className="h-10 bg-[#1D4ED8] px-4 hover:bg-[#1E40AF]" data-testid="quotes-new"><Plus className="size-4" /> New Quotation</Button></Link>
      </div>

      <div className="grid grid-cols-2 items-end gap-3 rounded-xl border border-[#E2E8F0] bg-white p-3 shadow-sm md:grid-cols-4 xl:grid-cols-[minmax(0,1.5fr)_repeat(5,minmax(0,1fr))_auto_auto]" data-testid="quotes-filters">
        <div className="col-span-2 md:col-span-1"><span className={lbl}>Date Range</span>
          <div className="flex h-9 items-center gap-1 rounded-md border border-[#E2E8F0] px-2"><CalendarDays className="size-4 shrink-0 text-slate-500" />
            <input data-testid="quotes-date-from" type="date" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none" value={draft.date_from} onChange={(e) => setF("date_from")(e.target.value)} />
            <span className="text-slate-400">–</span>
            <input data-testid="quotes-date-to" type="date" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none" value={draft.date_to} onChange={(e) => setF("date_to")(e.target.value)} /></div></div>
        <div><span className={lbl}>Product Category</span><SimpleSelect testId="quotes-filter-product" className="h-9 w-full" value={draft.product} onChange={setF("product")} allLabel="All Products" placeholder="All Products" options={(meta.data?.products ?? []).map((p) => ({ value: p, label: p }))} /></div>
        <div><span className={lbl}>Insurance Company</span><SimpleSelect testId="quotes-filter-insurer" searchable className="h-9 w-full" value={draft.insurer} onChange={setF("insurer")} allLabel="All Companies" placeholder="All Companies" options={(meta.data?.insurers ?? []).map((i) => ({ value: i.name, label: i.name }))} /></div>
        <div><span className={lbl}>Partner</span>{me.role === "agent" ? <Input readOnly className="h-9 bg-[#F8FAFC]" value={me.full_name} data-testid="quotes-filter-partner-self" />
          : <SimpleSelect testId="quotes-filter-partner" searchable className="h-9 w-full" value={draft.partner} onChange={setF("partner")} allLabel="All Partners" placeholder="All Partners" options={(agents.data ?? []).map((a) => ({ value: a.id, label: a.full_name }))} />}</div>
        <div><span className={lbl}>Quote Status</span><SimpleSelect testId="quotes-filter-status" className="h-9 w-full" value={draft.status} onChange={setF("status")} allLabel="All Status" placeholder="All Status" options={[{ value: "draft", label: "Draft" }, { value: "finalised", label: "Finalised" }]} /></div>
        <div><span className={lbl}>Conversion Status</span><SimpleSelect testId="quotes-filter-conversion" className="h-9 w-full" value={draft.conversion} onChange={setF("conversion")} allLabel="All" placeholder="All" options={[{ value: "converted", label: "Converted" }, { value: "pending", label: "Pending Match" }, { value: "not_matched", label: "Not Matched" }]} /></div>
        <Button data-testid="quotes-search-btn" className="h-9 bg-[#1D4ED8] px-6 hover:bg-[#1E40AF]" onClick={doSearch}>Search</Button>
        <Button data-testid="quotes-clear-btn" variant="outline" className="h-9 px-5" onClick={clear}>Clear</Button>
      </div>

      <div className="rounded-xl border border-[#E2E8F0] bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-2 pt-3">
          <div>
            <h2 className="font-heading text-2xl font-extrabold tracking-tight text-[#0F2D63]">Quote List</h2>
            <p className="text-[13px] text-[#64748B]">Saved quotations — edit, finalise one insurer, download PDF and check Policy MIS conversion (auto match).</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="mr-1 text-[#334155]" data-testid="quotes-total">Total: <b>{total}</b></span>
            <SimpleSelect testId="quotes-page-size" className="h-9 w-32" value={String(size)} onChange={(x) => { setSize(Number(x) || 25); setPage(1); }} placeholder="25 per page" options={[25, 50, 100].map((n) => ({ value: String(n), label: `${n} per page` }))} />
            <div className="flex items-center gap-1" data-testid="quotes-pagination">
              <button type="button" data-testid="quotes-page-first" className={cn(iconBtn, "size-9 border-[#E2E8F0] hover:bg-slate-50")} disabled={page <= 1} onClick={() => setPage(1)}><ChevronsLeft className="size-4" /></button>
              <button type="button" data-testid="quotes-page-prev" className={cn(iconBtn, "size-9 border-[#E2E8F0] hover:bg-slate-50")} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}><ChevronLeft className="size-4" /></button>
              {win.map((n) => <button key={n} type="button" data-testid={`quotes-page-${n}`} onClick={() => setPage(n)} className={cn(iconBtn, "size-9 text-[13px] font-medium", n === page ? "border-[#1D4ED8] bg-[#1D4ED8] text-white" : "border-[#E2E8F0] hover:bg-slate-50")}>{n}</button>)}
              <button type="button" data-testid="quotes-page-next" className={cn(iconBtn, "size-9 border-[#E2E8F0] hover:bg-slate-50")} disabled={page >= pages} onClick={() => setPage((p) => p + 1)}><ChevronRight className="size-4" /></button>
              <button type="button" data-testid="quotes-page-last" className={cn(iconBtn, "size-9 border-[#E2E8F0] hover:bg-slate-50")} disabled={page >= pages} onClick={() => setPage(pages)}><ChevronsRight className="size-4" /></button>
            </div>
          </div>
        </div>
        <div className={cn("divide-y divide-[#EEF2F7] border-t border-[#E2E8F0] lg:hidden", list.isFetching && "opacity-70")} data-testid="quotes-cards">
          {rows.map((x) => {
            const ok = x.quotes.filter((i) => i.status === "ok").sort((a, b) => a.breakdown.final_premium - b.breakdown.final_premium);
            const best = (x.finalised_insurer && ok.find((i) => i.insurer === x.finalised_insurer)) || ok[0];
            const m = misState(x);
            return (
              <div key={x.id} data-testid={`quote-card-${x.number}`} className="space-y-1.5 px-3 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0"><div className="text-[13px] font-semibold text-[#0F172A]">{x.number} <span className="text-[11px] font-normal text-[#64748B]">· rev {x.revision} · {dmy(x.updated_at)}</span></div>
                    <div className="truncate text-[12.5px] font-semibold uppercase text-[#0F172A]">{x.vehicle.customer_name}</div>
                    <div className="truncate text-[11.5px] text-[#64748B]">{x.vehicle.reg_no || "—"} · {productLabel(x.vehicle.product_code) || x.vehicle.product_type} · {x.agent_name ?? "—"}</div></div>
                  <span className={cn("shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold", x.status === "finalised" ? "bg-[#DCFCE7] text-[#166534]" : "bg-[#FEF3C7] text-[#92400E]")}>{x.status === "finalised" ? "Finalised" : "Draft"}</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">{best ? <span className="text-[12px] text-[#0F172A]">{best.insurer} <b className="font-heading text-[15px] text-[#1D4ED8]">{inr(best.breakdown.final_premium)}</b>{x.quotes.length > 1 && <span className="text-[11px] text-[#64748B]"> · {x.quotes.length} insurers</span>}</span> : <span className="text-[12px] text-[#B91C1C]">No complete premium</span>}
                    <div className={cn("text-[11px]", m.key === "converted" ? "text-[#166534]" : "text-[#475569]")}>{m.label}{m.sub ? ` · ${m.sub}` : ""}</div></div>
                  {renderActions(x, "card")}
                </div>
              </div>
            );
          })}
          {!list.isLoading && rows.length === 0 && <p className="py-8 text-center text-sm text-slate-500">No quotations match these filters.</p>}
        </div>
        <div className="hidden lg:block">
          <table className={cn("w-full table-fixed border-collapse transition-opacity duration-150", list.isFetching && "opacity-70")}>
            <colgroup><col className="w-[11.5%]" /><col className="w-[12%]" /><col className="w-[10%]" /><col className="w-[12%]" /><col /><col className="w-[7.5%]" /><col className="w-[13%]" /><col className="w-[168px]" /></colgroup>
            <thead className="border-y border-[#E2E8F0] bg-[#F8FAFC]"><tr>
              <SortHead label="Quote No." sub="Date / Revision" k="created_at" sort={sort} order={order} onSort={onSort} />
              <SortHead label="Customer" k="customer" sort={sort} order={order} onSort={onSort} />
              <SortHead label="Partner" k="partner" sort={sort} order={order} onSort={onSort} />
              <SortHead label="Vehicle" k="vehicle" sort={sort} order={order} onSort={onSort} />
              <SortHead label="Insurers / Premium" k="premium" sort={sort} order={order} onSort={onSort} />
              <SortHead label="Status" k="status" sort={sort} order={order} onSort={onSort} />
              <SortHead label="MIS Conversion" k="conversion" sort={sort} order={order} onSort={onSort} />
              <th className="px-2 py-2 text-left text-[12px] font-semibold text-[#0F172A]">Actions</th>
            </tr></thead>
            <tbody data-testid="quotes-table">
              {rows.map((x) => {
                const ok = x.quotes.filter((i) => i.status === "ok").sort((a, b) => a.breakdown.final_premium - b.breakdown.final_premium);
                const best = (x.finalised_insurer && ok.find((i) => i.insurer === x.finalised_insurer)) || ok[0];
                const others = x.quotes.filter((i) => i !== best);
                const m = misState(x);
                const cell = "border-r border-[#F1F5F9] px-2 py-1.5 align-middle last:border-r-0 xl:px-3 min-w-0 break-words";
                return (
                  <tr key={x.id} data-testid={`quote-row-${x.number}`} className="border-b border-[#EEF2F7] transition-colors duration-150 hover:bg-[#F8FAFF]">
                    <td className={cell}><div className="whitespace-nowrap text-[11.5px] font-semibold text-[#0F172A] xl:text-[12.5px]">{x.number}</div><div className="text-[11px] leading-tight text-[#64748B]">rev {x.revision} · {dmy(x.updated_at)}</div>
                      <span className="mt-0.5 inline-block rounded bg-[#DBEAFE] px-1.5 text-[10.5px] font-medium text-[#1D4ED8]">Latest</span></td>
                    <td className={cell}><div className="text-[13px] font-semibold uppercase text-[#0F172A]" data-testid={`quote-customer-${x.number}`}>{x.vehicle.customer_name}</div><div className="text-[11.5px] text-[#64748B]">{x.vehicle.customer_type}</div>
                      {x.vehicle.mobile && <div className="flex items-center gap-1 text-[11.5px] text-[#334155]"><Phone className="size-3" />{x.vehicle.mobile}</div>}</td>
                    <td className={cn(cell, "text-[13px] text-[#0F172A]")} data-testid={`quote-partner-${x.number}`}>{x.agent_name ?? "—"}</td>
                    <td className={cell}><div className="truncate text-[12.5px] font-semibold text-[#0F172A]" title={x.vehicle.reg_no ?? ""}>{x.vehicle.reg_no || "—"}</div><div className="line-clamp-2 text-[11px] text-[#64748B]">{x.vehicle.product_code && x.vehicle.product_code !== x.vehicle.product_type ? productLabel(x.vehicle.product_code) : x.vehicle.product_type} · {x.vehicle.policy_type}</div></td>
                    <td className={cell} data-testid={`quote-insurers-${x.number}`}>
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="min-w-0 flex-1">{best ? <><div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12.5px] font-semibold text-[#0F172A]"><span className="truncate">{best.insurer}</span>{best.lowest_premium && <span className="rounded bg-[#DCFCE7] px-1.5 text-[10.5px] font-medium text-[#166534]">Lowest</span>}</div>
                          <div className="font-heading text-[17px] font-extrabold leading-tight text-[#1D4ED8]">{inr(best.breakdown.final_premium)}</div></> : <span className="text-[12px] text-[#B91C1C]">No complete premium</span>}</div>
                        {others.length > 0 && <div className="hidden min-w-0 flex-1 border-l border-[#E2E8F0] pl-2 text-[11px] text-[#475569] xl:block">
                          {others.slice(0, 2).map((i) => <div key={i.insurer} className="flex justify-between gap-3"><span className="truncate">{i.insurer}</span><span className={i.status === "ok" ? "" : "text-[#B91C1C]"}>{i.status === "ok" ? inr(i.breakdown.final_premium) : i.status.toUpperCase()}</span></div>)}
                          {others.length > 2 && <div className="text-[#1D4ED8]">+ {others.length - 2} more</div>}</div>}
                      </div></td>
                    <td className={cell} data-testid={`quote-status-${x.number}`}>
                      <span className={cn("inline-block rounded-md px-2.5 py-0.5 text-[12px] font-semibold", x.status === "finalised" ? "bg-[#DCFCE7] text-[#166534]" : "bg-[#FEF3C7] text-[#92400E]")}>{x.status === "finalised" ? "Finalised" : "Draft"}</span>
                      {x.verified_by_name && <div className="mt-0.5 flex items-center gap-1 text-[10.5px] text-[#1D4ED8]"><BadgeCheck className="size-3" />Verified</div>}</td>
                    <td className={cell} data-testid={`quote-conversion-${x.number}`}>
                      <span className={cn("inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] font-medium", m.key === "converted" ? "bg-[#DCFCE7] text-[#166534]" : "bg-[#F1F5F9] text-[#475569]")}>
                        {m.key === "converted" ? <CheckCircle2 className="size-4 fill-[#16A34A] text-white" /> : <Clock className="size-3.5" />}{m.label}</span>
                      <div className="break-all text-[11px] leading-tight text-[#475569]">{m.sub || "—"}</div>
                      {m.key === "converted" && x.conversion.note && /^\d{4}-\d{2}-\d{2}/.test(x.conversion.note) && <div className="text-[11.5px] text-[#475569]">{dmy(x.conversion.note)}</div>}</td>
                    <td className="px-2 py-1.5 align-middle">
                      {renderActions(x)}</td>
                  </tr>
                );
              })}
              {!list.isLoading && rows.length === 0 && <tr><td colSpan={8} className="py-10 text-center text-sm text-slate-500" data-testid="quotes-empty">No quotations match these filters.</td></tr>}
              {list.isLoading && <tr><td colSpan={8} className="py-10 text-center text-sm text-slate-500">Loading…</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
