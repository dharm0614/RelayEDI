import { useEffect, useMemo, useState } from "react";
import InvoiceUploader from "../components/InvoiceUploader.jsx";
import AppShell from "../components/AppShell.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import {
  downloadCsv,
  emailEdi,
  getInvoice,
  listInvoices,
  saveBlob,
  updateInvoiceItem,
  uploadInvoice,
} from "../api.js";

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function scoreTone(confidence) {
  if (confidence >= 0.8) return "bg-emerald-100 text-emerald-900";
  if (confidence >= 0.5) return "bg-neutral-200 text-neutral-900";
  return "bg-rose-100 text-rose-900";
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function Dashboard() {
  const { user, usage, refresh } = useAuth();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [invoice, setInvoice] = useState(null);
  const [recent, setRecent] = useState([]);
  const [previewUrl, setPreviewUrl] = useState("");
  const [saveState, setSaveState] = useState("");
  const [emailTo, setEmailTo] = useState(user?.email || "");

  async function refreshRecent() {
    try {
      const data = await listInvoices();
      setRecent(data.invoices || []);
    } catch {
      setRecent([]);
    }
  }

  useEffect(() => {
    refreshRecent();
  }, []);

  useEffect(() => {
    if (user?.email && !emailTo) setEmailTo(user.email);
  }, [user, emailTo]);

  const totals = useMemo(() => {
    const items = invoice?.items || [];
    const qty = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
    const cost = items.reduce((sum, item) => {
      const line = Number(item.total_price);
      if (Number.isFinite(line)) return sum + line;
      return sum + (Number(item.quantity) || 0) * (Number(item.unit_price) || 0);
    }, 0);
    const matched = items.filter((item) => item.upc).length;
    return { qty, cost, matched, count: items.length };
  }, [invoice]);

  async function handleFile(file, fileError) {
    if (fileError) {
      setError(fileError);
      setStatus("error");
      return;
    }
    if (!file) return;

    setError("");
    setBusy(true);
    setStatus("reading");
    setInvoice(null);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));

    try {
      setStatus("matching");
      const result = await uploadInvoice(file);
      setInvoice(result.invoice);
      setStatus("done");
      await refreshRecent();
      await refresh();
    } catch (err) {
      setError(err.message || "Could not process this invoice.");
      setStatus("error");
    } finally {
      setBusy(false);
    }
  }

  async function loadSaved(id) {
    setBusy(true);
    setError("");
    try {
      const data = await getInvoice(id);
      setInvoice(data.invoice);
      setStatus("done");
    } catch (err) {
      setError(err.message);
      setStatus("error");
    } finally {
      setBusy(false);
    }
  }

  async function onUpcChange(index, upc) {
    if (!invoice) return;
    const items = invoice.items.map((item, i) => (i === index ? { ...item, upc } : item));
    setInvoice({ ...invoice, items });
  }

  async function persistUpc(index, upc) {
    if (!invoice?.id) return;
    try {
      setSaveState("Saving UPC correction…");
      await updateInvoiceItem(invoice.id, { itemIndex: index, upc });
      setSaveState("UPC saved");
      setTimeout(() => setSaveState(""), 1600);
    } catch (err) {
      setSaveState(err.message);
    }
  }

  async function exportCsv() {
    if (!invoice?.id) return;
    const blob = await downloadCsv(invoice.id);
    saveBlob(`invoice-${invoice.id}.csv`, blob);
  }

  async function sendEmail() {
    if (!invoice?.id) return;
    try {
      setSaveState("Queueing EDI email…");
      const result = await emailEdi(invoice.id, emailTo);
      setSaveState(result.message);
    } catch (err) {
      setSaveState(err.message);
    }
  }

  return (
    <AppShell>
      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6">
        <section className="grid gap-3 sm:grid-cols-3">
          <UsageCard label="Subscription" value="Active · $100/mo" note={user?.store_name} />
          <UsageCard
            label="Invoices this month"
            value={String(usage?.invoices_this_month ?? 0)}
            note="Counted on this store only"
          />
          <UsageCard
            label="Invoice cost scanned"
            value={money(usage?.month_invoice_total ?? 0)}
            note="Sum of line totals"
          />
        </section>

        <InvoiceUploader disabled={busy} onFile={handleFile} />

        {status === "reading" || status === "matching" ? (
          <div className="rounded-2xl border border-neutral-200 bg-white px-5 py-4 text-sm">
            <p className="font-semibold">
              {status === "reading"
                ? "Reading the invoice."
                : "Matching line items to barcodes…"}
            </p>
          </div>
        ) : null}

        {status === "error" ? (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-950">
            <p className="font-semibold">Could not finish this invoice</p>
            <p className="mt-1">{error}</p>
          </div>
        ) : null}

        {invoice ? (
          <section className="space-y-4">
            <div className="flex flex-col gap-4 rounded-2xl border border-neutral-200 bg-white p-5 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-neutral-900">
                  Invoice ready
                </p>
                <h2 className="mt-1 text-xl font-semibold">{invoice.supplier_name || "Unknown supplier"}</h2>
                <p className="mt-1 text-sm text-neutral-600">
                  Invoice {invoice.invoice_number || "—"} · {formatDate(invoice.invoice_date)} ·{" "}
                  {totals.matched}/{totals.count} items matched
                </p>
                {saveState ? <p className="mt-2 text-xs text-neutral-900">{saveState}</p> : null}
              </div>
              <div className="flex flex-wrap items-end gap-3 text-sm">
                <Stat label="Lines" value={String(totals.count)} />
                <Stat label="Units" value={String(totals.qty)} />
                <Stat label="Invoice total" value={money(totals.cost)} />
                <button
                  type="button"
                  onClick={exportCsv}
                  className="rounded-full bg-black px-4 py-2 font-semibold text-white hover:bg-neutral-800"
                >
                  Download CSV
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-3 rounded-2xl border border-neutral-200 bg-white p-4 sm:flex-row sm:items-end">
              <label className="flex-1 text-sm">
                <span className="font-medium">Email EDI to store</span>
                <input
                  type="email"
                  value={emailTo}
                  onChange={(event) => setEmailTo(event.target.value)}
                  className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2"
                />
              </label>
              <button
                type="button"
                onClick={sendEmail}
                className="rounded-full border border-[#e5e5e5] px-4 py-2 text-sm font-semibold"
              >
                Email EDI
              </button>
            </div>

            <div className="overflow-x-auto rounded-2xl border border-neutral-200 bg-white">
              {invoice.items?.length ? (
                <table className="min-w-[860px] w-full text-left text-sm">
                  <thead className="border-b border-[#e5e5e5] bg-[#f5f5f5] text-xs uppercase tracking-wide text-neutral-500">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Item name</th>
                      <th className="px-4 py-3 font-semibold">Matched UPC</th>
                      <th className="px-4 py-3 font-semibold">Brand</th>
                      <th className="px-4 py-3 font-semibold">Qty</th>
                      <th className="px-4 py-3 font-semibold">Unit cost</th>
                      <th className="px-4 py-3 font-semibold">Match score</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoice.items.map((item, index) => (
                      <tr key={`${item.item_name}-${index}`} className="border-b border-[#e5e5e5] last:border-0">
                        <td className="px-4 py-3">
                          <div className="font-medium">{item.item_name}</div>
                          {item.matched_name && item.matched_name !== item.item_name ? (
                            <div className="text-xs text-neutral-500">Matched: {item.matched_name}</div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          <input
                            value={item.upc || ""}
                            onChange={(event) => onUpcChange(index, event.target.value)}
                            onBlur={(event) => persistUpc(index, event.target.value)}
                            placeholder="Enter UPC"
                            className="w-40 rounded-md border border-neutral-200 bg-white px-2 py-1.5 font-mono text-xs tracking-wide outline-none focus:border-black"
                          />
                        </td>
                        <td className="px-4 py-3">{item.brand || "—"}</td>
                        <td className="px-4 py-3">{item.quantity}</td>
                        <td className="px-4 py-3">{money(item.unit_price)}</td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${scoreTone(item.confidence || 0)}`}>
                            {Math.round((item.confidence || 0) * 100)}%
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="px-5 py-10 text-center text-sm text-neutral-600">
                  No line items were found on this invoice. Try a flatter, brighter photo.
                </div>
              )}
            </div>
          </section>
        ) : status === "idle" ? (
          <section className="rounded-2xl border border-neutral-200 bg-white px-5 py-10 text-center">
            <p className="text-lg font-semibold">Relay activated</p>
            <p className="mx-auto mt-2 max-w-lg text-sm text-neutral-600">
              Upload a supplier photo or use the sample McLane invoice. Matches stay on this store’s catalog.
            </p>
          </section>
        ) : null}

        <section className="grid gap-4 lg:grid-cols-[1.4fr_0.8fr]">
          <div className="rounded-2xl border border-neutral-200 bg-white p-5">
            <h3 className="text-sm font-semibold">Recent invoices</h3>
            {recent.length === 0 ? (
              <p className="mt-3 text-sm text-neutral-600">No invoices processed this month yet.</p>
            ) : (
              <ul className="mt-3 divide-y divide-[#e5e5e5]">
                {recent.map((row) => (
                  <li key={row.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <div>
                      <p className="font-medium">{row.supplier_name || "Invoice"} #{row.id}</p>
                      <p className="text-xs text-neutral-500">
                        {row.item_count} lines · {formatDate(row.created_at)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => loadSaved(row.id)}
                      className="rounded-full border border-[#e5e5e5] px-3 py-1 text-xs font-semibold hover:bg-[#f5f5f5]"
                    >
                      Open
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <aside className="rounded-2xl border border-neutral-200 bg-white p-5 text-sm">
            <h3 className="font-semibold">CSV columns</h3>
            <p className="mt-2 text-neutral-600">
              UPC, Item Description, Brand, Quantity, Unit Cost, Total Cost, Category, Supplier. No header row.
            </p>
            {previewUrl ? (
              <img
                src={previewUrl}
                alt="Uploaded invoice preview"
                className="mt-4 max-h-56 w-full rounded-xl object-cover object-top"
              />
            ) : null}
          </aside>
        </section>
      </main>
    </AppShell>
  );
}

function UsageCard({ label, value, note }) {
  return (
    <div className="rounded-2xl border border-neutral-200 bg-white px-4 py-3">
      <p className="text-xs uppercase tracking-wide text-neutral-500">{label}</p>
      <p className="mt-1 text-lg font-semibold">{value}</p>
      <p className="text-xs text-neutral-500">{note}</p>
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-neutral-500">{label}</p>
      <p className="font-semibold">{value}</p>
    </div>
  );
}
