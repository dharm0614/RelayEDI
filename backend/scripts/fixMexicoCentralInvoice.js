/**
 * Correct Mexico Central Foods invoice 2000002 from the printed pack strings.
 * Run against production: railway run -- node scripts/fixMexicoCentralInvoice.js
 */
import { pool, query } from "../lib/db.js";

const INVOICE_ID = Number(process.env.FIX_INVOICE_ID || 1);
const STORE_ID = Number(process.env.FIX_STORE_ID || 1);

const LINES = [
  { name: "JUMEX LATA MANGO 12X16.9oz", size: "16.9oz", units: 12, caseCost: 8.00 },
  { name: "JUMEX LATA FRESA/BANANA 12X16.9oz", size: "16.9oz", units: 12, caseCost: 8.00 },
  { name: "JUMEX LATA DURAZNO 12X16.9oz", size: "16.9oz", units: 12, caseCost: 8.00 },
  { name: "JUMEX LATA COCO Y PINA 12x16.9oz", size: "16.9oz", units: 12, caseCost: 8.00 },
  { name: "JARRITO MANDARINA 24X13oz", size: "13oz", units: 24, caseCost: 9.00 },
  { name: "JARRITO TAMARINDO 24x13oz", size: "13oz", units: 24, caseCost: 9.00 },
  { name: "ALOEVINE SABOR PINA 20X500 ML", size: "500ml", units: 20, caseCost: 9.00 },
  { name: "ALOEVINE SABOR MANGO 20X500", size: "500ml", units: 20, caseCost: 9.00 },
  { name: "ALOEVINE SABOR MANGO 12X1.5LT", size: "1.5L", units: 12, caseCost: 10.00 },
  { name: "ALOEVINE SABOR PINA 12X1.5LT", size: "1.5L", units: 12, caseCost: 10.00 },
  { name: "JARRITO AGUA MINERAL 24x12.5oz", size: "12.5oz", units: 24, caseCost: 9.00 },
  { name: "RAPTOR ENERGY DRINK PLASTIC 24/20oz", size: "20oz", units: 24, caseCost: 11.00 },
  { name: "VOLT BLUE ENERGY BLUEBERRY 15X16 OZ", size: "16oz", units: 15, caseCost: 12.00 },
  { name: "ELECTROLIT BEBIDA MORA AZUL 12/625ml", size: "625ml", units: 12, caseCost: 12.00 },
  { name: "ELECTROLIT BEBIDA CHERRY ICE 12/625", size: "625ml", units: 12, caseCost: 12.00 },
  { name: "ELECTROLIT SABOR TORONJA 12/625 ML", size: "625ml", units: 12, caseCost: 12.00 },
  { name: "VIVE 100% MORA-AZUL BEBIDA ENERGETICA 24/16.09 OZ", size: "16.09oz", units: 24, caseCost: 13.00 },
  { name: "VIVE 100% ORIGINAL VERDE BEBIDA ENERGETICA 24/16.09 OZ", size: "16.09oz", units: 24, caseCost: 13.00 },
  { name: "AMP 365 ENERGY DRINK PLASTICA 12/500ml (LIMON)", size: "500ml", units: 12, caseCost: 7.00 },
  { name: "TOPOCHICO 24X12 OZ vidrio", size: "12oz", units: 24, caseCost: 14.00 },
  { name: "FOCO COCO QUEMADO 24/17.6oz", size: "17.6oz", units: 24, caseCost: 15.00 },
  { name: "BOING TETRA DURAZNO 12/1 LT", size: "1L", units: 12, caseCost: 12.00 },
];

function priced(line) {
  const perUnit = Number((line.caseCost / line.units).toFixed(4));
  return {
    ...line,
    perUnit,
    totalUnits: line.units,
    bulk: `${line.units}x${line.size}`,
  };
}

async function main() {
  const inv = await query(
    `SELECT id, invoice_number, supplier_name, supplier, store_id
     FROM invoices WHERE id = $1 AND store_id = $2`,
    [INVOICE_ID, STORE_ID]
  );
  if (!inv.rows.length) throw new Error(`Invoice ${INVOICE_ID} store ${STORE_ID} not found`);
  console.log("Invoice", inv.rows[0]);

  const items = await query(
    `SELECT id, item_name, product_size, units_per_case, case_cost
     FROM invoice_items WHERE invoice_id = $1 ORDER BY id`,
    [INVOICE_ID]
  );
  console.log(`Existing items: ${items.rows.length}`);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const updatedNames = [];
    for (let i = 0; i < LINES.length; i++) {
      const line = priced(LINES[i]);
      const existing = items.rows[i];
      if (existing) {
        await client.query(
          `UPDATE invoice_items
           SET item_name = $1::text,
               product_size = $2::varchar,
               pack_size = $3::text,
               units_per_case = $4::int,
               case_quantity = 1,
               quantity = 1,
               case_cost = $5::numeric,
               unit_price = $5::numeric,
               per_unit_price = $6::numeric,
               total_units = $4::int,
               extended_price = $5::numeric,
               total_price = $5::numeric,
               bulk_format = $7::varchar,
               pricing_source = $8::varchar
           WHERE id = $9::int AND invoice_id = $10::int`,
          [line.name, line.size, line.size, line.units, line.caseCost, line.perUnit, line.bulk, "printed_pack", existing.id, INVOICE_ID]
        );
        updatedNames.push(line.name);
        console.log(`updated ${existing.id} -> ${line.size} x${line.units}`);
      } else {
        await client.query(
          `INSERT INTO invoice_items (
             invoice_id, item_name, product_size, pack_size, quantity, unit_price, total_price, extended_price,
             units_per_case, case_quantity, case_cost, per_unit_price, total_units, bulk_format, pricing_source
           ) VALUES ($1,$2,$3,$3,1,$4,$4,$4,$5,1,$4,$6,$5,$7,'printed_pack')`,
          [INVOICE_ID, line.name, line.size, line.caseCost, line.units, line.perUnit, line.bulk]
        );
        updatedNames.push(line.name);
        console.log(`inserted ${line.name}`);
      }
    }

    if (items.rows.length > LINES.length) {
      const extraIds = items.rows.slice(LINES.length).map((row) => row.id);
      await client.query(`DELETE FROM invoice_items WHERE invoice_id = $1 AND id = ANY($2::int[])`, [
        INVOICE_ID,
        extraIds,
      ]);
      console.log("removed extra items", extraIds);
    }

    await client.query(
      `UPDATE invoices
       SET invoice_number = $1,
           items = $2::jsonb
       WHERE id = $3`,
      ["2000002", JSON.stringify(updatedNames.map((name, i) => ({ item_name: name, ...priced(LINES[i]) }))), INVOICE_ID]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  const after = await query(
    `SELECT id, item_name, product_size, units_per_case, case_quantity, case_cost, per_unit_price
     FROM invoice_items WHERE invoice_id = $1 ORDER BY id`,
    [INVOICE_ID]
  );
  for (const row of after.rows) {
    console.log(`${row.id} ${row.product_size} x${row.units_per_case} $${row.case_cost} ${row.item_name}`);
  }
  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end().catch(() => {});
  process.exit(1);
});
