/**
 * `protein-properties` contract: the Properties table for the whole protein and
 * for one selected span.
 *
 * Both columns are built by `proteinPropertiesBlockTolerances`, and the
 * validation suite compares the resulting table by value with its own copy, so
 * the tolerances here are contract text and not a tuning knob.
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
  isFiniteNumber,
  isInteger,
  isJsonArray,
  isJsonObject,
  isNonEmptyString,
  readKey,
  type JsonObjectView,
} from "../guards.js";
import {
  exact,
  INPUT_SCHEMA,
  isNonNegativeInteger,
  isPercent,
  isPhLike,
  isPositiveNumber,
} from "./primitives.js";

/**
 * A half-open, 0-based span of the protein input, the same coordinate rule a
 * core `Span` uses. `start` is inclusive and `end` exclusive, so
 * `{ start: 0, end: length }` is the whole protein.
 */
export type ProteinSelection = {
  readonly start: number;
  readonly end: number;
};

/**
 * Parameters of the `protein-properties` operation.
 *
 * The residues themselves travel in the single core sequence input, which is
 * the engine's one place that validates a molecule and its IUPAC alphabet; the
 * parameters carry only the optional selection and the pH the Charge row is
 * evaluated at. `ph` defaults to 7.0, the value the guide's Properties dialog
 * shows, and must lie in the closed 0..14 range the model is defined on.
 */
export type ProteinPropertiesParameters = {
  readonly selection?: ProteinSelection;
  readonly ph?: number;
};

/**
 * One row of the 20-residue composition table.
 *
 * `number` is an exact count and `percent` is that count divided by the column's
 * length times 100, kept at full precision: the view rounds once for display.
 */
export type ProteinAminoAcidCount = {
  readonly residue: string;
  readonly number: number;
  readonly percent: number;
};

/**
 * One column of the Properties table: the whole protein, or the selection.
 *
 * Every mass is in Da and every coefficient is at full precision. The values
 * are those SnapGene's Properties view publishes; the conventions behind them
 * are documented in `proteins.ts` and pinned by that module's tests.
 *
 * - `molecularWeight` is the average weight, `monoisotopicMolecularWeight` the
 *   monoisotopic one;
 * - `extinctionCoefficient` is 280 nm in M-1 cm-1, `reduced` for free
 *   cysteines and `oxidized` for fully formed cystines;
 * - `absorbance` is the A280 of a 0.1 % (1 g/l) solution, the extinction
 *   coefficient divided by the average weight;
 * - `isoelectricPoint` is the charge-zero pH and `charge` the net charge at the
 *   operation's requested pH;
 * - `composition` has the 20 standard residues in canonical one-letter order.
 */
export type ProteinPropertiesBlock = {
  readonly length: number;
  readonly molecularWeight: number;
  readonly monoisotopicMolecularWeight: number;
  readonly extinctionCoefficient: {
    readonly reduced: number;
    readonly oxidized: number;
  };
  readonly absorbance: {
    readonly reduced: number;
    readonly oxidized: number;
  };
  readonly isoelectricPoint: number;
  readonly charge: number;
  readonly composition: readonly ProteinAminoAcidCount[];
};

/**
 * The Properties value: the requested pH, the whole-protein column and, when a
 * selection was declared, the selection column. `selection` is `null` rather
 * than a zero block when no selection was requested.
 */
export type ProteinPropertiesOutput = {
  readonly ph: number;
  readonly whole: ProteinPropertiesBlock;
  readonly selection: ProteinPropertiesBlock | null;
};

function proteinSelection(value: JsonValue): value is ProteinSelection {
  if (!isJsonObject(value) || !hasExactKeys(value, ["start", "end"])) {
    return false;
  }
  const start = readKey(value, "start");
  const end = readKey(value, "end");
  return isInteger(start) && start >= 0 && isInteger(end) && end >= 0;
}

function proteinPropertiesParameters(value: JsonValue): value is ProteinPropertiesParameters {
  if (!isJsonObject(value) || !hasOnlyKeys(value, [], ["selection", "ph"])) {
    return false;
  }
  const selection = readKey(value, "selection");
  const ph = readKey(value, "ph");
  return (
    (selection === undefined || proteinSelection(selection)) &&
    (ph === undefined || (isFiniteNumber(ph) && ph >= 0 && ph <= 14))
  );
}

/** One amino-acid tally; returns its residue letter, or `undefined` when invalid. */
function aminoAcidResidue(entry: JsonValue, seen: ReadonlySet<string>): string | undefined {
  if (!isJsonObject(entry) || !hasExactKeys(entry, ["residue", "number", "percent"])) {
    return undefined;
  }
  const residue = readKey(entry, "residue");
  if (!isNonEmptyString(residue) || residue.length !== 1 || seen.has(residue)) {
    return undefined;
  }
  if (!isNonNegativeInteger(readKey(entry, "number")) || !isPercent(readKey(entry, "percent"))) {
    return undefined;
  }
  return residue;
}

function proteinAminoAcidComposition(value: JsonValue): value is readonly ProteinAminoAcidCount[] {
  if (!isJsonArray(value) || value.length !== 20) {
    return false;
  }
  const residues = new Set<string>();
  for (const entry of value) {
    const residue = aminoAcidResidue(entry, residues);
    if (residue === undefined) {
      return false;
    }
    residues.add(residue);
  }
  return true;
}

/** Positive molecular weights and the two non-negative `{reduced, oxidized}` pairs. */
function proteinMassMeasurementsAre(value: JsonObjectView): boolean {
  return (
    isPositiveNumber(readKey(value, "molecularWeight")) &&
    isPositiveNumber(readKey(value, "monoisotopicMolecularWeight")) &&
    pairOfNonNegative(readKey(value, "extinctionCoefficient")) &&
    pairOfNonNegative(readKey(value, "absorbance"))
  );
}

/** The pI is a pH in `[0, 14]`; charge is any finite number at that pH. */
function proteinChargeMeasurementsAre(value: JsonObjectView): boolean {
  return isPhLike(readKey(value, "isoelectricPoint")) && isFiniteNumber(readKey(value, "charge"));
}

function proteinMeasurementsAre(value: JsonObjectView): boolean {
  return proteinMassMeasurementsAre(value) && proteinChargeMeasurementsAre(value);
}

function proteinPropertiesBlock(value: JsonValue): value is ProteinPropertiesBlock {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, [
      "length",
      "molecularWeight",
      "monoisotopicMolecularWeight",
      "extinctionCoefficient",
      "absorbance",
      "isoelectricPoint",
      "charge",
      "composition",
    ])
  ) {
    return false;
  }
  const length = readKey(value, "length");
  const composition = readKey(value, "composition");
  return (
    isInteger(length) &&
    length > 0 &&
    proteinMeasurementsAre(value) &&
    composition !== undefined &&
    proteinAminoAcidComposition(composition)
  );
}

/** A `{ reduced, oxidized }` pair of non-negative finite numbers. */
function pairOfNonNegative(value: JsonValue | undefined): boolean {
  if (!isJsonObject(value) || !hasExactKeys(value, ["reduced", "oxidized"])) {
    return false;
  }
  const reduced = readKey(value, "reduced");
  const oxidized = readKey(value, "oxidized");
  return isFiniteNumber(reduced) && reduced >= 0 && isFiniteNumber(oxidized) && oxidized >= 0;
}

function proteinPropertiesOutput(value: JsonValue): value is ProteinPropertiesOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["ph", "whole", "selection"])) {
    return false;
  }
  const ph = readKey(value, "ph");
  const whole = readKey(value, "whole");
  const selection = readKey(value, "selection");
  return (
    isFiniteNumber(ph) &&
    ph >= 0 &&
    ph <= 14 &&
    whole !== undefined &&
    proteinPropertiesBlock(whole) &&
    (selection === null || (selection !== undefined && proteinPropertiesBlock(selection)))
  );
}

const PROTEIN_PROPERTIES_COUNT =
  "An integer count. Amino-acid composition is an exact tally, so a one-residue " +
  "difference is a different protein and must fail rather than pass inside a tolerance.";

const PROTEIN_PROPERTIES_PERCENT =
  "Percent of the column's residue count. Both sides divide the same integer count by the " +
  "same integer length and multiply by 100, so the quotient is one IEEE-754 value; a " +
  "difference is a different count or denominator, not a rounding order.";

const PROTEIN_PROPERTIES_EXTINCTION =
  "Extinction is a published integer linear combination of the W, Y and paired C counts " +
  "(5500, 1490 and 125 M-1 cm-1). A difference is a different count or coefficient.";

function proteinPropertiesBlockTolerances(prefix: string): readonly ToleranceSpec[] {
  return [
    exact(`${prefix}.length`, PROTEIN_PROPERTIES_COUNT),
    {
      path: `${prefix}.molecularWeight`,
      mode: "absolute",
      value: 1e-6,
      unit: "Da",
      justification:
        "Both implementations sum the published Biopython amino-acid table with Neumaier " +
        "compensation and subtract the same water constant, so the measured differential is " +
        "exactly 0.0 Da on every probe. One ulp at ubiquitin (about 8.5 kDa) is 1.8e-12 Da; " +
        "1e-6 Da is far below the 0.0001-Da table resolution, so it cannot hide a wrong " +
        "residue, end-group or monoisotopic-table rule.",
    },
    {
      path: `${prefix}.monoisotopicMolecularWeight`,
      mode: "absolute",
      value: 1e-6,
      unit: "Da",
      justification:
        "Same summation and water convention as the average weight, on the monoisotopic " +
        "table (water 18.010565 Da). Both sides publish the same double; 1e-6 Da is below " +
        "the 1e-6-Da table resolution and cannot mask a table swap.",
    },
    exact(`${prefix}.extinctionCoefficient.reduced`, PROTEIN_PROPERTIES_EXTINCTION),
    exact(`${prefix}.extinctionCoefficient.oxidized`, PROTEIN_PROPERTIES_EXTINCTION),
    {
      path: `${prefix}.absorbance.reduced`,
      mode: "absolute",
      value: 1e-9,
      unit: "A280 per g/l",
      justification:
        "A280 of a 0.1 % solution is the published extinction coefficient divided by the " +
        "published average weight. With identical operands the quotient is the same double; " +
        "1e-9 is three orders below the three-decimal display and cannot hide a formula error.",
    },
    {
      path: `${prefix}.absorbance.oxidized`,
      mode: "absolute",
      value: 1e-9,
      unit: "A280 per g/l",
      justification:
        "Same division as the reduced absorbance with the oxidized coefficient; 1e-9 is far " +
        "below the displayed precision.",
    },
    {
      path: `${prefix}.isoelectricPoint`,
      mode: "absolute",
      value: 1e-3,
      unit: "pH",
      justification:
        "The pI is the midpoint of a bisection that stops at a 1e-4-pH bracket, so the " +
        "returned value is only defined to that bracket width. 1e-3 pH is ten times the " +
        "bracket, three times below the two-decimal display, and cannot hide a wrong pKa set " +
        "or a missing terminal charge (those shift pI by tenths).",
    },
    {
      path: `${prefix}.charge`,
      mode: "absolute",
      value: 1e-9,
      unit: "e",
      justification:
        "Net charge is a deterministic Henderson-Hasselbalch sum over the same seven pKa " +
        "keys in the same order, so the measured differential against Biopython is exactly " +
        "0.0 e; 1e-9 e is three orders below the two-decimal display.",
    },
    exact(`${prefix}.composition[].number`, PROTEIN_PROPERTIES_COUNT),
    {
      path: `${prefix}.composition[].percent`,
      mode: "absolute",
      value: 1e-9,
      unit: "%",
      justification: PROTEIN_PROPERTIES_PERCENT,
    },
  ];
}

const PROTEIN_PROPERTIES_TOLERANCES: readonly ToleranceSpec[] = [
  exact(
    "$.ph",
    "The requested pH is echoed exactly. It selects the Charge value and is never rounded.",
  ),
  ...proteinPropertiesBlockTolerances("$.whole"),
  ...proteinPropertiesBlockTolerances("$.selection"),
];

/**
 * Whole-protein Properties: length, average and monoisotopic weight, extinction
 * coefficient and A280, isoelectric point, charge at a requested pH and the
 * 20-residue composition, for the whole input and for one selected span.
 */
export const proteinPropertiesSpec: ScienceOperationSpec<
  ProteinPropertiesParameters,
  ProteinPropertiesOutput
> = {
  operation: "protein-properties",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-protein-properties-v1",
  outputKind: "protein-properties",
  description:
    "Length, average and monoisotopic molecular weight, extinction coefficient and A280, " +
    "isoelectric point, charge at a pH and amino-acid composition of one protein and of one selected span",
  tolerances: PROTEIN_PROPERTIES_TOLERANCES,
  validateParameters: proteinPropertiesParameters,
  validateExpected: proteinPropertiesOutput,
};
