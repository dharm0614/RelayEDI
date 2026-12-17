import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../../lib/db.js";
import { seedPackageFormats } from "../../scripts/seed-package-formats.js";
import { populateProductSizes } from "../../scripts/populate-product-sizes.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function slugify(name) {
  return String(name || "org")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "org";
}

async function backfill() {
  const users = await query("SELECT * FROM users ORDER BY id");
  for (const user of users.rows) {
    const existing = await query("SELECT id FROM organization_members WHERE user_id = $1", [user.id]);
    if (existing.rows.length) continue;

    const base = slugify(user.store_name || user.email);
    let slug = base;
    let n = 1;
    while ((await query("SELECT id FROM organizations WHERE slug = $1", [slug])).rows.length) {
      n += 1;
      slug = `${base}-${n}`;
    }

    const org = await query(
      `INSERT INTO organizations (name, slug, stripe_customer_id, subscription_status, tier)
       VALUES ($1, $2, $3, $4, 'starter') RETURNING *`,
      [user.store_name || user.email, slug, user.stripe_customer_id, user.subscription_status || "none"]
    );
    const orgId = org.rows[0].id;
    await query(
      `INSERT INTO organization_members (organization_id, user_id, role)
       VALUES ($1, $2, 'owner')`,
      [orgId, user.id]
    );
    const store = await query(
      `INSERT INTO stores (organization_id, name, pos_system)
       VALUES ($1, $2, 'modisoft') RETURNING *`,
      [orgId, user.store_name || "Main store"]
    );
    const storeId = store.rows[0].id;

    const legacySubs = await query("SELECT * FROM subscriptions WHERE user_id = $1", [user.id]).catch(() => ({ rows: [] }));
    for (const sub of legacySubs.rows || []) {
      await query(
        `INSERT INTO org_subscriptions (organization_id, stripe_subscription_id, product, price, status, billing_cycle_end, store_count)
         VALUES ($1, $2, 'Invoice OCR', $3, $4, $5, 1)
         ON CONFLICT (stripe_subscription_id) DO NOTHING`,
        [orgId, sub.stripe_subscription_id, sub.stripe_price_id, sub.status, sub.current_period_end]
      );
    }

    const legacyInvoices = await query("SELECT * FROM user_invoices WHERE user_id = $1", [user.id]).catch(() => ({ rows: [] }));
    for (const inv of legacyInvoices.rows || []) {
      const items = inv.items || [];
      const total = items.reduce((sum, item) => sum + Number(item.total_price || 0), 0);
      const created = await query(
        `INSERT INTO invoices (store_id, supplier, invoice_number, invoice_date, items, total_amount, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) RETURNING id`,
        [storeId, inv.supplier_name, inv.invoice_number, inv.invoice_date, JSON.stringify(items), total, inv.created_at]
      );
      for (const item of items) {
        const match = item.match || {};
        await query(
          `INSERT INTO invoice_items (invoice_id, item_name, quantity, unit_price, total_price, matched_upc, match_score, brand, category, pack_size, supplier, match_method)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            created.rows[0].id,
            item.item_name || "Item",
            item.quantity || 0,
            item.unit_price || 0,
            item.total_price || 0,
            item.upc || match.upc || null,
            item.confidence ?? match.confidence ?? null,
            item.brand || match.brand,
            item.category || match.category,
            item.pack_size || match.pack_size,
            item.supplier,
            item.match_method || match.match_method,
          ]
        );
      }
    }
  }
}

export async function migrate() {
  const schema = fs.readFileSync(path.join(__dirname, "../schema.sql"), "utf8");
  const seed = fs.readFileSync(path.join(__dirname, "../seed.sql"), "utf8");
  const enterprise = fs.readFileSync(path.join(__dirname, "001_enterprise.sql"), "utf8");
  const goupc = fs.readFileSync(path.join(__dirname, "002_goupc.sql"), "utf8");
  const storeBilling = fs.readFileSync(path.join(__dirname, "003_store_billing.sql"), "utf8");
  const posConnections = fs.readFileSync(path.join(__dirname, "004_pos_connections.sql"), "utf8");
  const invoiceDetails = fs.readFileSync(path.join(__dirname, "005_invoice_details.sql"), "utf8");
  const bulkPricing = fs.readFileSync(path.join(__dirname, "006_bulk_pricing.sql"), "utf8");
  const productSize = fs.readFileSync(path.join(__dirname, "007_product_size.sql"), "utf8");
  const invoicePages = fs.readFileSync(path.join(__dirname, "008_invoice_pages.sql"), "utf8");
  const invoiceFiles = fs.readFileSync(path.join(__dirname, "009_invoice_files.sql"), "utf8");
  const widenInvoiceText = fs.readFileSync(path.join(__dirname, "010_widen_invoice_text.sql"), "utf8");
  const upcCatalogIndexes = fs.readFileSync(path.join(__dirname, "011_upc_catalog_indexes.sql"), "utf8");
  const invoiceFilePages = fs.readFileSync(path.join(__dirname, "012_invoice_file_pages.sql"), "utf8");
  const matchCandidates = fs.readFileSync(path.join(__dirname, "013_match_candidates.sql"), "utf8");
  const processingStatus = fs.readFileSync(path.join(__dirname, "014_processing_status.sql"), "utf8");
  const matchNote = fs.readFileSync(path.join(__dirname, "015_match_note.sql"), "utf8");
  const productAliases = fs.readFileSync(path.join(__dirname, "016_product_aliases.sql"), "utf8");
  const universalMatching = fs.readFileSync(path.join(__dirname, "017_universal_matching.sql"), "utf8");
  const gapFiller = fs.readFileSync(path.join(__dirname, "018_gap_filler.sql"), "utf8");
  const catalogValidation = fs.readFileSync(path.join(__dirname, "019_catalog_validation.sql"), "utf8");
  const vapesCategory = fs.readFileSync(path.join(__dirname, "020_vapes_category.sql"), "utf8");
  const distributorCatalog = fs.readFileSync(path.join(__dirname, "021_distributor_catalog.sql"), "utf8");
  const invoiceSuggestedRetail = fs.readFileSync(path.join(__dirname, "022_invoice_suggested_retail.sql"), "utf8");
  const storeRoles = fs.readFileSync(path.join(__dirname, "023_store_roles.sql"), "utf8");
  const mexicanInvoiceBarcodes = fs.readFileSync(path.join(__dirname, "024_mexican_invoice_barcodes.sql"), "utf8");
  const mexicanRetailHarvest = fs.readFileSync(path.join(__dirname, "025_mexican_retail_harvest.sql"), "utf8");
  const distributorItemAliases = fs.readFileSync(path.join(__dirname, "026_distributor_item_aliases.sql"), "utf8");
  const harvestGapSource = fs.readFileSync(path.join(__dirname, "027_harvest_gap_source.sql"), "utf8");
  // schema.sql has no weight/name_normalized; seed.sql ON CONFLICT updates those
  // columns, so Go-UPC (002) must run before seed on a fresh database.
  await query(schema);
  await query(enterprise);
  await query(goupc);
  await query(seed);
  await query(storeBilling);
  await query(posConnections);
  await query(invoiceDetails);
  await query(bulkPricing);
  await query(productSize);
  await query(invoicePages);
  await query(invoiceFiles);
  await query(widenInvoiceText);
  await query(upcCatalogIndexes);
  await query(invoiceFilePages);
  await query(matchCandidates);
  await query(processingStatus);
  await query(matchNote);
  await query(productAliases);
  await query(universalMatching);
  await query(gapFiller);
  await query(catalogValidation);
  await query(vapesCategory);
  await query(distributorCatalog);
  await query(invoiceSuggestedRetail);
  await query(storeRoles);
  await query(mexicanInvoiceBarcodes);
  await query(mexicanRetailHarvest);
  await query(distributorItemAliases);
  await query(harvestGapSource);
  const { seedCompAccounts } = await import("../seedCompAccounts.js");
  await seedCompAccounts()
    .then((r) => {
      if (r.granted?.length) console.log(`Comp accounts active: ${r.granted.join(", ")}`);
      if (r.deleted?.length) console.log(`Former comp accounts deleted: ${r.deleted.join(", ")}`);
    })
    .catch((err) => console.warn("Comp account seed:", err.message));
  await backfill();
  await seedPackageFormats();
  await populateProductSizes();
  const { seedUniversalMatching } = await import("../../scripts/seedUniversalMatching.js");
  await seedUniversalMatching().catch((err) => console.warn("Universal matching seed:", err.message));
}

if (process.argv[1] && process.argv[1].endsWith("migrate.js")) {
  migrate()
    .then(async () => {
      const orgs = await query("SELECT COUNT(*)::int AS c FROM organizations");
      const stores = await query("SELECT COUNT(*)::int AS c FROM stores");
      const upcs = await query("SELECT COUNT(*)::int AS c FROM upc_database");
      console.log(`Enterprise schema ready. orgs=${orgs.rows[0].c} stores=${stores.rows[0].c} upcs=${upcs.rows[0].c}`);
      await pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
