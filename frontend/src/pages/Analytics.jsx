import { useEffect, useState } from "react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, BarChart, Bar } from "recharts";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";

export default function Analytics() {
  const { org } = useAuth();
  const [summary, setSummary] = useState(null);
  const [daily, setDaily] = useState([]);
  const [stores, setStores] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [corrections, setCorrections] = useState([]);
  const [catalog, setCatalog] = useState(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!org?.id) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const [s, d, st, su, c, u] = await Promise.all([
          endpoints.summary(org.id),
          endpoints.invoiceSeries(org.id),
          endpoints.storeAnalytics(org.id),
          endpoints.suppliers(org.id),
          endpoints.upcCorrections(org.id),
          endpoints.goUpcUsage().catch(() => null),
        ]);
        if (cancelled) return;
        setSummary(s.summary);
        setDaily((d.series || []).map((row) => ({ ...row, date: row.day, count: row.invoices })));
        setStores(st.stores || []);
        setSuppliers(su.suppliers || []);
        setCorrections(c.corrections || []);
        setCatalog(u);
      } catch (e) {
        if (!cancelled) setErr(e.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [org?.id]);

  return (
    <div className="space-y-8">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-neutral-900">Analytics</p>
        <h1 className="text-3xl font-semibold">Volume, match rate, suppliers</h1>
      </div>
      {err ? <p className="text-sm text-rose-800">{err}</p> : null}

      <div className="grid gap-4 sm:grid-cols-4">
        {[
          ["Invoices", summary?.invoices_processed ?? summary?.invoices_total],
          ["Match rate", summary ? `${Math.round((summary.upc_match_rate || 0) * 100)}%` : "—"],
          ["Exports", summary?.exports ?? summary?.csv_exported],
          ["This month", summary?.invoices_this_month],
        ].map(([l, v]) => (
          <div key={l} className="rounded-2xl border border-neutral-200 bg-white p-4">
            <p className="text-xs uppercase tracking-wider text-neutral-500">{l}</p>
            <p className="mt-1 text-2xl font-semibold">{v ?? "—"}</p>
          </div>
        ))}
      </div>

      <section className="rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-xl font-semibold">Daily invoice volume</h2>
        <div className="mt-4 h-64">
          {daily.length === 0 ? (
            <p className="flex h-full items-center justify-center text-sm text-neutral-500">No invoice volume yet.</p>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={daily}>
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Line type="monotone" dataKey="count" stroke="#0A0A0A" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-xl font-semibold">Per-store usage</h2>
        <div className="mt-4 h-64">
          {stores.length === 0 ? (
            <p className="flex h-full items-center justify-center text-sm text-neutral-500">No store usage yet.</p>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stores}>
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="invoice_count" fill="#0A0A0A" />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-neutral-200 bg-white p-5">
          <h2 className="text-xl font-semibold">Top suppliers</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {suppliers.map((s) => (
              <li key={s.supplier} className="flex justify-between border-b border-[#e5e5e5] py-2">
                <span>{s.supplier}</span>
                <span>
                  {s.invoices} invoices · ${Number(s.total || 0).toFixed(0)}
                </span>
              </li>
            ))}
            {suppliers.length === 0 ? <li className="text-neutral-500">No supplier data yet.</li> : null}
          </ul>
        </section>
        <section className="rounded-2xl border border-neutral-200 bg-white p-5">
          <h2 className="text-xl font-semibold">UPC corrections</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {corrections.map((c) => (
              <li key={`${c.email}-${c.store_name}`} className="flex justify-between border-b border-[#e5e5e5] py-2">
                <span>
                  {c.store_name} · {c.email}
                </span>
                <span>{c.corrections}</span>
              </li>
            ))}
            {corrections.length === 0 ? <li className="text-neutral-500">No corrections yet.</li> : null}
          </ul>
        </section>
      </div>

      <section className="rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-xl font-semibold">Go-UPC catalog and spend</h2>
        <p className="mt-1 text-sm text-neutral-600">
          Seed GTINs and store corrections match locally first. Live Go-UPC lookups are $0.02 and cached
          in Redis so the next invoice for that ethnic brand matches without another paid call.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-4">
          {[
            ["Catalog SKUs", catalog?.catalog_total],
            ["Name aliases", catalog?.aliases],
            ["Go-UPC calls", catalog?.go_upc?.calls],
            ["Spend", catalog ? `$${(catalog.go_upc?.cost_usd ?? 0).toFixed(2)}` : "—"],
          ].map(([l, v]) => (
            <div key={l} className="rounded-2xl border border-[#e5e5e5] p-4">
              <p className="text-xs uppercase tracking-wider text-neutral-500">{l}</p>
              <p className="mt-1 text-2xl font-semibold">{v ?? "—"}</p>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-neutral-500">
          {catalog?.live ? "Live Go-UPC key configured." : "Demo mode. Set GO_UPC_API_KEY for paid miss-path lookups."}{" "}
          Cached calls: {catalog?.go_upc?.cached ?? 0}. Verified submissions: {catalog?.submissions?.verified ?? 0}.
        </p>
      </section>
    </div>
  );
}
