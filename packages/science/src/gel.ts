/**
 * Agarose-gel migration model: fragment sizes to relative band positions.
 *
 * This is a value-only port of `opengene.services.gel.band_positions`:
 *
 * - a band's position is the log-linear fraction of its size within a shared
 *   `[min, max]` size range, inverted so a larger fragment stays nearer the well;
 * - the fraction is multiplied by the legacy agarose calibration and by the
 *   buffer factor (TBE 1.05, TAE 0.95, TBE when the parameter is omitted), then
 *   clamped to `[0, 1]`;
 * - `size_range` is the union of every band on the gel (fragments plus ladder),
 *   exactly what the legacy view's `_global_range` computes, so a sample band and
 *   a ladder band share one scale;
 * - when the range has no spread (`hi <= lo`) every band sits at 0.0, so a single
 *   fragment is drawn at the well rather than mid-gel.
 *
 * The legacy quirks are reproduced, not smoothed: the buffer factor is applied
 * before the clamp, the clamp pins the smallest full-range band at exactly 1.0,
 * and `topology` is a label that does not change migration (the legacy service
 * never models supercoiled mobility).
 *
 * One legacy behavior is deliberately narrowed: `band_positions` treats every
 * string whose uppercase form is not `TBE` as TAE (`TAE`, `TAE `, `MOPS`, even
 * an empty string). This port accepts exactly `TBE` and `TAE` and rejects any
 * other value by name (`science.gel.unknown-buffer`); the two known buffers have
 * the legacy numerics bit for bit.
 *
 * The frozen core envelope requires at least one sequence input. Gel simulation
 * is size-based, so the request carries one placeholder sequence and all
 * scientific data in `parameters`; the handler checks the count and never reads
 * the residues.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { ScienceHandlerRejection } from "./engine.js";
import type {
  GelBand,
  GelBuffer,
  GelLadderParameter,
  GelSimulationOutput,
  GelSimulationParameters,
  GelTopology,
} from "./operations.js";

/** Legacy agarose calibration domain (the legacy gel UI's 0.5-2.0 % choices). */
export const GEL_AGAROSE_MIN_PERCENT = 0.5;
export const GEL_AGAROSE_MAX_PERCENT = 2.0;
/** Legacy `band_positions` buffer factors: TBE migrates 1.05x, TAE 0.95x. */
export const GEL_TBE_BUFFER_MULTIPLIER = 1.05;
export const GEL_TAE_BUFFER_MULTIPLIER = 0.95;
/** The legacy `buffer: str = "TBE"` default, kept as the omitted-parameter value. */
export const GEL_DEFAULT_BUFFER: GelBuffer = "TBE";

const AGAROSE_POINTS: readonly (readonly [number, number])[] = [
  [0.5, 1.4],
  [1.0, 1.0],
  [1.5, 0.75],
  [2.0, 0.55],
];

function isGelTopology(value: string): value is GelTopology {
  return value === "linear" || value === "supercoiled";
}

/** Exact, case-sensitive buffer membership; the legacy code used `buffer.upper()`. */
export function isGelBuffer(value: string): value is GelBuffer {
  return value === "TBE" || value === "TAE";
}

/**
 * Legacy buffer correction, applied to the log-scaled fraction.
 *
 * Identical to the legacy `buf_mult = 1.05 if buffer.upper() == "TBE" else 0.95`
 * for the two buffers this contract accepts. The caller validates the name, so
 * no other input reaches here and the legacy TAE catch-all is not reproduced.
 */
export function gelBufferMultiplier(buffer: GelBuffer): number {
  return buffer === "TBE" ? GEL_TBE_BUFFER_MULTIPLIER : GEL_TAE_BUFFER_MULTIPLIER;
}

/**
 * Empirical mobility multiplier for agarose percentage.
 *
 * Identical to the legacy `_agarose_multiplier`: clamp at 1.4 below 0.5 %, at
 * 0.55 above 2.0 %, and piecewise-linear interpolation in between. Callers are
 * validated to `[0.5, 2.0]`, where the clamps only fire at the endpoints.
 */
export function agaroseMultiplier(percent: number): number {
  if (percent <= 0.5) {
    return 1.4;
  }
  if (percent >= 2.0) {
    return 0.55;
  }
  for (let index = 0; index < AGAROSE_POINTS.length - 1; index += 1) {
    const [x1, y1] = AGAROSE_POINTS[index] as readonly [number, number];
    const [x2, y2] = AGAROSE_POINTS[index + 1] as readonly [number, number];
    if (x1 <= percent && percent <= x2) {
      const t = (percent - x1) / (x2 - x1);
      return y1 + t * (y2 - y1);
    }
  }
  return 1.0;
}

/**
 * Relative position of one band, `0.0` at the well and `1.0` farthest.
 *
 * Mirrors the legacy `_migration` including the buffer factor and clamp. The
 * factor is applied to the fraction before the clamp, so at 0.8 % agarose a TAE
 * full-range band is `min(1.0 * 1.16 * 0.95, 1.0) = 1.0`, not `0.95`.
 */
export function gelMigrationPosition(
  size: number,
  minimum: number,
  maximum: number,
  agarosePercent: number,
  buffer: GelBuffer = GEL_DEFAULT_BUFFER,
): number {
  if (maximum <= minimum) {
    return 0.0;
  }
  const fraction =
    (Math.log10(maximum) - Math.log10(Math.max(size, 1))) /
    (Math.log10(maximum) - Math.log10(minimum));
  const scaled = fraction * agaroseMultiplier(agarosePercent) * gelBufferMultiplier(buffer);
  return Math.min(Math.max(scaled, 0.0), 1.0);
}

interface GelScale {
  readonly minimum: number;
  readonly maximum: number;
}

function gelScale(sizes: readonly number[]): GelScale | null {
  if (sizes.length === 0) {
    return null;
  }
  return { minimum: Math.min(...sizes), maximum: Math.max(...sizes) };
}

function positionFor(
  size: number,
  scale: GelScale | null,
  agarosePercent: number,
  topology: GelTopology,
  buffer: GelBuffer,
): GelBand {
  return {
    size,
    position:
      scale === null
        ? 0.0
        : gelMigrationPosition(size, scale.minimum, scale.maximum, agarosePercent, buffer),
    topology,
  };
}

function validateSizes(sizes: readonly number[], code: string, path: string, kind: string): void {
  sizes.forEach((size, index) => {
    if (!Number.isInteger(size) || size <= 0) {
      throw new ScienceHandlerRejection(
        code,
        `Gel ${kind} size ${String(size)} at index ${String(index)} is not a positive integer`,
        `${path}[${String(index)}]`,
      );
    }
  });
}

function validateLadder(ladder: GelLadderParameter): void {
  if (ladder.sizes.length === 0) {
    throw new ScienceHandlerRejection(
      "science.gel.empty-ladder",
      "A supplied ladder must contain at least one band size",
      "$.parameters.ladder.sizes",
    );
  }
  validateSizes(
    ladder.sizes,
    "science.gel.invalid-ladder-size",
    "$.parameters.ladder.sizes",
    "ladder",
  );
}

/**
 * Compute band positions for one lane and its optional ladder on one scale.
 *
 * Rejections are named and happen before any output is built: a size that is not
 * a positive integer, an empty ladder, an agarose percentage outside the legacy
 * calibration domain, a topology outside `linear`/`supercoiled`, or a buffer
 * other than the exact strings `TBE`/`TAE` (the legacy code mapped every
 * non-TBE string to TAE instead of refusing it).
 */
/** Every parameter rule, each with its own named rejection. */
function requireGelParameters(parameters: GelSimulationParameters): {
  readonly ladder: GelLadderParameter | undefined;
  readonly topology: GelTopology;
  readonly buffer: GelBuffer;
} {
  validateSizes(
    parameters.fragmentSizes,
    "science.gel.invalid-fragment-size",
    "$.parameters.fragmentSizes",
    "fragment",
  );
  const ladder = parameters.ladder;
  if (ladder !== undefined) {
    validateLadder(ladder);
  }
  if (
    !Number.isFinite(parameters.agarosePercent) ||
    parameters.agarosePercent < GEL_AGAROSE_MIN_PERCENT ||
    parameters.agarosePercent > GEL_AGAROSE_MAX_PERCENT
  ) {
    throw new ScienceHandlerRejection(
      "science.gel.agarose-out-of-range",
      `Agarose percentage ${String(parameters.agarosePercent)} is outside the supported ${String(GEL_AGAROSE_MIN_PERCENT)}-${String(GEL_AGAROSE_MAX_PERCENT)} range`,
      "$.parameters.agarosePercent",
    );
  }
  if (!isGelTopology(parameters.topology)) {
    throw new ScienceHandlerRejection(
      "science.gel.unknown-topology",
      `Gel topology ${JSON.stringify(parameters.topology)} is not one of linear or supercoiled`,
      "$.parameters.topology",
    );
  }
  const buffer = parameters.buffer ?? GEL_DEFAULT_BUFFER;
  if (!isGelBuffer(buffer)) {
    throw new ScienceHandlerRejection(
      "science.gel.unknown-buffer",
      `Gel buffer ${JSON.stringify(buffer)} is not one of TBE or TAE (exact uppercase)`,
      "$.parameters.buffer",
    );
  }
  return { ladder, topology: parameters.topology, buffer };
}

/** The ladder lane, always drawn on the default linear topology. */
function ladderLane(
  ladder: GelLadderParameter,
  scale: GelScale | null,
  parameters: GelSimulationParameters,
  buffer: GelBuffer,
): { readonly name: string; readonly bands: readonly GelBand[] } {
  // The legacy view renders the ladder lane with the default linear topology
  // regardless of the sample lane's declared topology.
  return {
    name: ladder.name,
    bands: ladder.sizes.map((size) =>
      positionFor(size, scale, parameters.agarosePercent, "linear", buffer),
    ),
  };
}

export function runGelSimulation(
  parameters: GelSimulationParameters,
  inputs: readonly ScienceSequenceInput[],
): GelSimulationOutput {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.gel.input-count",
      `Gel simulation expects exactly one placeholder sequence input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }

  const { ladder, topology, buffer } = requireGelParameters(parameters);
  const scale = gelScale([...parameters.fragmentSizes, ...(ladder?.sizes ?? [])]);
  const bands = parameters.fragmentSizes.map((size) =>
    positionFor(size, scale, parameters.agarosePercent, topology, buffer),
  );
  const ladderOutput = ladder === undefined ? null : ladderLane(ladder, scale, parameters, buffer);

  return { topology, bands, ladder: ladderOutput };
}
