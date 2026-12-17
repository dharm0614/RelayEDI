import { query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { isValidGtin, looksLikeBarcode, normalizeGtin } from "../lib/gtin.js";
import { isGoUpcConfigured, lookupCode, rememberNameAlias, upsertCatalogProduct } from "./goUpcService.js";
import { extractSize } from "./sizeExtractorService.js";
import { AppError } from "../utils/errors.js";
import { catalogProductByUpc, productKey, sizeKey, verifyCandidate } from "./gapWebSearchService.js";

export async function applyUserCorrection({
  userId,
  storeId,
  itemName,
  upc,
  supplier = null,
  sku = null,
  distributorId = null,
  rematch = true,
}) {
  const cleanUpc = String(upc || "").replace(/\D/g, "");
  const name = String(itemName || "").trim();
  if (!cleanUpc || !name) return null;

  const existing = (
    await query(
      `SELECT * FROM upc_submissions
       WHERE lower(item_name) = lower($1) AND (upc = $2 OR submitted_upc = $2)
       ORDER BY id DESC LIMIT 1`,
      [name, cleanUpc]
    )
  ).rows[0];

  let submission;
  if (existing) {
    submission = (
      await query(
        `UPDATE upc_submissions
         SET verification_count = verification_count + 1,
             verified = CASE WHEN verification_count + 1 >= 3 THEN TRUE ELSE verified END,
             submitted_upc = $2,
             upc = $2
         WHERE id = $1
         RETURNING *`,
        [existing.id, cleanUpc]
      )
    ).rows[0];
  } else {
    submission = (
      await query(
        `INSERT INTO upc_submissions (user_id, store_id, item_name, upc, submitted_upc, supplier, verified, verification_count)
         VALUES ($1,$2,$3,$4,$4,$5,FALSE,1)
         RETURNING *`,
        [userId || null, storeId || null, name, cleanUpc, supplier]
      )
    ).rows[0];
  }

  let brand = name.split(/\s+/).slice(0, 2).join(" ");
  let pack_size = null;
  let category = "Grocery";
  let description = `Crowdsourced correction (${submission.verification_count} store confirmations)`;
  let image_url = null;

  if (isGoUpcConfigured()) {
    try {
      const live = await lookupCode(cleanUpc, { queryName: name });
      if (live) {
        brand = live.brand || brand;
        pack_size = live.pack_size || pack_size;
        category = live.category || category;
        description = live.description || description;
        image_url = live.image_url || null;
      }
    } catch {
      // Keep the store-typed name even if Go-UPC enrichment fails.
    }
  }

  const product = await upsertCatalogProduct({
    upc: cleanUpc,
    item_name: name,
    brand,
    description,
    pack_size,
    category,
    image_url,
    source: "user_correction",
    weight: 100 + Number(submission.verification_count || 1) * 10,
    name_normalized: normalizeName(name),
    size: extractSize(name),
  });
  await rememberNameAlias(name, cleanUpc, "user_correction");
  if (distributorId && sku) {
    const { rememberDistributorItemAlias } = await import("./distributorItemAliasService.js");
    await rememberDistributorItemAlias({
      distributorId,
      itemNumber: sku,
      gtin: cleanUpc,
      productName: name,
      packSize: extractSize(name),
      source: "user_correction",
    }).catch(() => null);
  }
  const contribution = await recordUserContribution({
    upc: cleanUpc,
    productName: name,
    size: extractSize(name),
    userId,
    storeId,
  });
  if (contribution.stores >= 3 && product) {
    await query(
      `UPDATE upc_database SET source = 'user_verified', weight = GREATEST(weight, 80) WHERE upc = $1`,
      [cleanUpc]
    );
    product.source = "user_verified";
  }
  let rematched = 0;
  if (rematch) {
    const { rematchUnmatchedWithUpc } = await import("./gapFillerService.js");
    rematched = await rematchUnmatchedWithUpc(cleanUpc, {
      method: "user_correction",
      note: "Alias propagated after a confirmed match or correction.",
    });
  }
  return { submission, product, contribution, rematched };
}

export async function recordBarcodeConfirmation({
  orgId = null,
  storeId = null,
  invoiceId = null,
  itemId = null,
  productName,
  size = null,
  upc,
} = {}) {
  const code = normalizeGtin(upc);
  const name = String(productName || "").trim();
  if (!code || !name) return { stores: 0, promoted: false };
  const pKey = productKey(name, size);
  const sKey = sizeKey(name, size);
  try {
    await query(
      `INSERT INTO barcode_confirmations (
         organization_id, store_id, invoice_id, invoice_item_id,
         product_name, product_key, size_text, size_key, upc
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [orgId, storeId, invoiceId, itemId, name, pKey, size || sKey || null, sKey, code]
    );
  } catch {
    // Unique per store+product+size+barcode: a second scan from the same store is not a new confirmation.
  }
  const stores = (
    await query(
      `SELECT COUNT(DISTINCT store_id)::int AS n
       FROM barcode_confirmations
       WHERE product_key = $1 AND size_key = $2 AND upc = $3 AND store_id IS NOT NULL`,
      [pKey, sKey, code]
    )
  ).rows[0]?.n || 0;
  return { stores, product_key: pKey, size_key: sKey, upc: code };
}

export async function applyBarcodeCorrection({
  userId,
  storeId,
  orgId,
  invoiceId,
  item,
  upc,
  supplier = null,
}) {
  const code = normalizeGtin(upc);
  if (!looksLikeBarcode(code)) {
    throw new AppError("Scan an 8 to 14 digit barcode.", 400);
  }
  const name = String(item?.item_name || item?.product_name || "").trim();
  const size = item?.product_size || extractSize(name);
  let product = await catalogProductByUpc(code);
  if (!product && isGoUpcConfigured()) {
    try {
      product = await lookupCode(code);
    } catch {
      product = null;
    }
  }
  if (product) {
    const check = verifyCandidate(name, size, product);
    if (!check.ok && check.reason === "size_mismatch") {
      throw new AppError("That barcode is a different pack size than this invoice line.", 400);
    }
    if (!check.ok && check.reason === "flavor_mismatch") {
      throw new AppError("That barcode is a different flavor than this invoice line.", 400);
    }
    if (!check.ok && check.reason === "brand_mismatch") {
      throw new AppError("That barcode does not match this product name.", 400);
    }
  } else if (!isValidGtin(code) && code.length < 12) {
    throw new AppError("That barcode is not a valid GTIN.", 400);
  }

  const confirmation = await recordBarcodeConfirmation({
    orgId,
    storeId,
    invoiceId,
    itemId: item?.id,
    productName: name,
    size,
    upc: code,
  });
  let distributorId = null;
  if (invoiceId) {
    const invoice = (await query(`SELECT supplier_name, supplier FROM invoices WHERE id = $1`, [invoiceId])).rows[0];
    if (invoice) {
      const { distributorIdsForSupplierName } = await import("./distributorItemAliasService.js");
      const ids = await distributorIdsForSupplierName(invoice.supplier_name || invoice.supplier);
      distributorId = ids[0] || null;
    }
  }
  const learned = await applyUserCorrection({
    userId,
    storeId,
    itemName: name,
    upc: code,
    supplier,
    sku: item?.sku || item?.item_number || null,
    distributorId,
    rematch: true,
  });
  let promoted = false;
  if (confirmation.stores >= 3) {
    await query(
      `UPDATE upc_database SET source = 'user_verified', weight = GREATEST(weight, 80) WHERE upc = $1`,
      [code]
    );
    promoted = true;
  }
  return {
    confirmation,
    product: learned.product,
    promoted,
    rematched: learned.rematched || 0,
    stores: confirmation.stores,
  };
}

export async function recordUserContribution({
  upc,
  productName,
  size = null,
  flavor = null,
  price = null,
  userId = null,
  storeId = null,
  invoiceItemId = null,
} = {}) {
  const cleanUpc = String(upc || "").replace(/\D/g, "");
  const name = String(productName || "").trim();
  if (!cleanUpc || !name) return { stores: 0 };
  try {
    if (storeId) {
      const existing = (
        await query(
          `SELECT id FROM user_contributions
           WHERE store_id = $1 AND upc = $2 AND lower(product_name) = lower($3)
           LIMIT 1`,
          [storeId, cleanUpc, name]
        )
      ).rows[0];
      if (!existing) {
        await query(
          `INSERT INTO user_contributions (upc, product_name, size, flavor, price, user_id, store_id, invoice_item_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [cleanUpc, name, size, flavor, price, userId, storeId, invoiceItemId]
        );
      }
    } else {
      await query(
        `INSERT INTO user_contributions (upc, product_name, size, flavor, price, user_id, store_id, invoice_item_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [cleanUpc, name, size, flavor, price, userId, storeId, invoiceItemId]
      );
    }
  } catch {
    return { stores: 0 };
  }
  const stores = (
    await query(
      `SELECT COUNT(DISTINCT store_id)::int AS n
       FROM user_contributions
       WHERE upc = $1 AND store_id IS NOT NULL`,
      [cleanUpc]
    )
  ).rows[0]?.n || 0;
  return { stores };
}

export async function findCorrection(name) {
  const normalized = normalizeName(name);
  const alias = (
    await query(
      `SELECT a.upc, d.item_name, d.brand, d.category, d.pack_size, d.description, d.source, d.weight
       FROM upc_name_aliases a
       JOIN upc_database d ON d.upc = a.upc
       WHERE a.name_normalized = $1 AND a.source = 'user_correction'
       ORDER BY a.hits DESC, d.weight DESC
       LIMIT 1`,
      [normalized]
    )
  ).rows[0];
  if (alias) return alias;
  const direct = (
    await query(
      `SELECT upc, item_name, brand, category, pack_size, description, source, weight
       FROM upc_database
       WHERE name_normalized = $1 AND source = 'user_correction'
       ORDER BY weight DESC
       LIMIT 1`,
      [normalized]
    )
  ).rows[0];
  return direct || null;
}
