import { useState, type JSX } from "react";
import type { RecoveryEntry } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import type { RecoveryActionResult } from "../document-store";

interface RecoveryDialogProps {
  readonly entries: readonly RecoveryEntry[];
  readonly onRestore: (entry: RecoveryEntry) => Promise<RecoveryActionResult>;
  readonly onDiscard: (entry: RecoveryEntry) => Promise<RecoveryActionResult>;
  readonly onClose: () => void;
}

function actionLabel(action: RecoveryEntry["action"]): string {
  if (action === "promote") return "Recoverable";
  if (action === "discard") return "Discardable";
  return "Preserved";
}

const REASON_TEXT: Readonly<Record<RecoveryEntry["reason"], string>> = Object.freeze({
  "newer-unsaved": "Unsaved work newer than the saved file can be restored.",
  "target-missing": "The saved file is missing, so this journal is the only recoverable copy.",
  "already-saved": "This journal's changes are already saved, so it can be discarded.",
  superseded: "A newer save superseded this journal, so it can be discarded.",
  "invalid-journal": "This journal is invalid and can only be discarded.",
  "document-mismatch": "This journal belongs to a different document and can only be discarded.",
  "no-journal": "This journal is no longer present and can be discarded.",
  "target-unreadable": "The saved file could not be read; this journal is preserved untouched.",
  "target-invalid": "The saved file is invalid; this journal is preserved untouched.",
  "target-changed":
    "The saved file changed after the journal was written; this journal is preserved untouched.",
});

function reasonText(entry: RecoveryEntry): string {
  return `${REASON_TEXT[entry.reason]} (${entry.reason})`;
}

/**
 * Startup recovery list over the service's safe display fields.
 *
 * Restore is offered only for service-approved `promote` entries and discard
 * only for explicit `discard` entries; `refuse` entries have no action and
 * display their reason. Per-entry failures stay with that entry, and Cancel
 * closes the list without touching any journal.
 */
export function RecoveryDialog({
  entries: initialEntries,
  onRestore,
  onDiscard,
  onClose,
}: RecoveryDialogProps): JSX.Element {
  const [entries, setEntries] = useState<readonly RecoveryEntry[]>(initialEntries);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const cancel = (): void => {
    if (busyId === null) onClose();
  };
  const dialogRef = useDialogFocus(cancel);

  const resolve = async (entry: RecoveryEntry, kind: "restore" | "discard"): Promise<void> => {
    if (busyId !== null) return;
    setBusyId(entry.recoveryId);
    setErrors((previous) => {
      const next = { ...previous };
      delete next[entry.recoveryId];
      return next;
    });
    let result: RecoveryActionResult;
    try {
      result = kind === "restore" ? await onRestore(entry) : await onDiscard(entry);
    } catch (error) {
      result = {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
    setBusyId(null);
    if (!result.ok) {
      setErrors((previous) => ({ ...previous, [entry.recoveryId]: result.message }));
      return;
    }
    const remaining = entries.filter((candidate) => candidate.recoveryId !== entry.recoveryId);
    setEntries(remaining);
    setErrors((previous) => {
      const next = { ...previous };
      delete next[entry.recoveryId];
      return next;
    });
    if (remaining.length === 0) onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-busy={busyId !== null}
        aria-labelledby="recovery-dialog-title"
        aria-describedby="recovery-dialog-message"
        data-testid="recovery-dialog"
      >
        <header className="modal__header">
          <h2 id="recovery-dialog-title">Recover unsaved work</h2>
          <button type="button" className="link-button" onClick={cancel} disabled={busyId !== null}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint" id="recovery-dialog-message">
            SlapGene found recovery journals from a previous session. Restore a recoverable journal
            to reopen its document, or discard a journal the recovery service approved for removal.
            Refused journals are preserved untouched.
          </p>
          <ul className="modal__list" data-testid="recovery-list">
            {entries.map((entry) => (
              <li
                key={entry.recoveryId}
                data-testid="recovery-entry"
                data-recovery-action={entry.action}
                data-recovery-reason={entry.reason}
              >
                <strong data-testid="recovery-entry-name">{entry.documentName}</strong>
                <span className="modal__badge">{actionLabel(entry.action)}</span>
                <span data-testid="recovery-entry-detail">
                  {entry.formatId}; journal revision {entry.journalRevision}; saved revision{" "}
                  {entry.savedRevision === null ? "none" : String(entry.savedRevision)}
                </span>
                <span data-testid="recovery-entry-created">Created {entry.createdAt}</span>
                <p className="modal__diag" data-testid="recovery-entry-reason">
                  {reasonText(entry)}
                </p>
                {entry.action === "promote" && (
                  <button
                    type="button"
                    className="primary-button"
                    data-testid="recovery-entry-restore"
                    onClick={() => {
                      void resolve(entry, "restore");
                    }}
                    disabled={busyId !== null}
                  >
                    {busyId === entry.recoveryId ? "Restoring…" : "Restore"}
                  </button>
                )}
                {entry.action === "discard" && (
                  <button
                    type="button"
                    className="secondary-button"
                    data-testid="recovery-entry-discard"
                    onClick={() => {
                      void resolve(entry, "discard");
                    }}
                    disabled={busyId !== null}
                  >
                    {busyId === entry.recoveryId ? "Discarding…" : "Discard journal"}
                  </button>
                )}
                {entry.action === "refuse" && (
                  <span className="modal__badge" data-testid="recovery-entry-preserved">
                    Preserved
                  </span>
                )}
                {errors[entry.recoveryId] !== undefined && (
                  <p className="modal__error" role="alert" data-testid="recovery-entry-error">
                    {errors[entry.recoveryId]}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <div className="modal__row">
            <button
              type="button"
              className="primary-button"
              data-testid="recovery-dialog-dismiss"
              onClick={cancel}
              disabled={busyId !== null}
            >
              Cancel
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
