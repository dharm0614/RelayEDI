import { PROCESS_STEPS } from "../../theme/tokens.js";
import { stageIndex } from "../../lib/invoiceStatus.js";

export default function ProgressSteps({ stage, failed = false, className = "" }) {
  const current = failed ? stage || "uploaded" : stage || "uploaded";
  const idx = stageIndex(current);
  return (
    <ol className={`progress-steps ${className}`.trim()}>
      {PROCESS_STEPS.map((step, i) => {
        let state = "";
        if (failed && i === idx) state = "is-failed";
        else if (failed && i < idx) state = "is-done";
        else if (!failed && i < idx) state = "is-done";
        else if (!failed && i === idx) state = "is-current";
        return (
          <li key={step.id} className={`progress-step ${state}`.trim()}>
            <div className="progress-step-bar">
              <span />
            </div>
            <p className="progress-step-label">{step.label}</p>
          </li>
        );
      })}
    </ol>
  );
}
