/**
 * Comp accounts: product-owner logins that get full access without paying.
 *
 * Access is gated by organizations.subscription_status and
 * stores.subscription_status = 'active' (see middleware/auth.js). These rows
 * are marked active directly instead of going through Stripe.
 *
 * This seed is idempotent and runs on every deploy via migrate.js.
 */
import { pool, query } from "../lib/db.js";
import { setCachedSubscription } from "../services/cacheService.js";

const COMP_ACCOUNTS = [
  {
    email: "owner@example.com",
    password_hash: "example-password-hash",
    name: "Example Owner",
    org_name: "Example Mart",
    org_slug: "example-mart",
    store_name: "Example Mart",
    store_address: "100 Example Street",
  },
  {
    email: "buyer@example.com",
    password_hash: "example-password-hash",
    name: "Example Owner",
    org_name: "Example Mart",
    org_slug: "example-mart",
    store_name: "Example Mart",
    store_address: "100 Example Street",
  },
];

const FORMER_COMP_EMAILS = [];
const FORMER_ORG_SLUGS = [];
const DELETE_JOB = "delete_former_comp_accounts_v3";

async function ensureStore(orgId, acct) {
  const stores = (await query(`SELECT id, name FROM stores WHERE organization_id = $1 ORDER BY id`, [orgId])).rows;
  const match =
    stores.find((row) => String(row.name || "").toLowerCase() === acct.store_name.toLowerCase()) ||
    (stores.length === 1 ? stores[0] : null);
  if (match) {
    await query(
      `UPDATE stores
       SET name = $2, address = $3, subscription_status = 'active', active = true
       WHERE id = $1`,
      [match.id, acct.store_name, acct.store_address]
    );
    return;
  }
  await query(
    `INSERT INTO stores (organization_id, name, address, pos_system, active, subscription_status)
     VALUES ($1,$2,$3,'modisoft',true,'active')`,
    [orgId, acct.store_name, acct.store_address]
  );
}

export async function seedCompAccounts() {
  const deleted = await deleteFormerCompAccounts();
  const granted = [];
  for (const acct of COMP_ACCOUNTS) {
    const user = (
      await query(
        `INSERT INTO users (email, password_hash, store_name, name, email_verified, verified, subscription_status)
         VALUES ($1,$2,$3,$4,true,true,'active')
         ON CONFLICT (email) DO UPDATE SET
           password_hash = EXCLUDED.password_hash,
           email_verified = true,
           verified = true,
           subscription_status = 'active'
         RETURNING id`,
        [acct.email, acct.password_hash, acct.store_name, acct.name]
      )
    ).rows[0];

    let org = (await query(`SELECT id FROM organizations WHERE slug = $1`, [acct.org_slug])).rows[0];
    if (!org) {
      org = (
        await query(
          `INSERT INTO organizations (name, slug, subscription_status, tier)
           VALUES ($1,$2,'active','enterprise') RETURNING id`,
          [acct.org_name, acct.org_slug]
        )
      ).rows[0];
    }
    await query(
      `INSERT INTO organization_members (organization_id, user_id, role)
       VALUES ($1,$2,'owner')
       ON CONFLICT (organization_id, user_id) DO UPDATE SET role = 'owner'`,
      [org.id, user.id]
    );

    const orgIds = [org.id];
    await query(
      `UPDATE organizations SET name = $2, subscription_status = 'active', tier = 'enterprise' WHERE id = $1`,
      [org.id, acct.org_name]
    );
    await query(
      `UPDATE stores SET subscription_status = 'active', active = true WHERE organization_id = ANY($1::int[])`,
      [orgIds]
    );
    await ensureStore(org.id, acct);

    const stores = (await query(`SELECT id FROM stores WHERE organization_id = ANY($1::int[])`, [orgIds])).rows;
    await setCachedSubscription(`org:${orgIds[0]}`, "active").catch(() => {});
    await setCachedSubscription(user.id, "active").catch(() => {});
    for (const store of stores) {
      await setCachedSubscription(`store:${store.id}`, "active").catch(() => {});
    }

    granted.push(acct.email);
  }

  return { granted, deleted: deleted.deleted };
}

export async function deleteFormerCompAccounts() {
  const already = (
    await query(`SELECT 1 FROM catalog_jobs WHERE name = $1`, [DELETE_JOB]).catch(() => ({ rows: [] }))
  ).rows[0];
  if (already) return { deleted: [], skipped: true };

  const db = await pool.connect();
  const deleted = [];
  try {
    await db.query("BEGIN");
    for (const email of FORMER_COMP_EMAILS) {
      const user = (await db.query(`SELECT id FROM users WHERE lower(email) = lower($1)`, [email])).rows[0];
      if (!user) continue;

      const orgs = (
        await db.query(
          `SELECT o.id
           FROM organizations o
           JOIN organization_members m ON m.organization_id = o.id
           WHERE m.user_id = $1
             AND m.role = 'owner'
             AND NOT EXISTS (
               SELECT 1 FROM organization_members m2
               WHERE m2.organization_id = o.id AND m2.user_id <> $1
             )`,
          [user.id]
        )
      ).rows;
      const orgIds = [...new Set([...orgs.map((row) => row.id)])];
      const storeIds = orgIds.length
        ? (await db.query(`SELECT id FROM stores WHERE organization_id = ANY($1::int[])`, [orgIds])).rows.map(
            (row) => row.id
          )
        : [];

      await nullBlockingFks(db, user.id, orgIds, storeIds);
      if (orgIds.length) {
        await db.query(`DELETE FROM organizations WHERE id = ANY($1::int[])`, [orgIds]);
      }
      await db.query(`DELETE FROM users WHERE id = $1`, [user.id]);
      deleted.push(email);
    }

    const leftoverOrgs = (await db.query(`SELECT id FROM organizations WHERE slug = ANY($1::text[])`, [FORMER_ORG_SLUGS]))
      .rows;
    if (leftoverOrgs.length) {
      const leftoverIds = leftoverOrgs.map((row) => row.id);
      const leftoverStores = (
        await db.query(`SELECT id FROM stores WHERE organization_id = ANY($1::int[])`, [leftoverIds])
      ).rows.map((row) => row.id);
      await nullBlockingFks(db, null, leftoverIds, leftoverStores);
      await db.query(`DELETE FROM organizations WHERE id = ANY($1::int[])`, [leftoverIds]);
    }

    await db.query(
      `INSERT INTO catalog_jobs (name, last_run_at, result)
       VALUES ($1, NOW(), $2::jsonb)
       ON CONFLICT (name) DO UPDATE SET last_run_at = NOW(), result = EXCLUDED.result`,
      [DELETE_JOB, JSON.stringify({ deleted })]
    );
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  } finally {
    db.release();
  }
  return { deleted };
}

async function nullBlockingFks(client, userId, orgIds, storeIds) {
  const ignoreMissing = async (sql, params) => {
    try {
      await client.query(sql, params);
    } catch (err) {
      if (err.code === "42P01" || err.code === "42703") return;
      throw err;
    }
  };

  if (userId) {
    await ignoreMissing(`UPDATE invoice_items SET corrected_by_user = NULL WHERE corrected_by_user = $1`, [userId]);
    await ignoreMissing(`UPDATE invoice_files SET created_by = NULL WHERE created_by = $1`, [userId]);
    await ignoreMissing(`UPDATE upc_corrections SET user_id = NULL WHERE user_id = $1`, [userId]);
    await ignoreMissing(`UPDATE analytics_events SET user_id = NULL WHERE user_id = $1`, [userId]);
  }
  if (storeIds.length) {
    await ignoreMissing(`UPDATE upc_submissions SET store_id = NULL WHERE store_id = ANY($1::int[])`, [storeIds]);
    await ignoreMissing(`UPDATE upc_corrections SET store_id = NULL WHERE store_id = ANY($1::int[])`, [storeIds]);
    await ignoreMissing(`UPDATE analytics_events SET store_id = NULL WHERE store_id = ANY($1::int[])`, [storeIds]);
  }
  if (orgIds.length) {
    await ignoreMissing(`UPDATE analytics_events SET organization_id = NULL WHERE organization_id = ANY($1::int[])`, [
      orgIds,
    ]);
  }
}
