/**
 * Whole-protein Properties: mass, extinction, A280, isoelectric point, charge
 * and amino-acid composition.
 *
 * This is the value layer behind SnapGene's protein *Properties* view. It is a
 * clean-room port of the quantities Biopython 1.87 publishes
 * (`Bio.SeqUtils.molecular_weight`, `Bio.SeqUtils.ProtParam` and
 * `Bio.SeqUtils.IsoelectricPoint`), with Biopython as an offline oracle only:
 * no Python runs at request time.
 *
 * ## Mass model
 *
 * `PROTEIN_AVERAGE_AMINO_ACID_MASSES` and
 * `PROTEIN_MONOISOTOPIC_AMINO_ACID_MASSES` are Biopython's
 * `IUPACData.protein_weights` and `IUPACData.monoisotopic_protein_weights`
 * verbatim. Those tables are the masses of the *free* amino acids, so a chain
 * is the sum of the residue masses plus one water, where a residue mass is the
 * table value minus water:
 *
 *     peptide = SUM(table[residue]) - (length - 1) * water
 *             = SUM(table[residue] - water) + water
 *
 * The first form is evaluated because it is the one Biopython evaluates, and
 * the summation uses `residueMassSum` (Neumaier compensation) the way CPython
 * 3.12's `sum()` does, so the published weights are the same IEEE-754 doubles.
 * Average water is 18.0153 Da and monoisotopic water 18.010565 Da. A test pins
 * both tables against the published values, so a silent edit cannot drift.
 *
 * ## Extinction coefficient and A280
 *
 * At 280 nm the molar extinction coefficient is `5500*W + 1490*Y + 125*cystines`
 * (Gill & von Hippel 1989). Free cysteines contribute 0, so:
 *
 * - fully reduced: `5500*W + 1490*Y`;
 * - fully oxidized: the reduced value plus 125 per cystine, where every pair of
 *   cysteines is one cystine and an odd cysteine stays unpaired;
 * - A280 of a 0.1 % (1 g/l) solution is the coefficient divided by the average
 *   molecular weight, computed for both variants.
 *
 * ## Isoelectric point and charge
 *
 * The pKa set and the Henderson-Hasselbalch sum are Biopython's
 * (`Bio.SeqUtils.IsoelectricPoint`, from Bjellqvist et al. 1993/1994): the
 * charged residues K, R, H (positive) and D, E, C, Y (negative) plus one
 * N-terminal and one C-terminal charge. The N-terminal pKa depends on the first
 * residue and the C-terminal pKa on the last, which is why the same residue
 * sequence with a different first residue has a different pI.
 *
 * The pI is the root of that charge function, found by bisection on the closed
 * pH interval 0..14 until the bracket is 1e-4 pH wide. It is never a rounded or
 * tabulated value: the operation publishes the bisection midpoint and the view
 * rounds once for display. The charge row evaluates the same function at the
 * requested pH.
 *
 * ## Composition
 *
 * The table has the 20 standard residues in canonical one-letter order
 * (`PROTEIN_STANDARD_RESIDUES`). `number` is an exact count and `percent` is
 * `number / length * 100`, the same order of operations as the oracle.
 *
 * ## Ambiguous residues
 *
 * Core's protein alphabet also admits the IUPAC ambiguity codes B, Z, X and J,
 * the non-standard residues U and O, and the stop symbol `*`. None of them has
 * a standard composition row or a pKa, so this module refuses the whole
 * computation and names the residue and its 1-based position instead of
 * binning it into a standard row or dropping it from the percent denominator.
 * The rule is deliberately the same one Biopython applies (a `KeyError` for a
 * residue with no table entry), made explicit and named.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { residueMassSum, WATER_MASS } from "./calculations.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  ProteinAminoAcidCount,
  ProteinPropertiesBlock,
  ProteinPropertiesOutput,
  ProteinPropertiesParameters,
  ProteinSelection,
} from "./operations.js";

/**
 * Average masses of the 20 standard amino acids in Da, from Biopython 1.87
 * `Bio.Data.IUPACData.protein_weights` (free amino acids, water included).
 *
 * Do not subtract water here: `proteinMolecularWeight` removes the
 * `length - 1` condensation waters itself, exactly as Biopython does.
 */
export const PROTEIN_AVERAGE_AMINO_ACID_MASSES: Readonly<Record<string, number>> = {
  A: 89.0932,
  C: 121.1582,
  D: 133.1027,
  E: 147.1293,
  F: 165.1891,
  G: 75.0666,
  H: 155.1546,
  I: 131.1729,
  K: 146.1876,
  L: 131.1729,
  M: 149.2113,
  N: 132.1179,
  P: 115.1305,
  Q: 146.1445,
  R: 174.201,
  S: 105.0926,
  T: 119.1192,
  V: 117.1463,
  W: 204.2252,
  Y: 181.1885,
};

/** Monoisotopic amino-acid masses in Da, Biopython `IUPACData.monoisotopic_protein_weights`. */
export const PROTEIN_MONOISOTOPIC_AMINO_ACID_MASSES: Readonly<Record<string, number>> = {
  A: 89.047678,
  C: 121.019749,
  D: 133.037508,
  E: 147.053158,
  F: 165.078979,
  G: 75.032028,
  H: 155.069477,
  I: 131.094629,
  K: 146.105528,
  L: 131.094629,
  M: 149.051049,
  N: 132.053492,
  P: 115.063329,
  Q: 146.069142,
  R: 174.111676,
  S: 105.042593,
  T: 119.058243,
  V: 117.078979,
  W: 204.089878,
  Y: 181.073893,
};

/** Monoisotopic water, the value Biopython subtracts per condensation bond. */
export const WATER_MONOISOTOPIC_MASS = 18.010565;

/** The 20 standard residues in canonical one-letter order (the composition row order). */
export const PROTEIN_STANDARD_RESIDUES = "ACDEFGHIKLMNPQRSTVWY";

/** Positive pKa set from Bjellqvist et al., as Biopython's `positive_pKs`. */
export const PROTEIN_PKA_POSITIVE: Readonly<Record<"Nterm" | "K" | "R" | "H", number>> =
  Object.freeze({ Nterm: 7.5, K: 10.0, R: 12.0, H: 5.98 });

/** Negative pKa set from Bjellqvist et al., as Biopython's `negative_pKs`. */
export const PROTEIN_PKA_NEGATIVE: Readonly<Record<"Cterm" | "D" | "E" | "C" | "Y", number>> =
  Object.freeze({ Cterm: 3.55, D: 4.05, E: 4.45, C: 9.0, Y: 10.0 });

/** N-terminal pKa override keyed by the first residue (Biopython `pKnterminal`). */
export const PROTEIN_PKA_N_TERMINAL: Readonly<Record<string, number>> = Object.freeze({
  A: 7.59,
  M: 7.0,
  S: 6.93,
  P: 8.36,
  T: 6.82,
  V: 7.44,
  E: 7.7,
});

/** C-terminal pKa override keyed by the last residue (Biopython `pKcterminal`). */
export const PROTEIN_PKA_C_TERMINAL: Readonly<Record<string, number>> = Object.freeze({
  D: 4.55,
  E: 4.75,
});

/** The pI bisection interval and its stopping width, in pH units. */
export const PROTEIN_ISOELECTRIC_POINT_RANGE: readonly [number, number] = [0, 14];
export const PROTEIN_ISOELECTRIC_POINT_TOLERANCE = 1e-4;

/** The default Charge-row pH, matching the guide's Properties dialog. */
export const PROTEIN_PROPERTIES_DEFAULT_PH = 7.0;

/** The residue alphabet this operation computes on: the 20 standard amino acids. */
export function isStandardProteinResidue(residue: string): boolean {
  return PROTEIN_STANDARD_RESIDUES.includes(residue);
}

/**
 * Counts of the 20 standard residues in one column, every key present.
 *
 * A residue outside the standard alphabet is ignored here: the handler names and
 * rejects it before any arithmetic, and composition percentages use the column's
 * full length, so a caller must not treat this function as the alphabet gate.
 */
export function countProteinResidues(residues: string): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const residue of PROTEIN_STANDARD_RESIDUES) {
    counts[residue] = 0;
  }
  for (const residue of residues) {
    const current = counts[residue];
    if (current !== undefined) {
      counts[residue] = current + 1;
    }
  }
  return counts;
}

/**
 * Molecular weight in Da: the sum of the published free-amino-acid masses minus
 * one water per condensation bond, evaluated in that order.
 *
 * The identity `SUM(free) - (n - 1) * water = SUM(residue) + water` is the
 * stated convention; the left side is used because it is Biopython's. An empty
 * sequence is 0 Da (the handler refuses it; a direct call never fabricates a
 * water molecule).
 */
export function proteinMolecularWeight(residues: string, monoisotopic = false): number {
  if (residues.length === 0) {
    return 0.0;
  }
  const table = monoisotopic
    ? PROTEIN_MONOISOTOPIC_AMINO_ACID_MASSES
    : PROTEIN_AVERAGE_AMINO_ACID_MASSES;
  const water = monoisotopic ? WATER_MONOISOTOPIC_MASS : WATER_MASS;
  return residueMassSum(residues, table) - (residues.length - 1) * water;
}

/** Extinction coefficient at 280 nm, in M-1 cm-1, for free and paired cysteines. */
export function proteinExtinctionCoefficient(counts: Readonly<Record<string, number>>): {
  readonly reduced: number;
  readonly oxidized: number;
} {
  const aromatic = 5500 * (counts.W ?? 0) + 1490 * (counts.Y ?? 0);
  // Every two cysteines form one cystine; an odd cysteine stays unpaired and
  // adds nothing, which is why the floor of C / 2 is the cystine count.
  return { reduced: aromatic, oxidized: aromatic + 125 * Math.floor((counts.C ?? 0) / 2) };
}

/**
 * Net charge at a pH, in elementary charges.
 *
 * The accumulation order is Biopython's (N-term then K, R, H; then C-term and D,
 * E, C, Y) so the published double is identical, not merely close.
 */
/** One residue's count, treating an absent row as zero. */
function countOf(counts: Readonly<Record<string, number>>, residue: string): number {
  return counts[residue] ?? 0;
}

/** Biopython's positive-charge accumulation, in its published order. */
function positiveCharge(entries: readonly (readonly [number, number])[], ph: number): number {
  let total = 0.0;
  for (const entry of entries) {
    total += entry[0] * (1.0 / (10 ** (ph - entry[1]) + 1.0));
  }
  return total;
}

/** Biopython's negative-charge accumulation, in its published order. */
function negativeCharge(entries: readonly (readonly [number, number])[], ph: number): number {
  let total = 0.0;
  for (const entry of entries) {
    total += entry[0] * (1.0 / (10 ** (entry[1] - ph) + 1.0));
  }
  return total;
}

function chargeFromCounts(
  counts: Readonly<Record<string, number>>,
  first: string,
  last: string,
  ph: number,
): number {
  const nTerminalPka = PROTEIN_PKA_N_TERMINAL[first] ?? PROTEIN_PKA_POSITIVE.Nterm;
  const cTerminalPka = PROTEIN_PKA_C_TERMINAL[last] ?? PROTEIN_PKA_NEGATIVE.Cterm;
  const positive: readonly (readonly [number, number])[] = [
    [1.0, nTerminalPka],
    [countOf(counts, "K"), PROTEIN_PKA_POSITIVE.K],
    [countOf(counts, "R"), PROTEIN_PKA_POSITIVE.R],
    [countOf(counts, "H"), PROTEIN_PKA_POSITIVE.H],
  ];
  const negative: readonly (readonly [number, number])[] = [
    [1.0, cTerminalPka],
    [countOf(counts, "D"), PROTEIN_PKA_NEGATIVE.D],
    [countOf(counts, "E"), PROTEIN_PKA_NEGATIVE.E],
    [countOf(counts, "C"), PROTEIN_PKA_NEGATIVE.C],
    [countOf(counts, "Y"), PROTEIN_PKA_NEGATIVE.Y],
  ];
  return positiveCharge(positive, ph) - negativeCharge(negative, ph);
}

/** Net charge of a protein at a pH, in elementary charges. Empty input is 0 e. */
export function proteinChargeAtPh(residues: string, ph: number): number {
  if (residues.length === 0) {
    return 0.0;
  }
  return chargeFromCounts(
    countProteinResidues(residues),
    residues.charAt(0),
    residues.charAt(residues.length - 1),
    ph,
  );
}

/**
 * Isoelectric point: the charge-zero pH from bisection on 0..14.
 *
 * The bisection stops when the bracket is 1e-4 pH wide and returns its midpoint,
 * so the value is defined to half that width and never hardcoded.
 */
function isoelectricPointFromCounts(
  counts: Readonly<Record<string, number>>,
  first: string,
  last: string,
): number {
  const [minimum, maximum] = PROTEIN_ISOELECTRIC_POINT_RANGE;
  let low = minimum;
  let high = maximum;
  while (high - low > PROTEIN_ISOELECTRIC_POINT_TOLERANCE) {
    const mid = (low + high) / 2;
    if (chargeFromCounts(counts, first, last, mid) > 0.0) {
      low = mid;
    } else {
      high = mid;
    }
  }
  return (low + high) / 2;
}

/** Isoelectric point of a protein. Empty input is 0, never a fabricated pI. */
export function proteinIsoelectricPoint(residues: string): number {
  if (residues.length === 0) {
    return 0.0;
  }
  return isoelectricPointFromCounts(
    countProteinResidues(residues),
    residues.charAt(0),
    residues.charAt(residues.length - 1),
  );
}

/**
 * One Properties column for one residue span.
 *
 * The counts, first and last residues are resolved once, so the pI, charge and
 * composition of a long protein do not recount the sequence per bisection step.
 * Absorbance divides by the average weight, which is non-zero for any non-empty
 * standard-residue span; the length >= 1 precondition is the handler's.
 */
function proteinPropertiesBlock(residues: string, ph: number): ProteinPropertiesBlock {
  const length = residues.length;
  const counts = countProteinResidues(residues);
  const first = residues.charAt(0);
  const last = residues.charAt(length - 1);
  const molecularWeight = proteinMolecularWeight(residues, false);
  const extinctionCoefficient = proteinExtinctionCoefficient(counts);
  const composition: ProteinAminoAcidCount[] = PROTEIN_STANDARD_RESIDUES.split("").map(
    (residue) => {
      const number = counts[residue] ?? 0;
      return { residue, number, percent: (number / length) * 100 };
    },
  );
  return {
    length,
    molecularWeight,
    monoisotopicMolecularWeight: proteinMolecularWeight(residues, true),
    extinctionCoefficient,
    absorbance: {
      reduced: extinctionCoefficient.reduced / molecularWeight,
      oxidized: extinctionCoefficient.oxidized / molecularWeight,
    },
    isoelectricPoint: isoelectricPointFromCounts(counts, first, last),
    charge: chargeFromCounts(counts, first, last, ph),
    composition,
  };
}

/** First residue that is not one of the 20 standard amino acids, if any. */
function firstUnsupportedResidue(
  residues: string,
): { readonly index: number; readonly residue: string } | null {
  for (let index = 0; index < residues.length; index += 1) {
    const residue = residues.charAt(index);
    if (!isStandardProteinResidue(residue)) {
      return { index, residue };
    }
  }
  return null;
}

/**
 * Compute the Properties value for exactly one protein input.
 *
 * Rejections are named and happen before any arithmetic: wrong input count, a
 * non-protein input, an empty sequence, a residue outside the 20 standard amino
 * acids, and a selection outside the sequence. The arithmetic itself is in the
 * exported helpers above; this function only resolves the spans.
 */
/** The exactly-one protein input, normalised like the legacy wrapper. */
function requireProteinResidues(inputs: readonly ScienceSequenceInput[]): string {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.protein-properties.input-count",
      `Protein properties expect exactly one sequence input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const input = inputs[0];
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      "science.protein-properties.input-count",
      "Protein properties expect exactly one sequence input",
      "$.inputs",
    );
  }
  if (input.molecule !== "protein") {
    throw new ScienceHandlerRejection(
      "science.protein-properties.unsupported-molecule",
      `Protein properties require a PROTEIN input, received ${input.molecule.toUpperCase()}`,
      "$.inputs[0].molecule",
    );
  }
  // The core envelope already rejects lowercase and non-IUPAC residues; the
  // normalisation keeps a direct caller on the same path as the DNA model.
  const residues = input.residues.toUpperCase().replace(/\n/g, "").replace(/ /g, "");
  if (residues.length === 0) {
    throw new ScienceHandlerRejection(
      "science.protein-properties.empty-sequence",
      "Protein properties require at least one residue",
      "$.inputs[0].residues",
    );
  }
  return residues;
}

/** Every residue must be one of the 20 standard amino acids. */
function requireSupportedResidues(residues: string): void {
  const unsupported = firstUnsupportedResidue(residues);
  if (unsupported !== null) {
    throw new ScienceHandlerRejection(
      "science.protein-properties.unsupported-residue",
      `Residue ${JSON.stringify(unsupported.residue)} at position ${String(unsupported.index + 1)} ` +
        "is not one of the 20 standard amino acids, so it has no mass, pKa or composition row",
      `$.inputs[0].residues[${String(unsupported.index)}]`,
    );
  }
}

/** A selection must be a non-empty span inside the protein. */
function requireSelection(selection: ProteinSelection, length: number): void {
  if (selection.start < 0 || selection.start >= selection.end) {
    throw new ScienceHandlerRejection(
      "science.protein-properties.selection-out-of-range",
      `The selection ${String(selection.start)}..${String(selection.end)} is empty or inverted; ` +
        "a selection needs start < end",
      "$.parameters.selection",
    );
  }
  if (selection.end > length) {
    throw new ScienceHandlerRejection(
      "science.protein-properties.selection-out-of-range",
      `The selection ends at ${String(selection.end)}, past the protein's ${String(length)} residues`,
      "$.parameters.selection",
    );
  }
}

/**
 * Compute the Properties value for exactly one protein input.
 *
 * Rejections are named and happen before any arithmetic: wrong input count, a
 * non-protein input, an empty sequence, a residue outside the 20 standard amino
 * acids, and a selection outside the sequence. The arithmetic itself is in the
 * exported helpers above; this function only resolves the spans.
 */
export function runProteinProperties(
  parameters: ProteinPropertiesParameters,
  inputs: readonly ScienceSequenceInput[],
): ProteinPropertiesOutput {
  const residues = requireProteinResidues(inputs);
  requireSupportedResidues(residues);

  const ph = parameters.ph ?? PROTEIN_PROPERTIES_DEFAULT_PH;
  const whole = proteinPropertiesBlock(residues, ph);
  const selection = parameters.selection;
  if (selection === undefined) {
    return { ph, whole, selection: null };
  }
  requireSelection(selection, residues.length);
  return {
    ph,
    whole,
    selection: proteinPropertiesBlock(residues.slice(selection.start, selection.end), ph),
  };
}
