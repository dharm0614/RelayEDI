import { useState } from "react";

export default function Input({
  label,
  hint,
  error,
  success,
  id,
  className = "",
  type = "text",
  ...props
}) {
  const inputId = id || props.name;
  return (
    <label className="block" htmlFor={inputId}>
      {label ? <span className="field-label">{label}</span> : null}
      <input
        id={inputId}
        type={type}
        className={`${error ? "input-error" : success ? "input-success" : ""} ${label ? "mt-1" : ""} ${className}`.trim()}
        aria-invalid={error ? "true" : undefined}
        {...props}
      />
      {error ? <p className="field-error">{error}</p> : hint ? <p className="field-hint caption">{hint}</p> : null}
      {success && !error ? <p className="field-hint field-success">{success}</p> : null}
    </label>
  );
}

export function Select({ label, error, id, className = "", children, ...props }) {
  const inputId = id || props.name;
  return (
    <label className="block" htmlFor={inputId}>
      {label ? <span className="field-label">{label}</span> : null}
      <select id={inputId} className={`${label ? "mt-1" : ""} ${className}`.trim()} {...props}>
        {children}
      </select>
      {error ? <p className="field-error">{error}</p> : null}
    </label>
  );
}

export function PasswordInput({
  label = "Password",
  value,
  onChange,
  error,
  id = "password",
  required,
  minLength,
  name,
  autoComplete = "current-password",
}) {
  const [show, setShow] = useState(false);
  return (
    <div>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="relative mt-1">
        <input
          id={id}
          name={name}
          required={required}
          minLength={minLength}
          autoComplete={autoComplete}
          type={show ? "text" : "password"}
          value={value}
          onChange={onChange}
          className={`pr-20 ${error ? "input-error" : ""}`}
          aria-invalid={error ? "true" : undefined}
        />
        <button
          type="button"
          className="btn btn-ghost absolute top-0 right-0 h-10 px-3 text-xs"
          style={{ width: "auto" }}
          onClick={() => setShow((v) => !v)}
          aria-pressed={show}
        >
          {show ? "Hide" : "Show"}
        </button>
      </div>
      {error ? <p className="field-error">{error}</p> : null}
    </div>
  );
}
