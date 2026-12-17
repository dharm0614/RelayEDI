export default function PageHeader({ eyebrow, title, body, actions }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1 className="page-title">{title}</h1>
        {body ? <p className="body-text mt-2">{body}</p> : null}
      </div>
      {actions ? <div className="btn-row flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
