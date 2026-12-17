import { query, pool } from "../lib/db.js";

const KNOWN_PACKAGES = [
  { match: "%coca-cola%20oz%", units: 24, caseCost: 15.0, format: "24 units per case" },
  { match: "%diet coke%20oz%", units: 24, caseCost: 15.0, format: "24 units per case" },
  { match: "%sprite%20oz%", units: 24, caseCost: 14.5, format: "24 units per case" },
  { match: "%pepsi%20oz%", units: 24, caseCost: 14.5, format: "24 units per case" },
  { match: "%mountain dew%20oz%", units: 24, caseCost: 14.5, format: "24 units per case" },
  { match: "%gatorade%20oz%", units: 24, caseCost: 14.5, format: "24 units per case" },
  { match: "%gatorade%", units: 24, caseCost: 14.5, format: "24 units per case" },
  { match: "%dasani%20oz%", units: 24, caseCost: 8.5, format: "24 units per case" },
  { match: "%aquafina%20oz%", units: 24, caseCost: 8.5, format: "24 units per case" },
  { match: "%red bull%8.4%", units: 24, caseCost: 38.0, format: "24 units per case" },
  { match: "%monster energy%16oz%", units: 24, caseCost: 32.0, format: "24 units per case" },
  { match: "%doritos%", units: 12, caseCost: 18.0, format: "12 units per case" },
  { match: "%lay's%chips%", units: 12, caseCost: 16.5, format: "12 units per case" },
  { match: "%takis%", units: 12, caseCost: 16.0, format: "12 units per case" },
  { match: "%snickers%1.86%", units: 24, caseCost: 22.0, format: "24 units per box" },
  { match: "%bud light%12pk%", units: 12, caseCost: 16.5, format: "12 pack case" },
  { match: "%marlboro%", units: 10, caseCost: 85.0, format: "10 cartons" },
  { match: "%jumex%", units: 12, caseCost: 13.0, format: "12 units per case" },
  { match: "%jarritos%", units: 24, caseCost: 18.0, format: "24 units per case" },
];

export async function seedPackageFormats() {
  await query(`
    INSERT INTO upc_database (upc, item_name, brand, description, pack_size, category, source)
    VALUES
      ('049000050203', 'Gatorade Orange 20oz', 'Gatorade', 'Gatorade Thirst Quencher Orange 20 fl oz', '20oz', 'Beverages', 'seed'),
      ('7501055301074', 'Jumex Néctar Mango 1L', 'Jumex', 'Jumex Mango Nectar 1 liter', '1L', 'Beverages', 'seed'),
      ('072878122504', 'Jumex Mango 1L', 'Jumex', 'Jumex Mango Nectar 1 liter', '1L', 'Beverages', 'seed'),
      ('072878122505', 'Jumex Mango Nectar 11.3oz', 'Jumex', 'Jumex Mango Nectar 11.3 oz', '11.3oz', 'Beverages', 'seed')
    ON CONFLICT (upc) DO NOTHING
  `);

  let updated = 0;
  for (const row of KNOWN_PACKAGES) {
    const perUnit = Number((row.caseCost / row.units).toFixed(4));
    const result = await query(
      `UPDATE upc_database
       SET units_per_package = $1,
           standard_case_cost = $2,
           per_unit_price = $3,
           standard_package_format = $4,
           updated_at = NOW()
       WHERE item_name ILIKE $5
         AND (units_per_package IS NULL OR package_confirmed = FALSE)`,
      [row.units, row.caseCost, perUnit, row.format, row.match]
    );
    updated += result.rowCount;
  }
  return updated;
}

if (process.argv[1] && process.argv[1].endsWith("seed-package-formats.js")) {
  seedPackageFormats()
    .then(async (updated) => {
      const packed = (await query("SELECT COUNT(*)::int AS n FROM upc_database WHERE units_per_package IS NOT NULL")).rows[0].n;
      console.log(`Package formats seeded. rows_updated=${updated} products_with_pack=${packed}`);
      await pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
