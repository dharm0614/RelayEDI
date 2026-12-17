import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import bcrypt from "bcryptjs";
import { pool, query } from "../lib/db.js";
import { can } from "../middleware/permissions.js";
import { checkStoreAccess, checkOrgAccess, signToken } from "../middleware/auth.js";
import { requireRole, checkRole } from "../middleware/permissions.js";
import { verifyAccessToken } from "../utils/jwt.js";
import {
  calculateMonthlyBill,
  hashInviteToken,
  isOrgAdmin,
  listAccessibleStores,
  userCanAccessStore,
} from "../services/accessControl.js";
import { sessionPayload } from "../routes/auth.js";
import { MONTHLY_PRICE_CENTS } from "../lib/config.js";

process.env.JWT_SECRET ||= "invoice-ocr-test-secret-key";

const dbEnabled = Boolean(process.env.DATABASE_URL);

function dbTest(name, fn) {
  test(name, { skip: !dbEnabled }, fn);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function applyStoreRolesMigration() {
  const sql = fs.readFileSync(path.join(__dirname, "../db/migrations/023_store_roles.sql"), "utf8");
  await query(sql);
}

async function seedDistributor(label) {
  const slug = `ms-${label}-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const password_hash = await bcrypt.hash("Password1!", 10);
  const owner = (
    await query(
      `INSERT INTO users (email, password_hash, store_name, name, email_verified, verified)
       VALUES ($1,$2,$3,$4, TRUE, TRUE) RETURNING *`,
      [`owner-${slug}@example.com`, password_hash, `${label} HQ`, `${label} Owner`]
    )
  ).rows[0];
  const org = (
    await query("INSERT INTO organizations (name, slug) VALUES ($1,$2) RETURNING *", [`${label} Dist`, slug])
  ).rows[0];
  await query("INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1,$2,'owner')", [
    org.id,
    owner.id,
  ]);
  const store1 = (
    await query("INSERT INTO stores (organization_id, name, address) VALUES ($1,$2,$3) RETURNING *", [
      org.id,
      "Store 1",
      "Downtown",
    ])
  ).rows[0];
  const store2 = (
    await query("INSERT INTO stores (organization_id, name, address) VALUES ($1,$2,$3) RETURNING *", [
      org.id,
      "Store 2",
      "Uptown",
    ])
  ).rows[0];
  return { owner, org, store1, store2, password_hash };
}

async function seedManager({ org, store, email, role = "store_manager" }) {
  const password_hash = await bcrypt.hash("Password1!", 10);
  const user = (
    await query(
      `INSERT INTO users (email, password_hash, store_name, name, email_verified, verified)
       VALUES ($1,$2,$3,$4, TRUE, TRUE) RETURNING *`,
      [email, password_hash, store.name, "Manager"]
    )
  ).rows[0];
  await query("INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1,$2,$3)", [
    org.id,
    user.id,
    role,
  ]);
  await query("INSERT INTO store_members (store_id, user_id, role) VALUES ($1,$2,$3)", [store.id, user.id, role]);
  return user;
}

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function runMiddleware(fn, req) {
  return new Promise((resolve, reject) => {
    const res = mockRes();
    fn(req, res, (err) => {
      if (err) reject(err);
      else resolve({ req, res });
    });
  });
}

dbTest("store roles migration tables exist", async () => {
  await applyStoreRolesMigration();
  const tables = (
    await query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = ANY($1)`,
      [["store_members", "store_invites"]]
    )
  ).rows.map((r) => r.table_name);
  assert.ok(tables.includes("store_members"));
  assert.ok(tables.includes("store_invites"));
});

test("RBAC: store managers cannot bill, add stores, or invite", () => {
  assert.equal(can("store_manager", "invoices.write"), true);
  assert.equal(can("store_manager", "stores.read"), true);
  assert.equal(can("store_manager", "stores.write"), false);
  assert.equal(can("store_manager", "billing.read"), false);
  assert.equal(can("store_manager", "members.invite"), false);
  assert.equal(can("accountant", "invoices.write"), false);
  assert.equal(can("accountant", "invoices.read"), true);
  assert.equal(isOrgAdmin("owner"), true);
  assert.equal(isOrgAdmin("store_manager"), false);
});

dbTest("store manager only sees assigned store invoices and stores", async () => {
  await applyStoreRolesMigration();
  const dist = await seedDistributor("iso");
  const manager = await seedManager({
    org: dist.org,
    store: dist.store1,
    email: `mgr-${dist.org.slug}@example.com`,
  });
  await query(
    `INSERT INTO invoices (store_id, supplier, invoice_number, items, total_amount)
     VALUES ($1,'A','A-1','[]'::jsonb,10), ($2,'B','B-1','[]'::jsonb,20)`,
    [dist.store1.id, dist.store2.id]
  );

  const ownerStores = await listAccessibleStores(dist.owner.id, dist.org.id, "owner");
  const mgrStores = await listAccessibleStores(manager.id, dist.org.id, "store_manager");
  assert.equal(ownerStores.length, 2);
  assert.equal(mgrStores.length, 1);
  assert.equal(mgrStores[0].id, dist.store1.id);

  const allowed = await userCanAccessStore({
    userId: manager.id,
    storeId: dist.store1.id,
    authType: "jwt",
  });
  const denied = await userCanAccessStore({
    userId: manager.id,
    storeId: dist.store2.id,
    authType: "jwt",
  });
  assert.equal(allowed.ok, true);
  assert.equal(denied.ok, false);

  await query("DELETE FROM organizations WHERE id = $1", [dist.org.id]);
  await query("DELETE FROM users WHERE id = ANY($1::int[])", [[dist.owner.id, manager.id]]);
});

dbTest("checkStoreAccess and checkOrgAccess middleware isolate stores", async () => {
  await applyStoreRolesMigration();
  const dist = await seedDistributor("mw");
  const manager = await seedManager({
    org: dist.org,
    store: dist.store1,
    email: `mw-${dist.org.slug}@example.com`,
  });
  const membership = (
    await query("SELECT * FROM organization_members WHERE user_id = $1", [manager.id])
  ).rows[0];

  const okReq = {
    params: { storeId: String(dist.store1.id), orgId: String(dist.org.id) },
    user: manager,
    membership,
    authType: "jwt",
  };
  await runMiddleware(checkStoreAccess, okReq);
  assert.equal(okReq.store.id, dist.store1.id);

  const badReq = {
    params: { storeId: String(dist.store2.id) },
    user: manager,
    membership,
    authType: "jwt",
  };
  await assert.rejects(() => runMiddleware(checkStoreAccess, badReq), /do not have access/);

  const orgReq = {
    params: { orgId: String(dist.org.id) },
    user: manager,
    authType: "jwt",
  };
  await runMiddleware(checkOrgAccess, orgReq);
  assert.equal(orgReq.org.id, dist.org.id);

  const other = await seedDistributor("other");
  const foreign = {
    params: { orgId: String(other.org.id) },
    user: manager,
    authType: "jwt",
  };
  await assert.rejects(() => runMiddleware(checkOrgAccess, foreign), /not a member/);

  await query("DELETE FROM organizations WHERE id = ANY($1::int[])", [[dist.org.id, other.org.id]]);
  await query("DELETE FROM users WHERE id = ANY($1::int[])", [[dist.owner.id, manager.id, other.owner.id]]);
});

test("checkRole blocks store managers from billing/admin actions", async () => {
  const forbid = checkRole("org_admin");
  await assert.rejects(
    () =>
      runMiddleware(forbid, {
        membership: { role: "store_manager" },
      }),
    /higher organization role/
  );
  await runMiddleware(forbid, { membership: { role: "owner" } });
  await runMiddleware(requireRole("owner", "admin"), { membership: { role: "admin" } });
});

test("JWT includes org_id and store_id for managers", async () => {
  const token = signToken(
    { id: 11, email: "mgr@store.test" },
    { id: 4 },
    "store_manager",
    { id: 22 }
  );
  const payload = verifyAccessToken(token);
  assert.equal(payload.org_id, 4);
  assert.equal(payload.store_id, 22);
  assert.equal(payload.role, "store_manager");
});

dbTest("sign-in: one store goes direct, two stores need picker", async () => {
  await applyStoreRolesMigration();
  const dist = await seedDistributor("login");
  const one = await seedManager({
    org: dist.org,
    store: dist.store1,
    email: `one-${dist.org.slug}@example.com`,
  });
  const two = (
    await query(
      `INSERT INTO users (email, password_hash, store_name, name, email_verified, verified)
       VALUES ($1,$2,'Multi','Sam', TRUE, TRUE) RETURNING *`,
      [`two-${dist.org.slug}@example.com`, await bcrypt.hash("Password1!", 10)]
    )
  ).rows[0];
  await query("INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1,$2,'store_manager')", [
    dist.org.id,
    two.id,
  ]);
  await query("INSERT INTO store_members (store_id, user_id, role) VALUES ($1,$2,'store_manager'), ($3,$2,'store_manager')", [
    dist.store1.id,
    two.id,
    dist.store2.id,
  ]);

  const single = await sessionPayload(one, dist.org, "store_manager", { includeRefresh: false });
  assert.equal(single.needs_store_picker, false);
  assert.equal(single.store_id, dist.store1.id);
  assert.equal(single.stores.length, 1);
  assert.equal(single.account_type, "store_manager");

  const multi = await sessionPayload(two, dist.org, "store_manager", { includeRefresh: false });
  assert.equal(multi.needs_store_picker, true);
  assert.equal(multi.store_id, null);
  assert.equal(multi.stores.length, 2);

  const admin = await sessionPayload(dist.owner, dist.org, "owner", { includeRefresh: false });
  assert.equal(admin.account_type, "distributor");
  assert.equal(admin.needs_store_picker, false);
  assert.equal(admin.stores.length, 2);
  assert.equal(admin.store_id, null);

  await query("DELETE FROM organizations WHERE id = $1", [dist.org.id]);
  await query("DELETE FROM users WHERE id = ANY($1::int[])", [[dist.owner.id, one.id, two.id]]);
});

dbTest("invite tokens expire after 7 days and hash for lookup", async () => {
  await applyStoreRolesMigration();
  const dist = await seedDistributor("inv");
  const raw = "invite-token-example";
  const invite = (
    await query(
      `INSERT INTO store_invites (organization_id, store_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1,$2,$3,'store_manager',$4,$5, NOW() + INTERVAL '7 days') RETURNING *`,
      [dist.org.id, dist.store1.id, `join-${dist.org.slug}@example.com`, hashInviteToken(raw), dist.owner.id]
    )
  ).rows[0];
  const found = (
    await query("SELECT * FROM store_invites WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > NOW()", [
      hashInviteToken(raw),
    ])
  ).rows[0];
  assert.equal(found.id, invite.id);
  const ttlHours = (new Date(invite.expires_at) - new Date(invite.created_at)) / 36e5;
  assert.ok(ttlHours >= 6.9 * 24 && ttlHours <= 7.1 * 24);

  await query("UPDATE store_invites SET expires_at = NOW() - INTERVAL '1 hour' WHERE id = $1", [invite.id]);
  const expired = (
    await query("SELECT * FROM store_invites WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > NOW()", [
      hashInviteToken(raw),
    ])
  ).rows[0];
  assert.equal(expired, undefined);

  await query("DELETE FROM organizations WHERE id = $1", [dist.org.id]);
  await query("DELETE FROM users WHERE id = $1", [dist.owner.id]);
});

dbTest("monthly bill is $100 per active store", async () => {
  await applyStoreRolesMigration();
  const dist = await seedDistributor("bill");
  const first = await calculateMonthlyBill(dist.org.id);
  assert.equal(first.monthly_price_cents, MONTHLY_PRICE_CENTS);
  assert.equal(first.store_count, 2);
  assert.equal(first.monthly_bill_cents, 20000);
  assert.match(first.message, /2 stores = \$200\/mo/);

  await query("UPDATE stores SET active = FALSE WHERE id = $1", [dist.store2.id]);
  const after = await calculateMonthlyBill(dist.org.id);
  assert.equal(after.store_count, 1);
  assert.equal(after.monthly_bill_cents, 10000);
  assert.match(after.message, /1 store = \$100\/mo/);

  await query("DELETE FROM organizations WHERE id = $1", [dist.org.id]);
  await query("DELETE FROM users WHERE id = $1", [dist.owner.id]);
});

test.after(async () => {
  await pool.end();
});
