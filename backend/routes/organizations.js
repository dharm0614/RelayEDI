import express from "express";
import bcrypt from "bcryptjs";
import { query } from "../lib/db.js";
import { requireAuth, loadOrg } from "../middleware/auth.js";
import { requirePermission, requireRole, requireOrgAdmin } from "../middleware/permissions.js";
import { audit } from "../middleware/audit.js";
import { AppError } from "../utils/errors.js";
import { randomToken, slugify } from "../utils/crypto.js";
import { sendVerificationEmail, sendInviteEmail } from "../services/emailService.js";
import {
  activateDemoOrganization,
  billingPortalUrl,
  createOrgSubscription,
  demoBillingAllowed,
} from "../services/stripeService.js";
import { TIERS } from "../utils/validators.js";
import { orgSummary } from "../services/auditAnalytics.js";
import { publicFrontendOrigin } from "../config/index.js";
import {
  calculateMonthlyBill,
  hashInviteToken,
  INVITE_ROLES,
  isOrgAdmin,
  listAccessibleStores,
} from "../services/accessControl.js";

export const orgRouter = express.Router();
orgRouter.use(requireAuth);

orgRouter.post("/orgs", async (req, res, next) => {
  try {
    const name = String(req.body.name || "").trim();
    if (!name) throw new AppError("name is required.");
    let slug = slugify(name);
    let n = 1;
    while ((await query("SELECT id FROM organizations WHERE slug = $1", [slug])).rows.length) {
      n += 1;
      slug = `${slugify(name)}-${n}`;
    }
    const org = (await query(`INSERT INTO organizations (name, slug) VALUES ($1,$2) RETURNING *`, [name, slug])).rows[0];
    await query(
      `INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1,$2,'owner')`,
      [org.id, req.user.id]
    );
    await query(`INSERT INTO stores (organization_id, name, pos_system) VALUES ($1,$2,'modisoft')`, [org.id, name]);
    res.status(201).json({ status: "ok", organization: org });
  } catch (err) {
    next(err);
  }
});

orgRouter.get("/orgs", async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT o.*, m.role
       FROM organization_members m
       JOIN organizations o ON o.id = m.organization_id
       WHERE m.user_id = $1
       ORDER BY o.created_at`,
      [req.user.id]
    );
    res.json({ status: "ok", organizations: rows });
  } catch (err) {
    next(err);
  }
});

orgRouter.get("/orgs/:orgId", loadOrg, requirePermission("org.read"), async (req, res) => {
  const stores = await listAccessibleStores(req.user?.id, req.org.id, req.membership.role);
  const usage = await orgSummary(req.org.id);
  const billing = isOrgAdmin(req.membership.role) ? await calculateMonthlyBill(req.org.id) : null;
  res.json({
    status: "ok",
    organization: req.org,
    role: req.membership.role,
    account_type: isOrgAdmin(req.membership.role) ? "distributor" : "store_manager",
    store_count: stores.filter((s) => s.active).length,
    stores,
    usage,
    billing,
    plan: { tier: req.org.tier, limits: TIERS[req.org.tier] },
  });
});

orgRouter.patch("/orgs/:orgId", loadOrg, requirePermission("org.update"), audit("org_updated"), async (req, res, next) => {
  try {
    const name = req.body.name || req.org.name;
    const tier = req.body.tier || req.org.tier;
    if (req.body.tier && req.membership.role !== "owner") throw new AppError("Only owners can change plan tier.", 403);
    const { rows } = await query("UPDATE organizations SET name = $1, tier = $2 WHERE id = $3 RETURNING *", [
      name,
      tier,
      req.org.id,
    ]);
    res.json({ status: "ok", organization: rows[0] });
  } catch (err) {
    next(err);
  }
});

orgRouter.get("/orgs/:orgId/members", loadOrg, requirePermission("members.read"), async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT m.id, m.role, m.created_at, u.id AS user_id, u.email, u.name, u.store_name,
              COALESCE((
                SELECT json_agg(json_build_object('id', s.id, 'name', s.name, 'role', sm.role) ORDER BY s.created_at)
                FROM store_members sm
                JOIN stores s ON s.id = sm.store_id
                WHERE sm.user_id = m.user_id AND s.organization_id = m.organization_id
              ), '[]'::json) AS stores
       FROM organization_members m JOIN users u ON u.id = m.user_id
       WHERE m.organization_id = $1 ORDER BY m.created_at`,
      [req.org.id]
    );
    res.json({ status: "ok", members: rows });
  } catch (err) {
    next(err);
  }
});

orgRouter.post("/orgs/:orgId/members", loadOrg, requirePermission("members.invite"), audit("member_invited"), async (req, res, next) => {
  try {
    const email = String(req.body.email || "").toLowerCase().trim();
    const requestedRole = String(req.body.role || "store_manager");
    const storeId = req.body.store_id ? Number(req.body.store_id) : null;
    if (storeId || requestedRole === "store_manager" || requestedRole === "accountant" || requestedRole === "rep") {
      const invite = await createStoreInvite({
        org: req.org,
        email,
        role:
          requestedRole === "admin"
            ? "admin"
            : requestedRole === "accountant"
              ? "accountant"
              : requestedRole === "rep"
                ? "rep"
                : "store_manager",
        storeId,
        invitedBy: req.user.id,
      });
      return res.status(201).json({ status: "ok", invite });
    }
    const role = req.body.role === "admin" ? "admin" : "user";
    let user = (await query("SELECT * FROM users WHERE email = $1", [email])).rows[0];
    if (!user) {
      const tempPassword = String(req.body.password || randomToken(12));
      if (tempPassword.length < 8) throw new AppError("Password must be at least 8 characters.");
      const password_hash = await bcrypt.hash(tempPassword, 12);
      const verifyToken = randomToken();
      user = (
        await query(
          `INSERT INTO users (email, password_hash, store_name, verification_token, verification_expires_at)
           VALUES ($1,$2,$3,$4, NOW() + INTERVAL '24 hours') RETURNING *`,
          [email, password_hash, req.org.name, verifyToken]
        )
      ).rows[0];
      try {
        await sendVerificationEmail({
          email,
          storeName: req.org.name,
          verifyUrl: `${publicFrontendOrigin()}/verify?token=${verifyToken}`,
        });
      } catch {
        /* invite still created */
      }
    }
    const member = (
      await query(
        `INSERT INTO organization_members (organization_id, user_id, role)
         VALUES ($1,$2,$3)
         ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role
         RETURNING *`,
        [req.org.id, user.id, role]
      )
    ).rows[0];
    res.status(201).json({ status: "ok", member: { ...member, email: user.email } });
  } catch (err) {
    next(err);
  }
});

async function createStoreInvite({ org, email, role, storeId, invitedBy }) {
  if (!email || !email.includes("@")) throw new AppError("A valid email is required.");
  const inviteRole = INVITE_ROLES.includes(role) ? role : "store_manager";
  let store = null;
  if (storeId) {
    store = (
      await query("SELECT * FROM stores WHERE id = $1 AND organization_id = $2", [storeId, org.id])
    ).rows[0];
    if (!store) throw new AppError("Store not found.", 404);
  } else if (inviteRole !== "admin") {
    throw new AppError("store_id is required when inviting a store manager.");
  }
  const rawToken = randomToken(24);
  const token_hash = hashInviteToken(rawToken);
  const invite = (
    await query(
      `INSERT INTO store_invites (organization_id, store_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6, NOW() + INTERVAL '7 days') RETURNING *`,
      [org.id, store?.id || null, email, inviteRole, token_hash, invitedBy]
    )
  ).rows[0];
  const url = `${publicFrontendOrigin()}/invite?token=${encodeURIComponent(rawToken)}`;
  let emailResult = { demo: true };
  try {
    emailResult = await sendInviteEmail({
      email,
      orgName: org.name,
      storeName: store?.name,
      inviteUrl: url,
      role: inviteRole,
    });
  } catch (err) {
    emailResult = { demo: true, error: err.message };
  }
  return {
    ...invite,
    organization_name: org.name,
    store_name: store?.name || null,
    invite_url: url,
    email_sent: !emailResult.demo,
    email_warning: emailResult.error,
  };
}

orgRouter.post("/orgs/:orgId/invites", loadOrg, requirePermission("members.invite"), audit("member_invited"), async (req, res, next) => {
  try {
    const email = String(req.body.email || "").toLowerCase().trim();
    const invite = await createStoreInvite({
      org: req.org,
      email,
      role: req.body.role || "store_manager",
      storeId: req.body.store_id,
      invitedBy: req.user.id,
    });
    res.status(201).json({ status: "ok", invite });
  } catch (err) {
    next(err);
  }
});

orgRouter.get("/orgs/:orgId/invites", loadOrg, requirePermission("members.read"), async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT i.id, i.email, i.role, i.store_id, i.expires_at, i.accepted_at, i.created_at, s.name AS store_name
       FROM store_invites i
       LEFT JOIN stores s ON s.id = i.store_id
       WHERE i.organization_id = $1
       ORDER BY i.created_at DESC
       LIMIT 100`,
      [req.org.id]
    );
    res.json({ status: "ok", invites: rows });
  } catch (err) {
    next(err);
  }
});

orgRouter.delete("/orgs/:orgId/invites/:inviteId", loadOrg, requireOrgAdmin, audit("invite_revoked"), async (req, res, next) => {
  try {
    await query("DELETE FROM store_invites WHERE id = $1 AND organization_id = $2 AND accepted_at IS NULL", [
      req.params.inviteId,
      req.org.id,
    ]);
    res.json({ status: "ok" });
  } catch (err) {
    next(err);
  }
});

orgRouter.patch("/orgs/:orgId/members/:userId", loadOrg, requireRole("owner", "admin"), audit("member_role_updated"), async (req, res, next) => {
  try {
    const role = req.body.role;
    if (!["owner", "admin", "user", "store_manager", "accountant", "rep"].includes(role)) throw new AppError("Invalid role.");
    const { rows } = await query(
      `UPDATE organization_members SET role = $1 WHERE organization_id = $2 AND user_id = $3 RETURNING *`,
      [role, req.org.id, req.params.userId]
    );
    res.json({ status: "ok", member: rows[0] });
  } catch (err) {
    next(err);
  }
});

orgRouter.delete("/orgs/:orgId/members/:userId", loadOrg, requireRole("owner", "admin"), audit("member_removed"), async (req, res, next) => {
  try {
    await query("DELETE FROM organization_members WHERE organization_id = $1 AND user_id = $2 AND role <> 'owner'", [
      req.org.id,
      req.params.userId,
    ]);
    res.json({ status: "ok" });
  } catch (err) {
    next(err);
  }
});

orgRouter.get("/orgs/:orgId/billing", loadOrg, requirePermission("billing.read"), async (req, res, next) => {
  try {
    const subs = (
      await query("SELECT * FROM org_subscriptions WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 5", [
        req.org.id,
      ])
    ).rows;
    const usage = await orgSummary(req.org.id);
    const storeRows = (
      await query(
        `SELECT id, name, active, subscription_status, stripe_subscription_id, current_period_end
         FROM stores WHERE organization_id = $1 ORDER BY created_at`,
        [req.org.id]
      )
    ).rows;
    const billing = await calculateMonthlyBill(req.org.id);
    const included = TIERS[req.org.tier]?.invoices ?? 100;
    const invoicesThisPeriod = usage.invoices_this_month || 0;
    const activeStores = storeRows.filter((s) => s.subscription_status === "active").length;
    res.json({
      status: "ok",
      organization: req.org,
      subscription_status: req.org.subscription_status,
      billing_model: "per_store",
      tier: req.org.tier,
      limits: TIERS[req.org.tier],
      subscriptions: subs,
      stores: storeRows,
      billing,
      usage: {
        ...usage,
        store_count: billing.store_count,
        active_store_subscriptions: activeStores,
        invoices_this_period: invoicesThisPeriod,
        included_invoices: included,
        overage_invoices: Math.max(0, invoicesThisPeriod - included),
        overage_rate: 0.5,
      },
      monthly_price_cents: billing.monthly_price_cents,
      monthly_bill_cents: billing.monthly_bill_cents,
      billing_message: billing.message,
      overage_per_invoice_cents: 50,
    });
  } catch (err) {
    next(err);
  }
});

orgRouter.post("/orgs/:orgId/billing/subscribe", loadOrg, requireRole("owner", "admin"), async (req, res, next) => {
  try {
    if (req.org.subscription_status === "active") return res.json({ status: "ok", already_active: true });
    const result = await createOrgSubscription({ org: req.org, user: req.user });
    res.json({ status: "ok", ...result });
  } catch (err) {
    next(err);
  }
});

orgRouter.post("/orgs/:orgId/billing/demo-activate", loadOrg, requireRole("owner", "admin"), audit("subscription_activated"), async (req, res, next) => {
  try {
    if (!demoBillingAllowed()) {
      throw new AppError("Live billing is on. Complete card checkout to activate this store.", 400);
    }
    if (req.org.subscription_status !== "active") {
      await activateDemoOrganization(req.org, req.user);
    }
    res.json({ status: "ok", message: "Relay activated", subscription_status: "active" });
  } catch (err) {
    next(err);
  }
});

orgRouter.post("/orgs/:orgId/billing/portal", loadOrg, requireRole("owner"), async (req, res, next) => {
  try {
    const url = await billingPortalUrl(req.org);
    res.json({ status: "ok", url });
  } catch (err) {
    next(err);
  }
});
