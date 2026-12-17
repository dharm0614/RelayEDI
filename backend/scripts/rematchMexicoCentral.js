import dotenv from "dotenv";
dotenv.config();
import { pool, query } from "../lib/db.js";
import { rematchMexicoCentralInvoices } from "../services/invoiceService.js";

const LINES = [
  { invoice: "2000001", item_name: "JUMEX LATA MANGO 12X16.9oz", size: "16.9oz", price: 8.00 },
  { invoice: "2000001", item_name: "JUMEX LATA FRESA/BANANA 12X16.9oz", size: "16.9oz", price: 8.00 },
  { invoice: "2000001", item_name: "JUMEX LATA DURAZNO 12X16.9oz", size: "16.9oz", price: 8.00 },
  { invoice: "2000001", item_name: "JUMEX LATA COCO Y PINA 12x16.9oz", size: "16.9oz", price: 8.00 },
  { invoice: "2000001", item_name: "JARRITO MANDARINA 24X13oz", size: "13oz", price: 9.00 },
  { invoice: "2000001", item_name: "JARRITO TAMARINDO 24x13oz", size: "13oz", price: 9.00 },
  { invoice: "2000001", item_name: "ALOEVINE SABOR PINA 20X500 ML", size: "500ml", price: 9.00 },
  { invoice: "2000001", item_name: "ALOEVINE SABOR MANGO 20X500", size: "500ml", price: 9.00 },
  { invoice: "2000001", item_name: "ALOEVINE SABOR MANGO 12X1.5LT", size: "1.5L", price: 10.00 },
  { invoice: "2000001", item_name: "ALOEVINE SABOR PINA 12X1.5LT", size: "1.5L", price: 10.00 },
  { invoice: "2000001", item_name: "JARRITO AGUA MINERAL 24x12.5oz", size: "12.5oz", price: 9.00 },
  { invoice: "2000001", item_name: "RAPTOR ENERGY DRINK PLASTIC 24/20oz", size: "20oz", price: 11.00 },
  { invoice: "2000001", item_name: "VOLT BLUE ENERGY BLUEBERRY 15X16 OZ", size: "16oz", price: 12.00 },
  { invoice: "2000001", item_name: "ELECTROLIT BEBIDA MORA AZUL 12/625ml", size: "625ml", price: 12.00 },
  { invoice: "2000001", item_name: "ELECTROLIT BEBIDA CHERRY ICE 12/625", size: "625ml", price: 12.00 },
  { invoice: "2000001", item_name: "ELECTROLIT SABOR TORONJA 12/625 ML", size: "625ml", price: 12.00 },
  { invoice: "2000001", item_name: "VIVE 100% MORA-AZUL BEBIDA ENERGETICA 24/16.09 OZ", size: "16.09oz", price: 13.00 },
  { invoice: "2000001", item_name: "VIVE 100% ORIGINAL VERDE BEBIDA ENERGETICA 24/16.09 OZ", size: "16.09oz", price: 13.00 },
  { invoice: "2000001", item_name: "AMP 365 ENERGY DRINK PLASTICA 12/500ml (LIMON)", size: "500ml", price: 7.00 },
  { invoice: "2000001", item_name: "TOPOCHICO 24X12 OZ vidrio", size: "12oz", price: 14.00 },
  { invoice: "2000001", item_name: "FOCO COCO QUEMADO 24/17.6oz", size: "17.6oz", price: 15.00 },
  { invoice: "2000001", item_name: "BOING TETRA DURAZNO 12/1 LT", size: "1L", price: 12.00 },
  { invoice: "2000002", item_name: "SPRITE MEXICANO 24X500 OZ MEDIO LITRO", size: "500ml", price: null },
  { invoice: "2000002", item_name: "SQUIRT MEXICANO 24X12 OZ", size: "12oz", price: null },
  { invoice: "2000002", item_name: "NATURAS LATA MANZANA 24X11.3oz", size: "11.3oz", price: null },
  { invoice: "2000002", item_name: "PEPSI COLA 24X12 OZ", size: "12oz", price: null },
  { invoice: "2000002", item_name: "PAKETAZO VERDE GRANDE", size: null, price: null },
];

async function seedIfMissing() {
  const existing = (await query(`SELECT id FROM invoices WHERE invoice_number IN ('2000001','2000002')`)).rows;
  if (existing.length) return existing.length;
  const store = (await query(`SELECT id FROM stores ORDER BY id LIMIT 1`)).rows[0];
  if (!store) throw new Error("No store to attach Mexico Central invoices.");
  for (const number of ["2000001", "2000002"]) {
    const lines = LINES.filter((line) => line.invoice === number);
    const total = lines.reduce((sum, line) => sum + Number(line.price || 0), 0);
    const invoice = (
      await query(
        `INSERT INTO invoices (store_id, supplier, supplier_name, invoice_number, invoice_date, items, total_amount, processing_status)
         VALUES ($1,'Mexico Central Foods','Mexico Central Foods',$2, CURRENT_DATE, '[]'::jsonb, $3, 'ready')
         RETURNING id`,
        [store.id, number, total]
      )
    ).rows[0];
    for (const line of lines) {
      await query(
        `INSERT INTO invoice_items (invoice_id, item_name, product_size, quantity, unit_price, total_price, extended_price)
         VALUES ($1,$2,$3,1,$4,$4,$4)`,
        [invoice.id, line.item_name, line.size, line.price || 0]
      );
    }
  }
  return 2;
}

const seeded = await seedIfMissing();
console.log("seeded_invoices", seeded);
const report = await rematchMexicoCentralInvoices();
const lines = await query(
  `SELECT i.invoice_number, ii.item_name, ii.matched_upc, ii.match_method
   FROM invoice_items ii
   JOIN invoices i ON i.id = ii.invoice_id
   WHERE i.invoice_number IN ('2000001','2000002')
   ORDER BY i.invoice_number, ii.id`
);
report.lines = lines.rows;
console.log(JSON.stringify(report, null, 2));
await pool.end();
