import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";
import { isOrgAdmin } from "../lib/roles.js";

const SYSTEMS = [
  ["modisoft", "Modisoft"],
  ["square", "Square"],
  ["toast", "Toast"],
  ["csv", "CSV download"],
];

export default function ConnectedSystems() {
  const { storeId } = useParams();
  const { stores, role, refresh } = useAuth();
  const store = stores.find((s) => String(s.id) === String(storeId));
  const canEdit = isOrgAdmin(role);
  const [form, setForm] = useState({
    connected_pos_system: "modisoft",
    api_key: "",
    api_url: "",
    restaurant_guid: "",
    location_id: "",
    pos_sync_enabled: true,
  });
  const [logs, setLogs] = useState([]);
  const [masked, setMasked] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");

  async function load() {
    const data = await endpoints.storePos(storeId);
    const s = data.store || {};
    setForm({
      connected_pos_system: s.connected_pos_system || s.pos_system || "modisoft",
      api_key: "",
      api_url: s.pos_config?.apiUrl || "",
      restaurant_guid: s.pos_config?.restaurantGuid || "",
      location_id: s.pos_config?.locationId || "",
      pos_sync_enabled: s.pos_sync_enabled !== false,
    });
    setMasked(s.pos_key_masked || "");
    setLogs(data.logs || []);
  }

  useEffect(() => {
    load().catch((e) => setErr(e.message));
  }, [storeId]);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-neutral-900">Connected systems</p>
        <h1 className="text-3xl font-semibold">{store?.name || "Store"}</h1>
        <p className="mt-2 text-sm text-neutral-600">
          Choose where matched invoices go. Credentials are encrypted. CSV download stays available if a POS upload
          fails.
        </p>
      </div>

      <form
        className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy("save");
          setErr("");
          try {
            await endpoints.saveStorePos(storeId, form);
            await refresh();
            await load();
            setMsg("POS connection saved.");
          } catch (ex) {
            setErr(ex.message);
          } finally {
            setBusy("");
          }
        }}
      >
        <label className="block text-sm">
          <span className="font-medium">POS system</span>
          <select
            className="mt-1 w-full rounded-xl border px-3 py-2"
            value={form.connected_pos_system}
            onChange={(e) => setForm({ ...form, connected_pos_system: e.target.value })}
            disabled={!canEdit}
          >
            {SYSTEMS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>

        {form.connected_pos_system !== "csv" ? (
          <label className="block text-sm">
            <span className="font-medium">
              {form.connected_pos_system === "square"
                ? "Square access token"
                : form.connected_pos_system === "toast"
                  ? "Toast access token"
                  : "Modisoft API key"}
            </span>
            <input
              type="password"
              className="mt-1 w-full rounded-xl border px-3 py-2"
              placeholder={masked || "Paste credential"}
              value={form.api_key}
              onChange={(e) => setForm({ ...form, api_key: e.target.value })}
              disabled={!canEdit}
            />
          </label>
        ) : null}

        {form.connected_pos_system === "modisoft" ? (
          <label className="block text-sm">
            <span className="font-medium">Modisoft API URL</span>
            <input
              className="mt-1 w-full rounded-xl border px-3 py-2"
              value={form.api_url}
              onChange={(e) => setForm({ ...form, api_url: e.target.value })}
              placeholder="https://api.example.com/inventory/import"
              disabled={!canEdit}
            />
          </label>
        ) : null}

        {form.connected_pos_system === "toast" ? (
          <label className="block text-sm">
            <span className="font-medium">Restaurant GUID</span>
            <input
              className="mt-1 w-full rounded-xl border px-3 py-2"
              value={form.restaurant_guid}
              onChange={(e) => setForm({ ...form, restaurant_guid: e.target.value })}
              disabled={!canEdit}
            />
          </label>
        ) : null}

        {form.connected_pos_system === "square" ? (
          <label className="block text-sm">
            <span className="font-medium">Location ID (optional)</span>
            <input
              className="mt-1 w-full rounded-xl border px-3 py-2"
              value={form.location_id}
              onChange={(e) => setForm({ ...form, location_id: e.target.value })}
              disabled={!canEdit}
            />
          </label>
        ) : null}

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={form.pos_sync_enabled}
            onChange={(e) => setForm({ ...form, pos_sync_enabled: e.target.checked })}
            disabled={!canEdit}
          />
          Enable one-click POS upload
        </label>

        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy === "save"} className="rounded-full bg-black px-4 py-2 text-sm font-semibold text-white">
              {busy === "save" ? "Saving…" : "Save connection"}
            </button>
            <button
              type="button"
              disabled={busy === "test"}
              className="rounded-full border px-4 py-2 text-sm"
              onClick={async () => {
                setBusy("test");
                setErr("");
                try {
                  const data = await endpoints.testStorePos(storeId);
                  if (data.status === "ok") setMsg(data.message);
                  else setErr(data.message || "Connection failed.");
                } catch (ex) {
                  setErr(ex.message);
                } finally {
                  setBusy("");
                }
              }}
            >
              {busy === "test" ? "Testing…" : "Test connection"}
            </button>
          </div>
        ) : (
          <p className="text-sm text-neutral-600">Only owners and admins can change POS credentials.</p>
        )}
      </form>

      {err ? <p className="text-sm text-rose-800">{err}</p> : null}
      {msg ? <p className="text-sm text-emerald-800">{msg}</p> : null}

      <section className="rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-xl font-semibold">Sync log</h2>
        <ul className="mt-3 divide-y text-sm">
          {logs.map((log) => (
            <li key={log.id} className="py-2">
              <span className="capitalize">{log.pos_system}</span> · {log.status}
              <span className="ml-2 text-neutral-500">{new Date(log.created_at).toLocaleString()}</span>
              {log.error_message ? <p className="text-rose-800">{log.error_message}</p> : null}
            </li>
          ))}
          {logs.length === 0 ? <li className="py-4 text-neutral-500">No POS uploads yet.</li> : null}
        </ul>
      </section>

      <Link to={`/app/stores/${storeId}/upload`} className="inline-block text-sm font-semibold underline">
        Upload an invoice
      </Link>
    </div>
  );
}
