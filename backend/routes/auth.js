import express from "express";
import bcrypt from "bcryptjs";
import { query } from "../lib/db.js";
import { asEmail, requireFields } from "../utils/validators.js";
import { slugify, randomToken } from "../utils/crypto.js";
import { signAccessToken, issueRefreshToken, rotateRefreshToken, revokeRefreshToken } from "../utils/jwt.js";
import { requireAuth } from "../middleware/auth.js";
import { sendVerificationEmail } from "../services/emailService.js";
import { AppError } from "../utils/errors.js";
import { writeAudit } from "../middleware/audit.js";
import { publicFrontendOrigin } from "../config/index.js";
import {
  accountType,
  calculateMonthlyBill,
  hashInviteToken,
  isOrgAdmin,
  isStoreScoped,
  listAccessibleStores,
  userCanAccessStore,
} from "../services/accessControl.js";

export const authRouter = express.Router();

function verificationUrl(token) {
  return `${publicFrontendOrigin()}/verify?token=${encodeURIComponent(token)}`;
}

function inviteUrl(token) {
  return `${publicFrontendOrigin()}/invite?token=${encodeURIComponent(token)}`;
}

function publicInvite(invite, extras = {}) {
  return {
    id: invite.id,
    email: invite.email,
    role: invite.role,
    organization_id: invite.organization_id,
    store_id: invite.store_id,
    expires_at: invite.expires_at,
    accepted_at: invite.accepted_at,
    created_at: invite.created_at,
    ...extras,
  };
}

export async function sessionPayload(user, org, role, { storeId, refreshToken, includeRefresh = true } = {}) {
  const stores = org ? await listAccessibleStores(user.id, org.id, role) : [];
  const requested = storeId ? stores.find((s) => Number(s.id) === Number(storeId)) : null;
  const selectedStore = requested || (isStoreScoped(role) && stores.length === 1 ? stores[0] : null);
  const jwtStoreId = isOrgAdmin(role) ? null : selectedStore?.id || null;
  const access_token = signAccessToken({ user, org, role, storeId: jwtStoreId });
  const refresh_token = includeRefresh ? refreshToken || (await issueRefreshToken(user.id)) : undefined;
  const orgs = (
    await query(
      `SELECT o.*, m.role
       FROM organization_members m
       JOIN organizations o ON o.id = m.organization_id
       WHERE m.user_id = $1
       ORDER BY m.created_at`,
      [user.id]
    )
  ).rows;
  const billing = org && isOrgAdmin(role) ? await calculateMonthlyBill(org.id) : null;
  const needs_store_picker = isStoreScoped(role) && stores.length > 1 && !selectedStore;
  return {
    status: "ok",
    token: access_token,
    access_token,
    refresh_token,
    user: {
      id: user.id,
      email: user.email,
      verified: user.email_verified || user.verified,
      email_verified: user.email_verified || user.verified,
      name: user.name || user.store_name,
    },
    organization: org,
    role,
    account_type: accountType(role),
    store_id: jwtStoreId,
    needs_store_picker,
    organizations: orgs,
    stores,
    billing,
  };
}

authRouter.post("/register", async (req, res, next) => {
  try {
    requireFields(req.body, ["email", "password", "organization_name"]);
    const email = asEmail(req.body.email);
    const password = String(req.body.password);
    const orgName = String(req.body.organization_name).trim();
    const storeName = String(req.body.store_name || orgName).trim();
    const address = String(req.body.address || req.body.location || "").trim() || null;
    const phone = String(req.body.phone || req.body.contact || "").trim() || null;
    const name = String(req.body.name || orgName).trim();
    if (password.length < 8) throw new AppError("Password must be at least 8 characters.");

    const password_hash = await bcrypt.hash(password, 12);
    const verifyToken = randomToken();
    const user = (
      await query(
        `INSERT INTO users (email, password_hash, store_name, name, verification_token, verification_expires_at)
         VALUES ($1,$2,$3,$4,$5, NOW() + INTERVAL '24 hours') RETURNING *`,
        [email, password_hash, storeName, name, verifyToken]
      )
    ).rows[0];

    let slug = slugify(orgName);
    let n = 1;
    while ((await query("SELECT id FROM organizations WHERE slug = $1", [slug])).rows.length) {
      n += 1;
      slug = `${slugify(orgName)}-${n}`;
    }
    const org = (
      await query(`INSERT INTO organizations (name, slug) VALUES ($1,$2) RETURNING *`, [orgName, slug])
    ).rows[0];
    await query(
      `INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1,$2,'owner')`,
      [org.id, user.id]
    );
    const store = (
      await query(
        `INSERT INTO stores (organization_id, name, address, phone, pos_system) VALUES ($1,$2,$3,$4,'modisoft') RETURNING *`,
        [org.id, storeName, address, phone]
      )
    ).rows[0];

    let emailResult = { demo: true };
    try {
      emailResult = await sendVerificationEmail({
        email,
        storeName: orgName,
        verifyUrl: verificationUrl(verifyToken),
      });
    } catch (err) {
      emailResult = { demo: true, error: err.message };
    }

    await writeAudit({
      orgId: org.id,
      userId: user.id,
      action: "org_registered",
      resourceId: org.id,
    });

    const billing = await calculateMonthlyBill(org.id);
    res.status(201).json({
      status: "ok",
      user: { id: user.id, email: user.email, verified: false, name },
      organization: org,
      store,
      billing,
      verification_email_sent: !emailResult.demo,
      email_warning: emailResult.error,
    });
  } catch (err) {
    if (err.code === "23505") return next(new AppError("That email already has a Relay account.", 409));
    next(err);
  }
});

authRouter.post("/login", async (req, res, next) => {
  try {
    const email = asEmail(req.body.email);
    const { rows } = await query("SELECT * FROM users WHERE email = $1", [email]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(String(req.body.password || ""), user.password_hash))) {
      throw new AppError("Email or password is incorrect.", 401);
    }
    if (!user.email_verified && !user.verified) {
      throw new AppError("Verify your email before signing in.", 403);
    }
    const membership = (
      await query(
        `SELECT m.*, o.* FROM organization_members m
         JOIN organizations o ON o.id = m.organization_id
         WHERE m.user_id = $1 ORDER BY m.id LIMIT 1`,
        [user.id]
      )
    ).rows[0];
    const org = membership
      ? (await query("SELECT * FROM organizations WHERE id = $1", [membership.organization_id])).rows[0]
      : null;
    res.json(
      await sessionPayload(user, org, membership?.role || "owner", { storeId: req.body.store_id })
    );
  } catch (err) {
    next(err);
  }
});

async function verifyHandler(req, res, next) {
  try {
    const token = String(req.body?.token || req.query?.token || "");
    if (!token) throw new AppError("Missing verification token.");
    const { rows } = await query(
      `SELECT * FROM users WHERE verification_token = $1 AND verification_expires_at > NOW()`,
      [token]
    );
    if (!rows.length) throw new AppError("This verification link is invalid or expired.");
    const user = (
      await query(
        `UPDATE users SET email_verified = TRUE, verified = TRUE, verification_token = NULL, verification_expires_at = NULL
         WHERE id = $1 RETURNING *`,
        [rows[0].id]
      )
    ).rows[0];
    const membership = (
      await query("SELECT * FROM organization_members WHERE user_id = $1 ORDER BY id LIMIT 1", [user.id])
    ).rows[0];
    const org = membership
      ? (await query("SELECT * FROM organizations WHERE id = $1", [membership.organization_id])).rows[0]
      : null;
    res.json(await sessionPayload(user, org, membership?.role || "owner"));
  } catch (err) {
    next(err);
  }
}

authRouter.post("/verify-email", verifyHandler);
authRouter.post("/verify", verifyHandler);
authRouter.get("/verify", verifyHandler);

authRouter.get("/invites/:token", async (req, res, next) => {
  try {
    const tokenHash = hashInviteToken(req.params.token);
    const invite = (
      await query(
        `SELECT i.*, o.name AS organization_name, s.name AS store_name
         FROM store_invites i
         JOIN organizations o ON o.id = i.organization_id
         LEFT JOIN stores s ON s.id = i.store_id
         WHERE i.token_hash = $1`,
        [tokenHash]
      )
    ).rows[0];
    if (!invite) throw new AppError("This invite link is invalid.", 404);
    if (invite.accepted_at) throw new AppError("This invite has already been used.", 410);
    if (new Date(invite.expires_at) <= new Date()) throw new AppError("This invite has expired.", 410);
    res.json({
      status: "ok",
      invite: publicInvite(invite, {
        organization_name: invite.organization_name,
        store_name: invite.store_name,
        email: invite.email,
      }),
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/invites/:token/accept", async (req, res, next) => {
  try {
    const tokenHash = hashInviteToken(req.params.token);
    const invite = (
      await query(
        `SELECT i.*, o.name AS organization_name, s.name AS store_name
         FROM store_invites i
         JOIN organizations o ON o.id = i.organization_id
         LEFT JOIN stores s ON s.id = i.store_id
         WHERE i.token_hash = $1`,
        [tokenHash]
      )
    ).rows[0];
    if (!invite) throw new AppError("This invite link is invalid.", 404);
    if (invite.accepted_at) throw new AppError("This invite has already been used.", 410);
    if (new Date(invite.expires_at) <= new Date()) throw new AppError("This invite has expired.", 410);

    const password = String(req.body.password || "");
    const name = String(req.body.name || "").trim();
    if (password.length < 8) throw new AppError("Password must be at least 8 characters.");

    let user = (await query("SELECT * FROM users WHERE email = $1", [invite.email])).rows[0];
    const password_hash = await bcrypt.hash(password, 12);
    const displayName = name || invite.store_name || invite.organization_name;
    if (!user) {
      user = (
        await query(
          `INSERT INTO users (email, password_hash, store_name, name, email_verified, verified)
           VALUES ($1,$2,$3,$4, TRUE, TRUE) RETURNING *`,
          [invite.email, password_hash, invite.store_name || invite.organization_name, displayName]
        )
      ).rows[0];
    } else {
      user = (
        await query(
          `UPDATE users
           SET password_hash = $1,
               name = COALESCE(NULLIF($2, ''), name),
               email_verified = TRUE,
               verified = TRUE,
               verification_token = NULL,
               verification_expires_at = NULL
           WHERE id = $3 RETURNING *`,
          [password_hash, displayName, user.id]
        )
      ).rows[0];
    }

    const orgRole =
      invite.role === "admin"
        ? "admin"
        : invite.role === "accountant"
          ? "accountant"
          : invite.role === "rep"
            ? "rep"
            : "store_manager";
    await query(
      `INSERT INTO organization_members (organization_id, user_id, role)
       VALUES ($1,$2,$3)
       ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role
       WHERE organization_members.role NOT IN ('owner')`,
      [invite.organization_id, user.id, orgRole]
    );
    if (invite.store_id && orgRole !== "admin") {
      const storeRole =
        orgRole === "accountant" ? "accountant" : orgRole === "rep" ? "rep" : "store_manager";
      await query(
        `INSERT INTO store_members (store_id, user_id, role)
         VALUES ($1,$2,$3)
         ON CONFLICT (store_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [invite.store_id, user.id, storeRole]
      );
    }

    await query("UPDATE store_invites SET accepted_at = NOW() WHERE id = $1", [invite.id]);
    const org = (await query("SELECT * FROM organizations WHERE id = $1", [invite.organization_id])).rows[0];
    const membership = (
      await query("SELECT * FROM organization_members WHERE organization_id = $1 AND user_id = $2", [
        org.id,
        user.id,
      ])
    ).rows[0];

    await writeAudit({
      orgId: org.id,
      userId: user.id,
      action: "invite_accepted",
      resourceId: invite.store_id || org.id,
    });

    res.status(201).json(await sessionPayload(user, org, membership.role, { storeId: invite.store_id }));
  } catch (err) {
    if (err.code === "23505") return next(new AppError("That email already has a Relay account.", 409));
    next(err);
  }
});

authRouter.post("/select-store", requireAuth, async (req, res, next) => {
  try {
    const storeId = Number(req.body.store_id);
    if (!storeId) throw new AppError("store_id is required.");
    const result = await userCanAccessStore({
      userId: req.user.id,
      storeId,
      membership: req.membership,
      authType: req.authType,
      apiOrgId: req.org?.id,
    });
    if (!result.ok || !result.store) throw new AppError("You do not have access to this store.", 403);
    const org = (await query("SELECT * FROM organizations WHERE id = $1", [result.store.organization_id])).rows[0];
    const role = result.membership?.role || req.membership?.role;
    res.json(await sessionPayload(req.user, org, role, { storeId }));
  } catch (err) {
    next(err);
  }
});

authRouter.post("/refresh", async (req, res, next) => {
  try {
    const rotated = await rotateRefreshToken(String(req.body.refresh_token || ""));
    if (!rotated) throw new AppError("Refresh token is invalid.", 401);
    const user = (await query("SELECT * FROM users WHERE id = $1", [rotated.userId])).rows[0];
    const membership = (
      await query("SELECT * FROM organization_members WHERE user_id = $1 ORDER BY id LIMIT 1", [user.id])
    ).rows[0];
    const org = membership
      ? (await query("SELECT * FROM organizations WHERE id = $1", [membership.organization_id])).rows[0]
      : null;
    const payload = await sessionPayload(user, org, membership?.role, {
      storeId: req.body.store_id,
      refreshToken: rotated.token,
    });
    payload.refresh_token = rotated.token;
    res.json(payload);
  } catch (err) {
    next(err);
  }
});

authRouter.post("/logout", requireAuth, async (req, res, next) => {
  try {
    if (req.body?.refresh_token) await revokeRefreshToken(req.body.refresh_token);
    res.json({ status: "ok" });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/me", requireAuth, async (req, res, next) => {
  try {
    const orgs = (
      await query(
        `SELECT o.*, m.role FROM organization_members m
         JOIN organizations o ON o.id = m.organization_id WHERE m.user_id = $1`,
        [req.user.id]
      )
    ).rows;
    const org = req.org || orgs[0] || null;
    const role = req.membership?.role || orgs[0]?.role;
    const payload = await sessionPayload(req.user, org, role, { storeId: req.jwtStoreId, includeRefresh: false });
    res.json({ ...payload, organizations: orgs });
  } catch (err) {
    next(err);
  }
});
