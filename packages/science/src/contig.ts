/**
 * Contig overlap check.
 *
 * Given two reads, find the best end-anchored overlap between a suffix of one
 * read and a prefix of the other, then accept or reject the pair against a
 * declared minimum overlap length and minimum identity. The function never
 * fabricates a contig: a pair that does not meet the declared thresholds is a
 * named rejection, and even an accepted pair returns only the overlap
 * assessment (span, matches, mismatches, gaps, identity, score), not a
 * consensus or assembled sequence.
 *
 * The legacy `opengene.services.contig_assembly` service is a CAP3 subprocess
 * wrapper and has no pure overlap primitive; this check is built on the legacy
 * alignment scoring model (`opengene.services.alignment`) that the trace and
 * alignment views already use.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import {
  AlignmentError,
  alignOverlap,
  summarizeAlignment,
  type OverlapAlignment,
} from "./alignment.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  ContigOverlapOutput,
  ContigOverlapParameters,
  ContigOverlapOrientation,
} from "./operations.js";

/** A named, contract-level contig rejection. */
export class ContigOverlapError extends Error {
  readonly code: string;
  readonly path: string;

  constructor(code: string, message: string, path = "$") {
    super(message);
    this.name = "ContigOverlapError";
    this.code = code;
    this.path = path;
  }
}

/** The two reads must be non-empty and long enough to hold the minimum overlap. */
function requireReadLengths(first: string, second: string, minOverlap: number): void {
  if (first.length === 0 || second.length === 0) {
    throw new ContigOverlapError(
      "science.contig.empty-read",
      "Contig overlap requires two non-empty reads",
      "$.inputs",
    );
  }
  const shorter = Math.min(first.length, second.length);
  if (shorter < minOverlap) {
    throw new ContigOverlapError(
      "science.contig.overlap-too-short",
      `The shorter read (${String(shorter)} bp) is below the ${String(minOverlap)} bp minimum overlap`,
      "$.parameters.minOverlap",
    );
  }
}

/** Both readings of the pair; an alignment refusal becomes the contig's own code. */
function alignBothOrientations(
  first: string,
  second: string,
  scoring: Omit<ContigOverlapParameters, "minOverlap" | "minIdentity">,
): { readonly forward: OverlapAlignment; readonly reverse: OverlapAlignment } {
  try {
    return {
      forward: alignOverlap(first, second, scoring),
      reverse: alignOverlap(second, first, scoring),
    };
  } catch (error: unknown) {
    if (error instanceof AlignmentError) {
      const code =
        error.code === "science.alignment.input-too-large"
          ? error.code
          : "science.contig.no-overlap";
      throw new ContigOverlapError(code, error.message, error.path);
    }
    throw error;
  }
}

interface OverlapEnds {
  readonly aStart: number;
  readonly aEnd: number;
  readonly bStart: number;
  readonly bEnd: number;
}

/** Which read is `a`: the forward reading keeps the argument order. */
function overlapEnds(useForward: boolean, chosen: OverlapAlignment): OverlapEnds {
  if (useForward) {
    return {
      aStart: chosen.targetStart,
      aEnd: chosen.targetEnd,
      bStart: chosen.queryStart,
      bEnd: chosen.queryEnd,
    };
  }
  return {
    aStart: chosen.queryStart,
    aEnd: chosen.queryEnd,
    bStart: chosen.targetStart,
    bEnd: chosen.targetEnd,
  };
}

/** The accepted overlap must still meet both declared thresholds. */
function requireOverlapQuality(
  overlapLength: number,
  summary: { readonly identity: number },
  parameters: ContigOverlapParameters,
): void {
  if (overlapLength < parameters.minOverlap) {
    throw new ContigOverlapError(
      "science.contig.overlap-too-short",
      `Best end-anchored overlap is ${String(overlapLength)} bp, below the ${String(parameters.minOverlap)} bp minimum`,
      "$.parameters.minOverlap",
    );
  }
  if (summary.identity < parameters.minIdentity) {
    throw new ContigOverlapError(
      "science.contig.overlap-identity-too-low",
      `Best end-anchored overlap identity ${summary.identity.toFixed(4)} is below the ${parameters.minIdentity.toFixed(4)} minimum`,
      "$.parameters.minIdentity",
    );
  }
}

/**
 * Reject a pair that cannot meet the declared overlap thresholds.
 *
 * `overlapLength` is the shorter of the two overlap spans, so an indel cannot
 * inflate it. Identity is identical columns over the gapped alignment length,
 * matching the legacy `AlignmentPair.identity` convention (gaps count against
 * identity).
 */
export function checkContigOverlap(
  first: string,
  second: string,
  parameters: ContigOverlapParameters,
): ContigOverlapOutput {
  requireReadLengths(first, second, parameters.minOverlap);

  const scoring = {
    match: parameters.match,
    mismatch: parameters.mismatch,
    gapOpen: parameters.gapOpen,
    gapExtend: parameters.gapExtend,
  };
  const { forward, reverse } = alignBothOrientations(first, second, scoring);

  const useForward = forward.score >= reverse.score;
  const chosen = useForward ? forward : reverse;
  const ends = overlapEnds(useForward, chosen);
  const overlapLength = Math.min(ends.aEnd - ends.aStart, ends.bEnd - ends.bStart);
  const summary = summarizeAlignment(chosen.target, chosen.query);
  requireOverlapQuality(overlapLength, summary, parameters);

  const orientation: ContigOverlapOrientation = useForward ? "a-before-b" : "b-before-a";
  return {
    orientation,
    ...ends,
    overlapLength,
    matches: summary.matches,
    mismatches: summary.mismatches,
    gaps: summary.gaps,
    identity: summary.identity,
    score: chosen.score,
  };
}

/** Value-only engine handler for `contig-overlap`. */
export function runContigOverlap(
  parameters: ContigOverlapParameters,
  inputs: readonly ScienceSequenceInput[],
): ContigOverlapOutput {
  if (inputs.length !== 2) {
    throw new ScienceHandlerRejection(
      "science.contig.read-count",
      `Contig overlap requires exactly two read inputs, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const first = inputs[0];
  const second = inputs[1];
  if (first === undefined || second === undefined) {
    throw new ScienceHandlerRejection(
      "science.contig.read-count",
      "Contig overlap requires exactly two read inputs",
      "$.inputs",
    );
  }
  if (first.molecule !== "dna" || second.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      "science.contig.unsupported-molecule",
      "Contig overlap is defined for DNA reads",
      "$.inputs",
    );
  }
  try {
    return checkContigOverlap(first.residues, second.residues, parameters);
  } catch (error: unknown) {
    if (error instanceof ContigOverlapError) {
      throw new ScienceHandlerRejection(error.code, error.message, error.path);
    }
    throw error;
  }
}
