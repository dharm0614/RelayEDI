import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";

export default function OrgDashboard() {
  const { org, stores, role } = useAuth();
  const [summary, setSummary] = useState(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!org?.id) return;
    endpoints
      .summary(org.id)
      .then((data) => setSummary(data.summary))
      .catch((e) => setErr(e.message));
  }, [org?.id]);

  const matchPct = Math.round((summary?.upc_match_rate || 0) * 100);
  const cards = [
    ["Stores", summary?.store_count ?? stores.length],
    ["Invoices this month", summary?.invoices_this_month ?? 0],
    ["UPC match rate", `${matchPct}%`],
    ["MRR", summary?.mrr_cents ? `$${(summary.mrr_cents / 100).toFixed(0)}` : "$0"],
  ];

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-neutral-900">Wholesaler overview</p>
        <h2 className="mt-1 text-3xl font-semibold">Operations for {org?.name}</h2>
        <p className="mt-2 text-sm text-neutral-600">
          Plan {org?.tier || "starter"} · subscription {org?.subscription_status || "none"} · role {role}
        </p>
      </div>
      {err ? <p className="text-sm text-rose-800">{err}</p> : null}
      {stores.some((s) => s.subscription_status !== "active") ? (
        <div className="rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-sm">
          {stores.filter((s) => s.subscription_status !== "active").map((s) => (
            <p key={s.id}>
              {s.name} is not subscribed.{" "}
              <Link to={`/stores/${s.id}/billing`} className="font-semibold underline">
                Activate subscription for this store
              </Link>
            </p>
          ))}
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([label, value]) => (
          <div key={label} className="rounded-2xl border border-neutral-200 bg-white px-4 py-3">
            <p className="text-xs uppercase tracking-wide text-neutral-500">{label}</p>
            <p className="mt-1 text-2xl font-semibold">{value}</p>
          </div>
        ))}
      </div>
      <div className="btn-row flex flex-wrap gap-2">
        <Link to="/app/upload" className="btn btn-primary sm:w-auto">
          Upload invoice
        </Link>
        <Link to="/app/stores" className="btn btn-secondary sm:w-auto">
          Manage stores
        </Link>
        <Link to="/app/analytics" className="btn btn-secondary sm:w-auto">
          Analytics
        </Link>
      </div>
    </div>
  );
}
