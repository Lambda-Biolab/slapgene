/**
 * `oligo-hairpin`, `oligo-homodimer` and `oligo-heterodimer` contracts.
 *
 * The tolerances state the measured divergence from the primer3 oracle. The
 * validation suite compares them by value, so they are contract text, not a
 * tuning knob, and each guard below is reachable only through its spec.
 */
import type { JsonValue } from "@slapgene/core";

import {
  SCIENCE_CONTRACT_VERSION,
  type ScienceOperationSpec,
  type ToleranceSpec,
} from "../contract.js";
import { hasExactKeys, isBoolean, isFiniteNumber, isJsonObject, readKey } from "../guards.js";
import type { EmptyParameters } from "./primitives.js";
import { emptyParameters, INPUT_SCHEMA } from "./primitives.js";

/**
 * Most stable oligo secondary structure, in the legacy `Structure` shape.
 *
 * `structureFound: false` means the model found no contiguous Watson-Crick stem
 * of three or more pairs; `dgKcal` and `tmCelsius` are then `null` rather than
 * the legacy `0.0` sentinel. When a structure is found, `dgKcal` is kcal/mol at
 * 37 °C and 50 mM Na+. `tmCelsius` is the two-state melting temperature for the
 * dimer operations; `oligo-hairpin` always publishes `null` because its
 * clean-room hairpin Tm is not validated (measured divergence up to 12.5 °C).
 */
export type OligoStructureOutput = {
  readonly structureFound: boolean;
  readonly dgKcal: number | null;
  readonly tmCelsius: number | null;
};

function oligoHairpinOutput(value: JsonValue): value is OligoStructureOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["structureFound", "dgKcal", "tmCelsius"])) {
    return false;
  }
  const found = readKey(value, "structureFound");
  if (!isBoolean(found)) {
    return false;
  }
  const dgKcal = readKey(value, "dgKcal");
  const tmCelsius = readKey(value, "tmCelsius");
  if (found) {
    // The hairpin contract publishes dG only; a numeric Tm would be an
    // unvalidated prediction.
    return isFiniteNumber(dgKcal) && tmCelsius === null;
  }
  return dgKcal === null && tmCelsius === null;
}

function oligoDimerOutput(value: JsonValue): value is OligoStructureOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["structureFound", "dgKcal", "tmCelsius"])) {
    return false;
  }
  const found = readKey(value, "structureFound");
  if (!isBoolean(found)) {
    return false;
  }
  const dgKcal = readKey(value, "dgKcal");
  const tmCelsius = readKey(value, "tmCelsius");
  if (found) {
    return isFiniteNumber(dgKcal) && isFiniteNumber(tmCelsius);
  }
  return dgKcal === null && tmCelsius === null;
}

const OLIGO_SHARED_DG_JUSTIFICATION =
  "The clean-room model is published SantaLucia & Hicks (2004) stacking plus Table 4 loop " +
  "initiation, the 3-nt closing A-T penalty, the self-complementary symmetry correction and the " +
  "Eq 5 salt correction; it has no terminal-mismatch, tri/tetraloop-bonus, mismatch, bulge or " +
  "dangling-end parameter, so it is a documented approximation of the primer3 oracle rather than " +
  "primer3 parity. Per-case measurements are recorded with the science test suite.";

function oligoTolerance(
  path: string,
  value: number,
  unit: string,
  measured: string,
): ToleranceSpec {
  return {
    path,
    mode: "absolute",
    value,
    unit,
    justification: `${measured} ${OLIGO_SHARED_DG_JUSTIFICATION}`,
  };
}

const OLIGO_HAIRPIN_TOLERANCES: readonly ToleranceSpec[] = [
  oligoTolerance(
    "$.dgKcal",
    1.25,
    "kcal/mol",
    "Measured corpus maximum 1.144 kcal/mol and mean 0.717 (gc-rich-mixed-hairpin, where the oracle's terminal-mismatch and tetraloop terms dominate). The hairpin Tm is not published: the same model's internal Eq 11 Tm diverges from primer3 by up to 12.50 °C (mean 5.93) because the omitted terminal-mismatch enthalpy dominates, so only dG is a contract quantity.",
  ),
];

const OLIGO_DIMER_JUSTIFICATION =
  "Duplexes use the published Eq 1 duplex model (initiation, terminal A-T penalty, stacking, " +
  "symmetry) and Eq 5 salt correction over contiguous perfect Watson-Crick stems only; primer3 " +
  "additionally aligns mismatched base pairs and dangling ends, which can be more stable. " +
  "Structures outside that search space are named exceptions in the contract, not absorbed by " +
  "this bound.";

function dimerTolerance(
  path: string,
  value: number,
  unit: string,
  measured: string,
): ToleranceSpec {
  return {
    path,
    mode: "absolute",
    value,
    unit,
    justification: `${measured} ${OLIGO_DIMER_JUSTIFICATION}`,
  };
}

const OLIGO_HOMODIMER_TOLERANCES: readonly ToleranceSpec[] = [
  dimerTolerance(
    "$.dgKcal",
    0.6,
    "kcal/mol",
    "Measured corpus maximum 0.476 kcal/mol and mean 0.445 (palindromic-homodimer, the symmetry-correction case).",
  ),
  dimerTolerance(
    "$.tmCelsius",
    3.5,
    "°C",
    "Measured corpus maximum 3.30 °C and mean 2.24 (palindromic-homodimer).",
  ),
];

const OLIGO_HETERODIMER_TOLERANCES: readonly ToleranceSpec[] = [
  dimerTolerance(
    "$.dgKcal",
    1.25,
    "kcal/mol",
    "Measured corpus maximum 1.067 kcal/mol and mean 0.479 (gc-rich-duplex, a 20-pair alternating stem whose unified-table orientation is canonically chosen).",
  ),
  dimerTolerance(
    "$.tmCelsius",
    3.5,
    "°C",
    "Measured corpus maximum 3.30 °C and mean 1.76 (palindromic-both-strands).",
  ),
];

const OLIGO_OUTPUT_SCHEMA = "science-oligo-structure-v1";

export const oligoHairpinSpec: ScienceOperationSpec<EmptyParameters, OligoStructureOutput> = {
  operation: "oligo-hairpin",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: OLIGO_OUTPUT_SCHEMA,
  outputKind: "oligo-hairpin",
  description:
    "Most stable intramolecular DNA hairpin: ΔG in kcal/mol at 50 mM Na+ and 37 °C; the two-state Tm is withheld because the clean-room model does not validate it",
  tolerances: OLIGO_HAIRPIN_TOLERANCES,
  validateParameters: emptyParameters,
  validateExpected: oligoHairpinOutput,
};

export const oligoHomodimerSpec: ScienceOperationSpec<EmptyParameters, OligoStructureOutput> = {
  operation: "oligo-homodimer",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: OLIGO_OUTPUT_SCHEMA,
  outputKind: "oligo-homodimer",
  description:
    "Most stable DNA homodimer of an oligo with a second copy of itself: ΔG in kcal/mol and two-state Tm in °C",
  tolerances: OLIGO_HOMODIMER_TOLERANCES,
  validateParameters: emptyParameters,
  validateExpected: oligoDimerOutput,
};

export const oligoHeterodimerSpec: ScienceOperationSpec<EmptyParameters, OligoStructureOutput> = {
  operation: "oligo-heterodimer",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: OLIGO_OUTPUT_SCHEMA,
  outputKind: "oligo-heterodimer",
  description:
    "Most stable DNA heterodimer of two oligos in either order: ΔG in kcal/mol and two-state Tm in °C",
  tolerances: OLIGO_HETERODIMER_TOLERANCES,
  validateParameters: emptyParameters,
  validateExpected: oligoDimerOutput,
};
