import { useState, type JSX } from "react";
import { useDialogFocus } from "../dialog-focus";

interface ConfirmDialogProps {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly testId: string;
  /** Returns false when the authority refused; the dialog then stays open. */
  readonly onConfirm: () => boolean;
  readonly onClose: () => void;
}

/**
 * Small confirmation dialog over the shared modal primitives.
 *
 * A confirmation owns the focus trap and the Escape path exactly like the other
 * dialogs, so a destructive command never runs from a menu click alone. When the
 * confirmed action returns false the dialog stays open and explains the refusal
 * instead of closing as if the work had happened.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  testId,
  onConfirm,
  onClose,
}: ConfirmDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${testId}-title`}
        aria-describedby={`${testId}-message`}
        data-testid={testId}
      >
        <header className="modal__header">
          <h2 id={`${testId}-title`}>{title}</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint" id={`${testId}-message`}>
            {message}
          </p>
          {error !== null && (
            <p className="modal__error" role="alert" data-testid={`${testId}-error`}>
              {error}
            </p>
          )}
          <div className="modal__row">
            <button
              type="button"
              className="primary-button"
              data-testid={`${testId}-confirm`}
              onClick={() => {
                if (onConfirm()) {
                  setError(null);
                  onClose();
                  return;
                }
                setError("The document authority refused the command; nothing changed.");
              }}
            >
              {confirmLabel}
            </button>
            <button
              type="button"
              className="link-button"
              data-testid={`${testId}-cancel`}
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
