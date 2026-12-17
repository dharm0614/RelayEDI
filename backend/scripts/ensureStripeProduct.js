import dotenv from "dotenv";
dotenv.config();

import { ensureInvoiceOcrProduct } from "../services/stripeService.js";

const result = await ensureInvoiceOcrProduct();
console.log(JSON.stringify(result, null, 2));
if (result.demo) {
  console.log("No Stripe secret key. Add STRIPE_SECRET_KEY, then rerun to create the Relay product.");
  process.exit(0);
}
console.log("Set these in Railway (invoice-ocr-backend only):");
console.log(`STRIPE_INVOICE_OCR_PRODUCT_ID=${result.productId}`);
console.log(`STRIPE_INVOICE_OCR_PRICE_ID=${result.priceId}`);
