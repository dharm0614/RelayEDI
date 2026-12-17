import { useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { endpoints, fileToBase64 } from "../api/client.js";
import { useAuth } from "../hooks/useAuth.js";
import { canScanCatalog } from "../lib/roles.js";

export default function StoreCatalogScan() {
  const { org, role } = useAuth();
  const { storeId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const canScan = canScanCatalog(role);
  const [barcode, setBarcode] = useState("");
  const [preview, setPreview] = useState({
    product_name: params.get("name") || "",
    size: params.get("size") || "",
    brand: "",
    sku: params.get("sku") || "",
  });
  const [photo, setPhoto] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const itemId = params.get("item");
  const gapId = params.get("gap");

  if (!canScan) {
    return <p className="text-sm text-neutral-600">Catalog scan is for owners, managers, and distributor reps.</p>;
  }

  return (
    <div className="mx-auto max-w-lg space-y-4">
      <h1 className="text-2xl font-semibold">Catalog scan</h1>
      <p className="text-sm text-neutral-600">Scan the barcode, snap the front of the pack, confirm, then next unmatched line.</p>
      {err ? <p className="text-sm text-rose-800">{err}</p> : null}
      {msg ? <p className="text-sm text-emerald-800">{msg}</p> : null}
      <input className="w-full rounded-xl border px-3 py-2" placeholder="GTIN / UPC" value={barcode} onChange={(e) => setBarcode(e.target.value)} />
      <input className="w-full rounded-xl border px-3 py-2" placeholder="Brand" value={preview.brand} onChange={(e) => setPreview({ ...preview, brand: e.target.value })} />
      <input className="w-full rounded-xl border px-3 py-2" placeholder="Product name" value={preview.product_name} onChange={(e) => setPreview({ ...preview, product_name: e.target.value })} />
      <input className="w-full rounded-xl border px-3 py-2" placeholder="Size" value={preview.size} onChange={(e) => setPreview({ ...preview, size: e.target.value })} />
      <input
        type="file"
        accept="image/*"
        capture="environment"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setPhoto(await fileToBase64(file));
        }}
      />
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-xl border px-4 py-2"
          onClick={async () => {
            try {
              const data = await endpoints.previewCatalogScan(org.id, storeId, {
                barcode,
                photo: photo,
                invoice_item_id: itemId,
                catalog_gap_id: gapId,
              });
              setPreview({ ...preview, ...data.preview });
              if (data.preview.gtin) setBarcode(data.preview.gtin);
            } catch (ex) {
              setErr(ex.message);
            }
          }}
        >
          Read photo
        </button>
        <button
          type="button"
          className="rounded-xl bg-black px-4 py-2 text-white"
          onClick={async () => {
            try {
              const data = await endpoints.confirmCatalogScan(org.id, storeId, {
                barcode,
                brand: preview.brand,
                product_name: preview.product_name,
                size: preview.size,
                sku: preview.sku,
                photo,
                invoice_item_id: itemId,
                catalog_gap_id: gapId,
              });
              setMsg(`Saved. Rematched ${data.rematched || 0} lines.`);
              navigate(`/app/stores/${storeId}`);
            } catch (ex) {
              setErr(ex.message);
            }
          }}
        >
          Confirm
        </button>
      </div>
    </div>
  );
}
