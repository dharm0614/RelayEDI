import { useEffect } from "react";
import Button from "./Button.jsx";

export default function Modal({
  open,
  title,
  children,
  onClose,
  footer,
}) {
  useEffect(() => {
    if (!open) return undefined;
    function onKey(event) {
      if (event.key === "Escape") onClose?.();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <div className="card w-full max-w-md p-5">
        {title ? (
          <h2 id="modal-title" className="section-title">
            {title}
          </h2>
        ) : null}
        <div className="mt-2">{children}</div>
        {footer ? <div className="btn-row mt-5 flex flex-wrap justify-end gap-2">{footer}</div> : null}
      </div>
    </div>
  );
}

export function ModalActions({ onCancel, onConfirm, confirmLabel, busy, destructive }) {
  return (
    <>
      <Button variant="secondary" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
      <Button variant={destructive ? "destructive" : "primary"} onClick={onConfirm} loading={busy}>
        {confirmLabel}
      </Button>
    </>
  );
}
