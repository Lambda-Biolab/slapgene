/**
 * The presentation facts of one selected junction window.
 *
 * The window itself (residues, homology, meeting annotations) comes from
 * `junctionWindowView`; this module only turns the selected item into the one
 * styled highlight pass `StaticMapPreview` and the sequence rows draw over the
 * item's window span. It invents no coordinate.
 */
import type { StaticMapHighlightGroup } from "../StaticMapPreview";
import type { JunctionWindowItem } from "../wizard/junction-window";
import { PREVIEW_TOKENS } from "../wizard/gibson-preview-model";

/** One styled highlight pass for the selected item, or none. */
export function selectedHighlight(
  item: JunctionWindowItem | null,
): readonly StaticMapHighlightGroup[] {
  if (item === null) return [];
  return [
    {
      spans: [{ start: item.start, end: item.end }],
      token: item.kind === "primer" ? PREVIEW_TOKENS.primer : PREVIEW_TOKENS.kept,
      className: "gibson-preview--junction-selected",
    },
  ];
}
