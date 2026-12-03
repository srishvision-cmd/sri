import { apiGetBlob } from "@/lib/api";
import type { InsurerQuote, VehicleDetails } from "@/lib/types";

/** Indian mobile → wa.me number (91XXXXXXXXXX); null when it is not a valid 10-digit mobile. */
export function waNumber(mobile?: string | null): string | null {
  const d = (mobile ?? "").replace(/\D/g, "").replace(/^0+/, "");
  const ten = d.length === 12 && d.startsWith("91") ? d.slice(2) : d;
  return /^[6-9]\d{9}$/.test(ten) ? `91${ten}` : null;
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** Closing line of the message. "attached" is only true when the PDF itself went to the share sheet. */
const ATTACHED_LINE = "Please find the quotation PDF attached. Premiums are indicative and subject to insurer approval.";
const SEPARATE_LINE = "The quotation PDF is being shared separately. Premiums are indicative and subject to insurer approval.";
const IMG_ATTACHED = "Please find the quotation image attached. Premiums are indicative and subject to insurer approval.";
const IMG_SEPARATE = "The quotation image is being shared separately. Premiums are indicative and subject to insurer approval.";
/** Text-only paths (wa.me) cannot carry a file, so they must never claim an attachment. */
const textOnly = (text: string) => text.replace(ATTACHED_LINE, SEPARATE_LINE).replace(IMG_ATTACHED, IMG_SEPARATE);
/** The same share flow carries the PDF or the quotation image (path with format=png). */
const isImage = (path: string) => /[?&]format=png\b/.test(path);
const fileName = (path: string, number: string) => `Quotation_${number}.${isImage(path) ? "png" : "pdf"}`;
const fileType = (path: string) => (isImage(path) ? "image/png" : "application/pdf");

export function quoteMessage(number: string, v: VehicleDetails, quotes: InsurerQuote[], asImage = false): string {
  const lines = quotes.filter((q) => q.status === "ok").map((q) => `• ${q.insurer}: ${inr(q.breakdown.final_premium)}`);
  return [
    `Dear ${v.customer_name || "Customer"},`,
    `Please find your motor insurance quotation ${number} for ${[v.make, v.model].filter(Boolean).join(" ") || v.product_type} (${v.product_code || v.product_type}).`,
    `Customer: ${v.customer_name || "-"}`,
    `Vehicle Reg. No.: ${v.reg_no || "-"}`,
    `Quotation No.: ${number}`,
    ...(lines.length ? ["", "Final premium (incl. GST):", ...lines] : []),
    "",
    asImage ? IMG_ATTACHED : ATTACHED_LINE,
  ].join("\n");
}

let fileShareSupported: boolean | null = null;
const canShareFiles = () => {
  if (fileShareSupported !== null) return fileShareSupported;
  try {  // Android / iOS share sheet, Windows (Chrome / Edge) and macOS (Safari / Chrome) share sheets — WhatsApp appears there when installed
    fileShareSupported = typeof navigator.canShare === "function" && navigator.canShare({ files: [new File([""], "q.pdf", { type: "application/pdf" })] });
  } catch {
    fileShareSupported = false;
  }
  return fileShareSupported;
};

export type ShareResult = "shared" | "cancelled" | "opened" | "needs_tap" | "preparing";

/** PDFs prepared BEFORE the tap (in memory only, never stored) so the share sheet opens on the same tap. Keyed by the PDF path (includes the revision). */
const ready = new Map<string, { file?: File; p: Promise<File> }>();
const failed = new Set<string>();
const listeners = new Set<() => void>();
let pdfVersion = 0;
const notify = () => { pdfVersion++; listeners.forEach((l) => l()); };
export const getPdfVersion = () => pdfVersion;
export const subscribePdf = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export type PdfState = "unsupported" | "idle" | "preparing" | "ready" | "failed";
/** For a button: "unsupported" → desktop download flow, "idle" → not started, "preparing" → show "Preparing…", "ready" → one tap shares, "failed" → tap retries. */
export function pdfState(pdfPath: string): PdfState {
  if (!canShareFiles()) return "unsupported";
  if (failed.has(pdfPath)) return "failed";
  const e = ready.get(pdfPath);
  return !e ? "idle" : e.file ? "ready" : "preparing";
}

let lastPreparing: Promise<File> | null = null;
export function preparePdf(pdfPath: string, number: string): void {
  if (!canShareFiles() || ready.has(pdfPath)) return;
  failed.delete(pdfPath);
  const entry: { file?: File; p: Promise<File> } = {
    p: apiGetBlob(pdfPath, fileName(pdfPath, number)).then(({ blob }) => {
      entry.file = new File([blob], fileName(pdfPath, number), { type: fileType(pdfPath) });
      notify();
      return entry.file;
    }),
  };
  entry.p.catch(() => { ready.delete(pdfPath); failed.add(pdfPath); notify(); });
  ready.set(pdfPath, entry);
  notify();
  while (ready.size > 6) ready.delete(ready.keys().next().value as string);  // keep memory small
}

/** Copy the message on the same tap — WhatsApp may show only the PDF; the user pastes the message as the caption. */
function copyMessage(text: string): void {
  try { void navigator.clipboard?.writeText(text).catch(() => undefined); } catch { /* clipboard not available */ }
}
let pending: { file: File; text: string } | null = null;  // generated PDF kept in memory only until it is shared (never stored)

/** Shares the PDF file ONLY (no text / title) so WhatsApp cannot swap the file for the text. */
async function shareFile(file: File, text: string): Promise<ShareResult> {
  try {
    await navigator.share({ files: [file] });
    pending = null;
    ready.forEach((e, k) => { if (e.file === file) ready.delete(k); });  // shared — release the in-memory PDF
    notify();
    return "shared";
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") { pending = null; return "cancelled"; }  // share sheet closed — nothing was sent
    if (e instanceof DOMException && e.name === "NotAllowedError") { pending = { file, text }; return "needs_tap"; }  // tap expired (Safari) — one more tap shares it
    throw e;
  }
}

/** Second tap after "needs_tap": shares the PDF that was already generated (fresh user gesture). */
export async function sharePendingPdf(): Promise<ShareResult> {
  if (!pending) return "cancelled";
  copyMessage(pending.text);
  return shareFile(pending.file, pending.text);
}

/** Desktop / no file sharing: download the generated PDF, open WhatsApp with the message — the user attaches the PDF. */
export async function downloadAndOpenWhatsApp(pdfPath: string, number: string, mobile: string | null | undefined, text: string): Promise<ShareResult> {
  const phone = waNumber(mobile);
  const w = window.open("", "_blank"); // opened before the download so pop-up blockers allow it
  try {
    const { blob } = await apiGetBlob(pdfPath, fileName(pdfPath, number));
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: fileName(pdfPath, number) });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);  // temporary browser memory released
  } catch (e) {
    w?.close();
    throw e;
  }
  const wa = `https://wa.me/${phone ?? ""}?text=${encodeURIComponent(textOnly(text))}`;  // text-only link: must not say the PDF is attached
  if (w) w.location.href = wa;
  else window.open(wa, "_blank");
  return "opened";
}

/**
 * Hands the actual .pdf file to the device share sheet (pick WhatsApp → contact). Never waits for the PDF inside the tap,
 * because waiting uses up the tap and the browser then refuses the share. If the PDF is not ready yet it starts it and returns "preparing".
 * Where file sharing is not supported → download + WhatsApp + attach manually.
 */
export async function shareQuoteOnWhatsApp(pdfPath: string, number: string, mobile: string | null | undefined, text: string): Promise<ShareResult> {
  if (canShareFiles()) {
    copyMessage(text);
    const pre = ready.get(pdfPath);
    if (pre?.file && navigator.canShare({ files: [pre.file] })) return shareFile(pre.file, text);  // ready → share sheet on this same tap
    preparePdf(pdfPath, number);
    lastPreparing = ready.get(pdfPath)?.p ?? null;
    return "preparing";
  }
  return downloadAndOpenWhatsApp(pdfPath, number, mobile, text);
}

type Toast = { success: (m: string, o?: object) => void; info: (m: string, o?: object) => void; warning: (m: string, o?: object) => void };

/** One place for the toasts so the Calculator and Quote List say exactly the same (never "attached" unless the file reached the share sheet). */
export function shareToast(how: ShareResult, toast: Toast, fallback: () => void, what: "PDF" | "image" = "PDF"): void {
  if (what === "image") return imageToast(how, toast, fallback);
  const downloadAction = { label: "Download PDF & open WhatsApp", onClick: fallback };
  if (how === "shared") toast.success("Quotation PDF sent to the share sheet. The message is copied — if WhatsApp shows only the PDF, paste the message as the caption.", { duration: 10000 });
  else if (how === "preparing") {
    toast.info("Preparing the quotation PDF… tap WhatsApp again when it is ready.", { duration: 8000 });
    lastPreparing?.then(() => toast.success("Quotation PDF is ready — tap WhatsApp again to share it.", { duration: 10000 })).catch(() => toast.warning("The PDF could not be prepared.", { duration: 15000, action: downloadAction }));
  }
  else if (how === "needs_tap") toast.info("Quotation PDF is ready", { duration: 20000, action: { label: "Share PDF", onClick: () => { sharePendingPdf().then((h) => shareToast(h, toast, fallback)).catch(() => toast.warning("Sharing failed — nothing was sent to WhatsApp.", { duration: 15000, action: downloadAction })); } } });
  else if (how === "cancelled") toast.info("Sharing cancelled — the PDF was not sent. No WhatsApp in the share list?", { duration: 12000, action: downloadAction });
  else toast.warning("This browser cannot attach files to WhatsApp directly. The PDF (Quotation_….pdf) has been downloaded — in the WhatsApp chat that opened, tap the attach (paperclip) icon → Document, choose the downloaded PDF and send.", { duration: 15000 });
}

function imageToast(how: ShareResult, toast: Toast, fallback: () => void): void {
  const downloadAction = { label: "Download image & open WhatsApp", onClick: fallback };
  if (how === "shared") toast.success("Quotation image sent to the share sheet. The message is copied — paste it as the caption if WhatsApp shows only the image.", { duration: 10000 });
  else if (how === "preparing") {
    toast.info("Preparing the quotation image… tap again when it is ready.", { duration: 8000 });
    lastPreparing?.then(() => toast.success("Quotation image is ready — tap Share as Image again.", { duration: 10000 })).catch(() => toast.warning("The image could not be prepared.", { duration: 15000, action: downloadAction }));
  }
  else if (how === "needs_tap") toast.info("Quotation image is ready", { duration: 20000, action: { label: "Share image", onClick: () => { sharePendingPdf().then((h) => imageToast(h, toast, fallback)).catch(() => toast.warning("Sharing failed — nothing was sent to WhatsApp.", { duration: 15000, action: downloadAction })); } } });
  else if (how === "cancelled") toast.info("Sharing cancelled — the image was not sent.", { duration: 12000, action: downloadAction });
  else toast.warning("This browser cannot attach files to WhatsApp directly. The quotation image (Quotation_….png) has been downloaded — in the WhatsApp chat that opened, tap the attach (paperclip) icon → Gallery / Photos, choose it and send.", { duration: 15000 });
}
