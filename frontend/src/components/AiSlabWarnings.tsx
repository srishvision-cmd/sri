import { TriangleAlert } from "lucide-react";
import type { KeyedRow } from "@/lib/aiGrid";
import type { AiGridRow } from "@/lib/types";

type Dim = "GVW" | "CC";
type Range = [lo: keyof AiGridRow, hi: keyof AiGridRow];
const RANGES: Record<Dim | "Seats", Range> = { GVW: ["gvw_min", "gvw_max"], CC: ["cc_min", "cc_max"], Seats: ["seating_min", "seating_max"] };
// rows are only compared inside the same grid "family"; every other column is an eligibility condition
const BASE: (keyof AiGridRow)[] = ["kind", "insurer", "broker", "agent_group", "agent_code", "ptype", "products", "valid_from", "valid_to"];
const LIST_CONDS: (keyof AiGridRow)[] = ["makes", "model", "vehicle_ages", "fuel_types", "business_types", "tw_segments"];
const num = (v: unknown) => (typeof v === "number" ? v : null);
const txt = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
const items = (v: unknown) => txt(v).split(",").map((x) => x.trim()).filter(Boolean);

export type SlabIssue = { dim: Dim; kind: "gap" | "overlap" | "check"; label: string; text: string };

const isSlab = (r: KeyedRow, [lo, hi]: Range) => num(r[lo]) != null || num(r[hi]) != null;
const bounds = (r: KeyedRow, [lo, hi]: Range): [number, number] => [num(r[lo]) ?? 0, num(r[hi]) ?? Infinity];
const fmt = (n: number) => (n === Infinity ? "∞" : n.toLocaleString("en-IN"));
const rangeText = (r: KeyedRow, rg: Range) => { const [a, b] = bounds(r, rg); return `${fmt(a)}–${fmt(b)}`; };
/** Two ranges share at least one value; touching ends (…–7,500 and 7,500–…) count as continuous, not overlapping. */
const rangesMeet = (a: KeyedRow, b: KeyedRow, rg: Range) => {
  if (!isSlab(a, rg) || !isSlab(b, rg)) return true; // blank = any value
  const [al, ah] = bounds(a, rg), [bl, bh] = bounds(b, rg);
  return al < bh && bl < ah;
};
const rtoKey = (s: string) => s.replace(/[^a-z0-9]/g, "");
const listsMeet = (a: unknown, b: unknown, rto = false) => {
  const x = items(a), y = items(b);
  if (!x.length || !y.length) return true; // blank = all
  if (!rto) return x.some((v) => y.includes(v));
  return x.some((p) => y.some((q) => rtoKey(p).startsWith(rtoKey(q)) || rtoKey(q).startsWith(rtoKey(p))));
};
const eqOrBlank = (a: unknown, b: unknown) => !txt(a) || !txt(b) || txt(a) === txt(b);

/** Every structured condition (other than the slab being checked) can be met by the same policy. */
function conditionsMeet(a: KeyedRow, b: KeyedRow, dim: Dim) {
  return eqOrBlank(a.cover, b.cover) && eqOrBlank(a.ncb, b.ncb)
    && LIST_CONDS.every((k) => listsMeet(a[k], b[k])) && listsMeet(a.rtos, b.rtos, true)
    && (Object.keys(RANGES) as (Dim | "Seats")[]).filter((d) => d !== dim).every((d) => rangesMeet(a, b, RANGES[d]));
}

// ---- UW remarks: "Only TATA Make" vs "Other than TATA", "Metro RTO codes" vs "Non-Metro RTO Codes", "For TN-18…" vs "Other than TN-18…"
const clauses = (s: string | null | undefined) =>
  (s ?? "").split(/[.;]|,(?=\s*[a-z])|\s&\s|\band\b/i).map((c) => c.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()).filter(Boolean);
const NOISE = /\b(make|makes|rto|rtos|code|codes|cases|case|vehicles?|only)\b/g;
const subject = (c: string) => c.replace(NOISE, " ").replace(/\s+/g, " ").trim();
const parseClause = (c: string) => {
  const neg = c.match(/^(?:other than|except|excluding|excl|non)\s*(.+)$/);
  if (neg) return { neg: true, subj: subject(neg[1]) };
  return { neg: false, subj: subject(c.replace(/^(?:only|for)\s+/, "")) };
};
/** "same" = identical restrictions · "exclusive" = one remark excludes what the other requires · "unclear" = needs a person */
function compareRemarks(a?: string | null, b?: string | null): "same" | "exclusive" | "unclear" {
  const ca = clauses(a), cb = clauses(b);
  const onlyA = ca.filter((c) => !cb.includes(c)), onlyB = cb.filter((c) => !ca.includes(c));
  if (!onlyA.length && !onlyB.length) return "same";
  const pa = onlyA.map(parseClause), pb = onlyB.map(parseClause);
  const clash = (x: typeof pa, y: typeof pb) => x.some((n) => n.neg && n.subj && y.some((p) => !p.neg && p.subj === n.subj));
  return clash(pa, pb) || clash(pb, pa) ? "exclusive" : "unclear";
}

/** Gaps (a range no rule covers) and overlaps (two rules a policy could match at once) in each GVW / CC slab series. */
export function slabIssues(rows: KeyedRow[]): SlabIssue[] {
  const out: SlabIssue[] = [];
  const seen = new Set<string>();
  const push = (x: SlabIssue) => { const k = `${x.kind}|${x.label}|${x.text}`; if (!seen.has(k)) { seen.add(k); out.push(x); } };
  const families = new Map<string, KeyedRow[]>();
  for (const r of rows) {
    const key = JSON.stringify(BASE.map((k) => txt(r[k]) || r[k] || null));
    families.set(key, [...(families.get(key) ?? []), r]);
  }
  for (const dim of ["GVW", "CC"] as Dim[]) {
    const rg = RANGES[dim];
    for (const fam of families.values()) {
      const slabs = fam.filter((r) => isSlab(r, rg));
      if (slabs.length < 2) continue;
      const f = slabs[0];
      const base = [f.insurer, f.products || f.ptype].filter(Boolean).join(" · ");
      // gaps: on the union of every rule's range (narrower conditions never make a false gap); blank cover = both covers
      const covers = [...new Set(slabs.map((r) => txt(r.cover)).filter(Boolean))];
      for (const cv of covers.length ? covers : [""]) {
        const list = slabs.filter((r) => !txt(r.cover) || txt(r.cover) === cv).map((r) => ({ r, b: bounds(r, rg) })).sort((x, y) => x.b[0] - y.b[0]);
        let reach = list[0].b[1], last = list[0].r;
        for (const { r, b } of list.slice(1)) {
          if (b[0] > reach + 1) push({ dim, kind: "gap", label: [base, cv && cv.toUpperCase()].filter(Boolean).join(" · "),
            text: `${dim} ${fmt(reach + 1)}–${fmt(b[0] - 1)} is not covered by any rule (between ${rangeText(last, rg)} and ${rangeText(r, rg)})` });
          if (b[1] > reach) { reach = b[1]; last = r; }
        }
      }
      // overlaps: same range AND every condition (make, fuel, business, RTO, age, cover, NCB, other ranges, UW remarks) can hold together
      for (let i = 0; i < slabs.length; i++) {
        for (let j = i + 1; j < slabs.length; j++) {
          const a = slabs[i], b = slabs[j];
          if (!rangesMeet(a, b, rg) || !conditionsMeet(a, b, dim)) continue;
          const [al, ah] = bounds(a, rg), [bl, bh] = bounds(b, rg);
          const label = [base, txt(a.cover || b.cover).toUpperCase()].filter(Boolean).join(" · ");
          const both = `${dim} ${rangeText(a, rg)} and ${rangeText(b, rg)}`;
          const verdict = compareRemarks(a.remarks, b.remarks);
          if (verdict === "exclusive") continue;
          if (verdict === "same") push({ dim, kind: "overlap", label, text: `${both} overlap with the same conditions (${fmt(Math.max(al, bl))}–${fmt(Math.min(ah, bh))} is in both)` });
          else push({ dim, kind: "check", label, text: `${both} share a range; their UW remarks differ ("${a.remarks || "none"}" vs "${b.remarks || "none"}") and could not be read as mutually exclusive — verify manually` });
        }
      }
    }
  }
  return out;
}

const KIND = {
  gap: { word: "Gap", cls: "font-semibold text-amber-300" },
  overlap: { word: "Overlap", cls: "font-semibold text-red-300" },
  check: { word: "Verify", cls: "font-semibold text-sky-300" },
} as const;

/** Warning box on the AI check screen; recalculated on every edit. Saving is not blocked and no row is changed. */
export function AiSlabWarnings({ rows }: { rows: KeyedRow[] }) {
  const issues = slabIssues(rows);
  if (!issues.length) return null;
  return (
    <div data-testid="grid-ai-slab-warnings" className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100">
      <div className="flex items-center gap-2 font-semibold text-amber-200">
        <TriangleAlert className="size-4" /> {issues.length} GVW / CC slab point{issues.length === 1 ? "" : "s"} — check these against the file before saving
      </div>
      <ul className="space-y-0.5">
        {issues.map((x, i) => (
          <li key={i} data-testid={`grid-ai-slab-${x.kind}-${i}`}>
            <span className={KIND[x.kind].cls}>{KIND[x.kind].word}</span> · {x.label}: {x.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
