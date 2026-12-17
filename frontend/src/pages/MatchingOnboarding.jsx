import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { endpoints } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";

const REGION_OPTIONS = ["Mexico", "USA", "Brazil", "Europe", "Other"];
const CATEGORY_OPTIONS = [
  { id: "beverages", label: "Beverages" },
  { id: "snacks", label: "Snacks" },
  { id: "frozen_foods", label: "Frozen foods" },
  { id: "dairy", label: "Dairy" },
  { id: "meat", label: "Meat" },
  { id: "bakery", label: "Bakery" },
];

export default function MatchingOnboarding() {
  const { org, refresh } = useAuth();
  const navigate = useNavigate();
  const [framework, setFramework] = useState({ categories: [], suppliers: [], regions: REGION_OPTIONS });
  const [region, setRegion] = useState("Mexico");
  const [categories, setCategories] = useState(["beverages"]);
  const [barcodeScanning, setBarcodeScanning] = useState(true);
  const [supplierCatalogs, setSupplierCatalogs] = useState(true);
  const [enabledSuppliers, setEnabledSuppliers] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    endpoints
      .matchingFramework()
      .then((data) => {
        setFramework(data);
        const regions = data.regions?.length ? data.regions : REGION_OPTIONS;
        if (!regions.includes(region) && regions[0]) setRegion(regions[0]);
      })
      .catch((e) => setErr(e.message));
  }, []);

  const regionSuppliers = useMemo(
    () => (framework.suppliers || []).filter((row) => row.region === region),
    [framework.suppliers, region]
  );

  useEffect(() => {
    setEnabledSuppliers(regionSuppliers.map((row) => row.id));
  }, [regionSuppliers]);

  function toggleCategory(id) {
    setCategories((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  async function save() {
    if (!org?.id) return;
    if (!categories.length) {
      setErr("Pick at least one product category.");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await endpoints.saveMatching(org.id, {
        completed: true,
        region,
        categories,
        barcode_scanning: barcodeScanning,
        supplier_catalogs: supplierCatalogs,
        enabled_supplier_ids: supplierCatalogs ? enabledSuppliers : [],
      });
      await refresh();
      navigate("/app", { replace: true });
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-neutral-900">Set up matching</p>
        <h1 className="text-3xl font-semibold">Which products do you receive?</h1>
        <p className="mt-2 text-sm text-neutral-600">
          Relay matches invoice lines to real catalog barcodes for the region and categories you sell. You can
          change this later in Settings.
        </p>
      </div>

      <section className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5">
        <label className="block text-sm font-medium">
          What region are you in?
          <select
            className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
            value={region}
            onChange={(e) => setRegion(e.target.value)}
          >
            {[...new Set([...REGION_OPTIONS, ...(framework.regions || [])])].map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5">
        <p className="text-sm font-medium">What product categories?</p>
        <div className="grid grid-cols-2 gap-2">
          {CATEGORY_OPTIONS.map((item) => {
            const on = categories.includes(item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => toggleCategory(item.id)}
                className={`rounded-2xl border px-3 py-3 text-left text-sm ${
                  on ? "border-black bg-black text-white" : "border-neutral-200 bg-white"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </section>

      <section className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5 text-sm">
        <p className="font-medium">Enable user barcode scanning?</p>
        <p className="text-neutral-600">Unmatched lines can be saved by scanning the pack barcode.</p>
        <div className="flex gap-2">
          <Toggle on={barcodeScanning} yes={() => setBarcodeScanning(true)} no={() => setBarcodeScanning(false)} />
        </div>
      </section>

      <section className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5 text-sm">
        <p className="font-medium">Enable supplier catalogs?</p>
        <p className="text-neutral-600">
          We will include these suppliers when requesting GTIN catalogs for {region}.
        </p>
        <Toggle on={supplierCatalogs} yes={() => setSupplierCatalogs(true)} no={() => setSupplierCatalogs(false)} />
        {supplierCatalogs ? (
          regionSuppliers.length ? (
            <ul className="divide-y divide-[#e5e5e5]">
              {regionSuppliers.map((row) => {
                const on = enabledSuppliers.includes(row.id);
                return (
                  <li key={row.id} className="flex items-center justify-between py-2">
                    <span>
                      <span className="font-medium">{row.supplier_name}</span>
                      <span className="ml-2 text-neutral-500">{(row.categories || []).join(", ")}</span>
                    </span>
                    <button
                      type="button"
                      className={`rounded-full px-3 py-1 text-xs ${on ? "bg-black text-white" : "border"}`}
                      onClick={() =>
                        setEnabledSuppliers((prev) =>
                          on ? prev.filter((id) => id !== row.id) : [...prev, row.id]
                        )
                      }
                    >
                      {on ? "On" : "Off"}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-neutral-600">No seeded suppliers for this region yet. You can add them later.</p>
          )
        ) : null}
      </section>

      {err ? <p className="text-sm text-rose-800">{err}</p> : null}
      <button
        type="button"
        disabled={busy}
        onClick={save}
        className="w-full rounded-full bg-black px-4 py-3 text-sm font-semibold text-white disabled:opacity-60"
      >
        {busy ? "Saving…" : "Start matching invoices"}
      </button>
    </div>
  );
}

function Toggle({ on, yes, no }) {
  return (
    <div className="flex gap-2">
      <button type="button" onClick={yes} className={`rounded-full px-4 py-1.5 ${on ? "bg-black text-white" : "border"}`}>
        Yes
      </button>
      <button type="button" onClick={no} className={`rounded-full px-4 py-1.5 ${!on ? "bg-black text-white" : "border"}`}>
        No
      </button>
    </div>
  );
}
