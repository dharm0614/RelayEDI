import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import AppShell from "../components/AppShell.jsx";
import Button from "../components/ui/Button.jsx";
import Card from "../components/ui/Card.jsx";
import Input, { PasswordInput } from "../components/ui/Input.jsx";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";
import { postLoginPath } from "../lib/roles.js";

export default function AcceptInvite() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { accept } = useAuth();
  const token = params.get("token") || "";
  const [invite, setInvite] = useState(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) {
      setError("This invite link is missing a token.");
      return;
    }
    endpoints
      .invitePreview(token)
      .then((data) => setInvite(data.invite))
      .catch((err) => setError(err.message));
  }, [token]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await endpoints.acceptInvite(token, { name, password });
      accept(data);
      navigate(postLoginPath(data));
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
          <form onSubmit={submit} className="space-y-3">
            <h1 className="page-title text-[28px]">Join this store</h1>
            {invite ? (
              <p className="body-text">
                {invite.organization_name}
                {invite.store_name ? ` · ${invite.store_name}` : ""}
              </p>
            ) : null}
            <Input label="Email" readOnly value={invite?.email || ""} />
            <Input label="Your name" required value={name} onChange={(event) => setName(event.target.value)} />
            <PasswordInput
              required
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
            />
            {error ? <p className="field-error">{error}</p> : null}
            <Button type="submit" disabled={!invite} loading={busy} className="w-full">
              Join store
            </Button>
            <p className="text-sm text-neutral-600">
              Already have an account?{" "}
              <Link to="/login" className="font-semibold text-ink underline">
                Sign in
              </Link>
            </p>
          </form>
        </Card>
      </main>
    </AppShell>
  );
}
