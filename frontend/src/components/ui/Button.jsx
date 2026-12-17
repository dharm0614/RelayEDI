import { Link } from "react-router-dom";

const VARIANTS = {
  primary: "btn btn-primary",
  secondary: "btn btn-secondary",
  ghost: "btn btn-ghost",
  destructive: "btn btn-destructive",
};

export default function Button({
  variant = "primary",
  loading = false,
  disabled = false,
  className = "",
  children,
  to,
  href,
  type = "button",
  ...props
}) {
  const cls = `${VARIANTS[variant] || VARIANTS.primary} ${className}`.trim();
  const content = loading ? (
    <>
      <span className="btn-spinner" aria-hidden="true" />
      <span className="sr-only">Loading</span>
    </>
  ) : (
    children
  );
  const shared = { className: cls, "aria-busy": loading || undefined, ...props };
  if (to) {
    return (
      <Link to={to} aria-disabled={disabled || loading || undefined} {...shared}>
        {content}
      </Link>
    );
  }
  if (href) {
    return (
      <a href={href} aria-disabled={disabled || loading || undefined} {...shared}>
        {content}
      </a>
    );
  }
  return (
    <button type={type} disabled={disabled || loading} {...shared}>
      {content}
    </button>
  );
}
