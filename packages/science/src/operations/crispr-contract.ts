/**
 * `crispr-guide-finding` contract.
 *
 * Guide finding and off-target scanning share one optional-parameter shape, but
 * only this half lives here: `OffTargetHit` has no consumer anywhere, so moving
 * it would add a dead export, and importing it back from `operations.ts` would
 * close a type-only cycle through the aggregator. `optionalCrisprParameters` is
 * exported because the off-target guard still in `operations.ts` calls it.
 */
import type { JsonValue } from "@slapgene/core";

import {
  SCIENCE_CONTRACT_VERSION,
  type ScienceOperationSpec,
  type ToleranceSpec,
} from "../contract.js";
import {
  hasExactKeys,
  hasOnlyKeys,
  isArrayOf,
  isBoolean,
  isFiniteNumber,
  isInteger,
  isIntegerInRange,
  isJsonObject,
  isNonEmptyString,
  isString,
  readKey,
  type JsonObjectView,
} from "../guards.js";
import { exact, INPUT_SCHEMA, INTEGER_COORDINATE, isUnitInterval } from "./primitives.js";

/** Optional fields fall back to SpCas9 `NGG` and a 20-base guide. */
export type CrisprGuideParameters = {
  readonly pam?: string;
  readonly guideLength?: number;
};
export type CrisprEfficacy = {
  readonly gcScore: number;
  readonly polyTPenalty: number;
  readonly seedScore: number;
  readonly pamProximalScore: number;
  readonly selfComplementPenalty: number;
  readonly homopolymerPenalty: number;
  readonly total: number;
};
export type CrisprGuide = {
  readonly spacer: string;
  readonly pam: string;
  readonly pamStart: number;
  readonly spacerStart: number;
  readonly strand: "+" | "-";
  readonly gcContent: number;
  readonly polyT: boolean;
  readonly efficacy: CrisprEfficacy;
};
export type CrisprGuideOutput = {
  readonly pam: string;
  readonly guideLength: number;
  readonly guides: readonly CrisprGuide[];
};

export function optionalCrisprParameters(value: JsonObjectView): boolean {
  const pam = readKey(value, "pam");
  const guideLength = readKey(value, "guideLength");
  return (
    (pam === undefined || isNonEmptyString(pam)) &&
    (guideLength === undefined || isIntegerInRange(guideLength, 1, 100))
  );
}

function crisprGuideParameters(value: JsonValue): value is CrisprGuideParameters {
  return (
    isJsonObject(value) &&
    hasOnlyKeys(value, [], ["pam", "guideLength"]) &&
    optionalCrisprParameters(value)
  );
}

function crisprEfficacy(value: JsonValue): value is CrisprEfficacy {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, [
      "gcScore",
      "polyTPenalty",
      "seedScore",
      "pamProximalScore",
      "selfComplementPenalty",
      "homopolymerPenalty",
      "total",
    ])
  ) {
    return false;
  }
  return (
    isFiniteNumber(readKey(value, "gcScore")) &&
    isFiniteNumber(readKey(value, "polyTPenalty")) &&
    isFiniteNumber(readKey(value, "seedScore")) &&
    isFiniteNumber(readKey(value, "pamProximalScore")) &&
    isFiniteNumber(readKey(value, "selfComplementPenalty")) &&
    isFiniteNumber(readKey(value, "homopolymerPenalty")) &&
    isFiniteNumber(readKey(value, "total"))
  );
}

/** Spacer identity and strand: the guide's own fields, without its score block. */
function crisprGuideSpacerIs(value: JsonObjectView): boolean {
  const strand = readKey(value, "strand");
  return (
    isString(readKey(value, "spacer")) &&
    isNonEmptyString(readKey(value, "pam")) &&
    isInteger(readKey(value, "pamStart")) &&
    isInteger(readKey(value, "spacerStart")) &&
    (strand === "+" || strand === "-")
  );
}

function crisprGuide(value: JsonValue): value is CrisprGuide {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, [
      "spacer",
      "pam",
      "pamStart",
      "spacerStart",
      "strand",
      "gcContent",
      "polyT",
      "efficacy",
    ])
  ) {
    return false;
  }
  const efficacy = readKey(value, "efficacy");
  return (
    crisprGuideSpacerIs(value) &&
    isUnitInterval(readKey(value, "gcContent")) &&
    isBoolean(readKey(value, "polyT")) &&
    efficacy !== undefined &&
    crisprEfficacy(efficacy)
  );
}

function crisprGuideOutput(value: JsonValue): value is CrisprGuideOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["pam", "guideLength", "guides"])) {
    return false;
  }
  const guides = readKey(value, "guides");
  return (
    isNonEmptyString(readKey(value, "pam")) &&
    isInteger(readKey(value, "guideLength")) &&
    guides !== undefined &&
    isArrayOf(guides, crisprGuide)
  );
}

const CRISPR_GC_CONTENT_TOLERANCE: ToleranceSpec = {
  path: "$.guides[].gcContent",
  mode: "absolute",
  value: 1e-12,
  unit: "fraction",
  justification:
    "GC content is an integer G+C count divided by an integer guide length. A different evaluation " +
    "order can only perturb the last bits of the IEEE-754 quotient, and 1e-12 is far below one base " +
    "in any guide.",
};

const CRISPR_EFFICACY_TOLERANCE_VALUE = 1e-4;

function efficacyTolerance(quantity: string): ToleranceSpec {
  return {
    path: quantity,
    mode: "absolute",
    value: CRISPR_EFFICACY_TOLERANCE_VALUE,
    unit: "score points",
    justification:
      "The legacy on_target_score heuristic publishes four decimal places. The port computes the " +
      "same sums without rounding, so 1e-4 accepts the legacy's published precision without hiding a " +
      "different weight, penalty or clamp.",
  };
}

export const crisprGuideFindingSpec: ScienceOperationSpec<
  CrisprGuideParameters,
  CrisprGuideOutput
> = {
  operation: "crispr-guide-finding",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-crispr-guides-v1",
  outputKind: "crispr-guides",
  description:
    "CRISPR guide enumeration on both strands with configurable IUPAC PAM, GC content and efficacy breakdown",
  tolerances: [
    exact("$.guideLength", INTEGER_COORDINATE),
    exact("$.guides[].pamStart", INTEGER_COORDINATE),
    exact("$.guides[].spacerStart", INTEGER_COORDINATE),
    CRISPR_GC_CONTENT_TOLERANCE,
    efficacyTolerance("$.guides[].efficacy.gcScore"),
    efficacyTolerance("$.guides[].efficacy.polyTPenalty"),
    efficacyTolerance("$.guides[].efficacy.seedScore"),
    efficacyTolerance("$.guides[].efficacy.pamProximalScore"),
    efficacyTolerance("$.guides[].efficacy.selfComplementPenalty"),
    efficacyTolerance("$.guides[].efficacy.homopolymerPenalty"),
    efficacyTolerance("$.guides[].efficacy.total"),
  ],
  validateParameters: crisprGuideParameters,
  validateExpected: crisprGuideOutput,
};
