/**
 * `pcr-amplification`, `pcr-overlap-extension` and `pcr-inverse` contracts.
 *
 * The three share `PcrParameters` and publish the same `PcrOutput`, so they
 * travel together. `pcr-primer-design` is its own operation and stays in
 * `operations.ts`. `PcrPolymeraseEnds` names the shared cohesive end from
 * `primitives`, not a digest type, so this module reads nothing out of the
 * digest contract.
 */
import type { JsonValue } from "@slapgene/core";

import { SCIENCE_CONTRACT_VERSION, type ScienceOperationSpec } from "../contract.js";
import {
  hasExactKeys,
  hasOnlyKeys,
  isArrayOf,
  isBoolean,
  isInteger,
  isJsonObject,
  isNonEmptyString,
  isString,
  readKey,
} from "../guards.js";
import { dnaEnd, exact, INPUT_SCHEMA, INTEGER_COORDINATE, type DnaEnd } from "./primitives.js";

export type PcrParameters = {
  readonly forwardPrimer: string;
  readonly reversePrimer: string;
  readonly circular: boolean;
};
/**
 * One primer's annealing as the handler resolved it. The 3' end of the primer
 * must anneal exactly; the 5' `tailLength` bases that do not are carried into
 * the product unchanged (the reverse primer's tail as its reverse complement).
 * `bindingStart`/`bindingEnd` are the 0-based half-open span of the annealed
 * footprint on the template top strand. On a circular template
 * `bindingEnd < bindingStart` means the footprint crosses the origin, and both
 * bounds stay in `[0, size]`, matching `PrimerBindingSite`.
 */
export type PcrPrimerAnnealing = {
  readonly primerLength: number;
  readonly annealedLength: number;
  readonly tailLength: number;
  readonly bindingStart: number;
  readonly bindingEnd: number;
};
export type PcrAnnealing = {
  readonly forward: PcrPrimerAnnealing;
  readonly reverse: PcrPrimerAnnealing;
};
/**
 * The end change one polymerase makes to a product. Both ends are read 5' to 3'
 * on the protruding strand, so Taq's non-templated 3' A is `{kind: "3'",
 * sequence: "A"}` at each end and a proofreading polymerase leaves them blunt.
 */
export type PcrPolymeraseEnds = {
  readonly id: string;
  readonly name: string;
  readonly left: DnaEnd;
  readonly right: DnaEnd;
};
/**
 * `annealing` is present only when at least one primer carries a 5' tail, so a
 * pair that anneals over its whole length keeps the minimal `{product, length}`
 * answer the corpus records. `polymerase` is present only when the request
 * chooses one.
 */
export type PcrOutput = {
  readonly product: string;
  readonly length: number;
  readonly annealing?: PcrAnnealing;
  readonly polymerase?: PcrPolymeraseEnds;
};
/** `pcr-amplification` adds an optional polymerase to the shared pair fields. */
export type PcrAmplificationParameters = PcrParameters & {
  readonly polymerase?: string;
};
export type OverlapExtensionParameters = { readonly fragments: readonly PcrParameters[] };
export type InversePcrParameters = {
  readonly forwardPrimer: string;
  readonly reversePrimer: string;
};

function pcrParameters(value: JsonValue): value is PcrParameters {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["forwardPrimer", "reversePrimer", "circular"])
  ) {
    return false;
  }
  return (
    isNonEmptyString(readKey(value, "forwardPrimer")) &&
    isNonEmptyString(readKey(value, "reversePrimer")) &&
    isBoolean(readKey(value, "circular"))
  );
}

function pcrAmplificationParameters(value: JsonValue): value is PcrAmplificationParameters {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(value, ["forwardPrimer", "reversePrimer", "circular"], ["polymerase"])
  ) {
    return false;
  }
  const polymerase = readKey(value, "polymerase");
  return (
    isNonEmptyString(readKey(value, "forwardPrimer")) &&
    isNonEmptyString(readKey(value, "reversePrimer")) &&
    isBoolean(readKey(value, "circular")) &&
    (polymerase === undefined || isNonEmptyString(polymerase))
  );
}

function pcrPrimerAnnealing(value: JsonValue): value is PcrPrimerAnnealing {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, [
      "primerLength",
      "annealedLength",
      "tailLength",
      "bindingStart",
      "bindingEnd",
    ])
  ) {
    return false;
  }
  return (
    isInteger(readKey(value, "primerLength")) &&
    isInteger(readKey(value, "annealedLength")) &&
    isInteger(readKey(value, "tailLength")) &&
    isInteger(readKey(value, "bindingStart")) &&
    isInteger(readKey(value, "bindingEnd"))
  );
}

function pcrAnnealing(value: JsonValue): value is PcrAnnealing {
  if (!isJsonObject(value) || !hasExactKeys(value, ["forward", "reverse"])) {
    return false;
  }
  const forward = readKey(value, "forward");
  const reverse = readKey(value, "reverse");
  return (
    forward !== undefined &&
    reverse !== undefined &&
    pcrPrimerAnnealing(forward) &&
    pcrPrimerAnnealing(reverse)
  );
}

function pcrPolymeraseEnds(value: JsonValue): value is PcrPolymeraseEnds {
  if (!isJsonObject(value) || !hasExactKeys(value, ["id", "name", "left", "right"])) {
    return false;
  }
  const left = readKey(value, "left");
  const right = readKey(value, "right");
  return (
    isNonEmptyString(readKey(value, "id")) &&
    isNonEmptyString(readKey(value, "name")) &&
    left !== undefined &&
    right !== undefined &&
    dnaEnd(left) &&
    dnaEnd(right)
  );
}

/**
 * The PCR product answer. `annealing` and `polymerase` are optional and present
 * only when the request reaches beyond the minimal pair/length contract.
 */
function pcrOutput(value: JsonValue): value is PcrOutput {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(value, ["product", "length"], ["annealing", "polymerase"])
  ) {
    return false;
  }
  if (!isString(readKey(value, "product")) || !isInteger(readKey(value, "length"))) {
    return false;
  }
  const annealing = readKey(value, "annealing");
  const polymerase = readKey(value, "polymerase");
  return (
    (annealing === undefined || pcrAnnealing(annealing)) &&
    (polymerase === undefined || pcrPolymeraseEnds(polymerase))
  );
}

function overlapExtensionParameters(value: JsonValue): value is OverlapExtensionParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["fragments"])) {
    return false;
  }
  const fragments = readKey(value, "fragments");
  return fragments !== undefined && isArrayOf(fragments, pcrParameters) && fragments.length > 0;
}

function inversePcrParameters(value: JsonValue): value is InversePcrParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["forwardPrimer", "reversePrimer"])) {
    return false;
  }
  return (
    isNonEmptyString(readKey(value, "forwardPrimer")) &&
    isNonEmptyString(readKey(value, "reversePrimer"))
  );
}

export const pcrAmplificationSpec: ScienceOperationSpec<PcrAmplificationParameters, PcrOutput> = {
  operation: "pcr-amplification",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-pcr-product-v1",
  outputKind: "pcr-product",
  description:
    "PCR product of a primer pair on a linear or circular template input, with an exact 3' annealing footprint and an optional polymerase end change",
  tolerances: [exact("$.length", INTEGER_COORDINATE)],
  validateParameters: pcrAmplificationParameters,
  validateExpected: pcrOutput,
};

export const pcrOverlapExtensionSpec: ScienceOperationSpec<OverlapExtensionParameters, PcrOutput> =
  {
    operation: "pcr-overlap-extension",
    version: SCIENCE_CONTRACT_VERSION,
    inputSchema: INPUT_SCHEMA,
    outputSchema: "science-pcr-product-v1",
    outputKind: "pcr-product",
    description: "Overlap-extension fusion of per-fragment PCR products by exact terminal overlap",
    tolerances: [exact("$.length", INTEGER_COORDINATE)],
    validateParameters: overlapExtensionParameters,
    validateExpected: pcrOutput,
  };

export const pcrInverseSpec: ScienceOperationSpec<InversePcrParameters, PcrOutput> = {
  operation: "pcr-inverse",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-pcr-product-v1",
  outputKind: "pcr-product",
  description: "Inverse PCR on a circular template, with outward-facing primers across the origin",
  tolerances: [exact("$.length", INTEGER_COORDINATE)],
  validateParameters: inversePcrParameters,
  validateExpected: pcrOutput,
};
