/**
 * Feature authoring: add, edit, recolour and remove one feature.
 *
 * The core feature contract is the only source of truth here. A feature stores
 * a `FeatureLocation` whose segments are 0-based half-open (`span.ts`), while a
 * molecular biologist reads 1-based inclusive coordinates, so every value shown
 * in a dialog is converted from core and every value submitted is converted
 * back. Both directions are exercised by the unit tests and by a real E2E
 * round-trip; there is no implicit inclusive conversion anywhere else.
 *
 * Locations are built from an ordered segment list. A single range is one
 * segment; a join is several disjoint segments in transcription order; a
 * circular wrap is the two segments an origin-crossing range splits into,
 * which the dialog now builds instead of refusing. Overlapping, out-of-order
 * and duplicate segments are refused by name rather than sorted into a
 * location the user did not select.
 *
 * Translated-feature metadata (ribosomal slippage and cleavage arrows) is
 * recorded as qualifiers so it survives every codec. The genomic qualifier
 * model has no position or shift attribute, so the values are encoded in the
 * qualifier value and read back by the same parser; the encoding is documented
 * on `buildMetadataQualifiers`.
 *
 * Command shape is fixed here so every caller submits exactly one transaction:
 * `add-feature` for add, `update-feature` for edit and colour, `remove-feature`
 * for removal. One command means one undo and one History node.
 */
import type {
  Feature,
  FeatureLocation,
  JsonValue,
  MutationOperation,
  Qualifier,
  Span,
  Strand,
} from "@slapgene/core";

/** Longest feature name the core `displayTextSchema` accepts. */
export const MAX_FEATURE_NAME_LENGTH = 1_024;
/** Longest feature type this UI accepts; core allows 1,024. */
export const MAX_FEATURE_TYPE_LENGTH = 128;
/** Longest qualifier key the core `qualifierSchema` accepts. */
export const MAX_QUALIFIER_KEY_LENGTH = 256;
/** Longest qualifier value the core `qualifierSchema` accepts. */
export const MAX_QUALIFIER_VALUE_LENGTH = 100_000;
/** Most qualifiers the core `featureSchema` accepts on one feature. */
export const MAX_QUALIFIERS_PER_FEATURE = 1_000;

/**
 * Common feature types offered as suggestions. The field stays free text; the
 * list is not a closed enum in core and the SnapGene `.dna` writer stores the
 * type attribute verbatim.
 */
export const STANDARD_FEATURE_TYPES: readonly string[] = Object.freeze([
  "CDS",
  "gene",
  "promoter",
  "terminator",
  "rep_origin",
  "misc_feature",
  "primer_bind",
  "RBS",
  "polyA_signal",
  "enhancer",
  "silencer",
  "protein_bind",
  "regulatory",
  "LTR",
  "5'UTR",
  "3'UTR",
  "start_codon",
  "stop_codon",
  "oriT",
  "source",
]);

/** A 1-based inclusive range as the dialog displays and accepts it. */
export interface UiRange {
  readonly start: number;
  readonly end: number;
}

/** One ordered, 1-based inclusive segment of a feature location. */
export interface UiSegment {
  readonly start: number;
  readonly end: number;
}

/** Which qualifier keys the translated-feature metadata controls own. */
export const SLIPPAGE_QUALIFIER = "ribosomal_slippage";
export const CLEAVAGE_QUALIFIER = "cleavage";

/** A ribosomal-slippage record: a 1-based residue position and a frame shift. */
export interface SlippageDraft {
  readonly position: number;
  readonly shift: -1 | 1;
}

/** The translated-feature metadata the dialog edits outside the qualifier table. */
export interface FeatureMetadataDraft {
  readonly slippage: SlippageDraft | null;
  /** Cleavage-arrow positions, 1-based residues, in the order shown. */
  readonly cleavages: readonly number[];
}

export const EMPTY_METADATA_DRAFT: FeatureMetadataDraft = Object.freeze({
  slippage: null,
  cleavages: Object.freeze([]),
});

export type FeatureTextResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string };

export type FeatureStrandResult =
  | { readonly ok: true; readonly strand: Strand }
  | { readonly ok: false; readonly message: string };

export type FeatureColorResult =
  | { readonly ok: true; readonly color: string | null }
  | { readonly ok: false; readonly message: string };

export type QualifierRowsResult =
  | { readonly ok: true; readonly qualifiers: readonly Qualifier[] }
  | { readonly ok: false; readonly message: string };

/** One editable qualifier row; the dialog keeps raw text until submit. */
export interface QualifierRow {
  readonly key: string;
  readonly value: string;
}

/**
 * What the dialog collected and validated. The store turns it into one core
 * command; it never re-derives the location, name or colour.
 */
export interface FeatureEditDraft {
  readonly name: string;
  readonly type: string;
  readonly strand: Strand;
  /** The location to write; 0-based half-open segments. */
  readonly location: FeatureLocation;
  readonly color: string | null;
  readonly qualifiers: readonly Qualifier[];
  /**
   * The location the dialog opened with. An edit refuses to write over a
   * feature whose location changed while the dialog was open, and the store
   * uses it to prove that a non-single location was not flattened.
   */
  readonly baseLocation: FeatureLocation;
  /** Document residues the coordinates were chosen against. */
  readonly documentResidues: string;
}

function hasControlCharacters(value: string): boolean {
  // eslint-disable-next-line no-control-regex -- feature names must reject C0 controls and DEL
  return /[\u0000-\u001f\u007f]/u.test(value);
}

/** Trimmed, non-empty, bounded name with no control characters. */
export function normaliseFeatureName(raw: string): FeatureTextResult {
  const value = raw.trim();
  if (value.length === 0) {
    return { ok: false, message: "Enter a feature name." };
  }
  if (value.length > MAX_FEATURE_NAME_LENGTH) {
    return {
      ok: false,
      message: `A feature name is at most ${String(MAX_FEATURE_NAME_LENGTH)} characters.`,
    };
  }
  if (hasControlCharacters(value)) {
    return { ok: false, message: "A feature name cannot contain control characters." };
  }
  return { ok: true, value };
}

/**
 * A feature type is either one of the standard suggestions or free text. The
 * accepted grammar is one token: letters, digits, `_`, `.`, `'`, `+`, `-`. That
 * keeps the value a valid GenBank feature key and a valid SnapGene `type`
 * attribute instead of writing a key with spaces that no reader can parse.
 */
export function normaliseFeatureType(raw: string): FeatureTextResult {
  const value = raw.trim();
  if (value.length === 0) {
    return {
      ok: false,
      message: "Enter a feature type, or choose one of the standard types.",
    };
  }
  if (value.length > MAX_FEATURE_TYPE_LENGTH) {
    return {
      ok: false,
      message: `A feature type is at most ${String(MAX_FEATURE_TYPE_LENGTH)} characters.`,
    };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_.'+-]*$/u.test(value)) {
    return {
      ok: false,
      message:
        "A feature type starts with a letter or digit and contains only letters, digits, " +
        "_, ., ', + or -; it must stay a valid GenBank feature key and SnapGene type.",
    };
  }
  return { ok: true, value };
}

/** `forward` or `reverse` only; there is no free-form strand. */
export function normaliseFeatureStrand(raw: string): FeatureStrandResult {
  if (raw === "forward" || raw === "reverse") return { ok: true, strand: raw };
  return {
    ok: false,
    message: 'Choose a strand: "forward" or "reverse" (no other value is recorded).',
  };
}

/**
 * Accept a hex colour of three or six hexadecimal digits with a leading `#`,
 * or an empty value for "no colour". The value is expanded and lowercased
 * before it reaches the document, matching the primer colour rule.
 */
export function normaliseFeatureColor(raw: string): FeatureColorResult {
  const value = raw.trim();
  if (value.length === 0) return { ok: true, color: null };
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/iu.exec(value);
  if (match === null) {
    return {
      ok: false,
      message:
        "Enter a hex colour: a leading # followed by three or six hexadecimal digits, " +
        "or leave the field empty for no colour.",
    };
  }
  const digits = match[1] ?? "";
  const expanded =
    digits.length === 3
      ? digits
          .split("")
          .map((digit) => `${digit}${digit}`)
          .join("")
      : digits;
  return { ok: true, color: `#${expanded.toLowerCase()}` };
}

function isRangeSpan(
  span: Span,
): span is Span & { readonly kind: "range"; readonly start: number; readonly end: number } {
  return span.kind === "range" && span.end > span.start;
}

/**
 * The location an added feature takes from the current selection.
 *
 * A selection is a set of ranges, not a sequence, so the ranges are placed in
 * document order before validation. One range is a single location. Two ranges
 * that meet at the origin of a circular document are exactly the wrap the
 * selection already draws, so they keep that shape; sorting them first would
 * turn the wrap into a join. Any other set of disjoint ranges is a join.
 * Overlapping, duplicate, reversed and out-of-range ranges are refused through
 * the segment codes and are never folded into their outer bounds.
 *
 * An empty selection or a caret alone still refuses with
 * `feature-edit.no-range-selection`: Add Feature never invents a location.
 */
export function additionLocationFromSelection(
  spans: readonly Span[],
  moleculeLength: number,
  topology: "linear" | "circular",
): FeatureLocationResult {
  const segments = spans
    .filter(isRangeSpan)
    .map((span) => ({ start: span.start + 1, end: span.end }));
  if (segments.length === 0) {
    return {
      ok: false,
      code: "feature-edit.no-range-selection",
      message:
        "Select a range in the document first. Add Feature uses the selection as the new " +
        "location and never invents one.",
    };
  }
  if (segments.length === 2 && topology === "circular") {
    const leading = segments.find((segment) => segment.end === moleculeLength);
    const trailing = segments.find((segment) => segment !== leading && segment.start === 1);
    if (leading !== undefined && trailing !== undefined && leading.start > trailing.end) {
      return {
        ok: true,
        location: {
          kind: "circular-wrap",
          segments: [
            { start: leading.start - 1, end: moleculeLength },
            { start: 0, end: trailing.end },
          ],
        },
      };
    }
  }
  const ordered = [...segments].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  return locationFromUiSegments(ordered, moleculeLength, topology);
}

/**
 * Convert the displayed 1-based inclusive range into one core single location
 * (`{ start: start - 1, end }`, 0-based half-open). Every boundary carries its
 * own refusal so the dialog can name the exact problem.
 */
export function locationFromUiRange(
  range: UiRange,
  moleculeLength: number,
  topology: "linear" | "circular",
):
  | { readonly ok: true; readonly location: FeatureLocation }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
    } {
  const { start, end } = range;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return {
      ok: false,
      code: "feature-edit.location-not-integer",
      message: "Enter whole numbers for the start and end positions.",
    };
  }
  if (start < 1 || end < 1) {
    return {
      ok: false,
      code: "feature-edit.location-below-one",
      message: "Positions are 1-based; the smallest position is 1.",
    };
  }
  if (end < start) {
    if (topology !== "circular") {
      return {
        ok: false,
        code: "feature-edit.location-reversed",
        message: `The end ${String(end)} is before the start ${String(start)}.`,
      };
    }
    // Crossing the origin is a two-segment circular wrap, not a reversed range:
    // the selected bases are start..length followed by 1..end.
    return wrapLocationFromUiRange({ start, end }, moleculeLength);
  }
  if (end > moleculeLength) {
    return {
      ok: false,
      code: "feature-edit.location-out-of-range",
      message: `The range ${String(start)}–${String(end)} is outside the document (${String(
        moleculeLength,
      )} bp).`,
    };
  }
  return {
    ok: true,
    location: { kind: "single", segments: [{ start: start - 1, end }] },
  };
}

export type FeatureLocationResult =
  | { readonly ok: true; readonly location: FeatureLocation }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** The 1-based inclusive range of a single location; null for joins and wraps. */
export function uiRangeFromLocation(location: FeatureLocation): UiRange | null {
  if (location.kind !== "single") return null;
  const segment = location.segments[0];
  if (segment === undefined || location.segments.length !== 1) return null;
  return { start: segment.start + 1, end: segment.end };
}

/** Every segment of a location as the dialog displays it: 1-based inclusive. */
export function uiSegmentsFromLocation(location: FeatureLocation): readonly UiSegment[] {
  return location.segments.map((segment) => ({ start: segment.start + 1, end: segment.end }));
}

/** Residues a location covers, counting each segment once. */
export function totalLocationLength(location: FeatureLocation): number {
  return location.segments.reduce(
    (total, segment) => total + Math.max(0, segment.end - segment.start),
    0,
  );
}

/** `101–200`, `join(1–30, 61–90)` or `wrap(2650–2686, 1–20)` on the 1-based axis. */
export function formatUiLocation(location: FeatureLocation): string {
  const segments = uiSegmentsFromLocation(location).map(formatUiRange);
  if (location.kind === "single") return segments[0] ?? "empty";
  const head = location.kind === "joined" ? "join" : "wrap";
  return `${head}(${segments.join(", ")})`;
}

/**
 * Turn a 1-based inclusive range that crosses the origin into the two segments
 * of a circular wrap: `start..moleculeLength` then `1..end`.
 *
 * A circular sequence has no gap at the origin, so a range whose end precedes
 * its start selects the residues on both sides of it rather than nothing.
 */
export function wrapLocationFromUiRange(
  range: UiRange,
  moleculeLength: number,
): FeatureLocationResult {
  const { start, end } = range;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return {
      ok: false,
      code: "feature-edit.location-not-integer",
      message: "Enter whole numbers for the start and end positions.",
    };
  }
  if (start < 1 || end < 1) {
    return {
      ok: false,
      code: "feature-edit.location-below-one",
      message: "Positions are 1-based; the smallest position is 1.",
    };
  }
  if (end >= start) {
    return {
      ok: false,
      code: "feature-edit.not-a-wrap",
      message:
        `The end ${String(end)} is not before the start ${String(start)}, ` +
        "so the range does not cross the origin.",
    };
  }
  if (start > moleculeLength) {
    return {
      ok: false,
      code: "feature-edit.location-out-of-range",
      message:
        `The range ${String(start)}–${String(end)} is outside the document ` +
        `(${String(moleculeLength)} bp).`,
    };
  }
  return {
    ok: true,
    location: {
      kind: "circular-wrap",
      segments: [
        { start: start - 1, end: moleculeLength },
        { start: 0, end },
      ],
    },
  };
}

/** Per-segment shape checks: whole numbers, at least 1, ordered, inside the document. */
function segmentShapeRefusal(
  segment: UiSegment,
  label: string,
  moleculeLength: number,
): FeatureLocationResult | null {
  if (!Number.isSafeInteger(segment.start) || !Number.isSafeInteger(segment.end)) {
    return {
      ok: false,
      code: "feature-edit.segment-not-integer",
      message: `${label} needs whole numbers for its start and end positions.`,
    };
  }
  if (segment.start < 1 || segment.end < 1) {
    return {
      ok: false,
      code: "feature-edit.segment-below-one",
      message: `${label} is below position 1; positions are 1-based.`,
    };
  }
  if (segment.end < segment.start) {
    return {
      ok: false,
      code: "feature-edit.segment-reversed",
      message:
        `${label} ends at ${String(segment.end)} before it starts at ` +
        `${String(segment.start)}; use the segment controls to reorder it.`,
    };
  }
  if (segment.end > moleculeLength) {
    return {
      ok: false,
      code: "feature-edit.segment-out-of-range",
      message: `${label} ends at ${String(segment.end)}, outside the document (${String(
        moleculeLength,
      )} bp).`,
    };
  }
  return null;
}

/** All segments validated in order, or the first named refusal. */
function validateUiSegments(
  segments: readonly UiSegment[],
  moleculeLength: number,
): FeatureLocationResult | null {
  if (segments.length === 0) {
    return {
      ok: false,
      code: "feature-edit.no-segment",
      message: "Add at least one segment before applying the location.",
    };
  }
  for (const [index, segment] of segments.entries()) {
    const refusal = segmentShapeRefusal(segment, `Segment ${String(index + 1)}`, moleculeLength);
    if (refusal !== null) return refusal;
  }
  const seen = new Set(
    segments.map((segment) => `${String(segment.start)}:${String(segment.end)}`),
  );
  if (seen.size !== segments.length) {
    return {
      ok: false,
      code: "feature-edit.segment-duplicate",
      message: "Two segments cover the same positions; remove one of them.",
    };
  }
  return null;
}

/** The leading segment starts after the trailing one ends. */
function wrapSegmentsOrdered(segments: readonly UiSegment[]): boolean {
  return (segments[0]?.start ?? 0) > (segments[1]?.end ?? 0);
}

/** A circular wrap is the one pair allowed to meet at the origin. */
function isWrapPair(
  segments: readonly UiSegment[],
  moleculeLength: number,
  topology: "linear" | "circular",
): boolean {
  // The leading segment must also start after the trailing one ends; otherwise
  // the pair covers the same residues twice and is an overlap, not a wrap.
  return (
    segments.length === 2 &&
    topology === "circular" &&
    segments[0]?.end === moleculeLength &&
    segments[1]?.start === 1 &&
    wrapSegmentsOrdered(segments)
  );
}

/** Non-wrap lists must be strictly increasing in document order. */
function segmentOrderRefusal(
  segments: readonly UiSegment[],
  wrapPair: boolean,
): FeatureLocationResult | null {
  if (wrapPair) return null;
  for (let index = 1; index < segments.length; index += 1) {
    const previous = segments[index - 1];
    const current = segments[index];
    if (previous === undefined || current === undefined) continue;
    if (current.start <= previous.end) {
      return {
        ok: false,
        code: "feature-edit.segment-overlap",
        message:
          `Segment ${String(index + 1)} starts at ${String(current.start)} but ` +
          `segment ${String(index)} ends at ${String(previous.end)}; segments must not overlap.`,
      };
    }
  }
  return null;
}

/** The core location for validated, ordered segments. */
function buildSegmentLocation(
  segments: readonly UiSegment[],
  wrapPair: boolean,
): FeatureLocationResult {
  if (segments.length === 1) {
    const only = segments[0];
    if (only === undefined) {
      return {
        ok: false,
        code: "feature-edit.no-segment",
        message: "Add at least one segment before applying the location.",
      };
    }
    return {
      ok: true,
      location: { kind: "single", segments: [{ start: only.start - 1, end: only.end }] },
    };
  }
  if (wrapPair) {
    return {
      ok: true,
      location: {
        kind: "circular-wrap",
        segments: segments.map((segment) => ({ start: segment.start - 1, end: segment.end })),
      },
    };
  }
  return {
    ok: true,
    location: {
      kind: "joined",
      segments: segments.map((segment) => ({ start: segment.start - 1, end: segment.end })),
    },
  };
}

/**
 * Build a core location from the dialog's ordered 1-based inclusive segments.
 *
 * The list must already be in document order: overlapping, repeated or
 * decreasing segments are refused by name and never sorted, because a sort
 * would silently invent a location the user did not enter. One segment is a
 * single location, two segments that meet the origin of a circular document
 * are a wrap, and every other list is a join.
 */
export function locationFromUiSegments(
  segments: readonly UiSegment[],
  moleculeLength: number,
  topology: "linear" | "circular",
): FeatureLocationResult {
  const shapeRefusal = validateUiSegments(segments, moleculeLength);
  if (shapeRefusal !== null) return shapeRefusal;
  const wrapPair = isWrapPair(segments, moleculeLength, topology);
  const orderRefusal = segmentOrderRefusal(segments, wrapPair);
  if (orderRefusal !== null) return orderRefusal;
  return buildSegmentLocation(segments, wrapPair);
}

/** The two arms of a wrap, whichever order the rows list them in. */
function hasWrapArms(segments: readonly UiSegment[], moleculeLength: number): boolean {
  if (segments.length !== 2) return false;
  const lengthArm = segments.find((segment) => segment.end === moleculeLength);
  const originArm = segments.find((segment) => segment.start === 1 && segment !== lengthArm);
  if (lengthArm === undefined || originArm === undefined) return false;
  // A wrap's arms are separated on the linear axis; sharing a residue would
  // cover that residue twice.
  return lengthArm.start > originArm.end;
}

/** A circular wrap may be recorded with either arm first. */
function isAnyWrapPair(
  segments: readonly UiSegment[],
  moleculeLength: number,
  topology: "linear" | "circular",
): boolean {
  return topology === "circular" && hasWrapArms(segments, moleculeLength);
}

/** One order refusal for a row list that must run in a single direction. */
function editedOverlapRefusal(
  index: number,
  previous: UiSegment,
  current: UiSegment,
  descending: boolean,
): FeatureLocationResult {
  return {
    ok: false,
    code: "feature-edit.segment-overlap",
    message: descending
      ? `Segment ${String(index)} ends at ${String(current.end)} but segment ${String(
          index - 1,
        )} starts at ${String(previous.start)}; segments must not overlap.`
      : `Segment ${String(index)} starts at ${String(current.start)} but segment ${String(
          index - 1,
        )} ends at ${String(previous.end)}; segments must not overlap.`,
  };
}

/**
 * Rows for an edited feature run in transcription order, either ascending or
 * descending, and never overlap. The direction of the first pair is kept for
 * the whole list so a split arm stays in the same order as its neighbours.
 */
function editedOrderRefusal(segments: readonly UiSegment[]): FeatureLocationResult | null {
  const [first, second] = segments;
  if (first === undefined || second === undefined) return null;
  const ascending = second.start > first.end;
  const descending = second.end < first.start;
  if (!ascending && !descending) return editedOverlapRefusal(2, first, second, false);
  for (let index = 2; index < segments.length; index += 1) {
    const previous = segments[index - 1];
    const current = segments[index];
    if (previous === undefined || current === undefined) continue;
    const ordered = ascending ? current.start > previous.end : current.end < previous.start;
    if (!ordered) return editedOverlapRefusal(index + 1, previous, current, !ascending);
  }
  return null;
}

/**
 * The location an edit writes for the dialog's segment rows.
 *
 * The add path sorts a selection into document order; an edited feature's rows
 * are kept in transcription order instead: ascending for a forward feature and
 * descending for a reverse one. The list must run monotonically in one
 * direction and must not overlap, and it is never sorted. A circular wrap is
 * recognized with either arm first and keeps that order, so editing a
 * low-first wrap does not flatten it to a join.
 */
export function locationFromEditedSegments(
  segments: readonly UiSegment[],
  moleculeLength: number,
  topology: "linear" | "circular",
): FeatureLocationResult {
  const shapeRefusal = validateUiSegments(segments, moleculeLength);
  if (shapeRefusal !== null) return shapeRefusal;
  const wrapPair = isAnyWrapPair(segments, moleculeLength, topology);
  if (!wrapPair) {
    const orderRefusal = editedOrderRefusal(segments);
    if (orderRefusal !== null) return orderRefusal;
  }
  return buildSegmentLocation(segments, wrapPair);
}

/** Whether the rows run 5' to 3' from high coordinates to low ones. */
function rowsDescend(segments: readonly UiSegment[]): boolean {
  const [first, second] = segments;
  return first !== undefined && second !== undefined && first.start > second.start;
}

/**
 * Split the segment containing `position` into two, in the 1-based inclusive
 * axis. Nothing happens at a segment boundary: a split must leave two
 * non-empty pieces. The pieces follow the row direction, so splitting a
 * reverse transcription join leaves a descending list instead of a mixed one.
 */
export function splitUiSegment(
  segments: readonly UiSegment[],
  position: number,
): readonly UiSegment[] | null {
  if (!Number.isInteger(position)) return null;
  const index = segments.findIndex((segment) => segment.start < position && position < segment.end);
  const segment = segments[index];
  if (segment === undefined) return null;
  const left: UiSegment = { start: segment.start, end: position };
  const right: UiSegment = { start: position + 1, end: segment.end };
  const pieces = rowsDescend(segments) ? [right, left] : [left, right];
  return [...segments.slice(0, index), ...pieces, ...segments.slice(index + 1)];
}

/**
 * Merge the selected segments into one spanning their outer bounds, placed
 * where the first selected segment was. Merging is how a join becomes one
 * location again; the gap between selected segments is included, which is the
 * deliberate difference from removing a segment.
 */
export function mergeUiSegments(
  segments: readonly UiSegment[],
  indices: readonly number[],
): readonly UiSegment[] | null {
  const selected = [...new Set(indices)]
    .filter((index) => index >= 0 && index < segments.length)
    .sort((left, right) => left - right);
  if (selected.length < 2) return null;
  const chosen = selected.flatMap((index) => segments[index] ?? []);
  const merged: UiSegment = {
    start: Math.min(...chosen.map((segment) => segment.start)),
    end: Math.max(...chosen.map((segment) => segment.end)),
  };
  const firstIndex = selected[0] as number;
  return segments.flatMap((segment, index) => {
    if (index === firstIndex) return [merged];
    return selected.includes(index) ? [] : [segment];
  });
}

/** True when the recorded location is one contiguous segment. */
export function isSingleRangeLocation(location: FeatureLocation): boolean {
  return location.kind === "single" && location.segments.length === 1;
}

/** Structural comparison of two core locations. */
export function locationsEqual(left: FeatureLocation, right: FeatureLocation): boolean {
  if (left.kind !== right.kind || left.segments.length !== right.segments.length) {
    return false;
  }
  return left.segments.every((segment, index) => {
    const other = right.segments[index];
    return other !== undefined && segment.start === other.start && segment.end === other.end;
  });
}

function repeatLimits(existingQualifiers: readonly Qualifier[]): Map<string, number> {
  const allowedRepeats = new Map<string, number>();
  for (const qualifier of existingQualifiers) {
    allowedRepeats.set(qualifier.key, (allowedRepeats.get(qualifier.key) ?? 0) + 1);
  }
  return allowedRepeats;
}

interface QualifierRowsFailure {
  readonly ok: false;
  readonly message: string;
}

/** One non-empty row's bounds and repeat checks. */
function qualifierRowRefusal(
  key: string,
  value: string,
  rowNumber: number,
  allowedRepeats: ReadonlyMap<string, number>,
  seenCounts: ReadonlyMap<string, number>,
): QualifierRowsFailure | null {
  if (key.length === 0) {
    return {
      ok: false,
      message: `Qualifier ${String(rowNumber)} has a value but no key; enter a key or clear the row.`,
    };
  }
  if (key.length > MAX_QUALIFIER_KEY_LENGTH) {
    return {
      ok: false,
      message: `Qualifier ${String(rowNumber)} has a key longer than ${String(
        MAX_QUALIFIER_KEY_LENGTH,
      )} characters.`,
    };
  }
  if (value.length > MAX_QUALIFIER_VALUE_LENGTH) {
    return {
      ok: false,
      message: `Qualifier ${String(rowNumber)} has a value longer than ${String(
        MAX_QUALIFIER_VALUE_LENGTH,
      )} characters.`,
    };
  }
  const seen = seenCounts.get(key) ?? 0;
  const limit = Math.max(1, allowedRepeats.get(key) ?? 0);
  if (seen >= limit) {
    return {
      ok: false,
      message:
        `Duplicate qualifier key ${JSON.stringify(key)}; a feature's qualifier keys must be unique ` +
        "unless the imported feature already repeated that key.",
    };
  }
  return null;
}

/**
 * Parse the dialog's qualifier rows.
 *
 * A completely empty row is dropped (the dialog always renders one blank row).
 * A value without a key is refused, because a qualifier cannot exist without a
 * name. Keys are trimmed; values are kept exactly. Duplicate keys are refused
 * by name rather than silently merged, and the core's key/value/count bounds
 * are enforced here so the refusal is readable.
 *
 * An imported feature may legitimately carry the same qualifier key twice
 * (GenBank permits repeated `/note`). `existingQualifiers` is the feature as
 * recorded, so those repeats survive an edit up to their original count while a
 * newly introduced duplicate is still refused.
 */
export function parseQualifierRows(
  rows: readonly QualifierRow[],
  existingQualifiers: readonly Qualifier[] = [],
): QualifierRowsResult {
  const allowedRepeats = repeatLimits(existingQualifiers);
  const seenCounts = new Map<string, number>();
  const qualifiers: Qualifier[] = [];
  for (const [index, row] of rows.entries()) {
    const key = row.key.trim();
    if (key.length === 0 && row.value.trim().length === 0) continue;
    const refusal = qualifierRowRefusal(key, row.value, index + 1, allowedRepeats, seenCounts);
    if (refusal !== null) return refusal;
    seenCounts.set(key, (seenCounts.get(key) ?? 0) + 1);
    qualifiers.push({ key, value: row.value });
  }
  if (qualifiers.length > MAX_QUALIFIERS_PER_FEATURE) {
    return {
      ok: false,
      message: `A feature has at most ${String(MAX_QUALIFIERS_PER_FEATURE)} qualifiers.`,
    };
  }
  return { ok: true, qualifiers };
}

/** Qualifier keys the metadata controls own; they are not shown as rows. */
export const METADATA_QUALIFIERS: readonly string[] = Object.freeze([
  SLIPPAGE_QUALIFIER,
  CLEAVAGE_QUALIFIER,
]);

const SLIPPAGE_VALUE_PATTERN = /^position (\d+), shift (-?1)$/u;

/**
 * A feature the dialog may translate: a CDS by type, or anything carrying a
 * translation qualifier. The guide exposes slippage on translated features; a
 * CDS is the type through which SnapGene translates, so both qualify.
 */
export function isTranslatedFeature(feature: {
  readonly type: string;
  readonly qualifiers: readonly Qualifier[];
}): boolean {
  return (
    feature.type.toLowerCase() === "cds" ||
    feature.qualifiers.some((qualifier) => qualifier.key === "translation")
  );
}

export interface FeatureMetadataRead {
  readonly draft: FeatureMetadataDraft;
  /** Keys the controls consumed, so the qualifier table can hide them. */
  readonly consumedKeys: readonly string[];
}

/**
 * Read slippage and cleavage back from recorded qualifiers.
 *
 * A value that does not parse is left unconsumed, so it stays visible in the
 * qualifier table instead of being silently dropped on the next save.
 */
/** One slippage qualifier as a draft, or null when it does not parse. */
function slippageOf(qualifier: Qualifier): SlippageDraft | null {
  const match = SLIPPAGE_VALUE_PATTERN.exec(qualifier.value);
  if (match === null) return null;
  const position = Number(match[1]);
  if (!Number.isSafeInteger(position) || position < 1) return null;
  const shift: -1 | 1 = match[2] === "-1" ? -1 : 1;
  return { position, shift };
}

/** One cleavage qualifier as positions, or an empty list when it does not parse. */
function cleavagesOf(qualifier: Qualifier): number[] {
  if (qualifier.value.trim().length === 0) return [];
  const values = qualifier.value.split(",").map((part) => Number(part.trim()));
  const valid = values.every((value) => Number.isSafeInteger(value) && value >= 1);
  return valid ? values : [];
}

export function readFeatureMetadata(qualifiers: readonly Qualifier[]): FeatureMetadataRead {
  let slippage: SlippageDraft | null = null;
  const cleavages: number[] = [];
  const consumedKeys: string[] = [];
  for (const qualifier of qualifiers) {
    if (qualifier.key === SLIPPAGE_QUALIFIER) {
      const parsed = slippageOf(qualifier);
      if (parsed === null) continue;
      slippage = parsed;
      consumedKeys.push(qualifier.key);
      continue;
    }
    if (qualifier.key === CLEAVAGE_QUALIFIER) {
      const parsed = cleavagesOf(qualifier);
      if (parsed.length === 0) continue;
      cleavages.push(...parsed);
      consumedKeys.push(qualifier.key);
    }
  }
  return {
    draft: { slippage, cleavages: [...new Set(cleavages)] },
    consumedKeys,
  };
}

export type MetadataQualifiersResult =
  | { readonly ok: true; readonly qualifiers: readonly Qualifier[] }
  | { readonly ok: false; readonly code: string; readonly message: string };

type EncodedQualifier =
  | { readonly ok: true; readonly qualifier: Qualifier }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** The slippage control as its qualifier, or the named value refusal. */
function slippageQualifier(
  draft: FeatureMetadataDraft,
  moleculeLength: number,
): EncodedQualifier | null {
  if (draft.slippage === null) return null;
  const { position, shift } = draft.slippage;
  if (!Number.isSafeInteger(position) || position < 1 || position > moleculeLength) {
    return {
      ok: false,
      code: "feature-edit.slippage-position",
      message: `Enter a slippage position between 1 and ${String(moleculeLength)}.`,
    };
  }
  if (shift !== 1 && shift !== -1) {
    return {
      ok: false,
      code: "feature-edit.slippage-shift",
      message: "Choose a reading-frame shift of +1 or -1.",
    };
  }
  return {
    ok: true,
    qualifier: {
      key: SLIPPAGE_QUALIFIER,
      value: `position ${String(position)}, shift ${String(shift)}`,
    },
  };
}

function cleavageRefusal(
  cleavages: readonly number[],
  moleculeLength: number,
): { readonly code: string; readonly message: string } | null {
  for (const position of cleavages) {
    if (!Number.isSafeInteger(position) || position < 1 || position > moleculeLength) {
      return {
        code: "feature-edit.cleavage-position",
        message: `Every cleavage position must be between 1 and ${String(moleculeLength)}.`,
      };
    }
  }
  return null;
}

function cleavageQualifier(cleavages: readonly number[]): Qualifier | null {
  const arrows = [...new Set(cleavages)].sort((left, right) => left - right);
  if (arrows.length === 0) return null;
  return { key: CLEAVAGE_QUALIFIER, value: arrows.join(", ") };
}

/**
 * Encode the metadata controls as qualifiers.
 *
 * GenBank has no qualifier carrying a slippage position, shift or arrow
 * position, and SnapGene stores that detail in its own XML attributes, which
 * the core qualifier model cannot express. SlapGene therefore records them in
 * the qualifier value: `ribosomal_slippage` is `position 40, shift -1` and
 * `cleavage` is the comma-separated arrow positions. `readFeatureMetadata`
 * parses exactly this encoding, so a saved file reopens into the same controls.
 */
export function buildMetadataQualifiers(
  draft: FeatureMetadataDraft,
  moleculeLength: number,
): MetadataQualifiersResult {
  const qualifiers: Qualifier[] = [];
  const slippage = slippageQualifier(draft, moleculeLength);
  if (slippage !== null && !slippage.ok) {
    return { ok: false, code: slippage.code, message: slippage.message };
  }
  if (slippage !== null) qualifiers.push(slippage.qualifier);

  const cleavageFailure = cleavageRefusal(draft.cleavages, moleculeLength);
  if (cleavageFailure !== null) {
    return { ok: false, code: cleavageFailure.code, message: cleavageFailure.message };
  }
  const cleavage = cleavageQualifier(draft.cleavages);
  if (cleavage !== null) qualifiers.push(cleavage);
  return { ok: true, qualifiers };
}

/** The core `Feature` for a new feature; the caller supplies the session id. */
export function buildAddedFeature(draft: FeatureEditDraft, id: string): Feature {
  return {
    id,
    name: draft.name,
    type: draft.type,
    strand: draft.strand,
    location: draft.location,
    color: draft.color,
    qualifiers: draft.qualifiers,
    originNodeId: null,
    metadata: {},
  };
}

/**
 * The core `Feature` for an edited feature. Identity, origin node and retained
 * provenance metadata stay untouched; only the authored fields change. The
 * location is whatever the draft carries, which is the recorded one for a
 * non-single feature the store allowed through.
 */
export function buildUpdatedFeature(existing: Feature, draft: FeatureEditDraft): Feature {
  return {
    ...existing,
    name: draft.name,
    type: draft.type,
    strand: draft.strand,
    location: draft.location,
    color: draft.color,
    qualifiers: draft.qualifiers,
  };
}

/**
 * A fresh copy of an existing feature for Duplicate Feature.
 *
 * The new record keeps the authored fields, location, colour, qualifiers and
 * metadata, but gets the caller's fresh id, no origin History node and no
 * copied SnapGene `recentId`, so saving cannot emit two identities for one
 * copied feature.
 */
function duplicatedMetadata(metadata: Feature["metadata"]): Feature["metadata"] {
  const clone = structuredClone(metadata);
  const snapgene = clone["snapgene"];
  if (typeof snapgene !== "object" || snapgene === null || Array.isArray(snapgene)) return clone;
  const next: Record<string, JsonValue> = {
    ...(snapgene as Record<string, JsonValue>),
  };
  delete next["recentId"];
  return { ...clone, snapgene: next };
}

export function buildDuplicatedFeature(existing: Feature, id: string): Feature {
  return {
    ...existing,
    id,
    location: structuredClone(existing.location),
    qualifiers: structuredClone(existing.qualifiers),
    originNodeId: null,
    metadata: duplicatedMetadata(existing.metadata),
  };
}

/** One `add-feature` command: one undo, one History node. */
export function buildAddFeatureOperation(feature: Feature): MutationOperation {
  return { kind: "add-feature", feature };
}

/** One `update-feature` command for any edit, including a colour-only change. */
export function buildUpdateFeatureOperation(feature: Feature): MutationOperation {
  return { kind: "update-feature", featureId: feature.id, feature };
}

/** One `remove-feature` command; undo restores the whole record. */
export function buildRemoveFeatureOperation(featureId: string): MutationOperation {
  return { kind: "remove-feature", featureId };
}

/** Human readout for the dialog: `1–2686` on a 2,686 bp document. */
export function formatUiRange(range: UiRange): string {
  return `${String(range.start)}–${String(range.end)}`;
}
