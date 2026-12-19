import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, ExternalLink, FileSearch, MoveHorizontal, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { apiGetBlob, apiGetOpen } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import { cn } from "@/lib/utils";
import { SLOT_LABEL } from "@/components/QuoteDocsPanel";
import type { DocBundle } from "@/lib/types";

/** Inline viewer for a quote request's uploaded documents — PDFs in a frame, images with zoom / rotate; no new tab needed. */
export function DocViewer({ bundle, fileId, onPick }: { bundle: DocBundle | null; fileId: string | null; onPick: (id: string) => void }) {
  const files = bundle?.files ?? [];
  const idx = Math.max(0, files.findIndex((f) => f.id === fileId));
  const f = files[idx];
  const [zoom, setZoom] = useState(1);
  const [rot, setRot] = useState(0);
  const [fit, setFit] = useState(false);
  useEffect(() => { setZoom(1); setRot(0); setFit(false); }, [f?.id]);
  const path = bundle && f ? `/quote-docs/${bundle.id}/files/${f.id}/content` : "";
  const blob = useQuery({ queryKey: ["doc-blob", bundle?.id, f?.id], queryFn: () => apiGetBlob(path, f?.file_name ?? "document"), enabled: !!path, staleTime: 10 * 60_000 });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob.data) { setUrl(null); return; }
    const u = URL.createObjectURL(blob.data.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob.data]);
  const isPdf = f?.mime === "application/pdf";
  const tool = "grid size-7 place-items-center rounded-md border border-border bg-white text-[#334155] transition-colors duration-150 hover:bg-[#EFF6FF] disabled:opacity-40";

  return (
    <section className="nx-card flex flex-col overflow-hidden" data-testid="qr-doc-viewer">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <FileSearch className="size-4 text-[#1D4ED8]" />
        <b className="text-sm">Document viewer</b>
        {f && <span className="rounded bg-[#EFF6FF] px-1.5 text-[10px] font-semibold text-[#1D4ED8]" data-testid="qr-viewer-slot">{SLOT_LABEL[f.slot]}</span>}
        {f && <span className="max-w-[16rem] truncate text-[12px] text-muted-foreground" data-testid="qr-viewer-name" title={f.file_name}>{f.file_name}</span>}
        {f && (
          <div className="ml-auto flex items-center gap-1">
            <button type="button" className={tool} aria-label="Previous document" data-testid="qr-viewer-prev" disabled={idx <= 0} onClick={() => onPick(files[idx - 1].id)}><ChevronLeft className="size-4" /></button>
            <span className="px-1 text-[11px] tabular-nums text-muted-foreground" data-testid="qr-viewer-count">{idx + 1} / {files.length}</span>
            <button type="button" className={tool} aria-label="Next document" data-testid="qr-viewer-next" disabled={idx >= files.length - 1} onClick={() => onPick(files[idx + 1].id)}><ChevronRight className="size-4" /></button>
            {!isPdf && <>
              <button type="button" className={tool} aria-label="Zoom out" data-testid="qr-viewer-zoom-out" disabled={zoom <= 0.5} onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}><ZoomOut className="size-4" /></button>
              <button type="button" className={tool} aria-label="Zoom in" data-testid="qr-viewer-zoom-in" disabled={zoom >= 3} onClick={() => setZoom((z) => Math.min(3, z + 0.25))}><ZoomIn className="size-4" /></button>
              <button type="button" className={cn(tool, fit && "border-[#1D4ED8] bg-[#EFF6FF]")} aria-label="Fit to width" title="Fit to width" data-testid="qr-viewer-fit" onClick={() => { setFit((x) => !x); setZoom(1); }}><MoveHorizontal className="size-4" /></button>
              <button type="button" className={tool} aria-label="Rotate" data-testid="qr-viewer-rotate" onClick={() => setRot((r) => (r + 90) % 360)}><RotateCw className="size-4" /></button>
            </>}
            <button type="button" className={tool} aria-label="Open in new tab" data-testid="qr-viewer-open" onClick={() => apiGetOpen(path, f.file_name).catch(() => undefined)}><ExternalLink className="size-4" /></button>
            <a className={tool} aria-label="Download" data-testid="qr-viewer-download" href={`/api${path}?download=true`}><Download className="size-4" /></a>
          </div>
        )}
      </div>
      <div className="relative h-[560px] overflow-auto bg-[#F1F5F9]" data-testid="qr-viewer-stage">
        {!f && <p className="grid h-full place-items-center text-sm text-muted-foreground" data-testid="qr-viewer-empty">No documents uploaded yet.</p>}
        {f && blob.isLoading && <p className="grid h-full place-items-center text-sm text-muted-foreground">Loading document…</p>}
        {f && blob.isError && <p className="grid h-full place-items-center text-sm text-red-600">{errorMessage(blob.error)}</p>}
        {f && url && (isPdf
          ? <iframe title={f.file_name} src={`${url}#view=FitH&toolbar=1`} className="h-full w-full border-0 bg-white" data-testid="qr-viewer-pdf" />
          : <div className="grid min-h-full place-items-center p-4">
              <img src={url} alt={f.file_name} data-testid="qr-viewer-image" className={cn("rounded shadow-sm transition-transform duration-200", fit ? "w-full max-w-none" : "max-w-full")}
                style={{ transform: `scale(${zoom}) rotate(${rot}deg)`, transformOrigin: "center" }} />
            </div>)}
      </div>
    </section>
  );
}

/** Inline preview of any authenticated file path (PDF frame / image) — used for insurer quotes and quotation PDFs before sharing. */
export function BlobFrame({ path, name, height = 460, testId }: { path: string; name: string; height?: number; testId: string }) {
  const blob = useQuery({ queryKey: ["blob-frame", path], queryFn: () => apiGetBlob(path, name), staleTime: 5 * 60_000 });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob.data) { setUrl(null); return; }
    const u = URL.createObjectURL(blob.data.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob.data]);
  const isPdf = blob.data?.blob.type === "application/pdf";
  return (
    <div className="overflow-auto rounded-lg border border-border bg-[#F1F5F9]" style={{ height }} data-testid={testId}>
      {blob.isLoading && <p className="grid h-full place-items-center text-sm text-muted-foreground">Loading preview…</p>}
      {blob.isError && <p className="grid h-full place-items-center px-4 text-center text-sm text-red-600">{errorMessage(blob.error)}</p>}
      {url && (isPdf ? <iframe title={name} src={`${url}#view=FitH`} className="h-full w-full border-0 bg-white" /> : <img src={url} alt={name} className="mx-auto max-w-full p-2" />)}
    </div>
  );
}
