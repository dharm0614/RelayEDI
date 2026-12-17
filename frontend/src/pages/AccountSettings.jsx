import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";
import { isOrgAdmin } from "../lib/roles.js";

export default function AccountSettings() {
  const { user, org, stores, currentStoreId, role, refresh } = useAuth();
  const store = stores.find((s) => String(s.id) === String(currentStoreId)) || stores[0];
  const [name, setName] = useState(store?.name || "");
  const [keys, setKeys] = useState([]);
  const [keyName, setKeyName] = useState("Store API key");
  const [newKey, setNewKey] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const canAdmin = isOrgAdmin(role);

  useEffect(() => {
    setName(store?.name || "");
  }, [store?.id, store?.name]);

  useEffect(() => {
    if (!org?.id || !canAdmin) return;
    endpoints
      .keys(org.id)
      .then((data) => setKeys(data.keys || []))
      .catch((e) => setErr(e.message));
  }, [org?.id, canAdmin]);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-neutral-900">Settings</p>
        <h1 className="text-3xl font-semibold">Account</h1>
      </div>

      <section className="space-y-2 rounded-2xl border border-neutral-200 bg-white p-5 text-sm">
        <p>
          Email: <strong>{user?.email}</strong>
        </p>
        <p>
          Store: <strong>{store?.name || "—"}</strong>
        </p>
        {canAdmin ? (
          <p>
            Subscription:{" "}
            <strong className="capitalize">{store?.subscription_status || "none"}</strong>
            {store ? (
              <Link to={`/stores/${store.id}/billing`} className="ml-2 font-semibold underline">
                Billing
              </Link>
            ) : null}
          </p>
        ) : null}
        {canAdmin ? (
          <p>
            <Link to="/app/org-settings" className="font-semibold text-neutral-900 underline">
              Catalog, aliases, and matching
            </Link>
          </p>
        ) : null}
      </section>

      {store && canAdmin ? (
        <form
          className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await endpoints.updateStore(org.id, store.id, { name });
              await refresh();
              setMsg("Store name saved.");
            } catch (ex) {
              setErr(ex.message);
            }
          }}
        >
          <label className="block text-sm">
            <span className="font-medium">Store name</span>
            <input
              className="mt-1 w-full rounded-xl border px-3 py-2"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button type="submit" className="rounded-full bg-black px-4 py-2 text-sm font-semibold text-white">
            Save store
          </button>
        </form>
      ) : null}

      {canAdmin ? (
        <section className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5">
          <h2 className="text-lg font-semibold">API keys</h2>
          <form
            className="flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const data = await endpoints.createKey(org.id, {
                name: keyName,
                permissions: ["read_invoices", "write_inventory", "read_analytics"],
              });
              setNewKey(data.secret);
              setMsg(data.warning || "Copy this key now.");
              const list = await endpoints.keys(org.id);
              setKeys(list.keys || []);
            }}
          >
            <input className="flex-1 rounded-xl border px-3 py-2 text-sm" value={keyName} onChange={(e) => setKeyName(e.target.value)} />
            <button type="submit" className="rounded-full bg-black px-4 py-2 text-sm text-white">
              Create
            </button>
          </form>
          {newKey ? <code className="block break-all rounded-xl bg-white p-3 text-xs">{newKey}</code> : null}
          <ul className="divide-y text-sm">
            {keys.map((k) => (
              <li key={k.id} className="flex justify-between py-2">
                <span>{k.name}</span>
                {!k.revoked_at ? (
                  <button
                    type="button"
                    className="text-rose-800"
                    onClick={async () => {
                      await endpoints.revokeKey(org.id, k.id);
                      const list = await endpoints.keys(org.id);
                      setKeys(list.keys || []);
                    }}
                  >
                    Revoke
                  </button>
                ) : (
                  <span className="text-neutral-500">revoked</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {err ? <p className="text-sm text-rose-800">{err}</p> : null}
      {msg ? <p className="text-sm text-emerald-800">{msg}</p> : null}
    </div>
  );
}
