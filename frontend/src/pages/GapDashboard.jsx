import { useEffect, useState } from "react";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";

export default function GapDashboard() {
  const { org } = useAuth();
  const [report, setReport] = useState(null);
  const [review, setReview] = useState([]);
  const [decodes, setDecodes] = useState([]);
  const [conflicts, setConflicts] = useState([]);
  const [assign, setAssign] = useState({});
  const [search, setSearch] = useState({});
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function load() {
    if (!org?.id) return;
    const [gaps, queue, conf] = await Promise.all([
      endpoints.gapReport(org.id, { days: 7 }).catch((e) => {
        setErr(e.message);
        return { groups: [], total_lines: 0 };
      }),
      endpoints.gtinReview(org.id),
      endpoints.catalogConflicts(org.id).catch(() => ({ conflicts: [] })),
    ]);
    setReport(gaps);
    setReview(queue.review || []);
    setDecodes(queue.harvest_decodes || []);
    setConflicts(conf.conflicts || []);
  }

  useEffect(() => {
    load().catch((e) => setErr(e.message));
  }, [org?.id]);

  async function assignGtin(line, gtin) {
    setErr("");
    const data = await endpoints.assignGapGtin(org.id, {
      item_name: line.item_name,
      size: line.product_size,
      sku: line.sku,
      gtin,
      distributor_name: line.distributor_name,
    });
    setMsg(`Assigned ${gtin}. Rematched ${data.rematched || 0} invoice lines.`);
    setAssign({});
    await load();
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-neutral-500">Admin</p>
          <h1 className="text-3xl font-semibold">Unmatched gaps</h1>
          <p className="text-sm text-neutral-600">
            Last 7 days · {report?.total_lines || 0} unmatched lines. Assign a GTIN once and it applies to every store on that distributor.
          </p>
        </div>
        {org?.id ? (
          <button
            type="button"
            className="btn btn-outline sm:w-auto"
            onClick={async () => {
              try {
                const blob = await endpoints.exportGapsCsv(org.id, { days: 7 });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = "unmatched-gaps.csv";
                a.click();
                URL.revokeObjectURL(url);
              } catch (e) {
                setErr(e.message);
              }
            }}
          >
            Export CSV
          </button>
        ) : null}
      </div>
      {err ? <p className="text-sm text-rose-800">{err}</p> : null}
      {msg ? <p className="text-sm text-emerald-800">{msg}</p> : null}

      {(report?.groups || []).map((group) => (
        <section key={group.distributor_name} className="rounded-2xl border border-neutral-200 bg-white p-5">
          <h2 className="text-lg font-semibold">
            {group.distributor_name}{" "}
            <span className="text-sm font-normal text-neutral-500">{group.unmatched} lines</span>
          </h2>
          <ul className="mt-3 divide-y text-sm">
            {group.lines.map((line) => {
              const key = `${group.distributor_name}|${line.item_name}|${line.sku || ""}`;
              return (
                <li key={key} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div>
                    <p className="font-medium">{line.item_name}</p>
                    <p className="text-neutral-500">
                      {line.product_size || "no size"}
                      {line.sku ? ` · item ${line.sku}` : ""} · {line.line_count} lines · {line.store_count} stores
                    </p>
                  </div>
                  <form
                    className="flex flex-wrap gap-2"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      try {
                        await assignGtin({ ...line, distributor_name: group.distributor_name }, assign[key]);
                      } catch (ex) {
                        setErr(ex.message);
                      }
                    }}
                  >
                    <input
                      className="w-40 rounded-xl border px-3 py-2 text-sm"
                      placeholder="GTIN"
                      value={assign[key] || ""}
                      onChange={(e) => setAssign({ ...assign, [key]: e.target.value })}
                    />
                    <input
                      className="w-40 rounded-xl border px-3 py-2 text-sm"
                      placeholder="Search catalog"
                      value={search[key] || ""}
                      onChange={(e) => setSearch({ ...search, [key]: e.target.value })}
                    />
                    <button type="button" className="rounded-xl border px-3 py-2" onClick={async () => {
                      try {
                        const data = await endpoints.upcSearch({ q: search[key] || line.item_name, limit: 5 });
                        const hit = data.products?.[0];
                        if (hit?.upc) setAssign({ ...assign, [key]: hit.upc });
                        else setErr("No catalog hit. Type the GTIN.");
                      } catch (ex) {
                        setErr(ex.message);
                      }
                    }}>
                      Search
                    </button>
                    <button type="submit" className="rounded-xl bg-black px-3 py-2 text-white">
                      Assign GTIN
                    </button>
                  </form>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <section className="rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-lg font-semibold">Harvest / image review</h2>
        <p className="mt-1 text-sm text-neutral-600">Approve or reject decoded GTINs. Nothing is invented.</p>
        {decodes.length ? (
          <div className="mt-3 rounded-xl bg-neutral-50 p-3 text-sm">
            <p className="font-medium">Recent harvest decodes</p>
            <ul className="mt-2 space-y-2">
              {decodes.slice(0, 8).map((row) => (
                <li key={row.id}>
                  <span className="font-mono">{row.upc}</span>
                  <span className="block text-neutral-700">
                    {row.item_name || row.query_name || "Unnamed product"}
                    {row.brand ? ` · ${row.brand}` : ""}
                    {row.size ? ` · ${row.size}` : ""}
                  </span>
                  <span className="block text-xs text-neutral-500">{row.confirm_reason || row.source}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <ul className="mt-3 divide-y text-sm">
          {review.map((row) => (
            <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
              <div>
                <p className="font-mono text-sm">{row.upc}</p>
                <p className="mt-1 font-medium text-neutral-900">{row.item_name || "No product name from source"}</p>
                <p className="text-neutral-600">
                  Brand {row.brand || "—"} · Size {row.size || "—"}
                </p>
                <p className="text-xs text-neutral-500">
                  {row.source}
                  {row.query_name ? ` · queried as ${row.query_name}` : ""} · {row.status}
                </p>
                {row.conflicting || row.conflict_group ? (
                  <p className="mt-1 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-900">
                    Conflicting candidates — do not auto-accept. Compare name, brand, and size before choosing.
                    {row.conflict_group ? ` Group: ${row.conflict_group}` : ""}
                  </p>
                ) : null}
              </div>
              {row.status === "pending" ? (
                <span className="flex gap-2">
                  <button
                    type="button"
                    className="rounded-xl bg-black px-3 py-1 text-white"
                    onClick={async () => {
                      await endpoints.reviewGtin(org.id, row.id, { status: "accepted" });
                      await load();
                    }}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="rounded-xl border px-3 py-1"
                    onClick={async () => {
                      await endpoints.reviewGtin(org.id, row.id, { status: "rejected" });
                      await load();
                    }}
                  >
                    Reject
                  </button>
                </span>
              ) : null}
            </li>
          ))}
          {review.length === 0 ? <li className="py-4 text-neutral-500">No pending review rows.</li> : null}
        </ul>
      </section>

      <section className="rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-lg font-semibold">Distributor import conflicts</h2>
        <ul className="mt-3 divide-y text-sm">
          {conflicts.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                {row.distributor_name || "Distributor"} item {row.item_number} · incoming {row.incoming_gtin} vs existing {row.existing_gtin} · {row.reason}
              </span>
              {row.status === "pending" ? (
                <span className="flex gap-2">
                  <button
                    type="button"
                    className="rounded-xl bg-black px-3 py-1 text-white"
                    onClick={async () => {
                      await endpoints.resolveCatalogConflict(org.id, row.id, { status: "accepted" });
                      await load();
                    }}
                  >
                    Keep incoming
                  </button>
                  <button
                    type="button"
                    className="rounded-xl border px-3 py-1"
                    onClick={async () => {
                      await endpoints.resolveCatalogConflict(org.id, row.id, { status: "rejected" });
                      await load();
                    }}
                  >
                    Keep existing
                  </button>
                </span>
              ) : null}
            </li>
          ))}
          {conflicts.length === 0 ? <li className="py-4 text-neutral-500">No import conflicts.</li> : null}
        </ul>
      </section>
    </div>
  );
}
