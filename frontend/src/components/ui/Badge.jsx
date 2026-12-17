const TONES = {
  success: "badge badge-success",
  error: "badge badge-error",
  pending: "badge badge-pending",
  neutral: "badge badge-neutral",
};

export default function Badge({ tone = "neutral", children, className = "" }) {
  return <span className={`${TONES[tone] || TONES.neutral} ${className}`.trim()}>{children}</span>;
}
