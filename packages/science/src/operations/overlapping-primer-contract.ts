/**
 * `overlapping-primer-design` contract.
 *
 * The primer publishes its binding duplex and its 5' overlap duplex as separate
 * thermodynamics, so the tolerance table is built from path pairs instead of
 * being written out once per side. The guards are split into identity, geometry
 * and thermodynamics because the validation suite exercises each family on its
 * own. Nothing here names a type owned by another domain.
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
  isBoolean,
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
  isPercent,
} from "./primitives.js";

/**
 * One restriction half-site a designed pair must restore in the amplicon.
 *
 * A restriction cut splits the recognition sequence across the two vector ends,
 * so the insert's overlap tail carries only the half already present and the
 * other half has to be added to the primer. `recognition` is the top-strand
 * occurrence found by the site search (uppercase `A`, `C`, `G`, `T` only) and
 * `cutOffset` is the 0-based top-strand nick inside it. A forward request
 * requires the published `tail` to end with `recognition.slice(0, cutOffset)`
 * and appends `recognition.slice(cutOffset)`; a reverse request requires the
 * tail to end with `revcomp(recognition.slice(cutOffset))` and appends
 * `revcomp(recognition.slice(0, cutOffset))`. The added bases are published as
 * `siteExtension`.
 */
export type OverlappingPrimerSiteRegeneration = {
  readonly fragmentIndex: number;
  readonly primer: "forward" | "reverse";
  readonly recognition: string;
  readonly cutOffset: number;
};

/**
 * One caller-supplied exact homology-arm pair. `fragmentIndex` is a 0-based
 * index into the ordered inputs. `forwardArm` bases are copied from the
 * previous neighbour's trailing bases onto this fragment's forward primer;
 * `reverseArm` bases are copied from the next neighbour's leading bases,
 * reverse complemented, onto the reverse primer. The caller (the R1 shared
 * overlap allocator) owns the split and sums; science only refuses a named
 * shortfall when a neighbour cannot supply the requested arm.
 */
export type OverlappingPrimerSharedOverlapArm = {
  readonly fragmentIndex: number;
  readonly forwardArm: number;
  readonly reverseArm: number;
};

/**
 * Parameters of `overlapping-primer-design`, mirroring the legacy
 * `OverlappingPrimerParams` field for field. Every field is optional and falls
 * back to the legacy default: binding region 18-30 bp, binding Tm 58-62 °C
 * targeting 60, GC 40-60 %, overlap 15-40 bp targeting 25, `matchOverlapTm`
 * off, `avoid3pGcClamp` on, `phosphorylate5Prime` off. `circularAssembly`
 * mirrors the legacy `circular_assembly` keyword and defaults to true.
 *
 * `overlapTmTarget` is the independent overlap-duplex target SnapGene exposes
 * beside the primer target (default 50 °C); it is not a legacy
 * `OverlappingPrimerParams` field. When present it replaces the binding Tm as
 * the reference the overlap-length search scores against, so the chosen arm's
 * length and published `overlapTmCelsius` follow it. When absent the legacy
 * nearest-binding-Tm search is unchanged.
 *
 * `bindingLengthMin`/`Max` and the overlap lengths are integers; the Tm and GC
 * bounds are numbers. Shape validation lives in the spec. The handler refuses a
 * window that cannot contain its target, and an `overlapTmTarget` outside
 * [30, 80] °C, with `science.overlapping-primer-design.invalid-parameters`.
 * `bindingLengthMin` must be at least 2 (the shared melting-temperature model's
 * minimum), and `overlapLengthMin` must be at least 2 when `matchOverlapTm` is
 * set or `overlapTmTarget` is given, because both values feed candidates to
 * that model.
 *
 * `regenerateSites` restores the restriction half-sites a cut left on the
 * vector: each request names a fragment, a primer side, the top-strand
 * recognition occurrence and the 0-based top-strand nick inside it. When it is
 * absent the output is exactly the legacy answer. The handler refuses, by name,
 * a degenerate or non-ACGT `recognition`
 * (`science.overlapping-primer-design.degenerate-recognition`), a `cutOffset`
 * outside `1..recognition.length-1` (`...cut-outside-site`), a duplicate
 * fragment/primer request (`...duplicate-regeneration`), an out-of-range
 * `fragmentIndex` (`...regeneration-out-of-range`), and a published tail that
 * does not end with the expected half (`...tail-mismatch`).
 *
 * `sharedOverlapArms` supplies exact per-part forward/reverse homology arms
 * from the R1 allocator. Each entry names a 0-based fragment index and the two
 * arm lengths, and replaces the Tm-window overlap choice for that part only;
 * a part with no entry keeps the legacy window path. Absent entirely, the
 * published output is byte-identical to the legacy design. A neighbour too
 * short to donate a requested arm is refused with
 * `science.overlapping-primer-design.overlap-length-shortfall`.
 */
export type OverlappingPrimerDesignParameters = {
  readonly bindingLengthMin?: number;
  readonly bindingLengthMax?: number;
  readonly bindingTmMin?: number;
  readonly bindingTmMax?: number;
  readonly bindingTmTarget?: number;
  readonly gcMin?: number;
  readonly gcMax?: number;
  readonly overlapLengthMin?: number;
  readonly overlapLengthMax?: number;
  readonly overlapLengthTarget?: number;
  readonly overlapTmTarget?: number;
  readonly matchOverlapTm?: boolean;
  readonly avoid3pGcClamp?: boolean;
  readonly phosphorylate5Prime?: boolean;
  readonly circularAssembly?: boolean;
  readonly regenerateSites?: readonly OverlappingPrimerSiteRegeneration[];
  readonly sharedOverlapArms?: readonly OverlappingPrimerSharedOverlapArm[];
};
/**
 * One designed overlapping primer. `sequence` is `tail + siteExtension +
 * bindingRegion`. `bindingRegion` is the 3' annealing region as it anneals, so
 * the reverse primer's value is the reverse complement of the template's 3'
 * edge. `bindingStart`/`bindingEnd` are 0-based half-open top-strand
 * coordinates on the input fragment and always satisfy
 * `0 <= start < end <= length`. `overlapLength` is the length of the published
 * 5' `tail` (zero when the legacy builder emits an empty tail). `tmCelsius` is
 * the annealing-duplex Tm of `bindingRegion`, not of the tailed primer;
 * `overlapTmCelsius` is the annealing-duplex Tm of the 5' `tail` itself, or 0
 * when the tail is too short for the model (empty, or a single base);
 * `gcPercent` is the literal G/C percentage of the published `sequence`, as in
 * `pcr-primer-design`. `siteExtension` is present only when a
 * `regenerateSites` request appended restriction half-site bases between the
 * tail and the binding region; it changes `sequence` and `gcPercent` only,
 * leaving `tail`, `overlapLength`, `overlapTmCelsius` and the binding span as
 * published. Without a request the field is absent, so the output is the legacy
 * answer byte for byte.
 */
export type OverlappingPrimerDesignPrimer = {
  readonly name: string;
  readonly sequence: string;
  readonly bindingRegion: string;
  readonly bindingStart: number;
  readonly bindingEnd: number;
  readonly tail: string;
  readonly siteExtension?: string;
  readonly overlapLength: number;
  readonly tmCelsius: number;
  readonly overlapTmCelsius: number;
  readonly gcPercent: number;
  readonly phosphorylated5Prime: boolean;
};
/** One fragment's pair, in input order. */
export type OverlappingPrimerDesignPair = {
  readonly index: number;
  readonly forward: OverlappingPrimerDesignPrimer;
  readonly reverse: OverlappingPrimerDesignPrimer;
};
export type OverlappingPrimerDesignOutput = {
  /** One pair per input fragment, in the caller's assembly order. */
  readonly primers: readonly OverlappingPrimerDesignPair[];
};

const OVERLAPPING_PRIMER_PARAMETER_KEYS: readonly string[] = [
  "bindingLengthMin",
  "bindingLengthMax",
  "bindingTmMin",
  "bindingTmMax",
  "bindingTmTarget",
  "gcMin",
  "gcMax",
  "overlapLengthMin",
  "overlapLengthMax",
  "overlapLengthTarget",
  "overlapTmTarget",
  "matchOverlapTm",
  "avoid3pGcClamp",
  "phosphorylate5Prime",
  "circularAssembly",
  "regenerateSites",
  "sharedOverlapArms",
];
const OVERLAPPING_INTEGER_PARAMETERS = [
  "bindingLengthMin",
  "bindingLengthMax",
  "overlapLengthMin",
  "overlapLengthMax",
  "overlapLengthTarget",
] as const;
const OVERLAPPING_NUMBER_PARAMETERS = [
  "bindingTmMin",
  "bindingTmMax",
  "bindingTmTarget",
  "overlapTmTarget",
  "gcMin",
  "gcMax",
] as const;
const OVERLAPPING_BOOLEAN_PARAMETERS = [
  "matchOverlapTm",
  "avoid3pGcClamp",
  "phosphorylate5Prime",
  "circularAssembly",
] as const;

/**
 * Shape-only validation: every present key has the right JSON type. Range
 * semantics (a window that cannot contain its target, a half-site that cannot
 * be restored) are the handler's job so the refusal keeps the operation's own
 * diagnostic code rather than the generic engine `science.invalid-parameters`.
 */
function overlappingPrimerSiteRegeneration(
  value: JsonValue,
): value is OverlappingPrimerSiteRegeneration {
  if (
    !isJsonObject(value) ||
    !hasExactKeys(value, ["fragmentIndex", "primer", "recognition", "cutOffset"])
  ) {
    return false;
  }
  const primer = readKey(value, "primer");
  return (
    isInteger(readKey(value, "fragmentIndex")) &&
    (primer === "forward" || primer === "reverse") &&
    isString(readKey(value, "recognition")) &&
    isInteger(readKey(value, "cutOffset"))
  );
}

/** JSON shape guard for each scalar parameter family: integer, number, boolean. */
const OVERLAPPING_PARAMETER_GUARDS: readonly (readonly [
  readonly string[],
  (entry: JsonValue) => boolean,
])[] = [
  [OVERLAPPING_INTEGER_PARAMETERS, isInteger],
  [OVERLAPPING_NUMBER_PARAMETERS, isFiniteNumber],
  [OVERLAPPING_BOOLEAN_PARAMETERS, isBoolean],
];

/** `regenerateSites` is a list of per-fragment site plans, absent by default. */
function overlappingPrimerRegenerationIs(value: JsonValue): boolean {
  return isJsonArray(value) && value.every(overlappingPrimerSiteRegeneration);
}

/** One exact arm allocation: the three integer fields, no extras. */
function overlappingPrimerSharedOverlapArm(
  value: JsonValue,
): value is OverlappingPrimerSharedOverlapArm {
  return (
    isJsonObject(value) &&
    hasExactKeys(value, ["fragmentIndex", "forwardArm", "reverseArm"]) &&
    isInteger(readKey(value, "fragmentIndex")) &&
    isInteger(readKey(value, "forwardArm")) &&
    isInteger(readKey(value, "reverseArm"))
  );
}

/** `sharedOverlapArms` is a list of per-part arm overrides, absent by default. */
function overlappingPrimerSharedOverlapArmsIs(value: JsonValue): boolean {
  return isJsonArray(value) && value.every(overlappingPrimerSharedOverlapArm);
}

function overlappingPrimerDesignParameters(
  value: JsonValue,
): value is OverlappingPrimerDesignParameters {
  if (!isJsonObject(value) || !hasOnlyKeys(value, [], OVERLAPPING_PRIMER_PARAMETER_KEYS)) {
    return false;
  }
  const scalarsAreTyped = OVERLAPPING_PARAMETER_GUARDS.every(([keys, guard]) =>
    absentOr(value, keys, guard),
  );
  return (
    scalarsAreTyped &&
    absentOr(value, ["regenerateSites"], overlappingPrimerRegenerationIs) &&
    absentOr(value, ["sharedOverlapArms"], overlappingPrimerSharedOverlapArmsIs)
  );
}

function overlappingPrimerIdentityIs(value: JsonObjectView): boolean {
  return ["name", "sequence", "bindingRegion"].every((key) =>
    isNonEmptyString(readKey(value, key)),
  );
}

/** The half-site footprint: strictly increasing coordinates, tail and overlap. */
function overlappingPrimerGeometryIs(value: JsonObjectView): boolean {
  const bindingStart = readKey(value, "bindingStart");
  const bindingEnd = readKey(value, "bindingEnd");
  return (
    isNonNegativeInteger(bindingStart) &&
    isInteger(bindingEnd) &&
    bindingEnd > bindingStart &&
    isString(readKey(value, "tail")) &&
    isNonNegativeInteger(readKey(value, "overlapLength"))
  );
}

function overlappingPrimerThermodynamicsIs(value: JsonObjectView): boolean {
  return (
    isFiniteNumber(readKey(value, "tmCelsius")) &&
    isFiniteNumber(readKey(value, "overlapTmCelsius")) &&
    isPercent(readKey(value, "gcPercent"))
  );
}

function overlappingPrimerDesignPrimer(value: JsonValue): value is OverlappingPrimerDesignPrimer {
  if (
    !isJsonObject(value) ||
    !hasOnlyKeys(
      value,
      [
        "name",
        "sequence",
        "bindingRegion",
        "bindingStart",
        "bindingEnd",
        "tail",
        "overlapLength",
        "tmCelsius",
        "overlapTmCelsius",
        "gcPercent",
        "phosphorylated5Prime",
      ],
      ["siteExtension"],
    )
  ) {
    return false;
  }
  return (
    overlappingPrimerIdentityIs(value) &&
    overlappingPrimerGeometryIs(value) &&
    absentOr(value, ["siteExtension"], isString) &&
    overlappingPrimerThermodynamicsIs(value) &&
    isBoolean(readKey(value, "phosphorylated5Prime"))
  );
}

function overlappingPrimerDesignPair(value: JsonValue): value is OverlappingPrimerDesignPair {
  if (!isJsonObject(value) || !hasExactKeys(value, ["index", "forward", "reverse"])) {
    return false;
  }
  const index = readKey(value, "index");
  const forward = readKey(value, "forward");
  const reverse = readKey(value, "reverse");
  return (
    isInteger(index) &&
    index >= 0 &&
    forward !== undefined &&
    reverse !== undefined &&
    overlappingPrimerDesignPrimer(forward) &&
    overlappingPrimerDesignPrimer(reverse)
  );
}

function overlappingPrimerDesignOutput(value: JsonValue): value is OverlappingPrimerDesignOutput {
  if (!isJsonObject(value) || !hasExactKeys(value, ["primers"])) {
    return false;
  }
  const primers = readKey(value, "primers");
  return primers !== undefined && isArrayOf(primers, overlappingPrimerDesignPair);
}

const OVERLAPPING_PRIMER_GC_TOLERANCE_PATHS: readonly [string, string] = [
  "$.primers[].forward.gcPercent",
  "$.primers[].reverse.gcPercent",
];

const OVERLAPPING_PRIMER_TM_TOLERANCE_PATHS: readonly [string, string] = [
  "$.primers[].forward.tmCelsius",
  "$.primers[].reverse.tmCelsius",
];

const OVERLAPPING_PRIMER_OVERLAP_TM_TOLERANCE_PATHS: readonly [string, string] = [
  "$.primers[].forward.overlapTmCelsius",
  "$.primers[].reverse.overlapTmCelsius",
];

const OVERLAPPING_PRIMER_GC_TOLERANCES: readonly ToleranceSpec[] =
  OVERLAPPING_PRIMER_GC_TOLERANCE_PATHS.map((path) => ({
    path,
    mode: "absolute",
    value: 1e-12,
    unit: "%",
    justification:
      "GC percent is the integer G+C count divided by the integer published primer length " +
      "(binding region plus 5' overlap tail) and multiplied by 100, the primer-binding-sites " +
      "convention. Complementing a reverse candidate preserves its G+C count, so a published " +
      "primer and its top-strand representation give bit-identical values; 1e-12 absorbs only " +
      "last-bit drift.",
  }));

const OVERLAPPING_PRIMER_TM_TOLERANCES: readonly ToleranceSpec[] =
  OVERLAPPING_PRIMER_TM_TOLERANCE_PATHS.map((path) => ({
    path,
    mode: "absolute",
    value: 1e-6,
    unit: "°C",
    justification:
      "The published Tm is the annealing-duplex Tm of the binding region, measured by the " +
      "existing melting-temperature model (DNA_NN4, Na 50 mM, oligo 250 nM) at the same " +
      "conditions as pcr-primer-design, and the 1e-6 °C tolerance is the melting-temperature " +
      "contract's. The legacy binding_region helper publishes the same quantity; a reverse " +
      "binding region and its top-strand candidate differ only through summation order, far " +
      "below this bound and far above any parameter-table or salt-correction error.",
  }));

const OVERLAPPING_PRIMER_OVERLAP_TM_TOLERANCES: readonly ToleranceSpec[] =
  OVERLAPPING_PRIMER_OVERLAP_TM_TOLERANCE_PATHS.map((path) => ({
    path,
    mode: "absolute",
    value: 1e-6,
    unit: "°C",
    justification:
      "The 5' tail's annealing-duplex Tm is the existing melting-temperature model (DNA_NN4, " +
      "Na 50 mM, oligo 250 nM, dnac2 0) evaluated on the published tail, the same conditions and " +
      "1e-6 °C bound the binding Tm uses. A tail too short for the model (empty or one base) " +
      "publishes the 0 sentinel, which is exact rather than measured; every measured tail is " +
      "read from the same model, so only last-bit summation drift is absorbed.",
  }));

export const overlappingPrimerDesignSpec: ScienceOperationSpec<
  OverlappingPrimerDesignParameters,
  OverlappingPrimerDesignOutput
> = {
  operation: "overlapping-primer-design",
  version: SCIENCE_CONTRACT_VERSION,
  inputSchema: INPUT_SCHEMA,
  outputSchema: "science-overlapping-primer-design-v1",
  outputKind: "overlapping-primer-design",
  description:
    "Gibson/In-Fusion/HiFi overlapping primer pairs for an ordered fragment set: each fragment's shortest 18-30 bp edge region with Tm in [58, 62] °C, GC in [40, 60] % and no 3' single-base GC run over 5, plus a 25 bp (15-40 bp window) 5' overlap copied from the adjacent fragment; the overlap length follows an optional independent overlapTmTarget (30-80 °C) instead of the binding Tm when given; an optional regenerateSites list appends the missing half of a split restriction site between the tail and the binding region and publishes it as siteExtension; each primer publishes its binding Tm and the 5' overlap's own Tm; circular assemblies wrap the ends, linear assemblies leave the first forward and last reverse tails empty",
  tolerances: [
    exact("$.primers[].index", INTEGER_COORDINATE),
    exact("$.primers[].forward.bindingStart", INTEGER_COORDINATE),
    exact("$.primers[].forward.bindingEnd", INTEGER_COORDINATE),
    exact("$.primers[].forward.overlapLength", INTEGER_COORDINATE),
    exact("$.primers[].reverse.bindingStart", INTEGER_COORDINATE),
    exact("$.primers[].reverse.bindingEnd", INTEGER_COORDINATE),
    exact("$.primers[].reverse.overlapLength", INTEGER_COORDINATE),
    ...OVERLAPPING_PRIMER_GC_TOLERANCES,
    ...OVERLAPPING_PRIMER_TM_TOLERANCES,
    ...OVERLAPPING_PRIMER_OVERLAP_TM_TOLERANCES,
  ],
  validateParameters: overlappingPrimerDesignParameters,
  validateExpected: overlappingPrimerDesignOutput,
};
