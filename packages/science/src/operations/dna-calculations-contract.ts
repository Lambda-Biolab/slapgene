/**
 * `dna-calculations` contract: length, base counts, mass and A260 conversions.
 *
 * Counts, and the quotients the legacy service and this port both evaluate on
 * identical integers, are compared exactly; only the molecular weight carries
 * an absolute tolerance, because residue masses are summed floating-point.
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
  isBoolean,
  isInteger,
  isJsonObject,
  readKey,
} from "../guards.js";
import {
  exact,
  INPUT_SCHEMA,
  INTEGER_COORDINATE,
  isNonNegativeInteger,
  isNonNegativeNumber,
  isUnitInterval,
  keysAre,
} from "./primitives.js";

/**
 * Parameters of the whole-molecule DNA Calculations operation.
 *
 * Both are optional because the legacy dialog resolves them before computing:
 * `doubleStranded` defaults to true and is ignored for RNA, which is always
 * single-stranded; `circular` defaults to the input topology when the input
 * carries one, otherwise false. An explicit value wins over the topology.
 */
export type DnaCalculationsParameters = {
  readonly doubleStranded?: boolean;
  readonly circular?: boolean;
};
/**
 * Canonical base counts plus `other`, the residues that are not canonical: an
 * IUPAC ambiguity code, or any residue outside the molecule's alphabet.
 *
 * Exactly one of `T` (DNA) or `U` (RNA) is present. The output is one value, so
 * the discriminator is the input molecule, not a second field.
 */
export type DnaCalculationsBaseCounts = {
  readonly A: number;
  readonly C: number;
  readonly G: number;
  readonly other: number;
  readonly T?: number;
  readonly U?: number;
};
/**
 * The legacy `NucleicAcidStats` value in contract casing.
 *
 * `molecularWeight` is 0 for a sequence whose weight Biopython's residue table
 * cannot evaluate (an ambiguity code), and the two mass conversions then report
 * the legacy zeros rather than a fabricated mass. `length`, `baseCounts`,
 * `gcFraction` and `ugPerMlPerA260` are still defined for such a sequence.
 */
export type DnaCalculationsOutput = {
  readonly length: number;
  readonly baseCounts: DnaCalculationsBaseCounts;
  readonly gcFraction: number;
  readonly molecularWeight: number;
  readonly pmolPerUg: number;
  readonly ugPerPmol: number;
  readonly ugPerMlPerA260: number;
};

function dnaCalculationsParameters(value: JsonValue): value is DnaCalculationsParameters {
  if (!isJsonObject(value) || !hasOnlyKeys(value, [], ["doubleStranded", "circular"])) {
    return false;
  }
  const doubleStranded = readKey(value, "doubleStranded");
  const circular = readKey(value, "circular");
  return (
    (doubleStranded === undefined || isBoolean(doubleStranded)) &&
    (circular === undefined || isBoolean(circular))
  );
}

function dnaCalculationsBaseCounts(value: JsonValue): value is DnaCalculationsBaseCounts {
  if (!isJsonObject(value) || !hasOnlyKeys(value, ["A", "C", "G", "other"], ["T", "U"])) {
    return false;
  }
  // Exactly one canonical pyrimidine: DNA publishes T, RNA publishes U.
  if (Object.hasOwn(value, "T") === Object.hasOwn(value, "U")) {
    return false;
  }
  return (
    value !== undefined &&
    ["A", "C", "G", "T", "U", "other"].every((key) => {
      const entry = readKey(value, key);
      return entry === undefined || (isInteger(entry) && entry >= 0);
    })
  );
}

/** The four non-negative mass/coefficient quantities in a DNA calculation block. */
const DNA_CALCULATION_MASS_KEYS = [
  "molecularWeight",
  "pmolPerUg",
  "ugPerPmol",
  "ugPerMlPerA260",
] as const;

function dnaCalculationsOutput(value: JsonValue): value is DnaCalculationsOutput {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, [
      "length",
      "baseCounts",
      "gcFraction",
      "molecularWeight",
      "pmolPerUg",
      "ugPerPmol",
      "ugPerMlPerA260",
    ])
  ) {
    return false;
  }
  const baseCounts = readKey(value, "baseCounts");
  return (
    isNonNegativeInteger(readKey(value, "length")) &&
    baseCounts !== undefined &&
    dnaCalculationsBaseCounts(baseCounts) &&
    isUnitInterval(readKey(value, "gcFraction")) &&
    keysAre(value, DNA_CALCULATION_MASS_KEYS, isNonNegativeNumber)
  );
}

const DNA_CALCULATIONS_COUNT =
  "Integer count. A one-base difference is a different molecule, so exact equality is required.";

const DNA_CALCULATIONS_TOLERANCES: readonly ToleranceSpec[] = [
  exact("$.length", INTEGER_COORDINATE),
  exact("$.baseCounts.A", DNA_CALCULATIONS_COUNT),
  exact("$.baseCounts.C", DNA_CALCULATIONS_COUNT),
  exact("$.baseCounts.G", DNA_CALCULATIONS_COUNT),
  exact("$.baseCounts.T", DNA_CALCULATIONS_COUNT),
  exact("$.baseCounts.U", DNA_CALCULATIONS_COUNT),
  exact("$.baseCounts.other", DNA_CALCULATIONS_COUNT),
  exact(
    "$.gcFraction",
    "GC fraction is an integer G plus C count divided by an integer length. The legacy service " +
      "and this port evaluate that one IEEE-754 division on identical integers, so a difference " +
      "is a different count, not a rounding order.",
  ),
  {
    path: "$.molecularWeight",
    mode: "absolute",
    value: 1e-6,
    unit: "Da",
    justification:
      "Residue masses are published 0.0001-Da constants and both implementations sum them with " +
      "Neumaier compensation, so the measured differential against Biopython 1.87 is exactly " +
      "0.0 Da over 288 probes across all six strand/topology variants. One ulp at the largest " +
      "probe (3000 bp double-stranded, about 1.9 MDa) is 2.3e-10 Da; 1e-6 Da is about 4300 ulp, " +
      "yet 1.8e7 times smaller than the 18.0153 Da circular correction and 3e8 times smaller than " +
      "the lightest residue, so it cannot hide a wrong end-group rule, strand count or residue " +
      "mass.",
  },
  exact(
    "$.pmolPerUg",
    "pmol/ug is 1e6 divided by the published molecular weight. With an identical weight the " +
      "quotient is the same IEEE-754 value; a difference is a different formula or mass.",
  ),
  exact(
    "$.ugPerPmol",
    "ug/pmol is the published molecular weight divided by 1e6; the division by a power of ten is " +
      "exact in IEEE-754, so a difference is a different mass.",
  ),
  exact(
    "$.ugPerMlPerA260",
    "The A260 unit is a published integer constant: 50 for double-stranded DNA, 33 for " +
      "single-stranded DNA and 40 for RNA. A tolerance would hide a wrong strandedness or molecule.",
  ),
];

export const dnaCalculationsSpec: ScienceOperationSpec<
  DnaCalculationsParameters,
  DnaCalculationsOutput
> = {
  operation: "dna-calculations",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-dna-calculations-v1",
  outputKind: "dna-calculations",
  description:
    "Length, base counts, GC fraction, molecular weight and A260/mass conversions of one DNA or RNA molecule",
  tolerances: DNA_CALCULATIONS_TOLERANCES,
  validateParameters: dnaCalculationsParameters,
  validateExpected: dnaCalculationsOutput,
};
