import { useState, type JSX } from "react";
import type { Primer } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import { ColorPicker } from "./ColorPicker";
import type { PrimerWriteResult } from "../document-store";

interface PrimerColorDialogProps {
  readonly primer: Primer;
  readonly onSubmit: (color: string) => PrimerWriteResult;
  readonly onClose: () => void;
}

/**
 * Colour-only primer edit.
 *
 * The whole command is one `update-primer` with every other field taken from the
 * authority by the store, so the dialog cannot revert a name or sequence edited
 * elsewhere. The swatch previews the validated value; an invalid colour is
 * refused before a command is submitted.
 */
export function PrimerColorDialog({
  primer,
  onSubmit,
  onClose,
}: PrimerColorDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [color, setColor] = useState(primer.color ?? "");
  const [error, setError] = useState<string | null>(null);

  const submit = (): void => {
    setError(null);
    const result = onSubmit(color);
    if (!result.ok) {
      setError(`${result.code}: ${result.message}`);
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
        aria-labelledby="primer-color-dialog-title"
        data-testid="primer-color-dialog"
      >
        <header className="modal__header">
          <h2 id="primer-color-dialog-title">Primer Color</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint" data-testid="primer-color-primer">
            {primer.name} · {String(primer.sequence.length)} bases. Only the colour changes; the
            sequence, binding site, name and description are untouched.
          </p>
          <label className="modal__field">
            <span>Colour</span>
            <span className="modal__row">
              <ColorPicker
                value={color}
                onChange={setColor}
                label="primer colour"
                testId="primer-color-picker"
              />
              <input
                value={color}
                placeholder="#rrggbb"
                aria-label="Colour"
                aria-invalid={error !== null}
                aria-describedby={
                  error === null ? "primer-color-hint" : "primer-color-hint primer-color-error"
                }
                onChange={(event) => {
                  setColor(event.target.value);
                }}
                data-testid="primer-color-input"
              />
            </span>
          </label>
          <p className="modal__hint" id="primer-color-hint">
            Colour is a hex value: a leading # followed by three or six hexadecimal digits. Leave it
            empty to clear the colour. The change is one command, so one undo restores the previous
            colour.
          </p>
          {error !== null && (
            <p
              className="modal__error"
              role="alert"
              id="primer-color-error"
              data-testid="primer-color-error"
            >
              {error}
            </p>
          )}
        </div>
        <div className="modal__footer">
          <button
            type="button"
            className="primary-button"
            onClick={submit}
            data-testid="primer-color-submit"
          >
            Apply Colour
          </button>
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}
