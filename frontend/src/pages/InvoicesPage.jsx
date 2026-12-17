import { useEffect, useMemo, useState } from "react";
import { useDispatch } from "react-redux";
import { useNavigate } from "react-router-dom";
import { endpoints } from "../api/client.js";
import ConfirmDelete from "../components/ConfirmDelete.jsx";
import Badge from "../components/ui/Badge.jsx";
import Button from "../components/ui/Button.jsx";
import EmptyState from "../components/ui/EmptyState.jsx";
import PageHeader from "../components/ui/PageHeader.jsx";
import { TableSkeleton } from "../components/ui/Skeleton.jsx";
import { useToast } from "../components/ui/Toast.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { useUploadJobs } from "../hooks/useUploadJobs.js";
import { invoiceBadge } from "../lib/invoiceStatus.js";
import { canWriteInvoices } from "../lib/roles.js";
import { setCurrent, setList } from "../store/index.js";

function invoiceKey(inv) {
  return String(inv.id);
}

function money(value) {
  return `$${Number(value || 0).toFixed(2)}`;
}

export default function InvoicesPage() {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const toast = useToast();
  const { org, stores, currentStoreId, role } = useAuth();
  const jobs = useUploadJobs();
  const canWrite = canWriteInvoices(role);
  const [invoices, setInvoices] = useState([]);
  const [supplier, setSupplier] = useState("");
  const [storeFilter, setStoreFilter] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function loadInvoices({ silent = false } = {}) {
    if (!org?.id) return;
    if (!silent) {
      setLoading(true);
      setErr("");
    }
    try {
      const data = await endpoints.orgInvoices(org.id);
      let rows = data.invoices || [];
      if (storeFilter) rows = rows.filter((inv) => String(inv.store_id) === storeFilter);
      if (supplier) {
        rows = rows.filter((inv) => (inv.supplier_name || inv.supplier) === supplier);
      }
      setInvoices(rows);
      dispatch(setList(rows));
      setSelected((prev) => {
        const visible = new Set(rows.map(invoiceKey));
        return new Set([...prev].filter((id) => visible.has(id)));
      });
    } catch (e) {
      if (!silent) setErr(e.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    if (!org?.id) return undefined;
    let cancelled = false;
    (async () => {
      if (cancelled) return;
      await loadInvoices();
    })();
    return () => {
      cancelled = true;
    };
  }, [org?.id, supplier, storeFilter, dispatch]);

  const processing = invoices.some((inv) => inv.processing_status === "processing") ||
    jobs.some((job) => ["preparing", "uploading", "processing"].includes(job.status));

  useEffect(() => {
    if (!org?.id || !processing) return undefined;
    const timer = setInterval(() => {
      loadInvoices({ silent: true });
    }, 2500);
    return () => clearInterval(timer);
  }, [org?.id, processing, supplier, storeFilter]);

  const suppliers = useMemo(
    () => [...new Set(invoices.map((i) => i.supplier_name || i.supplier).filter(Boolean))],
    [invoices]
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return invoices.filter((inv) => {
      const status = inv.processing_status || inv.status || "";
      if (statusFilter === "exported") return Boolean(inv.csv_exported);
      if (statusFilter && status !== statusFilter) return false;
      if (!q) return true;
      const hay = [inv.invoice_number, inv.supplier_name, inv.supplier, inv.id, inv.store_name]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [invoices, search, statusFilter]);

  const allSelected = visible.length > 0 && visible.every((inv) => selected.has(invoiceKey(inv)));
  const someSelected = visible.some((inv) => selected.has(invoiceKey(inv)));
  const selectedCount = selected.size;
  const uploadTo = `/app/stores/${currentStoreId || stores[0]?.id}/upload`;

  function toggleOne(id, checked) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleAll(checked) {
    setSelected(checked ? new Set(visible.map(invoiceKey)) : new Set());
  }

  function openInvoice(inv) {
    dispatch(setCurrent(inv));
    navigate(`/app/stores/${inv.store_id}/invoices/${inv.id}`);
  }

  async function deleteSelected() {
    if (!org?.id || !selectedCount) return;
    setDeleting(true);
    setErr("");
    try {
      const ids = [...selected].map((id) => Number(id));
      await endpoints.deleteInvoices(org.id, ids);
      setConfirming(false);
      setSelected(new Set());
      toast.push("Invoices deleted.", "success");
      await loadInvoices();
    } catch (e) {
      setErr(e.message);
      toast.push(e.message, "error");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Invoice history"
        title="Past invoices"
        actions={
          canWrite ? (
            <Button to={uploadTo} className="sm:w-auto">
              Upload invoice
            </Button>
          ) : null
        }
      />

      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-[160px] flex-1">
          <span className="field-label">Store</span>
          <select value={storeFilter} onChange={(e) => setStoreFilter(e.target.value)} className="mt-1">
            <option value="">All stores</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-[160px] flex-1">
          <span className="field-label">Supplier</span>
          <select value={supplier} onChange={(e) => setSupplier(e.target.value)} className="mt-1">
            <option value="">All suppliers</option>
            {suppliers.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-[160px] flex-1">
          <span className="field-label">Status</span>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="mt-1">
            <option value="">All statuses</option>
            <option value="processing">Processing</option>
            <option value="ready">Ready</option>
            <option value="exported">Exported</option>
            <option value="failed">Failed</option>
          </select>
        </label>
        <label className="min-w-[220px] flex-[2]">
          <span className="field-label">Search</span>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Invoice #, vendor, store"
            className="mt-1"
          />
        </label>
        {canWrite ? (
          <div className="btn-row ml-auto flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => toggleAll(!allSelected)} disabled={!visible.length} className="sm:w-auto">
              {allSelected ? "Clear all" : "Select all"}
            </Button>
            <Button variant="destructive" onClick={() => setConfirming(true)} disabled={!selectedCount} className="sm:w-auto">
              {selectedCount ? `Delete selected (${selectedCount})` : "Delete selected"}
            </Button>
          </div>
        ) : null}
      </div>

      {err ? <p className="field-error">{err}</p> : null}
      {loading ? <TableSkeleton /> : null}

      {!loading && invoices.length === 0 ? (
        <EmptyState
          title="No invoices yet"
          body="Photograph a supplier invoice or upload a PDF. Relay will read the lines and build the EDI file."
          actionLabel="Scan your first invoice"
          to={canWrite ? uploadTo : undefined}
        />
      ) : !loading ? (
        <div className="card overflow-x-auto">
          <table className="data-table min-w-[760px]">
            <thead>
              <tr>
                <th className="w-16">
                  {canWrite ? (
                    <label className="inline-flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = someSelected && !allSelected;
                        }}
                        aria-label="Select all invoices"
                        className="invoice-check"
                        onChange={(e) => toggleAll(e.target.checked)}
                        disabled={!visible.length}
                      />
                      <span>Select</span>
                    </label>
                  ) : null}
                </th>
                <th>Date</th>
                <th>Store</th>
                <th>Supplier</th>
                <th>Invoice #</th>
                <th>Status</th>
                <th>Items</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={canWrite ? 8 : 7} className="px-4 py-10 text-center text-neutral-500">
                    No invoices match those filters.
                  </td>
                </tr>
              ) : (
                visible.map((inv) => {
                  const id = invoiceKey(inv);
                  const checked = selected.has(id);
                  const badge = invoiceBadge(inv);
                  return (
                    <tr
                      key={`${inv.store_id}-${inv.id}`}
                      className={`clickable cursor-pointer ${checked ? "bg-neutral-50" : ""}`}
                      onClick={() => openInvoice(inv)}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        {canWrite ? (
                          <input
                            type="checkbox"
                            checked={checked}
                            aria-label={`Select invoice ${inv.invoice_number || inv.id}`}
                            className="invoice-check"
                            onChange={(e) => toggleOne(id, e.target.checked)}
                          />
                        ) : null}
                      </td>
                      <td>{new Date(inv.created_at).toLocaleString()}</td>
                      <td className="max-w-[160px] truncate" title={inv.store_name}>
                        {inv.store_name}
                      </td>
                      <td className="max-w-[180px] truncate" title={inv.supplier_name || inv.supplier || ""}>
                        {inv.supplier_name || inv.supplier || "—"}
                      </td>
                      <td className="font-mono text-xs">{inv.invoice_number || "—"}</td>
                      <td>
                        <Badge tone={badge.tone}>{badge.label}</Badge>
                      </td>
                      <td className="tabular-nums">{inv.processing_status === "processing" ? "—" : inv.item_count}</td>
                      <td className="tabular-nums">{money(inv.total_amount)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      ) : null}

      <ConfirmDelete
        open={confirming}
        title={selectedCount === 1 ? "Delete this invoice?" : `Delete ${selectedCount} invoices?`}
        body="Line items and photos for the selected invoices will be removed. This cannot be undone."
        confirmLabel={selectedCount === 1 ? "Delete invoice" : `Delete ${selectedCount} invoices`}
        busy={deleting}
        onCancel={() => !deleting && setConfirming(false)}
        onConfirm={deleteSelected}
      />
    </div>
  );
}
