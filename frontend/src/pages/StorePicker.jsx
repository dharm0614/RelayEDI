import { useState } from "react";
import { useNavigate } from "react-router-dom";
import AppShell from "../components/AppShell.jsx";
import Card from "../components/ui/Card.jsx";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";
import { postLoginPath } from "../lib/roles.js";

export default function StorePicker() {
  const navigate = useNavigate();
  const { stores, accept, currentStoreId } = useAuth();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function choose(store) {
    setBusy(true);
    setError("");
    try {
      const data = await endpoints.selectStore(store.id);
      accept(data);
      navigate(postLoginPath({ ...data, needs_store_picker: false, store_id: store.id }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell>
      <main className="mx-auto flex max-w-md justify-center px-4 py-16">
        <Card className="w-full space-y-4 p-6">
          <h1 className="page-title text-[28px]">Select your store</h1>
          <p className="body-text">You manage more than one location. Open one store at a time.</p>
          {error ? <p className="field-error">{error}</p> : null}
          <ul className="space-y-2">
            {stores.map((store) => (
              <li key={store.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => choose(store)}
                  className={`w-full rounded-[8px] border px-4 py-3 text-left text-sm ${
                    String(store.id) === String(currentStoreId)
                      ? "border-black bg-black text-white"
                      : "border-neutral-200 bg-white hover:border-black"
                  }`}
                >
                  <span className="font-semibold">{store.name}</span>
                  {store.address ? <span className="mt-1 block text-xs opacity-80">{store.address}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </Card>
      </main>
    </AppShell>
  );
}
