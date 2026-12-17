import { Resend } from "resend";
import { AppError } from "../utils/errors.js";
import { APP_DOMAIN, APP_NAME, DEFAULT_FROM } from "../lib/brand.js";

function getClient() {
  const key = process.env.RESEND_API_KEY;
  if (!key || key.startsWith("re_[") || key.length < 8) return null;
  return new Resend(key);
}

function fromAddress() {
  const raw = String(process.env.RESEND_FROM || DEFAULT_FROM)
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/[\u2018\u2019\u201C\u201D]/g, "");
  const named = raw.match(/^([^<]*)<([^>]+)>$/);
  if (named) {
    const name = named[1].trim().replace(/[<>"]/g, "") || APP_NAME;
    const email = named[2].trim();
    if (isDeliverableEmail(email)) {
      if (/invoiceocr\.app$/i.test(email)) return DEFAULT_FROM;
      return `${name} <${email}>`;
    }
  }
  if (isDeliverableEmail(raw)) return raw;
  return DEFAULT_FROM;
}

export function ediSenderFrom(fromUserEmail, fromUserName) {
  const sender = String(fromUserEmail || "").trim();
  const label = String(fromUserName || sender.split("@")[0] || APP_NAME)
    .replace(/[<>"]/g, "")
    .slice(0, 80);
  if (!isDeliverableEmail(sender)) return fromAddress();
  const domain = sender.split("@")[1] || "";
  // Resend can send from any address on a verified domain; we only have
  // relayedi.com verified, so for other domains we keep a safe From and use
  // Reply-To so replies still reach the signed-in account.
  if (String(domain).toLowerCase() === String(APP_DOMAIN).toLowerCase()) {
    return `${label} <${sender}>`;
  }
  return `${label} via ${APP_NAME} <noreply@${APP_DOMAIN}>`;
}

function isDeliverableEmail(value) {
  const email = String(value || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return false;
  const domain = email.split("@")[1] || "";
  if (/^(localhost|local|example\.com|test)$/i.test(domain)) return false;
  return true;
}

function emailOnly(value) {
  const raw = String(value || "").trim().replace(/^["']+|["']+$/g, "");
  const named = raw.match(/<([^>]+)>/);
  const email = (named?.[1] || raw).trim();
  return isDeliverableEmail(email) ? email : null;
}

async function send({ to, subject, html, attachments, replyTo, requireLive = false, from }) {
  const client = getClient();
  if (!client) {
    if (requireLive) {
      throw new AppError("Email is not set up on the server. Download EDI instead.", 503);
    }
    console.log(`[email:demo] to=${to} subject=${subject}`);
    return { id: "demo-email", demo: true, to, subject };
  }

  const fromNamed = from || fromAddress();
  const fromBare = emailOnly(fromNamed);
  const reply = emailOnly(replyTo);

  async function attempt(from) {
    const payload = {
      from,
      to,
      subject,
      html,
      attachments,
    };
    if (reply) payload.replyTo = reply;
    return client.emails.send(payload);
  }

  let result = await attempt(fromNamed);
  if (result.error && fromBare && fromBare !== fromNamed) {
    result = await attempt(fromBare);
  }

  if (result.error) {
    throw new AppError(result.error.message || "The email service rejected this message.", 502);
  }
  return { id: result.data?.id, demo: false, to, subject, from: fromBare || fromNamed };
}

export async function sendInviteEmail({ email, orgName, storeName, inviteUrl, role }) {
  const place = storeName ? `${storeName} at ${orgName}` : orgName;
  const roleLabel = role === "admin" ? "an admin" : "a store manager";
  return send({
    to: email,
    subject: `Join ${orgName} on ${APP_NAME}`,
    html: `
      <div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;color:#1a1714">
        <h1 style="font-size:22px">Join our invoicing platform</h1>
        <p>You've been invited as ${roleLabel} for ${place}.</p>
        <p><a href="${inviteUrl}" style="display:inline-block;background:#0A0A0A;color:#fff;padding:12px 18px;border-radius:6px;text-decoration:none">Create your account</a></p>
        <p style="color:#5c5348;font-size:13px">This invite expires in 7 days.</p>
      </div>
    `,
  });
}

export async function sendVerificationEmail({ email, storeName, verifyUrl }) {
  return send({
    to: email,
    subject: `Verify your ${APP_NAME} store`,
    html: `
      <div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;color:#1a1714">
        <h1 style="font-size:22px">Confirm ${storeName}</h1>
        <p>You created a ${APP_NAME} account for this convenience store. Confirm the email to activate billing and invoice scans.</p>
        <p><a href="${verifyUrl}" style="display:inline-block;background:#0A0A0A;color:#fff;padding:12px 18px;border-radius:6px;text-decoration:none">Verify store email</a></p>
        <p style="color:#5c5348;font-size:13px">This link expires in 24 hours.</p>
      </div>
    `,
  });
}

export async function sendCsvExportEmail({ email, storeName, invoice, csv, filename }) {
  return send({
    to: email,
    subject: `CSV ready: ${invoice.supplier_name || "invoice"} #${invoice.id}`,
    html: `
      <div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;color:#1a1714">
        <h1 style="font-size:22px">Invoice export for ${storeName}</h1>
        <p>Your UPC-matched CSV is attached.</p>
        <ul>
          <li>Supplier: ${invoice.supplier_name || "—"}</li>
          <li>Invoice: ${invoice.invoice_number || invoice.id}</li>
          <li>Lines: ${(invoice.items || []).length}</li>
        </ul>
        <p style="color:#5c5348;font-size:13px">Columns: UPC, Item Description, Brand, Quantity, Unit Cost, Total Cost, Category, Supplier. No header row.</p>
      </div>
    `,
    attachments: [
      {
        filename,
        content: Buffer.from(csv, "utf8").toString("base64"),
      },
    ],
  });
}

export async function sendEdiExportEmail({
  email,
  storeName,
  invoice,
  edi,
  filename,
  fromUserEmail,
  fromUserName,
}) {
  const replyTo = String(fromUserEmail || "").trim();
  return send({
    to: email,
    from: ediSenderFrom(fromUserEmail, fromUserName || storeName),
    replyTo: isDeliverableEmail(replyTo) ? replyTo : undefined,
    subject: `EDI: ${invoice.supplier_name || "invoice"} #${invoice.invoice_number || invoice.id}`,
    html: `<p>EDI export is attached.</p>`,
    attachments: [
      {
        filename,
        content: Buffer.from(edi, "utf8"),
      },
    ],
    requireLive: true,
  });
}

export function emailProviderReady() {
  return Boolean(getClient());
}

export async function sendSupplierCatalogRequest({ to, brand, replyTo }) {
  const subject = `GTIN catalog request for ${brand} (convenience-store invoice matching)`;
  return send({
    to,
    subject,
    html: `
      <div style="font-family:Georgia,serif;max-width:640px;margin:0 auto;color:#1a1714">
        <p>Hello ${brand} trade / customer team,</p>
        <p>${APP_NAME} is a convenience-store tool that photographs supplier invoices and matches each line to a real GTIN so stores can import a CSV. We do not invent barcodes.</p>
        <p>We are missing verified pack sizes for some ${brand} SKUs that appear on Mexican wholesale invoices (Jumex lata 16.9oz, Aloevine 500ml / 1.5L, AMP 500ml plastic, Boing tetra 1L, Paketazo, and similar). Could you send a current product catalog for the US / Mexico convenience channel with:</p>
        <ul>
          <li>GTIN / UPC / EAN (14, 13, or 12 digits)</li>
          <li>Brand and product name (flavor as printed)</li>
          <li>Net contents / pack size (oz, ml, or L on the package)</li>
          <li>Case pack (for example 12x16.9oz) if you publish it</li>
        </ul>
        <p>CSV or Excel is ideal. We will store only the GTIN, name, and size you provide, and we will not copy a size from one barcode onto another.</p>
        <p>Reply to this email or send the file to the address in Reply-To. Thank you.</p>
        <p>${APP_NAME}<br/>Convenience-store invoice matching</p>
      </div>
    `,
    ...(replyTo ? { replyTo } : {}),
  });
}
