/**
 * Coordinate remapping shared by the cloning wizards.
 *
 * `remapGibsonFeatures` translates source features onto a Gibson product. Each
 * window is a slice of the product: the vector is a rotated view of the whole
 * circular molecule, the insert is the region its designed amplicon kept. The
 * mapper never searches the product string; core's `clip` policy owns what
 * happens to a feature the product cannot carry exactly. A feature that crosses
 * a fusion junction or a retained-window edge keeps the bases that survive, is
 * marked partial with a `note` qualifier, and is listed in `partial`; only a
 * feature with no surviving base is excluded. A duplicate product id or a shape
 * no product can express still refuses by name, because that is invalid DNA
 * rather than a clipped annotation.
 */
import {
  featureIssues,
  remapProjectedFeature,
  type Feature,
  type FeatureRemapDecision,
} from "@slapgene/core";

/** `value` folded into `0..size-1`; `size` must be positive. */
export function modulo(value: number, size: number): number {
  const remainder = value % size;
  return remainder < 0 ? remainder + size : remainder;
}

/** One source annotation window on the product. */
interface GibsonFeatureWindowBase {
  readonly role: "vector" | "insert";
  /** The planned part's name, used when a feature must name its fragment. */
  readonly partName?: string;
  /**
   * Stable identity of this part *occurrence*, not of its source document.
   *
   * The same document used twice in one assembly is two occurrences with two
   * ids, so the two copies of its features stay distinct through the product.
   * Display names are labels only and never take part in identity.
   */
  readonly occurrenceId?: string;
  readonly documentId: string;
  readonly features: readonly Feature[];
  /** 0-based product offset where this window starts. */
  readonly productStart: number;
  /** Window length in product coordinates. */
  readonly windowLength: number;
  /** Length of the whole product, for the circular-origin check. */
  readonly productLength: number;
  /** True when the part was reverse-complemented before it reached the product. */
  readonly reversed: boolean;
}

/** The vector: a full circular molecule rotated so `rotation` is at the start. */
export interface GibsonRotatedFeatureWindow extends GibsonFeatureWindowBase {
  readonly kind: "rotated";
  readonly role: "vector";
  readonly sourceLength: number;
  /** Source coordinate whose residue lands at the window start. */
  readonly rotation: number;
}

/** An insert: the contiguous source region its designed amplicon kept. */
export interface GibsonSliceFeatureWindow extends GibsonFeatureWindowBase {
  readonly kind: "window";
  readonly role: "insert";
  /** 0-based half-open source region the window covers. */
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

/**
 * One contiguous forward-source window and the product offset it lands at.
 *
 * `reversed` means this arc's source bases appear reverse-complemented in the
 * product. A wrap, a reversed part and a PCR part with synthetic 5' tails are
 * all expressible as an arc list, so the mapper never flattens a supported
 * source annotation across an origin or a tail.
 */
export interface GibsonMappedArc {
  /** 0-based half-open forward-source window. */
  readonly sourceStart: number;
  readonly sourceEnd: number;
  /** 0-based product offset where this arc's prepared run starts. */
  readonly productStart: number;
  readonly reversed: boolean;
}

/** A prepared part's kept source, mapped through explicit arcs onto the product. */
export interface GibsonMappedFeatureWindow extends GibsonFeatureWindowBase {
  readonly kind: "mapped";
  readonly role: "vector" | "insert";
  readonly sourceLength: number;
  /** Forward-source to product arcs, in product order. May be empty (tails only). */
  readonly arcs: readonly GibsonMappedArc[];
}

export type GibsonFeatureWindow =
  | GibsonRotatedFeatureWindow
  | GibsonSliceFeatureWindow
  | GibsonMappedFeatureWindow;

/** A feature the product cannot carry, with the reason it was left out. */
export interface GibsonExcludedFeature {
  readonly id: string;
  readonly name: string;
  readonly role: "vector" | "insert";
  /** The planned part the feature came from, when the caller named it. */
  readonly partName?: string;
  /** The part occurrence the feature came from, when the caller named one. */
  readonly occurrenceId?: string;
  readonly reason: "outside-window" | "unknown-window";
}

/** Why a feature is kept only in part. */
type GibsonPartialReason = "crosses-junction" | "segment-outside-window";

/** A feature kept at its clipped location because a window edge cut it. */
export interface GibsonPartialFeature {
  readonly id: string;
  readonly name: string;
  readonly role: "vector" | "insert";
  /** The planned part the feature came from, when the caller named it. */
  readonly partName?: string;
  /** The part occurrence the feature came from, when the caller named one. */
  readonly occurrenceId?: string;
  readonly reason: GibsonPartialReason;
}

/**
 * The surviving product windows of a clipped feature.
 *
 * This is the additive companion of `partial`: the `partial` entry says *that*
 * a feature was clipped, this says *where* its surviving residues are, so a
 * consumer can show or export the retained bases without re-deriving them.
 */
export interface GibsonClippedFeatureWindow {
  readonly occurrenceId?: string;
  readonly role: "vector" | "insert";
  readonly documentId: string;
  /** The source feature's own id (not the product id). */
  readonly featureId: string;
  /** The id the feature carries on the product. */
  readonly productFeatureId: string;
  readonly name: string;
  readonly reason: GibsonPartialReason;
  /** 0-based half-open product windows, in product order. */
  readonly windows: readonly { readonly start: number; readonly end: number }[];
  /** Present when the feature is a CDS whose translation start was clipped. */
  readonly cdsPhase?: GibsonCdsPhaseFlag;
}

/**
 * A clipped CDS's translation-frame report.
 *
 * `codon_start` counts the bases before the first complete codon. When the 5'
 * end is clipped, the same number no longer describes the surviving first base,
 * so the feature must never be presented as a full valid translation. The
 * mapper rewrites the qualifier to `survivingCodonStart` and publishes this
 * flag; a phase mismatch is surfaced rather than silently translated.
 */
export interface GibsonCdsPhaseFlag {
  readonly occurrenceId: string;
  readonly role: "vector" | "insert";
  readonly documentId: string;
  /** The source feature's own id (not the product id). */
  readonly featureId: string;
  readonly productFeatureId: string;
  readonly name: string;
  /** The authored `/codon_start` (1 when absent). */
  readonly codonStart: number;
  /** Forward-source bases lost before the CDS's 5' end. */
  readonly lostLeadingBases: number;
  /** 1-based codon position of the first surviving base. */
  readonly survivingCodonStart: number;
  /** False when the surviving bases no longer align to a codon boundary. */
  readonly phaseAligned: boolean;
  /** A clipped CDS is never a full-length translation. */
  readonly fullTranslationValid: false;
}

/**
 * One source feature's identity on the product.
 *
 * `productFeatureId` embeds the part occurrence, so the same document used
 * twice yields two identities. `name` is the source display label and is never
 * used to match or deduplicate.
 */
export interface GibsonFeatureIdentity {
  readonly occurrenceId: string;
  readonly role: "vector" | "insert";
  readonly documentId: string;
  readonly sourceFeatureId: string;
  readonly name: string;
  readonly productFeatureId: string;
}

export type GibsonFeatureRemap =
  | {
      readonly ok: true;
      readonly features: readonly Feature[];
      readonly excluded: readonly GibsonExcludedFeature[];
      /** Every feature kept only in part, so the creation note can name it. */
      readonly partial: readonly GibsonPartialFeature[];
      /** Surviving product windows of every clipped feature, in product order. */
      readonly clipped: readonly GibsonClippedFeatureWindow[];
      /** Occurrence-scoped identity of every placed feature. */
      readonly identities: readonly GibsonFeatureIdentity[];
      /** Clipped CDS features whose translation frame was affected. */
      readonly cdsFlags: readonly GibsonCdsPhaseFlag[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

function refusal(
  code: string,
  message: string,
): {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
} {
  return { ok: false, code, message };
}

interface Piece {
  readonly start: number;
  readonly end: number;
  /** True when the piece is one half of a span that wraps the product origin. */
  readonly wrap: boolean;
}

/** Merge touching/overlapping pieces after sorting them by start. */
function mergedPieces(pieces: readonly Piece[]): readonly Piece[] {
  const ordered = [...pieces].sort((left, right) => left.start - right.start);
  const merged: { start: number; end: number; wrap: boolean }[] = [];
  for (const piece of ordered) {
    const last = merged[merged.length - 1];
    if (last !== undefined && !last.wrap && !piece.wrap && piece.start <= last.end) {
      merged[merged.length - 1] = {
        start: last.start,
        end: Math.max(last.end, piece.end),
        wrap: false,
      };
      continue;
    }
    merged.push({ start: piece.start, end: piece.end, wrap: piece.wrap });
  }
  return merged;
}

interface FeatureMap {
  readonly pieces: readonly Piece[];
  /** At least one source segment kept bases inside the window. */
  readonly inside: boolean;
  /** Some bases that should have mapped were lost, so the kept shape is partial. */
  readonly partial: boolean;
  /** At least one source segment was cut at a window edge. */
  readonly clipped: boolean;
  /** At least one source segment was wholly outside the window. */
  readonly dropped: boolean;
  /** A surviving piece has no expressible location on the product. */
  readonly unrepresentable: boolean;
  /** True when the whole feature is the whole rotated molecule. */
  readonly wholeMolecule: boolean;
}

interface SegmentMap {
  readonly pieces: readonly Piece[];
  readonly inside: boolean;
  readonly partial: boolean;
  readonly dropped: boolean;
  readonly unrepresentable: boolean;
}

interface SegmentAccumulator {
  pieces: Piece[];
  inside: boolean;
  partial: boolean;
  dropped: boolean;
  unrepresentable: boolean;
}

const DROPPED_SEGMENT: SegmentMap = Object.freeze({
  pieces: [],
  inside: false,
  partial: false,
  dropped: true,
  unrepresentable: false,
});

interface ProjectedInterval {
  readonly pieces: readonly Piece[];
  readonly unrepresentable: boolean;
}

/**
 * The product pieces for one interval in window coordinates, splitting a span
 * that crosses the product origin. An interval that would run past a linear
 * product, or wrap a circular one more than once, has no expressible location.
 */
function projectInterval(
  window: GibsonFeatureWindow,
  start: number,
  end: number,
  topology: "linear" | "circular",
): ProjectedInterval {
  if (end <= window.productLength) {
    return { pieces: [{ start, end, wrap: false }], unrepresentable: false };
  }
  if (topology === "circular" && start < window.productLength) {
    const lowEnd = end - window.productLength;
    if (lowEnd > 0 && lowEnd < window.productLength) {
      return {
        pieces: [
          { start, end: window.productLength, wrap: true },
          { start: 0, end: lowEnd, wrap: true },
        ],
        unrepresentable: false,
      };
    }
  }
  return { pieces: [], unrepresentable: true };
}

/** Intersect a segment's local intervals with the kept arc, keeping the survivors. */
function intervalMaps(
  window: GibsonFeatureWindow,
  intervals: readonly { readonly start: number; readonly end: number }[],
  topology: "linear" | "circular",
): SegmentMap {
  const pieces: Piece[] = [];
  let keptBases = 0;
  let lostBases = 0;
  let unrepresentable = false;
  for (const interval of intervals) {
    const start = Math.max(interval.start, 0);
    const end = Math.min(interval.end, window.windowLength);
    const kept = Math.max(0, end - start);
    keptBases += kept;
    lostBases += interval.end - interval.start - kept;
    if (kept === 0) continue;
    const projected = projectInterval(
      window,
      window.productStart + start,
      window.productStart + end,
      topology,
    );
    unrepresentable ||= projected.unrepresentable;
    pieces.push(...projected.pieces);
  }
  return {
    pieces,
    inside: keptBases > 0,
    partial: keptBases > 0 && lostBases > 0,
    dropped: keptBases === 0,
    unrepresentable,
  };
}

function isWholeRotatedMolecule(window: GibsonRotatedFeatureWindow, feature: Feature): boolean {
  return (
    window.windowLength === window.sourceLength &&
    feature.location.segments.length === 1 &&
    feature.location.segments[0]?.start === 0 &&
    feature.location.segments[0]?.end === window.sourceLength
  );
}

/** One source segment of a rotated window: its product pieces and what they imply. */
function mapRotatedSegment(
  window: GibsonRotatedFeatureWindow,
  segment: { readonly start: number; readonly end: number },
  topology: "linear" | "circular",
): SegmentMap {
  const length = segment.end - segment.start;
  if (length <= 0) return DROPPED_SEGMENT;
  const localStart = modulo(segment.start - window.rotation, window.sourceLength);
  const localEnd = localStart + length;
  // The rotation seam can split a source segment into two local intervals even
  // when no base is removed; each is intersected with the kept arc separately.
  const intervals =
    localEnd <= window.sourceLength
      ? [{ start: localStart, end: localEnd }]
      : [
          { start: localStart, end: window.sourceLength },
          { start: 0, end: localEnd - window.sourceLength },
        ];
  return intervalMaps(window, intervals, topology);
}

function mapRotated(
  window: GibsonRotatedFeatureWindow,
  feature: Feature,
  topology: "linear" | "circular",
): FeatureMap {
  if (isWholeRotatedMolecule(window, feature)) {
    return {
      pieces: [
        {
          start: window.productStart,
          end: window.productStart + window.windowLength,
          wrap: false,
        },
      ],
      inside: true,
      partial: false,
      clipped: false,
      dropped: false,
      unrepresentable: false,
      wholeMolecule: true,
    };
  }
  const accumulated = emptySegmentAccumulator();
  for (const segment of feature.location.segments) {
    accumulateSegmentMap(accumulated, mapRotatedSegment(window, segment, topology));
  }
  return finishSegmentMap(accumulated);
}

/** One source segment of a slice window: its product pieces and what they imply. */
function mapSliceSegment(
  window: GibsonSliceFeatureWindow,
  segment: { readonly start: number; readonly end: number },
  topology: "linear" | "circular",
): SegmentMap {
  const keptStart = Math.max(segment.start, window.sourceStart);
  const keptEnd = Math.min(segment.end, window.sourceEnd);
  if (keptEnd <= keptStart) return DROPPED_SEGMENT;
  const lostBases = keptStart - segment.start + (segment.end - keptEnd);
  const localStart = keptStart - window.sourceStart;
  const localEnd = keptEnd - window.sourceStart;
  const start = window.reversed
    ? window.productStart + (window.windowLength - localEnd)
    : window.productStart + localStart;
  const end = window.reversed
    ? window.productStart + (window.windowLength - localStart)
    : window.productStart + localEnd;
  const projected = projectInterval(window, start, end, topology);
  return {
    pieces: projected.pieces,
    inside: true,
    partial: lostBases > 0,
    dropped: false,
    unrepresentable: projected.unrepresentable,
  };
}

function mapSlice(
  window: GibsonSliceFeatureWindow,
  feature: Feature,
  topology: "linear" | "circular",
): FeatureMap {
  const accumulated = emptySegmentAccumulator();
  for (const segment of feature.location.segments) {
    accumulateSegmentMap(accumulated, mapSliceSegment(window, segment, topology));
  }
  return finishSegmentMap(accumulated);
}

/**
 * One source segment mapped through every arc it intersects.
 *
 * A segment wholly outside every arc loses all of itself; a segment that
 * crosses an arc edge keeps the covered bases and is partial. Two arcs that
 * meet at the source origin (a wrap) produce product pieces that are adjacent,
 * so the caller's merge keeps them as one location.
 */
function mapMapped(
  window: GibsonMappedFeatureWindow,
  feature: Feature,
  topology: "linear" | "circular",
): FeatureMap {
  const pieces: Piece[] = [];
  let keptBases = 0;
  let lostBases = 0;
  let unrepresentable = false;
  for (const segment of feature.location.segments) {
    let segmentKept = 0;
    for (const arc of window.arcs) {
      const keptStart = Math.max(segment.start, arc.sourceStart);
      const keptEnd = Math.min(segment.end, arc.sourceEnd);
      const kept = keptEnd - keptStart;
      if (kept <= 0) continue;
      segmentKept += kept;
      const localStart = arc.reversed ? arc.sourceEnd - keptEnd : keptStart - arc.sourceStart;
      const start = arc.productStart + localStart;
      const projected = projectInterval(window, start, start + kept, topology);
      unrepresentable ||= projected.unrepresentable;
      pieces.push(...projected.pieces);
    }
    keptBases += segmentKept;
    lostBases += Math.max(0, segment.end - segment.start - segmentKept);
  }
  return {
    pieces,
    inside: keptBases > 0,
    partial: keptBases > 0 && lostBases > 0,
    clipped: lostBases > 0,
    dropped: keptBases === 0,
    unrepresentable,
    wholeMolecule: false,
  };
}

function emptySegmentAccumulator(): SegmentAccumulator {
  return { pieces: [], inside: false, partial: false, dropped: false, unrepresentable: false };
}

function accumulateSegmentMap(accumulated: SegmentAccumulator, mapped: SegmentMap): void {
  accumulated.pieces.push(...mapped.pieces);
  accumulated.inside ||= mapped.inside;
  accumulated.partial ||= mapped.partial;
  accumulated.dropped ||= mapped.dropped;
  accumulated.unrepresentable ||= mapped.unrepresentable;
}

/** A feature is partial when a segment was cut or a kept segment lost a sibling. */
function finishSegmentMap(accumulated: SegmentAccumulator): FeatureMap {
  return {
    pieces: accumulated.pieces,
    inside: accumulated.inside,
    partial: accumulated.partial || (accumulated.inside && accumulated.dropped),
    clipped: accumulated.partial,
    dropped: accumulated.dropped,
    unrepresentable: accumulated.unrepresentable,
    wholeMolecule: false,
  };
}

type GibsonRefusal = Extract<GibsonFeatureRemap, { readonly ok: false }>;

type PlacedFeature =
  | {
      readonly feature: Feature;
      readonly identity: GibsonFeatureIdentity;
      readonly cdsPhase: GibsonCdsPhaseFlag | null;
    }
  | { readonly refusal: GibsonRefusal };

function reversedWindowRefusal(window: GibsonFeatureWindow): GibsonRefusal | null {
  if (window.kind !== "rotated" || !window.reversed || window.features.length === 0) {
    return null;
  }
  return refusal(
    "assembly.gibson.feature-remap-unsupported",
    `The vector is planned as its reverse complement, so ${window.features
      .map((feature) => JSON.stringify(feature.name))
      .join(
        ", ",
      )} cannot be placed on the product without guessing; set the vector orientation to Forward`,
  );
}

/** The policy decision for one feature, with the windows' clip policy. */
function featureDecision(
  window: GibsonFeatureWindow,
  feature: Feature,
  map: FeatureMap,
): FeatureRemapDecision {
  const merged = mergedPieces(map.pieces);
  const pieces = merged.map((piece) => ({ start: piece.start, end: piece.end }));
  const wrapPieces = merged
    .filter((piece) => piece.wrap)
    .map((piece) => ({ start: piece.start, end: piece.end }));
  // Only ask for a wrap when every surviving piece is one half of it; a wrap
  // pair alongside ordinary pieces would make core return the pair alone.
  const originCrossing = wrapPieces.length === pieces.length ? wrapPieces : [];
  const decision = remapProjectedFeature({
    policy: "clip",
    template: feature.location.kind,
    pieces,
    exact: !map.partial,
    originCrossing,
    productLength: window.productLength,
  });
  if (decision.kind !== "drop" || pieces.length === 0) return decision;
  // A wrap template whose surviving pieces are no longer adjacent cannot keep
  // the wrap shape, but the pieces are still a joined location. Losing them
  // would let an annotation block an otherwise valid product.
  return remapProjectedFeature({
    policy: "clip",
    template: "joined",
    pieces,
    exact: false,
    originCrossing,
    productLength: window.productLength,
  });
}

/** Appended to a feature whose location a window edge cut. */
const PARTIAL_NOTE =
  "Partial feature: this annotation crossed a fusion junction and was clipped; only the bases retained in the product are shown.";

function unrepresentableRefusal(
  window: GibsonFeatureWindow,
  feature: Feature,
  productLength: number,
): GibsonRefusal {
  return refusal(
    "assembly.gibson.feature-unrepresentable",
    `Feature ${JSON.stringify(feature.name)} on ${JSON.stringify(
      window.partName ?? window.role,
    )} cannot be expressed as a location on the ${String(productLength)} bp product`,
  );
}

/** The stable part occurrence key; legacy callers fall back to the document id. */
function occurrenceKey(window: GibsonFeatureWindow): string {
  return window.occurrenceId ?? window.documentId;
}

/** The occurrence-scoped product id of a source feature. */
function productFeatureId(window: GibsonFeatureWindow, feature: Feature): string {
  return `gibson:${window.role}:${occurrenceKey(window)}:${feature.id}`;
}

function excludedEntry(window: GibsonFeatureWindow, feature: Feature): GibsonExcludedFeature {
  return {
    id: feature.id,
    name: feature.name,
    role: window.role,
    ...(window.partName === undefined ? {} : { partName: window.partName }),
    ...(window.occurrenceId === undefined ? {} : { occurrenceId: window.occurrenceId }),
    reason: "outside-window",
  };
}

function partialEntry(
  window: GibsonFeatureWindow,
  feature: Feature,
  reason: GibsonPartialReason,
): GibsonPartialFeature {
  return {
    id: feature.id,
    name: feature.name,
    role: window.role,
    ...(window.partName === undefined ? {} : { partName: window.partName }),
    ...(window.occurrenceId === undefined ? {} : { occurrenceId: window.occurrenceId }),
    reason,
  };
}

function clippedEntry(
  window: GibsonFeatureWindow,
  feature: Feature,
  location: Feature["location"],
  reason: GibsonPartialReason,
  cdsPhase: GibsonCdsPhaseFlag | null,
): GibsonClippedFeatureWindow {
  return {
    ...(window.occurrenceId === undefined ? {} : { occurrenceId: window.occurrenceId }),
    role: window.role,
    documentId: window.documentId,
    featureId: feature.id,
    productFeatureId: productFeatureId(window, feature),
    name: feature.name,
    reason,
    windows: location.segments.map((segment) => ({ start: segment.start, end: segment.end })),
    ...(cdsPhase === null ? {} : { cdsPhase }),
  };
}

/** The forward-source bases a window keeps, as a list of half-open intervals. */
function coverageWindows(
  window: GibsonFeatureWindow,
): readonly { readonly start: number; readonly end: number }[] {
  if (window.kind === "mapped") {
    return window.arcs.map((arc) => ({ start: arc.sourceStart, end: arc.sourceEnd }));
  }
  if (window.kind === "rotated") {
    if (window.windowLength >= window.sourceLength) return [{ start: 0, end: window.sourceLength }];
    const second = window.rotation + window.windowLength;
    return second <= window.sourceLength
      ? [{ start: window.rotation, end: second }]
      : [
          { start: window.rotation, end: window.sourceLength },
          { start: 0, end: second - window.sourceLength },
        ];
  }
  return [{ start: window.sourceStart, end: window.sourceStart + window.windowLength }];
}

/** The lowest kept source base in `[start, end)`, or null when none survives. */
function firstCoveredInRange(
  coverage: readonly { readonly start: number; readonly end: number }[],
  start: number,
  end: number,
): number | null {
  let first: number | null = null;
  for (const interval of coverage) {
    if (interval.end <= start || interval.start >= end) continue;
    const candidate = Math.max(interval.start, start);
    if (first === null || candidate < first) first = candidate;
  }
  return first;
}

/** The highest kept source base in `[start, end)`, or null when none survives. */
function lastCoveredInRange(
  coverage: readonly { readonly start: number; readonly end: number }[],
  start: number,
  end: number,
): number | null {
  let last: number | null = null;
  for (const interval of coverage) {
    if (interval.end <= start || interval.start >= end) continue;
    const candidate = Math.min(interval.end, end) - 1;
    if (last === null || candidate > last) last = candidate;
  }
  return last;
}

/**
 * Forward-source bases lost before a feature's 5' end.
 *
 * The 5' end is the lowest coordinate on a forward feature and the highest on a
 * reverse one. Only exonic bases count: a joined feature's introns are not
 * clipped residues. Zero means the translation start survived.
 */
function lostLeadingBases(window: GibsonFeatureWindow, feature: Feature): number {
  const coverage = coverageWindows(window);
  const ordered = [...feature.location.segments].sort((left, right) => left.start - right.start);
  if (feature.strand === "forward") {
    let lost = 0;
    for (const segment of ordered) {
      const first = firstCoveredInRange(coverage, segment.start, segment.end);
      if (first === null) {
        lost += segment.end - segment.start;
        continue;
      }
      return lost + (first - segment.start);
    }
    return lost;
  }
  let lost = 0;
  for (const segment of [...ordered].reverse()) {
    const last = lastCoveredInRange(coverage, segment.start, segment.end);
    if (last === null) {
      lost += segment.end - segment.start;
      continue;
    }
    return lost + (segment.end - 1 - last);
  }
  return lost;
}

/** The authored `/codon_start`, defaulting to 1 when absent or unreadable. */
function codonsStart(feature: Feature): number {
  const qualifier = feature.qualifiers.find((entry) => entry.key === "codon_start");
  const parsed = qualifier === undefined ? Number.NaN : Number.parseInt(qualifier.value, 10);
  return parsed >= 1 && parsed <= 3 ? parsed : 1;
}

/** The CDS phase flag for a clipped coding feature, or null when not applicable. */
function cdsPhaseFlag(
  window: GibsonFeatureWindow,
  feature: Feature,
  map: FeatureMap,
): GibsonCdsPhaseFlag | null {
  if (!map.partial || feature.type.toUpperCase() !== "CDS") return null;
  const codonStart = codonsStart(feature);
  const lost = lostLeadingBases(window, feature);
  const survivingCodonStart = ((codonStart - 1 + lost) % 3) + 1;
  return {
    occurrenceId: occurrenceKey(window),
    role: window.role,
    documentId: window.documentId,
    featureId: feature.id,
    productFeatureId: productFeatureId(window, feature),
    name: feature.name,
    codonStart,
    lostLeadingBases: lost,
    survivingCodonStart,
    phaseAligned: survivingCodonStart === codonStart,
    fullTranslationValid: false,
  };
}

/** A CDS that lost its 5' end must never read as a full valid translation. */
function cdsNote(flag: GibsonCdsPhaseFlag): string {
  const phase = flag.phaseAligned
    ? "the reading frame still aligns, but the first codons are missing"
    : `the codon_start was adjusted from ${String(flag.codonStart)} to ${String(
        flag.survivingCodonStart,
      )}`;
  return `Partial CDS: the 5' end was clipped (${String(
    flag.lostLeadingBases,
  )} bases lost); ${phase}, so this is not a full-length translation.`;
}

/** Append the partial/CDS qualifiers, rewriting `codon_start` when it moved. */
function partialQualifiers(
  feature: Feature,
  cdsPhase: GibsonCdsPhaseFlag | null,
): Feature["qualifiers"] {
  const base = [...feature.qualifiers, { key: "note", value: PARTIAL_NOTE }];
  if (cdsPhase === null) return base;
  const withoutCodon = base.filter((qualifier) => qualifier.key !== "codon_start");
  const codon =
    cdsPhase.lostLeadingBases === 0
      ? base.filter((qualifier) => qualifier.key === "codon_start")
      : [{ key: "codon_start", value: String(cdsPhase.survivingCodonStart) }];
  return [...withoutCodon, ...codon, { key: "note", value: cdsNote(cdsPhase) }];
}

function productStrand(window: GibsonFeatureWindow, feature: Feature): Feature["strand"] {
  if (!window.reversed) return feature.strand;
  return feature.strand === "forward" ? "reverse" : "forward";
}

/** Map one inside feature; a refusal is returned rather than thrown. */
function placeInsideFeature(
  window: GibsonFeatureWindow,
  feature: Feature,
  location: Feature["location"],
  productLength: number,
  topology: "linear" | "circular",
  ids: Set<string>,
  partial: boolean,
  cdsPhase: GibsonCdsPhaseFlag | null,
): PlacedFeature {
  const id = productFeatureId(window, feature);
  if (ids.has(id)) {
    return {
      refusal: refusal(
        "assembly.gibson.feature-id",
        `Two source features share the product id ${JSON.stringify(id)} (${JSON.stringify(
          feature.name,
        )}); the product cannot keep both, so it is refused by name`,
      ),
    };
  }
  ids.add(id);
  const mappedFeature: Feature = {
    ...feature,
    id,
    location,
    strand: productStrand(window, feature),
    qualifiers: partial ? partialQualifiers(feature, cdsPhase) : feature.qualifiers,
  };
  const first = featureIssues(mappedFeature, productLength, topology, `features[${id}]`).find(
    (issue) => issue.severity === "error",
  );
  if (first !== undefined) {
    return {
      refusal: refusal(
        "assembly.gibson.feature-unrepresentable",
        `Feature ${JSON.stringify(feature.name)} cannot be represented on the product: ${first.message}`,
      ),
    };
  }
  return {
    feature: mappedFeature,
    identity: {
      occurrenceId: occurrenceKey(window),
      role: window.role,
      documentId: window.documentId,
      sourceFeatureId: feature.id,
      name: feature.name,
      productFeatureId: id,
    },
    cdsPhase,
  };
}

/** One window feature's map and the policy decision core made for it. */
interface MappedFeatureEntry {
  readonly feature: Feature;
  readonly map: FeatureMap;
  readonly decision: FeatureRemapDecision;
}

/** The product a remap is accumulating, plus the product ids already taken. */
interface RemapSink {
  readonly features: Feature[];
  readonly excluded: GibsonExcludedFeature[];
  readonly partial: GibsonPartialFeature[];
  readonly clipped: GibsonClippedFeatureWindow[];
  readonly identities: GibsonFeatureIdentity[];
  readonly cdsFlags: GibsonCdsPhaseFlag[];
  readonly ids: Set<string>;
}

/** Place one mapped feature, or return the refusal that ends the remap. */
function placeMappedFeature(
  window: GibsonFeatureWindow,
  entry: MappedFeatureEntry,
  productLength: number,
  topology: "linear" | "circular",
  sink: RemapSink,
): GibsonRefusal | null {
  if (entry.map.unrepresentable) {
    return unrepresentableRefusal(window, entry.feature, productLength);
  }
  if (entry.decision.kind === "refuse") {
    return unrepresentableRefusal(window, entry.feature, productLength);
  }
  if (!entry.map.inside || entry.decision.kind === "drop") {
    sink.excluded.push(excludedEntry(window, entry.feature));
    return null;
  }
  const cdsPhase = cdsPhaseFlag(window, entry.feature, entry.map);
  const placed = placeInsideFeature(
    window,
    entry.feature,
    entry.decision.location,
    productLength,
    topology,
    sink.ids,
    entry.map.partial,
    cdsPhase,
  );
  if ("refusal" in placed) return placed.refusal;
  sink.features.push(placed.feature);
  sink.identities.push(placed.identity);
  if (entry.map.partial) {
    const reason: GibsonPartialReason = entry.map.clipped
      ? "crosses-junction"
      : "segment-outside-window";
    sink.partial.push(partialEntry(window, entry.feature, reason));
    sink.clipped.push(
      clippedEntry(window, entry.feature, entry.decision.location, reason, placed.cdsPhase),
    );
    if (placed.cdsPhase !== null) sink.cdsFlags.push(placed.cdsPhase);
  }
  return null;
}

/** Remap one window into the sink, or return the refusal that ends the remap. */
function remapWindow(
  window: GibsonFeatureWindow,
  productLength: number,
  topology: "linear" | "circular",
  sink: RemapSink,
): GibsonRefusal | null {
  const mapped = window.features.map((feature): MappedFeatureEntry => {
    const map = mapFeature(window, feature, topology);
    return { feature, map, decision: featureDecision(window, feature, map) };
  });
  for (const entry of mapped) {
    const refusal = placeMappedFeature(window, entry, productLength, topology, sink);
    if (refusal !== null) return refusal;
  }
  return null;
}

/** The geometry for one window kind. */
function mapFeature(
  window: GibsonFeatureWindow,
  feature: Feature,
  topology: "linear" | "circular",
): FeatureMap {
  switch (window.kind) {
    case "rotated":
      return mapRotated(window, feature, topology);
    case "window":
      return mapSlice(window, feature, topology);
    case "mapped":
      return mapMapped(window, feature, topology);
  }
}

/**
 * Remap the source annotations onto a Gibson product.
 *
 * Every planned part contributes one window, in product order: a rotated arc
 * for a whole-circle part, a slice for a contiguous kept source region, or an
 * arc list when the kept region wraps a source origin or follows a PCR part's
 * synthetic tails. A feature that crosses a window edge keeps its surviving
 * bases at the clipped location, gains a partial `note` qualifier, and is
 * listed in `partial` with its part name. Only a feature with no surviving base
 * is excluded. Product ids embed the part occurrence, so a repeated source
 * yields distinct identities; the same id twice on one occurrence still
 * refuses. A location the product cannot express refuses by name.
 */
export function remapGibsonFeatures(
  windows: readonly GibsonFeatureWindow[],
  productLength: number,
  topology: "linear" | "circular",
): GibsonFeatureRemap {
  const sink: RemapSink = {
    features: [],
    excluded: [],
    partial: [],
    clipped: [],
    identities: [],
    cdsFlags: [],
    ids: new Set<string>(),
  };
  for (const window of windows) {
    const reversedRefusal = reversedWindowRefusal(window);
    if (reversedRefusal !== null) return reversedRefusal;
    const refusal = remapWindow(window, productLength, topology, sink);
    if (refusal !== null) return refusal;
  }
  return {
    ok: true,
    features: sink.features,
    excluded: sink.excluded,
    partial: sink.partial,
    clipped: sink.clipped,
    identities: sink.identities,
    cdsFlags: sink.cdsFlags,
  };
}
