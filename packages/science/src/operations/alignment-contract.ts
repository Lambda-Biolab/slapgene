/**
 * `pairwise-alignment` and `contig-overlap` contracts.
 *
 * A DP score is a sum of a few thousand match, mismatch and gap terms, so its
 * tolerance is `1e-9` score points; an identity is an integer ratio and gets
 * `1e-12`. Both are stated once here and reused by the two specs. Every guard
 * below is reachable only through one of them.
 */
import type { JsonValue } from "@slapgene/core";

import {
  SCIENCE_CONTRACT_VERSION,
  type ScienceOperationSpec,
  type ToleranceSpec,
} from "../contract.js";
import {
  hasExactKeys,
  isFiniteNumber,
  isInteger,
  isJsonObject,
  isString,
  readKey,
  type JsonObjectView,
} from "../guards.js";
import { exact, INPUT_SCHEMA, INTEGER_COORDINATE, isUnitInterval, keysAre } from "./primitives.js";

export type AlignmentMode = "global" | "local";
export type AlignmentScoring = {
  readonly match: number;
  readonly mismatch: number;
  readonly gapOpen: number;
  readonly gapExtend: number;
};
export type PairwiseAlignmentParameters = AlignmentScoring & {
  readonly mode: AlignmentMode;
};
export type PairwiseAlignmentOutput = {
  readonly target: string;
  readonly query: string;
  readonly score: number;
  readonly identity: number;
  readonly gaps: number;
};
export type ContigOverlapParameters = AlignmentScoring & {
  readonly minOverlap: number;
  readonly minIdentity: number;
};
export type ContigOverlapOrientation = "a-before-b" | "b-before-a";
export type ContigOverlapOutput = {
  readonly orientation: ContigOverlapOrientation;
  readonly aStart: number;
  readonly aEnd: number;
  readonly bStart: number;
  readonly bEnd: number;
  readonly overlapLength: number;
  readonly matches: number;
  readonly mismatches: number;
  readonly gaps: number;
  readonly identity: number;
  readonly score: number;
};

function alignmentMode(value: JsonValue | undefined): value is AlignmentMode {
  return value === "global" || value === "local";
}

function alignmentScoring(value: JsonObjectView): boolean {
  return (
    isFiniteNumber(readKey(value, "match")) &&
    isFiniteNumber(readKey(value, "mismatch")) &&
    isFiniteNumber(readKey(value, "gapOpen")) &&
    isFiniteNumber(readKey(value, "gapExtend"))
  );
}

function pairwiseAlignmentParameters(value: JsonValue): value is PairwiseAlignmentParameters {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["mode", "match", "mismatch", "gapOpen", "gapExtend"])
  ) {
    return false;
  }
  return alignmentMode(readKey(value, "mode")) && alignmentScoring(value);
}

function pairwiseAlignmentOutput(value: JsonValue): value is PairwiseAlignmentOutput {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["target", "query", "score", "identity", "gaps"])
  ) {
    return false;
  }
  const identity = readKey(value, "identity");
  return (
    isString(readKey(value, "target")) &&
    isString(readKey(value, "query")) &&
    isFiniteNumber(readKey(value, "score")) &&
    isFiniteNumber(identity) &&
    identity >= 0 &&
    identity <= 1 &&
    isInteger(readKey(value, "gaps"))
  );
}

function contigOverlapParameters(value: JsonValue): value is ContigOverlapParameters {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["minOverlap", "minIdentity", "match", "mismatch", "gapOpen", "gapExtend"])
  ) {
    return false;
  }
  const minOverlap = readKey(value, "minOverlap");
  const minIdentity = readKey(value, "minIdentity");
  return (
    isInteger(minOverlap) &&
    minOverlap >= 1 &&
    isFiniteNumber(minIdentity) &&
    minIdentity >= 0 &&
    minIdentity <= 1 &&
    alignmentScoring(value)
  );
}

function contigOverlapOrientation(value: JsonValue | undefined): value is ContigOverlapOrientation {
  return value === "a-before-b" || value === "b-before-a";
}

/** The integer geometry and statistics fields of one overlap. */
const CONTIG_OVERLAP_INTEGER_KEYS = [
  "aStart",
  "aEnd",
  "bStart",
  "bEnd",
  "overlapLength",
  "matches",
  "mismatches",
  "gaps",
] as const;

function contigOverlapOutput(value: JsonValue): value is ContigOverlapOutput {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, [
      "orientation",
      "aStart",
      "aEnd",
      "bStart",
      "bEnd",
      "overlapLength",
      "matches",
      "mismatches",
      "gaps",
      "identity",
      "score",
    ])
  ) {
    return false;
  }
  return (
    contigOverlapOrientation(readKey(value, "orientation")) &&
    keysAre(value, CONTIG_OVERLAP_INTEGER_KEYS, isInteger) &&
    isUnitInterval(readKey(value, "identity")) &&
    isFiniteNumber(readKey(value, "score"))
  );
}

const ALIGNMENT_SCORE_TOLERANCE: ToleranceSpec = {
  path: "$.score",
  mode: "absolute",
  value: 1e-9,
  unit: "score points",
  justification:
    "An affine-gap DP score is a sum of at most N match, mismatch and gap terms of magnitude " +
    "0.1-2. In IEEE-754 double (2^-53 ≈ 1.1e-16 relative) a different summation order over a " +
    "few thousand terms drifts by well under 1e-12; 1e-9 absorbs that without hiding a wrong " +
    "scoring model, mismatch count or gap penalty.",
};

const ALIGNMENT_IDENTITY_TOLERANCE: ToleranceSpec = {
  path: "$.identity",
  mode: "absolute",
  value: 1e-12,
  unit: "fraction",
  justification:
    "Identity is an integer match count divided by an integer gapped length. The two candidate " +
    "evaluation orders differ only in the last bits of the IEEE-754 quotient; 1e-12 is far " +
    "below one base in any Sanger read yet absorbs that rounding.",
};

export const pairwiseAlignmentSpec: ScienceOperationSpec<
  PairwiseAlignmentParameters,
  PairwiseAlignmentOutput
> = {
  operation: "pairwise-alignment",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-pairwise-alignment-v1",
  outputKind: "pairwise-alignment",
  description:
    "Global or local affine-gap pairwise alignment of two sequence inputs, with score and identity",
  tolerances: [
    ALIGNMENT_SCORE_TOLERANCE,
    ALIGNMENT_IDENTITY_TOLERANCE,
    exact("$.gaps", INTEGER_COORDINATE),
  ],
  validateParameters: pairwiseAlignmentParameters,
  validateExpected: pairwiseAlignmentOutput,
};

export const contigOverlapSpec: ScienceOperationSpec<ContigOverlapParameters, ContigOverlapOutput> =
  {
    operation: "contig-overlap",
    version: SCIENCE_CONTRACT_VERSION,
    inputSchema: INPUT_SCHEMA,
    outputSchema: "science-contig-overlap-v1",
    outputKind: "contig-overlap",
    description:
      "End-anchored overlap check for two reads, rejecting pairs below a minimum overlap or identity",
    tolerances: [
      exact("$.aStart", INTEGER_COORDINATE),
      exact("$.aEnd", INTEGER_COORDINATE),
      exact("$.bStart", INTEGER_COORDINATE),
      exact("$.bEnd", INTEGER_COORDINATE),
      exact("$.overlapLength", INTEGER_COORDINATE),
      exact("$.matches", INTEGER_COORDINATE),
      exact("$.mismatches", INTEGER_COORDINATE),
      exact("$.gaps", INTEGER_COORDINATE),
      ALIGNMENT_IDENTITY_TOLERANCE,
      ALIGNMENT_SCORE_TOLERANCE,
    ],
    validateParameters: contigOverlapParameters,
    validateExpected: contigOverlapOutput,
  };
