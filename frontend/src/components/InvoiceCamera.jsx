import { useEffect, useRef, useState } from "react";

export default function InvoiceCamera({ onCapture, onClose }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
      } catch (err) {
        setError(err.message || "Camera access was denied.");
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  function capture() {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    const crop = Math.min(1, Math.max(0.55, zoom));
    const sw = video.videoWidth * crop;
    const sh = video.videoHeight * crop;
    const sx = (video.videoWidth - sw) / 2;
    const sy = (video.videoHeight - sh) / 2;
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
    setPreview(canvas.toDataURL("image/jpeg", 0.92));
  }

  async function confirm() {
    const res = await fetch(preview);
    const blob = await res.blob();
    const file = new File([blob], `camera-invoice-${Date.now()}.jpg`, { type: "image/jpeg" });
    streamRef.current?.getTracks().forEach((track) => track.stop());
    onCapture(file);
  }

  return (
    <div className="card space-y-3 p-4">
      <div className="flex items-center justify-between">
        <h2 className="section-title">Scan invoice</h2>
        <button type="button" className="btn btn-ghost btn-inline text-sm" onClick={onClose}>
          Close
        </button>
      </div>
      {error ? <p className="field-error">{error}</p> : null}
      {preview ? (
        <img src={preview} alt="Captured invoice" className="max-h-[420px] w-full rounded-2xl object-contain bg-black" />
      ) : (
        <div className="relative overflow-hidden rounded-2xl bg-black">
          <video ref={videoRef} autoPlay playsInline muted className="max-h-[420px] w-full object-contain" />
          <div className="pointer-events-none absolute inset-8 rounded-xl border-2 border-white/70" />
        </div>
      )}
      <label className="block text-xs text-neutral-600">
        Crop
        <input
          type="range"
          min="0.55"
          max="1"
          step="0.05"
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          className="mt-1 w-full"
        />
      </label>
      <div className="btn-row flex flex-wrap gap-2">
        {preview ? (
          <>
            <button type="button" className="btn btn-secondary sm:w-auto" onClick={() => setPreview("")}>
              Retake
            </button>
            <button type="button" className="btn btn-primary sm:w-auto" onClick={confirm}>
              Confirm photo
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary sm:w-auto" onClick={capture}>
            Capture
          </button>
        )}
      </div>
    </div>
  );
}
