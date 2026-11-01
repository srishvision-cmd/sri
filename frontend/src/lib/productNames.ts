/** Display-only PCV subcategory names. Stored values / IDs stay unchanged ("PCV - School Bus", "PCV - Bus");
 * only what the user sees is renamed. Works on single names and on joined text ("PCV - Taxi, PCV - Bus"). */
const RE = /PCV - (School Bus|Bus)(?! Incl)\b/g;
const NEW: Record<string, string> = { "School Bus": "PCV - Educational Bus", Bus: "PCV - Bus Incl above 7 Seater" };

export const productLabel = <T extends string | null | undefined>(s: T): T =>
  (typeof s === "string" ? s.replace(RE, (_, k: string) => NEW[k]) : s) as T;

/** PCV Type (calculator kind) display names — values stay "Bus" / "School Bus". */
export const pcvKindLabel = (k: string) => (k === "School Bus" ? "Educational Bus" : k === "Bus" ? "Bus Incl above 7 Seater" : k);

/** Retired PCV subcategories: hidden from every selection list, but existing records / rules keep them (and still show them). */
export const INACTIVE_PRODUCTS = new Set(["PCV - Maxi Cab", "PCV - Others"]);
export const activeProducts = (list: string[], keep?: string | string[] | null): string[] =>
  list.filter((p) => !INACTIVE_PRODUCTS.has(p) || (Array.isArray(keep) ? keep.includes(p) : p === keep));
