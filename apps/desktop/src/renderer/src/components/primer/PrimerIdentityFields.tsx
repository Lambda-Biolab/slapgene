/**
 * The primer's identity row and its options row.
 *
 * The identity row is name, description and colour on one line, with no
 * fieldset border or legend. The options row is the 5' phosphorylation checkbox
 * on the left and the reverse-complement action on the right. Every value is a
 * prop and every edit is a callback, so the dialog owns the draft and this
 * component owns only the form semantics: labels, invalid state and the
 * association between a control and the refusal paragraph.
 */
import type { JSX } from "react";

import { ColorPicker } from "../ColorPicker";

/** Which identity control a refusal is about, or null when it is not field-specific. */
type PrimerIdentityErrorField = "name" | "description" | "colour" | null;

const ERROR_ID = "primer-identity-error";

/** The ids describing a control: its hint, plus the refusal when the refusal is its own. */
function describedBy(
  hintId: string | undefined,
  field: Exclude<PrimerIdentityErrorField, null>,
  errorField: PrimerIdentityErrorField,
): string | undefined {
  const ids = hintId === undefined ? [] : [hintId];
  if (errorField === field) ids.push(ERROR_ID);
  return ids.length === 0 ? undefined : ids.join(" ");
}

interface PrimerIdentityFieldsProps {
  readonly name: string;
  readonly description: string;
  readonly color: string;
  readonly disabled?: boolean;
  readonly errorField?: PrimerIdentityErrorField;
  readonly errorMessage?: string | null;
  readonly onNameChange: (value: string) => void;
  readonly onDescriptionChange: (value: string) => void;
  readonly onColorChange: (value: string) => void;
}

/** Name, description and colour on one compact row. */
export function PrimerIdentityFields({
  name,
  description,
  color,
  disabled = false,
  errorField = null,
  errorMessage = null,
  onNameChange,
  onDescriptionChange,
  onColorChange,
}: PrimerIdentityFieldsProps): JSX.Element {
  return (
    <>
      <div className="primer-identity" data-testid="primer-identity-fields">
        <label className="modal__field primer-identity__name">
          <span>Name</span>
          <input
            value={name}
            disabled={disabled}
            aria-invalid={errorField === "name"}
            aria-describedby={describedBy(undefined, "name", errorField)}
            onChange={(event) => {
              onNameChange(event.target.value);
            }}
            data-testid="primer-identity-name"
          />
        </label>
        <label className="modal__field primer-identity__description">
          <span>Description</span>
          <input
            value={description}
            disabled={disabled}
            aria-invalid={errorField === "description"}
            aria-describedby={describedBy(undefined, "description", errorField)}
            onChange={(event) => {
              onDescriptionChange(event.target.value);
            }}
            data-testid="primer-identity-description"
          />
        </label>
        <label className="modal__field primer-identity__colour">
          <span>Colour</span>
          <span className="primer-identity__colour-field">
            <ColorPicker
              value={color}
              onChange={onColorChange}
              label="primer colour"
              testId="primer-identity-color-picker"
            />
            <input
              value={color}
              placeholder="#rrggbb"
              aria-label="Colour"
              disabled={disabled}
              aria-invalid={errorField === "colour"}
              aria-describedby={describedBy(undefined, "colour", errorField)}
              onChange={(event) => {
                onColorChange(event.target.value);
              }}
              data-testid="primer-identity-color"
            />
          </span>
        </label>
      </div>
      {errorMessage === null ? null : (
        <p className="modal__error" role="alert" id={ERROR_ID} data-testid="primer-identity-error">
          {errorMessage}
        </p>
      )}
    </>
  );
}

interface PrimerOptionsRowProps {
  readonly phosphorylated5Prime: boolean;
  /** False when the primer has no bases, which is the only case reverse complement refuses. */
  readonly canReverseComplement: boolean;
  readonly disabled?: boolean;
  readonly onPhosphorylatedChange: (value: boolean) => void;
  readonly onReverseComplement: () => void;
}

/** 5' phosphorylation on the left, reverse complement on the right. */
export function PrimerOptionsRow({
  phosphorylated5Prime,
  canReverseComplement,
  disabled = false,
  onPhosphorylatedChange,
  onReverseComplement,
}: PrimerOptionsRowProps): JSX.Element {
  return (
    <div className="primer-options-row" data-testid="primer-options-row">
      <label className="primer-options-row__phosphorylated">
        <input
          type="checkbox"
          checked={phosphorylated5Prime}
          disabled={disabled}
          onChange={(event) => {
            onPhosphorylatedChange(event.target.checked);
          }}
          data-testid="primer-identity-phosphorylated"
        />
        <span>5′ Phosphorylated</span>
      </label>
      <button
        type="button"
        className="link-button"
        disabled={disabled || !canReverseComplement}
        onClick={onReverseComplement}
        data-testid="primer-identity-reverse-complement"
      >
        Reverse Complement
      </button>
    </div>
  );
}
