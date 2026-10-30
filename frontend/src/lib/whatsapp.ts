import { apiGetBlob } from "@/lib/api";
import type { InsurerQuote, VehicleDetails } from "@/lib/types";

/** Indian mobile → wa.me number (91XXXXXXXXXX); null when it is not a valid 10-digit mobile. */
export function waNumber(mobile?: string | null): string | null {
  const d = (mobile ?? "").replace(/\D/g, "").replace(/^0+/, "");
  const ten = d.length === 12 && d.startsWith("91") ? d.slice(2) : d;
  return /^[6-9]\d{9}$/.test(ten) ? `91${ten}` : null;
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

export function quoteMessage(number: string, v: VehicleDetails, quotes: InsurerQuote[]): string {
  const lines = quotes.filter((q) => q.status === "ok").map((q) => `• ${q.insurer}: ${inr(q.breakdown.final_premium)}`);
  return [
    `Dear ${v.customer_name || "Customer"},`,
    `Please find your motor insurance quotation ${number} for ${[v.make, v.model].filter(Boolean).join(" ") || v.product_type} (${v.product_code || v.product_type}).`,
    `Customer: ${v.customer_name || "-"}`,
    `Vehicle Reg. No.: ${v.reg_no || "-"}`,
    `Quotation No.: ${number}`,
    ...(lines.length ? ["", "Final premium (incl. GST):", ...lines] : []),
    "",
    "Please find the quotation PDF attached. Premiums are indicative and subject to insurer approval.",
  ].join("\n");
}

const canShareFiles = () => {
  try {  // Android / iOS share sheet, Windows (Chrome / Edge) and macOS (Safari / Chrome) share sheets — WhatsApp appears there when installed
    return typeof navigator.canShare === "function" && navigator.canShare({ files: [new File([""], "q.pdf", { type: "application/pdf" })] });
  } catch {
    return false;
  }
};

export type ShareResult = "shared" | "cancelled" | "opened" | "needs_tap";

/** PDFs prepared BEFORE the tap (in memory only, never stored) so the share sheet opens on the same tap. Keyed by the PDF path (includes the revision). */
const ready = new Map<string, { file?: File; p: Promise<File> }>();
export function preparePdf(pdfPath: string, number: string): void {
  if (!canShareFiles() || ready.has(pdfPath)) return;
  const entry: { file?: File; p: Promise<File> } = {
    p: apiGetBlob(pdfPath, `Quotation_${number}.pdf`).then(({ blob }) => (entry.file = new File([blob], `Quotation_${number}.pdf`, { type: "application/pdf" }))),
  };
  entry.p.catch(() => ready.delete(pdfPath));
  ready.set(pdfPath, entry);
  while (ready.size > 6) ready.delete(ready.keys().next().value as string);  // keep memory small
}

/** Copy the message on the same tap — some WhatsApp versions drop the text when a file is shared; the user can paste it. */
function copyMessage(text: string): void {
  try { void navigator.clipboard?.writeText(text).catch(() => undefined); } catch { /* clipboard not available */ }
}
let pending: { file: File; text: string; title: string } | null = null;  // generated PDF kept in memory only until it is shared (never stored)

async function shareFile(file: File, text: string, title: string): Promise<ShareResult> {
  try {
    await navigator.share({ files: [file], text, title });
    pending = null;
    ready.forEach((e, k) => { if (e.file === file) ready.delete(k); });  // shared — release the in-memory PDF
    return "shared";
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") { pending = null; return "cancelled"; }  // share sheet closed — nothing was sent
    if (e instanceof DOMException && e.name === "NotAllowedError") { pending = { file, text, title }; return "needs_tap"; }  // tap expired while the PDF was generated (Safari) — one more tap shares it
    throw e;
  }
}

/** Second tap after "needs_tap": shares the PDF that was already generated (fresh user gesture). */
export async function sharePendingPdf(): Promise<ShareResult> {
  if (!pending) return "cancelled";
  return shareFile(pending.file, pending.text, pending.title);
}

/** Fallback where files cannot be shared: download the generated PDF, open WhatsApp with the message — the user attaches the PDF. */
export async function downloadAndOpenWhatsApp(pdfPath: string, number: string, mobile: string | null | undefined, text: string): Promise<ShareResult> {
  const phone = waNumber(mobile);
  const w = window.open("", "_blank"); // opened before the download so pop-up blockers allow it
  try {
    const { blob } = await apiGetBlob(pdfPath, `Quotation_${number}.pdf`);
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: `Quotation_${number}.pdf` });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);  // temporary browser memory released
  } catch (e) {
    w?.close();
    throw e;
  }
  const wa = `https://wa.me/${phone ?? ""}?text=${encodeURIComponent(text)}`;
  if (w) w.location.href = wa;
  else window.open(wa, "_blank");
  return "opened";
}

/**
 * Generates the quotation PDF on demand (never stored) and hands the actual .pdf file to the device share sheet
 * (pick WhatsApp → contact / group → message + document sent together). Where file sharing is not supported → download + WhatsApp + attach manually.
 */
export async function shareQuoteOnWhatsApp(pdfPath: string, number: string, mobile: string | null | undefined, text: string): Promise<ShareResult> {
  if (canShareFiles()) {
    copyMessage(text);
    const pre = ready.get(pdfPath);
    if (pre?.file && navigator.canShare({ files: [pre.file] })) return shareFile(pre.file, text, `Quotation ${number}`);  // ready → share sheet on this same tap
    const file = pre ? await pre.p : new File([(await apiGetBlob(pdfPath, `Quotation_${number}.pdf`)).blob], `Quotation_${number}.pdf`, { type: "application/pdf" });
    if (navigator.canShare({ files: [file] })) return shareFile(file, text, `Quotation ${number}`);  // still generating at tap time → may need one more tap (Safari)
  }
  return downloadAndOpenWhatsApp(pdfPath, number, mobile, text);
}

/** One place for the toasts so the Calculator and Quote List say exactly the same (never "attached" unless the file reached the share sheet). */
export function shareToast(how: ShareResult, toast: { success: (m: string, o?: object) => void; info: (m: string, o?: object) => void; warning: (m: string, o?: object) => void },
                           fallback: () => void): void {
  if (how === "shared") toast.success("Quotation PDF handed to the share sheet. The message is also copied — if WhatsApp shows only the PDF, tap the caption / message box and Paste.", { duration: 10000 });
  else if (how === "needs_tap") toast.info("Quotation PDF is ready", { duration: 20000, action: { label: "Share PDF", onClick: () => { sharePendingPdf().then((h) => shareToast(h, toast, fallback)).catch(() => fallback()); } } });
  else if (how === "cancelled") toast.info("Sharing cancelled — the PDF was not sent. No WhatsApp in the share list?", { duration: 12000, action: { label: "Download & open WhatsApp", onClick: fallback } });
  else toast.warning("This browser cannot attach files to WhatsApp directly. The PDF (Quotation_….pdf) has been downloaded — in the WhatsApp chat that opened, tap the attach (paperclip) icon → Document, choose the downloaded PDF and send.", { duration: 15000 });
}
