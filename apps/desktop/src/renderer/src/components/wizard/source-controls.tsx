/**
 * The shared source-document selector and orientation control.
 *
 * The Vector step and the Fragment row editor each pick one open document as
 * their source and each declare a +/− orientation with the same two options.
 * These are the shared presentations of those two selectors: one offer list,
 * one option shape, one orientation vocabulary. Callers keep their own labels,
 * test IDs and callback intent; this module never opens a document, resolves a
 * path or touches selection state, so the drop/open/recent authority in
 * `SourcePorts` and the parent dialogs stay the only doors to a source.
 */
import type { JSX } from "react";
import type { MoleculeDocument, Span } from "@slapgene/core";

import "./source-controls.css";

/** `Selection 5–20`, or the sentence that no range was captured. */
export function regionChoiceLabel(range: Span | null): string {
  if (range === null || range.kind !== "range") {
    return "Selection (none captured)";
  }
  return `Selection ${String(range.start + 1)}–${String(range.end)}`;
}

/** The orientation selector's props: one label, one test ID, one callback. */
interface OrientationSelectProps {
  readonly label: string;
  readonly testId: string;
  readonly value: "+" | "-";
  /** Receives the normalized value: always "+" or "-", never free text. */
  readonly onChange: (value: "+" | "-") => void;
}

/**
 * The graphical +/− orientation control.
 *
 * Two native radio segments replace the native select on the reference Vector
 * and Fragment panels. Native radios keep the browser's roving arrow-key and
 * wrap behavior, while the handler publishes the same normalized "+" / "-"
 * value through the caller's existing callback, so the selection and science
 * paths do not change. The glyph is decoration only; the input keeps an
 * explicit accessible name.
 */
export function OrientationButtons({
  label,
  testId,
  value,
  onChange,
}: OrientationSelectProps): JSX.Element {
  const choices = [
    { value: "+" as const, label: "Forward (+)", glyph: "→" },
    { value: "-" as const, label: "Reverse complement (−)", glyph: "←" },
  ];
  const labelId = `${testId}-label`;
  const groupName = `${testId}-orientation`;
  return (
    <div
      className="orientation-buttons"
      data-testid={testId}
      data-orientation={value === "-" ? "-" : "+"}
    >
      <span className="orientation-buttons__label" id={labelId}>
        {label}
      </span>
      <span className="orientation-buttons__group" role="radiogroup" aria-labelledby={labelId}>
        {choices.map((choice) => {
          const selected = value === choice.value;
          return (
            <label
              key={choice.value}
              className="orientation-buttons__segment"
              data-selected={selected ? "true" : "false"}
            >
              <input
                type="radio"
                name={groupName}
                value={choice.value}
                checked={selected}
                aria-label={choice.label}
                title={choice.label}
                data-testid={`${testId}-${choice.value === "+" ? "forward" : "reverse"}`}
                onChange={(event) => {
                  onChange(event.target.value === "-" ? "-" : "+");
                }}
              />
              <span aria-hidden="true">{choice.glyph}</span>
            </label>
          );
        })}
      </span>
    </div>
  );
}

/** The source-document selector's props: the offer, the value and one pick. */
interface DocumentSourceSelectProps {
  readonly label: string;
  readonly testId: string;
  /** The currently chosen document id, or "" for the "No document" option. */
  readonly value: string;
  /** The open documents the name lookup reads; may be the offer itself. */
  readonly documents: readonly MoleculeDocument[];
  /** The documents the selector offers, in offer order. */
  readonly offerOrder: readonly MoleculeDocument[];
  /** When given, the option whose id matches this one says " · vector". */
  readonly vectorDocumentId?: string | undefined;
  /** The remedy anchor for a real, focusable select; presentation only. */
  readonly remedyFocus?: string | undefined;
  /**
   * Publishes exactly the chosen id and the offer's name for it, or null when
   * the id names no open document. Callers keep their own fallback name.
   */
  readonly onPick: (documentId: string, documentName: string | null) => void;
}

/**
 * The shared "Source document" select over the open-document offer.
 *
 * The option shape is one per open document: its name, its topology in
 * parentheses, and the vector marker only where the caller names the vector.
 * Changing the select never resolves a path or reads residues; it hands the
 * chosen id (and the offer's name for it) to the caller, which decides what a
 * choice means for its own source.
 */
export function DocumentSourceSelect({
  label,
  testId,
  value,
  documents,
  offerOrder,
  vectorDocumentId,
  remedyFocus,
  onPick,
}: DocumentSourceSelectProps): JSX.Element {
  return (
    <label className="modal__field">
      <span>{label}</span>
      <select
        value={value}
        onChange={(event) => {
          const documentId = event.target.value;
          const next = documents.find((entry) => entry.documentId === documentId);
          onPick(documentId, next?.name ?? null);
        }}
        data-testid={testId}
        {...(remedyFocus === undefined ? {} : { "data-remedy-focus": remedyFocus })}
      >
        <option value="">No document</option>
        {offerOrder.map((entry) => (
          <option key={entry.documentId} value={entry.documentId}>
            {entry.name} ({entry.topology})
            {entry.documentId === vectorDocumentId ? " · vector" : ""}
          </option>
        ))}
      </select>
    </label>
  );
}
