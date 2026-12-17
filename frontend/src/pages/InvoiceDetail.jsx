import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { downloadCsvText, downloadEdi, endpoints } from "../api/client.js";
import ConfirmDelete from "../components/ConfirmDelete.jsx";
import Badge from "../components/ui/Badge.jsx";
import Button from "../components/ui/Button.jsx";
import Card from "../components/ui/Card.jsx";
import PageHeader from "../components/ui/PageHeader.jsx";
import ProgressSteps from "../components/ui/ProgressSteps.jsx";
import { startInvoiceAppend, startInvoiceReread } from "../lib/uploadJobs.js";
import { friendlyProcessingError } from "../lib/processingError.js";
import { invoiceBadge, matchConfidence } from "../lib/invoiceStatus.js";
import { useAuth } from "../hooks/useAuth.js";
import { setCurrent } from "../store/index.js";
import { canWriteInvoices } from "../lib/roles.js";

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function money(value, digits = 2) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(digits) : (0).toFixed(digits);
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function candidateHint(candidate) {
  const note = String(candidate?.note || "").trim();
  if (!note || /size not in database/i.test(note)) return "";
  return note;
}

const NEAR_MATCH_MIN = 0.8;

function nearMatches(item) {
  return (item?.candidates || [])
    .filter((row) => Number(row?.confidence) >= NEAR_MATCH_MIN && row?.upc)
    .slice(0, 1);
}

function onlineHits(item) {
  return (item?.gap_candidates || []).filter((row) => row?.upc).slice(0, 5);
}

function gapStillOpen(item) {
  if (item?.matched_upc) return false;
  if (item?.gap_status === "skipped_header") return false;
  return ["pending_resolution", "searching", "open", null, undefined, ""].includes(item?.gap_status);
}

function UnmatchedGap({ item, cell, onScan, onConfirm, onNear }) {
  const [openSearch, setOpenSearch] = useState(false);
  const scanRef = useRef(null);
  const hits = onlineHits(item);
  const status = item.gap_status || "pending_resolution";
  if (status === "skipped_header") return null;
  return (
    <div className="mt-1 space-y-1">
      <p className="text-[11px] font-semibold text-neutral-900">Missing from catalog</p>
      {nearMatches(item).map((candidate) => (
        <button
          key={`${item.id}-${candidate.upc}`}
          type="button"
          className="block w-full rounded-lg border border-neutral-200 bg-white px-2 py-1 text-left text-[11px] hover:border-black"
          onClick={() => onNear(candidate.upc)}
        >
          <span className="font-semibold text-neutral-900">Near match </span>
          <span className="font-medium">{candidate.item_name}</span>
          {candidate.size ? <span> {candidate.size}</span> : null}
          <span className="text-neutral-500"> {Math.round((candidate.confidence || 0) * 100)}%</span>
          {candidateHint(candidate) ? (
            <span className="block text-neutral-900">{candidateHint(candidate)}</span>
          ) : null}
        </button>
      ))}
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          className="rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-black hover:border-black"
          onClick={() => scanRef.current?.focus()}
        >
          Scan barcode
        </button>
        <button
          type="button"
          className="rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-black hover:border-black"
          onClick={() => setOpenSearch((prev) => !prev)}
        >
          Search online
        </button>
      </div>
      <input
        ref={scanRef}
        className={`${cell} font-mono`}
        inputMode="numeric"
        autoComplete="off"
        placeholder="Scan or type the digits"
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            const upc = e.currentTarget.value.trim();
            if (upc) {
              onScan(upc);
              e.currentTarget.value = "";
            }
          }
        }}
      />
      {openSearch ? (
        <div className="rounded-[8px] border border-neutral-200 bg-white px-2 py-1.5">
          {hits.length ? (
            hits.map((hit) => (
              <button
                key={`${item.id}-web-${hit.upc}`}
                type="button"
                className="mb-1 block w-full rounded border border-neutral-200 bg-white px-2 py-1 text-left text-[11px] hover:border-black"
                onClick={() => onConfirm(hit.upc)}
              >
                <span className="font-mono">{hit.upc}</span>
                {hit.item_name ? <span className="block font-medium">{hit.item_name}</span> : null}
                {hit.size ? <span className="text-neutral-500"> {hit.size}</span> : null}
                <span className="block text-[#737373]">Confirm this barcode</span>
              </button>
            ))
          ) : (
            <p className="text-[11px] text-neutral-500">
              {status === "searching"
                ? "Looking up this size online."
                : "No published barcode found yet. Scan the package to teach the catalog."}
            </p>
          )}
        </div>
      ) : null}
      <p className="text-[11px] text-neutral-500">
        {status === "catalog_requested"
          ? "Pending resolution. A catalog request was sent to the brand."
          : status === "search_found"
            ? "Pending resolution. Confirm a barcode from Search online, or scan the package."
            : "Pending resolution. This line will fill in when a barcode is found or scanned."}
      </p>
    </div>
  );
}

function itemsToCsv(invoice, items) {
  const header = [
    "supplier_name",
    "invoice_number",
    "invoice_date",
    "po_number",
    "payment_terms",
    "product_name",
    "size",
    "upc",
    "bulk_format",
    "quantity_of_cases",
    "units_per_case",
    "case_cost",
    "per_unit_price",
    "total_units",
    "extended_price",
    "category",
    "supplier",
  ];
  const rows = items.map((item) =>
    [
      invoice.supplier_name || invoice.supplier || "",
      invoice.invoice_number || "",
      invoice.invoice_date || "",
      invoice.po_number || "",
      invoice.payment_terms || "",
      item.product_name || item.item_name || "",
      item.product_size || "",
      item.matched_upc || "",
      item.bulk_format || "",
      item.quantity_ordered ?? item.quantity ?? "",
      item.units_per_case ?? "",
      money(item.case_cost ?? item.unit_price),
      money(item.per_unit_price, 4),
      item.total_units ?? "",
      money(item.extended_price ?? item.total_price),
      item.category || "",
      invoice.supplier_name || invoice.supplier || "",
    ]
      .map(csvEscape)
      .join(",")
  );
  return [header.join(","), ...rows].join("\n");
}

const cell = "input-inline w-full min-w-0 rounded border border-transparent bg-transparent px-1 py-1 text-sm hover:border-neutral-200 focus:border-black focus:bg-white focus:outline-none";

export default function InvoiceDetail() {
  const { storeId, invoiceId } = useParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const { org, role } = useAuth();
  const canWrite = canWriteInvoices(role);
  const invoice = useSelector((s) => s.invoice.current);
  const fileRef = useRef(null);
  const rereadRef = useRef(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState("");
  const [sort, setSort] = useState("default");
  const [drafts, setDrafts] = useState({});
  const [supplierName, setSupplierName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const gapFillQueued = useRef(false);

  useEffect(() => {
    gapFillQueued.current = false;
  }, [invoiceId]);

  useEffect(() => {
    if (!org) return undefined;
    let cancelled = false;
    let timer = null;

    async function load(isPoll = false) {
      try {
        const data = await endpoints.invoice(org.id, storeId, invoiceId);
        if (cancelled) return;
        dispatch(setCurrent(data.invoice));
        setSupplierName(data.invoice.supplier_name || data.invoice.supplier || "");
        const status = data.invoice.processing_status || "ready";
        if (status === "processing") {
          if (!isPoll) setMsg("Reading invoice pages.");
          timer = setTimeout(() => load(true), 2000);
        } else if (status === "failed") {
          setErr(friendlyProcessingError(data.invoice.processing_error || "Could not read those pages."));
          setMsg("");
        } else {
          const openGaps = (data.invoice.items || []).some(gapStillOpen);
          if (openGaps && !gapFillQueued.current) {
            gapFillQueued.current = true;
            endpoints.fillGaps(org.id, storeId, invoiceId, { wait: false }).catch(() => {});
          }
          if (openGaps) {
            if (!isPoll) setMsg("Looking up missing barcodes.");
            timer = setTimeout(() => load(true), 4000);
          } else if (isPoll) {
            setMsg("Pages are ready.");
          }
        }
      } catch (e) {
        if (cancelled) return;
        const status = Number(e?.status || 0);
        if (isPoll && (status === 429 || /too many requests/i.test(String(e.message || "")))) {
          timer = setTimeout(() => load(true), 4000);
          return;
        }
        setErr(friendlyProcessingError(e.message));
      }
    }

    load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [org, storeId, invoiceId, dispatch, invoice?.processing_status]);

  async function saveUpc(item, upc) {
    try {
      const data = await endpoints.correctItem(org.id, storeId, invoiceId, item.id, { upc });
      dispatch(setCurrent({ ...invoice, items: data.items }));
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      setMsg("Saved.");
    } catch (e) {
      setErr(e.message);
    }
  }

  async function scanBarcode(item, upc) {
    try {
      const data = await endpoints.barcodeCorrection(org.id, invoiceId, item.id, { upc });
      dispatch(setCurrent({ ...invoice, items: data.items }));
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      if (data.promoted) setMsg("Saved to the shared catalog after 3 store confirmations.");
      else if (data.confirmations_needed)
        setMsg(`Saved. ${data.confirmations_needed} more store scan${data.confirmations_needed === 1 ? "" : "s"} until this barcode is added to the shared catalog.`);
      else setMsg("Saved from barcode scan.");
    } catch (e) {
      setErr(e.message);
    }
  }

  async function saveItem(item, patch) {
    try {
      const data = await endpoints.patchItem(org.id, storeId, invoiceId, item.id, patch);
      dispatch(setCurrent({ ...invoice, items: data.items }));
      setMsg("Saved.");
    } catch (e) {
      setErr(e.message);
    }
  }

  async function savePricing(item, patch) {
    try {
      const data = await endpoints.correctPricing(org.id, storeId, invoiceId, item.id, patch);
      dispatch(setCurrent({ ...invoice, items: data.items }));
      setMsg("Pricing saved.");
    } catch (e) {
      setErr(e.message);
    }
  }

  async function saveSupplier() {
    const current = invoice.supplier_name || invoice.supplier || "";
    if (supplierName === current) return;
    try {
      const data = await endpoints.updateInvoice(org.id, storeId, invoiceId, { supplier_name: supplierName });
      dispatch(setCurrent(data.invoice));
      setMsg("Supplier saved.");
    } catch (e) {
      setErr(e.message);
    }
  }

  function downloadCurrentCsv() {
    const rows = (invoice.items || []).map((item) => ({
      ...item,
      matched_upc: drafts[item.id] !== undefined ? drafts[item.id] : item.matched_upc,
    }));
    downloadCsvText(itemsToCsv(invoice, rows), `invoice-${invoice.id}.csv`);
  }

  async function downloadCurrentEdi() {
    setBusy("edi");
    setErr("");
    try {
      await downloadEdi(org.id, storeId, invoiceId, `invoice-${invoice.invoice_number || invoice.id}.abc`);
      setMsg("EDI downloaded.");
    } catch (e) {
      setErr(e.message || "Could not download EDI.");
    } finally {
      setBusy("");
    }
  }

  async function emailEdi(e) {
    e.preventDefault();
    setBusy("email");
    setErr("");
    try {
      const data = await endpoints.emailEdi(org.id, storeId, invoiceId, email);
      setMsg(data.message || `EDI emailed to ${email}.`);
    } catch (ex) {
      setErr(ex.message || "Could not send the email.");
    } finally {
      setBusy("");
    }
  }

  async function rematchUpcs() {
    setBusy("rematch");
    setErr("");
    try {
      const data = await endpoints.rematchInvoice(org.id, storeId, invoiceId);
      if (data?.invoice) dispatch(setCurrent(data.invoice));
      const extra = data?.newly_matched
        ? ` ${data.newly_matched} new barcode${data.newly_matched === 1 ? "" : "s"} found.`
        : "";
      setMsg(`Rematched ${data?.matched || 0} of ${data?.total || 0} lines.${extra}`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  async function rereadPhoto(fileList) {
    const incoming = [...(fileList || [])].filter(Boolean);
    setBusy("reread");
    setErr("");
    try {
      const { created } = startInvoiceReread({
        orgId: org.id,
        storeId,
        invoiceId,
        files: incoming,
      });
      const data = await created;
      if (data?.invoice) dispatch(setCurrent({ ...data.invoice, processing_status: "processing" }));
      else dispatch(setCurrent({ ...invoice, processing_status: "processing" }));
      setMsg("Re-read started.");
    } catch (e) {
      const missing = /not on this server|add the file/i.test(e.message || "");
      if (missing && !incoming.length) {
        rereadRef.current?.click();
      } else {
        setErr(e.message);
      }
    } finally {
      setBusy("");
      if (rereadRef.current) rereadRef.current.value = "";
    }
  }

  async function deleteThisInvoice() {
    setBusy("delete");
    setErr("");
    try {
      await endpoints.deleteInvoice(org.id, storeId, invoiceId);
      dispatch(setCurrent(null));
      navigate("/app");
    } catch (e) {
      setErr(e.message);
      setBusy("");
    }
  }

  async function addPages(fileList) {
    const files = [...fileList].filter(Boolean);
    if (!files.length) return;
    setBusy("pages");
    setErr("");
    try {
      const { created } = startInvoiceAppend({
        orgId: org.id,
        storeId,
        invoiceId,
        files,
      });
      setMsg("Adding pages.");
      const data = await created;
      if (data?.invoice) dispatch(setCurrent({ ...data.invoice, processing_status: data.invoice.processing_status || "processing" }));
      setMsg(`Added ${data?.pages_queued || files.length} file${files.length === 1 ? "" : "s"}. Reading invoice pages.`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  if (!invoice) return <p className="body-text">{err || "Loading invoice…"}</p>;

  const items = invoice.items || [];
  const sortedItems = [...items].sort((a, b) => {
    if (sort === "upc") return String(a.matched_upc || "").localeCompare(String(b.matched_upc || ""));
    if (sort === "category") return String(a.category || "").localeCompare(String(b.category || ""));
    return 0;
  });
  const pages = invoice.image_urls?.length || (invoice.image_url ? 1 : 0);
  const badge = invoiceBadge(invoice);
  const processing = invoice.processing_status === "processing";
  const processStage = processing ? (items.length ? "upc" : "ocr") : invoice.processing_status === "failed" ? "uploaded" : "edi";

  return (
    <div className="space-y-4">
      {processing || invoice.processing_status === "failed" ? (
        <Card className="px-4 py-3">
          <p className="text-sm font-medium">
            {invoice.processing_status === "failed"
              ? "Could not finish this invoice."
              : "Reading invoice pages. Line items will appear here when this finishes."}
          </p>
          <ProgressSteps className="mt-3" stage={processStage} failed={invoice.processing_status === "failed"} />
        </Card>
      ) : null}
      <PageHeader
        eyebrow="Invoice"
        title={`#${invoice.invoice_number || invoice.id}`}
        actions={<Badge tone={badge.tone}>{badge.label}</Badge>}
      />
      <div className="btn-row flex flex-wrap gap-2">
        <Button onClick={downloadCurrentEdi} loading={busy === "edi"} disabled={Boolean(busy) && busy !== "edi"} className="sm:w-auto">
          Download EDI
        </Button>
        <Button onClick={downloadCurrentCsv} variant="secondary" className="sm:w-auto">
          Download CSV
        </Button>
        {canWrite ? (
          <>
            <Button variant="ghost" onClick={() => rereadPhoto()} loading={busy === "reread"} disabled={Boolean(busy) && busy !== "reread"} className="sm:w-auto">
              Re-read photo
            </Button>
            <Button variant="ghost" onClick={rematchUpcs} loading={busy === "rematch"} disabled={Boolean(busy) && busy !== "rematch"} className="sm:w-auto">
              Rematch barcodes
            </Button>
            <Button variant="ghost" onClick={() => fileRef.current?.click()} loading={busy === "pages"} disabled={busy === "pages"} className="sm:w-auto">
              Add files
            </Button>
            <Button variant="destructive" onClick={() => setConfirmDelete(true)} disabled={Boolean(busy)} className="sm:w-auto">
              Delete invoice
            </Button>
          </>
        ) : null}
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*,.pdf"
        multiple
        className="hidden"
        onChange={(e) => addPages(e.target.files)}
      />
      <input
        ref={rereadRef}
        type="file"
        accept="image/*,.pdf"
        multiple
        className="hidden"
        onChange={(e) => rereadPhoto(e.target.files)}
      />

      <section className="card px-4 py-3 text-sm">
        <div className="grid gap-3 sm:grid-cols-4">
          <label className="sm:col-span-2">
            <span className="text-xs uppercase tracking-wide text-neutral-500">Supplier</span>
            <input
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
              onBlur={saveSupplier}
              className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-1.5 font-semibold"
            />
          </label>
          <div>
            <p className="text-xs uppercase tracking-wide text-neutral-500">Invoice #</p>
            <p className="mt-1 font-medium">{invoice.invoice_number || "—"}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-neutral-500">Date</p>
            <p className="mt-1 font-medium">{formatDate(invoice.invoice_date) || "—"}</p>
          </div>
          <div className="sm:col-span-2">
            <p className="text-xs uppercase tracking-wide text-neutral-500">Address</p>
            <p className="mt-1">{invoice.supplier_address || "—"}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-neutral-500">PO #</p>
            <p className="mt-1 font-medium">{invoice.po_number || "—"}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-neutral-500">Terms</p>
            <p className="mt-1 font-medium">{invoice.payment_terms || "—"}</p>
          </div>
        </div>
        <p className="mt-2 text-xs text-neutral-500">
          {pages} page{pages === 1 ? "" : "s"} on this invoice. Add another photo if a page was missed.
        </p>
      </section>

      {err ? (
        <div className="card border-red-200 px-4 py-3 text-sm text-danger">
          <p>{err}</p>
        </div>
      ) : null}
      {msg ? <p className="text-sm text-success">{msg}</p> : null}

      <div className="flex flex-wrap items-center gap-2">
        {[
          ["default", "Line order"],
          ["upc", "By UPC"],
          ["category", "By Category"],
        ].map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSort(key)}
            className={`btn btn-inline ${sort === key ? "btn-primary" : "btn-secondary"} h-8 min-h-8 px-3 text-xs`}
          >
            {label}
          </button>
        ))}
        {canWrite ? (
        <form onSubmit={emailEdi} className="btn-row ml-auto flex flex-wrap items-end gap-2">
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            type="email"
            required
            placeholder="Recipient email"
            className="min-w-[200px]"
          />
          <Button type="submit" variant="primary" loading={busy === "email"} className="sm:w-auto">
            Email EDI
          </Button>
        </form>
        ) : null}
      </div>

      {sortedItems.length === 0 ? (
        <p className="card px-4 py-10 text-center text-sm text-neutral-500">
          No line items on this invoice. Add a file to pull lines in.
        </p>
      ) : (
        <div className="card overflow-x-auto">
          <table className="min-w-[880px] w-full border-collapse text-sm">
            <thead className="bg-black text-left text-xs uppercase tracking-wide text-white">
              <tr>
                <th className="px-2 py-2 font-semibold">#</th>
                <th className="px-2 py-2 font-semibold">Product</th>
                <th className="px-2 py-2 font-semibold">Size</th>
                <th className="px-2 py-2 font-semibold">UPC</th>
                <th className="px-2 py-2 font-semibold">Cases</th>
                <th className="px-2 py-2 font-semibold">/Case</th>
                <th className="px-2 py-2 font-semibold">Case $</th>
                <th className="px-2 py-2 font-semibold">Unit $</th>
                <th className="px-2 py-2 font-semibold text-right">Extended</th>
              </tr>
            </thead>
            <tbody>
              {sortedItems.map((item, index) => {
                const cases = item.quantity_of_cases ?? item.quantity_ordered ?? item.quantity;
                const units = item.units_per_case || 1;
                return (
                  <tr key={item.id} className="border-t border-neutral-200 align-top">
                    <td className="px-2 py-1.5 text-neutral-500">{index + 1}</td>
                    <td className="px-2 py-1.5 min-w-[180px]">
                      <input
                        key={`${item.id}-name-${item.product_name || item.item_name}`}
                        defaultValue={item.product_name || item.item_name || ""}
                        className={`${cell} font-medium uppercase`}
                        onBlur={(e) => {
                          const next = e.target.value.trim();
                          if (next && next !== (item.product_name || item.item_name || "")) {
                            saveItem(item, { item_name: next });
                          }
                        }}
                      />
                      {item.package_mismatch ? (
                        <p className="text-[11px] text-neutral-900">Usually {item.expected_units_per_case}/case</p>
                      ) : null}
                    </td>
                    <td className="px-2 py-1.5 w-24">
                      <input
                        key={`${item.id}-size-${item.product_size || ""}`}
                        defaultValue={item.product_size || ""}
                        placeholder="—"
                        className={cell}
                        onBlur={(e) => {
                          const next = e.target.value.trim();
                          if (next !== (item.product_size || "")) saveItem(item, { product_size: next });
                        }}
                      />
                    </td>
                    <td className="px-2 py-1.5 w-36">
                      <input
                        value={drafts[item.id] !== undefined ? drafts[item.id] : item.matched_upc || ""}
                        className={`${cell} font-mono text-xs`}
                        placeholder="UPC"
                        onChange={(e) => setDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                        onBlur={(e) => {
                          if (e.target.value !== (item.matched_upc || "")) saveUpc(item, e.target.value);
                        }}
                      />
                      {item.matched_upc && item.match_method === "size_equivalent" ? (
                        <span className="badge badge-neutral mt-1">Equivalent size</span>
                      ) : null}
                      {item.matched_upc && matchConfidence(item) != null ? (
                        <p className="caption mt-1 tabular-nums">{matchConfidence(item)}% match</p>
                      ) : null}
                      {item.matched_upc && item.match_note ? (
                        <p className="mt-1 text-[11px] text-neutral-500">{item.match_note}</p>
                      ) : null}
                      {!item.matched_upc ? (
                        <UnmatchedGap
                          item={item}
                          cell={cell}
                          onScan={(upc) => scanBarcode(item, upc)}
                          onConfirm={(upc) => scanBarcode(item, upc)}
                          onNear={(upc) => saveUpc(item, upc)}
                        />
                      ) : null}
                    </td>
                    <td className="px-2 py-1.5 w-16 tabular-nums">{cases}</td>
                    <td className="px-2 py-1.5 w-16">
                      <input
                        key={`${item.id}-units-${item.units_per_case}`}
                        defaultValue={units}
                        className={cell}
                        onBlur={(e) => {
                          const next = Number(e.target.value);
                          if (Number.isFinite(next) && next !== Number(item.units_per_case)) {
                            savePricing(item, { units_per_case: next });
                          }
                        }}
                      />
                    </td>
                    <td className="px-2 py-1.5 w-20">
                      <input
                        key={`${item.id}-case-${item.case_cost}`}
                        defaultValue={money(item.case_cost ?? item.unit_price)}
                        className={cell}
                        onBlur={(e) => {
                          const next = Number(e.target.value);
                          if (Number.isFinite(next) && next !== Number(item.case_cost ?? item.unit_price)) {
                            savePricing(item, { case_cost: next });
                          }
                        }}
                      />
                    </td>
                    <td className="px-2 py-1.5 w-20">
                      <input
                        key={`${item.id}-unit-${item.per_unit_price}`}
                        defaultValue={money(item.per_unit_price, 4)}
                        className={cell}
                        onBlur={(e) => {
                          const next = Number(e.target.value);
                          if (Number.isFinite(next) && next !== Number(item.per_unit_price)) {
                            savePricing(item, { per_unit_price: next });
                          }
                        }}
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium tabular-nums">{money(item.extended_price)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDelete
        open={confirmDelete}
        title="Delete this invoice?"
        body="This invoice, its line items, and stored photos will be removed. This cannot be undone."
        confirmLabel="Delete invoice"
        busy={busy === "delete"}
        onCancel={() => busy !== "delete" && setConfirmDelete(false)}
        onConfirm={deleteThisInvoice}
      />

      <section className="card ml-auto max-w-xs px-5 py-3 text-sm">
        <div className="flex justify-between">
          <span>Subtotal</span>
          <span className="tabular-nums">${money(invoice.subtotal)}</span>
        </div>
        <div className="mt-1 flex justify-between">
          <span>Tax</span>
          <span className="tabular-nums">${money(invoice.tax_amount)}</span>
        </div>
        <div className="mt-2 flex justify-between border-t border-neutral-200 pt-2 text-base font-semibold">
          <span>Total</span>
          <span className="tabular-nums">${money(invoice.total_amount)}</span>
        </div>
      </section>
    </div>
  );
}
