/**
 * `gel-simulation` contract: band positions, topology and buffer.
 *
 * A band position is a ratio of base-10 logarithms of integer sizes, so its
 * tolerance is `1e-12` of relative migration rather than an exact value. The
 * buffer comparison is exact and case-sensitive, unlike the legacy catch-all.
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
  isFiniteNumber,
  isInteger,
  isJsonObject,
  isNonEmptyString,
  isString,
  readKey,
} from "../guards.js";
import { exact, INPUT_SCHEMA, INTEGER_COORDINATE } from "./primitives.js";

/** Only linear and supercoiled, the two topologies the legacy model labels. */
export type GelTopology = "linear" | "supercoiled";
/**
 * The two migration buffers the legacy model resolves. The comparison is exact
 * and case-sensitive, unlike the legacy `buffer.upper() == "TBE"` catch-all.
 */
export type GelBuffer = "TBE" | "TAE";
export type GelLadderParameter = { readonly name: string; readonly sizes: readonly number[] };
/**
 * Gel simulation is size-based, so the numeric payload lives in parameters. The
 * frozen envelope still requires one sequence input; it is a placeholder and is
 * never read. Values reach the handler unclamped so it can reject by name.
 */
export type GelSimulationParameters = {
  readonly fragmentSizes: readonly number[];
  readonly agarosePercent: number;
  readonly topology: string;
  /** `"TBE"` (default) or `"TAE"`, exact uppercase; omitted means TBE. */
  readonly buffer?: string;
  readonly ladder?: GelLadderParameter;
};
export type GelBand = {
  readonly size: number;
  readonly position: number;
  readonly topology: GelTopology;
};
export type GelLadderOutput = {
  readonly name: string;
  readonly bands: readonly GelBand[];
};
export type GelSimulationOutput = {
  readonly topology: GelTopology;
  /** Sample bands, in the requested fragment order. */
  readonly bands: readonly GelBand[];
  /** Ladder bands on the same scale, or null when no ladder was requested. */
  readonly ladder: GelLadderOutput | null;
};

function gelNumberList(value: JsonValue | undefined): value is readonly number[] {
  return Array.isArray(value) && value.every((entry) => isFiniteNumber(entry as JsonValue));
}

function gelLadderParameter(value: JsonValue): value is GelLadderParameter {
  if (!isJsonObject(value) || !hasExactKeys(value, ["name", "sizes"])) {
    return false;
  }
  return isNonEmptyString(readKey(value, "name")) && gelNumberList(readKey(value, "sizes"));
}

function gelSimulationParameters(value: JsonValue): value is GelSimulationParameters {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(value, ["fragmentSizes", "agarosePercent", "topology"], ["buffer", "ladder"])
  ) {
    return false;
  }
  const buffer = readKey(value, "buffer");
  const ladder = readKey(value, "ladder");
  return (
    gelNumberList(readKey(value, "fragmentSizes")) &&
    isFiniteNumber(readKey(value, "agarosePercent")) &&
    isString(readKey(value, "topology")) &&
    // An unknown buffer name is a named handler rejection, not a schema error.
    (buffer === undefined || isString(buffer)) &&
    (ladder === undefined || gelLadderParameter(ladder))
  );
}

function gelTopology(value: JsonValue | undefined): value is GelTopology {
  return value === "linear" || value === "supercoiled";
}

function gelBand(value: JsonValue): value is GelBand {
  if (!isJsonObject(value) || !hasExactKeys(value, ["size", "position", "topology"])) {
    return false;
  }
  const size = readKey(value, "size");
  const position = readKey(value, "position");
  return (
    isInteger(size) &&
    size > 0 &&
    isFiniteNumber(position) &&
    position >= 0 &&
    position <= 1 &&
    gelTopology(readKey(value, "topology"))
  );
}

function gelLadderOutput(value: JsonValue): value is GelLadderOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["name", "bands"])) {
    return false;
  }
  const bands = readKey(value, "bands");
  return (
    isNonEmptyString(readKey(value, "name")) && bands !== undefined && isArrayOf(bands, gelBand)
  );
}

function gelSimulationOutput(value: JsonValue): value is GelSimulationOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["topology", "bands", "ladder"])) {
    return false;
  }
  const bands = readKey(value, "bands");
  const ladder = readKey(value, "ladder");
  return (
    gelTopology(readKey(value, "topology")) &&
    bands !== undefined &&
    isArrayOf(bands, gelBand) &&
    (ladder === null || (ladder !== undefined && gelLadderOutput(ladder)))
  );
}

const GEL_POSITION_TOLERANCE_VALUE = 1e-12;

function gelPositionTolerance(quantity: string): ToleranceSpec {
  return {
    path: quantity,
    mode: "absolute",
    value: GEL_POSITION_TOLERANCE_VALUE,
    unit: "relative migration",
    justification:
      "A position is a ratio of base-10 logarithms of integer sizes multiplied by a piecewise-linear " +
      "agarose factor. The legacy Python math.log10 and the port's Math.log10 can differ only in the " +
      "last bits, so 1e-12 absorbs library rounding while staying far below any visible band shift.",
  };
}

export const gelSimulationSpec: ScienceOperationSpec<GelSimulationParameters, GelSimulationOutput> =
  {
    operation: "gel-simulation",
    version: SCIENCE_CONTRACT_VERSION,
    inputSchema: INPUT_SCHEMA,
    outputSchema: "science-gel-simulation-v1",
    outputKind: "gel-simulation",
    description:
      "Log-linear agarose-gel band positions for fragment sizes, with an optional ladder on the same scale and an optional TBE or TAE buffer",
    tolerances: [
      exact("$.bands[].size", INTEGER_COORDINATE),
      exact("$.ladder.bands[].size", INTEGER_COORDINATE),
      gelPositionTolerance("$.bands[].position"),
      gelPositionTolerance("$.ladder.bands[].position"),
    ],
    validateParameters: gelSimulationParameters,
    validateExpected: gelSimulationOutput,
  };
