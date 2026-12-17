import Button from "./Button.jsx";

export default function EmptyState({
  title,
  body,
  actionLabel = "Scan your first invoice",
  onAction,
  to,
}) {
  return (
    <div className="card px-6 py-12 text-center">
      <h2 className="section-title">{title}</h2>
      {body ? <p className="body-text mx-auto mt-2 max-w-md">{body}</p> : null}
      {to || onAction ? (
        <div className="mt-6 flex justify-center">
          <Button to={to} onClick={onAction} className="sm:w-auto">
            {actionLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
