import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import AppShell from "../components/AppShell.jsx";
import Button from "../components/ui/Button.jsx";
import Card from "../components/ui/Card.jsx";
import Input, { PasswordInput } from "../components/ui/Input.jsx";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";
import { postLoginPath } from "../lib/roles.js";

export default function Login() {
  const navigate = useNavigate();
  const { accept, refresh } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await endpoints.login({ email, password });
      accept(data);
      const session = await refresh();
      navigate(postLoginPath(session || data));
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
          <form onSubmit={submit} className="space-y-4">
            <h1 className="page-title text-[28px]">Sign in</h1>
            <p className="body-text">Use the email you signed up with.</p>
            <Input
              label="Email"
              required
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
            <PasswordInput
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
            {error ? <p className="field-error">{error}</p> : null}
            <Button type="submit" loading={busy} className="w-full">
              Sign in
            </Button>
            <p className="text-sm text-neutral-600">
              Need an account?{" "}
              <Link to="/register" className="font-semibold text-ink underline">
                Start with your first store
              </Link>
            </p>
          </form>
        </Card>
      </main>
    </AppShell>
  );
}
