/**
 * Per-site enzyme highlight projection.
 *
 * The shell records a persistent highlight per restriction site and asks this
 * adapter to carry it into the pinned OVE surface. The pinned build cannot paint
 * a per-site label colour, so the state crosses the seam intact and the gold
 * label is refused by name instead of being faked with a duplicate annotation.
 *
 * Evidence from the pinned `web/ove` tree (the build the adapter mounts):
 * - Map labels read `annotation.restrictionEnzyme.color`
 *   (`web/ove/packages/ove/src/CircularView/Cutsites.js:43`), a per-enzyme value:
 *   colouring it would recolour every site of that enzyme.
 * - Row and sequence labels read `annotation.labelColor`
 *   (`web/ove/packages/ove/src/RowItem/Labels.js:293`), assigned only from
 *   `cutsiteLabelColors.single | double | multi` by the number of cuts
 *   (`web/ove/packages/ove/src/selectors/cutsitesSelector.js:71-82`), so it is a
 *   cut-count category, not a site.
 * - Temporary annotations merge only `features`, `primers`, `parts` and
 *   `searchLayers` (`web/ove/packages/ove/src/redux/temporaryAnnotations.js:8-19`,
 *   applied by `web/ove/packages/ove/src/updateEditor.js:179`), so no external
 *   cutsite override exists.
 * - `web/ove/packages/ove/src/selectors/selectedCutsitesSelector.js` reports one
 *   transient selection, not persistent per-site style.
 *
 * A defensive feature annotation at the site would draw a gold *feature* label
 * on a second track, not the enzyme's own label, and would enter the document
 * projection; that is the fake this module refuses to make.
 */
import type { AdapterDiagnostic } from "./diagnostics.js";

/** The gold the shell uses for one highlighted site; also the refusal token. */
export const ENZYME_HIGHLIGHT_GOLD = "#d4af37" as const;

/** One persistently highlighted site, as the shell recorded it. */
export interface EnzymeSiteHighlightRef {
  /** The site row id the shell selected; opaque to OVE. */
  readonly id: string;
  readonly enzyme: string;
  /** 1-based cut position, already folded into the molecule. */
  readonly cutPosition: number;
  readonly strand: 1 | -1;
}

export const ENZYME_HIGHLIGHT_REFUSAL_CODE = "adapter.enzyme-site-highlight-unavailable" as const;

export interface EnzymeHighlightProjection {
  /** The state the shell asked to draw, carried through unchanged. */
  readonly requested: readonly EnzymeSiteHighlightRef[];
  /** The gold token the shell renders in its own tables. */
  readonly gold: typeof ENZYME_HIGHLIGHT_GOLD;
  /** Cutsite labels the pinned build painted from this state: always none. */
  readonly rendered: readonly never[];
  readonly diagnostics: readonly AdapterDiagnostic[];
}

function countSites(highlights: readonly EnzymeSiteHighlightRef[]): string {
  return highlights.length === 1 ? "1 site" : `${String(highlights.length)} sites`;
}

/**
 * The exact limitation, naming the pinned files and lines that force it.
 *
 * Shared with the shell so the Enzymes view quotes the same sentence the
 * projection diagnostic carries; there is one refusal, not a second wording.
 */
export function enzymeHighlightRefusal(highlights: readonly EnzymeSiteHighlightRef[]): string {
  if (highlights.length === 0) return "";
  return (
    `The pinned OVE build cannot draw a per-site gold label: ${countSites(highlights)} ` +
    "stay highlighted in the Enzymes view, but the Map and Sequence labels keep their " +
    "enzyme or cut-count colour. Map labels read annotation.restrictionEnzyme.color " +
    "(web/ove/packages/ove/src/CircularView/Cutsites.js:43); row labels read " +
    "annotation.labelColor assigned only from cutsiteLabelColors.single/double/multi by " +
    "cut count (web/ove/packages/ove/src/RowItem/Labels.js:293; " +
    "web/ove/packages/ove/src/selectors/cutsitesSelector.js:71-82); temporary annotations " +
    "accept features, primers, parts and searchLayers only " +
    "(web/ove/packages/ove/src/redux/temporaryAnnotations.js:8-19). No per-cutsite colour " +
    "hook exists, so the highlight is not faked with a second annotation."
  );
}

/**
 * Carry the shell's highlight state and report the refusal once.
 *
 * The projection never mutates the document, its revision or its History, and
 * the empty `rendered` list is the honest result: the pinned surface paints no
 * site from this state.
 */
export function projectEnzymeHighlights(
  highlights: readonly EnzymeSiteHighlightRef[],
  context: { readonly documentId: string; readonly surfaceId: string },
): EnzymeHighlightProjection {
  const requested = highlights.map((highlight) => ({ ...highlight }));
  const diagnostics: AdapterDiagnostic[] =
    requested.length === 0
      ? []
      : [
          {
            code: ENZYME_HIGHLIGHT_REFUSAL_CODE,
            severity: "warning",
            message: enzymeHighlightRefusal(requested),
            documentId: context.documentId,
            surfaceId: context.surfaceId,
            path: "$.enzymeHighlights",
          },
        ];
  return {
    requested,
    gold: ENZYME_HIGHLIGHT_GOLD,
    rendered: [],
    diagnostics,
  };
}
