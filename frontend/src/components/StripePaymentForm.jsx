import { useEffect, useState } from "react";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";

let stripePromise = null;

function getStripe(publishableKey) {
  if (!publishableKey) return null;
  if (!stripePromise) stripePromise = loadStripe(publishableKey);
  return stripePromise;
}

function CheckoutForm({ storeId, onActivated, onCancel }) {
  const stripe = useStripe();
  const elements = useElements();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    if (!stripe || !elements) return;
    setBusy(true);
    setError("");
    const result = await stripe.confirmPayment({
      elements,
      confirmParams: { return_url: `${window.location.origin}/stores/${storeId}/billing` },
      redirect: "if_required",
    });
    setBusy(false);
    if (result.error) {
      setError(result.error.message || "Payment failed.");
      return;
    }
    onActivated();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <PaymentElement />
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      <button type="submit" disabled={!stripe || busy} className="btn-primary w-full">
        {busy ? "Confirming…" : "Pay $100 / month"}
      </button>
      <button type="button" onClick={onCancel} className="btn-secondary w-full">
        Cancel
      </button>
    </form>
  );
}

export default function StripePaymentForm({ storeId, storeName, onActivated, autoStart = false }) {
  const { config, refresh } = useAuth();
  const [clientSecret, setClientSecret] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function start() {
    if (!storeId) {
      setError("Create a store before activating a subscription.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await endpoints.storeSubscribe(storeId);
      if (result.already_active) {
        setMessage("Subscription active");
        await refresh();
        if (onActivated) await onActivated();
        return;
      }
      const secret = result.clientSecret || result.client_secret;
      if (secret) {
        if (!config?.stripe_publishable_key) {
          setError("Stripe publishable key is missing. Refresh and try again.");
          return;
        }
        setClientSecret(secret);
        return;
      }
      if (config?.billing_live) {
        setError(result.error || "Card checkout did not start. Try Activate again.");
        return;
      }
      const demo = await endpoints.storeDemoActivate(storeId);
      setMessage(demo.message || "Subscription active");
      await refresh();
      if (onActivated) await onActivated();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (autoStart && storeId && !clientSecret && !message) {
      start();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, storeId]);

  if (message) {
    return (
      <div className="rounded-2xl border border-neutral-200 bg-white px-5 py-4 text-sm">
        <p className="font-semibold">{message}</p>
        <p className="mt-1 text-neutral-600">
          {storeName ? `${storeName} can upload invoices now.` : "This store can upload invoices now."}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      <button type="button" onClick={start} disabled={busy} className="btn-primary w-full">
        {busy ? "Opening checkout…" : "Activate this store"}
      </button>
      {!config?.billing_live ? (
        <p className="text-xs text-neutral-500">
          Live Stripe keys are not loaded in this environment. Activation provisions this store only.
        </p>
      ) : null}

      {clientSecret && config?.stripe_publishable_key ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
        <div className="max-h-[92vh] w-full max-w-md overflow-y-auto card p-6">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-neutral-500">Checkout</p>
            <h2 className="mt-1 text-xl font-semibold">Pay $100 / month</h2>
            <p className="mt-1 text-sm text-neutral-600">
              {storeName ? `Activate Relay for ${storeName}.` : "Activate Relay for this store."}
            </p>
            <div className="mt-5">
              <Elements stripe={getStripe(config.stripe_publishable_key)} options={{ clientSecret }}>
                <CheckoutForm
                  storeId={storeId}
                  onActivated={async () => {
                    setClientSecret("");
                    setMessage("Subscription active");
                    await refresh();
                    if (onActivated) await onActivated();
                  }}
                  onCancel={() => setClientSecret("")}
                />
              </Elements>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
