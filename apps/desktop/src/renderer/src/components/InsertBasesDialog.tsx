import { useRef, useState, type JSX } from "react";

import type { ClipboardPasteDraft } from "../clipboard-commands";
import { useDialogFocus } from "../dialog-focus";

interface InsertBasesDialogProps {
  readonly draft: ClipboardPasteDraft;
  /** Submit the paste; `transferAnnotations` is the checkbox's value. */
  readonly onInsert: (transferAnnotations: boolean) => void;
  readonly onClose: () => void;
}

/**
 * Paste confirmation, following SnapGene's Insert Bases dialog.
 *
 * The system clipboard carries only residues, so the annotations captured by an
 * in-app copy travel in memory beside them. The dialog names exactly what will
 * happen before the authority sees an edit: where the bases land, how many they
 * are, and whether the features, primers and colors that came with the copy are
 * transferred. A copy from another application has no annotations, and the
 * checkbox says so instead of pretending.
 */
export function InsertBasesDialog({
  draft,
  onInsert,
  onClose,
}: InsertBasesDialogProps): JSX.Element {
  const insertRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useDialogFocus(onClose, { initialFocus: insertRef });
  const [transfer, setTransfer] = useState(draft.annotations !== null);
  const annotations = draft.annotations;
  const residues = draft.plan.residues;
  const location =
    draft.target.kind === "insert"
      ? `Insert after base ${String(draft.target.at)}`
      : `Replace bases ${String(draft.target.start + 1)}–${String(draft.target.end)}`;

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="insert-bases-title"
        data-testid="insert-bases-dialog"
      >
        <header className="modal__header">
          <h2 id="insert-bases-title">
            {draft.reverseComplement ? "Paste Reverse Complement into" : "Insert Bases into"}{" "}
            {draft.documentName}
          </h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint" data-testid="insert-bases-location">
            {location}:
          </p>
          <code className="insert-bases__sequence" data-testid="insert-bases-sequence">
            {residues}
          </code>
          <p className="modal__hint" data-testid="insert-bases-summary">
            {residues.length.toLocaleString("en-US")} bp will be{" "}
            {draft.target.kind === "insert" ? "inserted" : "inserted over the selection"}
            {draft.reverseComplement ? " as the reverse complement" : ""}.
          </p>
          {draft.reverseComplement && (
            <p className="modal__hint" data-testid="insert-bases-reverse-complement">
              Reverse-complement paste does not transfer copied features or primers.
            </p>
          )}
          <label className="insert-bases__transfer">
            <input
              type="checkbox"
              checked={transfer}
              disabled={annotations === null}
              onChange={(event) => {
                setTransfer(event.target.checked);
              }}
              data-testid="insert-bases-transfer"
            />
            Transfer features, primers, and DNA colors
          </label>
          {annotations === null ? (
            <p className="modal__hint" data-testid="insert-bases-no-annotations">
              The clipboard has no annotations to transfer.
            </p>
          ) : (
            <p className="modal__hint" data-testid="insert-bases-annotations">
              {String(annotations.features.length)} feature(s) and{" "}
              {String(annotations.primers.length)} primer(s) came with the copied bases.
            </p>
          )}
          {transfer && annotations !== null && (
            <p className="modal__hint" data-testid="insert-bases-warning">
              Pasting annotations (even partial ones) will also paste them into the recipient.
              {annotations.clippedFeatures === 0
                ? ""
                : ` ${String(annotations.clippedFeatures)} feature(s) cross the copied edge and will be clipped to the inserted bases.`}
            </p>
          )}
        </div>
        <footer className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
          <button
            ref={insertRef}
            type="button"
            className="primary-button"
            onClick={() => {
              onInsert(transfer);
            }}
            data-testid="insert-bases-insert"
          >
            Insert
          </button>
        </footer>
      </section>
    </div>
  );
}
