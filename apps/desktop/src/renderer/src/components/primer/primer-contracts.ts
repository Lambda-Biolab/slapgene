/**
 * Frozen contracts for the Add Primer editor, its insertion annotations and the
 * binding preview.
 *
 * Three independently developed modules meet here, so the shapes below are the
 * boundary and not an implementation detail:
 * - the primer draft editor owns transient editing state and implements
 *   `PrimerDraftController`;
 * - the insertion tools produce `PrimerInsertion` values, never raw sequence
 *   strings with side effects;
 * - the binding preview consumes the science `PrimerHybridizationOutput` and the
 *   chosen site ordinal, never its own search of the template.
 *
 * Coordinates in this module are 0-based half-open over the full primer string.
 * A cursor is `{ start, end }` with `start === end`. A selected range is replaced
 * by an insertion. Annotation spans always sit inside the sequence and are
 * updated or dropped by the draft reducer, so a stale span can never highlight
 * bases the user did not insert.
 *
 * An annotation records what the editor inserted. It is never evidence that the
 * bases anneal, and it is never written to the document as a template feature.
 */
import type { MoleculeDocument } from "@slapgene/core";
import type { PrimerHybridizationOutput } from "@slapgene/science";

/** The three insertion tools SnapGene offers inside the primer sequence. */
type PrimerInsertionKind = "codon" | "restriction-site" | "short-feature";

/**
 * One inserted DNA segment, tracked for highlighting and hover text.
 *
 * `label` is what the user sees: an enzyme name such as `EcoRI`, an amino-acid
 * codon such as `Ala (GCA)`, or a short feature such as `6xHis`. The span is the
 * inserted DNA itself, which is what the insertion highlight covers.
 *
 * A restriction-site insertion carries two extra spans so the editor can colour
 * the recognition motif differently from the flank it added:
 * - `recognition` is the motif's own bases; drawing it as an insertion colour
 *   would claim the tool typed them and hide that they are the enzyme site.
 * - `flank` is the extra 5' bases the tool added, when any. Both are absolute
 *   0-based half-open spans over the full primer and stay inside `start..end`;
 *   the draft reducer shifts them with the annotation and mirrors them on
 *   reverse complement, and drops a span that no longer fits.
 */
export interface PrimerInsertionAnnotation {
  readonly id: string;
  readonly kind: PrimerInsertionKind;
  readonly label: string;
  readonly start: number;
  readonly end: number;
  readonly recognition?: { readonly start: number; readonly end: number };
  readonly flank?: { readonly start: number; readonly end: number };
}

/** The three treatments the editable primer field draws on inserted bases. */
export type PrimerDecorationKind = "insertion" | "recognition" | "flank";

/**
 * One contiguous run of decorated bases in the editable primer field.
 *
 * A run is derived from `PrimerInsertionAnnotation` spans, never stored: the
 * annotation remains the single record of what a tool inserted, and this is the
 * drawing computed from it. Runs never overlap and never cover a base twice, so
 * a textarea decoration layer can render them in order as plain text with the
 * unannotated bases between them.
 */
export interface PrimerDecorationSegment {
  readonly annotationId: string;
  readonly kind: PrimerInsertionAnnotation["kind"];
  readonly label: string;
  readonly segment: PrimerDecorationKind;
  readonly start: number;
  readonly end: number;
}

/** A cursor (`start === end`) or a selected range over the full primer. */
export interface PrimerSequenceSelection {
  readonly start: number;
  readonly end: number;
}

/** The sequence editing state a draft reducer owns. */
export interface PrimerDraftState {
  /** The full synthesized primer, 5' to 3'. The single canonical sequence. */
  readonly sequence: string;
  readonly selection: PrimerSequenceSelection;
  readonly annotations: readonly PrimerInsertionAnnotation[];
}

/** One DNA sequence a tool wants inserted, with the annotation it carries. */
export interface PrimerInsertion {
  /** The bases to insert, 5' to 3' in the primer's orientation. */
  readonly sequence: string;
  readonly kind: PrimerInsertionKind;
  readonly label: string;
  /**
   * The recognition motif inside `sequence`, 0-based half-open relative to its
   * first base. Absent for an insertion that has no motif. A motif with IUPAC
   * ambiguity codes is a deliberate synthesis warning, not a definite oligo.
   */
  readonly recognition?: { readonly start: number; readonly end: number };
  /** The extra 5' bases the tool added, relative to `sequence`; absent when none. */
  readonly flank?: { readonly start: number; readonly end: number };
}

/**
 * The editing operations the dialog drives. The implementation is dialog-local:
 * it never mutates the document, never calls the science engine and never writes
 * the store. Every operation preserves the selection invariants.
 */
export interface PrimerDraftController {
  readonly state: PrimerDraftState;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** Move the cursor or select a range; the range is clamped to the sequence. */
  select(selection: PrimerSequenceSelection): void;
  /** Replace the current selection (or insert at the cursor) with `insertion`. */
  insert(insertion: PrimerInsertion): void;
  /** Delete the selected bases; a cursor deletes nothing. */
  deleteSelection(): void;
  /** Replace the whole sequence, dropping annotations that no longer apply. */
  replaceSequence(sequence: string): void;
  /** Reverse-complement the full primer and remap every annotation. */
  reverseComplement(): void;
  undo(): void;
  redo(): void;
}

/**
 * The binding preview's inputs.
 *
 * `document` is the real template (the preview may project a window of it but
 * must not mutate it). `hybridization` is the current science result, and
 * `siteIndex` selects one of its sites. `null` means no result yet or a running
 * analysis; the preview must show a loading or empty state, never the previous
 * site's drawing.
 */
export interface PrimerPreviewInput {
  readonly document: MoleculeDocument | null;
  readonly hybridization: PrimerHybridizationOutput | null;
  readonly siteIndex: number | null;
  readonly availableWidth: number;
}
