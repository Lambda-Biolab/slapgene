/**
 * Shared presentational pieces of the three primer insertion tools.
 *
 * Each tool composes the same orientation toggle, refusal message and Insert
 * action. Keeping them here means the three tools cannot disagree about the
 * disabled rule, the alert semantics or the test ids, and each tool's own render
 * function stays small enough to read in one pass.
 *
 * Nothing here composes sequence: the `PrimerInsertionResolution` arrives from
 * `primer-insertion-catalog`, which owns every value rule. The selected controls
 * in each card already show the bases that Insert would add, so there is no
 * separate "Inserts ..." preview line.
 */
import type { JSX } from "react";
import { reverseComplement, type EnzymeDefinition } from "@slapgene/science";

import type { PrimerInsertion } from "./primer-contracts";
import { motifAmbiguityCodes, type PrimerInsertionResolution } from "./primer-insertion-catalog";

/**
 * The motif the primer will carry, named with its length. The orientation is
 * part of the insertion, so the line shows the bases Insert will add: a
 * non-palindromic site reads as its reverse complement when the toggle is on.
 */
function MotifSummary({
  enzyme,
  reverseComplemented,
}: {
  readonly enzyme: EnzymeDefinition;
  readonly reverseComplemented: boolean;
}): JSX.Element {
  const motif = reverseComplemented ? reverseComplement(enzyme.site) : enzyme.site;
  return (
    <p
      className="primer-insertion__value primer-insertion__value--sentence"
      data-testid="primer-enzyme-motif-summary"
    >
      {`Motif ${motif} · ${String(motif.length)} bases · the enzyme site`}
    </p>
  );
}

/** The synthesis warning for a catalog motif that publishes IUPAC ambiguity. */
function AmbiguityWarning({
  enzyme,
  codes,
}: {
  readonly enzyme: EnzymeDefinition;
  readonly codes: readonly string[];
}): JSX.Element | null {
  if (codes.length === 0) return null;
  return (
    <p
      className="primer-insertion__warning"
      role="status"
      data-testid="primer-enzyme-ambiguity-warning"
    >
      {`${enzyme.name} publishes the IUPAC ambiguity code ${codes.join(", ")} in ` +
        `${enzyme.site}. The primer will carry ${enzyme.site}, so its synthesis must ` +
        "resolve those positions; this is not a definite A/C/G/T sequence and the tool " +
        "does not substitute a base for you."}
    </p>
  );
}

/** The flank the user added, with its bases, length and side of the motif. */
function FlankSummary({ insertion }: { readonly insertion: PrimerInsertion | null }): JSX.Element {
  const flank = insertion?.flank;
  if (insertion === null || flank === undefined) {
    return (
      <p
        className="primer-insertion__value primer-insertion__value--sentence"
        data-testid="primer-enzyme-flank-summary"
      >
        No flank added: the insertion is the enzyme site alone.
      </p>
    );
  }
  const bases = insertion.sequence.slice(flank.start, flank.end);
  const side = flank.start >= (insertion.recognition?.start ?? 0) ? "3'" : "5'";
  return (
    <p
      className="primer-insertion__value primer-insertion__value--sentence"
      data-testid="primer-enzyme-flank-summary"
    >
      {`Added flank ${bases} · ${String(bases.length)} bases · ${side} of the motif`}
    </p>
  );
}

/**
 * The parts of a restriction-site insertion, named separately.
 *
 * The motif line is the catalog site the primer will carry; the flank line is
 * the extra bases the user chose, with their exact bases, length and position
 * relative to the motif. A motif with IUPAC ambiguity codes announces that the
 * primer is not a definite A/C/G/T sequence; the inserted DNA keeps the
 * published site either way.
 */
export function EnzymeInsertionSummary({
  enzyme,
  resolution,
  reverseComplemented = false,
}: {
  readonly enzyme: EnzymeDefinition | null;
  readonly resolution: PrimerInsertionResolution;
  readonly reverseComplemented?: boolean;
}): JSX.Element | null {
  if (enzyme === null) return null;
  return (
    <>
      <MotifSummary enzyme={enzyme} reverseComplemented={reverseComplemented} />
      <AmbiguityWarning enzyme={enzyme} codes={motifAmbiguityCodes(enzyme.site)} />
      <FlankSummary insertion={resolution.ok ? resolution.insertion : null} />
    </>
  );
}

/** The announced refusal, or nothing when the insertion is valid. */
export function InsertionError({
  id,
  testId,
  resolution,
}: {
  readonly id: string;
  readonly testId: string;
  readonly resolution: PrimerInsertionResolution;
}): JSX.Element | null {
  if (resolution.ok) return null;
  return (
    <p className="modal__error" role="alert" id={id} data-testid={testId}>
      {resolution.message}
    </p>
  );
}

/** The orientation checkbox shared by the three tools. */
export function InsertionToggle({
  checked,
  testId,
  onChange,
}: {
  readonly checked: boolean;
  readonly testId: string;
  readonly onChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <label className="primer-insertion__toggle">
      <input
        type="checkbox"
        checked={checked}
        data-testid={testId}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <span>Reverse complement</span>
    </label>
  );
}

/**
 * The Insert action.
 *
 * It is disabled when the host disabled the tool or the catalog refused the
 * composition, so a refused insertion can never reach the controller.
 */
export function InsertionActions({
  disabled,
  resolution,
  testId,
  onInsert,
}: {
  readonly disabled: boolean;
  readonly resolution: PrimerInsertionResolution;
  readonly testId: string;
  readonly onInsert: (insertion: PrimerInsertion) => void;
}): JSX.Element {
  const insertion: PrimerInsertion | null = resolution.ok ? resolution.insertion : null;
  return (
    <div className="primer-insertion__actions">
      <button
        type="button"
        className="primary-button"
        disabled={disabled || insertion === null}
        data-testid={testId}
        onClick={() => {
          if (insertion !== null) onInsert(insertion);
        }}
      >
        Insert
      </button>
    </div>
  );
}
