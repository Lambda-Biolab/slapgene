/**
 * One junction's user-facing heading for the map legend and the junction
 * panel's summary and detail views.
 *
 * The junction number is the published index shown one-based; circular
 * position labels are the existing authority's canonical offsets and stay
 * qualified so they are not read as a one-based product coordinate.
 */
import { formatPosition } from "../../delete-fragment-model";
import type { GibsonProductJunction } from "../../assembly-workspace-model";

export function junctionHeadingText(
  junction: Pick<GibsonProductJunction, "index" | "positionLabel">,
): string {
  const heading = `Junction ${String(junction.index + 1)}`;
  if (junction.positionLabel === "") return heading;
  if (junction.positionLabel.startsWith("+")) {
    const offset = Number(junction.positionLabel.slice(1));
    if (Number.isSafeInteger(offset) && offset >= 0) {
      // User-facing coordinates are 1-based; the canonical 0-based offset is
      // stated separately so the circular offset is never mistaken for a
      // product position.
      return `${heading} at ${formatPosition(offset + 1)} (circular offset +${formatPosition(
        offset,
      )})`;
    }
  }
  return `${heading} ${junction.positionLabel}`;
}
