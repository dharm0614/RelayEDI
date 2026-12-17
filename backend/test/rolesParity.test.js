import test from "node:test";
import assert from "node:assert/strict";
import { canReadInvoices, canScanCatalog, canWriteInvoices, postLoginPath } from "../../frontend/src/lib/roles.js";
import { can } from "../middleware/permissions.js";
import { buildSession } from "../../mobile/src/lib/session.js";
import {
  canReadInvoices as mobileCanReadInvoices,
  canScanCatalog as mobileCanScanCatalog,
  canWriteInvoices as mobileCanWriteInvoices,
} from "../../mobile/src/lib/roles.js";

test("accountant UI write flag matches invoices.write permission", () => {
  assert.equal(canWriteInvoices("accountant"), false);
  assert.equal(can("accountant", "invoices.write"), false);
  assert.equal(canWriteInvoices("store_manager"), true);
  assert.equal(can("store_manager", "invoices.write"), true);
  assert.equal(canWriteInvoices("owner"), true);
});

test("rep can scan packages but cannot see invoices or billing", () => {
  assert.equal(canScanCatalog("rep"), true);
  assert.equal(canReadInvoices("rep"), false);
  assert.equal(canWriteInvoices("rep"), false);
  assert.equal(can("rep", "catalog.scan"), true);
  assert.equal(can("rep", "invoices.read"), false);
  assert.equal(can("rep", "billing.read"), false);
  assert.equal(mobileCanScanCatalog("rep"), true);
  assert.equal(mobileCanReadInvoices("rep"), false);
  assert.equal(mobileCanWriteInvoices("rep"), false);
  assert.equal(canScanCatalog("accountant"), false);
  assert.equal(canReadInvoices("accountant"), true);
});

test("store managers land on their store after login", () => {
  assert.equal(
    postLoginPath({ role: "store_manager", store_id: 9, stores: [{ id: 9 }] }),
    "/app/stores/9"
  );
  assert.equal(postLoginPath({ role: "accountant", store_id: 3, stores: [{ id: 3 }] }), "/app/stores/3");
});

test("mobile session helper keeps the selected store id", () => {
  const session = buildSession(
    {
      token: "abc",
      role: "owner",
      user: { email: "a@b.c", name: "A" },
      organization: { id: 1, name: "HQ" },
      stores: [
        { id: 10, name: "A", organization_id: 1 },
        { id: 11, name: "B", organization_id: 1 },
      ],
    },
    { storeId: 11 }
  );
  assert.equal(session.store.id, 11);
  assert.equal(session.store.org_id, 1);
  assert.equal(session.user.full_name, "A");
});
