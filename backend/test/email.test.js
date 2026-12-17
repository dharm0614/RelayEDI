import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_FROM } from "../lib/brand.js";

test("EDI email fails clearly when Resend is not configured instead of pretending to queue", async () => {
  const prev = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  try {
    const { sendEdiExportEmail } = await import("../services/emailService.js");
    await assert.rejects(
      () =>
        sendEdiExportEmail({
          email: "buyer@store.test",
          storeName: "Main",
          invoice: { id: 1, invoice_number: "1000002", supplier_name: "PEPSI" },
          edi: "APEPSI 1000002\r\n",
          filename: "invoice-1000002.abc",
          fromUserEmail: "owner@store.test",
          fromUserName: "Alex",
        }),
      /not set up/i
    );
  } finally {
    if (prev == null) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prev;
  }
});

test("EDI mail is sent from Relay on relayedi.com and replies to the signed-in account", async () => {
  const { ediSenderFrom } = await import("../services/emailService.js");
  assert.equal(DEFAULT_FROM, "Relay <noreply@relayedi.com>");
  assert.equal(ediSenderFrom("owner@store.test", "Alex"), "Alex via Relay <noreply@relayedi.com>");
  assert.equal(ediSenderFrom("noreply@relayedi.com", "Alex"), "Alex <noreply@relayedi.com>");
  assert.match(ediSenderFrom("owner@store.test"), /noreply@relayedi.com/);
});
