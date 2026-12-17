import { useEffect, useState } from "react";
import { useDispatch } from "react-redux";
import { Link, useParams } from "react-router-dom";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";
import { setCurrentStore, setStores } from "../store/index.js";
import { isOrgAdmin, canReadInvoices, canScanCatalog, canWriteInvoices } from "../lib/roles.js";

export default function StoreDashboard() {
  const { storeId } = useParams();
  const dispatch = useDispatch();
  const { org, stores, role } = useAuth();
  const store = stores.find((s) => String(s.id) === String(storeId));
  const [invoices, setInvoices] = useState([]);
  const [needsScan, setNeedsScan] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [form, setForm] = useState({ name: "", address: "", pos_system: "modisoft" });
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const canWrite = isOrgAdmin(role);
  const canUpload = canWriteInvoices(role);
  const canRead = canReadInvoices(role);
  const canScan = canScanCatalog(role);

  useEffect(() => {
    if (storeId) dispatch(setCurrentStore(Number(storeId)));
  }, [storeId, dispatch]);

  useEffect(() => {
    if (store) setForm({ name: store.name || "", address: store.address || "", pos_system: store.pos_system || "modisoft" });
  }, [store]);

  useEffect(() => {
    if (!org || !storeId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const [inv, sup, scan] = await Promise.all([
          canRead ? endpoints.storeInvoices(org.id, storeId, { limit: 20 }) : Promise.resolve({ invoices: [] }),
          canRead ? endpoints.suppliers(org.id) : Promise.resolve({ suppliers: [] }),
          canScan ? endpoints.needsScan(org.id, storeId).catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
        ]);
        if (cancelled) return;
        setInvoices(inv.invoices || []);
        setSuppliers(sup.suppliers || []);
        setNeedsScan(scan.items || []);
      } catch (e) {
        if (!cancelled) setErr(e.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [org, storeId, canRead, canScan]);

  const monthCount = invoices.filter((i) => new Date(i.created_at).getMonth() === new Date().getMonth()).length;
  const last = invoices[0];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-neutral-900">
            {canWrite ? "Store" : "Your store"}
          </p>
          <h1 className="text-3xl font-semibold">{store?.name || "Store"}</h1>
          <p className="text-sm text-neutral-600">
            {store?.address || "No address"} · POS {store?.pos_system}
          </p>
        </div>
        {store?.subscription_status === "active" && canUpload ? (
          <Link to={`/app/stores/${storeId}/upload`} className="btn btn-primary sm:w-auto">
            Upload invoice
          </Link>
        ) : store?.subscription_status === "active" ? null : canWrite ? (
          <Link to={`/stores/${storeId}/billing`} className="btn btn-primary sm:w-auto">
            Activate this store
          </Link>
        ) : (
          <p className="text-sm text-neutral-600">Ask the account owner to activate Relay for this store.</p>
        )}
      </div>
      {err ? <p className="text-sm text-rose-800">{err}</p> : null}
      {msg ? <p className="text-sm text-emerald-800">{msg}</p> : null}

      {canRead ? (
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Uploaded this month" value={monthCount} />
        <Stat label="Invoices on file" value={invoices.length} />
        <Stat label="Last upload" value={last ? new Date(last.created_at).toLocaleDateString() : "None"} />
      </div>
      ) : null}

      {canScan ? (
      <section className="rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-xl font-semibold">Needs a scan</h2>
        <p className="mt-1 text-sm text-neutral-600">
          Unmatched invoice lines and harvest gaps. Scan once and every store on that distributor gets the alias.
        </p>
        <ul className="mt-3 divide-y text-sm">
          {needsScan.map((row) => (
            <li key={row.id}>
              <Link
                to={`/app/stores/${storeId}/scan?${
                  row.catalog_gap_id ? `gap=${row.catalog_gap_id}` : `item=${row.id}`
                }&name=${encodeURIComponent(row.item_name || "")}&size=${encodeURIComponent(row.product_size || "")}&sku=${encodeURIComponent(row.sku || "")}`}
                className="flex justify-between py-2 hover:text-neutral-900"
              >
                <span>
                  {row.item_name} {row.product_size ? `· ${row.product_size}` : ""}
                  <span className="block text-neutral-500">
                    {row.source === "harvest_gap"
                      ? "Harvest gap"
                      : `Invoice ${row.invoice_number || row.invoice_id}`}
                    {row.sku ? ` · item ${row.sku}` : ""}
                  </span>
                </span>
                <span>Scan</span>
              </Link>
            </li>
          ))}
          {needsScan.length === 0 ? <li className="py-6 text-neutral-500">No unmatched lines on this store.</li> : null}
        </ul>
      </section>
      ) : null}

      {canRead ? (
      <section className="rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-xl font-semibold">History</h2>
        <ul className="mt-3 divide-y text-sm">
          {invoices.map((inv) => (
            <li key={inv.id}>
              <Link to={`/app/stores/${storeId}/invoices/${inv.id}`} className="flex justify-between py-2 hover:text-neutral-900">
                <span>
                  {inv.supplier_name || inv.supplier || "Invoice"} #{inv.invoice_number || inv.id}
                </span>
                <span>${Number(inv.total_amount || 0).toFixed(2)}</span>
              </Link>
            </li>
          ))}
          {invoices.length === 0 ? <li className="py-6 text-neutral-500">No invoices at this location yet.</li> : null}
        </ul>
      </section>
      ) : null}

      {canRead ? (
      <section className="rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-xl font-semibold">Supplier performance</h2>
        <ul className="mt-3 text-sm">
          {suppliers.slice(0, 8).map((s) => (
            <li key={s.supplier} className="flex justify-between border-b border-[#e5e5e5] py-2">
              <span>{s.supplier}</span>
              <span>{s.invoices} invoices</span>
            </li>
          ))}
          {suppliers.length === 0 ? <li className="text-neutral-500">No supplier history yet.</li> : null}
        </ul>
      </section>
      ) : null}

      {canWrite ? (
        <section className="rounded-2xl border border-neutral-200 bg-white p-5">
          <h2 className="text-xl font-semibold">Store settings</h2>
          <form
            className="mt-4 grid gap-3 sm:grid-cols-2"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await endpoints.updateStore(org.id, storeId, form);
                const data = await endpoints.stores(org.id);
                dispatch(setStores(data.stores || []));
                setMsg("Store updated.");
              } catch (ex) {
                setErr(ex.message);
              }
            }}
          >
            <input
              className="rounded-xl border px-3 py-2 text-sm"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Store name"
            />
            <input
              className="rounded-xl border px-3 py-2 text-sm"
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              placeholder="Address"
            />
            <select
              className="rounded-xl border px-3 py-2 text-sm"
              value={form.pos_system}
              onChange={(e) => setForm({ ...form, pos_system: e.target.value })}
            >
              <option value="modisoft">Modisoft</option>
              <option value="square">Square</option>
              <option value="toast">Toast</option>
              <option value="csv">CSV only</option>
            </select>
            <button type="submit" className="btn btn-primary sm:w-auto">
              Save POS config
            </button>
          </form>
        </section>
      ) : null}
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div className="rounded-2xl border border-neutral-200 bg-white p-4">
      <p className="text-xs uppercase tracking-wider text-neutral-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
    </div>
  );
}
