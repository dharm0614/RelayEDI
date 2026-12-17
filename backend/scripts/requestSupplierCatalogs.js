/**
 * Request GTIN / size catalogs from Mexican beverage suppliers.
 * Sends via Resend when RESEND_API_KEY is set and RESEND_FROM is a real domain.
 * Always writes copy-paste drafts. Does not invent GTINs or pack sizes.
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { sendSupplierCatalogRequest, emailProviderReady } from "../services/emailService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.env.AUDIT_REPORT_DIR || path.join(__dirname, "../reports");
const DRAFT_DIR = path.join(OUT, "supplier-catalog-drafts");

const SUPPLIERS = [
  {
    brand: "Jumex",
    to: "catalog@example.com",
    source: "https://jumexus.com/pages/contact-us",
  },
  {
    brand: "Boing (Cooperativa Pascual)",
    to: "orders@example.com",
    source: "https://pascual.com.mx/",
  },
  {
    brand: "Jarritos",
    to: null,
    source: "https://jarritosoficial.com/contacto/",
    skip: "No public catalog email; contact form only.",
  },
  {
    brand: "Electrolit",
    to: null,
    source: "https://electrolit.com/",
    skip: "No public catalog email listed.",
  },
  {
    brand: "Vive",
    to: null,
    source: "https://vive100.com/",
    skip: "No public catalog email listed.",
  },
  {
    brand: "Aloevine",
    to: null,
    source: null,
    skip: "No public trade email found.",
  },
  {
    brand: "AMP",
    to: null,
    source: "PepsiCo brand",
    skip: "No public convenience-catalog email found.",
  },
  {
    brand: "Paketazo",
    to: null,
    source: null,
    skip: "No public trade email found.",
  },
];

function catalogLetter(brand) {
  return [
    `Hello ${brand} trade / customer team,`,
    "",
    "Relay is a convenience-store tool that photographs supplier invoices and matches each line to a real GTIN so stores can import a CSV. We do not invent barcodes.",
    "",
    `We are missing verified pack sizes for some ${brand} SKUs that appear on Mexican wholesale invoices (examples we cannot match without a published GTIN and net contents: Jumex lata 16.9oz, Aloevine 500ml / 1.5L, AMP 500ml plastic, Boing tetra 1L, Paketazo). Could you send a current product catalog for the US / Mexico convenience channel with:`,
    "",
    "- GTIN / UPC / EAN (14, 13, or 12 digits)",
    "- Brand and product name (flavor as printed)",
    "- Net contents / pack size (oz, ml, or L on the package)",
    "- Case pack (for example 12x16.9oz) if you publish it",
    "",
    "CSV or Excel is ideal. We will store only the GTIN, name, and size you provide, and we will not copy a size from one barcode onto another.",
    "",
    "Thank you,",
    "Relay",
    "Convenience-store invoice matching",
    "",
  ].join("\n");
}

async function suppliersForOutreach() {
  const { listSuppliers } = await import("../services/matchingRulesService.js");
  const rows = await listSuppliers().catch(() => []);
  const fromDb = rows.map((row) => ({
    brand: `${row.supplier_name} (${row.region})`,
    to: row.contact_email,
    source: row.website,
    skip: row.contact_email ? null : row.notes || "No public catalog email listed.",
  }));
  const seen = new Set(fromDb.map((row) => row.brand.toLowerCase()));
  const fallback = SUPPLIERS.filter((row) => !seen.has(row.brand.toLowerCase()));
  return fromDb.length ? [...fromDb, ...fallback.filter((row) => !fromDb.some((item) => item.brand.startsWith(row.brand)))] : SUPPLIERS;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(DRAFT_DIR, { recursive: true });
  const replyTo = process.env.CATALOG_REQUEST_REPLY_TO || null;
  const live = emailProviderReady();
  const results = [];
  const suppliers = await suppliersForOutreach();

  for (const supplier of suppliers) {
    const slug = supplier.brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const body = catalogLetter(supplier.brand);
    const draftPath = path.join(DRAFT_DIR, `${slug}.txt`);
    fs.writeFileSync(
      draftPath,
      [
        `To: ${supplier.to || "(contact form / no public email)"}`,
        `Subject: GTIN catalog request for ${supplier.brand} (convenience-store invoice matching)`,
        supplier.source ? `Source: ${supplier.source}` : null,
        supplier.skip ? `Note: ${supplier.skip}` : null,
        "",
        body,
      ]
        .filter((line) => line != null)
        .join("\n")
    );

    if (!supplier.to) {
      results.push({
        brand: supplier.brand,
        to: null,
        status: "DRAFT_ONLY",
        reason: supplier.skip,
        source: supplier.source,
        draft: path.relative(OUT, draftPath),
      });
      continue;
    }

    try {
      const sent = await sendSupplierCatalogRequest({
        to: supplier.to,
        brand: supplier.brand,
        replyTo,
      });
      results.push({
        brand: supplier.brand,
        to: supplier.to,
        status: sent.demo ? "DEMO_LOGGED" : "SENT",
        id: sent.id,
        source: supplier.source,
        draft: path.relative(OUT, draftPath),
      });
    } catch (err) {
      results.push({
        brand: supplier.brand,
        to: supplier.to,
        status: "SEND_FAILED",
        error: String(err.message || err),
        source: supplier.source,
        draft: path.relative(OUT, draftPath),
      });
    }
  }

  const report = {
    generated_at: new Date().toISOString(),
    resend_configured: live,
    reply_to: replyTo ? "set" : null,
    requested_fields: ["gtin", "brand", "item_name", "size", "case_pack"],
    note: "Part A does not invent GTINs. Drafts are always written so the same letter can be pasted into a brand contact form.",
    results,
  };
  const jsonPath = path.join(OUT, "supplier-catalog-requests.json");
  const txtPath = path.join(OUT, "supplier-catalog-requests.txt");
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(
    txtPath,
    [
      "SUPPLIER CATALOG REQUESTS",
      `generated_at: ${report.generated_at}`,
      `Resend: ${live ? "live" : "demo / drafts only"}`,
      "",
      ...results.map((row) => `${row.brand}: ${row.status} ${row.to || row.reason || ""}`),
      "",
      "Drafts: backend/reports/supplier-catalog-drafts/",
      "",
    ].join("\n")
  );
  console.log(`Wrote ${jsonPath}`);
  console.log(results.map((row) => `${row.brand}: ${row.status}`).join("\n"));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
