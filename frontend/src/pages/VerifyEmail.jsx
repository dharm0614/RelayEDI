import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import AppShell from "../components/AppShell.jsx";
import Card from "../components/ui/Card.jsx";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";
import { postLoginPath } from "../lib/roles.js";

export default function VerifyEmail() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { accept } = useAuth();
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    const token = params.get("token");
    if (!token) {
      setError("This link is missing a verification token.");
      return;
    }
    endpoints
      .verify(token)
      .then((data) => {
        accept(data);
        setDone(true);
        setTimeout(() => navigate(postLoginPath(data)), 800);
      })
      .catch((err) => setError(err.message));
  }, [params, accept, navigate]);

  return (
    <AppShell>
      <main className="mx-auto flex max-w-md justify-center px-4 py-16">
        <Card className="w-full p-6 text-sm">
          {error ? (
            <p className="field-error">{error}</p>
          ) : done ? (
            <p className="font-semibold">Email verified. Next: add or activate your first store, then open the dashboard.</p>
          ) : (
            <p>Verifying your email…</p>
          )}
          <Link to="/" className="mt-4 inline-block font-semibold underline">
            Back to home
          </Link>
        </Card>
      </main>
    </AppShell>
  );
}
