import crypto from "crypto";
import bcrypt from "bcryptjs";
import express from "express";
import { query } from "../lib/db.js";
import { publicUser, requireAuth, signToken } from "../middleware/auth.js";
import { sendVerificationEmail } from "../services/emailService.js";
import { publicFrontendOrigin } from "../config/index.js";

export const authRouter = express.Router();

function verificationUrl(token) {
  return `${publicFrontendOrigin()}/verify?token=${encodeURIComponent(token)}`;
}

authRouter.post("/register", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const storeName = String(req.body?.store_name || "").trim();

  if (!email || !email.includes("@") || password.length < 8 || storeName.length < 2) {
    return res.status(400).json({
      status: "error",
      error: "Store name, a valid email, and an 8+ character password are required.",
    });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const token = crypto.randomBytes(24).toString("hex");
    const insert = await query(
      `INSERT INTO users (email, password_hash, store_name, verification_token, verification_expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '24 hours')
       RETURNING *`,
      [email, passwordHash, storeName, token]
    );
    const user = insert.rows[0];
    const verifyUrl = verificationUrl(token);
    const emailResult = await sendVerificationEmail({
      email,
      storeName,
      verifyUrl,
    });

    res.status(201).json({
      status: "ok",
      user: publicUser(user),
      verification_email_sent: !emailResult.demo,
    });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ status: "error", error: "That email already has a Relay store." });
    }
    console.error(err);
    res.status(500).json({ status: "error", error: err.message });
  }
});

authRouter.post("/login", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  const { rows } = await query("SELECT * FROM users WHERE email = $1", [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ status: "error", error: "Email or password is incorrect." });
  }
  if (!user.email_verified) {
    return res.status(403).json({
      status: "error",
      error: "Verify your email before signing in.",
      needs_verification: true,
    });
  }

  res.json({
    status: "ok",
    token: signToken(user),
    user: publicUser(user),
  });
});

async function verifyEmail(req, res) {
  const token = String(req.body?.token || req.query?.token || "");
  if (!token) {
    return res.status(400).json({ status: "error", error: "Missing verification token." });
  }

  const { rows } = await query(
    `SELECT * FROM users
     WHERE verification_token = $1 AND verification_expires_at > NOW()`,
    [token]
  );
  if (!rows.length) {
    return res.status(400).json({ status: "error", error: "This verification link is invalid or expired." });
  }

  const { rows: updated } = await query(
    `UPDATE users
     SET email_verified = TRUE, verification_token = NULL, verification_expires_at = NULL
     WHERE id = $1
     RETURNING *`,
    [rows[0].id]
  );
  const user = updated[0];
  res.json({
    status: "ok",
    token: signToken(user),
    user: publicUser(user),
  });
}

authRouter.post("/verify", verifyEmail);
authRouter.get("/verify", verifyEmail);

authRouter.post("/resend-verification", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const { rows } = await query("SELECT * FROM users WHERE email = $1", [email]);
  if (!rows.length) {
    return res.json({ status: "ok" });
  }
  const user = rows[0];
  if (user.email_verified) {
    return res.json({ status: "ok" });
  }
  const token = crypto.randomBytes(24).toString("hex");
  await query(
    `UPDATE users SET verification_token = $1, verification_expires_at = NOW() + INTERVAL '24 hours' WHERE id = $2`,
    [token, user.id]
  );
  await sendVerificationEmail({
    email: user.email,
    storeName: user.store_name,
    verifyUrl: verificationUrl(token),
  });
  res.json({
    status: "ok",
  });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const usage = await query(
    `SELECT
        COUNT(*) FILTER (WHERE created_at >= date_trunc('month', NOW()))::int AS invoices_this_month,
        COALESCE(SUM(
          (SELECT COALESCE(SUM(COALESCE((item->>'total_price')::numeric, 0)), 0)
           FROM jsonb_array_elements(items) AS item)
        ) FILTER (WHERE created_at >= date_trunc('month', NOW())), 0)::float AS month_invoice_total
     FROM user_invoices
     WHERE user_id = $1`,
    [req.user.id]
  );

  res.json({
    status: "ok",
    user: publicUser(req.user),
    usage: usage.rows[0],
  });
});
