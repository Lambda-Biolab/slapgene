/**
 * The R5c/R5a science operations as typed, versioned specs.
 *
 * This file declares what a request means and how its golden output is compared.
 * It contains no algorithm: every spec is consumed by a handler that is proven
 * against the golden corpus. R5a adds the cloning-digest, cloning-ligation,
 * pcr-overlap-extension and pcr-inverse specs next to the six R5c specs; R6a
 * adds pairwise-alignment and contig-overlap, and R5e adds primer-binding-sites.
 */
import type { JsonValue } from "@slapgene/core";

import {
  SCIENCE_CONTRACT_VERSION,
  type ScienceOperationSpec,
  type ToleranceSpec,
} from "./contract.js";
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
} from "./guards.js";
import { contigOverlapSpec, pairwiseAlignmentSpec } from "./operations/alignment-contract.js";
import { crisprGuideFindingSpec, optionalCrisprParameters } from "./operations/crispr-contract.js";
import {
  cloningDigestSpec,
  enzymeSiteSearchSpec,
  restrictionDigestSpec,
} from "./operations/digest-contract.js";
import { dnaCalculationsSpec } from "./operations/dna-calculations-contract.js";
import { gelSimulationSpec } from "./operations/gel-contract.js";
import { gibsonAssemblySpec, inFusionAssemblySpec } from "./operations/gibson-contract.js";
import { goldenGateAssemblySpec } from "./operations/golden-gate-contract.js";
import {
  mutagenesisApplySpec,
  mutagenesisPrimerDesignSpec,
} from "./operations/mutagenesis-contract.js";
import {
  oligoHairpinSpec,
  oligoHeterodimerSpec,
  oligoHomodimerSpec,
} from "./operations/oligo-contract.js";
import { overlappingPrimerDesignSpec } from "./operations/overlapping-primer-contract.js";
import {
  pcrAmplificationSpec,
  pcrInverseSpec,
  pcrOverlapExtensionSpec,
} from "./operations/pcr-contract.js";
import {
  dnaEnd,
  emptyParameters,
  exact,
  INPUT_SCHEMA,
  INTEGER_COORDINATE,
  isPercent,
  keysAre,
  sequenceOutput,
  type DnaEnd,
} from "./operations/primitives.js";
import type { EmptyParameters, SequenceOutput } from "./operations/primitives.js";

export type {
  DnaEnd,
  DnaEndKind,
  EmptyParameters,
  SequenceOutput,
} from "./operations/primitives.js";
export * from "./operations/alignment-contract.js";
export * from "./operations/crispr-contract.js";
export * from "./operations/digest-contract.js";
export * from "./operations/dna-calculations-contract.js";
export * from "./operations/gel-contract.js";
export * from "./operations/gateway-contract.js";
export * from "./operations/gc-cloning-contract.js";
export * from "./operations/gibson-contract.js";
export * from "./operations/golden-gate-contract.js";
export * from "./operations/mutagenesis-contract.js";
export * from "./operations/oligo-contract.js";
export * from "./operations/overlapping-primer-contract.js";
export * from "./operations/primer-hybridization-contract.js";
export * from "./operations/pcr-contract.js";
export * from "./operations/protein-properties-contract.js";
export * from "./operations/silent-site-contract.js";
export * from "./operations/ta-cloning-contract.js";
export * from "./operations/topo-cloning-contract.js";

export type TranslationParameters = { readonly frame: 0 | 1 | 2; readonly codonTable: number };
export type MeltingTemperatureParameters = {
  readonly naMillimolar: number;
  readonly oligoNanomolar: number;
};
export type MeltingTemperatureOutput = { readonly celsius: number };
export type LigationFragment = {
  readonly residues: string;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
};
export type LigationParameters = {
  readonly fragments: readonly LigationFragment[];
  readonly circular: boolean;
};
export type LigationOutput = {
  readonly product: string;
  readonly length: number;
  readonly topology: "linear" | "circular";
  readonly junctions: readonly number[];
};
/**
 * `in-fusion-assembly` has exactly the same parameter shape as
 * `gibson-assembly`; only the pydna junction algorithm (the `terminal_overlap`
 * trim direction) differs.
 */
export type OrfParameters = {
  readonly minAminoAcids: number;
  readonly codonTable: number;
  readonly requireStart: boolean;
};
export type Orf = { readonly start: number; readonly end: number; readonly strand: 1 | -1 };
export type OrfOutput = { readonly orfs: readonly Orf[] };
/**
 * Off-target scanning is modelled but not implemented: Cas-OFFinder and a
 * reference genome are required. The spec keeps the intended output shape so a
 * later slice can implement it without a contract break.
 *
 * This half stays here while guide finding lives in
 * `operations/crispr-contract.ts`: `OffTargetHit` has no consumer anywhere, so
 * moving it would add a dead export, and importing it back from the contract
 * module would close a type-only cycle through this aggregator. It can follow
 * the guide half once a real `OffTargetHit` consumer exists. `offTargetHit` and
 * `crisprOffTargetOutput` are one guard pair and move together or not at all.
 */
export type CrisprOffTargetParameters = {
  readonly guides: readonly string[];
  readonly pam?: string;
  readonly guideLength?: number;
  readonly maxMismatches?: number;
};
export type OffTargetHit = {
  readonly chrom: string;
  readonly position: number;
  readonly strand: "+" | "-";
  readonly sequence: string;
  readonly mismatches: number;
  readonly guide: string;
};
export type CrisprOffTargetOutput = { readonly hits: readonly OffTargetHit[] };
/** Caller-supplied codon fractions, keyed by uppercase three-base codon. */
export type CodonUsageTableParameter = {
  readonly name: string;
  readonly fractions: { readonly [codon: string]: number };
};
export type CodonUsageParameters = { readonly table: CodonUsageTableParameter };
export type CodonUsageOutput = { readonly cai: number };
export type CodonOptimisationOutput = { readonly residues: string; readonly cai: number };

/**
 * Largest sequence this value-only folder accepts. The port is a sequential
 * O(n^4)-bounded dynamic program; 150 bases keeps one request well inside an
 * interactive budget. Larger molecules are rejected by name, never truncated.
 */
export const RNA_FOLD_MAX_LENGTH = 150;
export type RnaFoldParameters = { readonly maxLength: number };
/** One 0-based, canonical 5-prime/3-prime base pair. */
export type RnaFoldPair = { readonly i: number; readonly j: number };
export type RnaFoldOutput = {
  /** Dot-bracket notation; balanced, with `(` and `)` for paired bases. */
  readonly structure: string;
  /** Paired positions sorted by 5-prime position. */
  readonly pairs: readonly RnaFoldPair[];
  /** Minimum free energy in kcal/mol at 37 °C. */
  readonly energy: number;
};
/** The primer is an IUPAC DNA pattern; an empty string reaches the handler. */
export type PrimerBindingSiteParameters = { readonly primer: string };
/**
 * One exact binding site. On a circular template `end < start` means the span
 * crosses the origin; both bounds stay in `[0, size]`. `sequence` is the primer
 * footprint read 5' to 3' on the template top strand, so a bottom-strand site
 * reports the reverse complement of the primer. `tm` is null when the existing
 * nearest-neighbour model cannot evaluate the primer.
 */
export type PrimerBindingSite = {
  readonly start: number;
  readonly end: number;
  readonly strand: 1 | -1;
  readonly sequence: string;
  readonly gcPercent: number;
  readonly tm: number | null;
};
export type PrimerBindingSitesOutput = { readonly sites: readonly PrimerBindingSite[] };
/**
 * One published primer of a designed PCR pair. `bindingStart`/`bindingEnd` are
 * the 0-based half-open span the primer anneals to on the template top strand,
 * so a reverse primer's span sits at the template's 3' edge while `sequence`
 * reads 5' to 3' on the bottom strand. `tmCelsius` and `gcPercent` are computed
 * from the published `sequence`, matching `melting-temperature` of the answer.
 */
export type PcrPrimerDesignPrimer = {
  readonly sequence: string;
  readonly bindingStart: number;
  readonly bindingEnd: number;
  readonly tmCelsius: number;
  readonly gcPercent: number;
};
/**
 * `pcr-primer-design` parameters. `targetTmCelsius` moves the scan's Tm window
 * to ±2 °C around the requested value and uses it as the fallback target; when
 * it is absent the legacy fixed window around 60 °C is used. A target the
 * template's 18-30 bp edge candidates cannot reach is refused by name rather
 * than silently answered with a distant pair.
 */
export type PcrPrimerDesignParameters = {
  readonly targetTmCelsius?: number;
};
export type PcrPrimerDesignOutput = {
  readonly forward: PcrPrimerDesignPrimer;
  readonly reverse: PcrPrimerDesignPrimer;
  /** Length of the amplified template; the pair's product is the template exactly. */
  readonly ampliconLength: number;
  /**
   * True when the constrained scan found no qualifying candidate for at least
   * one direction and the Tm-nearest fallback chose the primer instead. A
   * template of at least the minimum binding length never fails: the legacy
   * finder always answers, and this flag names the degraded answer.
   */
  readonly bestEffort: boolean;
};

function translationParameters(value: JsonValue): value is TranslationParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["frame", "codonTable"])) {
    return false;
  }
  return (
    isIntegerInRange(readKey(value, "frame"), 0, 2) &&
    isIntegerInRange(readKey(value, "codonTable"), 1, 33)
  );
}

function meltingTemperatureParameters(value: JsonValue): value is MeltingTemperatureParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["naMillimolar", "oligoNanomolar"])) {
    return false;
  }
  const sodium = readKey(value, "naMillimolar");
  const oligo = readKey(value, "oligoNanomolar");
  return isFiniteNumber(sodium) && sodium > 0 && isFiniteNumber(oligo) && oligo > 0;
}

function meltingTemperatureOutput(value: JsonValue): value is MeltingTemperatureOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["celsius"])) {
    return false;
  }
  return isFiniteNumber(readKey(value, "celsius"));
}

function ligationFragment(value: JsonValue): value is LigationFragment {
  if (!isJsonObject(value) || !hasExactKeys(value, ["residues", "leftEnd", "rightEnd"])) {
    return false;
  }
  const leftEnd = readKey(value, "leftEnd");
  const rightEnd = readKey(value, "rightEnd");
  return (
    isNonEmptyString(readKey(value, "residues")) &&
    leftEnd !== undefined &&
    rightEnd !== undefined &&
    dnaEnd(leftEnd) &&
    dnaEnd(rightEnd)
  );
}

function ligationParameters(value: JsonValue): value is LigationParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["fragments", "circular"])) {
    return false;
  }
  const fragments = readKey(value, "fragments");
  return (
    fragments !== undefined &&
    isArrayOf(fragments, ligationFragment) &&
    fragments.length > 0 &&
    isBoolean(readKey(value, "circular"))
  );
}

function ligationOutput(value: JsonValue): value is LigationOutput {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["product", "length", "topology", "junctions"])
  ) {
    return false;
  }
  const topology = readKey(value, "topology");
  const junctions = readKey(value, "junctions");
  return (
    isString(readKey(value, "product")) &&
    isInteger(readKey(value, "length")) &&
    (topology === "linear" || topology === "circular") &&
    junctions !== undefined &&
    isArrayOf(junctions, isInteger)
  );
}

function orfParameters(value: JsonValue): value is OrfParameters {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["minAminoAcids", "codonTable", "requireStart"])
  ) {
    return false;
  }
  const minAminoAcids = readKey(value, "minAminoAcids");
  return (
    isInteger(minAminoAcids) &&
    minAminoAcids >= 1 &&
    isIntegerInRange(readKey(value, "codonTable"), 1, 33) &&
    isBoolean(readKey(value, "requireStart"))
  );
}

function orf(value: JsonValue): value is Orf {
  if (!isJsonObject(value) || !hasExactKeys(value, ["start", "end", "strand"])) {
    return false;
  }
  const strand = readKey(value, "strand");
  return (
    isInteger(readKey(value, "start")) &&
    isInteger(readKey(value, "end")) &&
    (strand === 1 || strand === -1)
  );
}

function orfOutput(value: JsonValue): value is OrfOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["orfs"])) {
    return false;
  }
  const orfs = readKey(value, "orfs");
  return orfs !== undefined && isArrayOf(orfs, orf);
}

function crisprOffTargetParameters(value: JsonValue): value is CrisprOffTargetParameters {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(value, ["guides"], ["pam", "guideLength", "maxMismatches"])
  ) {
    return false;
  }
  const guides = readKey(value, "guides");
  const maxMismatches = readKey(value, "maxMismatches");
  return (
    guides !== undefined &&
    isArrayOf(guides, isNonEmptyString) &&
    guides.length > 0 &&
    optionalCrisprParameters(value) &&
    (maxMismatches === undefined || isIntegerInRange(maxMismatches, 0, 10))
  );
}

function offTargetHit(value: JsonValue): value is OffTargetHit {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["chrom", "position", "strand", "sequence", "mismatches", "guide"])
  ) {
    return false;
  }
  const strand = readKey(value, "strand");
  return (
    isNonEmptyString(readKey(value, "chrom")) &&
    isInteger(readKey(value, "position")) &&
    (strand === "+" || strand === "-") &&
    isString(readKey(value, "sequence")) &&
    isInteger(readKey(value, "mismatches")) &&
    isNonEmptyString(readKey(value, "guide"))
  );
}

function crisprOffTargetOutput(value: JsonValue): value is CrisprOffTargetOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["hits"])) {
    return false;
  }
  const hits = readKey(value, "hits");
  return hits !== undefined && isArrayOf(hits, offTargetHit);
}

function codonFractions(
  value: JsonValue | undefined,
): value is { readonly [codon: string]: number } {
  return (
    value !== undefined &&
    isJsonObject(value) &&
    Object.values(value).every((fraction) => isFiniteNumber(fraction) && fraction >= 0)
  );
}

function codonUsageTable(value: JsonValue): value is CodonUsageTableParameter {
  if (!isJsonObject(value) || !hasExactKeys(value, ["name", "fractions"])) {
    return false;
  }
  return isNonEmptyString(readKey(value, "name")) && codonFractions(readKey(value, "fractions"));
}

function codonUsageParameters(value: JsonValue): value is CodonUsageParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["table"])) {
    return false;
  }
  const table = readKey(value, "table");
  return table !== undefined && codonUsageTable(table);
}

function codonUsageOutput(value: JsonValue): value is CodonUsageOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["cai"])) {
    return false;
  }
  const cai = readKey(value, "cai");
  return isFiniteNumber(cai) && cai >= 0 && cai <= 1;
}

function codonOptimisationOutput(value: JsonValue): value is CodonOptimisationOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["residues", "cai"])) {
    return false;
  }
  const cai = readKey(value, "cai");
  return (
    isNonEmptyString(readKey(value, "residues")) && isFiniteNumber(cai) && cai >= 0 && cai <= 1
  );
}

function rnaFoldParameters(value: JsonValue): value is RnaFoldParameters {
  if (!isJsonObject(value) || !hasExactKeys(value, ["maxLength"])) {
    return false;
  }
  return isIntegerInRange(readKey(value, "maxLength"), 1, RNA_FOLD_MAX_LENGTH);
}

function rnaFoldPair(value: JsonValue): value is RnaFoldPair {
  if (!isJsonObject(value) || !hasExactKeys(value, ["i", "j"])) {
    return false;
  }
  const i = readKey(value, "i");
  const j = readKey(value, "j");
  return isInteger(i) && isInteger(j) && i >= 0 && j > i;
}

function isBalancedDotBracket(value: string): boolean {
  let depth = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value.charAt(index);
    if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
      if (depth < 0) {
        return false;
      }
    } else if (character !== ".") {
      return false;
    }
  }
  return depth === 0;
}

function rnaFoldOutput(value: JsonValue): value is RnaFoldOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["structure", "pairs", "energy"])) {
    return false;
  }
  const structure = readKey(value, "structure");
  const pairs = readKey(value, "pairs");
  return (
    isString(structure) &&
    isBalancedDotBracket(structure) &&
    pairs !== undefined &&
    isArrayOf(pairs, rnaFoldPair) &&
    isFiniteNumber(readKey(value, "energy"))
  );
}

function primerBindingSiteParameters(value: JsonValue): value is PrimerBindingSiteParameters {
  return (
    isJsonObject(value) && hasExactKeys(value, ["primer"]) && isString(readKey(value, "primer"))
  );
}

function primerBindingSite(value: JsonValue): value is PrimerBindingSite {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["start", "end", "strand", "sequence", "gcPercent", "tm"])
  ) {
    return false;
  }
  const strand = readKey(value, "strand");
  const tm = readKey(value, "tm");
  return (
    keysAre(value, ["start", "end"], isInteger) &&
    (strand === 1 || strand === -1) &&
    isNonEmptyString(readKey(value, "sequence")) &&
    isPercent(readKey(value, "gcPercent")) &&
    (tm === null || isFiniteNumber(tm))
  );
}

function primerBindingSitesOutput(value: JsonValue): value is PrimerBindingSitesOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["sites"])) {
    return false;
  }
  const sites = readKey(value, "sites");
  return sites !== undefined && isArrayOf(sites, primerBindingSite);
}

function pcrPrimerDesignPrimer(value: JsonValue): value is PcrPrimerDesignPrimer {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["sequence", "bindingStart", "bindingEnd", "tmCelsius", "gcPercent"])
  ) {
    return false;
  }
  const tmCelsius = readKey(value, "tmCelsius");
  const gcPercent = readKey(value, "gcPercent");
  return (
    isNonEmptyString(readKey(value, "sequence")) &&
    isInteger(readKey(value, "bindingStart")) &&
    isInteger(readKey(value, "bindingEnd")) &&
    isFiniteNumber(tmCelsius) &&
    isFiniteNumber(gcPercent) &&
    gcPercent >= 0 &&
    gcPercent <= 100
  );
}

function pcrPrimerDesignParameters(value: JsonValue): value is PcrPrimerDesignParameters {
  if (!isJsonObject(value) || !hasOnlyKeys(value, [], ["targetTmCelsius"])) {
    return false;
  }
  const target = readKey(value, "targetTmCelsius");
  return target === undefined || isFiniteNumber(target);
}

function pcrPrimerDesignOutput(value: JsonValue): value is PcrPrimerDesignOutput {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["forward", "reverse", "ampliconLength", "bestEffort"])
  ) {
    return false;
  }
  const forward = readKey(value, "forward");
  const reverse = readKey(value, "reverse");
  return (
    forward !== undefined &&
    reverse !== undefined &&
    pcrPrimerDesignPrimer(forward) &&
    pcrPrimerDesignPrimer(reverse) &&
    isInteger(readKey(value, "ampliconLength")) &&
    isBoolean(readKey(value, "bestEffort"))
  );
}

const REVERSE_COMPLEMENT_TOLERANCES: readonly ToleranceSpec[] = [];

export const reverseComplementSpec: ScienceOperationSpec<EmptyParameters, SequenceOutput> = {
  operation: "reverse-complement",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: INPUT_SCHEMA,
  outputKind: "sequence",
  description: "IUPAC-aware reverse complement of one DNA sequence input",
  tolerances: REVERSE_COMPLEMENT_TOLERANCES,
  validateParameters: emptyParameters,
  validateExpected: sequenceOutput,
};

export const translationSpec: ScienceOperationSpec<TranslationParameters, SequenceOutput> = {
  operation: "translation",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-protein-sequence-v1",
  outputKind: "protein-sequence",
  description:
    "NCBI codon-table translation of a DNA input at a 0/1/2 reading frame in any genetic code NCBI defines (1-33)",
  tolerances: [],
  validateParameters: translationParameters,
  validateExpected: sequenceOutput,
};

export const meltingTemperatureSpec: ScienceOperationSpec<
  MeltingTemperatureParameters,
  MeltingTemperatureOutput
> = {
  operation: "melting-temperature",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-melting-temperature-v1",
  outputKind: "melting-temperature",
  description: "Nearest-neighbor melting temperature of a DNA oligo input in degrees Celsius",
  tolerances: [
    {
      path: "$.celsius",
      mode: "absolute",
      value: 1e-6,
      unit: "°C",
      justification:
        "A nearest-neighbor Tm is a sum of at most ~39 stacking/initiation terms near 0.1-20 " +
        "kcal/mol. In IEEE-754 double (2^-53 ≈ 1.1e-16 relative) an implementation that reorders " +
        "those sums drifts by well under 1e-12 °C; 1e-6 °C is ~1e6× that bound yet ~1e-5 of the " +
        "0.1 °C value legacy and certificates display. It therefore tolerates summation order " +
        "without hiding a wrong parameter table, salt correction or formula.",
    },
  ],
  validateParameters: meltingTemperatureParameters,
  validateExpected: meltingTemperatureOutput,
};

export const cloningLigationSpec: ScienceOperationSpec<LigationParameters, LigationOutput> = {
  operation: "cloning-ligation",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-cloning-ligation-v1",
  outputKind: "cloning-ligation",
  description:
    "Ligation of fragments with declared cohesive ends, rejecting incompatible junctions",
  tolerances: [exact("$.length", INTEGER_COORDINATE), exact("$.junctions[]", INTEGER_COORDINATE)],
  validateParameters: ligationParameters,
  validateExpected: ligationOutput,
};

export const orfFindingSpec: ScienceOperationSpec<OrfParameters, OrfOutput> = {
  operation: "orf-finding",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-orf-list-v1",
  outputKind: "orf-list",
  description:
    "Open reading frames on both strands in any genetic code NCBI defines (1-33), ordered as the legacy finder returns them",
  tolerances: [
    exact("$.orfs[].start", INTEGER_COORDINATE),
    exact("$.orfs[].end", INTEGER_COORDINATE),
    exact("$.orfs[].strand", "Strand is a +1/-1 discriminator, not a quantity."),
  ],
  validateParameters: orfParameters,
  validateExpected: orfOutput,
};

export const crisprOffTargetScanSpec: ScienceOperationSpec<
  CrisprOffTargetParameters,
  CrisprOffTargetOutput
> = {
  operation: "crispr-off-target-scan",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-crispr-off-target-scan-v1",
  outputKind: "crispr-off-target-scan",
  description:
    "Reference-genome off-target search; explicitly unsupported because it requires the Cas-OFFinder binary",
  tolerances: [
    exact("$.hits[].position", INTEGER_COORDINATE),
    exact("$.hits[].mismatches", INTEGER_COORDINATE),
  ],
  validateParameters: crisprOffTargetParameters,
  validateExpected: crisprOffTargetOutput,
};

const CODON_SCORE_TOLERANCE: ToleranceSpec = {
  path: "$.cai",
  mode: "absolute",
  value: 1e-12,
  unit: "index",
  justification:
    "CAI is the geometric mean of per-codon ratios built from the caller's fractions. The legacy and " +
    "port paths use the same IEEE-754 log/exp operations over at most a few thousand codons; 1e-12 " +
    "absorbs only last-bit drift and cannot hide a wrong fraction, group maximum or codon count.",
};

export const codonUsageSpec: ScienceOperationSpec<CodonUsageParameters, CodonUsageOutput> = {
  operation: "codon-usage",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-codon-usage-v1",
  outputKind: "codon-usage",
  description:
    "Sharp and Li codon adaptation index for a coding sequence against a caller-supplied codon table",
  tolerances: [CODON_SCORE_TOLERANCE],
  validateParameters: codonUsageParameters,
  validateExpected: codonUsageOutput,
};

export const codonOptimisationSpec: ScienceOperationSpec<
  CodonUsageParameters,
  CodonOptimisationOutput
> = {
  operation: "codon-optimisation",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: "science-protein-sequence-v1",
  outputSchema: "science-codon-usage-v1",
  outputKind: "codon-optimisation",
  description:
    "Deterministic preferred-codon recoding of a protein sequence against a caller-supplied codon table",
  tolerances: [CODON_SCORE_TOLERANCE],
  validateParameters: codonUsageParameters,
  validateExpected: codonOptimisationOutput,
};

const RNA_FOLD_ENERGY_TOLERANCE: ToleranceSpec = {
  path: "$.energy",
  mode: "absolute",
  value: 1e-9,
  unit: "kcal/mol",
  justification:
    "The port reproduces seqfold's Turner-2004 sums and its one-then-two-decimal rounding. " +
    "Only IEEE-754 library drift in Math.log and the final additions can differ between the " +
    "Python/Rust oracle and the TypeScript port; 1e-9 kcal/mol absorbs that while remaining " +
    "far below the 0.01 kcal/mol the oracle reports.",
};

export const rnaFoldSpec: ScienceOperationSpec<RnaFoldParameters, RnaFoldOutput> = {
  operation: "rna-fold",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-rna-fold-v1",
  outputKind: "rna-fold",
  description:
    "Turner-model minimum-free-energy RNA secondary structure as dot-bracket, pairs and kcal/mol",
  tolerances: [
    exact("$.pairs[].i", INTEGER_COORDINATE),
    exact("$.pairs[].j", INTEGER_COORDINATE),
    RNA_FOLD_ENERGY_TOLERANCE,
  ],
  validateParameters: rnaFoldParameters,
  validateExpected: rnaFoldOutput,
};

const PRIMER_GC_TOLERANCE: ToleranceSpec = {
  path: "$.sites[].gcPercent",
  mode: "absolute",
  value: 1e-12,
  unit: "%",
  justification:
    "GC percent is the integer G+C count divided by the integer primer length and multiplied by 100. " +
    "The multiplication order can differ in the last bit of the IEEE-754 result; 1e-12 absorbs only " +
    "that drift and cannot hide a different count or denominator.",
};

const PRIMER_TM_TOLERANCE: ToleranceSpec = {
  path: "$.sites[].tm",
  mode: "absolute",
  value: 1e-6,
  unit: "°C",
  justification:
    "Binding-site Tm is the existing melting-temperature model (DNA_NN4, Na 50 mM, oligo 250 nM), and " +
    "the same 1e-6 °C tolerance the melting-temperature contract uses absorbs summation-order drift " +
    "without hiding a wrong parameter table or salt correction. A null Tm is compared exactly and " +
    "declares that the model cannot evaluate a degenerate or one-base primer.",
};

export const primerBindingSitesSpec: ScienceOperationSpec<
  PrimerBindingSiteParameters,
  PrimerBindingSitesOutput
> = {
  operation: "primer-binding-sites",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-primer-binding-sites-v1",
  outputKind: "primer-binding-sites",
  description:
    "Exact IUPAC-aware primer binding sites on both strands, with circular origin wrapping, GC and Tm",
  tolerances: [
    exact("$.sites[].start", INTEGER_COORDINATE),
    exact("$.sites[].end", INTEGER_COORDINATE),
    exact("$.sites[].strand", "Strand is a +1/-1 discriminator, not a quantity."),
    PRIMER_GC_TOLERANCE,
    PRIMER_TM_TOLERANCE,
  ],
  validateParameters: primerBindingSiteParameters,
  validateExpected: primerBindingSitesOutput,
};

const PCR_PRIMER_GC_TOLERANCE_PATHS: readonly [string, string] = [
  "$.forward.gcPercent",
  "$.reverse.gcPercent",
];

const PCR_PRIMER_TM_TOLERANCE_PATHS: readonly [string, string] = [
  "$.forward.tmCelsius",
  "$.reverse.tmCelsius",
];

const PCR_PRIMER_GC_TOLERANCES: readonly ToleranceSpec[] = PCR_PRIMER_GC_TOLERANCE_PATHS.map(
  (path) => ({
    path,
    mode: "absolute",
    value: 1e-12,
    unit: "%",
    justification:
      "GC percent is the integer G+C count divided by the integer primer length and multiplied " +
      "by 100, the same convention as the primer-binding-sites contract. Complementing a " +
      "reverse-primer candidate preserves its G+C count, so the published primer and the " +
      "top-strand candidate give bit-identical values; 1e-12 absorbs only last-bit drift.",
  }),
);

const PCR_PRIMER_TM_TOLERANCES: readonly ToleranceSpec[] = PCR_PRIMER_TM_TOLERANCE_PATHS.map(
  (path) => ({
    path,
    mode: "absolute",
    value: 1e-6,
    unit: "°C",
    justification:
      "Primer Tm is the existing melting-temperature model (DNA_NN4, Na 50 mM, oligo 250 nM), and " +
      "the same 1e-6 °C tolerance the melting-temperature contract uses. The published value is " +
      "measured on the published primer; selection scores the top-strand candidate, and the two " +
      "differ only through Biopython's summation order over the stacked pairs (measured corpus " +
      "maximum 5.7e-14 °C), far below this bound and far above any parameter difference.",
  }),
);

export const pcrPrimerDesignSpec: ScienceOperationSpec<
  PcrPrimerDesignParameters,
  PcrPrimerDesignOutput
> = {
  operation: "pcr-primer-design",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-pcr-primer-design-v1",
  outputKind: "pcr-primer-design",
  description:
    "Edge-binding forward/reverse PCR primer pair whose amplicon is the template exactly: shortest 18-30 bp edge region with Tm in a window of ±2 °C around the requested target (default 60 °C), GC in [40, 60] % and no 3' single-base GC run over 5, with a best-effort flag when only the Tm-nearest fallback qualifies",
  tolerances: [
    exact("$.forward.bindingStart", INTEGER_COORDINATE),
    exact("$.forward.bindingEnd", INTEGER_COORDINATE),
    exact("$.reverse.bindingStart", INTEGER_COORDINATE),
    exact("$.reverse.bindingEnd", INTEGER_COORDINATE),
    exact("$.ampliconLength", INTEGER_COORDINATE),
    ...PCR_PRIMER_GC_TOLERANCES,
    ...PCR_PRIMER_TM_TOLERANCES,
  ],
  validateParameters: pcrPrimerDesignParameters,
  validateExpected: pcrPrimerDesignOutput,
};

/**
 * The corpus-backed operation registry: every spec listed here has a
 * legacy-derived golden fixture under `tests/science/fixtures/golden/`, and the
 * corpus conformance test requires the two lists to match. Fixture-less
 * operations are registered in `handlers.ts` only: `protein-properties`,
 * `silent-site-edit` and `primer-hybridization`.
 */
export const SCIENCE_OPERATION_SPECS: readonly ScienceOperationSpec[] = [
  reverseComplementSpec,
  translationSpec,
  meltingTemperatureSpec,
  restrictionDigestSpec,
  pcrAmplificationSpec,
  orfFindingSpec,
  cloningDigestSpec,
  cloningLigationSpec,
  gibsonAssemblySpec,
  inFusionAssemblySpec,
  goldenGateAssemblySpec,
  pcrOverlapExtensionSpec,
  pcrInverseSpec,
  enzymeSiteSearchSpec,
  pairwiseAlignmentSpec,
  contigOverlapSpec,
  crisprGuideFindingSpec,
  crisprOffTargetScanSpec,
  codonUsageSpec,
  codonOptimisationSpec,
  gelSimulationSpec,
  rnaFoldSpec,
  primerBindingSitesSpec,
  oligoHairpinSpec,
  oligoHomodimerSpec,
  oligoHeterodimerSpec,
  pcrPrimerDesignSpec,
  overlappingPrimerDesignSpec,
  dnaCalculationsSpec,
  mutagenesisPrimerDesignSpec,
  mutagenesisApplySpec,
];
