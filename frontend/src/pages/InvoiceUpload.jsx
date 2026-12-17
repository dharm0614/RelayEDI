import { useCallback, useEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { Link, useNavigate, useParams } from "react-router-dom";
import InvoiceCamera from "../components/InvoiceCamera.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { endpoints } from "../api/client.js";
import { startInvoiceUpload } from "../lib/uploadJobs.js";
import { setCurrent } from "../store/index.js";
import { canWriteInvoices } from "../lib/roles.js";

const ACCEPT = "image/*,.pdf";

function pageLabel(file, index) {
  return file?.name || `Page ${index + 1}`;
}

export default function InvoiceUpload() {
  const { storeId } = useParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const { org, stores, role } = useAuth();
  const store = stores.find((st) => String(st.id) === String(storeId)) || stores.find((st) => st.active) || stores[0];
  const fileInput = useRef(null);
  const leftRef = useRef(false);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [camera, setCamera] = useState(false);
  const [uploadedFiles, setUploadedFiles] = useState([]);
  const [supplierName, setSupplierName] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [category, setCategory] = useState("beverages");
  const [region, setRegion] = useState("Mexico");
  const [categoryNames, setCategoryNames] = useState(["beverages", "snacks", "frozen_foods", "dairy"]);
  const [regions, setRegions] = useState(["Mexico", "USA", "Brazil", "Europe"]);
  const [detected, setDetected] = useState("");

  useEffect(() => {
    leftRef.current = false;
    return () => {
      leftRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (!org?.id) return;
    endpoints
      .matching(org.id)
      .then((data) => {
        const prefs = data.prefs || {};
        if (prefs.region) setRegion(prefs.region);
        if (prefs.categories?.[0]) setCategory(prefs.categories[0]);
        const names = [...new Set((data.categories || []).map((row) => row.category_name))];
        const locs = [...new Set((data.categories || []).map((row) => row.region))];
        if (names.length) setCategoryNames(names);
        if (locs.length) setRegions(locs);
      })
      .catch(() => {});
  }, [org?.id]);

  const addFiles = useCallback((fileList) => {
    const next = [...fileList].filter(Boolean);
    if (!next.length) return;
    setErr("");
    setUploadedFiles((prev) => [...prev, ...next]);
  }, []);

  const removeFile = useCallback((index) => {
    setUploadedFiles((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const processAll = useCallback(() => {
    if (!uploadedFiles.length || !org || !store) return;
    const files = [...uploadedFiles];
    setErr("");
    setMsg("Upload started.");
    setUploadedFiles([]);
    setBusy(false);
    const { created } = startInvoiceUpload({
      orgId: org.id,
      storeId: store.id,
      files,
      metadata: {
        supplier_name: supplierName.trim() || undefined,
        invoice_number: invoiceNumber.trim() || undefined,
        invoice_date: invoiceDate || undefined,
        category,
        region,
      },
    });
    created
      .then((result) => {
        const invoice = result.invoice;
        dispatch(setCurrent(invoice));
        if (!leftRef.current) {
          navigate(`/app/stores/${store.id}/invoices/${result.invoiceId}`);
        }
      })
      .catch((e) => {
        if (!leftRef.current) {
          setErr(e.message);
          setMsg("");
          setUploadedFiles(files);
        }
      });
  }, [uploadedFiles, org, store, supplierName, invoiceNumber, invoiceDate, category, region, dispatch, navigate]);

  if (!canWriteInvoices(role)) {
    return (
      <p className="text-sm text-neutral-600">
        Accountants can view invoices but cannot upload. Ask the account owner if you need upload access.
      </p>
    );
  }

  if (!store) {
    return <p className="text-sm text-neutral-600">Add a store before uploading invoices.</p>;
  }

  if (store.subscription_status !== "active") {
    return (
      <div className="card mx-auto max-w-xl p-6 text-sm">
        <p className="font-semibold">Activate this store: $100/month</p>
        <p className="body-text mt-2">Uploads stay locked until {store.name} has an active subscription.</p>
        <Link
          to={`/stores/${store.id}/billing`}
          className="btn-primary mt-4"
        >
          Activate this store
        </Link>
      </div>
    );
  }

  const pageCount = uploadedFiles.length;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <p className="eyebrow">{store.name}</p>
        <h1 className="page-title">Upload invoice pages</h1>
        <p className="body-text mt-2">
          Photograph or import every page of one invoice, then process them together. Multiple files become a single invoice,
          not one invoice per photo.
        </p>
      </div>

      <div className="btn-row flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setCamera((open) => !open)}
          className="btn btn-primary sm:w-auto"
        >
          {camera ? "Hide camera" : "Scan a page"}
        </button>
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          className="btn btn-secondary sm:w-auto"
        >
          Add another page
        </button>
        <label className="btn btn-secondary sm:hidden">
          Phone camera
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
      </div>

      {camera ? (
        <InvoiceCamera
          onCapture={(file) => {
            addFiles([file]);
            setCamera(false);
          }}
          onClose={() => setCamera(false)}
        />
      ) : null}

      <label
        className={`card block cursor-pointer border-2 border-dashed p-12 text-center ${
          drag ? "border-black bg-neutral-100" : "border-neutral-200 bg-white"
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          addFiles(e.dataTransfer.files);
        }}
      >
        <input
          ref={fileInput}
          type="file"
          accept={ACCEPT}
          multiple
          className="hidden"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <p className="text-2xl font-semibold text-black">Drop invoice pages here</p>
        <p className="mt-2 text-sm text-neutral-600">PNG, JPG, PDF, or TIFF. Add page 1, then page 2, then process once.</p>
      </label>

      {pageCount ? (
        <ul className="space-y-2 text-sm">
          {uploadedFiles.map((file, idx) => (
            <li key={`${file.name}-${idx}`} className="card flex items-center justify-between px-4 py-2">
              <span className="font-medium">
                Page {idx + 1}: {pageLabel(file, idx)}
              </span>
              <button type="button" className="btn btn-ghost btn-inline text-sm text-danger" onClick={() => removeFile(idx)} disabled={busy}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-neutral-600">No pages added yet.</p>
      )}

      <section className="card p-4">
        <p className="text-sm font-semibold text-black">Invoice details (optional)</p>
        <p className="mt-1 text-xs text-neutral-600">Leave blank to copy supplier, number, and date from the photos.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-sm sm:col-span-1">
            <span className="text-xs uppercase tracking-wide text-neutral-500">Supplier</span>
            <input
              value={supplierName}
              onChange={async (e) => {
                const value = e.target.value;
                setSupplierName(value);
                if (value.trim().length < 4) {
                  setDetected("");
                  return;
                }
                try {
                  const data = await endpoints.detectSupplier(value);
                  if (data.supplier) {
                    setRegion(data.supplier.region);
                    if (data.supplier.categories?.[0]) setCategory(data.supplier.categories[0]);
                    setDetected(`${data.supplier.supplier_name} · ${data.supplier.region}`);
                  } else {
                    setDetected("");
                  }
                } catch {
                  setDetected("");
                }
              }}
              className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-1.5"
              placeholder="ABC WHOLESALE"
            />
            {detected ? <span className="mt-1 block text-[11px] text-neutral-900">Detected {detected}</span> : null}
          </label>
          <label className="text-sm">
            <span className="text-xs uppercase tracking-wide text-neutral-500">Invoice #</span>
            <input
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-1.5"
              placeholder="INV-2024-10234"
            />
          </label>
          <label className="text-sm">
            <span className="text-xs uppercase tracking-wide text-neutral-500">Date</span>
            <input
              type="date"
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-1.5"
            />
          </label>
          <label className="text-sm">
            <span className="text-xs uppercase tracking-wide text-neutral-500">Category</span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-1.5"
            >
              {categoryNames.map((item) => (
                <option key={item} value={item}>
                  {item.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="text-xs uppercase tracking-wide text-neutral-500">Region</span>
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-1.5"
            >
              {regions.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <button
        type="button"
        onClick={processAll}
        disabled={busy || pageCount === 0}
        className="btn btn-primary w-full"
      >
        {busy
          ? `Starting ${pageCount} page${pageCount === 1 ? "" : "s"}…`
          : `Process ${pageCount || ""} page${pageCount === 1 ? "" : "s"} as one invoice`.replace(/\s+/g, " ").trim()}
      </button>
      {msg ? <p className="text-sm text-success">{msg}</p> : null}
      {err ? <p className="field-error">{err}</p> : null}
    </div>
  );
}
