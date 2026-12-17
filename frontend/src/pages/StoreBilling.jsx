import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { endpoints } from "../api/client.js";
import StripePaymentForm from "../components/StripePaymentForm.jsx";
import Badge from "../components/ui/Badge.jsx";
import Button from "../components/ui/Button.jsx";
import Card from "../components/ui/Card.jsx";
import PageHeader from "../components/ui/PageHeader.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { isOrgAdmin } from "../lib/roles.js";

const STATUS_COPY = {
  active: { label: "Active", tone: "success" },
  past_due: { label: "Past due", tone: "error" },
  incomplete: { label: "Checkout incomplete", tone: "pending" },
  canceled: { label: "Canceled", tone: "neutral" },
  none: { label: "Inactive", tone: "neutral" },
};

function money(cents, currency = "usd") {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format((Number(cents) || 0) / 100);
}

export default function StoreBilling() {
  const { storeId } = useParams();
  const { stores, role, refresh } = useAuth();
  const cached = stores.find((s) => String(s.id) === String(storeId));
  const [billing, setBilling] = useState(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const canManage = isOrgAdmin(role);

  async function load() {
    const data = await endpoints.storeBilling(storeId);
    setBilling(data);
  }

  useEffect(() => {
    load().catch((e) => setErr(e.message));
  }, [storeId]);

  const store = billing?.store || cached;
  const status = billing?.subscription_status || store?.subscription_status || "none";
  const meta = STATUS_COPY[status] || STATUS_COPY.none;
  const invoices = billing?.invoices || [];
  const nextCharge = store?.current_period_end || billing?.current_period_end;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader
        eyebrow="Store billing"
        title={store?.name || "Store"}
        body="Relay is billed per store. Uploads stay locked until this location is active."
      />

      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-semibold">Plan</p>
          <p className="body-text mt-1">$100 / month per store</p>
          {nextCharge ? (
            <p className="caption mt-1">Next charge {new Date(nextCharge).toLocaleDateString()}</p>
          ) : null}
        </div>
        <Badge tone={meta.tone}>{meta.label}</Badge>
      </Card>

      {status === "active" ? (
        <Card>
          <p className="section-title">Subscription active</p>
          <p className="body-text mt-1">This store can upload invoices and export files.</p>
          <div className="btn-row mt-4 flex flex-col gap-2 sm:flex-row">
            <Button to={`/app/stores/${storeId}/upload`} className="sm:w-auto">
              Upload an invoice
            </Button>
            {canManage ? (
              <Button
                variant="secondary"
                className="sm:w-auto"
                onClick={async () => {
                  try {
                    const data = await endpoints.storePortal(storeId);
                    if (data.url) window.location.href = data.url;
                    else setMsg("Stripe customer portal is unavailable in this environment.");
                  } catch (e) {
                    setErr(e.message);
                  }
                }}
              >
                Manage Subscription
              </Button>
            ) : null}
          </div>
        </Card>
      ) : (
        <Card>
          <p className="section-title">$100 / month per store</p>
          <p className="body-text mt-2">
            Activate this store to open card checkout immediately. The subscription is created when payment succeeds.
          </p>
          {canManage ? (
            <div className="mt-5">
              <StripePaymentForm
                storeId={storeId}
                storeName={store?.name}
                autoStart={status === "incomplete"}
                onActivated={async () => {
                  await refresh();
                  await load();
                }}
              />
            </div>
          ) : (
            <p className="body-text mt-4">Ask an organization owner or admin to activate this store.</p>
          )}
        </Card>
      )}

      {err ? <p className="field-error">{err}</p> : null}
      {msg ? <p className="body-text">{msg}</p> : null}

      {status === "active" || invoices.length > 0 ? (
        <Card>
          <h2 className="section-title">Receipts</h2>
          <p className="body-text mt-1">Stripe receipts for this store’s $100/month subscription.</p>
          <ul className="mt-4 divide-y divide-neutral-200 text-sm">
            {invoices.map((invoice) => (
              <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="font-medium">{invoice.number || invoice.id}</p>
                  <p className="caption">
                    {invoice.created ? new Date(invoice.created * 1000).toLocaleDateString() : ""} · {invoice.status}
                  </p>
                </div>
                <div className="text-right">
                  <p className="tabular-nums">{money(invoice.amount_paid || invoice.amount_due, invoice.currency)}</p>
                  {invoice.hosted_invoice_url ? (
                    <a href={invoice.hosted_invoice_url} className="underline" target="_blank" rel="noreferrer">
                      View
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
            {invoices.length === 0 ? (
              <li className="py-6 text-neutral-500">Receipts appear here after the first successful charge.</li>
            ) : null}
          </ul>
        </Card>
      ) : null}

      <p className="caption">
        Need the invoice list? <Link to="/app" className="font-semibold underline">Open invoice history</Link>
      </p>
    </div>
  );
}
