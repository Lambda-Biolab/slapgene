/**
 * Pure gesture decisions for the CU01 read-only surface.
 *
 * `read-only-surface.tsx` imports the pinned OVE fork, so the node unit suite
 * cannot load it. These are the new decision tables the mount delegates to,
 * kept fork-free so the node tests can pin them directly: caret validation
 * through the shared coordinate conversion, the fork's exact `(-1, -1)`
 * synthetic clear, single-range shift-extend, and the annotation canonical
 * span. None of them touch a document, draw anything, or hold state.
 */
import { rangeSpan, type RangeSpan } from "@slapgene/core";
import { selectionFromOve, type AdapterSelection, type OveSelectionLayer } from "./coordinates.js";
import { fnv1a } from "./store.js";

/** The annotation gesture the surface reports for a clicked annotation. */
export interface ReadOnlyAnnotationGesture {
  /** The annotation's stable core id, when the fork supplied one. */
  readonly annotationId: string | null;
  /**
   * The annotation's canonical core span when it is one contiguous range.
   * Joined and origin-crossing annotations carry `locations` or an inverted
   * outer pair, so they have no single span; the id is the stable identity the
   * caller resolves against the document to preserve selection.
   */
  readonly span: RangeSpan | null;
}

/** The fork's annotation click payload, as loose as the fork types it. */
export interface OveAnnotationGestureInput {
  readonly annotation?: {
    readonly id?: unknown;
    readonly start?: unknown;
    readonly end?: unknown;
    readonly locations?: unknown;
  };
  readonly event?: {
    readonly preventDefault?: () => void;
    readonly stopPropagation?: () => void;
  };
}

/**
 * The editor key for a read-only mount. OVE interpolates `editorName` into CSS
 * selectors, so the surface id is sanitized and disambiguated by an FNV-1a hash
 * the way `toOveEditorName` does for editable mounts; the `ove_readonly_`
 * prefix keeps read-only keys out of the editable namespace.
 */
export function readOnlyEditorName(surfaceId: string): string {
  const sanitized = surfaceId.replace(/[^A-Za-z0-9_-]/gu, "_");
  return `ove_readonly_${sanitized}_${fnv1a(surfaceId)}`;
}

/**
 * The fork's genuine "no selection" sentinel is exactly `(-1, -1)`. The fork
 * fires it as a synthetic clear whenever a caret replaces a range, so it is not
 * a user gesture; the surface must not report it as a null selection and so a
 * just-reported caret or range is never wiped by it.
 */
export function isSyntheticClearLayer(layer: OveSelectionLayer | null): boolean {
  return layer !== null && layer.start === -1 && layer.end === -1;
}

/**
 * Validate a fork caret gesture through the shared coordinate conversion.
 *
 * Returns the caret selection for a real position, or `null` for the fork's -1
 * "no caret" sentinel (a range replacing it, not a gesture). A NaN or
 * out-of-range position is refused by the conversion's own bounds code instead
 * of being reported as a caret.
 */
export function caretGestureFromOve(
  caret: number,
  length: number,
  topology: "linear" | "circular",
): AdapterSelection | null {
  if (typeof caret !== "number" || caret < 0) return null;
  return selectionFromOve(
    { selectionLayer: { start: -1, end: -1 }, caretPosition: caret },
    length,
    topology,
  );
}

/**
 * A gesture selection layer -> the adapter's typed selection, by the shared
 * conversion. The caller has already excluded the synthetic clear; a half
 * sentinel or a wrapped pair on a linear molecule is refused here by code.
 */
export function selectionGestureFromOve(
  layer: OveSelectionLayer,
  length: number,
  topology: "linear" | "circular",
): AdapterSelection | null {
  return selectionFromOve({ selectionLayer: layer, caretPosition: -1 }, length, topology);
}

/**
 * Shift-extend: with a current single contiguous range, extend it to the
 * clicked position. Returns `null` when there is nothing to extend (no current
 * selection, a caret, or more than one span), so the caller reports a plain
 * caret instead.
 *
 * The fork's end anchor is an insertion position at `length` (after the last
 * base), so the inclusive-to-half-open end is clamped to `length`; otherwise the
 * reported span would name a residue past the molecule. A caret outside
 * `[0, length]` is not a gesture.
 */
export function extendSingleRangeForShift(
  current: AdapterSelection | null,
  caret: number,
  length: number,
): RangeSpan | null {
  if (!Number.isSafeInteger(caret) || caret < 0 || caret > length) return null;
  if (current === null || current.kind !== "ranges" || current.spans.length !== 1) {
    return null;
  }
  const span = current.spans[0];
  if (span === undefined || span.kind !== "range") return null;
  const start = Math.min(span.start, caret);
  const end = Math.min(length, Math.max(span.start, caret) + 1);
  if (end <= start) return null;
  return rangeSpan(start, end);
}

/**
 * The canonical core span for one contiguous OVE inclusive range, or `null`
 * when the pair is not a single in-bounds range (NaN, inverted, or out of
 * bounds). Joined and origin-crossing annotations never reach this.
 */
function contiguousSpan(start: unknown, end: unknown, length: number): RangeSpan | null {
  if (typeof start !== "number" || typeof end !== "number") return null;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (start < 0 || end < start || end >= length) return null;
  return rangeSpan(start, end + 1);
}

/**
 * The annotation gesture for a clicked annotation: its stable id plus the
 * canonical core span when the annotation is one contiguous range. Joined and
 * origin-crossing annotations carry `locations` or an inverted outer pair, so
 * they report `span: null` and the id is the stable identity the caller
 * resolves. This is enough for a CU02 caller to preserve selection on click.
 */
export function annotationGestureFromOve(
  input: OveAnnotationGestureInput,
  length: number,
): ReadOnlyAnnotationGesture {
  const annotation = input.annotation;
  const id = annotation?.id;
  const annotationId = typeof id === "string" ? id : null;
  const locations = annotation?.locations;
  const joined = Array.isArray(locations) && locations.length > 0;
  return {
    annotationId,
    span: joined ? null : contiguousSpan(annotation?.start, annotation?.end, length),
  };
}
