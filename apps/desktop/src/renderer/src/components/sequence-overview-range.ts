/** Display formatting for the sequence overview's half-open core segments. */

/** 1-based inclusive display for half-open core segments. */
export function overviewRangeLabel(
  segments: readonly { readonly start: number; readonly end: number }[],
): string {
  const parts = segments
    .filter((segment) => segment.end > segment.start)
    .map((segment) => {
      const start = segment.start + 1;
      const end = segment.end;
      return start === end ? String(start) : `${String(start)}..${String(end)}`;
    });
  return parts.length === 0 ? "unplaced" : parts.join(" + ");
}
