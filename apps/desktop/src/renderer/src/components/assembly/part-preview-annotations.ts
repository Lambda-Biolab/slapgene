/**
 * Source annotations for one planned assembly part's preview.
 *
 * A fragment's preview used to draw its residues alone, so a PCR product with
 * its source CDS was a bare ruler. The planned part knows the source document
 * and the region it came from, so the preview can carry the features that
 * region covers: a PCR amplicon offsets the template by the forward primer's
 * 5' tail, a direct part starts at the source region, and a reverse-oriented
 * part mirrors both coordinates and strand.
 */
import type { Feature, FeatureLocation, FeatureSegment, MoleculeDocument } from "@slapgene/core";

import type { PlannedAmplicon, PlannedPart } from "../../assembly-wizard-model";

interface FragmentPreviewFeatureInput {
  readonly part: PlannedPart | null;
  readonly source: MoleculeDocument | null;
  /** The amplicon the part was built from, when it is a PCR product. */
  readonly amplicon: PlannedAmplicon | null;
  /** Bases before the template in the amplicon: the forward primer's tail. */
  readonly forwardTailLength: number;
}

/** The source features that survive on one planned fragment. */
export function fragmentPreviewFeatures({
  part,
  source,
  amplicon,
  forwardTailLength,
}: FragmentPreviewFeatureInput): readonly Feature[] {
  if (part === null || source === null || part.length === 0) return [];
  const span = fragmentSourceSpan(part, source, amplicon);
  if (span === null) return [];
  const offset = amplicon === null ? 0 : forwardTailLength;
  const features: Feature[] = [];
  for (const feature of source.features) {
    const mapped = mapFeatureOntoPart(feature, span, offset, part);
    if (mapped !== null) features.push(mapped);
  }
  return features;
}

interface SourceSpan {
  readonly start: number;
  readonly end: number;
}

function fragmentSourceSpan(
  part: PlannedPart,
  source: MoleculeDocument,
  amplicon: PlannedAmplicon | null,
): SourceSpan | null {
  if (amplicon !== null) {
    return amplicon.start < amplicon.end ? { start: amplicon.start, end: amplicon.end } : null;
  }
  const span = part.source?.span ?? null;
  if (span !== null && span.kind === "range" && span.start < span.end) {
    return { start: span.start, end: span.end };
  }
  // A whole molecule used directly keeps its own coordinates.
  if (part.length === source.residues.length) {
    return { start: 0, end: source.residues.length };
  }
  return null;
}

function placedSegment(
  segment: FeatureSegment,
  span: SourceSpan,
  offset: number,
  part: PlannedPart,
): FeatureSegment | null {
  const clipped = clipSegment(segment, span);
  if (clipped === null) return null;
  const start = clipped.start - span.start + offset;
  const end = clipped.end - span.start + offset;
  if (end <= 0 || start >= part.length) return null;
  const boundedStart = Math.max(0, start);
  const boundedEnd = Math.min(part.length, end);
  if (boundedEnd <= boundedStart) return null;
  return part.orientation === "+"
    ? { start: boundedStart, end: boundedEnd }
    : { start: part.length - boundedEnd, end: part.length - boundedStart };
}

function mapFeatureOntoPart(
  feature: Feature,
  span: SourceSpan,
  offset: number,
  part: PlannedPart,
): Feature | null {
  const segments: FeatureSegment[] = [];
  for (const segment of feature.location.segments) {
    const placed = placedSegment(segment, span, offset, part);
    if (placed !== null) segments.push(placed);
  }
  if (segments.length === 0) return null;
  const ordered =
    part.orientation === "+"
      ? segments.sort((left, right) => left.start - right.start)
      : segments.sort((left, right) => right.start - left.start);
  return {
    ...feature,
    strand: part.orientation === "+" ? feature.strand : flipStrand(feature.strand),
    location: mappedLocation(feature, ordered, part),
  };
}

/**
 * The mapped location, keeping a circular source's origin wrap when both arms
 * still meet the part's own origin. OVE draws a joined pair by its outer
 * envelope, so a wrap collapsed to joined would paint a spurious arc across
 * most of the circle; the wrap pair is what spans the origin correctly.
 */
function mappedLocation(
  feature: Feature,
  segments: readonly FeatureSegment[],
  part: PlannedPart,
): FeatureLocation {
  if (segments.length === 1) {
    return { kind: "single", segments: [segments[0] as FeatureSegment] };
  }
  if (
    feature.location.kind === "circular-wrap" &&
    part.topology === "circular" &&
    segments.length === 2 &&
    wrapsPartOrigin(segments, part.length)
  ) {
    return { kind: "circular-wrap", segments };
  }
  return { kind: "joined", segments };
}

/** True when one arm ends at the part length and the other starts at 0. */
function wrapsPartOrigin(segments: readonly FeatureSegment[], length: number): boolean {
  const lengthArm = segments.find((segment) => segment.start > 0 && segment.end === length);
  const originArm = segments.find(
    (segment) => segment.start === 0 && segment.end > 0 && segment.end < length,
  );
  return lengthArm !== undefined && originArm !== undefined;
}

function clipSegment(segment: FeatureSegment, span: SourceSpan): FeatureSegment | null {
  const start = Math.max(segment.start, span.start);
  const end = Math.min(segment.end, span.end);
  return end <= start ? null : { start, end };
}

function flipStrand(strand: Feature["strand"]): Feature["strand"] {
  return strand === "forward" ? "reverse" : "forward";
}
