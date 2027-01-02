import { useRef, useState, type JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import type { CoordinateDialogMode } from "../dialog-state";
import { parseGoToCoordinate, parseSelectRangeCoordinates } from "../coordinate-dialog-model";

interface CoordinateDialogProps {
  readonly mode: "go-to" | "select-range";
  readonly document: MoleculeDocument | null;
  /** Move the caret to a validated 0-based core position. */
  readonly onGoTo: (position: number) => boolean;
  /** Apply validated half-open selection spans. */
  readonly onSelectRange: (spans: readonly Span[]) => boolean;
  readonly onClose: () => void;
}

function dialogTitle(mode: CoordinateDialogMode): string {
  return mode === "go-to" ? "Go To" : "Select Range";
}

/**
 * Shared coordinate prompt for Edit ▸ Go To and Edit ▸ Select Range.
 *
 * The dialog validates 1-based inclusive coordinates before calling the store,
 * so a refusal keeps the dialog open with the model's own explanation instead
 * of changing a selection or caret to an invalid position.
 */
export function CoordinateDialog({
  mode,
  document,
  onGoTo,
  onSelectRange,
  onClose,
}: CoordinateDialogProps): JSX.Element {
  const submitRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useDialogFocus(onClose, { initialFocus: submitRef });
  const [position, setPosition] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [error, setError] = useState<string | null>(null);
  const length = document?.residues.length ?? 0;
  const title = dialogTitle(mode);

  const submit = (): void => {
    if (document === null) {
      setError("Open a document first.");
      return;
    }
    if (mode === "go-to") {
      const parsed = parseGoToCoordinate(position, length);
      if (!parsed.ok) {
        setError(parsed.message);
        return;
      }
      if (!onGoTo(parsed.position)) {
        setError("The caret could not be moved in this document.");
        return;
      }
      onClose();
      return;
    }
    const parsed = parseSelectRangeCoordinates(start, end, length, document.topology);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    if (!onSelectRange(parsed.spans)) {
      setError("The selection could not be applied in this document.");
      return;
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="coordinate-dialog-title"
        data-testid="coordinate-dialog"
      >
        <header className="modal__header">
          <h2 id="coordinate-dialog-title">{title}</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="coordinate-dialog-empty">
              Open a document first. Coordinates are 1-based positions in the active document.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="coordinate-dialog-document">
                {document.name} · {length.toLocaleString("en-US")} residues · positions 1–
                {length.toLocaleString("en-US")}
              </p>
              {mode === "go-to" ? (
                <label className="modal__field">
                  <span>Position</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={position}
                    autoFocus
                    onChange={(event) => {
                      setPosition(event.target.value);
                      setError(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") submit();
                    }}
                    data-testid="coordinate-dialog-position"
                  />
                </label>
              ) : (
                <div className="modal__row">
                  <label className="modal__field">
                    <span>Start</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={start}
                      autoFocus
                      onChange={(event) => {
                        setStart(event.target.value);
                        setError(null);
                      }}
                      data-testid="coordinate-dialog-start"
                    />
                  </label>
                  <label className="modal__field">
                    <span>End</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={end}
                      onChange={(event) => {
                        setEnd(event.target.value);
                        setError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") submit();
                      }}
                      data-testid="coordinate-dialog-end"
                    />
                  </label>
                </div>
              )}
              {error !== null && (
                <p className="modal__error" role="alert" data-testid="coordinate-dialog-error">
                  {error}
                </p>
              )}
            </>
          )}
        </div>
        <div className="modal__footer">
          <button
            ref={submitRef}
            type="button"
            className="primary-button"
            onClick={submit}
            disabled={document === null}
            data-testid="coordinate-dialog-submit"
          >
            {mode === "go-to" ? "Go" : "Select Range"}
          </button>
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}
