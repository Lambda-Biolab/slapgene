import { useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";

import type { CreateDocumentPayload, DocumentCreateResponse } from "../../../shared/ipc";
import { useDialogFocus } from "../dialog-focus";
import { createPayloadFromSelection } from "../selection-create";

interface NewFromSelectionDialogProps {
  readonly document: MoleculeDocument | null;
  readonly spans: readonly Span[];
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onCreate: (payload: CreateDocumentPayload) => Promise<DocumentCreateResponse | null>;
}

/**
 * New file from the active range selection.
 *
 * The rule is stated in the dialog because it decides what disappears: an
 * annotation wholly inside the range is kept (and re-based to the fragment),
 * one that crosses either boundary is dropped, and the fragment is linear
 * unless it is the whole molecule. Primers have no stored coordinates in the
 * core contract, so a primer is kept when its binding sequence is found inside
 * the extracted residues on either strand.
 */
export function NewFromSelectionDialog({
  document,
  spans,
  busy,
  onClose,
  onCreate,
}: NewFromSelectionDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [name, setName] = useState(document === null ? "Selection" : `${document.name} selection`);
  const [refusal, setRefusal] = useState<string | null>(null);
  const result = createPayloadFromSelection(document, spans, name);

  const submit = async (): Promise<void> => {
    if (!result.ok) return;
    setRefusal(null);
    const response = await onCreate(result.payload);
    if (response === null || !response.ok) {
      setRefusal(
        response === null
          ? "The document service did not respond"
          : `${response.code}: ${response.message}`,
      );
      return;
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-from-selection-title"
        data-testid="new-from-selection-dialog"
      >
        <header className="modal__header">
          <h2 id="new-from-selection-title">New File from Selection</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint" data-testid="new-from-selection-rule">
            The new document contains exactly the selected bases. A feature or primer wholly inside
            the range is kept; one that crosses either boundary is dropped, never clipped. The
            fragment is linear unless the selection is the whole molecule. Translation records, edit
            markers and History are not copied, and a primer counts as inside when its binding
            sequence is found in the extracted residues on either strand.
          </p>

          {result.ok ? (
            <>
              <label className="modal__field">
                <span>Name</span>
                <input
                  value={name}
                  spellCheck={false}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                  data-testid="new-from-selection-name"
                />
              </label>
              <p
                className="modal__hint"
                aria-live="polite"
                data-testid="new-from-selection-summary"
              >
                {`${result.summary.length.toLocaleString("en-US")} residues from ${String(
                  result.summary.start,
                )}–${String(result.summary.end)} (0-based, half-open), ${result.summary.topology} · ${String(
                  result.summary.keptFeatures,
                )} of ${String(
                  result.summary.keptFeatures + result.summary.droppedFeatures,
                )} features kept, ${String(result.summary.droppedFeatures)} dropped · ${String(
                  result.summary.keptPrimers,
                )} of ${String(
                  result.summary.keptPrimers + result.summary.droppedPrimers,
                )} primers kept, ${String(result.summary.droppedPrimers)} dropped`}
              </p>
            </>
          ) : (
            <p className="modal__error" role="alert" data-testid="new-from-selection-refusal">
              {result.code}: {result.message}
            </p>
          )}

          {refusal !== null && (
            <p className="modal__error" role="alert" data-testid="new-from-selection-error">
              {refusal}
            </p>
          )}
        </div>
        <div className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={busy || !result.ok}
            onClick={() => {
              void submit();
            }}
            data-testid="new-from-selection-create"
          >
            Create
          </button>
        </div>
      </section>
    </div>
  );
}
