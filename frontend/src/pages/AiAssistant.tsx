import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { BarChart3, Bot, Copy, FileSearch, MessageSquareText, Plus, Scale, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiGet, apiStream } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { AiMessage, AiMismatchIn, AiSession, QuotePage } from "@/lib/types";

type Mode = "chat" | "explain" | "mismatch" | "insights";
const MODES: { k: Mode; label: string; icon: typeof Bot }[] = [
  { k: "chat", label: "Ask anything", icon: MessageSquareText }, { k: "explain", label: "Explain a quotation", icon: FileSearch },
  { k: "mismatch", label: "Portal mismatch helper", icon: Scale }, { k: "insights", label: "Policy MIS insights", icon: BarChart3 }];
const errText = (e: unknown) => (e instanceof Error && !("status" in e) ? e.message : errorMessage(e, "AI request failed"));
const SUGGEST = ["How many quotations converted to policies this month?", "Which partner has the most pending matches?", "Summarise my last 5 quotations", "Which insurer was cheapest most often?"];

function Answer({ text, busy, testId }: { text: string; busy: boolean; testId: string }) {
  if (!text && !busy) return null;
  return (
    <div className="relative rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-sm" data-testid={testId}>
      {text && <button type="button" data-testid={`${testId}-copy`} title="Copy" className="absolute right-2 top-2 rounded-md p-1.5 text-slate-500 transition-colors duration-150 hover:bg-slate-100"
        onClick={() => navigator.clipboard.writeText(text).then(() => toast.success("Copied"))}><Copy className="size-4" /></button>}
      <div className="whitespace-pre-wrap pr-8 text-[13.5px] leading-relaxed text-[#0F172A]">{text}{busy && <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-[#1D4ED8] align-middle" />}</div>
    </div>
  );
}

function QuotePicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const q = useQuery({ queryKey: ["ai-quote-pick"], queryFn: () => apiGet<QuotePage>("/calculator/quotes/page?size=100") });
  return <SimpleSelect testId="ai-quote-picker" searchable className="h-9 w-full md:w-[420px]" value={value} onChange={onChange} placeholder="Pick a quotation"
    options={(q.data?.items ?? []).map((x) => ({ value: x.id, label: `${x.number} · ${x.vehicle.customer_name} · ${x.vehicle.reg_no ?? x.vehicle.product_type}` }))} />;
}

export default function AiAssistant() {
  const [sp, setSp] = useSearchParams();
  const mode = (sp.get("mode") as Mode) || "chat";
  const [quoteId, setQuoteId] = useState(sp.get("quote") ?? "");
  const [out, setOut] = useState("");
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  // chat
  const [sid, setSid] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<{ role: "user" | "assistant"; text: string }[]>([]);
  const [input, setInput] = useState("");
  const sessions = useQuery({ queryKey: ["ai-sessions"], queryFn: () => apiGet<AiSession[]>("/ai/sessions") });
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs]);  // block body: newer Chrome returns a Promise from scrollIntoView
  // mismatch
  const [mm, setMm] = useState<AiMismatchIn>({ insurer: "" });
  const pickedQuote = useQuery({ queryKey: ["calc-quote", quoteId], queryFn: () => apiGet<{ quotes: { insurer: string }[] }>(`/calculator/quotes/${quoteId}`), enabled: !!quoteId && mode === "mismatch" });
  const [days, setDays] = useState("30");

  const run = async (path: string, body: unknown) => {
    setOut(""); setBusy(true);
    try { await apiStream(path, body, (t) => setOut((p) => p + t)); } catch (e) { toast.error(errText(e)); } finally { setBusy(false); }
  };
  const send = async (text: string) => {
    if (!text.trim() || busy) return;
    setInput(""); setBusy(true);
    setMsgs((m) => [...m, { role: "user", text }, { role: "assistant", text: "" }]);
    try {
      const h = await apiStream("/ai/chat", { session_id: sid, message: text }, (t) => setMsgs((m) => [...m.slice(0, -1), { role: "assistant", text: m[m.length - 1].text + t }]));
      if (!sid) setSid(h.get("X-Session-Id"));
      qc.invalidateQueries({ queryKey: ["ai-sessions"] });
    } catch (e) {
      toast.error(errText(e));
      setMsgs((m) => (m[m.length - 1]?.text ? m : m.slice(0, -1)));
    } finally { setBusy(false); }
  };
  const openSession = async (s: AiSession) => {
    try { setSid(s.id); setMsgs((await apiGet<AiMessage[]>(`/ai/sessions/${s.id}`)).map((m) => ({ role: m.role, text: m.text }))); } catch (e) { toast.error(errText(e)); }
  };
  const setMode = (k: Mode) => { setOut(""); setSp((p) => { p.set("mode", k); return p; }); };
  const num = (k: keyof AiMismatchIn) => (e: React.ChangeEvent<HTMLInputElement>) => setMm((p) => ({ ...p, [k]: e.target.value === "" ? null : Number(e.target.value) }));

  return (
    <div className="space-y-3 animate-rise" data-testid="ai-page">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 font-heading text-2xl font-extrabold tracking-tight text-[#0F2D63]"><Bot className="size-6 text-[#1D4ED8]" /> AI Assistant</h1>
          <p className="text-[13px] text-[#64748B]">ChatGPT answers from your own quotations and Policy MIS only — never commission or internal rules. Check important figures before sending.</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5" role="tablist">
        {MODES.map(({ k, label, icon: I }) => <button key={k} type="button" role="tab" aria-selected={mode === k} data-testid={`ai-tab-${k}`} onClick={() => setMode(k)}
          className={cn("inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors duration-150", mode === k ? "border-[#1D4ED8] bg-[#1D4ED8] text-white" : "border-[#E2E8F0] bg-white text-[#334155] hover:bg-slate-50")}><I className="size-4" />{label}</button>)}
      </div>

      {mode === "chat" && (
        <div className="grid gap-3 lg:grid-cols-[230px_1fr]">
          <aside className="rounded-xl border border-[#E2E8F0] bg-white p-2 shadow-sm" data-testid="ai-sessions">
            <Button data-testid="ai-new-chat" variant="outline" className="mb-2 h-8 w-full" onClick={() => { setSid(null); setMsgs([]); }}><Plus className="size-4" /> New chat</Button>
            <div className="max-h-[420px] space-y-0.5 overflow-y-auto">
              {(sessions.data ?? []).map((s) => <button key={s.id} type="button" data-testid={`ai-session-${s.id}`} onClick={() => openSession(s)}
                className={cn("block w-full truncate rounded-md px-2 py-1.5 text-left text-[12.5px] transition-colors duration-150", s.id === sid ? "bg-[#EFF6FF] text-[#1D4ED8]" : "text-[#334155] hover:bg-slate-50")}>{s.title}</button>)}
              {!sessions.data?.length && <p className="px-2 py-3 text-[12px] text-slate-500">No conversations yet.</p>}
            </div>
          </aside>
          <section className="flex min-h-[460px] flex-col rounded-xl border border-[#E2E8F0] bg-white shadow-sm">
            <div className="flex-1 space-y-3 overflow-y-auto p-4" data-testid="ai-messages">
              {!msgs.length && <div className="space-y-2"><p className="text-[13px] text-slate-500">Try asking:</p>
                <div className="flex flex-wrap gap-2">{SUGGEST.map((s, i) => <button key={s} type="button" data-testid={`ai-suggest-${i}`} onClick={() => send(s)} className="rounded-full border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-1 text-[12.5px] text-[#1D4ED8] transition-colors duration-150 hover:bg-[#DBEAFE]">{s}</button>)}</div></div>}
              {msgs.map((m, i) => <div key={i} data-testid={`ai-msg-${m.role}-${i}`} className={cn("max-w-[85%] whitespace-pre-wrap rounded-xl px-3 py-2 text-[13.5px] leading-relaxed", m.role === "user" ? "ml-auto bg-[#1D4ED8] text-white" : "bg-[#F1F5F9] text-[#0F172A]")}>
                {m.text}{busy && i === msgs.length - 1 && m.role === "assistant" && <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-[#1D4ED8] align-middle" />}</div>)}
              <div ref={endRef} />
            </div>
            <form className="flex gap-2 border-t border-[#E2E8F0] p-3" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
              <Input data-testid="ai-chat-input" className="h-10" placeholder="Ask about your quotations, conversions, partners, insurers…" value={input} onChange={(e) => setInput(e.target.value)} maxLength={2000} />
              <Button data-testid="ai-chat-send" type="submit" disabled={busy || !input.trim()} className="h-10 bg-[#1D4ED8] hover:bg-[#1E40AF]"><Send className="size-4" /></Button>
            </form>
          </section>
        </div>
      )}

      {mode === "explain" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E2E8F0] bg-white p-3 shadow-sm">
            <QuotePicker value={quoteId} onChange={setQuoteId} />
            <Button data-testid="ai-explain-run" disabled={!quoteId || busy} className="h-9 bg-[#1D4ED8] hover:bg-[#1E40AF]" onClick={() => run(`/ai/quotes/${quoteId}/explain`, {})}>{busy ? "Writing…" : "Explain for customer"}</Button>
          </div>
          <Answer text={out} busy={busy} testId="ai-explain-output" />
        </div>
      )}

      {mode === "mismatch" && (
        <div className="space-y-3">
          <div className="grid gap-3 rounded-xl border border-[#E2E8F0] bg-white p-3 shadow-sm md:grid-cols-4">
            <div className="md:col-span-2"><span className="mb-1 block text-[12px] font-medium text-[#334155]">Quotation</span><QuotePicker value={quoteId} onChange={(id) => { setQuoteId(id); setMm({ insurer: "" }); }} /></div>
            <div className="md:col-span-2"><span className="mb-1 block text-[12px] font-medium text-[#334155]">Insurer</span>
              <SimpleSelect testId="ai-mm-insurer" className="h-9 w-full" value={mm.insurer} onChange={(x) => setMm((p) => ({ ...p, insurer: x }))} placeholder="Pick the insurer"
                options={(pickedQuote.data?.quotes ?? []).map((x) => ({ value: x.insurer, label: x.insurer }))} /></div>
            {([["od_basic", "Portal Basic OD ₹"], ["od_total", "Portal Total OD ₹"], ["tp_total", "Portal Total TP ₹"], ["gst", "Portal GST ₹"], ["final_premium", "Portal Final Premium ₹"]] as [keyof AiMismatchIn, string][]).map(([k, l]) =>
              <label key={k} className="text-[12px] font-medium text-[#334155]">{l}<Input data-testid={`ai-mm-${k}`} type="number" className="mt-1 h-9" value={(mm[k] as number | null | undefined) ?? ""} onChange={num(k)} /></label>)}
            <label className="text-[12px] font-medium text-[#334155] md:col-span-3">Other portal lines (optional)<Input data-testid="ai-mm-notes" className="mt-1 h-9" placeholder="e.g. CNG kit 20.96, IMT 23 66.02, LL driver 50" value={mm.notes ?? ""} onChange={(e) => setMm((p) => ({ ...p, notes: e.target.value }))} /></label>
            <div className="flex items-end"><Button data-testid="ai-mm-run" disabled={!quoteId || !mm.insurer || busy} className="h-9 w-full bg-[#1D4ED8] hover:bg-[#1E40AF]" onClick={() => run(`/ai/quotes/${quoteId}/mismatch`, mm)}>{busy ? "Comparing…" : "Find the difference"}</Button></div>
          </div>
          <Answer text={out} busy={busy} testId="ai-mismatch-output" />
        </div>
      )}

      {mode === "insights" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E2E8F0] bg-white p-3 shadow-sm">
            <SimpleSelect testId="ai-insights-days" className="h-9 w-44" value={days} onChange={(x) => setDays(x || "30")} placeholder="Last 30 days" options={[["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["365", "Last 12 months"]].map(([v, l]) => ({ value: v, label: l }))} />
            <Button data-testid="ai-insights-run" disabled={busy} className="h-9 bg-[#1D4ED8] hover:bg-[#1E40AF]" onClick={() => run(`/ai/insights?days=${days}`, {})}>{busy ? "Analysing…" : "Generate insights"}</Button>
          </div>
          <Answer text={out} busy={busy} testId="ai-insights-output" />
        </div>
      )}
    </div>
  );
}
