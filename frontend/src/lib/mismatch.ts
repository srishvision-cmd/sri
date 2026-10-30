import type { InsurerQuote } from "@/lib/types";

const OD_GST = 0.18;
const near = (a: number, b: number, tol = 2) => Math.abs(a - b) <= tol;
const rs = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** Best guesses (most likely first) for why the quote's final premium differs from the one typed from the portal.
 *  diff = quote final − portal final. A line moving by x moves the final by x × (1 + its GST rate). */
export interface Hint { text: string; applyPct?: number }  // applyPct: the portal's implied OD discount %, offered as a one-tap fix

export function mismatchHints(q: InsurerQuote, diff: number, productType: string): Hint[] {
  const b = q.breakdown;
  const tpGst = productType === "GCV" ? 0.05 : OD_GST;  // GCV basic TP is taxed at 5%
  const d = Math.abs(diff);
  const higher = diff > 0;
  if (d <= 3) return [{ text: "Only a rounding difference — usually GST rounding" }];
  const hints: Hint[] = [];
  // 1) one whole line in the quote that the portal does not charge (quote higher) or does not deduct (quote lower)
  const charged: [string, number, number][] = [
    ...Object.entries(b.addon_lines).map(([k, v]) => [`Add-on "${k}"`, v, OD_GST] as [string, number, number]),
    ["IMT 23", b.imt23, OD_GST], ["PA to Owner", b.pa_owner, OD_GST], ["Unnamed PA", b.unnamed_pa, OD_GST],
    ["Paid driver PA / LL", b.paid_driver, OD_GST], ["LL to coolies / cleaners", b.ll_employees, OD_GST], ["CNG/LPG Kit TP Liability", b.kit_tp ?? 0, OD_GST], ["CNG/LPG Kit OD", b.kit_od ?? 0, OD_GST], ["Third Party premium", b.tp, tpGst],
  ];
  const deducted: [string, number, number][] = [["No Claim Bonus", b.ncb, OD_GST], ["OD Discount", b.od_discount, OD_GST], ["TPPD discount", b.tppd_discount, tpGst]];
  for (const [label, v, g] of higher ? charged : deducted) {
    if (v > 0 && (near(d, v * (1 + g), 3) || near(d, v, 2)))
      hints.push({ text: higher ? `${label} (${rs(v)}) may not be included in the portal premium` : `${label} (${rs(v)}) may not be applied in the portal premium` });
  }
  // 2) GST charged on a different base
  if (near(d, b.gst, 3)) hints.push({ text: higher ? "The portal figure may be before GST" : "The portal may add GST the quote does not" });
  // 3) OD side differs (usually the OD discount % or Basic OD). A change of x in the OD after discount also moves IMT 23
  //    (when it is charged on the discounted OD) and the NCB taken on it, then GST: final moves by x × (1 + imtRatio) × (1 − ncbShare) × 1.18
  const afterDisc = b.basic_od - b.od_discount;
  const imtRatio = afterDisc > 0 ? b.imt23 / afterDisc : 0;
  const ncbShare = afterDisc + b.imt23 > 0 ? b.ncb / (afterDisc + b.imt23) : 0;
  const pre = d / (1 + OD_GST);
  const x = pre / ((1 + imtRatio) * (1 - ncbShare) || 1);
  if (b.basic_od > 0) {
    const curPct = (b.od_discount / b.basic_od) * 100;
    const implied = ((b.od_discount + (higher ? x : -x)) / b.basic_od) * 100;
    if (implied >= 0 && implied <= 95 && Math.abs(implied - curPct) >= 0.5)
      hints.push({ text: `OD side differs by about ${rs(pre)} before GST — the portal OD discount looks like ≈ ${implied.toFixed(2)}% (quote uses ${curPct.toFixed(2)}%)`, applyPct: Math.round(implied * 100) / 100 });
    else hints.push({ text: `OD side differs by about ${rs(pre)} before GST — check Basic OD / rate, NCB and add-on premiums` });
  }
  return hints.slice(0, 2);
}
