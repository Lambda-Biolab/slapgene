import type { JSX } from "react";
import { useDialogFocus } from "../dialog-focus";

interface WindowCloseDialogProps {
  readonly dirtyCount: number;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSaveAll: () => void;
  readonly onCloseWithRecovery: () => void;
  readonly onCancel: () => void;
}

function dirtySummary(dirtyCount: number): string {
  return dirtyCount === 1
    ? "1 document has unsaved changes."
    : `${String(dirtyCount)} documents have unsaved changes.`;
}

/**
 * Whole-window close prompt: Save All, Close with Recovery, or Cancel.
 *
 * The shell confirms the close only after every action succeeds. A refusal is
 * shown here and keeps the entire window open; cancelling never edits a
 * document or writes a journal.
 */
export function WindowCloseDialog({
  dirtyCount,
  busy,
  error,
  onSaveAll,
  onCloseWithRecovery,
  onCancel,
}: WindowCloseDialogProps): JSX.Element {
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
        aria-labelledby="window-close-title"
        aria-describedby="window-close-message"
        data-testid="window-close-dialog"
      >
        <header className="modal__header">
          <h2 id="window-close-title">Unsaved changes before closing</h2>
        </header>
        <div className="modal__body">
          <p className="modal__hint" id="window-close-message">
            {dirtySummary(dirtyCount)} Save all documents, close with recovery journals, or keep the
            window open.
          </p>
          <p className="modal__hint">
            Close with Recovery writes a recovery journal beside every dirty saved file without
            writing the saved file or closing when a document has no saved location.
          </p>
          {error !== null && (
            <p className="modal__error" role="alert" data-testid="window-close-dialog-error">
              {error}
            </p>
          )}
          <div className="modal__row">
            <button
              type="button"
              className="primary-button"
              data-testid="window-close-dialog-save-all"
              onClick={onSaveAll}
              disabled={busy}
            >
              {busy ? "Working…" : "Save All"}
            </button>
            <button
              type="button"
              className="secondary-button"
              data-testid="window-close-dialog-recovery"
              onClick={onCloseWithRecovery}
              disabled={busy}
            >
              Close with Recovery
            </button>
            <button
              type="button"
              className="link-button"
              data-testid="window-close-dialog-cancel"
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
