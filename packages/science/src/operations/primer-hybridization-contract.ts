/**
 * `primer-hybridization`: the standalone Add Primer analysis contract.
 *
 * A primer is one full 5'-to-3' oligonucleotide. Its 5' end may carry bases that
 * are not in the template (a restriction site, a codon, a short feature); those
 * bases do not anneal. By default the annealed portion is the longest 3'-terminal
 * region of the primer that occurs on one template strand, which is exactly the
 * rule `pcr.ts` already applies to a PCR primer. `anchoring: "5-prime"` anchors
 * the other end and leaves the 3' suffix nonannealing. This operation publishes
 * that splitting per binding site instead of only as a product side effect, so the
 * dialog can report the full oligo, the nonannealing extension, the annealed
 * footprint and the annealed region's Tm independently.
 *
 * Conventions, frozen here and relied on by every consumer:
 * - The full primer sequence is the only input sequence. The annealed portion and
 *   the 5' extension are derived per site; they are never independent inputs.
 * - `start`/`end` are 0-based half-open coordinates of the annealed footprint on
 *   the template top strand. On a circular template `end < start` means the
 *   footprint crosses the origin and both bounds stay in `[0, size]`, matching
 *   `PrimerBindingSite`. The SnapGene `.dna` codec converts to its 0-based
 *   inclusive `start-end` location at the format boundary only.
 * - `strand` is the template strand the primer reads: `1` for the top strand and
 *   `-1` for the bottom strand. A `1` site stores SnapGene `boundStrand: "0"`; a
 *   `-1` site stores `"1"`.
 * - `anchoring` is optional and absent means `3-prime`. A 5'-anchored request
 *   puts the annealed region at the 5' end, so the nonannealing portion is the 3'
 *   suffix; a published 5'-anchored site says so with `anchoring: "5-prime"`, and
 *   a 3'-anchored site omits the field.
 * - `extensionSequence` is the nonannealing region at the end opposite the anchor
 *   read 5' to 3' on the primer, and `annealedSequence` is the anchored region
 *   read 5' to 3' on the primer. `footprint` is the same annealing region read 5'
 *   to 3' on the template top strand, so a `-1` site's footprint is the reverse
 *   complement of its annealed sequence.
 * - `tmCelsius` is computed from the annealed region under the requested salt and
 *   oligo concentrations, never from the full oligo. A 5' extension therefore
 *   cannot change a binding site's Tm.
 * - `gcPercent` is the full primer's literal G+C percentage, the same convention
 *   as `primer-binding-sites`.
 *
 * `exact` is the literal anchored search. `single-isolated` admits exactly one
 * internal mismatch in the anchored annealed region with the primer's anchored
 * terminal base still paired; two mismatches, a mismatched anchor and a mismatch
 * at the region's far edge are not sites under it.
 *
 * `anchoring` selects which end of the primer must pair. Absent means `3-prime`,
 * the original rule: the annealed region is the 3'-terminal suffix, the extension
 * is the 5' prefix, and a published site omits the field. `5-prime` turns the
 * rule around: the annealed region is the 5'-terminal prefix, the extension is
 * the 3' suffix, and every published site carries `anchoring: "5-prime"`. Omitting
 * the field on a 3'-anchored output keeps every existing request and golden result
 * byte-for-byte comparable.
 *
 * Every published site says how much of the anneal is imperfect and whether the
 * Tm model evaluated it:
 * - `mismatches` is empty for an exact site and otherwise names each unpaired
 *   base by its 0-based index in the full primer and its 0-based top-strand
 *   template coordinate. The `.dna` codec never sees these: they are analysis
 *   output, not stored binding metadata.
 * - `tmStatus` is `evaluated` exactly when `tmCelsius` is a number. A mismatched
 *   site keeps `tmCelsius: null` / `tmStatus: "unknown"` until a validated
 *   mismatch Tm model exists, so an imperfect site never borrows the exact
 *   anneal's Tm. The handler enforces the eligibility gate, not the consumer:
 *   with a numeric `minimumTmCelsius` every `unknown` site is dropped and named
 *   once in the aggregate `science.primer-hybridization.tm-unknown-excluded`
 *   warning, so a null never reads as passing. With a null `minimumTmCelsius`
 *   the site is kept and shown as unknown with no floor diagnostic.
 *
 * The PCR operations keep their own 13-base annealing minimum and their unique
 * amplicon rule. This operation has no implicit minimum: `minimumAnnealedBases`
 * is required, so the legacy PCR limit can never leak into Add Primer.
 */
import type { JsonValue } from "@slapgene/core";

import { SCIENCE_CONTRACT_VERSION, type ScienceOperationSpec } from "../contract.js";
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
  type JsonObjectView,
} from "../guards.js";
import { exact, INPUT_SCHEMA, INTEGER_COORDINATE, isPercent } from "./primitives.js";

/**
 * The hybridization policies the contract can express. `exact` is the literal
 * search; `single-isolated` admits one internal unpaired base in the 3'-anchored
 * annealed region. Any other value is rejected by name rather than approximated.
 */
type PrimerHybridizationMismatchPolicy = "exact" | "single-isolated";

/**
 * Which end of the primer must pair. `3-prime` is the original rule and the
 * default when the request omits `anchoring`; `5-prime` anchors the primer's 5'
 * end and lets the 3' end overhang.
 */
type PrimerHybridizationAnchoring = "3-prime" | "5-prime";

/**
 * The binding site a caller wants to keep selected, identified by its annealed
 * footprint start and strand. It never reorders the published sites: the result
 * order is deterministic, and the matching site is flagged `preferred`. This is
 * what keeps a saved primer on its stored locus when another candidate would
 * otherwise sort first.
 */
export type PrimerHybridizationPreferredSite = {
  readonly start: number;
  readonly strand: 1 | -1;
};

/**
 * One base of the annealed region that does not pair with the template.
 *
 * `primerIndex` is 0-based over the full primer 5' to 3'. `templateIndex` is the
 * 0-based top-strand template coordinate of the paired base, so a bottom-strand
 * site still reports top-strand coordinates and one consumer can highlight both
 * strands the same way. `primerBase` is read in primer orientation and
 * `templateBase` on the top strand; neither is complemented for a `-1` site.
 */
export type PrimerHybridizationMismatch = {
  readonly primerIndex: number;
  readonly templateIndex: number;
  readonly primerBase: string;
  readonly templateBase: string;
};

export type PrimerHybridizationParameters = {
  /** The full synthesized primer, 5' to 3', including any 5' extension. */
  readonly primer: string;
  /** Minimum acceptable 3'-anchored match at a candidate site. */
  readonly minimumAnnealedBases: number;
  /**
   * Drop evaluated sites below this value and every unknown-Tm site; null keeps
   * every site and shows an unknown Tm as unknown.
   */
  readonly minimumTmCelsius: number | null;
  /**
   * Mismatch tolerance: `exact` is the literal search, `single-isolated` admits
   * one internal unpaired base in the anchored annealed region.
   */
  readonly mismatchPolicy: PrimerHybridizationMismatchPolicy;
  /**
   * Which primer end must pair; absent means `3-prime`, the original rule.
   */
  readonly anchoring?: PrimerHybridizationAnchoring;
  /** Monovalent salt concentration for the nearest-neighbour Tm. */
  readonly naMillimolar: number;
  /** Total strand concentration of the oligo for the nearest-neighbour Tm. */
  readonly oligoNanomolar: number;
  /** The site to keep selected, or absent to publish an unranked candidate set. */
  readonly preferredSite?: PrimerHybridizationPreferredSite;
};

/**
 * One independently analyzed binding site. The same full primer can have
 * different annealed lengths at different loci, so every length and Tm is
 * reported per site instead of once per primer.
 */
export type PrimerHybridizationSite = {
  /** 0-based half-open annealed footprint on the top strand; `end < start` wraps. */
  readonly start: number;
  readonly end: number;
  /** The template strand the primer reads: 1 top, -1 bottom. */
  readonly strand: 1 | -1;
  /**
   * Present only for a 5'-anchored site. A 3'-anchored site omits it, so the
   * original published shape is unchanged.
   */
  readonly anchoring?: "5-prime";
  /** The annealed primer region, 5' to 3' on the primer. */
  readonly annealedSequence: string;
  readonly annealedLength: number;
  /** The nonannealing region at the end opposite the anchor, 5' to 3' on the primer. */
  readonly extensionSequence: string;
  readonly extensionLength: number;
  /** The annealed footprint, 5' to 3' on the template top strand. */
  readonly footprint: string;
  /** Nearest-neighbour Tm of the annealed region, or null when it cannot be evaluated. */
  readonly tmCelsius: number | null;
  /**
   * Whether the Tm model evaluated this site. `unknown` exactly when
   * `tmCelsius` is null, so a policy never has to guess from a null alone.
   */
  readonly tmStatus: "evaluated" | "unknown";
  /**
   * Unpaired bases in the annealed region, ordered by `primerIndex`; empty for an
   * exact site. A non-empty list means the site is not exact even when the
   * matching policy admitted it.
   */
  readonly mismatches: readonly PrimerHybridizationMismatch[];
  /** True for the site matching `parameters.preferredSite`, false otherwise. */
  readonly preferred: boolean;
};

export type PrimerHybridizationOutput = {
  /** The normalized full primer, 5' to 3'. */
  readonly primer: string;
  /** Full synthesized length, including the 5' extension. */
  readonly length: number;
  /** Literal G+C percentage of the full synthesized primer. */
  readonly gcPercent: number;
  /** Candidate sites in deterministic order: start ascending, then top before bottom. */
  readonly sites: readonly PrimerHybridizationSite[];
  /**
   * False when a preferred site was requested and no published candidate matches
   * it, which tells the caller to clear its selection instead of binding the old
   * locus. Always true when no preferred site was requested.
   */
  readonly preferredSiteMatched: boolean;
};

function preferredSiteGuard(value: JsonValue): value is PrimerHybridizationPreferredSite {
  if (!isJsonObject(value) || !hasExactKeys(value, ["start", "strand"])) {
    return false;
  }
  const strand = readKey(value, "strand");
  return (
    isIntegerInRange(readKey(value, "start"), 0, Number.MAX_SAFE_INTEGER) &&
    (strand === 1 || strand === -1)
  );
}

function mismatchPolicy(value: JsonValue | undefined): value is PrimerHybridizationMismatchPolicy {
  return value === "exact" || value === "single-isolated";
}

/** The request may name either anchor; absent is `3-prime`. */
function anchoringPolicy(value: JsonValue | undefined): value is PrimerHybridizationAnchoring {
  return value === "3-prime" || value === "5-prime";
}

/** A published site carries the field only when it is 5'-anchored. */
function isFivePrimeAnchored(value: JsonValue | undefined): boolean {
  return value === undefined || value === "5-prime";
}

function optionalFiniteNumber(value: JsonValue | undefined): value is number | null {
  return value === null || isFiniteNumber(value);
}

function templateStrand(value: JsonValue | undefined): value is 1 | -1 {
  return value === 1 || value === -1;
}

function mismatchGuard(value: JsonValue): value is PrimerHybridizationMismatch {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["primerIndex", "templateIndex", "primerBase", "templateBase"])
  ) {
    return false;
  }
  return (
    isIntegerInRange(readKey(value, "primerIndex"), 0, Number.MAX_SAFE_INTEGER) &&
    isIntegerInRange(readKey(value, "templateIndex"), 0, Number.MAX_SAFE_INTEGER) &&
    isNonEmptyString(readKey(value, "primerBase")) &&
    isNonEmptyString(readKey(value, "templateBase"))
  );
}

function tmStatus(value: JsonValue | undefined): value is "evaluated" | "unknown" {
  return value === "evaluated" || value === "unknown";
}

/** `tmCelsius` and `tmStatus` must agree: unknown exactly when there is no number. */
function tmStatusMatches(tm: JsonValue | undefined, status: JsonValue | undefined): boolean {
  return optionalFiniteNumber(tm) && tmStatus(status) && (tm === null) === (status === "unknown");
}

/** A site's mismatch list is required, possibly empty. */
function mismatchesGuard(value: JsonValue | undefined): boolean {
  return value !== undefined && isArrayOf(value, mismatchGuard);
}

function hybridizationValues(object: JsonObjectView): boolean {
  const preferred = readKey(object, "preferredSite");
  const anchoring = readKey(object, "anchoring");
  return (
    isNonEmptyString(readKey(object, "primer")) &&
    isIntegerInRange(readKey(object, "minimumAnnealedBases"), 1, Number.MAX_SAFE_INTEGER) &&
    optionalFiniteNumber(readKey(object, "minimumTmCelsius")) &&
    mismatchPolicy(readKey(object, "mismatchPolicy")) &&
    (anchoring === undefined || anchoringPolicy(anchoring)) &&
    isFiniteNumber(readKey(object, "naMillimolar")) &&
    isFiniteNumber(readKey(object, "oligoNanomolar")) &&
    (preferred === undefined || preferredSiteGuard(preferred))
  );
}

function primerHybridizationParameters(value: JsonValue): value is PrimerHybridizationParameters {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(
      value,
      [
        "primer",
        "minimumAnnealedBases",
        "minimumTmCelsius",
        "mismatchPolicy",
        "naMillimolar",
        "oligoNanomolar",
      ],
      ["preferredSite", "anchoring"],
    )
  ) {
    return false;
  }
  return hybridizationValues(value);
}

function siteBoundaryGuard(object: JsonObjectView): boolean {
  return (
    isInteger(readKey(object, "start")) &&
    isInteger(readKey(object, "end")) &&
    templateStrand(readKey(object, "strand")) &&
    isFivePrimeAnchored(readKey(object, "anchoring"))
  );
}

function siteSequenceGuard(object: JsonObjectView): boolean {
  const tm = readKey(object, "tmCelsius");
  return (
    isNonEmptyString(readKey(object, "annealedSequence")) &&
    isIntegerInRange(readKey(object, "annealedLength"), 1, Number.MAX_SAFE_INTEGER) &&
    isString(readKey(object, "extensionSequence")) &&
    isIntegerInRange(readKey(object, "extensionLength"), 0, Number.MAX_SAFE_INTEGER) &&
    isNonEmptyString(readKey(object, "footprint")) &&
    tmStatusMatches(tm, readKey(object, "tmStatus")) &&
    mismatchesGuard(readKey(object, "mismatches")) &&
    isBoolean(readKey(object, "preferred"))
  );
}

function primerHybridizationSite(value: JsonValue): value is PrimerHybridizationSite {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(
      value,
      [
        "start",
        "end",
        "strand",
        "annealedSequence",
        "annealedLength",
        "extensionSequence",
        "extensionLength",
        "footprint",
        "tmCelsius",
        "tmStatus",
        "mismatches",
        "preferred",
      ],
      ["anchoring"],
    )
  ) {
    return false;
  }
  return siteBoundaryGuard(value) && siteSequenceGuard(value);
}

function primerHybridizationOutput(value: JsonValue): value is PrimerHybridizationOutput {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["primer", "length", "gcPercent", "sites", "preferredSiteMatched"])
  ) {
    return false;
  }
  const sites = readKey(value, "sites");
  return (
    isNonEmptyString(readKey(value, "primer")) &&
    isIntegerInRange(readKey(value, "length"), 1, Number.MAX_SAFE_INTEGER) &&
    isPercent(readKey(value, "gcPercent")) &&
    sites !== undefined &&
    isArrayOf(sites, primerHybridizationSite) &&
    isBoolean(readKey(value, "preferredSiteMatched"))
  );
}

const ANNEALED_TM_TOLERANCE = {
  path: "$.sites[].tmCelsius",
  mode: "absolute",
  value: 1e-6,
  unit: "°C",
  justification:
    "The annealed-region Tm is the existing melting-temperature model (DNA_NN4) under the request's own " +
    "salt and oligo concentrations. The 1e-6 °C tolerance absorbs summation-order drift without hiding a " +
    "wrong table or salt correction. A null Tm is compared exactly and states that the model cannot " +
    "evaluate an IUPAC or one-base annealing region.",
} as const;

const FULL_PRIMER_GC_TOLERANCE = {
  path: "$.gcPercent",
  mode: "absolute",
  value: 1e-12,
  unit: "%",
  justification:
    "GC percent is the integer G+C count of the full primer divided by its integer length and multiplied " +
    "by 100, the convention the primer-binding-sites contract already uses. 1e-12 absorbs last-bit drift " +
    "only.",
} as const;

export const primerHybridizationSpec: ScienceOperationSpec<
  PrimerHybridizationParameters,
  PrimerHybridizationOutput
> = {
  operation: "primer-hybridization",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-primer-hybridization-v3",
  outputKind: "primer-hybridization",
  description:
    "Full-primer anchored hybridization: per-site annealed region, nonannealing extension, " +
    "coordinates, full-primer GC, annealed-region Tm with its evaluation status, any " +
    "unpaired bases and the anchor when it is the 5' end",
  tolerances: [
    exact("$.length", INTEGER_COORDINATE),
    exact(
      "$.primer",
      "The normalized full primer is the canonical sequence; any change is a different input.",
    ),
    FULL_PRIMER_GC_TOLERANCE,
    exact("$.sites[].start", INTEGER_COORDINATE),
    exact("$.sites[].end", INTEGER_COORDINATE),
    exact("$.sites[].strand", "Strand is a +1/-1 discriminator, not a quantity."),
    exact(
      "$.sites[].anchoring",
      "The anchor names which primer end pairs; an absent field is the 3'-anchored rule.",
    ),
    exact("$.sites[].annealedLength", INTEGER_COORDINATE),
    exact("$.sites[].extensionLength", INTEGER_COORDINATE),
    exact(
      "$.sites[].annealedSequence",
      "The annealed suffix is part of the biological answer; any base change is a different site.",
    ),
    exact(
      "$.sites[].extensionSequence",
      "The nonannealing 5' prefix is part of the biological answer; any base change is a different site.",
    ),
    exact(
      "$.sites[].footprint",
      "The top-strand footprint is part of the biological answer; any base change is a different site.",
    ),
    ANNEALED_TM_TOLERANCE,
    exact(
      "$.sites[].tmStatus",
      "Whether the Tm model evaluated the site is a discriminator tied to tmCelsius null-ness.",
    ),
    exact(
      "$.sites[].mismatches[].primerIndex",
      "A mismatch index identifies an unpaired base; an index change is a different answer.",
    ),
    exact(
      "$.sites[].mismatches[].templateIndex",
      "A mismatch template coordinate identifies an unpaired base; a coordinate change is a different answer.",
    ),
    exact(
      "$.sites[].mismatches[].primerBase",
      "The unpaired primer base is part of the biological answer.",
    ),
    exact(
      "$.sites[].mismatches[].templateBase",
      "The unpaired template base is part of the biological answer.",
    ),
    exact(
      "$.sites[].preferred",
      "Whether a site is the caller's chosen one is a discriminator, not a quantity.",
    ),
    exact(
      "$.preferredSiteMatched",
      "Whether the requested site survived analysis is a discriminator, not a quantity.",
    ),
  ],
  validateParameters: primerHybridizationParameters,
  validateExpected: primerHybridizationOutput,
};
