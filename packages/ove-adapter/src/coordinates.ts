/**
 * OVE <-> core coordinate boundary.
 *
 * Core stores 0-based half-open spans (``[start, end)``) and a distinct caret
 * shape. The pinned OVE fork stores 0-based inclusive annotation ranges and a
 * sentinel-based ``selectionLayer``. This module is the only place that
 * converts between the two, and it refuses conversions that would lose
 * information instead of guessing.
 *
 * The range behavior is pinned to the vendored
 * ``web/ove/packages/range-utils/src/isPositionWithinRange.js`` implementation
 * (inclusive) and its adapter tests.
 */
import type { FeatureLocation, RangeSpan, Span } from "@slapgene/core";
import { caretSpan, rangeSpan } from "@slapgene/core";

export type OveInclusiveRange = {
  readonly start: number;
  readonly end: number;
};

export type OveLocationKind = "single" | "joined" | "circular-wrap";

export interface OveAnnotationLocation extends OveInclusiveRange {
  readonly locations?: readonly OveInclusiveRange[];
}

export type OveSelectionLayer = {
  readonly start: number;
  readonly end: number;
};

export interface OveSelectionState {
  readonly selectionLayer: OveSelectionLayer;
  readonly caretPosition: number;
}

/**
 * Adapter-local selection projection. It is a view value, not a document
 * contract: core owns selection commands as spans plus a caret.
 */
export type AdapterSelection =
  | { readonly kind: "caret"; readonly position: number }
  | { readonly kind: "ranges"; readonly spans: readonly RangeSpan[] };

export type ConversionErrorCode =
  | "ove.conversion.bounds"
  | "ove.conversion.caret-shape"
  | "ove.conversion.empty-range"
  | "ove.conversion.wrap-requires-circular"
  | "ove.conversion.wrap-shape"
  | "ove.conversion.joined-shape"
  | "ove.conversion.joined-selection-unsupported"
  | "ove.conversion.selection-ambiguous";

export class OveConversionError extends Error {
  readonly code: ConversionErrorCode;

  constructor(code: ConversionErrorCode, message: string) {
    super(message);
    this.name = "OveConversionError";
    this.code = code;
  }
}

function assertInteger(value: number, label: string, length: number): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > length) {
    throw new OveConversionError(
      "ove.conversion.bounds",
      `${label} ${String(value)} is outside the document bounds [0, ${String(length)}]`,
    );
  }
}

/** OVE inclusive coordinates must name a residue, so they stop at ``length - 1``. */
function assertInclusive(value: number, label: string, length: number): void {
  if (!Number.isSafeInteger(value) || value < 0 || value >= length) {
    throw new OveConversionError(
      "ove.conversion.bounds",
      `${label} ${String(value)} has no residue in a document of length ${String(length)}`,
    );
  }
}

/** Core span -> OVE inclusive range. Keeps the caret discriminator on the result. */
export function spanToOve(
  span: Span,
  length: number,
): { readonly kind: "range" | "caret"; readonly range: OveInclusiveRange } {
  assertInteger(span.start, "span start", length);
  if (span.kind === "caret") {
    if (span.end !== span.start) {
      throw new OveConversionError(
        "ove.conversion.caret-shape",
        `Caret span must have equal ends, received [${String(span.start)}, ${String(span.end)})`,
      );
    }
    return { kind: "caret", range: { start: span.start, end: span.start } };
  }
  if (span.end <= span.start) {
    throw new OveConversionError(
      "ove.conversion.empty-range",
      `Range span must be non-empty, received [${String(span.start)}, ${String(span.end)})`,
    );
  }
  assertInteger(span.end, "span end", length);
  return { kind: "range", range: { start: span.start, end: span.end - 1 } };
}

/**
 * OVE inclusive range -> core span. The caller must supply the discriminator:
 * ``(n, n)`` is both a one-base range and a caret, and equality alone is not
 * reversible (audit §5.1).
 */
export function spanFromOve(
  range: OveInclusiveRange,
  length: number,
  kind: "range" | "caret",
): Span {
  assertInteger(range.start, "range start", length);
  assertInteger(range.end, "range end", length);
  if (kind === "caret") {
    if (range.start !== range.end) {
      throw new OveConversionError(
        "ove.conversion.caret-shape",
        `A caret requires an equal inclusive pair, received (${String(range.start)}, ${String(range.end)})`,
      );
    }
    return caretSpan(range.start);
  }
  if (range.end >= length) {
    throw new OveConversionError(
      "ove.conversion.bounds",
      `Inclusive range end ${String(range.end)} has no residue at length ${String(length)}`,
    );
  }
  if (range.end < range.start) {
    throw new OveConversionError(
      "ove.conversion.wrap-shape",
      `An inclusive range cannot wrap (${String(range.start)}, ${String(range.end)}); a wrapped location must be converted as a location`,
    );
  }
  return rangeSpan(range.start, range.end + 1);
}

function segmentToOve(segment: {
  readonly start: number;
  readonly end: number;
}): OveInclusiveRange {
  return { start: segment.start, end: segment.end - 1 };
}

/** Core feature segments are plain half-open pairs, never ``Span`` values. */
function segmentFromOve(range: OveInclusiveRange): {
  readonly start: number;
  readonly end: number;
} {
  return { start: range.start, end: range.end + 1 };
}

/**
 * Core feature location -> OVE annotation location fields.
 *
 * - single: one inclusive pair.
 * - joined: ordered ``locations`` plus the outer envelope, never merged.
 * - circular-wrap: first segment keeps the leading start, last segment the
 *   trailing end, so the outer pair is intentionally ``start > end``.
 */
type SegmentPair = { readonly start: number; readonly end: number };

function assertSegmentBounds(segments: readonly SegmentPair[], length: number): void {
  if (segments.length === 0) {
    throw new OveConversionError(
      "ove.conversion.joined-shape",
      "A location needs at least one segment",
    );
  }
  for (const segment of segments) {
    assertInteger(segment.start, "segment start", length);
    if (segment.end <= segment.start) {
      throw new OveConversionError(
        "ove.conversion.empty-range",
        `Feature segments must be non-empty, received [${String(segment.start)}, ${String(segment.end)})`,
      );
    }
    if (segment.end > length) {
      throw new OveConversionError(
        "ove.conversion.bounds",
        `Segment end ${String(segment.end)} exceeds ${String(length)}`,
      );
    }
  }
}

function transcriptionDirection(previous: SegmentPair, segment: SegmentPair): boolean {
  const isAscending = segment.start >= previous.end;
  const isDescending = segment.end <= previous.start;
  if (!isAscending && !isDescending) {
    throw new OveConversionError(
      "ove.conversion.joined-shape",
      "Joined segments must be ordered and non-overlapping in biological transcription order",
    );
  }
  return isAscending;
}

function joinedToOve(segments: readonly SegmentPair[]): OveAnnotationLocation {
  // Biological transcription order is ascending on the forward strand and
  // descending on the reverse strand, so accept either monotonic direction
  // and never reorder. OVE's outer envelope stays the bounding span
  // (``min(start) .. max(end)``), matching the retired codec's envelope.
  let ascending: boolean | null = null;
  let previous = segments[0] as SegmentPair;
  for (const segment of segments.slice(1)) {
    const isAscending = transcriptionDirection(previous, segment);
    if (ascending !== null && ascending !== isAscending) {
      throw new OveConversionError(
        "ove.conversion.joined-shape",
        "Joined segments must all run in the same transcription direction",
      );
    }
    ascending ??= isAscending;
    previous = segment;
  }
  const envelopeStart = Math.min(...segments.map((segment) => segment.start));
  const envelopeEnd = Math.max(...segments.map((segment) => segment.end));
  return {
    start: envelopeStart,
    end: envelopeEnd - 1,
    locations: segments.map(segmentToOve),
  };
}

/**
 * Identify a wrap's two arms by shape. Core accepts either stored order, so
 * the projection must not depend on which arm comes first.
 */
function wrapArmsByShape(
  segments: readonly SegmentPair[],
  length: number,
): { readonly lengthArm: SegmentPair; readonly originArm: SegmentPair } | null {
  if (segments.length !== 2) return null;
  const lengthArm = segments.find((segment) => segment.end === length);
  const originArm = segments.find((segment) => segment.start === 0 && segment !== lengthArm);
  if (lengthArm === undefined || originArm === undefined || lengthArm === originArm) {
    return null;
  }
  return { lengthArm, originArm };
}

function wrapToOve(
  segments: readonly SegmentPair[],
  length: number,
  topology: "linear" | "circular",
): OveAnnotationLocation {
  if (topology !== "circular") {
    throw new OveConversionError(
      "ove.conversion.wrap-requires-circular",
      "A circular-wrap location cannot be projected onto a linear document",
    );
  }
  const arms = wrapArmsByShape(segments, length);
  if (arms === null) {
    throw new OveConversionError(
      "ove.conversion.wrap-shape",
      "A circular-wrap location must end at the molecule length and continue at 0",
    );
  }
  // Canonical OVE order: length arm first, so the outer pair is start > end.
  const leading = segmentToOve(arms.lengthArm);
  const trailing = segmentToOve(arms.originArm);
  return { start: leading.start, end: trailing.end, locations: [leading, trailing] };
}

export function locationToOve(
  location: FeatureLocation,
  length: number,
  topology: "linear" | "circular",
): OveAnnotationLocation {
  const segments = location.segments;
  assertSegmentBounds(segments, length);
  const first = segments[0] as SegmentPair;

  if (location.kind === "single") {
    return segmentToOve(first);
  }
  if (location.kind === "joined") {
    return joinedToOve(segments);
  }
  return wrapToOve(segments, length, topology);
}

function assertLocationMembers(locations: readonly OveInclusiveRange[], length: number): void {
  for (const range of locations) {
    assertInclusive(range.start, "location start", length);
    assertInclusive(range.end, "location end", length);
    if (range.end < range.start) {
      throw new OveConversionError(
        "ove.conversion.wrap-shape",
        `A location member cannot wrap on its own (${String(range.start)}, ${String(range.end)})`,
      );
    }
  }
}

function wrappedLocationFromOve(
  locations: readonly OveInclusiveRange[],
  length: number,
  topology: "linear" | "circular",
): FeatureLocation {
  if (topology !== "circular") {
    throw new OveConversionError(
      "ove.conversion.wrap-requires-circular",
      "A wrapped annotation cannot belong to a linear document",
    );
  }
  const lengthArm = locations.find((range) => range.end === length - 1);
  const originArm = locations.find((range) => range.start === 0 && range !== lengthArm);
  if (locations.length !== 2 || lengthArm === undefined || originArm === undefined) {
    throw new OveConversionError(
      "ove.conversion.wrap-shape",
      "A wrapped annotation must end at the molecule length and continue at 0",
    );
  }
  // Core accepts either arm order; write the canonical length-arm-first order so
  // the same OVE wrap always produces the same kept document shape.
  return {
    kind: "circular-wrap",
    segments: [segmentFromOve(lengthArm), segmentFromOve(originArm)],
  };
}

function joinedLocationFromOve(
  annotation: OveAnnotationLocation,
  locations: readonly OveInclusiveRange[],
): FeatureLocation {
  const envelopeStart = Math.min(...locations.map((range) => range.start));
  const envelopeEnd = Math.max(...locations.map((range) => range.end));
  if (annotation.start !== envelopeStart || annotation.end !== envelopeEnd) {
    throw new OveConversionError(
      "ove.conversion.joined-shape",
      "The outer annotation pair must match the bounding envelope of its location members",
    );
  }
  return {
    kind: "joined",
    segments: locations.map(segmentFromOve),
  };
}

/** OVE annotation location fields -> core feature location. Preserves wrap and joins. */
export function locationFromOve(
  annotation: OveAnnotationLocation,
  length: number,
  topology: "linear" | "circular",
): FeatureLocation {
  assertInclusive(annotation.start, "annotation start", length);
  assertInclusive(annotation.end, "annotation end", length);
  const locations = annotation.locations;
  if (locations === undefined || locations.length < 2) {
    return locationToSingle(annotation);
  }
  assertLocationMembers(locations, length);
  if (annotation.start > annotation.end) {
    return wrappedLocationFromOve(locations, length, topology);
  }
  return joinedLocationFromOve(annotation, locations);
}

function locationToSingle(annotation: OveInclusiveRange): FeatureLocation {
  if (annotation.end < annotation.start) {
    throw new OveConversionError(
      "ove.conversion.wrap-shape",
      `A wrapped annotation needs explicit locations (${String(annotation.start)}, ${String(annotation.end)})`,
    );
  }
  return { kind: "single", segments: [segmentFromOve(annotation)] };
}

/**
 * Adapter selection -> the layers the pinned fork can draw.
 *
 * OVE's own ``selectionLayer`` state is one inclusive pair, so a joined
 * selection has no primary pair. CircularView and RowItem do render an
 * ``additionalSelectionLayers`` array as extra ``.veSelectionLayer`` groups,
 * and the Editor forwards the active panel's props to the panel, so a joined
 * selection travels as one additional layer per disjoint span. The primary
 * layer stays cleared and the unwrapped single or circular-wrap cases keep the
 * single-pair shape they always had.
 *
 * Overlapping or duplicate spans are refused rather than drawn twice, and the
 * bounds of every span are validated by ``spanToOve``.
 */
export interface OveSelectionProjection extends OveSelectionState {
  readonly additionalSelectionLayers: readonly OveInclusiveRange[];
}

function emptySelectionProjection(): OveSelectionProjection {
  return {
    selectionLayer: { start: -1, end: -1 },
    caretPosition: -1,
    additionalSelectionLayers: [],
  };
}

function rangeLayer(span: RangeSpan, length: number): OveInclusiveRange {
  const converted = spanToOve(span, length);
  if (converted.kind !== "range") {
    throw new OveConversionError(
      "ove.conversion.joined-selection-unsupported",
      "A joined selection requires range spans, not carets",
    );
  }
  return converted.range;
}

function wrappedSelectionProjection(
  spans: readonly RangeSpan[],
  length: number,
  topology: "linear" | "circular",
): OveSelectionProjection | null {
  if (spans.length !== 2) {
    return null;
  }
  const leading = spans[0] as RangeSpan;
  const trailing = spans[1] as RangeSpan;
  if (topology !== "circular" || leading.end !== length || trailing.start !== 0) {
    return null;
  }
  const leadingRange = spanToOve(leading, length);
  const trailingRange = spanToOve(trailing, length);
  if (leadingRange.kind !== "range" || trailingRange.kind !== "range") {
    throw new OveConversionError(
      "ove.conversion.joined-selection-unsupported",
      "A wrapped selection requires two range spans, not carets",
    );
  }
  if (trailing.end > leading.start) {
    throw new OveConversionError(
      "ove.conversion.joined-selection-unsupported",
      "Overlapping spans cannot be flattened into one OVE selection layer",
    );
  }
  return {
    ...emptySelectionProjection(),
    selectionLayer: {
      start: leadingRange.range.start,
      end: trailingRange.range.end,
    },
  };
}

function flattenedSelectionProjection(
  spans: readonly RangeSpan[],
  length: number,
): OveSelectionProjection {
  // Several disjoint spans: one layer each, in document order.
  const ordered = spans
    .map((span) => rangeLayer(span, length))
    .sort((left, right) => left.start - right.start);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous === undefined || current === undefined) continue;
    if (current.start <= previous.end) {
      throw new OveConversionError(
        "ove.conversion.joined-selection-unsupported",
        "Overlapping spans cannot be drawn as separate selection layers",
      );
    }
  }
  // Keep one span in the primary pair and the rest in additional layers. An
  // empty (-1, -1) primary would still make RowItem render an empty layer
  // element, which would show up as a third, blank selection region.
  const [primary, ...rest] = ordered;
  return {
    selectionLayer: primary ?? { start: -1, end: -1 },
    caretPosition: -1,
    additionalSelectionLayers: rest,
  };
}

export function projectSelection(
  selection: AdapterSelection | null,
  length: number,
  topology: "linear" | "circular",
): OveSelectionProjection {
  if (selection === null) {
    return emptySelectionProjection();
  }
  if (selection.kind === "caret") {
    assertInteger(selection.position, "caret position", length);
    return { ...emptySelectionProjection(), caretPosition: selection.position };
  }
  const spans = selection.spans;
  if (spans.length === 0) {
    return emptySelectionProjection();
  }
  if (spans.length === 1) {
    return {
      ...emptySelectionProjection(),
      selectionLayer: spanToOve(spans[0] as RangeSpan, length).range,
    };
  }
  const wrapped = wrappedSelectionProjection(spans, length, topology);
  return wrapped ?? flattenedSelectionProjection(spans, length);
}

/**
 * Adapter selection -> OVE ``selectionLayer``/``caretPosition`` view state.
 *
 * This is the single-layer converter. A joined selection has no single pair,
 * so it is refused by name here; the surface uses ``projectSelection`` and the
 * fork's ``additionalSelectionLayers`` to draw every arc.
 */
export function selectionToOve(
  selection: AdapterSelection | null,
  length: number,
  topology: "linear" | "circular",
): OveSelectionState {
  const projected = projectSelection(selection, length, topology);
  if (projected.additionalSelectionLayers.length > 0) {
    throw new OveConversionError(
      "ove.conversion.joined-selection-unsupported",
      "OVE's selectionLayer is one inclusive pair; a joined multi-span selection must not be flattened",
    );
  }
  return {
    selectionLayer: projected.selectionLayer,
    caretPosition: projected.caretPosition,
  };
}

/** OVE view selection -> adapter selection. Never invents a caret or a range. */
export function selectionFromOve(
  state: OveSelectionState,
  length: number,
  topology: "linear" | "circular",
): AdapterSelection | null {
  const { selectionLayer, caretPosition } = state;
  const hasSelection = selectionLayer.start >= 0 || selectionLayer.end >= 0;
  const hasCaret = caretPosition >= 0;
  if (hasSelection && hasCaret) {
    throw new OveConversionError(
      "ove.conversion.selection-ambiguous",
      "OVE reported a selection and a caret at the same time",
    );
  }
  if (hasCaret) {
    assertInteger(caretPosition, "caret position", length);
    return { kind: "caret", position: caretPosition };
  }
  if (!hasSelection) {
    return null;
  }
  if (selectionLayer.start < 0 || selectionLayer.end < 0) {
    throw new OveConversionError(
      "ove.conversion.bounds",
      `Selection layer has one sentinel endpoint (${String(selectionLayer.start)}, ${String(selectionLayer.end)})`,
    );
  }
  if (selectionLayer.end >= selectionLayer.start) {
    return { kind: "ranges", spans: [spanFromOve(selectionLayer, length, "range") as RangeSpan] };
  }
  assertInclusive(selectionLayer.start, "selection start", length);
  assertInclusive(selectionLayer.end, "selection end", length);
  if (topology !== "circular") {
    throw new OveConversionError(
      "ove.conversion.wrap-requires-circular",
      "A wrapped selection cannot exist on a linear document",
    );
  }
  return {
    kind: "ranges",
    spans: [rangeSpan(selectionLayer.start, length), rangeSpan(0, selectionLayer.end + 1)],
  };
}
