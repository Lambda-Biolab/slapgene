/**
 * `mutagenesis-primer-design` and `mutagenesis-apply` contracts.
 *
 * The pair tolerances compare an integer GC percent and the existing
 * nearest-neighbour Tm against the legacy oracle, so they are `1e-12` and
 * `1e-6` respectively and are contract text, not tuning knobs. Every guard
 * below is reachable only through one of the two specs.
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
  isJsonArray,
  isJsonObject,
  isNonEmptyString,
  isString,
  readKey,
  type JsonObjectView,
} from "../guards.js";
import {
  absentOr,
  exact,
  INPUT_SCHEMA,
  INTEGER_COORDINATE,
  isNonNegativeInteger,
} from "./primitives.js";

/** The two kits the legacy mutagenesis dialog offers. */
export type MutagenesisKit = "site_directed" | "q5";
/**
 * One mutagenesis row: a 0-based template position and the bases that replace
 * exactly `MUTAGENESIS_CODON_LENGTH` template bases there. The legacy dialog
 * stores each row as `(position, new_bases)` and the document splice always
 * deletes three bases, so a row is a codon replacement.
 */
export type MutagenesisMutation = {
  readonly position: number;
  readonly bases: string;
};
/**
 * Parameters of `mutagenesis-primer-design`.
 *
 * `kit` only selects the `targetLength` default (25 bp for Q5, 35 bp for
 * site-directed), matching `design_mutagenic_primer`; `targetLength` overrides
 * that default and is clamped to the legacy 25-45 bp window; `minFlank` is the
 * minimum perfectly matching template on each side of the mutation (legacy
 * default 10).
 */
export type MutagenesisPrimerDesignParameters = {
  readonly mutations: readonly MutagenesisMutation[];
  readonly kit?: MutagenesisKit;
  readonly targetLength?: number;
  readonly minFlank?: number;
};
/**
 * One designed mutagenic pair. `forward`/`reverse` read 5' to 3'; the reverse is
 * the exact reverse complement of the forward. `mutationOffset` is the 0-based
 * index of the mutation's first base inside `forward`. `tmCelsius` is the
 * annealed-duplex Tm (the template-annealed span for a degenerate codon) and
 * `gcPercent` is the forward primer's literal G+C fraction as 0-100 %.
 */
export type MutagenesisPrimerPair = {
  readonly forward: string;
  readonly reverse: string;
  readonly mutationOffset: number;
  readonly tmCelsius: number;
  readonly gcPercent: number;
};
export type MutagenesisPrimerDesignOutput = {
  /** One pair per request row, in request order. */
  readonly pairs: readonly MutagenesisPrimerPair[];
};
/** Parameters of `mutagenesis-apply`: the same codon rows, applied as one edit. */
export type MutagenesisApplyParameters = {
  readonly mutations: readonly MutagenesisMutation[];
};
/**
 * The mutated residues plus the legacy length-change bookkeeping. Every row
 * replaces exactly three bases, so `inserted` and `deleted` are both three times
 * the row count; they are published because the legacy `Mutagenesis` dataclass
 * reports them and a caller should not recompute them.
 */
export type MutagenesisApplyOutput = {
  readonly residues: string;
  readonly length: number;
  readonly inserted: number;
  readonly deleted: number;
};

const IUPAC_DNA_BASES = /^[ACGTRYSWKMBDHVNacgtryswkmbdhvn]+$/;

function mutagenesisMutation(value: JsonValue): value is MutagenesisMutation {
  if (!isJsonObject(value) || !hasExactKeys(value, ["position", "bases"])) {
    return false;
  }
  const bases = readKey(value, "bases");
  return isInteger(readKey(value, "position")) && isString(bases) && IUPAC_DNA_BASES.test(bases);
}

/**
 * `mutations` is required and may be empty here: the handler names an empty
 * request instead of the parameter validator, so a fixture can record the
 * operation's own code. `kit` and the two numbers are optional; `minFlank` is a
 * non-negative integer, and `targetLength` is any integer because the legacy
 * design clamps it rather than refusing it.
 */
function mutagenesisMutationsParameters(value: JsonValue): boolean {
  if (!isJsonObject(value) || !hasOnlyKeys(value, ["mutations"], [])) {
    return false;
  }
  const mutations = readKey(value, "mutations");
  if (mutations === undefined || !Array.isArray(mutations)) {
    return false;
  }
  return mutations.every((entry) => mutagenesisMutation(entry as JsonValue));
}

/** A mutation list: an array of `{position, bases}` edits, possibly empty. */
function mutagenesisMutationListIs(value: JsonObjectView): boolean {
  const mutations = readKey(value, "mutations");
  return isJsonArray(mutations) && mutations.every(mutagenesisMutation);
}

/** Optional kit, target length and flank width; each keeps its legacy semantics. */
function mutagenesisPrimerDesignOptionsAre(value: JsonObjectView): boolean {
  const kit = readKey(value, "kit");
  return (
    (kit === undefined || kit === "site_directed" || kit === "q5") &&
    absentOr(value, ["targetLength"], isInteger) &&
    absentOr(value, ["minFlank"], isNonNegativeInteger)
  );
}

function mutagenesisPrimerDesignParameters(
  value: JsonValue,
): value is MutagenesisPrimerDesignParameters {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(value, ["mutations"], ["kit", "targetLength", "minFlank"])
  ) {
    return false;
  }
  return mutagenesisMutationListIs(value) && mutagenesisPrimerDesignOptionsAre(value);
}

function mutagenesisApplyParameters(value: JsonValue): value is MutagenesisApplyParameters {
  return mutagenesisMutationsParameters(value);
}

function mutagenesisPrimerPair(value: JsonValue): value is MutagenesisPrimerPair {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["forward", "reverse", "mutationOffset", "tmCelsius", "gcPercent"])
  ) {
    return false;
  }
  const gcPercent = readKey(value, "gcPercent");
  return (
    isNonEmptyString(readKey(value, "forward")) &&
    isNonEmptyString(readKey(value, "reverse")) &&
    isInteger(readKey(value, "mutationOffset")) &&
    isFiniteNumber(readKey(value, "tmCelsius")) &&
    isFiniteNumber(gcPercent) &&
    gcPercent >= 0 &&
    gcPercent <= 100
  );
}

function mutagenesisPrimerDesignOutput(value: JsonValue): value is MutagenesisPrimerDesignOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["pairs"])) {
    return false;
  }
  const pairs = readKey(value, "pairs");
  return pairs !== undefined && isArrayOf(pairs, mutagenesisPrimerPair);
}

function mutagenesisApplyOutput(value: JsonValue): value is MutagenesisApplyOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["residues", "length", "inserted", "deleted"])) {
    return false;
  }
  return (
    isString(readKey(value, "residues")) &&
    isInteger(readKey(value, "length")) &&
    isInteger(readKey(value, "inserted")) &&
    isInteger(readKey(value, "deleted"))
  );
}

const MUTAGENESIS_GC_TOLERANCE: ToleranceSpec = {
  path: "$.pairs[].gcPercent",
  mode: "absolute",
  value: 1e-12,
  unit: "%",
  justification:
    "GC percent is the integer G+C count of the published forward primer divided by its integer " +
    "length and multiplied by 100, the primer-binding-sites convention. The legacy oracle publishes " +
    "the same count as a 0-1 fraction; multiplying by 100 is the only difference, so 1e-12 absorbs " +
    "last-bit drift and cannot hide a different count or denominator.",
};

const MUTAGENESIS_TM_TOLERANCE: ToleranceSpec = {
  path: "$.pairs[].tmCelsius",
  mode: "absolute",
  value: 1e-6,
  unit: "°C",
  justification:
    "The annealed-duplex Tm is the existing melting-temperature model (DNA_NN4, Na 50 mM, oligo " +
    "250 nM, dnac2 0) evaluated on the same span the legacy design chose, and the same 1e-6 °C " +
    "tolerance the melting-temperature contract uses. Two independent implementations of one " +
    "published parameter set differ only by summation order, and the 224-probe differential " +
    "measured no difference at all (worst 0.0 °C), far below this bound and far above any " +
    "parameter-table or salt-correction error.",
};

export const mutagenesisPrimerDesignSpec: ScienceOperationSpec<
  MutagenesisPrimerDesignParameters,
  MutagenesisPrimerDesignOutput
> = {
  operation: "mutagenesis-primer-design",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-mutagenesis-primer-design-v1",
  outputKind: "mutagenesis-primer-design",
  description:
    "QuikChange-style mutagenic forward/reverse pair per codon row, centred on the mutation with at least minFlank perfectly matching template bases on each side, a kit-dependent 25 or 35 bp target length clamped to 25-45 bp, and the annealed-duplex Tm plus forward GC",
  tolerances: [
    exact("$.pairs[].mutationOffset", INTEGER_COORDINATE),
    MUTAGENESIS_GC_TOLERANCE,
    MUTAGENESIS_TM_TOLERANCE,
  ],
  validateParameters: mutagenesisPrimerDesignParameters,
  validateExpected: mutagenesisPrimerDesignOutput,
};

export const mutagenesisApplySpec: ScienceOperationSpec<
  MutagenesisApplyParameters,
  MutagenesisApplyOutput
> = {
  operation: "mutagenesis-apply",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-mutagenesis-apply-v1",
  outputKind: "mutagenesis-apply",
  description:
    "One simultaneous codon substitution per mutation row on the template, with the legacy inserted/deleted length bookkeeping; non-codon rows and overlapping rows are refused by name",
  tolerances: [
    exact("$.length", INTEGER_COORDINATE),
    exact("$.inserted", INTEGER_COORDINATE),
    exact("$.deleted", INTEGER_COORDINATE),
  ],
  validateParameters: mutagenesisApplyParameters,
  validateExpected: mutagenesisApplyOutput,
};
