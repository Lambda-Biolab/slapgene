/**
 * Whole-molecule DNA Calculations: length, base counts, GC, mass and A260 units.
 *
 * This is a value-only port of `opengene.services.calculations.nucleic_acid_stats`
 * (the numbers SnapGene's *Tools ▸ Show DNA Calculations* reports for the whole
 * molecule or the selection). The legacy service delegates the hard quantity to
 * Biopython `Bio.SeqUtils.molecular_weight`; this port computes it from published
 * average atomic weights, with Biopython as an offline oracle only.
 *
 * ## Molecular-weight model
 *
 * A nucleotide residue in a nucleic-acid chain is a nucleotide-5'-monophosphate
 * that has lost one water per phosphodiester bond and one more water at the
 * chain ends. The mass table below is the average mass of each nucleotide
 * 5'-monophosphate, computed from the IUPAC 2001 standard atomic weights
 * (C 12.0107, H 1.00794, N 14.0067, O 15.9994, P 30.973761) and the residue
 * compositions, rounded to 0.0001 Da:
 *
 * | Residue | Composition | Mass (Da) |
 * |---|---|---|
 * | dAMP | C10H14N5O6P | 331.2218 |
 * | dCMP | C9H14N3O7P | 307.1971 |
 * | dGMP | C10H14N5O7P | 347.2212 |
 * | dTMP | C10H15N2O8P | 322.2085 |
 * | AMP | C10H14N5O7P | 347.2212 |
 * | CMP | C9H14N3O8P | 323.1965 |
 * | GMP | C10H14N5O8P | 363.2206 |
 * | UMP | C9H13N2O9P | 324.1813 |
 *
 * The consistent water mass is H2O = 18.0153 Da. Then:
 *
 * - single-stranded linear: sum(residues) - (n - 1) * water, i.e. a 5'-
 *   phosphorylated chain with a free 3' OH;
 * - single-stranded circular: that value minus one more water for the
 *   phosphodiester bond that closes the ring (no free ends);
 * - double-stranded linear: the top strand plus the complementary strand, each
 *   computed as a single-stranded linear chain (a DNA duplex has two 5'
 *   phosphates and two 3' OH ends);
 * - double-stranded circular: each strand pays its own closure water, so the
 *   total is (top - water) + (complement - water).
 *
 * RNA is always single-stranded, whatever `doubleStranded` says: the legacy
 * service computes `double_stranded and molecule is DNA`, and a double-stranded
 * RNA weight is outside this contract.
 *
 * The residues are summed with Neumaier compensation, the accumulation CPython
 * 3.12 and later use inside `sum()`. That makes every published weight the same
 * IEEE-754 double as the legacy oracle's, so the derived conversions are exact
 * too; the offline differential measures 0.0 Da difference on all variants
 * (science contract §20).
 *
 * ## Zero molecular weight
 *
 * The residue table has no entry for an IUPAC ambiguity code (R, Y, N, ...).
 * Biopython raises ValueError for such a residue and the legacy service maps it
 * to `molecular_weight = 0.0`; the derived conversions are then `0.0` too. The
 * port reproduces that stated zero instead of inventing a mass, while length,
 * base counts, GC fraction and the A260 constant stay defined. Empty input and
 * protein are named rejections before any arithmetic.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { ScienceHandlerRejection } from "./engine.js";
import type {
  DnaCalculationsBaseCounts,
  DnaCalculationsOutput,
  DnaCalculationsParameters,
} from "./operations.js";

/** Average nucleotide-5'-monophosphate masses from the IUPAC 2001 atomic weights. */
export const DNA_RESIDUE_MASSES: Readonly<Record<string, number>> = {
  A: 331.2218,
  C: 307.1971,
  G: 347.2212,
  T: 322.2085,
};

/** Average ribonucleotide-5'-monophosphate masses from the same atomic weights. */
export const RNA_RESIDUE_MASSES: Readonly<Record<string, number>> = {
  A: 347.2212,
  C: 323.1965,
  G: 363.2206,
  U: 324.1813,
};

/** H2O from the IUPAC 2001 atomic weights, the same rounding as the residue masses. */
export const WATER_MASS = 18.0153;

/** A260 unit constants: µg/ml for an absorbance of 1.0 at 260 nm. */
export const A260_UG_PER_ML_DOUBLE_STRANDED_DNA = 50;
export const A260_UG_PER_ML_SINGLE_STRANDED_DNA = 33;
export const A260_UG_PER_ML_RNA = 40;

const DNA_COMPLEMENT: Readonly<Record<string, string>> = {
  A: "T",
  C: "G",
  G: "C",
  T: "A",
};

const RNA_COMPLEMENT: Readonly<Record<string, string>> = {
  A: "U",
  C: "G",
  G: "C",
  U: "A",
};

/**
 * Sum of the residue masses in sequence order, with Neumaier compensation.
 *
 * The compensation is Neumaier's improved Kahan-Babuska summation (a published
 * algorithm), the same accumulation CPython 3.12 and later apply inside
 * `sum()`. It makes this port's published weight the same double as the legacy
 * oracle's, so the derived conversions can be asserted exactly instead of
 * carrying a last-bit tolerance. See science contract §20.
 *
 * Exported because the protein mass model sums its amino-acid table the same
 * way, so both properties dialogs share one accumulation rule.
 */
export function residueMassSum(residues: string, table: Readonly<Record<string, number>>): number {
  let sum = 0;
  let compensation = 0;
  for (const residue of residues) {
    const mass = table[residue];
    if (mass === undefined) {
      throw new RangeError(`no residue mass for ${JSON.stringify(residue)}`);
    }
    const next = sum + mass;
    compensation += Math.abs(sum) >= Math.abs(mass) ? sum - next + mass : mass - next + sum;
    sum = next;
  }
  return sum + compensation;
}

function hasOnlyTableResidues(residues: string, table: Readonly<Record<string, number>>): boolean {
  for (const residue of residues) {
    if (!Object.hasOwn(table, residue)) {
      return false;
    }
  }
  return true;
}

function complementStrand(
  residues: string,
  table: Readonly<Record<string, string>>,
): string | null {
  let result = "";
  for (const residue of residues) {
    const paired = table[residue];
    if (paired === undefined) {
      return null;
    }
    result += paired;
  }
  return result;
}

interface MolecularWeightOptions {
  readonly rna: boolean;
  readonly doubleStranded: boolean;
  readonly circular: boolean;
}

/**
 * Molecular weight in Da, or 0 for a sequence the residue table cannot evaluate.
 *
 * The arithmetic mirrors the legacy oracle's structure exactly (top strand, one
 * closure water for circularity, then the complementary strand with its own
 * closure water) so the differential can demand bit equality.
 */
export function dnaMolecularWeight(residues: string, options: MolecularWeightOptions): number {
  if (residues.length === 0) {
    // Legacy `_molecular_weight` short-circuits an empty sequence to 0.0.
    return 0.0;
  }
  const table = options.rna ? RNA_RESIDUE_MASSES : DNA_RESIDUE_MASSES;
  if (!hasOnlyTableResidues(residues, table)) {
    // Legacy ValueError -> 0.0: an ambiguity code has no exact mass.
    return 0.0;
  }
  const bonds = residues.length - 1;
  let weight = residueMassSum(residues, table) - bonds * WATER_MASS;
  if (options.circular) {
    weight -= WATER_MASS;
  }
  if (options.doubleStranded) {
    const complement = complementStrand(residues, options.rna ? RNA_COMPLEMENT : DNA_COMPLEMENT);
    if (complement === null) {
      return 0.0;
    }
    weight += residueMassSum(complement, table) - bonds * WATER_MASS;
    if (options.circular) {
      weight -= WATER_MASS;
    }
  }
  return weight;
}

function baseCountsFor(residues: string, rna: boolean): DnaCalculationsBaseCounts {
  const a = countResidue(residues, "A");
  const c = countResidue(residues, "C");
  const g = countResidue(residues, "G");
  const pyrimidine = countResidue(residues, rna ? "U" : "T");
  const other = residues.length - (a + c + g + pyrimidine);
  return rna
    ? { A: a, C: c, G: g, U: pyrimidine, other }
    : { A: a, C: c, G: g, T: pyrimidine, other };
}

function countResidue(residues: string, base: string): number {
  let count = 0;
  for (const residue of residues) {
    if (residue === base) {
      count += 1;
    }
  }
  return count;
}

function gcFraction(residues: string): number {
  if (residues.length === 0) {
    return 0.0;
  }
  return (countResidue(residues, "G") + countResidue(residues, "C")) / residues.length;
}

function requireMolecule(input: ScienceSequenceInput): "dna" | "rna" {
  if (input.molecule === "protein") {
    throw new ScienceHandlerRejection(
      "science.dna-calculations.unsupported-molecule",
      "DNA calculations require a DNA or RNA input, received protein",
      "$.inputs[0].molecule",
    );
  }
  return input.molecule;
}

/** The single input the operation requires, or the named count rejection. */
function requireSingleInput(inputs: readonly ScienceSequenceInput[]): ScienceSequenceInput {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.dna-calculations.input-count",
      `DNA calculations expect exactly one sequence input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const input = inputs[0];
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      "science.dna-calculations.input-count",
      "DNA calculations expect exactly one sequence input",
      "$.inputs",
    );
  }
  return input;
}

/**
 * Legacy `seq = residues.upper().replace("\n", "").replace(" ", "")`; the core
 * envelope already rejects lowercase and non-IUPAC residues, so this is the
 * same string in practice and keeps the port faithful for direct callers.
 */
function requireResidues(input: ScienceSequenceInput): string {
  const residues = input.residues.toUpperCase().replace(/\n/g, "").replace(/ /g, "");
  if (residues.length === 0) {
    throw new ScienceHandlerRejection(
      "science.dna-calculations.empty-sequence",
      "DNA calculations require at least one residue",
      "$.inputs[0].residues",
    );
  }
  return residues;
}

/** Legacy A260 extinction factor: RNA, double-stranded DNA, then single-stranded DNA. */
function ugPerMlPerA260(rna: boolean, doubleStranded: boolean): number {
  if (rna) {
    return A260_UG_PER_ML_RNA;
  }
  return doubleStranded ? A260_UG_PER_ML_DOUBLE_STRANDED_DNA : A260_UG_PER_ML_SINGLE_STRANDED_DNA;
}

/** Reason: pmol/µg = 1e6 / MW(Da); µg/pmol = MW / 1e6 (mol <-> g bookkeeping). */
function perMicrogramValues(molecularWeight: number): {
  readonly pmolPerUg: number;
  readonly ugPerPmol: number;
} {
  // An undefined weight (0.0) reports the legacy zeros, not a fabricated number.
  if (molecularWeight === 0) {
    return { pmolPerUg: 0.0, ugPerPmol: 0.0 };
  }
  return {
    pmolPerUg: 1_000_000.0 / molecularWeight,
    ugPerPmol: molecularWeight / 1_000_000.0,
  };
}

/**
 * Compute the legacy `NucleicAcidStats` value for exactly one DNA or RNA input.
 *
 * `doubleStranded` is read only for DNA and `circular` falls back to the input
 * topology; an explicit parameter wins over the topology. Rejections are named
 * and happen before any count: wrong input count, protein input, empty input.
 */
export function runDnaCalculations(
  parameters: DnaCalculationsParameters,
  inputs: readonly ScienceSequenceInput[],
): DnaCalculationsOutput {
  const input = requireSingleInput(inputs);
  const molecule = requireMolecule(input);
  const residues = requireResidues(input);

  const rna = molecule === "rna";
  const doubleStranded = rna ? false : (parameters.doubleStranded ?? true);
  const circular = parameters.circular ?? input.topology === "circular";

  const molecularWeight = dnaMolecularWeight(residues, { rna, doubleStranded, circular });
  const { pmolPerUg, ugPerPmol } = perMicrogramValues(molecularWeight);

  return {
    length: residues.length,
    baseCounts: baseCountsFor(residues, rna),
    gcFraction: gcFraction(residues),
    molecularWeight,
    pmolPerUg,
    ugPerPmol,
    ugPerMlPerA260: ugPerMlPerA260(rna, doubleStranded),
  };
}
