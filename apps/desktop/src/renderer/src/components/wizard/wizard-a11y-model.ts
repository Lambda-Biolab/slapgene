/**
 * The wizard's keyboard and labelling facts, kept out of the components so the
 * ARIA tabs pattern and the primer controls can be tested without a DOM.
 *
 * `nextStepIndex` is the one arrow/Home/End rule the tablist uses: one tab is in
 * the Tab sequence and the arrow keys move selection *and* focus. Returning
 * `null` means the key does not move the strip, so the caller leaves the event
 * alone.
 */

/** The index the key selects, or null when the key is not a tablist key. */
export function nextStepIndex(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === "ArrowRight") return (index + 1) % count;
  if (key === "ArrowLeft") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/**
 * The accessible name of a primer field. The visible label leads so the name
 * still contains it (WCAG 2.5.3 label in name); the side and ordinal make two
 * same-labelled fields distinguishable.
 */
export function primerControlName(kind: "name" | "sequence", position: 0 | 1): string {
  const visible = kind === "name" ? "Name" : "Sequence";
  return `${visible}, ${primerPositionLabel(position)}`;
}

/** `forward primer 1` / `reverse primer 2`, the row's own numbering. */
function primerPositionLabel(position: 0 | 1): string {
  return position === 0 ? "forward primer 1" : "reverse primer 2";
}
