import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileUp, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiUpload } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import type { QuoteReadOut, QuoteRequest } from "@/lib/types";

const BLANK = { insurer: "", insurer_ref: "", quote_date: "", valid_until: "", idv: "", od_premium: "", tp_premium: "", addon_premium: "", gst: "", total_premium: "", covers: "", policy_type: "", remarks: "" };
const FIELDS: [keyof typeof BLANK, string, string?][] = [["insurer", "Insurance company *"], ["insurer_ref", "Insurer reference no."], ["quote_date", "Quotation date", "date"], ["valid_until", "Quote validity", "date"],
  ["od_premium", "OD premium"], ["tp_premium", "TP premium"], ["addon_premium", "Add-on premium"], ["gst", "GST"], ["total_premium", "Total premium *"], ["idv", "IDV"],
  ["policy_type", "Policy type"], ["covers", "Covers (comma separated)"]];

/** Method B — an actual quotation received from the insurer (PDF / image), previewed inline before adding. */
export function ExternalQuoteForm({ qr, insurers, onChange }: { qr: QuoteRequest; insurers: string[]; onChange: (r: QuoteRequest) => void }) {
  const [f, setF] = useState(BLANK);
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  useEffect(() => { if (!file) { setUrl(null); return; } const u = URL.createObjectURL(file); setUrl(u); return () => URL.revokeObjectURL(u); }, [file]);
  const add = useMutation({
    mutationFn: () => { const fd = new FormData(); Object.entries(f).forEach(([k, v]) => fd.append(k, v)); if (file) fd.append("file", file); return apiUpload<QuoteRequest>(`/quote-requests/${qr.id}/quotes`, fd); },
    onSuccess: (r) => { onChange(r); setF(BLANK); setFile(null); toast.success("External insurer quotation added"); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const read = async (x: File) => {
    setFile(x); setReading(true);
    try {
      const fd = new FormData(); fd.append("file", x);
      const r = await apiUpload<QuoteReadOut>(`/quote-requests/${qr.id}/quotes/read`, fd);
      const s = (n: number | null) => (n == null ? "" : String(n));
      setF((p) => ({ ...p, insurer: r.insurer ?? p.insurer, idv: s(r.idv), od_premium: s(r.od_premium), tp_premium: s(r.tp_premium), addon_premium: s(r.addon_premium), gst: s(r.gst),
        total_premium: s(r.total_premium), covers: r.covers.join(", "), policy_type: r.policy_type ?? p.policy_type }));
      toast.success("AI filled the premiums — check them against the PDF before adding");
    } catch (e) { toast.error(errorMessage(e)); } finally { setReading(false); }
  };

  return (
    <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="qr-external-form">
      <div className="space-y-2">
        <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed border-[#BFD3F2] bg-[#F8FAFF] px-3 py-4 text-sm font-medium text-[#1D4ED8] transition-colors duration-150 hover:bg-[#EFF6FF]" data-testid="qr-external-file-label">
          <FileUp className="size-4" /> {reading ? "AI reading…" : file ? file.name : "Upload insurer quotation PDF / image"}
          <input type="file" hidden accept=".pdf,image/*" data-testid="qr-external-file-input" onChange={(e) => { const x = e.target.files?.[0]; if (x) read(x); e.target.value = ""; }} />
        </label>
        <datalist id="qr-insurer-list">{insurers.map((n) => <option key={n} value={n} />)}</datalist>
        <div className="grid gap-2 sm:grid-cols-2">
          {FIELDS.map(([k, l, t]) => (
            <div key={k} className="space-y-0.5"><Label className="text-[11px]">{l}</Label>
              <Input data-testid={`qr-ext-${k}`} type={t ?? "text"} list={k === "insurer" ? "qr-insurer-list" : undefined} className="h-8 text-[13px]" value={f[k]} onChange={(e) => setF((p) => ({ ...p, [k]: e.target.value }))} /></div>
          ))}
          <div className="space-y-0.5 sm:col-span-2"><Label className="text-[11px]">Remarks</Label>
            <Input data-testid="qr-ext-remarks" className="h-8 text-[13px]" value={f.remarks} onChange={(e) => setF((p) => ({ ...p, remarks: e.target.value }))} /></div>
        </div>
        <div className="flex justify-end"><Button size="sm" data-testid="qr-ext-add" disabled={add.isPending || reading || !f.insurer.trim() || !f.total_premium.trim()} onClick={() => add.mutate()}>
          <Upload className="size-4" /> Add external insurer quote</Button></div>
      </div>
      <div className="h-[420px] overflow-hidden rounded-lg border border-border bg-[#F1F5F9]" data-testid="qr-external-preview">
        {!url ? <p className="grid h-full place-items-center text-sm text-muted-foreground">The uploaded quotation previews here.</p>
          : file?.type === "application/pdf" ? <iframe title="Insurer quotation" src={`${url}#view=FitH`} className="h-full w-full border-0 bg-white" />
          : <img src={url} alt="Insurer quotation" className="mx-auto max-h-full max-w-full p-2" />}
      </div>
    </div>
  );
}
