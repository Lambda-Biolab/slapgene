import type { JSX } from "react";
import { useDialogFocus } from "../dialog-focus";

interface CloseDocumentDialogProps {
  readonly documentName: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSave: () => void;
  readonly onCloseWithRecovery: () => void;
  readonly onCancel: () => void;
}

/**
 * Dirty-document close prompt: Save, Close with Recovery, or Cancel.
 *
 * The action itself belongs to the document store; this dialog only shows the
 * current pending request, its busy state and any refusal explanation. Closing
 * or cancelling never edits the document, and a Save action closes only after
 * the store has observed durable success.
 */
export function CloseDocumentDialog({
  documentName,
  busy,
  error,
  onSave,
  onCloseWithRecovery,
  onCancel,
}: CloseDocumentDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(() => {
    if (!busy) onCancel();
  });
  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-busy={busy}
        aria-labelledby="close-document-title"
        aria-describedby="close-document-message"
        data-testid="close-document-dialog"
      >
        <header className="modal__header">
          <h2 id="close-document-title">Unsaved changes</h2>
          <button type="button" className="link-button" onClick={onCancel} disabled={busy}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint" id="close-document-message">
            {documentName} has unsaved changes. Save them, close with a recovery journal, or keep
            the document open.
          </p>
          <p className="modal__hint">
            Close with Recovery writes a recovery journal beside the saved file without changing the
            saved file.
          </p>
          {error !== null && (
            <p className="modal__error" role="alert" data-testid="close-document-dialog-error">
              {error}
            </p>
          )}
          <div className="modal__row">
            <button
              type="button"
              className="primary-button"
              data-testid="close-document-dialog-save"
              onClick={onSave}
              disabled={busy}
            >
              {busy ? "Working…" : "Save"}
            </button>
            <button
              type="button"
              className="secondary-button"
              data-testid="close-document-dialog-recovery"
              onClick={onCloseWithRecovery}
              disabled={busy}
            >
              Close with Recovery
            </button>
            <button
              type="button"
              className="link-button"
              data-testid="close-document-dialog-cancel"
              onClick={onCancel}
              disabled={busy}
            >
              Cancel
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
