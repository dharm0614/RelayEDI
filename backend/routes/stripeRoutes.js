import express from "express";
import { query } from "../lib/db.js";
import { publicConfig } from "../lib/config.js";
import { requireAuth, requireVerified, loadStoreById } from "../middleware/auth.js";
import { AppError } from "../utils/errors.js";
import {
  activateDemoStore,
  createStoreSubscription,
  demoBillingAllowed,
  getStripe,
  handleStripeWebhook,
} from "../services/stripeService.js";

export const stripeRouter = express.Router();

stripeRouter.get("/config", (_req, res) => {
  res.json({ status: "ok", ...publicConfig() });
});

async function loadStoreFromBody(req, _res, next) {
  try {
    const storeId = Number(req.body?.store_id || req.body?.storeId);
    if (!storeId) throw new AppError("store_id is required. Subscriptions are billed per store.", 400);
    req.params.storeId = String(storeId);
    return loadStoreById(req, _res, next);
  } catch (err) {
    next(err);
  }
}

stripeRouter.post("/create-subscription", requireAuth, requireVerified, loadStoreFromBody, async (req, res, next) => {
  try {
    if (req.store.subscription_status === "active") {
      return res.json({ status: "ok", already_active: true });
    }
    const result = await createStoreSubscription({ store: req.store, org: req.org, user: req.user });
    res.json({ status: "ok", ...result });
  } catch (err) {
    next(err);
  }
});

stripeRouter.post("/demo-activate", requireAuth, requireVerified, loadStoreFromBody, async (req, res, next) => {
  try {
    if (!demoBillingAllowed()) {
      throw new AppError("Live billing is on. Complete card checkout to activate this store.", 400);
    }
    if (req.store.subscription_status !== "active") {
      await activateDemoStore(req.store, req.user);
    }
    const store = (await query("SELECT * FROM stores WHERE id = $1", [req.store.id])).rows[0];
    res.json({
      status: "ok",
      message: "Relay activated",
      subscription_status: store.subscription_status,
      store,
    });
  } catch (err) {
    next(err);
  }
});

export async function stripeWebhookHandler(req, res) {
  const stripe = getStripe();
  const signature = req.headers["stripe-signature"];
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  let event = req.body;

  if (stripe && secret) {
    if (!signature) {
      return res.status(400).json({ status: "error", error: "Missing Stripe signature." });
    }
    try {
      event = stripe.webhooks.constructEvent(req.body, signature, secret);
    } catch (err) {
      return res.status(400).json({ status: "error", error: `Webhook signature failed: ${err.message}` });
    }
  } else if (Buffer.isBuffer(req.body)) {
    try {
      event = JSON.parse(req.body.toString("utf8"));
    } catch {
      return res.status(400).json({ status: "error", error: "Invalid webhook payload." });
    }
  }

  try {
    const result = await handleStripeWebhook(event);
    res.json({ received: true, ...result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ status: "error", error: err.message });
  }
}
