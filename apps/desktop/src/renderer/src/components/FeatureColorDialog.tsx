import { useState, type JSX } from "react";
import type { Feature } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import { ColorPicker } from "./ColorPicker";
import type { FeatureWriteResult } from "../document-store";

interface FeatureColorDialogProps {
  readonly feature: Feature;
  readonly onSubmit: (color: string) => FeatureWriteResult;
  readonly onClose: () => void;
}

/**
 * Colour-only feature edit.
 *
 * The whole command is one `update-feature` with every other field taken from
 * the authority by the store, so the dialog cannot revert a name, type, strand,
 * location or qualifier edited elsewhere. The swatch previews the validated
 * value; an invalid colour is refused before a command is submitted.
 */
export function FeatureColorDialog({
  feature,
  onSubmit,
  onClose,
}: FeatureColorDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [color, setColor] = useState(feature.color ?? "");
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
        aria-labelledby="feature-color-dialog-title"
        data-testid="feature-color-dialog"
      >
        <header className="modal__header">
          <h2 id="feature-color-dialog-title">Feature Color</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint" data-testid="feature-color-feature">
            {feature.name} · {feature.type}. Only the colour changes; the name, type, strand,
            location and qualifiers are untouched.
          </p>
          <label className="modal__field">
            <span>Colour</span>
            <span className="modal__row">
              <ColorPicker
                value={color}
                onChange={setColor}
                label="feature colour"
                testId="feature-color-picker"
              />
              <input
                value={color}
                placeholder="#rrggbb"
                aria-label="Colour"
                aria-invalid={error !== null}
                aria-describedby={
                  error === null ? "feature-color-hint" : "feature-color-hint feature-color-error"
                }
                onChange={(event) => {
                  setColor(event.target.value);
                }}
                data-testid="feature-color-input"
              />
            </span>
          </label>
          <p className="modal__hint" id="feature-color-hint">
            A hex value: a leading # followed by three or six hexadecimal digits, or an empty field
            for no colour. The value is stored in the core document and written to .dna and GenBank;
            the .sdna container keeps it exactly.
          </p>
          {error !== null && (
            <p
              className="modal__error"
              role="alert"
              id="feature-color-error"
              data-testid="feature-color-error"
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
            data-testid="feature-color-submit"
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
