/**
 * The policy that decides what happens to a feature a product cannot carry
 * exactly, and the location assembly every remap shares.
 *
 * Three wizards project source annotations onto a product with three different
 * geometries: the Gibson windows rotate and slice a source onto a concatenated
 * product, Insert Fragment / Linear Ligation rotates the vector arc and
 * translates each insert, and Delete Restriction Fragment removes an arc and
 * re-origins the circle. The geometry is each site's own; the policy is not.
 * Every site projects each feature to the product pieces it survives as and
 * hands the result here with the policy spelled out:
 *
 * - `refuse`: a feature that loses or moves part of itself refuses the whole
 *   operation by name. The caller supplies the user-facing code and message.
 * - `clip`: the feature keeps the pieces that survive. It is dropped only when
 *   nothing survives; the caller reports the drop.
 *
 * There is deliberately no default and no third policy: the silent drop that
 * the three call sites used to implement separately is not reachable here.
 */
import type { FeatureLocation, FeatureSegment } from "./document.js";

/** How a remap treats a feature the product cannot carry exactly. */
type FeatureRemapPolicy = "clip" | "refuse";

/** Why a projected feature cannot be kept under the `refuse` policy. */
type FeatureRemapRefusalReason = "partial" | "unrepresentable";

/** The outcome of projecting one feature's location onto the product. */
export type FeatureRemapDecision =
  | { readonly kind: "keep"; readonly location: FeatureLocation }
  | { readonly kind: "drop" }
  | { readonly kind: "refuse"; readonly reason: FeatureRemapRefusalReason };

interface FeatureRemapInput {
  readonly policy: FeatureRemapPolicy;
  /** The source location kind; a wrap template collapses or refuses its pieces. */
  readonly template: FeatureLocation["kind"];
  /** The product pieces the source segments survived as, in source order. */
  readonly pieces: readonly FeatureSegment[];
  /** False when the projection dropped or shortened part of the feature. */
  readonly exact: boolean;
  /**
   * The pieces that meet across the product origin, when the geometry knows
   * the origin falls inside one source span. A circular product only.
   */
  readonly originCrossing?: readonly FeatureSegment[];
  /** The product length, for the circular-wrap pair that spans its origin. */
  readonly productLength: number;
}

/**
 * The circular-wrap a product needs for two pieces that meet across its origin.
 *
 * Core's circular-wrap keeps the piece that ends at the molecule length first
 * and the piece that starts at 0 last. Anything else, including a piece that
 * would cover the whole product, is not a wrap.
 */
function wrapLocationFromPieces(
  pieces: readonly FeatureSegment[],
  productLength: number,
): FeatureLocation | null {
  if (pieces.length !== 2 || productLength <= 0) return null;
  const high = pieces.find((piece) => piece.start > 0 && piece.end === productLength);
  const low = pieces.find(
    (piece) => piece.start === 0 && piece.end > 0 && piece.end < productLength,
  );
  if (high === undefined || low === undefined) return null;
  return { kind: "circular-wrap", segments: [high, low] };
}

/** True when the pieces are adjacent in ascending order. */
function contiguous(pieces: readonly FeatureSegment[]): boolean {
  const ordered = [...pieces].sort((left, right) => left.start - right.start);
  return ordered.every((piece, index) => index === 0 || ordered[index - 1]?.end === piece.start);
}

/**
 * A location for projected pieces, or null when they cannot form one.
 *
 * One piece is a single location. A wrap template whose pieces became adjacent
 * collapsed to the single interval they now form, because a rotation moved the
 * seam away from both origins. A wrap template with pieces that are not
 * adjacent has lost the shape its source had, and a joined template keeps its
 * pieces as a joined location.
 */
function locationFromPieces(
  template: FeatureLocation["kind"],
  pieces: readonly FeatureSegment[],
): FeatureLocation | null {
  if (pieces.length === 0) return null;
  if (pieces.length === 1) return { kind: "single", segments: pieces };
  if (template !== "circular-wrap") return { kind: "joined", segments: pieces };
  if (!contiguous(pieces)) return null;
  const ordered = [...pieces].sort((left, right) => left.start - right.start);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (first === undefined || last === undefined) return null;
  return { kind: "single", segments: [{ start: first.start, end: last.end }] };
}

/**
 * Decide one projected feature's location on the product.
 *
 * `exact` is the projection's own report: false when it dropped a segment or
 * shortened one. Under `refuse` that is a `partial` refusal. Under `clip` the
 * surviving pieces are kept whatever `exact` says. A feature with no surviving
 * piece is `drop`, which each site reports its own way (an excluded window
 * annotation, or a counted drop).
 */
export function remapProjectedFeature(input: FeatureRemapInput): FeatureRemapDecision {
  if (input.policy === "refuse" && !input.exact) {
    return { kind: "refuse", reason: "partial" };
  }
  if (input.pieces.length === 0) {
    return { kind: "drop" };
  }
  if (input.originCrossing !== undefined && input.originCrossing.length > 0) {
    const wrap = wrapLocationFromPieces(input.originCrossing, input.productLength);
    if (wrap !== null) return { kind: "keep", location: wrap };
    if (input.policy === "refuse") {
      return { kind: "refuse", reason: "unrepresentable" };
    }
    // Clipping keeps the pieces as the ordinary location they do form; a wrap
    // that no longer spans the origin is not a reason to lose the annotation.
  }
  const location = locationFromPieces(input.template, input.pieces);
  if (location !== null) return { kind: "keep", location };
  return input.policy === "refuse"
    ? { kind: "refuse", reason: "unrepresentable" }
    : { kind: "drop" };
}
