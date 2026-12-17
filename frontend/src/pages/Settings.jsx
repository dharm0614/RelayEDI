import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";
import { isOrgAdmin } from "../lib/roles.js";

export default function Settings() {
  const { org, role, stores } = useAuth();
  const canAdmin = isOrgAdmin(role);
  const [tab, setTab] = useState("members");
  const [members, setMembers] = useState([]);
  const [keys, setKeys] = useState([]);
  const [hooks, setHooks] = useState([]);
  const [billing, setBilling] = useState(null);
  const [invite, setInvite] = useState({ email: "", store_id: "", role: "store_manager" });
  const [keyName, setKeyName] = useState("POS integration");
  const [newKey, setNewKey] = useState("");
  const [hook, setHook] = useState({ url: "https://example.com/hooks/relay", events: "invoice_processed" });
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function load() {
    if (!org || !canAdmin) return;
    const [m, k, w, b] = await Promise.all([
      endpoints.members(org.id),
      endpoints.keys(org.id),
      endpoints.webhooks(org.id),
      endpoints.billing(org.id),
    ]);
    setMembers(m.members);
    setKeys(k.keys);
    setHooks(w.webhooks);
    setBilling(b);
  }

  useEffect(() => {
    load().catch((e) => setErr(e.message));
  }, [org?.id, canAdmin]);

  if (!canAdmin) {
    return (
      <p className="text-sm text-neutral-600">
        Settings are limited to owners and admins. Ask your wholesaler to invite you with an admin role.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-neutral-900">Organization</p>
        <h1 className="text-3xl font-semibold">Members, billing, integrations</h1>
      </div>
      <div className="flex flex-wrap gap-2">
        {["members", "billing", "systems", "keys", "webhooks", "matching", "aliases", "catalog", "audit"].map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`rounded-full px-4 py-2 text-sm ${tab === t ? "bg-black text-white" : "border border-neutral-200"}`}
          >
            {t}
          </button>
        ))}
      </div>
      {err ? <p className="text-sm text-rose-800">{err}</p> : null}
      {msg ? <p className="text-sm text-emerald-800">{msg}</p> : null}

      {tab === "members" ? (
        <section className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-5">
          <form
            className="grid gap-2 sm:grid-cols-4"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const data = await endpoints.invite(org.id, {
                  email: invite.email,
                  role: invite.role,
                  store_id: invite.role === "admin" ? undefined : Number(invite.store_id || stores[0]?.id),
                });
                setMsg(data.invite?.invite_url ? `Invite sent. ${data.invite.invite_url}` : "Invite sent.");
                load();
              } catch (ex) {
                setErr(ex.message);
              }
            }}
          >
            <input
              className="rounded-xl border px-3 py-2 text-sm"
              placeholder="email"
              value={invite.email}
              onChange={(e) => setInvite({ ...invite, email: e.target.value })}
            />
            <select
              className="rounded-xl border px-3 py-2 text-sm"
              value={invite.store_id}
              onChange={(e) => setInvite({ ...invite, store_id: e.target.value })}
            >
              {stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                </option>
              ))}
            </select>
            <select
              className="rounded-xl border px-3 py-2 text-sm"
              value={invite.role}
              onChange={(e) => setInvite({ ...invite, role: e.target.value })}
            >
              <option value="store_manager">store manager</option>
              <option value="rep">distributor rep</option>
              <option value="accountant">accountant</option>
              <option value="admin">admin</option>
            </select>
            <button type="submit" className="rounded-xl bg-black text-sm text-white">
              Invite
            </button>
          </form>
          <ul className="divide-y divide-[#e5e5e5] text-sm">
            {members.map((m) => (
              <li key={m.id} className="flex items-center justify-between py-2">
                <span>
                  {m.email} · {m.role}
                  {Array.isArray(m.stores) && m.stores.length
                    ? ` · ${m.stores.map((s) => s.name).join(", ")}`
                    : ""}
                </span>
                {m.role !== "owner" ? (
                  <button
                    type="button"
                    className="text-rose-800"
                    onClick={async () => {
                      await endpoints.removeMember(org.id, m.user_id);
                      load();
                    }}
                  >
                    Remove
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tab === "billing" ? (
        <section className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5 text-sm">
          <p>{billing?.billing_message || billing?.billing?.message || "Each store is billed separately at $100/month."}</p>
          <p>
            Active store subscriptions: <strong>{billing?.usage?.active_store_subscriptions ?? 0}</strong>
          </p>
          <ul className="divide-y">
            {(billing?.stores || []).map((store) => (
              <li key={store.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  {store.name} · <span className="capitalize">{store.subscription_status || "none"}</span>
                </span>
                <Link to={`/stores/${store.id}/billing`} className="font-semibold text-neutral-900 underline">
                  {store.subscription_status === "active" ? "Manage billing" : "Activate subscription for this store"}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tab === "systems" ? (
        <section className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5 text-sm">
          <p>Each store can download a CSV, download EDI, or email the ABC store file.</p>
          <ul className="divide-y">
            {stores.map((store) => (
              <li key={store.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  {store.name} · <span className="capitalize">{store.connected_pos_system || store.pos_system || "modisoft"}</span>
                </span>
                <Link to={`/app/stores/${store.id}/systems`} className="font-semibold text-neutral-900 underline">
                  Manage connection
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tab === "keys" ? (
        <section className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-5">
          <form
            className="flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const data = await endpoints.createKey(org.id, {
                name: keyName,
                permissions: ["read_invoices", "write_inventory", "read_analytics"],
              });
              setNewKey(data.secret);
              setMsg(data.warning || "Copy this key now. It will not be shown again.");
              load();
            }}
          >
            <input className="flex-1 rounded-xl border px-3 py-2 text-sm" value={keyName} onChange={(e) => setKeyName(e.target.value)} />
            <button type="submit" className="rounded-xl bg-black px-4 text-sm text-white">
              Create key
            </button>
          </form>
          {newKey ? <code className="block break-all rounded-xl bg-white p-3 text-xs">{newKey}</code> : null}
          <ul className="divide-y text-sm">
            {keys.map((k) => (
              <li key={k.id} className="flex justify-between py-2">
                <span>
                  {k.name} · {(k.permissions || []).join(", ")}
                </span>
                {!k.revoked_at ? (
                  <button
                    type="button"
                    className="text-rose-800"
                    onClick={async () => {
                      await endpoints.revokeKey(org.id, k.id);
                      load();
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

      {tab === "webhooks" ? (
        <section className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-5">
          <form
            className="grid gap-2 sm:grid-cols-3"
            onSubmit={async (e) => {
              e.preventDefault();
              await endpoints.createWebhook(org.id, {
                url: hook.url,
                events: hook.events.split(",").map((x) => x.trim()),
              });
              setMsg("Webhook registered.");
              load();
            }}
          >
            <input
              className="rounded-xl border px-3 py-2 text-sm sm:col-span-2"
              value={hook.url}
              onChange={(e) => setHook({ ...hook, url: e.target.value })}
            />
            <input
              className="rounded-xl border px-3 py-2 text-sm"
              value={hook.events}
              onChange={(e) => setHook({ ...hook, events: e.target.value })}
            />
            <button type="submit" className="rounded-xl bg-black px-4 py-2 text-sm text-white">
              Register
            </button>
          </form>
          <ul className="divide-y text-sm">
            {hooks.map((h) => (
              <li key={h.id} className="flex justify-between py-2">
                <span className="truncate">{h.url}</span>
                <button
                  type="button"
                  className="text-rose-800"
                  onClick={async () => {
                    await endpoints.deleteWebhook(org.id, h.id);
                    load();
                  }}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="rounded-full border px-4 py-2 text-sm"
            onClick={async () => {
              await endpoints.testWebhook({ org_id: org.id, event: "invoice_processed" });
              setMsg("Test payload queued.");
            }}
          >
            Send test payload
          </button>
        </section>
      ) : null}

      {tab === "catalog" ? (
        <CatalogTab orgId={org.id} onMsg={setMsg} onErr={setErr} />
      ) : null}
      {tab === "matching" ? (
        <MatchingTab orgId={org.id} onMsg={setMsg} onErr={setErr} />
      ) : null}
      {tab === "aliases" ? (
        <AliasesTab orgId={org.id} onMsg={setMsg} onErr={setErr} />
      ) : null}
      {tab === "audit" ? (
        <AuditTab orgId={org.id} onMsg={setMsg} onErr={setErr} />
      ) : null}
    </div>
  );
}

function CatalogTab({ orgId, onMsg, onErr }) {
  const [csv, setCsv] = useState("");
  const [source, setSource] = useState("supplier_jumex");
  const [busy, setBusy] = useState(false);
  const [quality, setQuality] = useState(null);
  const [health, setHealth] = useState(null);
  const [failures, setFailures] = useState([]);
  const [distributor, setDistributor] = useState("");
  const [distributors, setDistributors] = useState([]);
  const [distFile, setDistFile] = useState(null);

  async function loadQuality() {
    try {
      const data = await endpoints.catalogQuality(orgId);
      setQuality(data.report);
      const healthData = await endpoints.catalogHealth(orgId).catch(() => null);
      if (healthData) setHealth(healthData);
      const failData = await endpoints.catalogValidationFailures(orgId, { limit: 8 }).catch(() => null);
      if (failData) setFailures(failData.rows || []);
      const dist = await endpoints.distributors().catch(() => null);
      if (dist) setDistributors(dist.distributors || []);
    } catch (e) {
      onErr(e.message);
    }
  }

  return (
    <section className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-5">
      <div>
        <h2 className="text-lg font-semibold">Supplier catalog</h2>
        <p className="mt-1 text-sm text-neutral-600">
          Paste a CSV with gtin, product_name, size, and flavor. We store only the barcodes the supplier printed. Unmatched invoice lines are rematched after import.
        </p>
      </div>
      <div className="rounded-xl border border-neutral-200 p-4">
        <h3 className="text-sm font-semibold">Distributor item file (CSV or XLSX)</h3>
        <p className="mt-1 text-sm text-neutral-600">
          Columns: item number, description, pack/size, UPC. Conflicts with existing rows are flagged for review instead of overwritten. Aliases apply to every store on that distributor.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <input
            className="rounded-xl border px-3 py-2 text-sm"
            placeholder="Distributor name or id"
            list="distributor-names"
            value={distributor}
            onChange={(e) => setDistributor(e.target.value)}
          />
          <datalist id="distributor-names">
            {distributors.map((row) => (
              <option key={row.id} value={row.supplier_name}>
                {row.id}
              </option>
            ))}
          </datalist>
          <input
            type="file"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => setDistFile(e.target.files?.[0] || null)}
          />
        </div>
        <button
          type="button"
          disabled={busy || !distributor.trim() || !distFile}
          className="mt-3 rounded-xl bg-black px-4 py-2 text-sm text-white disabled:opacity-60"
          onClick={async () => {
            setBusy(true);
            onErr("");
            try {
              const data = await endpoints.importDistributorFile(distributor.trim(), distFile, {
                distributor_name: distributor.trim(),
                rematch: true,
              });
              onMsg(data.message);
              setDistFile(null);
              loadQuality();
            } catch (e) {
              onErr(e.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Importing…" : "Import distributor items"}
        </button>
      </div>
      <label className="block text-sm">
        Source tag
        <input
          className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
          value={source}
          onChange={(e) => setSource(e.target.value)}
        />
      </label>
      <textarea
        className="h-40 w-full rounded-xl border px-3 py-2 font-mono text-xs"
        placeholder={"gtin,product_name,brand,size,flavor\n7501013100990,Jumex Coconut Pineapple Nectar,Jumex,500ml,coco pina"}
        value={csv}
        onChange={(e) => setCsv(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || !csv.trim()}
          className="rounded-xl bg-black px-4 py-2 text-sm text-white disabled:opacity-60"
          onClick={async () => {
            setBusy(true);
            onErr("");
            try {
              const data = await endpoints.importSupplierCatalog(orgId, { csv, source, filename: "paste.csv" });
              onMsg(data.message);
              setCsv("");
              loadQuality();
            } catch (e) {
              onErr(e.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Importing…" : "Import and rematch"}
        </button>
        <button
          type="button"
          className="rounded-xl border px-4 py-2 text-sm"
          onClick={loadQuality}
        >
          Catalog quality
        </button>
      </div>
      {quality ? (
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div>Missing size: {quality.missing_size?.count ?? 0}</div>
          <div>Beverages without flavor: {quality.beverages_without_flavor ?? 0}</div>
          <div>Alias rows: {quality.alias_coverage?.aliases ?? 0}</div>
          <div>Unmatched invoice lines: {quality.unmatched_invoice_lines?.length ?? 0}</div>
        </dl>
      ) : null}
      {health ? (
        <div className="rounded-2xl bg-[#f7f1e8] p-3 text-sm">
          Data quality score: {health.data_quality_score}%
          {health.counts ? (
            <div className="mt-1 text-neutral-600">
              Invalid barcodes {health.counts.invalid_barcode} · Garbage sizes {health.counts.garbage_size} ·
              Null brands {health.counts.null_brand}
            </div>
          ) : null}
        </div>
      ) : null}
      {failures.length ? (
        <div>
          <h3 className="text-sm font-semibold">Validation failures for review</h3>
          <ul className="mt-2 space-y-1 text-xs text-neutral-600">
            {failures.map((row) => (
              <li key={row.id}>
                {row.failure_type}: {row.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function MatchingTab({ orgId, onMsg, onErr }) {
  const [data, setData] = useState(null);
  const [region, setRegion] = useState("Mexico");
  const [categories, setCategories] = useState(["beverages"]);
  const [barcode, setBarcode] = useState(true);
  const [catalogs, setCatalogs] = useState(true);
  const [fromUnit, setFromUnit] = useState("cups");
  const [toUnit, setToUnit] = useState("ml");
  const [factor, setFactor] = useState("236.588");
  const [tol, setTol] = useState("3");

  async function load() {
    const next = await endpoints.matching(orgId);
    setData(next);
    setRegion(next.prefs?.region || "Mexico");
    setCategories(next.prefs?.categories || ["beverages"]);
    setBarcode(next.prefs?.barcode_scanning !== false);
    setCatalogs(next.prefs?.supplier_catalogs !== false);
  }

  useEffect(() => {
    load().catch((e) => onErr(e.message));
  }, [orgId]);

  if (!data) return <p className="text-sm text-neutral-600">Loading matching settings…</p>;

  const names = [...new Set((data.categories || []).map((row) => row.category_name))];
  const regions = [...new Set((data.categories || []).map((row) => row.region))];

  return (
    <section className="space-y-5">
      <div className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-lg font-semibold">Catalog settings</h2>
        <label className="block text-sm">
          Region
          <select className="mt-1 w-full rounded-xl border px-3 py-2" value={region} onChange={(e) => setRegion(e.target.value)}>
            {regions.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <div>
          <p className="text-sm font-medium">Categories</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {names.map((name) => {
              const on = categories.includes(name);
              return (
                <button
                  key={name}
                  type="button"
                  className={`rounded-full px-3 py-1 text-sm ${on ? "bg-black text-white" : "border"}`}
                  onClick={() =>
                    setCategories((prev) => (on ? prev.filter((item) => item !== name) : [...prev, name]))
                  }
                >
                  {name.replace(/_/g, " ")}
                </button>
              );
            })}
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={barcode} onChange={(e) => setBarcode(e.target.checked)} />
          User barcode scanning
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={catalogs} onChange={(e) => setCatalogs(e.target.checked)} />
          Supplier catalogs
        </label>
        <button
          type="button"
          className="rounded-xl bg-black px-4 py-2 text-sm text-white"
          onClick={async () => {
            try {
              await endpoints.saveMatching(orgId, {
                completed: true,
                region,
                categories,
                barcode_scanning: barcode,
                supplier_catalogs: catalogs,
              });
              onMsg("Matching settings saved.");
              load();
            } catch (e) {
              onErr(e.message);
            }
          }}
        >
          Save matching
        </button>
      </div>

      <div className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-lg font-semibold">Suppliers for {region}</h2>
        <ul className="divide-y text-sm">
          {(data.suppliers || []).map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium">{row.supplier_name}</span>
                <span className="ml-2 text-neutral-500">{(row.categories || []).join(", ")}</span>
                {row.api_available ? <span className="ml-2 text-neutral-900">API</span> : null}
              </span>
              <button
                type="button"
                className={`rounded-full px-3 py-1 text-xs ${row.enabled ? "bg-black text-white" : "border"}`}
                onClick={async () => {
                  await endpoints.setSupplierEnabled(orgId, row.id, !row.enabled);
                  load();
                }}
              >
                {row.enabled ? "Enabled" : "Disabled"}
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5">
        <h2 className="text-lg font-semibold">Size conversions</h2>
        <p className="text-sm text-neutral-600">
          Override a default for this store. Printed pack size is still the source of truth; conversions only decide
          whether two printed sizes are equivalent.
        </p>
        <form
          className="grid gap-2 sm:grid-cols-5"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await endpoints.createSizeConversion(orgId, {
                from_unit: fromUnit,
                to_unit: toUnit,
                region,
                conversion_factor: Number(factor),
                tolerance_percent: Number(tol),
              });
              onMsg("Size conversion saved.");
              load();
            } catch (ex) {
              onErr(ex.message);
            }
          }}
        >
          <input className="rounded-xl border px-3 py-2 text-sm" value={fromUnit} onChange={(e) => setFromUnit(e.target.value)} placeholder="from" />
          <input className="rounded-xl border px-3 py-2 text-sm" value={toUnit} onChange={(e) => setToUnit(e.target.value)} placeholder="to" />
          <input className="rounded-xl border px-3 py-2 text-sm" value={factor} onChange={(e) => setFactor(e.target.value)} placeholder="factor" />
          <input className="rounded-xl border px-3 py-2 text-sm" value={tol} onChange={(e) => setTol(e.target.value)} placeholder="tolerance %" />
          <button type="submit" className="rounded-xl bg-black text-sm text-white">
            Add override
          </button>
        </form>
        <ul className="divide-y text-sm">
          {(data.conversions || []).map((row) => (
            <li key={row.id} className="flex items-center justify-between py-2">
              <span>
                1 {row.from_unit} = {row.conversion_factor} {row.to_unit} ({row.region}, {row.tolerance_percent}%)
              </span>
              {row.organization_id ? (
                <button
                  type="button"
                  className="text-rose-800"
                  onClick={async () => {
                    await endpoints.deleteSizeConversion(orgId, row.id);
                    load();
                  }}
                >
                  Remove
                </button>
              ) : (
                <span className="text-neutral-500">system</span>
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function AliasesTab({ orgId, onMsg, onErr }) {
  const [aliases, setAliases] = useState([]);
  const [category, setCategory] = useState("beverages");
  const [region, setRegion] = useState("Mexico");
  const [form, setForm] = useState({
    alias_type: "flavor",
    source_value: "",
    target_value: "",
    priority: 1,
  });

  async function load() {
    const data = await endpoints.aliasRules(orgId, { category, region });
    setAliases(data.aliases || []);
  }

  useEffect(() => {
    load().catch((e) => onErr(e.message));
  }, [orgId, category, region]);

  return (
    <section className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-5">
      <div>
        <h2 className="text-lg font-semibold">Alias rules</h2>
        <p className="mt-1 text-sm text-neutral-600">
          Applied at ingest and during matching. Search uses both the invoice spelling and the catalog spelling.
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <select className="rounded-xl border px-3 py-2 text-sm" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="beverages">beverages</option>
          <option value="snacks">snacks</option>
          <option value="frozen_foods">frozen_foods</option>
          <option value="dairy">dairy</option>
        </select>
        <select className="rounded-xl border px-3 py-2 text-sm" value={region} onChange={(e) => setRegion(e.target.value)}>
          <option>Mexico</option>
          <option>USA</option>
          <option>Brazil</option>
          <option>Europe</option>
        </select>
      </div>
      <form
        className="grid gap-2 sm:grid-cols-5"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await endpoints.createAliasRule(orgId, { ...form, category, region });
            setForm({ ...form, source_value: "", target_value: "" });
            onMsg("Alias rule added.");
            load();
          } catch (ex) {
            onErr(ex.message);
          }
        }}
      >
        <select
          className="rounded-xl border px-3 py-2 text-sm"
          value={form.alias_type}
          onChange={(e) => setForm({ ...form, alias_type: e.target.value })}
        >
          {["flavor", "brand", "spelling", "size", "code", "subregion"].map((item) => (
            <option key={item}>{item}</option>
          ))}
        </select>
        <input
          className="rounded-xl border px-3 py-2 text-sm"
          placeholder="from (fresa)"
          value={form.source_value}
          onChange={(e) => setForm({ ...form, source_value: e.target.value })}
        />
        <input
          className="rounded-xl border px-3 py-2 text-sm"
          placeholder="to (strawberry)"
          value={form.target_value}
          onChange={(e) => setForm({ ...form, target_value: e.target.value })}
        />
        <input
          className="rounded-xl border px-3 py-2 text-sm"
          type="number"
          min="1"
          max="10"
          value={form.priority}
          onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })}
        />
        <button type="submit" className="rounded-xl bg-black text-sm text-white">
          Add rule
        </button>
      </form>
      <ul className="divide-y text-sm">
        {aliases.map((row) => (
          <li key={row.id} className="flex items-center justify-between py-2">
            <span>
              <span className="font-medium">{row.alias_type}</span> {row.source_value} → {row.target_value}
              <span className="ml-2 text-neutral-500">p{row.priority}{row.organization_id ? "" : " · system"}</span>
            </span>
            {row.organization_id ? (
              <button
                type="button"
                className="text-rose-800"
                onClick={async () => {
                  await endpoints.deleteAliasRule(orgId, row.id);
                  load();
                }}
              >
                Delete
              </button>
            ) : (
              <span className="text-neutral-500">{row.active ? "system" : "off"}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function AuditTab({ orgId, onMsg, onErr }) {
  const [report, setReport] = useState(null);
  const [category, setCategory] = useState("beverages");
  const [region, setRegion] = useState("Mexico");
  const [severities, setSeverities] = useState(["critical", "warning", "info"]);
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    try {
      const data = await endpoints.auditQuality(orgId, { category, region });
      setReport(data.report);
    } catch (e) {
      onErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    load();
  }, [orgId, category, region]);

  function download() {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `audit-${category}-${region}.json`;
    link.click();
    URL.revokeObjectURL(url);
    onMsg("Audit report downloaded.");
  }

  return (
    <section className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-5">
      <div>
        <h2 className="text-lg font-semibold">Audit dashboard</h2>
        <p className="mt-1 text-sm text-neutral-600">
          Rules change by category. Critical findings block a clean catalog; warnings are recommended fields.
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <select className="rounded-xl border px-3 py-2 text-sm" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="beverages">beverages</option>
          <option value="snacks">snacks</option>
          <option value="frozen_foods">frozen_foods</option>
          <option value="dairy">dairy</option>
        </select>
        <select className="rounded-xl border px-3 py-2 text-sm" value={region} onChange={(e) => setRegion(e.target.value)}>
          <option>Mexico</option>
          <option>USA</option>
          <option>Brazil</option>
        </select>
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        {["critical", "warning", "info"].map((item) => (
          <label key={item} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={severities.includes(item)}
              onChange={() =>
                setSeverities((prev) => (prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item]))
              }
            />
            {item}
          </label>
        ))}
        <button
          type="button"
          className="rounded-full border px-3 py-1"
          onClick={async () => {
            await endpoints.saveMatching(orgId, { audit_severities: severities });
            onMsg("Audit severities saved.");
            load();
          }}
        >
          Save severities
        </button>
        <button type="button" className="rounded-full border px-3 py-1" onClick={download} disabled={!report}>
          Export report
        </button>
      </div>
      {busy && !report ? <p className="text-sm text-neutral-600">Running audit…</p> : null}
      {report ? (
        <div className="space-y-3 text-sm">
          <p>
            {report.rules_applied} rules · {report.critical_count} critical · {report.warning_count} warning ·{" "}
            {report.unmatched_invoice_lines?.length || 0} unmatched lines
          </p>
          <ul className="divide-y">
            {(report.findings || []).map((row) => (
              <li key={row.rule_id} className="py-2">
                <span className="font-medium capitalize">{row.severity}</span> · {row.message}: {row.count}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
