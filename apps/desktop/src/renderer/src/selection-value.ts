/**
 * The document-wide selection value the renderer shell mirrors across a
 * document's mounted surfaces.
 *
 * Core keeps a selection per surface (the contract is frozen), so these helpers
 * carry the one value every surface of a document must show and the conversions
 * the store and the shortcut layer need. `document-store.ts` re-exports them so
 * every existing import path keeps working.
 */
import { spansEqual, type SelectionState, type Span } from "@slapgene/core";
import type { AdapterSelection, ShortcutSelectionKind } from "@slapgene/ove-adapter";

export interface SelectionSummary {
  readonly spans: readonly Span[];
  readonly caret: number | null;
}

export function selectionKind(selection: SelectionSummary): ShortcutSelectionKind {
  if (selection.spans.length > 0) return "range";
  if (selection.caret !== null) return "caret";
  return "none";
}

/**
 * The document-wide selection value. Core keeps a selection per surface; this
 * type carries the one value every mounted surface of a document must show.
 */
export interface DocumentSelectionValue {
  readonly spans: readonly Span[];
  readonly caret: number | null;
}

export function selectionValue(state: SelectionState): DocumentSelectionValue {
  return { spans: state.spans, caret: state.caret };
}

export function sameSpans(left: readonly Span[], right: readonly Span[]): boolean {
  return (
    left.length === right.length &&
    left.every((span, index) => {
      const candidate = right[index];
      return candidate !== undefined && spansEqual(span, candidate);
    })
  );
}

export function sameSelectionValue(
  left: DocumentSelectionValue | undefined,
  right: DocumentSelectionValue | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.caret === right.caret && sameSpans(left.spans, right.spans);
}

export function hasSelectionValue(value: DocumentSelectionValue): boolean {
  return value.caret !== null || value.spans.some((span) => span.end > span.start);
}

/** Range spans OVE can draw; a joined multi-span selection stays core-only. */
export function rangeSpansOf(
  value: DocumentSelectionValue,
): { readonly kind: "range"; readonly start: number; readonly end: number }[] {
  return value.spans.filter(
    (span): span is { readonly kind: "range"; readonly start: number; readonly end: number } =>
      span.kind === "range" && span.end > span.start,
  );
}

export function adapterSelectionFrom(value: DocumentSelectionValue): AdapterSelection | null {
  const ranges = rangeSpansOf(value);
  if (ranges.length > 0) return { kind: "ranges", spans: ranges };
  if (value.caret !== null) return { kind: "caret", position: value.caret };
  return null;
}
