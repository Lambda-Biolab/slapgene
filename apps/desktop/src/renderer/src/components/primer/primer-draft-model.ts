/**
 * Dialog-local draft state for the full-length primer editor.
 *
 * The reducer in this module owns exactly the transient editing state of one
 * primer: the full 5'->3' sequence, the selection over it, the segments the
 * insertion tools added, and a bounded undo/redo history. It never reads a
 * document, never calls the science engine and never writes the store.
 *
 * Annotation spans are 0-based half-open over the full primer, matching
 * `primer-contracts.ts`. Every edit remaps them by range rather than by index
 * arithmetic alone: an insertion or deletion outside a span moves it, one that
 * touches the annotated bases drops it. Reverse-complementing maps a span from
 * the reverse-complemented DNA at its new position and drops it when the bases
 * there are not the expected complement.
 *
 * The reducer is pure, so the hook in `use-primer-draft.ts` is a thin adapter
 * and every rule below is tested without a DOM.
 */
import { reverseComplement } from "@slapgene/science";

import type {
  PrimerDecorationKind,
  PrimerDecorationSegment,
  PrimerDraftState,
  PrimerInsertion,
  PrimerInsertionAnnotation,
  PrimerSequenceSelection,
} from "./primer-contracts";

/** Longest undo stack the dialog keeps; older states are discarded. */
const PRIMER_DRAFT_HISTORY_LIMIT = 50;

/** IUPAC DNA alphabet the sequence and every insertion may contain. */
const PRIMER_DNA_PATTERN = /^[ACGTRYSWKMBDHVN]*$/u;

/** Annotation ids are generated from this prefix plus a monotonic number. */
const ANNOTATION_ID_PREFIX = "primer-annotation-";
const ANNOTATION_ID_PATTERN = /^primer-annotation-(\d+)$/u;

/** One named refusal from an edit; the component shows the message. */
export interface PrimerDraftRefusal {
  readonly code: string;
  readonly message: string;
}

/** A sanitized DNA string, or the refusal that explains why it was rejected. */
type PrimerSequenceResult =
  | { readonly ok: true; readonly value: string }
  | ({ readonly ok: false } & PrimerDraftRefusal);

/** The initial values the dialog hands the editor when it opens. */
export interface PrimerDraftInit {
  readonly sequence?: string;
  readonly selection?: PrimerSequenceSelection;
  readonly annotations?: readonly PrimerInsertionAnnotation[];
}

/** The reducer's whole state: the draft plus its history and last refusal. */
interface PrimerDraftHistory {
  readonly present: PrimerDraftState;
  readonly past: readonly PrimerDraftState[];
  readonly future: readonly PrimerDraftState[];
  readonly nextAnnotationId: number;
  readonly refusal: PrimerDraftRefusal | null;
}

/** Everything the dialog can ask the draft to do. */
type PrimerDraftAction =
  | { readonly type: "select"; readonly selection: PrimerSequenceSelection }
  | { readonly type: "insert"; readonly insertion: PrimerInsertion }
  | { readonly type: "delete-selection" }
  | { readonly type: "replace-sequence"; readonly sequence: string }
  | {
      readonly type: "edit-sequence";
      readonly sequence: string;
      readonly selection?: PrimerSequenceSelection;
    }
  | { readonly type: "reverse-complement" }
  | { readonly type: "undo" }
  | { readonly type: "redo" }
  | { readonly type: "clear-refusal" };

/** Fold a position into `0..length`; a non-finite input becomes 0. */
function clampPosition(value: number, length: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(Math.trunc(value), 0), length);
}

/** Order and clamp a selection so `start <= end` and both sit inside the sequence. */
export function clampPrimerSelection(
  selection: PrimerSequenceSelection,
  length: number,
): PrimerSequenceSelection {
  const start = clampPosition(selection.start, length);
  const end = clampPosition(selection.end, length);
  return start <= end ? { start, end } : { start: end, end: start };
}

/**
 * Sanitize pasted or edited DNA: drop whitespace, uppercase, and accept only
 * the IUPAC DNA alphabet. An empty string is valid here because the user may
 * clear the field; `normalisePrimerPaste` is the non-empty variant.
 */
export function normalisePrimerSequence(raw: string): PrimerSequenceResult {
  const value = raw.replace(/\s+/gu, "").toUpperCase();
  if (PRIMER_DNA_PATTERN.test(value)) return { ok: true, value };
  const invalid = /[^ACGTRYSWKMBDHVN]/u.exec(value)?.[0] ?? "?";
  if (invalid.toUpperCase() === "U") {
    return {
      ok: false,
      code: "primer-draft.not-dna",
      message: "Primers are DNA. Replace U with T; RNA bases are not accepted here.",
    };
  }
  return {
    ok: false,
    code: "primer-draft.not-dna",
    message:
      `The "${invalid}" character is not a DNA base. ` +
      "Use A, C, G, T or an IUPAC ambiguity code (R, Y, S, W, K, M, B, D, H, V, N).",
  };
}

/** The paste variant: sanitized DNA that must contain at least one base. */
export function normalisePrimerPaste(raw: string): PrimerSequenceResult {
  const result = normalisePrimerSequence(raw);
  if (!result.ok) return result;
  if (result.value.length === 0) {
    return {
      ok: false,
      code: "primer-draft.empty",
      message: "The pasted text contains no DNA bases, so nothing was inserted.",
    };
  }
  return result;
}

/** An insertion's bases, refused when empty or not DNA. */
function normalisePrimerInsertion(insertion: PrimerInsertion): PrimerSequenceResult {
  const result = normalisePrimerSequence(insertion.sequence);
  if (!result.ok) return result;
  if (result.value.length === 0) {
    return {
      ok: false,
      code: "primer-draft.empty",
      message: "An insertion needs at least one DNA base.",
    };
  }
  return result;
}

/** A 0-based half-open span; annotation members share this local shape. */
type PrimerSpan = { readonly start: number; readonly end: number };

/** An annotation's optional recognition and flank spans. */
type AnnotationSpans = Pick<PrimerInsertionAnnotation, "recognition" | "flank">;

/** Fold a relative span into the primer, or drop it when it does not fit. */
function absoluteSpan(
  span: PrimerSpan | undefined,
  offset: number,
  length: number,
): PrimerSpan | undefined {
  if (span === undefined) return undefined;
  const start = Math.trunc(span.start);
  const end = Math.trunc(span.end);
  return Number.isFinite(start) && start >= 0 && end > start && end <= length
    ? { start: offset + start, end: offset + end }
    : undefined;
}

/** The insertion's optional spans mapped onto the primer at `offset`. */
function insertionSpans(
  insertion: PrimerInsertion,
  offset: number,
  length: number,
): AnnotationSpans {
  const recognition = absoluteSpan(insertion.recognition, offset, length);
  const flank = absoluteSpan(insertion.flank, offset, length);
  return {
    ...(recognition === undefined ? {} : { recognition }),
    ...(flank === undefined ? {} : { flank }),
  };
}

/** Shift both optional spans by `delta`, keeping them with their annotation. */
function shiftedSpans(annotation: PrimerInsertionAnnotation, delta: number): AnnotationSpans {
  const shift = (span: PrimerSpan | undefined): PrimerSpan | undefined =>
    span === undefined ? undefined : { start: span.start + delta, end: span.end + delta };
  const recognition = shift(annotation.recognition);
  const flank = shift(annotation.flank);
  return {
    ...(recognition === undefined ? {} : { recognition }),
    ...(flank === undefined ? {} : { flank }),
  };
}

/**
 * Mirror both optional spans onto a reverse-complemented annotation.
 *
 * `newStart` is the annotation's mirrored start, so a span's offset from the
 * annotation start becomes its offset from the mirrored end. The relative order
 * of a 5' flank and a 3' recognition motif is therefore preserved, which is the
 * only mapping that keeps the motif on the bases it was inserted as.
 */
function mirroredSpans(annotation: PrimerInsertionAnnotation, newStart: number): AnnotationSpans {
  const mirror = (span: PrimerSpan | undefined): PrimerSpan | undefined =>
    span === undefined
      ? undefined
      : {
          start: newStart + (annotation.end - span.end),
          end: newStart + (annotation.end - span.start),
        };
  const recognition = mirror(annotation.recognition);
  const flank = mirror(annotation.flank);
  return {
    ...(recognition === undefined ? {} : { recognition }),
    ...(flank === undefined ? {} : { flank }),
  };
}

/** Keep the spans that still sit inside their annotation, ordered and non-empty. */
function validSpans(
  annotation: PrimerInsertionAnnotation,
  start: number,
  end: number,
): AnnotationSpans {
  const keep = (span: PrimerSpan | undefined): PrimerSpan | undefined =>
    span !== undefined && span.start >= start && span.end <= end && span.end > span.start
      ? { start: span.start, end: span.end }
      : undefined;
  const recognition = keep(annotation.recognition);
  const flank = keep(annotation.flank);
  return {
    ...(recognition === undefined ? {} : { recognition }),
    ...(flank === undefined ? {} : { flank }),
  };
}

/** Keep only spans that sit wholly inside the sequence, ordered by start. */
function validAnnotations(
  annotations: readonly PrimerInsertionAnnotation[],
  length: number,
): readonly PrimerInsertionAnnotation[] {
  return annotations
    .filter((annotation) => annotation.start >= 0 && annotation.end > annotation.start)
    .filter((annotation) => annotation.end <= length)
    .map((annotation) => {
      const start = Math.trunc(annotation.start);
      const end = Math.trunc(annotation.end);
      // Rebuild without the optional spans first: omitting an invalid span with
      // a spread would leave the original member in place.
      return {
        id: annotation.id,
        kind: annotation.kind,
        label: annotation.label,
        start,
        end,
        ...validSpans(annotation, start, end),
      };
    })
    .sort((left, right) => left.start - right.start);
}

/** Which treatment wins where two annotations cover the same base. */
const DECORATION_PRIORITY: Readonly<Record<PrimerDecorationKind, number>> = {
  insertion: 1,
  flank: 2,
  recognition: 3,
};

/** The annotation that owns one decorated base, and the run it belongs to. */
interface PrimerDecoratedBase {
  readonly segment: PrimerDecorationKind;
  readonly annotation: PrimerInsertionAnnotation;
}

/**
 * The decorated runs the editable primer field draws, in sequence order.
 *
 * An annotation's bases are `insertion` unless its `recognition` or `flank`
 * span covers them; a motif therefore stays green-underlined while the extra
 * bases the tool added keep the insertion treatment. Where annotations overlap,
 * recognition beats flank and flank beats insertion, so the motif is never
 * hidden by a later insertion. The result never overlaps and never repeats a
 * base: the caller renders the gaps as plain text.
 */
export function primerDecorationSegments(
  sequence: string,
  annotations: readonly PrimerInsertionAnnotation[],
): readonly PrimerDecorationSegment[] {
  if (sequence.length === 0 || annotations.length === 0) return [];
  const bases = new Array<PrimerDecoratedBase | undefined>(sequence.length).fill(undefined);
  for (const annotation of annotations) {
    const start = Math.max(0, Math.trunc(annotation.start));
    const end = Math.min(sequence.length, Math.trunc(annotation.end));
    const paint = (span: PrimerSpan | undefined, segment: PrimerDecorationKind): void => {
      if (span === undefined) return;
      const from = Math.max(start, Math.trunc(span.start));
      const to = Math.min(end, Math.trunc(span.end));
      for (let index = from; index < to; index += 1) {
        const current = bases[index];
        if (
          current !== undefined &&
          DECORATION_PRIORITY[current.segment] >= DECORATION_PRIORITY[segment]
        ) {
          continue;
        }
        bases[index] = { segment, annotation };
      }
    };
    paint({ start, end }, "insertion");
    paint(annotation.flank, "flank");
    paint(annotation.recognition, "recognition");
  }
  const segments: PrimerDecorationSegment[] = [];
  let index = 0;
  while (index < sequence.length) {
    const base = bases[index];
    if (base === undefined) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < sequence.length) {
      const next = bases[end];
      if (
        next === undefined ||
        next.annotation.id !== base.annotation.id ||
        next.segment !== base.segment
      ) {
        break;
      }
      end += 1;
    }
    segments.push({
      annotationId: base.annotation.id,
      kind: base.annotation.kind,
      label: base.annotation.label,
      segment: base.segment,
      start: index,
      end,
    });
    index = end;
  }
  return segments;
}

/** The next free annotation number, so restored initial annotations cannot collide. */
function nextAnnotationNumber(annotations: readonly PrimerInsertionAnnotation[]): number {
  let next = 1;
  for (const annotation of annotations) {
    const digits = ANNOTATION_ID_PATTERN.exec(annotation.id)?.[1];
    if (digits !== undefined) next = Math.max(next, Number(digits) + 1);
  }
  return next;
}

/**
 * Remap annotations across a replacement of `[start, end)` with `delta` bases.
 *
 * A span wholly before the edit is unchanged, one wholly after it shifts, and
 * one the edit touches at all is dropped: its own bases are no longer the bases
 * the insertion tool added.
 */
function remapPrimerAnnotations(
  annotations: readonly PrimerInsertionAnnotation[],
  start: number,
  end: number,
  delta: number,
  inserted: PrimerInsertionAnnotation | null,
): readonly PrimerInsertionAnnotation[] {
  const next: PrimerInsertionAnnotation[] = [];
  for (const annotation of annotations) {
    if (annotation.end <= start) {
      next.push(annotation);
    } else if (annotation.start >= end) {
      next.push({
        ...annotation,
        ...shiftedSpans(annotation, delta),
        start: annotation.start + delta,
        end: annotation.end + delta,
      });
    }
  }
  if (inserted !== null) next.push(inserted);
  return next.sort((left, right) => left.start - right.start);
}

/** A draft with `[start, end)` replaced by `insertedSequence`. */
function replacePrimerRange(
  state: PrimerDraftState,
  start: number,
  end: number,
  insertedSequence: string,
  selection: PrimerSequenceSelection,
  annotation: PrimerInsertionAnnotation | null,
): PrimerDraftState {
  const range = clampPrimerSelection({ start, end }, state.sequence.length);
  const delta = insertedSequence.length - (range.end - range.start);
  const sequence =
    state.sequence.slice(0, range.start) + insertedSequence + state.sequence.slice(range.end);
  return {
    sequence,
    selection: clampPrimerSelection(selection, sequence.length),
    annotations: remapPrimerAnnotations(
      state.annotations,
      range.start,
      range.end,
      delta,
      annotation,
    ),
  };
}

/** Keep the annotations whose own bases are still present at the same place. */
function retainedAnnotations(
  state: PrimerDraftState,
  sequence: string,
): readonly PrimerInsertionAnnotation[] {
  return state.annotations.filter(
    (annotation) =>
      annotation.end <= sequence.length &&
      state.sequence.slice(annotation.start, annotation.end) ===
        sequence.slice(annotation.start, annotation.end),
  );
}

/** Mirror every annotation onto the reverse-complemented sequence. */
function reverseComplementAnnotations(
  state: PrimerDraftState,
  sequence: string,
): readonly PrimerInsertionAnnotation[] {
  const mapped: PrimerInsertionAnnotation[] = [];
  for (const annotation of state.annotations) {
    const start = state.sequence.length - annotation.end;
    const end = state.sequence.length - annotation.start;
    const expected = reverseComplement(state.sequence.slice(annotation.start, annotation.end));
    // The span is recomputed from the annotation's DNA: the bases at the
    // mirrored position must be the same reverse complement, or the span is
    // meaningless and is dropped rather than highlighting unrelated bases.
    if (sequence.slice(start, end) !== expected) continue;
    mapped.push({ ...annotation, ...mirroredSpans(annotation, start), start, end });
  }
  return mapped.sort((left, right) => left.start - right.start);
}

/** The minimal changed range between two sequences. */
function changedRange(
  previous: string,
  next: string,
): { readonly start: number; readonly removed: number; readonly inserted: string } {
  const limit = Math.min(previous.length, next.length);
  let prefix = 0;
  while (prefix < limit && previous[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    start: prefix,
    removed: previous.length - prefix - suffix,
    inserted: next.slice(prefix, next.length - suffix),
  };
}

/** Record a new present state, discarding the redo branch. */
function commit(history: PrimerDraftHistory, present: PrimerDraftState): PrimerDraftHistory {
  if (present === history.present) return history;
  return {
    ...history,
    present,
    past: [...history.past, history.present].slice(-PRIMER_DRAFT_HISTORY_LIMIT),
    future: [],
    refusal: null,
  };
}

function withRefusal(history: PrimerDraftHistory, refusal: PrimerDraftRefusal): PrimerDraftHistory {
  return { ...history, refusal };
}

function selectAction(
  history: PrimerDraftHistory,
  selection: PrimerSequenceSelection,
): PrimerDraftHistory {
  const clamped = clampPrimerSelection(selection, history.present.sequence.length);
  if (
    clamped.start === history.present.selection.start &&
    clamped.end === history.present.selection.end
  ) {
    return history;
  }
  return { ...history, present: { ...history.present, selection: clamped }, refusal: null };
}

function insertAction(history: PrimerDraftHistory, insertion: PrimerInsertion): PrimerDraftHistory {
  const normalised = normalisePrimerInsertion(insertion);
  if (!normalised.ok) return withRefusal(history, normalised);
  const present = history.present;
  const selection = clampPrimerSelection(present.selection, present.sequence.length);
  const end = selection.start + normalised.value.length;
  const annotation: PrimerInsertionAnnotation = {
    id: `${ANNOTATION_ID_PREFIX}${String(history.nextAnnotationId)}`,
    kind: insertion.kind,
    label: insertion.label,
    ...insertionSpans(insertion, selection.start, normalised.value.length),
    start: selection.start,
    end,
  };
  const next = replacePrimerRange(
    present,
    selection.start,
    selection.end,
    normalised.value,
    { start: end, end },
    annotation,
  );
  return commit({ ...history, nextAnnotationId: history.nextAnnotationId + 1 }, next);
}

function deleteSelectionAction(history: PrimerDraftHistory): PrimerDraftHistory {
  const present = history.present;
  const selection = clampPrimerSelection(present.selection, present.sequence.length);
  if (selection.start === selection.end) return history;
  const next = replacePrimerRange(
    present,
    selection.start,
    selection.end,
    "",
    { start: selection.start, end: selection.start },
    null,
  );
  return commit(history, next);
}

function replaceSequenceAction(history: PrimerDraftHistory, raw: string): PrimerDraftHistory {
  const normalised = normalisePrimerSequence(raw);
  if (!normalised.ok) return withRefusal(history, normalised);
  const present = history.present;
  if (normalised.value === present.sequence) return history;
  const next: PrimerDraftState = {
    sequence: normalised.value,
    selection: clampPrimerSelection(present.selection, normalised.value.length),
    annotations: retainedAnnotations(present, normalised.value),
  };
  return commit(history, next);
}

function editSequenceAction(
  history: PrimerDraftHistory,
  raw: string,
  requestedSelection: PrimerSequenceSelection | undefined,
): PrimerDraftHistory {
  const normalised = normalisePrimerSequence(raw);
  if (!normalised.ok) return withRefusal(history, normalised);
  const present = history.present;
  const change = changedRange(present.sequence, normalised.value);
  if (change.removed === 0 && change.inserted.length === 0) {
    return requestedSelection === undefined ? history : selectAction(history, requestedSelection);
  }
  const caret = change.start + change.inserted.length;
  const selection =
    requestedSelection === undefined
      ? { start: caret, end: caret }
      : clampPrimerSelection(requestedSelection, normalised.value.length);
  const next = replacePrimerRange(
    present,
    change.start,
    change.start + change.removed,
    change.inserted,
    selection,
    null,
  );
  return commit(history, next);
}

function reverseComplementAction(history: PrimerDraftHistory): PrimerDraftHistory {
  const present = history.present;
  if (present.sequence.length === 0) {
    return withRefusal(history, {
      code: "primer-draft.empty",
      message: "Enter a primer sequence before reverse-complementing it.",
    });
  }
  let sequence: string;
  try {
    sequence = reverseComplement(present.sequence);
  } catch (error) {
    return withRefusal(history, {
      code: "primer-draft.reverse-complement-failed",
      message:
        "The primer cannot be reverse-complemented: " +
        (error instanceof Error ? error.message : String(error)),
    });
  }
  const length = present.sequence.length;
  return commit(history, {
    sequence,
    selection: {
      start: length - present.selection.end,
      end: length - present.selection.start,
    },
    annotations: reverseComplementAnnotations(present, sequence),
  });
}

function undoAction(history: PrimerDraftHistory): PrimerDraftHistory {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return {
    ...history,
    present: previous,
    past: history.past.slice(0, -1),
    future: [history.present, ...history.future].slice(0, PRIMER_DRAFT_HISTORY_LIMIT),
    refusal: null,
  };
}

function redoAction(history: PrimerDraftHistory): PrimerDraftHistory {
  const next = history.future[0];
  if (next === undefined) return history;
  return {
    ...history,
    present: next,
    past: [...history.past, history.present].slice(-PRIMER_DRAFT_HISTORY_LIMIT),
    future: history.future.slice(1),
    refusal: null,
  };
}

/**
 * The draft reducer. Selection changes and refusals do not enter the undo
 * stack; every sequence edit does, and the stack is bounded.
 */
export function primerDraftReducer(
  history: PrimerDraftHistory,
  action: PrimerDraftAction,
): PrimerDraftHistory {
  if (action.type === "select") return selectAction(history, action.selection);
  return sequenceAction(history, action);
}

/** Every action that can change the sequence, its annotations or the history. */
function sequenceAction(
  history: PrimerDraftHistory,
  action: Exclude<PrimerDraftAction, { readonly type: "select" }>,
): PrimerDraftHistory {
  switch (action.type) {
    case "insert":
      return insertAction(history, action.insertion);
    case "delete-selection":
      return deleteSelectionAction(history);
    case "replace-sequence":
      return replaceSequenceAction(history, action.sequence);
    case "edit-sequence":
      return editSequenceAction(history, action.sequence, action.selection);
    case "reverse-complement":
      return reverseComplementAction(history);
    case "undo":
      return undoAction(history);
    case "redo":
      return redoAction(history);
    case "clear-refusal":
      return history.refusal === null ? history : { ...history, refusal: null };
  }
}

/**
 * The history a dialog opens with. The initial sequence is sanitized; a value
 * that is not DNA starts empty and carries the refusal instead of silently
 * keeping corrupt bases.
 */
export function initialPrimerDraftHistory(init: PrimerDraftInit = {}): PrimerDraftHistory {
  const normalised = normalisePrimerSequence(init.sequence ?? "");
  const sequence = normalised.ok ? normalised.value : "";
  const annotations = validAnnotations(init.annotations ?? [], sequence.length);
  return {
    present: {
      sequence,
      selection: clampPrimerSelection(
        init.selection ?? { start: sequence.length, end: sequence.length },
        sequence.length,
      ),
      annotations,
    },
    past: [],
    future: [],
    nextAnnotationId: nextAnnotationNumber(annotations),
    refusal: normalised.ok ? null : normalised,
  };
}
