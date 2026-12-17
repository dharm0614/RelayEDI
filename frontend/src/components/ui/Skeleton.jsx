export default function Skeleton({ className = "h-4 w-full" }) {
  return <div className={`skeleton ${className}`.trim()} aria-hidden="true" />;
}

export function TableSkeleton({ rows = 6, cols = 6 }) {
  return (
    <div className="card overflow-hidden">
      <div className="space-y-3 p-4">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="grid gap-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            {Array.from({ length: cols }).map((__, j) => (
              <Skeleton key={j} className="h-4" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
