import type { JSX } from "react";
import { useDialogFocus } from "../dialog-focus";

interface AnnotationGestureRefusalDialogProps {
  readonly title: string;
  readonly message: string;
  readonly onClose: () => void;
}

/**
 * The refusal a map or sequence edit gesture shows when the shell cannot honour
 * it, for example a double-click on an annotation the document no longer
 * contains.
 *
 * A gesture must never resolve to nothing: the dialog names the annotation and
 * the reason, and points at the path that does work. It changes no document
 * state and runs no command.
 */
export function AnnotationGestureRefusalDialog({
  title,
  message,
  onClose,
}: AnnotationGestureRefusalDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="annotation-gesture-refusal-title"
        aria-describedby="annotation-gesture-refusal-message"
        data-testid="annotation-gesture-refusal"
      >
        <header className="modal__header">
          <h2 id="annotation-gesture-refusal-title">{title}</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p
            className="modal__hint"
            id="annotation-gesture-refusal-message"
            data-testid="annotation-gesture-refusal-message"
          >
            {message}
          </p>
          <div className="modal__row">
            <button
              type="button"
              className="primary-button"
              data-testid="annotation-gesture-refusal-dismiss"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
