import test from "node:test";
import assert from "node:assert/strict";
import { pool, query } from "../lib/db.js";
import { gtinCheckDigit } from "../lib/gtin.js";
import { importSupplierCatalog, mapSupplierRow, parseSupplierCsv } from "../services/supplierCatalogService.js";
import { validateCatalogProduct } from "../lib/catalogValidator.js";

const BODY = "84999129001";
const UPC = `${BODY}${gtinCheckDigit(BODY)}`;

test("supplier CSV maps flavor and size before validators run", () => {
  const rows = parseSupplierCsv("gtin,product_name,brand,size,flavor\n7501013100990,Jumex Coco Pina,Jumex,500ml,coco pina\n");
  const mapped = mapSupplierRow(rows[0], "supplier_jumex");
  const result = validateCatalogProduct(mapped, { strict: true });
  assert.equal(result.strict_ok, true);
  assert.equal(result.normalized.size, "500ml");
  assert.ok(["coconut_pineapple", "coconut", "pineapple"].includes(result.normalized.flavor));
});

test("strict import rejects an invalid check digit and a missing size", async () => {
  const csv = [
    "gtin,product_name,brand,size,flavor",
    `${UPC},Validator Test Nectar,ValidatorBrandZ,333ml,mango`,
    "012345678901,Bad Check Digit Drink,ValidatorBrandZ,333ml,mango",
    "000000000000,No Size Drink,ValidatorBrandZ,,mango",
  ].join("\n");

  const result = await importSupplierCatalog({
    csvText: csv,
    source: "supplier_validator_test",
    filename: "validator-test.csv",
    rematch: false,
  });
  assert.equal(result.imported, 1);
  assert.ok(result.rejected >= 2, JSON.stringify(result));
  assert.match(result.message, /rejected/i);

  const stored = (await query(`SELECT upc, flavor, size FROM upc_database WHERE upc = $1`, [UPC])).rows[0];
  assert.ok(stored);
  assert.equal(stored.size, "333ml");

  const failures = (
    await query(
      `SELECT failure_type, message FROM validation_failures WHERE source = 'supplier_validator_test' ORDER BY id`
    )
  ).rows;
  assert.ok(failures.some((row) => row.failure_type === "invalid_barcode"));
  assert.ok(failures.some((row) => row.failure_type === "null_field" || /size/i.test(row.message)));

  await query(`DELETE FROM validation_failures WHERE source = 'supplier_validator_test'`);
  await query(`DELETE FROM product_aliases WHERE upc = $1`, [UPC]);
  await query(`DELETE FROM upc_database WHERE upc = $1`, [UPC]);
  await query(`DELETE FROM catalog_imports WHERE filename = 'validator-test.csv'`);
});

test.after(async () => {
  await pool.end();
});
