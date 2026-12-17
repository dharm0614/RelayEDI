import Modal, { ModalActions } from "./ui/Modal.jsx";

export default function ConfirmDelete({
  open,
  title,
  body,
  confirmLabel = "Delete",
  busy = false,
  onCancel,
  onConfirm,
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={() => !busy && onCancel?.()}
      footer={
        <ModalActions
          onCancel={onCancel}
          onConfirm={onConfirm}
          confirmLabel={confirmLabel}
          busy={busy}
          destructive
        />
      }
    >
      <p className="body-text">{body}</p>
    </Modal>
  );
}
