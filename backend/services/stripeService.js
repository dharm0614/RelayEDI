import Stripe from "stripe";
import { query } from "../lib/db.js";
import { MONTHLY_PRICE_CENTS, STRIPE_PRODUCT_NAME } from "../lib/config.js";
import { setCachedSubscription } from "./cacheService.js";
import { publicFrontendOrigin } from "../config/index.js";
import { trackEvent } from "./analyticsService.js";

let stripeClient = null;

export function isStripeConfigured() {
  const key = process.env.STRIPE_SECRET_KEY || "";
  return key.startsWith("sk_test_") || key.startsWith("sk_live_");
}

export function getStripe() {
  if (!isStripeConfigured()) return null;
  if (!stripeClient) {
    stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return stripeClient;
}

export async function ensureInvoiceOcrProduct() {
  const stripe = getStripe();
  if (!stripe) {
    return {
      productId: process.env.STRIPE_INVOICE_OCR_PRODUCT_ID || null,
      priceId: process.env.STRIPE_INVOICE_OCR_PRICE_ID || null,
      demo: true,
    };
  }

  if (process.env.STRIPE_INVOICE_OCR_PRODUCT_ID && process.env.STRIPE_INVOICE_OCR_PRICE_ID) {
    const product = await stripe.products.retrieve(process.env.STRIPE_INVOICE_OCR_PRODUCT_ID);
    if (product.name !== STRIPE_PRODUCT_NAME) {
      throw new Error(`Isolation violation: Stripe product ${product.id} is "${product.name}", expected "${STRIPE_PRODUCT_NAME}".`);
    }
    return { productId: product.id, priceId: process.env.STRIPE_INVOICE_OCR_PRICE_ID, demo: false };
  }

  const existing = await stripe.products.search({
    query: `name:'${STRIPE_PRODUCT_NAME}' AND active:'true'`,
    limit: 5,
  });
  let product = existing.data.find((item) => item.metadata?.app === "invoice_ocr") || existing.data[0];

  if (!product) {
    product = await stripe.products.create({
      name: STRIPE_PRODUCT_NAME,
      description: "$100/month per store. Invoice photo OCR, UPC matching, and Modisoft CSV export.",
      metadata: { app: "invoice_ocr" },
    });
  }

  const prices = await stripe.prices.list({ product: product.id, active: true, limit: 20 });
  let price = prices.data.find((item) => item.unit_amount === MONTHLY_PRICE_CENTS && item.recurring?.interval === "month");
  if (!price) {
    price = await stripe.prices.create({
      product: product.id,
      unit_amount: MONTHLY_PRICE_CENTS,
      currency: "usd",
      recurring: { interval: "month" },
      nickname: "Relay store monthly",
      metadata: { app: "invoice_ocr" },
    });
  }

  process.env.STRIPE_INVOICE_OCR_PRODUCT_ID = product.id;
  process.env.STRIPE_INVOICE_OCR_PRICE_ID = price.id;
  return { productId: product.id, priceId: price.id, demo: false };
}

export function demoBillingAllowed() {
  return process.env.ALLOW_DEMO_BILLING === "true" || !isStripeConfigured();
}

/** Payment Element client secret. Stripe API 2025+ uses invoice.confirmation_secret. */
export async function resolveClientSecret(subscription) {
  const stripe = getStripe();
  let invoice = subscription?.latest_invoice;
  if (!invoice) return null;
  if (typeof invoice === "string") {
    if (!stripe) return null;
    invoice = await stripe.invoices.retrieve(invoice, {
      expand: ["confirmation_secret", "payment_intent", "payments.data.payment.payment_intent"],
    });
  } else if (stripe && invoice.id && !invoice.confirmation_secret && !invoice.payment_intent) {
    invoice = await stripe.invoices.retrieve(invoice.id, {
      expand: ["confirmation_secret", "payment_intent", "payments.data.payment.payment_intent"],
    });
  }

  const confirmation = invoice?.confirmation_secret?.client_secret;
  if (confirmation) return confirmation;

  let paymentIntent = invoice?.payment_intent;
  if (typeof paymentIntent === "string" && stripe) {
    paymentIntent = await stripe.paymentIntents.retrieve(paymentIntent);
  }
  if (paymentIntent?.client_secret) return paymentIntent.client_secret;

  const payments = invoice?.payments?.data || [];
  for (const item of payments) {
    let intent = item?.payment?.payment_intent || item?.payment_intent;
    if (typeof intent === "string" && stripe) {
      intent = await stripe.paymentIntents.retrieve(intent);
    }
    if (intent?.client_secret) return intent.client_secret;
  }
  return null;
}

export async function createSubscription({ user }) {
  const ids = await ensureInvoiceOcrProduct();
  if (ids.demo) {
    return { demo: true, clientSecret: null, productId: null, priceId: null };
  }

  const stripe = getStripe();
  let customerId = user.stripe_customer_id;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      name: user.store_name,
      metadata: { app: "invoice_ocr", user_id: String(user.id) },
    });
    customerId = customer.id;
    await query("UPDATE users SET stripe_customer_id = $1 WHERE id = $2", [customerId, user.id]);
  }

  const subscription = await stripe.subscriptions.create({
    customer: customerId,
    items: [{ price: ids.priceId }],
    payment_behavior: "default_incomplete",
    payment_settings: { save_default_payment_method: "on_subscription" },
    expand: ["latest_invoice.payment_intent"],
    metadata: { app: "invoice_ocr", user_id: String(user.id), product_id: ids.productId },
  });

  const clientSecret = await resolveClientSecret(subscription);
  await query(
    `INSERT INTO subscriptions (user_id, stripe_subscription_id, stripe_price_id, stripe_product_id, status, current_period_end)
     VALUES ($1, $2, $3, $4, $5, to_timestamp($6))
     ON CONFLICT (stripe_subscription_id) DO UPDATE
       SET status = EXCLUDED.status, updated_at = NOW()`,
    [
      user.id,
      subscription.id,
      ids.priceId,
      ids.productId,
      subscription.status,
      subscription.current_period_end || null,
    ]
  );
  await query("UPDATE users SET subscription_status = $1 WHERE id = $2", [
    subscription.status === "active" ? "active" : "incomplete",
    user.id,
  ]);

  return {
    demo: false,
    subscriptionId: subscription.id,
    clientSecret,
    productId: ids.productId,
    priceId: ids.priceId,
  };
}

export async function syncOrgFromStores(orgId) {
  const { rows } = await query(
    `SELECT
       COUNT(*) FILTER (WHERE subscription_status = 'active')::int AS active,
       COUNT(*) FILTER (WHERE subscription_status = 'past_due')::int AS past_due,
       COUNT(*) FILTER (WHERE subscription_status = 'incomplete')::int AS incomplete
     FROM stores WHERE organization_id = $1 AND active`,
    [orgId]
  );
  const status = rows[0].active > 0 ? "active" : rows[0].past_due > 0 ? "past_due" : rows[0].incomplete > 0 ? "incomplete" : "none";
  await query("UPDATE organizations SET subscription_status = $1 WHERE id = $2", [status, orgId]);
  await setCachedSubscription(`org:${orgId}`, status);
  return status;
}

export async function setStoreSubscription(store, { status, subscriptionId, customerId, periodEnd }) {
  await query(
    `UPDATE stores SET
       subscription_status = $1,
       stripe_subscription_id = COALESCE($2, stripe_subscription_id),
       stripe_customer_id = COALESCE($3, stripe_customer_id),
       current_period_end = COALESCE(to_timestamp($4), current_period_end)
     WHERE id = $5`,
    [status, subscriptionId || null, customerId || null, periodEnd || null, store.id]
  );
  await setCachedSubscription(`store:${store.id}`, status);
  await syncOrgFromStores(store.organization_id);
}

export async function activateDemoStore(store, user) {
  const demoId = `demo_store_${store.id}_${Date.now()}`;
  await setStoreSubscription(store, {
    status: "active",
    subscriptionId: demoId,
    periodEnd: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
  });
  await query(
    `INSERT INTO org_subscriptions (organization_id, stripe_subscription_id, product, price, status, billing_cycle_end, store_count)
     VALUES ($1, $2, 'Invoice OCR', 'price_invoice_ocr_demo', 'active', NOW() + INTERVAL '30 days', 1)
     ON CONFLICT (stripe_subscription_id) DO UPDATE SET status = 'active'`,
    [store.organization_id, demoId]
  );
  if (user?.id) {
    await query("UPDATE users SET subscription_status = 'active' WHERE id = $1", [user.id]);
  }
}

export async function activateDemoOrganization(org, user) {
  const first = (
    await query("SELECT * FROM stores WHERE organization_id = $1 AND active ORDER BY id LIMIT 1", [org.id])
  ).rows[0];
  if (first) {
    await activateDemoStore(first, user);
    return;
  }
  await query(
    `INSERT INTO org_subscriptions (organization_id, stripe_subscription_id, product, price, status, billing_cycle_end, store_count)
     VALUES ($1, $2, 'Invoice OCR', 'price_invoice_ocr_demo', 'active', NOW() + INTERVAL '30 days', 1)`,
    [org.id, `demo_org_${org.id}_${Date.now()}`]
  );
  await query("UPDATE organizations SET subscription_status = 'active' WHERE id = $1", [org.id]);
  if (user?.id) await query("UPDATE users SET subscription_status = 'active' WHERE id = $1", [user.id]);
  await setCachedSubscription(`org:${org.id}`, "active");
}

async function ensureBillingCustomer({ store, org, user }) {
  const stripe = getStripe();
  let customerId = store.stripe_customer_id || org.stripe_customer_id;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      name: store.name || org.name,
      metadata: {
        app: "invoice_ocr",
        org_id: String(org.id),
        store_id: String(store.id),
        user_id: String(user.id),
      },
    });
    customerId = customer.id;
    await query("UPDATE organizations SET stripe_customer_id = $1 WHERE id = $2 AND stripe_customer_id IS NULL", [
      customerId,
      org.id,
    ]);
  }
  await query("UPDATE stores SET stripe_customer_id = $1 WHERE id = $2", [customerId, store.id]);
  return customerId;
}

export async function createStoreSubscription({ store, org, user }) {
  if (store.subscription_status === "active") {
    return { already_active: true, demo: false, clientSecret: null };
  }

  const ids = await ensureInvoiceOcrProduct();
  if (ids.demo) return { demo: true, clientSecret: null };

  const stripe = getStripe();
  const customerId = await ensureBillingCustomer({ store, org, user });

  if (store.stripe_subscription_id && !String(store.stripe_subscription_id).startsWith("demo_")) {
    try {
      const existing = await stripe.subscriptions.retrieve(store.stripe_subscription_id, {
        expand: ["latest_invoice.confirmation_secret", "latest_invoice.payment_intent"],
      });
      if (existing.status === "active") {
        await setStoreSubscription(store, {
          status: "active",
          subscriptionId: existing.id,
          customerId,
          periodEnd: existing.current_period_end,
        });
        return { already_active: true, demo: false, subscriptionId: existing.id, clientSecret: null };
      }
      if (["incomplete", "past_due"].includes(existing.status)) {
        const clientSecret = await resolveClientSecret(existing);
        if (!clientSecret) {
          throw new Error("Stripe did not return a Payment Element secret. Card checkout cannot start.");
        }
        return {
          demo: false,
          subscriptionId: existing.id,
          clientSecret,
          productId: ids.productId,
          priceId: ids.priceId,
        };
      }
    } catch {
      /* create a fresh subscription */
    }
  }

  const subscription = await stripe.subscriptions.create({
    customer: customerId,
    items: [{ price: ids.priceId }],
    payment_behavior: "default_incomplete",
    payment_settings: {
      save_default_payment_method: "on_subscription",
      payment_method_types: ["card"],
    },
    expand: ["latest_invoice.confirmation_secret", "latest_invoice.payment_intent"],
    metadata: {
      app: "invoice_ocr",
      store_id: String(store.id),
      org_id: String(org.id),
      user_id: String(user.id),
      product_id: ids.productId,
    },
  });
  await setStoreSubscription(store, {
    status: subscription.status === "active" ? "active" : "incomplete",
    subscriptionId: subscription.id,
    customerId,
    periodEnd: subscription.current_period_end,
  });
  await query(
    `INSERT INTO org_subscriptions (organization_id, stripe_subscription_id, product, price, status, billing_cycle_end, store_count)
     VALUES ($1,$2,'Invoice OCR',$3,$4,to_timestamp($5),1)
     ON CONFLICT (stripe_subscription_id) DO UPDATE SET status = EXCLUDED.status`,
    [org.id, subscription.id, ids.priceId, subscription.status, subscription.current_period_end || null]
  );
  const clientSecret = await resolveClientSecret(subscription);
  if (!clientSecret) {
    throw new Error("Stripe did not return a Payment Element secret. Card checkout cannot start.");
  }
  return {
    demo: false,
    subscriptionId: subscription.id,
    clientSecret,
    productId: ids.productId,
    priceId: ids.priceId,
  };
}

export async function createOrgSubscription({ org, user }) {
  const first = (
    await query("SELECT * FROM stores WHERE organization_id = $1 AND active ORDER BY id LIMIT 1", [org.id])
  ).rows[0];
  if (!first) return { demo: true, clientSecret: null, error: "Create a store before subscribing." };
  return createStoreSubscription({ store: first, org, user });
}

export async function billingPortalUrl(org, store = null) {
  const stripe = getStripe();
  const customerId = store?.stripe_customer_id || org.stripe_customer_id;
  if (!stripe || !customerId) return null;
  const returnPath = store ? `/stores/${store.id}/billing` : "/app/settings";
  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${publicFrontendOrigin()}${returnPath}`,
  });
  return session.url;
}

export async function listStripeInvoicesForStore(store, org) {
  const stripe = getStripe();
  const customerId = store.stripe_customer_id || org.stripe_customer_id;
  if (!stripe || !customerId || !store.stripe_subscription_id || String(store.stripe_subscription_id).startsWith("demo_")) {
    return [];
  }
  try {
    const invoices = await stripe.invoices.list({
      customer: customerId,
      subscription: store.stripe_subscription_id,
      limit: 12,
    });
    return invoices.data.map((invoice) => ({
      id: invoice.id,
      number: invoice.number,
      status: invoice.status,
      amount_paid: invoice.amount_paid,
      amount_due: invoice.amount_due,
      currency: invoice.currency,
      created: invoice.created,
      hosted_invoice_url: invoice.hosted_invoice_url,
      invoice_pdf: invoice.invoice_pdf,
    }));
  } catch {
    return [];
  }
}

export async function activateDemoSubscription(user) {
  await query(
    `INSERT INTO subscriptions (user_id, stripe_subscription_id, stripe_price_id, stripe_product_id, status, current_period_end)
     VALUES ($1, $2, $3, $4, 'active', NOW() + INTERVAL '30 days')`,
    [user.id, `demo_sub_${user.id}_${Date.now()}`, "price_invoice_ocr_demo", "prod_invoice_ocr_demo"]
  );
  await query("UPDATE users SET subscription_status = 'active' WHERE id = $1", [user.id]);
  await setCachedSubscription(user.id, "active");
  await trackEvent("subscription_created", {
    userId: user.id,
    storeName: user.store_name,
    properties: { source: "demo" },
  });
}

async function setUserStatus(userId, status) {
  await query("UPDATE users SET subscription_status = $1 WHERE id = $2", [status, userId]);
  await setCachedSubscription(userId, status);
}

async function resolveStoreFromStripeObject(object) {
  const metadataStoreId = Number(object.metadata?.store_id);
  if (Number.isFinite(metadataStoreId) && metadataStoreId > 0) {
    const { rows } = await query("SELECT * FROM stores WHERE id = $1", [metadataStoreId]);
    if (rows[0]) return rows[0];
  }

  const subscriptionId =
    object.object === "subscription"
      ? object.id
      : typeof object.subscription === "string"
        ? object.subscription
        : object.subscription?.id;
  if (subscriptionId) {
    const { rows } = await query("SELECT * FROM stores WHERE stripe_subscription_id = $1", [subscriptionId]);
    if (rows[0]) return rows[0];
  }

  if (object.customer) {
    const { rows } = await query(
      `SELECT * FROM stores WHERE stripe_customer_id = $1 ORDER BY id DESC LIMIT 1`,
      [object.customer]
    );
    if (rows[0]) return rows[0];
  }
  return null;
}

function stripeStatusToStore(status) {
  if (status === "active" || status === "trialing") return "active";
  if (status === "past_due" || status === "unpaid") return "past_due";
  if (status === "canceled" || status === "incomplete_expired") return "canceled";
  if (status === "incomplete") return "incomplete";
  return status || "none";
}

export async function handleStripeWebhook(event) {
  const object = event.data?.object || {};
  const metadataUserId = Number(object.metadata?.user_id || object.metadata?.userId);
  let userId = Number.isFinite(metadataUserId) && metadataUserId > 0 ? metadataUserId : null;

  if (!userId && object.customer) {
    const { rows } = await query("SELECT id FROM users WHERE stripe_customer_id = $1", [object.customer]);
    userId = rows[0]?.id || null;
  }

  const metadataOrgId = Number(object.metadata?.org_id);
  let orgId = Number.isFinite(metadataOrgId) && metadataOrgId > 0 ? metadataOrgId : null;
  if (!orgId && object.customer) {
    const orgRow = await query("SELECT id FROM organizations WHERE stripe_customer_id = $1", [object.customer]);
    orgId = orgRow.rows[0]?.id || null;
  }

  const store = await resolveStoreFromStripeObject(object);
  if (store && !orgId) orgId = store.organization_id;

  async function applyStoreStatus(status, extras = {}) {
    if (!store) return;
    const rawSub = extras.subscriptionId || (object.object === "subscription" ? object.id : object.subscription);
    const subscriptionId = typeof rawSub === "string" ? rawSub : rawSub?.id || null;
    await setStoreSubscription(store, {
      status,
      subscriptionId,
      customerId: typeof object.customer === "string" ? object.customer : object.customer?.id,
      periodEnd: extras.periodEnd || object.current_period_end,
    });
    if (object.id && object.object === "subscription") {
      await query(
        `UPDATE org_subscriptions SET status = $1 WHERE stripe_subscription_id = $2`,
        [status, object.id]
      );
    }
  }

  if (event.type === "invoice.paid" || event.type === "invoice.payment_succeeded") {
    await applyStoreStatus("active", {
      subscriptionId: typeof object.subscription === "string" ? object.subscription : object.subscription?.id,
    });
    if (userId) await setUserStatus(userId, "active");
    return { handled: Boolean(store), userId, orgId, storeId: store?.id, status: "active" };
  }

  if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    const status = event.type === "customer.subscription.deleted" ? "canceled" : stripeStatusToStore(object.status);
    await applyStoreStatus(status, { subscriptionId: object.id, periodEnd: object.current_period_end });
    if (userId && status === "canceled") await setUserStatus(userId, "canceled");
    if (userId && status === "active") await setUserStatus(userId, "active");
    if (userId && status === "past_due") await setUserStatus(userId, "past_due");
    if (status === "canceled" && userId) {
      const { rows } = await query("SELECT store_name FROM users WHERE id = $1", [userId]);
      await trackEvent("subscription_canceled", {
        userId,
        storeName: rows[0]?.store_name || store?.name,
        properties: { source: "stripe", store_id: store?.id },
      });
    }
    return { handled: Boolean(store), userId, orgId, storeId: store?.id, status };
  }

  if (event.type === "payment_intent.succeeded") {
    await applyStoreStatus("active");
    if (userId) {
      await setUserStatus(userId, "active");
      await query(
        `UPDATE subscriptions SET status = 'active', updated_at = NOW()
         WHERE user_id = $1 AND status <> 'canceled'`,
        [userId]
      );
      const { rows } = await query("SELECT store_name FROM users WHERE id = $1", [userId]);
      await trackEvent("subscription_created", {
        userId,
        storeName: rows[0]?.store_name || store?.name,
        properties: { source: "stripe", event: event.type, store_id: store?.id },
      });
    }
    return { handled: true, userId, orgId, storeId: store?.id, status: "active" };
  }

  if (event.type === "payment_intent.payment_failed") {
    await applyStoreStatus("past_due");
    if (userId) {
      await setUserStatus(userId, "past_due");
      await query(
        `UPDATE subscriptions SET status = 'past_due', updated_at = NOW()
         WHERE user_id = $1 AND status <> 'canceled'`,
        [userId]
      );
    }
    return { handled: true, userId, storeId: store?.id, status: "past_due" };
  }

  return { handled: false };
}
