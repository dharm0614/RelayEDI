import test from "node:test";
import assert from "node:assert/strict";
import { resolveClientSecret } from "../services/stripeService.js";

test("resolveClientSecret uses invoice.confirmation_secret for Stripe API 2025+", async () => {
  const secret = await resolveClientSecret({
    latest_invoice: {
      confirmation_secret: { client_secret: "pi_test_secret_confirm" },
    },
  });
  assert.equal(secret, "pi_test_secret_confirm");
});

test("resolveClientSecret still reads legacy payment_intent.client_secret", async () => {
  const secret = await resolveClientSecret({
    latest_invoice: {
      payment_intent: { client_secret: "pi_test_secret_legacy" },
    },
  });
  assert.equal(secret, "pi_test_secret_legacy");
});
