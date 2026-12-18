# Production Data Inventory — Motor Insurance Calculator (GCV / 3W Goods Carrying)

READ-ONLY. DB: `insurance-mis-portal-app` (prod, srishvision.co.in). Active run `b7ffc5a8-...`. No data modified.

`calc_masters` kinds present: addon_bundles, eligibility, gcv_insurer_rules, gvw_loadings, od_discounts, od_rates, pa_owner_rates, pcv_capacity_loadings, rto_zones, tp_rates, tppd_discounts.

## 1) TP rates — kind=tp_rates, active=true, product_type=GCV
- Rows whose `data.segment` starts with "3W": **count = 0** (matches the expected pre-deploy state).
- All 10 GCV TP rows have `segment=null` and are GVW-banded (NOT 3W-specific). So prod, like preview, has **no 3W goods TP rates and no 3W GVW bands yet** — the pending code fix is needed here too.

| label | segment | electric | min_gvw | max_gvw | premium |
|---|---|---|---|---|---|
| GVW ≤7500 | null | false | 0 | 7500 | 16049 |
| GVW 7500–12000 | null | false | 7500 | 12000 | 27186 |
| GVW 12000–20000 | null | false | 12000 | 20000 | 35313 |
| GVW 20000–40000 | null | false | 20000 | 40000 | 43950 |
| GVW >40000 | null | false | 40000 | 9999999 | 44242 |
| EV GVW ≤7500 | null | true | 0 | 7500 | 13642 |
| EV GVW 7500–12000 | null | true | 7500 | 12000 | 23108 |
| EV GVW 12000–20000 | null | true | 12000 | 20000 | 30016 |
| EV GVW 20000–40000 | null | true | 20000 | 40000 | 37357 |
| EV GVW >40000 | null | true | 40000 | 9999999 | 37606 |

## 2) OD rates — kind=od_rates, product_type=GCV, 3W
- Prod DOES have a 3W OD matrix: **27 active rows with `segment="3W"`** (all `effective_to=null`, `gcv_3w=true`, `insurer=null` → generic/all-insurer, 3 zones × age bands).
- `gcv_3w` is a boolean flag on GCV od_rates (values true/false); it exists on 54 GCV rows (27 true = the 3W rows, 27 false = non-3W). Count by `segment^="3W" OR gcv_3w set` = 54; the meaningful 3W set = **27**.
- Sample (segment 3W, zone A): `{gcv_3w:true, insurer:null, min_age:0, max_age:5, rate_percent:1.664, zone:"A", min_gvw:0, max_gvw:9999999}`.
- Note: the 3W OD rows appear duplicated in the sample (identical zone/age/rate triples repeat) — possible duplicate seed; not blocking but worth a cleanup check.

## 3) OD discount rules — kind=od_discounts (product_type GCV; no "All" rows exist)
Matching interpretation (INFERRED, not read from code): a rule matches `product_code="GCV - 3W Goods Carrying"` when its `data.products` is empty `[]` (= all GCV subcategories) OR explicitly contains "GCV - 3W Goods Carrying". A rule with `products=["GCV"]` matches only the generic GCV product_code, NOT the 3W subcategory — this is consistent with the preview error "No OD discount rule matches this vehicle".

Raw active GCV od_discount rows:
- United India Insurance: products [] (ncb with 85%, without 75%) AND products ["GCV - 3W Goods Carrying","GCV"] (with 85%, without 75%) → **matches 3W**.
- National Insurance: products [] (with 95%, without 85%) + a products ["GCV"] row → empty-products rows **match 3W**.
- SBI General: products ["GCV"] only (any, 80%, gvw 0-2500) → does NOT match 3W.
- TATA AIG: products ["GCV"] only (any, 85%, gvw 0-2000) → does NOT match 3W.
- All other eligible insurers: NO od_discount row at all.

## 4) PA to Owner — kind=pa_owner_rates
Active rows: National Insurance (product_type=GCV, 275), SBI General (null, 325), TATA AIG (null, 325), Shriram General (null, 315), United India Insurance (null, 325), New India Assurance (Private Car, 325 — not GCV), ICICI Lombard (null, 599).
- IMPORTANT nuance: "All" is stored as **`product_type=null`** — there is NO literal "All" value in prod (distinct product_type = null, GCV, Private Car). The error text says "(GCV or All)". If the app treats null as All, the null rows count; if it matches the literal string "All", those null rows would FAIL and only National (GCV) would pass. This should be confirmed against the code's matching logic.

## 5) Insurer eligibility — calc_insurer_eligibility
Exactly ONE doc: `key="GCV"`, `product_code=null`, `product_type="GCV"`, enabling 10 insurers. There is NO product_code-specific eligibility doc for "GCV - 3W Goods Carrying", so 3W goods inherits the GCV-level eligibility (product_code null = all GCV sub-products). **All 10 insurers are enabled for 3W goods.**

Eligible insurers: Cholamandalam MS General, IFFCO Tokio, Kshema General, National Insurance, Raheja QBE, SBI General, Shriram General, TATA AIG, United India Insurance, Zurich Kotak General.

## COMPACT SUMMARY TABLE (10 eligible insurers)
insurer → OD discount rule matching 3W (Y/N) | PA owner for GCV/All (Y/N; null=All assumed) | enabled for 3W goods (Y/N)

| Insurer | OD disc. 3W | PA owner | Enabled 3W |
|---|---|---|---|
| Cholamandalam MS General | N (no rule) | N | Y |
| IFFCO Tokio | N (no rule) | N | Y |
| Kshema General | N (no rule) | N | Y |
| National Insurance | Y (products []) | Y (GCV, 275) | Y |
| Raheja QBE | N (no rule) | N | Y |
| SBI General | N (products ["GCV"] only) | Y (null/All, 325) | Y |
| Shriram General | N (no rule) | N→Y (null/All, 315) | Y |
| TATA AIG | N (products ["GCV"] only) | Y (null/All, 325) | Y |
| United India Insurance | Y (empty + explicit 3W) | Y (null/All, 325) | Y |
| Zurich Kotak General | N (no rule) | N | Y |

(Shriram: PA owner = Y via null/All row 315; corrected.)

### Insurers with NO OD discount rule matching 3W goods (8 of 10):
Cholamandalam, IFFCO Tokio, Kshema General, Raheja QBE, Shriram General, Zurich Kotak General (no rule at all) + SBI General, TATA AIG (products scoped to "GCV" only). Only **National Insurance** and **United India Insurance** have a matching rule.

### Insurers missing PA-to-Owner (GCV or All) (5 of 10):
Cholamandalam, IFFCO Tokio, Kshema General, Raheja QBE, Zurich Kotak General. (If the code matches literal "All" rather than null, then SBI General, TATA AIG, Shriram General, United India would ALSO fail — needs code confirmation.)

## Bottom line vs preview
- 3W TP rates / GVW bands: ABSENT in prod (count 0) — same gap as preview; pending code fix applies.
- 3W OD rates: PRESENT in prod (27 active, segment "3W", gcv_3w=true).
- "No OD discount rule matches" will fire for 8/10 insurers on 3W goods.
- "PA to Owner not set" will fire for at least 5/10 insurers (up to 9/10 if null≠All in code).
