import { useState } from "react";
import { Link } from "react-router-dom";
import AppShell from "../components/AppShell.jsx";
import Button from "../components/ui/Button.jsx";
import Card from "../components/ui/Card.jsx";
import Input, { PasswordInput } from "../components/ui/Input.jsx";
import { endpoints } from "../api/client.js";

export default function Register() {
  const [organizationName, setOrganizationName] = useState("");
  const [storeName, setStoreName] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      setResult(
        await endpoints.register({
          organization_name: organizationName,
          store_name: storeName || organizationName,
          address,
          phone,
          email,
          password,
        })
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell>
      <main className="mx-auto flex max-w-md justify-center px-4 py-16">
        <Card className="w-full p-6">
          <h1 className="page-title text-[28px]">Start with your first store</h1>
          <p className="body-text mt-2">
            Create the account, verify email, add the store, then activate billing. Each store is $100/month.
          </p>
          {result ? (
            <div className="mt-6 space-y-3 text-sm">
              <p className="font-semibold">Check {result.user.email}</p>
              <p className="body-text">
                A verification email is on the way. Open that message to confirm this address. After you
                verify, you will add this store and open checkout.
              </p>
              {result.billing?.message ? <p className="body-text">{result.billing.message}</p> : null}
              <Button to="/login" variant="secondary">
                I already verified — sign in
              </Button>
            </div>
          ) : (
            <form onSubmit={submit} className="mt-6 space-y-3">
              <Input label="Organization name" required value={organizationName} onChange={(e) => setOrganizationName(e.target.value)} />
              <Input label="First store name" value={storeName} onChange={(e) => setStoreName(e.target.value)} />
              <Input label="Store location" value={address} onChange={(e) => setAddress(e.target.value)} />
              <Input label="Store contact" value={phone} onChange={(e) => setPhone(e.target.value)} />
              <Input label="Email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              <PasswordInput
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
              />
              {error ? <p className="field-error">{error}</p> : null}
              <Button type="submit" loading={busy} className="w-full">
                Start with your first store
              </Button>
            </form>
          )}
          <p className="mt-4 text-sm text-neutral-600">
            Already verified?{" "}
            <Link to="/login" className="font-semibold text-ink underline">
              Sign in
            </Link>
          </p>
        </Card>
      </main>
    </AppShell>
  );
}
