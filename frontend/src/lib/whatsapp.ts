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

const isPhone = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) && navigator.maxTouchPoints > 0;

const canShareFiles = () => {
  if (!isPhone()) return false; // computers: go straight to WhatsApp (system share sheets there usually have no WhatsApp)
  try {
    return typeof navigator.canShare === "function" && navigator.canShare({ files: [new File([""], "q.pdf", { type: "application/pdf" })] });
  } catch {
    return false;
  }
};

/**
 * Phone (Web Share): the PDF is attached and the user picks WhatsApp.
 * Computer: the PDF downloads and WhatsApp opens on the customer's chat with the message — attach the downloaded PDF.
 * Returns which path was used.
 */
export async function shareQuoteOnWhatsApp(pdfPath: string, number: string, mobile: string | null | undefined, text: string): Promise<"shared" | "cancelled" | "opened"> {
  const phone = waNumber(mobile);
  if (canShareFiles()) {
    const { blob, name } = await apiGetBlob(pdfPath, `${number}.pdf`);
    const file = new File([blob], name, { type: "application/pdf" });
    try {
      await navigator.share({ files: [file], text, title: number });
      return "shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled"; // user closed the share sheet — nothing was sent
      // share gesture expired / not allowed → fall through to the WhatsApp link
    }
  }
  const w = window.open("", "_blank"); // opened before the download so pop-up blockers allow it
  try {
    const { blob, name } = await apiGetBlob(pdfPath, `${number}.pdf`);
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    w?.close();
    throw e;
  }
  const wa = `https://wa.me/${phone ?? ""}?text=${encodeURIComponent(text)}`;
  if (w) w.location.href = wa;
  else window.open(wa, "_blank");
  return "opened";
}
