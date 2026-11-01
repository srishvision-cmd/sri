/** IRDAI IDV depreciation on the ex-showroom price by vehicle age. Beyond 5 years the IDV is mutually agreed —
 * the 50% figure is only a starting suggestion and the IDV stays editable. */
export const DEPRECIATION: { upToMonths: number; pct: number; label: string }[] = [
  { upToMonths: 6, pct: 5, label: "Not exceeding 6 months" },
  { upToMonths: 12, pct: 15, label: "Exceeding 6 months to 1 year" },
  { upToMonths: 24, pct: 20, label: "Exceeding 1 year to 2 years" },
  { upToMonths: 36, pct: 30, label: "Exceeding 2 years to 3 years" },
  { upToMonths: 48, pct: 40, label: "Exceeding 3 years to 4 years" },
  { upToMonths: 60, pct: 50, label: "Exceeding 4 years to 5 years" },
];

/** Age in months on the policy start date (blank = today): registration date first, else manufacturing year (mid-year). */
export function vehicleAgeMonths(isNew: boolean, regDate: string | null | undefined, mfgYear: number | null | undefined, start: string | null | undefined): number | null {
  if (isNew) return 0;
  const on = start ? new Date(`${start}T00:00:00`) : new Date();
  const from = regDate ? new Date(`${regDate}T00:00:00`) : mfgYear ? new Date(mfgYear, 6, 1) : null;
  if (!from) return null;
  return Math.max(0, (on.getFullYear() - from.getFullYear()) * 12 + (on.getMonth() - from.getMonth()) - (on.getDate() < from.getDate() ? 1 : 0));
}

export function depreciationFor(months: number | null): { pct: number; label: string; beyond5: boolean } | null {
  if (months == null) return null;
  const row = DEPRECIATION.find((r) => months <= r.upToMonths);
  return row ? { pct: row.pct, label: row.label, beyond5: false } : { pct: 50, label: "Above 5 years (mutually agreed IDV)", beyond5: true };
}

export const idvFrom = (exShowroom: number, pct: number) => Math.round(exShowroom * (1 - pct / 100));
