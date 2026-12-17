import { useRef, useState } from "react";

export default function InvoiceUploader({ disabled, onFile, onUpload }) {
  const inputRef = useRef(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploadedFiles, setUploadedFiles] = useState([]);

  function addFiles(list) {
    const next = [...(list || [])].filter(Boolean);
    if (!next.length) return;
    const images = next.filter((file) => {
      const type = String(file.type || "");
      const name = String(file.name || "").toLowerCase();
      return type.startsWith("image/") || type === "application/pdf" || /\.(png|jpe?g|gif|webp|pdf|tiff?)$/.test(name);
    });
    if (!images.length) {
      onFile?.(null, "Use a photo or PDF of the invoice (JPEG, PNG, GIF, WebP, or PDF).");
      return;
    }
    if (onUpload) {
      setUploadedFiles((prev) => [...prev, ...images]);
      return;
    }
    onFile?.(images[0]);
  }

  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragOver(false);
        if (!disabled) addFiles(event.dataTransfer.files);
      }}
      className={`rounded-2xl border-2 border-dashed p-6 transition ${
        dragOver ? "border-black bg-white" : "border-neutral-200 bg-white"
      } ${disabled ? "opacity-60" : ""}`}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-ink">Supplier invoice photos</p>
          <p className="mt-1 max-w-md text-sm text-neutral-600">
            Add every page of a McLane, Core-Mark, or candy/tobacco invoice. We read the pages together, match UPCs, and build
            one CSV.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
            className="rounded-full bg-black px-4 py-2 text-sm font-semibold text-white hover:bg-[#162231] disabled:cursor-not-allowed"
          >
            {onUpload ? "Add another page" : "Choose photo"}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={async () => {
              const response = await fetch("/sample-invoice.jpg");
              const blob = await response.blob();
              const file = new File([blob], "sample-invoice.jpg", { type: "image/jpeg" });
              addFiles([file]);
            }}
            className="rounded-full border border-[#e5e5e5] bg-white px-4 py-2 text-sm font-semibold text-ink hover:bg-[#f5f5f5] disabled:cursor-not-allowed"
          >
            Use sample invoice
          </button>
        </div>
      </div>
      {onUpload && uploadedFiles.length ? (
        <ul className="mt-4 space-y-2 text-sm">
          {uploadedFiles.map((file, idx) => (
            <li key={`${file.name}-${idx}`} className="flex items-center justify-between rounded-xl bg-white px-3 py-2">
              <span>
                Page {idx + 1}: {file.name}
              </span>
              <button
                type="button"
                className="text-rose-800 underline"
                onClick={() => setUploadedFiles((prev) => prev.filter((_, i) => i !== idx))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {onUpload ? (
        <button
          type="button"
          disabled={disabled || uploadedFiles.length === 0}
          onClick={() => onUpload(uploadedFiles)}
          className="mt-4 rounded-full bg-black px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        >
          Process {uploadedFiles.length} page{uploadedFiles.length === 1 ? "" : "s"} as one invoice
        </button>
      ) : null}
      <input
        ref={inputRef}
        type="file"
        multiple={Boolean(onUpload)}
        accept="image/jpeg,image/png,image/gif,image/webp,application/pdf"
        className="sr-only"
        onChange={(event) => {
          addFiles(event.target.files);
          event.target.value = "";
        }}
      />
    </div>
  );
}
