import { useEffect, useRef, type JSX } from "react";

import type { SaveRefusalExplanation } from "../save-refusal";

interface SaveRefusalNoticeProps {
  readonly explanation: SaveRefusalExplanation;
  readonly onDismiss: () => void;
}

/**
 * Persistent accessible explanation for a refused native History save.
 *
 * The alert announces once and takes focus on its heading so keyboard and
 * screen-reader users receive the explanation immediately. It changes no
 * document or file state; dismissal only clears this notice. The status bar
 * keeps its existing refusal line as the compact history of the action.
 */
export function SaveRefusalNotice({ explanation, onDismiss }: SaveRefusalNoticeProps): JSX.Element {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, [explanation.documentId, explanation.cause, explanation.diagnosticCode, explanation.detail]);

  return (
    <section
      className="save-refusal"
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      aria-labelledby="save-refusal-title"
      aria-describedby="save-refusal-summary save-refusal-detail save-refusal-preservation"
      data-testid="save-refusal-notice"
      data-reason={explanation.cause}
      data-diagnostic-code={explanation.diagnosticCode}
    >
      <div className="save-refusal__body">
        <h2
          id="save-refusal-title"
          ref={headingRef}
          tabIndex={-1}
          className="save-refusal__title"
          data-testid="save-refusal-title"
        >
          {explanation.title}
        </h2>
        <p
          id="save-refusal-summary"
          className="save-refusal__summary"
          data-testid="save-refusal-summary"
        >
          {explanation.summary}
        </p>
        <p
          id="save-refusal-detail"
          className="save-refusal__detail"
          data-testid="save-refusal-detail"
        >
          {explanation.detail}
        </p>
        <p
          id="save-refusal-preservation"
          className="save-refusal__preservation"
          data-testid="save-refusal-preservation"
        >
          {explanation.preservation}
        </p>
        <p className="save-refusal__reason" data-testid="save-refusal-reason">
          <span>Reason: </span>
          <code data-testid="save-refusal-code">{explanation.diagnosticCode}</code>
          <span> at </span>
          <code data-testid="save-refusal-path">{explanation.diagnosticPath}</code>
        </p>
      </div>
      <button
        type="button"
        className="save-refusal__dismiss"
        data-testid="save-refusal-dismiss"
        onClick={onDismiss}
      >
        Dismiss
      </button>
    </section>
  );
}
