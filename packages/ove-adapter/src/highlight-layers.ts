/**
 * Persistent highlight layers for the live OVE surface.
 *
 * History Colors is a view fact about a selected event: the regions an
 * operation replaced and inserted. The shell hands those half-open core spans
 * here, and this module turns them into the inclusive layers the pinned fork's
 * `additionalSelectionLayers` channel draws. They ride in the same channel as a
 * document selection, so a panel switch, a joined selection and a zoom/scroll
 * survive; they never replace the selection, never become a command and never
 * touch the document.
 *
 * Two colour slots are supported, one per History Colors token. The style
 * carries the caller's colour and class so a renamed token does not need an
 * adapter change.
 *
 * Legacy conversions below normalize a stored v1 span by clamping and splitting
 * a circular wrap. They are kept separate from the strict conversion: v2
 * recorded contribution spans are validated explicit non-wrapping forward-axis
 * pieces, so this adapter must never repair them by clamping, wrapping, sorting
 * or dropping an out-of-bounds piece into a guessed region.
 */
import type { OveInclusiveRange } from "./coordinates.js";

/** One half-open source span, in core coordinates. */
export interface HighlightSpan {
  readonly start: number;
  readonly end: number;
}

export interface HighlightLayerStyle {
  readonly color: string;
  /** Class placed on the rendered layer, e.g. `history-color--inserted`. */
  readonly className: string;
}

/** One inclusive layer the fork draws in its selection channel. */
export interface OveHighlightLayer extends OveInclusiveRange {
  readonly color: string;
  readonly className: string;
  /** A highlight is a region, not a caret or a draggable selection handle. */
  readonly hideCarets: true;
  /** The fork's selection tooltip would misname a history region. */
  readonly hideTitle: true;
}

/**
 * Core half-open spans -> the inclusive ranges the fork draws.
 *
 * A wrapped span becomes two ranges (start..length-1 and 0..tail-1), the same
 * split `locationToOve` uses for a circular-wrap feature. Empty, reversed or
 * out-of-bounds spans are dropped instead of drawn with guessed coordinates, so
 * a malformed caller cannot paint a wrong region.
 */
export function inclusiveRangesForSpans(
  spans: readonly HighlightSpan[],
  length: number,
): readonly OveInclusiveRange[] {
  if (length <= 0) return [];
  const ranges: OveInclusiveRange[] = [];
  for (const span of spans) {
    if (!Number.isFinite(span.start) || !Number.isFinite(span.end)) continue;
    const start = Math.max(0, Math.min(Math.trunc(span.start), length));
    const end = Math.max(start, Math.trunc(span.end));
    if (end <= start || start >= length) continue;
    if (end > length) {
      ranges.push({ start, end: length - 1 });
      const tailEnd = Math.min(end - length, length);
      if (tailEnd > 0) ranges.push({ start: 0, end: tailEnd - 1 });
    } else {
      ranges.push({ start, end: end - 1 });
    }
  }
  return ranges;
}

/** Core spans -> styled highlight layers, in source order. */
export function highlightLayersFromSpans(
  spans: readonly HighlightSpan[],
  length: number,
  style: HighlightLayerStyle,
): readonly OveHighlightLayer[] {
  return inclusiveRangesForSpans(spans, length).map((range) => ({
    ...range,
    color: style.color,
    className: style.className,
    hideCarets: true,
    hideTitle: true,
  }));
}

/**
 * Recorded v2 contribution spans -> the inclusive ranges the fork draws.
 *
 * Unlike the legacy conversion, recorded spans are already explicit
 * non-wrapping pieces on their own forward coordinate axis. This conversion
 * preserves their exact source order and overlaps, ignores empty/reversed or
 * out-of-bounds entries rather than clamping, wrapping or sorting them, and
 * never invents a tail piece. Carets are anchors, not residue regions, so the
 * caller sends only its range spans here.
 */
function strictRangesForSpans(
  spans: readonly HighlightSpan[],
  length: number,
): readonly OveInclusiveRange[] {
  if (!Number.isSafeInteger(length) || length <= 0) return [];
  const ranges: OveInclusiveRange[] = [];
  for (const span of spans) {
    if (!Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end)) continue;
    if (span.start < 0 || span.end <= span.start || span.end > length) continue;
    ranges.push({ start: span.start, end: span.end - 1 });
  }
  return ranges;
}

/** Strict recorded spans -> styled highlight layers, preserving source order. */
export function strictHighlightLayersFromSpans(
  spans: readonly HighlightSpan[],
  length: number,
  style: HighlightLayerStyle,
): readonly OveHighlightLayer[] {
  return strictRangesForSpans(spans, length).map((range) => ({
    ...range,
    color: style.color,
    className: style.className,
    hideCarets: true,
    hideTitle: true,
  }));
}

/**
 * Drop a layer that could not be drawn on this molecule.
 *
 * `setHighlightLayers` is a public seam, so it re-checks the bounds it was
 * given: an inclusive range must name a residue (`0 <= start <= end < length`).
 */
export function sanitizeHighlightLayers(
  layers: readonly OveHighlightLayer[],
  length: number,
): readonly OveHighlightLayer[] {
  if (length <= 0) return [];
  return layers.filter(
    (layer) =>
      Number.isSafeInteger(layer.start) &&
      Number.isSafeInteger(layer.end) &&
      layer.start >= 0 &&
      layer.end >= layer.start &&
      layer.end < length,
  );
}

/**
 * The document selection comes first and the highlight follows it, so a
 * highlight can never displace, shrink or re-style a selection layer.
 */
export function mergeSelectionLayers(
  selection: readonly OveInclusiveRange[],
  highlights: readonly OveHighlightLayer[],
): readonly OveInclusiveRange[] {
  if (highlights.length === 0) return selection;
  if (selection.length === 0) return highlights;
  return [...selection, ...highlights];
}
