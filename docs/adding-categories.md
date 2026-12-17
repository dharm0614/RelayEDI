# Adding a category or region

Relay matching is driven by five tables. You do not invent GTINs. Printed pack size stays the source of truth.

## Tables

| Table | Role |
| --- | --- |
| `product_categories` | Category + region, key attributes, required fields, icon/color |
| `regional_suppliers` | Who to ask for catalogs in that region |
| `alias_rules` | Flavor, brand, spelling, size, code, subregion maps |
| `size_conversions` | Unit math and match tolerance |
| `audit_rules` | Missing field / duplicate GTIN / spelling / size checks |

System rows have `organization_id` null. Store-specific alias and conversion overrides set `organization_id`.

## New region (example: Colombia)

1. Insert `product_categories` rows for each category you sell there (`beverages`, `snacks`, ...).
2. Insert `regional_suppliers` for that region. Outreach drafts (`npm run upc:request-catalogs`) pick them up automatically.
3. Insert `alias_rules` for local flavor/brand spellings.
4. Add `size_conversions` only if a unit is not already `universal` (ml/oz/L/g) or USA cups.
5. In the app: Settings → matching → set region, enable suppliers.

## New category (example: vapes)

1. Insert one `product_categories` row per region (`Mexico`, `USA`), with `required_fields` including `nicotine_strength_mg` and `device_type`.
2. Insert `regional_suppliers` (Juul, Elf Bar, Lost Mary, Geek Bar, Breeze, Hyde, …).
3. Insert `alias_rules` for brand spellings (`elfbar` → Elf Bar) and flavor/size maps (`5000 puffs` ↔ `13ml`).
4. Insert `size_conversions` for puff count ↔ ml (BC5000 family: 5000 puffs ≈ 13ml) and nicotine `%` ↔ mg/ml (5% = 50mg/ml). Puff math is a device-family approximation, not a beverage volume.
5. Insert `audit_rules` `missing_field` on nicotine and device type.
6. Harvest published GTINs (`npm run upc:harvest-vapes --prefix backend`). Do not invent barcodes. Go-UPC is barcode-only; state vapor directories (NCDOR, Wisconsin DOR, Louisiana ATC) are the bulk source.

`npm run upc:seed-matching` already seeds vapes for Mexico and USA.

## Matching flow

1. User picks category + region (or we detect them from the supplier name).
2. Matcher loads that `product_categories` row, active `alias_rules`, and `size_conversions` (region + universal).
3. Each line is normalized with alias rules, fuzzy-matched, then size-checked with conversion + tolerance.
4. Required fields (flavor/size for beverages) still have to fit. Unmatched lines may show one near match if confidence is at least 80%. Never pin a different pack size.

## Commands

```bash
npm run upc:seed-matching --prefix backend
npm run upc:audit-quality --prefix backend -- --category beverages --region Mexico
npm run upc:request-catalogs --prefix backend
```
