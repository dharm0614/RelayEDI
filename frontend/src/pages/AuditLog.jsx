import { useEffect, useState } from "react";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";
import { isOrgAdmin } from "../lib/roles.js";

export default function AuditLog() {
  const { org, role } = useAuth();
  const [rows, setRows] = useState([]);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!org || !isOrgAdmin(role)) return undefined;
    let cancelled = false;
    endpoints
      .audit(org.id)
      .then((data) => {
        if (!cancelled) setRows(data.logs || []);
      })
      .catch((e) => {
        if (!cancelled) setErr(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [org, role]);

  if (!isOrgAdmin(role)) {
    return <p className="text-sm text-neutral-600">Audit logs are visible to owners and admins only.</p>;
  }

  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-neutral-900">Compliance</p>
        <h1 className="text-3xl font-semibold">Audit log</h1>
        <p className="text-sm text-neutral-600">Append-only record of mutations in this organization.</p>
      </div>
      {err ? <p className="text-sm text-rose-800">{err}</p> : null}
      <div className="overflow-x-auto rounded-2xl border border-neutral-200 bg-white">
        <table className="min-w-[720px] w-full text-left text-sm">
          <thead className="bg-black text-white">
            <tr>
              <th className="px-4 py-3">When</th>
              <th className="px-4 py-3">Who</th>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Resource</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-[#e5e5e5]">
                <td className="px-4 py-2">{new Date(r.created_at).toLocaleString()}</td>
                <td className="px-4 py-2">{r.email || r.user_id || "system"}</td>
                <td className="px-4 py-2">{r.action}</td>
                <td className="px-4 py-2 font-mono text-xs">{r.resource_id || "—"}</td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-neutral-500">
                  No events yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
