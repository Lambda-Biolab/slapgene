/**
 * Explicit format-to-core coordinate conversion.
 *
 * Core is 0-based half-open. SnapGene and GenBank store 1-based inclusive
 * ranges (GenBank via the parser, which exposes 0-based inclusive). Every
 * conversion here is named and tested; nothing mixes the two implicitly.
 */
import {
  splitCircularRange,
  type Diagnostic,
  type FeatureLocation,
  type FeatureSegment,
  type Strand,
  type Topology,
} from "@slapgene/core";

import { diagnostic } from "./diagnostics.js";

const COMPLEMENT: Readonly<Record<string, string>> = Object.freeze({
  A: "T",
  C: "G",
  G: "C",
  T: "A",
  R: "Y",
  Y: "R",
  S: "S",
  W: "W",
  K: "M",
  M: "K",
  B: "V",
  V: "B",
  D: "H",
  H: "D",
  N: "N",
  U: "A",
});

/** Reverse complement an uppercase IUPAC DNA string. */
export function reverseComplement(sequence: string): string {
  let reversed = "";
  for (let index = sequence.length - 1; index >= 0; index -= 1) {
    const base = sequence.charAt(index);
    const complement = COMPLEMENT[base];
    if (complement === undefined) {
      throw new RangeError(`Cannot complement non-IUPAC base ${JSON.stringify(base)}`);
    }
    reversed += complement;
  }
  return reversed;
}

/** One on-disk range already translated to 0-based half-open bounds. */
interface RangeSegments {
  readonly start: number;
  /** Exclusive end; may be <= start, which means the range wraps the origin. */
  readonly end: number;
  readonly wrapOnLinearCode: string;
  readonly wrapOnLinearMessage: string;
  readonly invalidCode: string;
}

/**
 * Turn an inclusive on-disk range into physical segments. A range whose end is
 * not after its start is only representable on a circular molecule.
 */
function resolveRangeSegments(
  range: RangeSegments,
  moleculeLength: number,
  topology: Topology,
  path: string,
  diagnostics: Diagnostic[],
): FeatureSegment[] {
  if (range.start < range.end) {
    return [{ start: range.start, end: range.end }];
  }
  if (topology !== "circular") {
    diagnostics.push(diagnostic(range.wrapOnLinearCode, path, range.wrapOnLinearMessage));
    return [];
  }
  try {
    return splitCircularRange(range.start, range.end, moleculeLength).segments.map((segment) => ({
      start: segment.start,
      end: segment.end,
    }));
  } catch (error) {
    diagnostics.push(
      diagnostic(range.invalidCode, path, error instanceof Error ? error.message : String(error)),
    );
    return [];
  }
}

/**
 * Convert a 1-based inclusive on-disk range to one or two 0-based half-open
 * physical segments. A range whose end is not after its start wraps the origin;
 * it is only representable on a circular molecule.
 */
export function fromInclusiveRange(
  startInclusive: number,
  endInclusive: number,
  moleculeLength: number,
  topology: Topology,
  path: string,
  codePrefix = "codec.coordinates",
): { segments: FeatureSegment[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  if (
    !Number.isSafeInteger(startInclusive) ||
    !Number.isSafeInteger(endInclusive) ||
    startInclusive < 1 ||
    endInclusive < 1
  ) {
    diagnostics.push(
      diagnostic(
        `${codePrefix}.range-invalid`,
        path,
        `Range ${String(startInclusive)}-${String(endInclusive)} is not a positive 1-based inclusive range`,
      ),
    );
    return { segments: [], diagnostics };
  }
  if (endInclusive > moleculeLength) {
    diagnostics.push(
      diagnostic(
        `${codePrefix}.range-out-of-bounds`,
        path,
        `Range end ${String(endInclusive)} exceeds molecule length ${String(moleculeLength)}`,
      ),
    );
    return { segments: [], diagnostics };
  }
  const segments = resolveRangeSegments(
    {
      start: startInclusive - 1,
      end: endInclusive,
      wrapOnLinearCode: `${codePrefix}.wrap-on-linear`,
      wrapOnLinearMessage: `Range ${String(startInclusive)}-${String(endInclusive)} wraps the origin but the molecule is linear`,
      invalidCode: `${codePrefix}.range-invalid`,
    },
    moleculeLength,
    topology,
    path,
    diagnostics,
  );
  return { segments, diagnostics };
}

/**
 * Convert a SnapGene primer binding-site range to 0-based half-open segments.
 *
 * Primer `BindingSite location` fields are **0-based inclusive**, unlike
 * feature `Segment range` fields which are 1-based inclusive. BioPython's
 * `SnapGeneIO` documents and applies the extra one-base shift for primers only.
 * A start after the end wraps the origin on a circular molecule.
 */
export function fromPrimerBindingRange(
  startInclusive: number,
  endInclusive: number,
  moleculeLength: number,
  topology: Topology,
  path: string,
): { segments: FeatureSegment[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  if (
    !Number.isSafeInteger(startInclusive) ||
    !Number.isSafeInteger(endInclusive) ||
    startInclusive < 0 ||
    endInclusive < 0
  ) {
    diagnostics.push(
      diagnostic(
        "codec.dna.primer-range-invalid",
        path,
        `Primer binding range ${String(startInclusive)}-${String(endInclusive)} is not a non-negative 0-based inclusive range`,
      ),
    );
    return { segments: [], diagnostics };
  }
  if (startInclusive >= moleculeLength || endInclusive >= moleculeLength) {
    diagnostics.push(
      diagnostic(
        "codec.dna.primer-range-out-of-bounds",
        path,
        `Primer binding range ${String(startInclusive)}-${String(endInclusive)} exceeds molecule length ${String(moleculeLength)}`,
      ),
    );
    return { segments: [], diagnostics };
  }
  const segments = resolveRangeSegments(
    {
      start: startInclusive,
      end: endInclusive + 1,
      wrapOnLinearCode: "codec.dna.primer-wrap-on-linear",
      wrapOnLinearMessage: `Primer binding range ${String(startInclusive)}-${String(endInclusive)} wraps the origin but the molecule is linear`,
      invalidCode: "codec.dna.primer-range-invalid",
    },
    moleculeLength,
    topology,
    path,
    diagnostics,
  );
  return { segments, diagnostics };
}

/** Convert a 0-based half-open segment to a 1-based inclusive on-disk range. */
export function toInclusiveRange(segment: FeatureSegment): {
  readonly start: number;
  readonly end: number;
} {
  return { start: segment.start + 1, end: segment.end };
}

/** Push one diagnostic per way a segment can be unusable. */
function pushSegmentIssues(
  segments: readonly FeatureSegment[],
  moleculeLength: number,
  path: string,
  diagnostics: Diagnostic[],
): void {
  for (const [index, segment] of segments.entries()) {
    const segmentPath = `${path}.segments[${String(index)}]`;
    if (segment.start < 0) {
      diagnostics.push(
        diagnostic(
          "codec.coordinates.negative-start",
          segmentPath,
          `Segment start ${String(segment.start)} is negative`,
        ),
      );
    }
    if (segment.end <= segment.start) {
      diagnostics.push(
        diagnostic(
          "codec.coordinates.empty-segment",
          segmentPath,
          `Segment [${String(segment.start)}, ${String(segment.end)}) is empty`,
        ),
      );
    }
    if (segment.end > moleculeLength) {
      diagnostics.push(
        diagnostic(
          "codec.coordinates.segment-out-of-bounds",
          segmentPath,
          `Segment end ${String(segment.end)} exceeds molecule length ${String(moleculeLength)}`,
        ),
      );
    }
  }
}

/**
 * True for the two-segment shape that crosses the origin.
 *
 * A wrap is one arm ending at the molecule length and one arm starting at 0.
 * The stored order is the feature's biological order, and on a circular
 * molecule both orders denote the same span: a forward high-first wrap and a
 * reverse low-first wrap store the same two arms in opposite orders. The
 * length-arm-first order is recognized on any topology so a linear molecule
 * still reports `wrap-on-linear`; the symmetric order is only a wrap on a
 * circular molecule, where a join of the same ranges has no other meaning. On a
 * linear molecule that order stays a plain joined location.
 */
function isOriginWrap(
  segments: readonly FeatureSegment[],
  moleculeLength: number,
  topology: Topology,
): segments is readonly [FeatureSegment, FeatureSegment] {
  if (segments.length !== 2) return false;
  const first = segments[0];
  const second = segments[1];
  if (first === undefined || second === undefined) return false;
  const lengthFirst = first.end === moleculeLength && second.start === 0;
  if (lengthFirst) return true;
  return topology === "circular" && first.start === 0 && second.end === moleculeLength;
}

/**
 * Build a core location from ordered, 0-based half-open segments.
 *
 * `segments` must already be in biological transcription order for the strand.
 * A circular wrap keeps that stored order; both arm orders are valid, and the
 * length arm is not required to come first.
 */
export function classifyLocation(
  segments: readonly FeatureSegment[],
  topology: Topology,
  moleculeLength: number,
  path: string,
): { location: FeatureLocation | null; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  if (segments.length === 0) {
    diagnostics.push(
      diagnostic("codec.coordinates.no-segments", path, "A feature has no usable segments"),
    );
    return { location: null, diagnostics };
  }
  pushSegmentIssues(segments, moleculeLength, path, diagnostics);
  if (diagnostics.length > 0) {
    return { location: null, diagnostics };
  }
  if (isOriginWrap(segments, moleculeLength, topology)) {
    if (topology !== "circular") {
      diagnostics.push(
        diagnostic(
          "codec.coordinates.wrap-on-linear",
          path,
          "A two-segment origin wrap requires circular topology",
        ),
      );
      return { location: null, diagnostics };
    }
    return { location: { kind: "circular-wrap", segments: [...segments] }, diagnostics };
  }
  if (segments.length === 1) {
    return { location: { kind: "single", segments: [...segments] }, diagnostics };
  }
  return { location: { kind: "joined", segments: [...segments] }, diagnostics };
}

/** Reverse segment order for a reverse-strand feature (biological order). */
export function orderSegmentsForStrand(
  segments: readonly FeatureSegment[],
  strand: Strand,
): FeatureSegment[] {
  const ordered = [...segments];
  if (strand === "reverse" && ordered.length > 1) {
    ordered.reverse();
  }
  return ordered;
}

/** On-disk order for a reverse-strand feature (file order is ascending source order). */
export function diskOrderForStrand(
  segments: readonly FeatureSegment[],
  strand: Strand,
): FeatureSegment[] {
  return orderSegmentsForStrand(segments, strand);
}
