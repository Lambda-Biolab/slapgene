/**
 * Edge-binding PCR primer design: plain pairs and Gibson-style overlapping pairs.
 *
 * `runPcrPrimerDesign` reproduces `opengene.services.primers.design_pcr_primers`,
 * which selects the forward/reverse flanking pair SnapGene's Actions ▸ PCR ▸
 * "Choose PCR Primers" produces for a selected region: the forward primer
 * anneals at the template's 5' end, the reverse at its 3' end, so the amplicon
 * is the template itself. `runOverlappingPrimerDesign` reproduces
 * `design_overlapping_primers`: one pair per fragment of an ordered assembly,
 * each with a 5' overlap extension copied from the neighbour fragment.
 *
 * Both share one binding scanner. Each binding region is the shortest edge
 * candidate in the configured length window (legacy default `[18, 30]` bp)
 * whose nearest-neighbour Tm is in the configured window (default `[58, 62]`
 * °C), whose GC percent is in the configured window (default `[40, 60]`), and
 * whose primer 3' end has no >5-run of a single G/C. When no candidate
 * qualifies in a direction, the legacy finder falls back to the candidate whose
 * Tm is nearest the target (penalising clamp violations by 1000 and
 * out-of-range GC by 100) so a pair is always produced for a template of at
 * least the minimum binding length; the plain operation's `bestEffort` flag
 * records that fallback, exactly as `services.primers._scan_binding` returning
 * `None` does.
 *
 * Tm comes from the shared `runMeltingTemperature` model at the primer
 * conditions exported by `primer-binding-sites.ts`; the legacy `tm()` 0.0
 * sentinel is never reachable here because non-ACGT templates are rejected.
 * The plain pair publishes `tmCelsius`/`gcPercent` from the published primer
 * sequence, so re-running `melting-temperature` on the answer is self-consistent;
 * selection itself scores the top-strand candidate, whose Tm differs from the
 * published primer's only in the last summation bits (~6e-14 °C measured). The
 * overlapping pair publishes the annealing-duplex Tm of the binding region and
 * the literal GC fraction of the tailed primer, following the legacy
 * `binding_region` precedent.
 *
 * Prior art and licence: Biopython has no primer-design algorithm (its
 * `MeltingTemp` gives Tm only and `Bio.Emboss.Primer3` shells out), primer3's
 * `SEQUENCE_OVERLAP_JUNCTION_LIST` is GPL-2.0 and oracle-only in this
 * repository, and pydna (BSD-3-Clause) and `primers` (MIT) model Gibson primers
 * in Python only, so they are oracle-only too. No maintained permissive
 * TypeScript/JS implementation exists; both operations therefore reuse this
 * package's edge scanner and `runMeltingTemperature` rather than adding a
 * dependency.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { ScienceHandlerRejection } from "./engine.js";
import { reverseComplement } from "./dna.js";
import type {
  OverlappingPrimerDesignOutput,
  OverlappingPrimerDesignPair,
  OverlappingPrimerDesignParameters,
  OverlappingPrimerDesignPrimer,
  OverlappingPrimerSharedOverlapArm,
  OverlappingPrimerSiteRegeneration,
  PcrPrimerDesignOutput,
  PcrPrimerDesignParameters,
  PcrPrimerDesignPrimer,
} from "./operations.js";
import { PRIMER_TM_NA_MILLIMOLAR, PRIMER_TM_OLIGO_NANOMOLAR } from "./primer-binding-sites.js";
import { runMeltingTemperature } from "./thermo.js";

/** Legacy `OverlappingPrimerParams.binding_length_min`. */
export const PRIMER_BINDING_LENGTH_MIN = 18;
/** Legacy `OverlappingPrimerParams.binding_length_max`. */
export const PRIMER_BINDING_LENGTH_MAX = 30;
/** Legacy `OverlappingPrimerParams.binding_tm_min` (°C). */
export const PRIMER_BINDING_TM_MIN = 58;
/** Legacy `OverlappingPrimerParams.binding_tm_max` (°C). */
export const PRIMER_BINDING_TM_MAX = 62;
/** Legacy `OverlappingPrimerParams.binding_tm_target` (°C) used by the fallback score. */
export const PRIMER_BINDING_TM_TARGET = 60;
/**
 * Half-width of the Tm window around the target (°C). The legacy defaults are
 * `[58, 62]` around 60, so a caller-supplied target re-centres the same window.
 */
export const PRIMER_BINDING_TM_WINDOW = 2;
/** Legacy `OverlappingPrimerParams.gc_min` (%). */
export const PRIMER_GC_MIN = 40;
/** Legacy `OverlappingPrimerParams.gc_max` (%). */
export const PRIMER_GC_MAX = 60;
/** Legacy `OverlappingPrimerParams.overlap_length_min`. */
export const PRIMER_OVERLAP_LENGTH_MIN = 15;
/** Legacy `OverlappingPrimerParams.overlap_length_max`. */
export const PRIMER_OVERLAP_LENGTH_MAX = 40;
/** Legacy `OverlappingPrimerParams.overlap_length_target`. */
export const PRIMER_OVERLAP_LENGTH_TARGET = 25;
/** Lowest independent overlap-duplex target the operation accepts (°C). */
export const PRIMER_OVERLAP_TM_TARGET_MIN = 30;
/** Highest independent overlap-duplex target the operation accepts (°C). */
export const PRIMER_OVERLAP_TM_TARGET_MAX = 80;
/** Legacy `_has_three_prime_gc_run` rejects a run longer than this at the 3' end. */
export const PRIMER_GC_CLAMP_RUN = 5;

/**
 * The one documented set of accepted ranges for primer requests. Every bound
 * below is an existing legacy default or validator limit; none is a new
 * threshold. Settings, dialogs and the science read these names rather than
 * keeping private copies of the numbers. An unsupported request is refused by
 * name instead of being silently clamped into one of these windows.
 */
export const SCIENCE_PARAMETER_LIMITS = Object.freeze({
  /** PCR annealing-region target; the persisted settings accept the same range. */
  targetTmCelsius: Object.freeze({ min: 0, max: 100 }),
  /** Independent overlap-duplex target; a separate measurement from the above. */
  overlapTmTarget: Object.freeze({
    min: PRIMER_OVERLAP_TM_TARGET_MIN,
    max: PRIMER_OVERLAP_TM_TARGET_MAX,
  }),
  /** Legacy edge-binding scan window. */
  bindingLength: Object.freeze({ min: PRIMER_BINDING_LENGTH_MIN, max: PRIMER_BINDING_LENGTH_MAX }),
  /** Documented overlap-length window; a longer request is allowed if feasible. */
  overlapLength: Object.freeze({
    min: PRIMER_OVERLAP_LENGTH_MIN,
    max: PRIMER_OVERLAP_LENGTH_MAX,
  }),
});
/** Legacy `_closest_binding` score penalties: clamp first, then GC range. */
const CLAMP_PENALTY = 1000;
const GC_PENALTY = 100;

/**
 * The binding-scan subset of the legacy `OverlappingPrimerParams`, shared by
 * both operations. The plain PCR pair fixes the legacy defaults; the
 * overlapping design exposes every field as a parameter.
 */
export interface PrimerBindingScanParameters {
  readonly bindingLengthMin: number;
  readonly bindingLengthMax: number;
  readonly bindingTmMin: number;
  readonly bindingTmMax: number;
  readonly bindingTmTarget: number;
  readonly gcMin: number;
  readonly gcMax: number;
  readonly avoid3pGcClamp: boolean;
}

/** The legacy `OverlappingPrimerParams` defaults for the binding scan. */
export const DEFAULT_PRIMER_BINDING_SCAN_PARAMETERS: PrimerBindingScanParameters = {
  bindingLengthMin: PRIMER_BINDING_LENGTH_MIN,
  bindingLengthMax: PRIMER_BINDING_LENGTH_MAX,
  bindingTmMin: PRIMER_BINDING_TM_MIN,
  bindingTmMax: PRIMER_BINDING_TM_MAX,
  bindingTmTarget: PRIMER_BINDING_TM_TARGET,
  gcMin: PRIMER_GC_MIN,
  gcMax: PRIMER_GC_MAX,
  avoid3pGcClamp: true,
};

/** Legacy `sequence_ops.gc_content_pct`: literal G/C over the full length. */
function gcPercent(sequence: string): number {
  let gc = 0;
  for (const base of sequence) {
    if (base === "G" || base === "C") {
      gc += 1;
    }
  }
  return (gc / sequence.length) * 100;
}

/**
 * The shared nearest-neighbour Tm at primer conditions (Na 50 mM, oligo 250 nM,
 * dnac2 0). Every candidate reaching this call is at least two bases over ACGT:
 * the pcr operation scans its 18-30 bp window, and the overlapping operation
 * refuses a binding minimum below 2 and evaluates overlap arms only at 2 or
 * more, so the melting-temperature handler cannot reject the candidate.
 */
function bindingTm(candidate: string): number {
  const { celsius } = runMeltingTemperature(
    {
      naMillimolar: PRIMER_TM_NA_MILLIMOLAR,
      oligoNanomolar: PRIMER_TM_OLIGO_NANOMOLAR,
    },
    [
      {
        kind: "sequence",
        molecule: "dna",
        topology: "linear",
        strandedness: "single",
        residues: candidate,
      },
    ],
  );
  return celsius;
}

/** Legacy `_has_three_prime_gc_run`: more than 5 identical G/C at the 3' end. */
function hasThreePrimeGcRun(sequence: string): boolean {
  const last = sequence.charAt(sequence.length - 1);
  if (last !== "G" && last !== "C") {
    return false;
  }
  let run = 0;
  for (let index = sequence.length - 1; index >= 0 && sequence.charAt(index) === last; index -= 1) {
    run += 1;
    if (run > PRIMER_GC_CLAMP_RUN) {
      return true;
    }
  }
  return false;
}

/**
 * Legacy `_check_gc_clamp`: the primer, not the top-strand candidate, carries
 * the 3' end; for a reverse candidate the primer is its reverse complement.
 */
function checkGcClamp(candidate: string, from5p: boolean): boolean {
  return hasThreePrimeGcRun(from5p ? candidate : reverseComplement(candidate));
}

function bindingCandidate(template: string, length: number, from5p: boolean): string {
  return from5p ? template.slice(0, length) : template.slice(template.length - length);
}

/** Legacy `_scan_binding`: shortest candidate meeting every constraint, else null. */
function scanBinding(
  template: string,
  from5p: boolean,
  maxLen: number,
  params: PrimerBindingScanParameters,
): string | null {
  for (let length = params.bindingLengthMin; length <= maxLen; length += 1) {
    const candidate = bindingCandidate(template, length, from5p);
    const gc = gcPercent(candidate);
    const clampBad = params.avoid3pGcClamp && checkGcClamp(candidate, from5p);
    const tm = bindingTm(candidate);
    if (
      params.bindingTmMin <= tm &&
      tm <= params.bindingTmMax &&
      params.gcMin <= gc &&
      gc <= params.gcMax &&
      !clampBad
    ) {
      return candidate;
    }
  }
  return null;
}

/** Legacy `_closest_binding`: fallback candidate nearest the Tm target. */
function closestBinding(
  template: string,
  from5p: boolean,
  maxLen: number,
  params: PrimerBindingScanParameters,
): string {
  let best = bindingCandidate(template, params.bindingLengthMin, from5p);
  let bestScore = Number.POSITIVE_INFINITY;
  for (let length = params.bindingLengthMin; length <= maxLen; length += 1) {
    const candidate = bindingCandidate(template, length, from5p);
    const gc = gcPercent(candidate);
    const clampPenalty =
      params.avoid3pGcClamp && checkGcClamp(candidate, from5p) ? CLAMP_PENALTY : 0;
    const gcRangePenalty = params.gcMin <= gc && gc <= params.gcMax ? 0 : GC_PENALTY;
    const score =
      Math.abs(bindingTm(candidate) - params.bindingTmTarget) + clampPenalty + gcRangePenalty;
    // Strictly lower keeps the shorter candidate, matching legacy's `<`.
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

type EdgeDesign = { readonly binding: string; readonly exact: boolean };

/**
 * Legacy `_find_binding_region`; here `exact` replaces the `None` signal.
 *
 * The caller guarantees `template.length >= params.bindingLengthMin`; both
 * operations refuse a shorter fragment by name before scanning, as the legacy
 * finder raised `Fragment too short`.
 */
function findBindingRegion(
  template: string,
  from5p: boolean,
  params: PrimerBindingScanParameters = DEFAULT_PRIMER_BINDING_SCAN_PARAMETERS,
): EdgeDesign {
  const maxLen = Math.min(params.bindingLengthMax, template.length);
  const exact = scanBinding(template, from5p, maxLen, params);
  return exact === null
    ? { binding: closestBinding(template, from5p, maxLen, params), exact: false }
    : { binding: exact, exact: true };
}

/** A template base the shared Tm model accepts: the legacy finder rejects the rest. */
function isAcgtBase(base: string): boolean {
  return base === "A" || base === "C" || base === "G" || base === "T";
}

/** The first non-A/C/G/T residue and its index, or `null` for an unambiguous string. */
function firstAmbiguousBase(
  residues: string,
): { readonly base: string; readonly position: number } | null {
  for (let position = 0; position < residues.length; position += 1) {
    const base = residues.charAt(position);
    if (!isAcgtBase(base)) {
      return { base, position };
    }
  }
  return null;
}

function requireTemplate(inputs: readonly ScienceSequenceInput[]): string {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.pcr-primer-design.input-count",
      `PCR primer design expects exactly one sequence input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const input = inputs[0];
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      "science.pcr-primer-design.input-count",
      "PCR primer design expects exactly one sequence input",
      "$.inputs",
    );
  }
  if (input.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      "science.pcr-primer-design.unsupported-molecule",
      `PCR primer design requires a DNA template, received ${input.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  const residues = input.residues.toUpperCase();
  if (residues.length === 0) {
    throw new ScienceHandlerRejection(
      "science.pcr-primer-design.empty-template",
      "PCR primer design requires a non-empty DNA template",
      "$.inputs[0].residues",
    );
  }
  const ambiguous = firstAmbiguousBase(residues);
  if (ambiguous !== null) {
    throw new ScienceHandlerRejection(
      "science.pcr-primer-design.invalid-base",
      `Template residue ${JSON.stringify(ambiguous.base)} at index ${String(ambiguous.position)} is not A, C, G or T; ` +
        "the legacy tm() 0.0 sentinel silently degrades an ambiguous template, so it is rejected",
      "$.inputs[0].residues",
    );
  }
  if (residues.length < PRIMER_BINDING_LENGTH_MIN) {
    throw new ScienceHandlerRejection(
      "science.pcr-primer-design.template-too-short",
      `Template of ${String(residues.length)} bp is below the minimum binding length of ` +
        `${String(PRIMER_BINDING_LENGTH_MIN)} bp`,
      "$.inputs[0].residues",
    );
  }
  return residues;
}

function publishedPrimer(
  sequence: string,
  bindingStart: number,
  bindingEnd: number,
): PcrPrimerDesignPrimer {
  return {
    sequence,
    bindingStart,
    bindingEnd,
    tmCelsius: bindingTm(sequence),
    gcPercent: gcPercent(sequence),
  };
}

/**
 * Every candidate Tm the edge scan can score on this template, so a requested
 * target outside that reachable range is refused instead of being answered by
 * the Tm-nearest fallback from far away.
 */
function reachableTmRange(template: string): { readonly min: number; readonly max: number } {
  const maxLength = Math.min(PRIMER_BINDING_LENGTH_MAX, template.length);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let length = PRIMER_BINDING_LENGTH_MIN; length <= maxLength; length += 1) {
    for (const candidate of [template.slice(0, length), template.slice(template.length - length)]) {
      const tm = bindingTm(candidate);
      min = Math.min(min, tm);
      max = Math.max(max, tm);
    }
  }
  return { min, max };
}

/**
 * Re-centre the binding scan on a requested target Tm. With no target the
 * legacy fixed `[58, 62]` °C window and 60 °C fallback target apply unchanged.
 * A target whose ±2 °C window misses every Tm the template's 18-30 bp edge
 * candidates can reach is refused by name.
 */
function scanParametersFor(
  template: string,
  targetTmCelsius: number | undefined,
): PrimerBindingScanParameters {
  if (targetTmCelsius === undefined) {
    return DEFAULT_PRIMER_BINDING_SCAN_PARAMETERS;
  }
  const bound = SCIENCE_PARAMETER_LIMITS.targetTmCelsius;
  if (
    !Number.isFinite(targetTmCelsius) ||
    targetTmCelsius < bound.min ||
    targetTmCelsius > bound.max
  ) {
    throw new ScienceHandlerRejection(
      "science.pcr-primer-design.target-tm-out-of-range",
      ANNEALING_TARGET_MESSAGE,
      "$.parameters.targetTmCelsius",
    );
  }
  const reachable = reachableTmRange(template);
  const low = targetTmCelsius - PRIMER_BINDING_TM_WINDOW;
  const high = targetTmCelsius + PRIMER_BINDING_TM_WINDOW;
  if (low > reachable.max || high < reachable.min) {
    throw new ScienceHandlerRejection(
      "science.pcr-primer-design.unsatisfiable-target-tm",
      `A target Tm of ${String(targetTmCelsius)} °C is outside what this template can reach: its 18-${String(
        Math.min(PRIMER_BINDING_LENGTH_MAX, template.length),
      )} bp edge candidates run from ${reachable.min.toFixed(1)} to ${reachable.max.toFixed(1)} °C, and the requested ±${String(
        PRIMER_BINDING_TM_WINDOW,
      )} °C window misses that range`,
      "$.parameters.targetTmCelsius",
    );
  }
  return {
    ...DEFAULT_PRIMER_BINDING_SCAN_PARAMETERS,
    bindingTmMin: low,
    bindingTmMax: high,
    bindingTmTarget: targetTmCelsius,
  };
}

/**
 * Handler for `pcr-primer-design`: the flanking pair whose amplicon is the
 * template exactly. Topology is not consulted: the legacy finder walks a linear
 * residue string and both primers bind at the string's edges.
 */
export function runPcrPrimerDesign(
  parameters: PcrPrimerDesignParameters,
  inputs: readonly ScienceSequenceInput[],
): PcrPrimerDesignOutput {
  const template = requireTemplate(inputs);
  const scan = scanParametersFor(template, parameters.targetTmCelsius);
  const forwardEdge = findBindingRegion(template, true, scan);
  const reverseEdge = findBindingRegion(template, false, scan);
  const reversePrimer = reverseComplement(reverseEdge.binding);
  const reverseStart = template.length - reverseEdge.binding.length;
  return {
    forward: publishedPrimer(forwardEdge.binding, 0, forwardEdge.binding.length),
    reverse: publishedPrimer(reversePrimer, reverseStart, template.length),
    ampliconLength: template.length,
    bestEffort: !forwardEdge.exact || !reverseEdge.exact,
  };
}

/**
 * The binding-scan parameters plus the overlap fields of the legacy
 * `OverlappingPrimerParams`, after defaults are resolved.
 */
export type ResolvedOverlappingPrimerDesignParameters = PrimerBindingScanParameters & {
  readonly overlapLengthMin: number;
  readonly overlapLengthMax: number;
  readonly overlapLengthTarget: number;
  /** Independent overlap-duplex target; absent keeps the legacy binding-Tm search. */
  readonly overlapTmTarget: number | undefined;
  readonly matchOverlapTm: boolean;
  readonly phosphorylate5Prime: boolean;
  readonly circularAssembly: boolean;
  /** Exact per-part arms supplied by the caller, absent for the legacy path. */
  readonly sharedOverlapArms: readonly OverlappingPrimerSharedOverlapArm[] | undefined;
};

/** The legacy `OverlappingPrimerParams` defaults; `circular_assembly` defaults true. */
export const DEFAULT_OVERLAPPING_PRIMER_DESIGN_PARAMETERS: ResolvedOverlappingPrimerDesignParameters =
  {
    ...DEFAULT_PRIMER_BINDING_SCAN_PARAMETERS,
    overlapLengthMin: PRIMER_OVERLAP_LENGTH_MIN,
    overlapLengthMax: PRIMER_OVERLAP_LENGTH_MAX,
    overlapLengthTarget: PRIMER_OVERLAP_LENGTH_TARGET,
    overlapTmTarget: undefined,
    matchOverlapTm: false,
    phosphorylate5Prime: false,
    circularAssembly: true,
    sharedOverlapArms: undefined,
  };

type BindingWindow = Pick<
  ResolvedOverlappingPrimerDesignParameters,
  "bindingLengthMin" | "bindingLengthMax" | "bindingTmMin" | "bindingTmMax" | "bindingTmTarget"
>;
type GcWindow = Pick<
  ResolvedOverlappingPrimerDesignParameters,
  "gcMin" | "gcMax" | "matchOverlapTm" | "avoid3pGcClamp"
>;
type OverlapWindow = Pick<
  ResolvedOverlappingPrimerDesignParameters,
  | "overlapLengthMin"
  | "overlapLengthMax"
  | "overlapLengthTarget"
  | "overlapTmTarget"
  | "phosphorylate5Prime"
  | "circularAssembly"
>;

/** The binding-length and binding-Tm window, defaulting each absent bound. */
function resolveBindingWindow(parameters: OverlappingPrimerDesignParameters): BindingWindow {
  const defaults = DEFAULT_OVERLAPPING_PRIMER_DESIGN_PARAMETERS;
  return {
    bindingLengthMin: parameters.bindingLengthMin ?? defaults.bindingLengthMin,
    bindingLengthMax: parameters.bindingLengthMax ?? defaults.bindingLengthMax,
    bindingTmMin: parameters.bindingTmMin ?? defaults.bindingTmMin,
    bindingTmMax: parameters.bindingTmMax ?? defaults.bindingTmMax,
    bindingTmTarget: parameters.bindingTmTarget ?? defaults.bindingTmTarget,
  };
}

/** The GC window plus the two selection flags that constrain candidate scoring. */
function resolveGcWindow(parameters: OverlappingPrimerDesignParameters): GcWindow {
  const defaults = DEFAULT_OVERLAPPING_PRIMER_DESIGN_PARAMETERS;
  return {
    gcMin: parameters.gcMin ?? defaults.gcMin,
    gcMax: parameters.gcMax ?? defaults.gcMax,
    matchOverlapTm: parameters.matchOverlapTm ?? defaults.matchOverlapTm,
    avoid3pGcClamp: parameters.avoid3pGcClamp ?? defaults.avoid3pGcClamp,
  };
}

/**
 * The overlap-length and overlap-Tm window plus the assembly flags. `overlapTmTarget`
 * has no default: `undefined` means "no independent target".
 */
function resolveOverlapWindow(parameters: OverlappingPrimerDesignParameters): OverlapWindow {
  const defaults = DEFAULT_OVERLAPPING_PRIMER_DESIGN_PARAMETERS;
  return {
    overlapLengthMin: parameters.overlapLengthMin ?? defaults.overlapLengthMin,
    overlapLengthMax: parameters.overlapLengthMax ?? defaults.overlapLengthMax,
    overlapLengthTarget: parameters.overlapLengthTarget ?? defaults.overlapLengthTarget,
    overlapTmTarget: parameters.overlapTmTarget,
    phosphorylate5Prime: parameters.phosphorylate5Prime ?? defaults.phosphorylate5Prime,
    circularAssembly: parameters.circularAssembly ?? defaults.circularAssembly,
  };
}

function resolveOverlappingParameters(
  parameters: OverlappingPrimerDesignParameters,
): ResolvedOverlappingPrimerDesignParameters {
  return {
    ...resolveBindingWindow(parameters),
    ...resolveGcWindow(parameters),
    ...resolveOverlapWindow(parameters),
    sharedOverlapArms:
      parameters.sharedOverlapArms ??
      DEFAULT_OVERLAPPING_PRIMER_DESIGN_PARAMETERS.sharedOverlapArms,
  };
}

/** Each rule states one invariant and returns the refusal message, or `null` if it holds. */
type OverlappingParameterRule = (
  params: ResolvedOverlappingPrimerDesignParameters,
) => string | null;

function bindingLengthFloorViolation(
  params: ResolvedOverlappingPrimerDesignParameters,
): string | null {
  return params.bindingLengthMin < 2
    ? `bindingLengthMin (${String(params.bindingLengthMin)}) must be at least 2, ` +
        "the melting-temperature model's minimum"
    : null;
}

function bindingLengthOrderViolation(
  params: ResolvedOverlappingPrimerDesignParameters,
): string | null {
  return params.bindingLengthMax < params.bindingLengthMin
    ? `bindingLengthMax (${String(params.bindingLengthMax)}) is below bindingLengthMin (${String(params.bindingLengthMin)})`
    : null;
}

function bindingTmOrderViolation(params: ResolvedOverlappingPrimerDesignParameters): string | null {
  return params.bindingTmMin > params.bindingTmMax
    ? `bindingTmMin (${String(params.bindingTmMin)}) is above bindingTmMax (${String(params.bindingTmMax)})`
    : null;
}

/** The documented absolute bound for the annealing-target measurement (°C). */
const ANNEALING_TARGET_MESSAGE = "targetTmCelsius must be a number from 0 to 100";

/** The target itself, not its derived scan window, must be a supported request. */
function bindingTmBoundViolation(params: ResolvedOverlappingPrimerDesignParameters): string | null {
  const { min, max } = SCIENCE_PARAMETER_LIMITS.targetTmCelsius;
  return Number.isFinite(params.bindingTmTarget) &&
    params.bindingTmTarget >= min &&
    params.bindingTmTarget <= max
    ? null
    : ANNEALING_TARGET_MESSAGE;
}

function bindingTmTargetViolation(
  params: ResolvedOverlappingPrimerDesignParameters,
): string | null {
  const outside =
    params.bindingTmTarget < params.bindingTmMin || params.bindingTmTarget > params.bindingTmMax;
  return outside
    ? `bindingTmTarget (${String(params.bindingTmTarget)}) is outside [${String(params.bindingTmMin)}, ${String(params.bindingTmMax)}]`
    : null;
}

function gcWindowViolation(params: ResolvedOverlappingPrimerDesignParameters): string | null {
  const outside = params.gcMin < 0 || params.gcMax > 100 || params.gcMin > params.gcMax;
  return outside
    ? `the GC window [${String(params.gcMin)}, ${String(params.gcMax)}] is not an ordered subrange of [0, 100]`
    : null;
}

function overlapLengthFloorViolation(
  params: ResolvedOverlappingPrimerDesignParameters,
): string | null {
  return params.overlapLengthMin < 1
    ? `overlapLengthMin (${String(params.overlapLengthMin)}) must be at least 1`
    : null;
}

/** An overlap Tm search needs the two-base Tm floor, not the one-base overlap floor. */
function overlapTmSearchFloorViolation(
  params: ResolvedOverlappingPrimerDesignParameters,
): string | null {
  const searchesTm = params.matchOverlapTm || params.overlapTmTarget !== undefined;
  if (!searchesTm || params.overlapLengthMin >= 2) {
    return null;
  }
  return (
    `overlapLengthMin (${String(params.overlapLengthMin)}) must be at least 2 when ` +
    "matchOverlapTm or overlapTmTarget is set, the melting-temperature model's minimum"
  );
}

function overlapTmTargetViolation(
  params: ResolvedOverlappingPrimerDesignParameters,
): string | null {
  const target = params.overlapTmTarget;
  if (target === undefined) {
    return null;
  }
  if (target < PRIMER_OVERLAP_TM_TARGET_MIN || target > PRIMER_OVERLAP_TM_TARGET_MAX) {
    return (
      `overlapTmTarget (${String(target)}) is outside the supported ` +
      `[${String(PRIMER_OVERLAP_TM_TARGET_MIN)}, ${String(PRIMER_OVERLAP_TM_TARGET_MAX)}] °C range`
    );
  }
  return null;
}

function overlapLengthOrderViolation(
  params: ResolvedOverlappingPrimerDesignParameters,
): string | null {
  return params.overlapLengthMax < params.overlapLengthMin
    ? `overlapLengthMax (${String(params.overlapLengthMax)}) is below overlapLengthMin (${String(params.overlapLengthMin)})`
    : null;
}

function overlapLengthTargetViolation(
  params: ResolvedOverlappingPrimerDesignParameters,
): string | null {
  const outside =
    params.overlapLengthTarget < params.overlapLengthMin ||
    params.overlapLengthTarget > params.overlapLengthMax;
  return outside
    ? `overlapLengthTarget (${String(params.overlapLengthTarget)}) is outside [${String(params.overlapLengthMin)}, ${String(params.overlapLengthMax)}]`
    : null;
}

/** Supplied shared arms must be non-negative whole bases with one entry per part. */
function sharedOverlapArmEntriesViolation(
  params: ResolvedOverlappingPrimerDesignParameters,
): string | null {
  const arms = params.sharedOverlapArms;
  if (arms === undefined) {
    return null;
  }
  const seen = new Set<number>();
  for (const [position, arm] of arms.entries()) {
    const path = `sharedOverlapArms[${String(position)}]`;
    if (!Number.isSafeInteger(arm.fragmentIndex) || arm.fragmentIndex < 0) {
      return `${path}.fragmentIndex (${String(arm.fragmentIndex)}) must be a non-negative integer`;
    }
    if (
      !Number.isSafeInteger(arm.forwardArm) ||
      arm.forwardArm < 0 ||
      !Number.isSafeInteger(arm.reverseArm) ||
      arm.reverseArm < 0
    ) {
      return `${path} arms (${String(arm.forwardArm)}, ${String(arm.reverseArm)}) must be non-negative whole-base integers`;
    }
    if (seen.has(arm.fragmentIndex)) {
      return `${path}.fragmentIndex (${String(arm.fragmentIndex)}) repeats an earlier shared arm entry; one arm pair is allowed per fragment`;
    }
    seen.add(arm.fragmentIndex);
  }
  return null;
}

/** Evaluated in order; the first violation names the refused window. */
const OVERLAPPING_PARAMETER_RULES: readonly OverlappingParameterRule[] = [
  bindingLengthFloorViolation,
  bindingLengthOrderViolation,
  bindingTmOrderViolation,
  bindingTmBoundViolation,
  bindingTmTargetViolation,
  gcWindowViolation,
  overlapLengthFloorViolation,
  overlapTmSearchFloorViolation,
  overlapTmTargetViolation,
  overlapLengthOrderViolation,
  overlapLengthTargetViolation,
  sharedOverlapArmEntriesViolation,
];

/**
 * The semantic range check the legacy dataclass never performed: a window whose
 * bounds are reversed, a length below the shared melting-temperature model's
 * two-base floor, or a target outside its window cannot be honoured, so the
 * request is refused by name instead of silently scanning nothing, ignoring the
 * target, or surfacing the melting-temperature operation's rejection.
 */
function overlappingParameterError(
  params: ResolvedOverlappingPrimerDesignParameters,
): string | null {
  for (const rule of OVERLAPPING_PARAMETER_RULES) {
    const message = rule(params);
    if (message !== null) {
      return message;
    }
  }
  return null;
}

function requireOverlappingFragment(
  input: ScienceSequenceInput | undefined,
  index: number,
  bindingLengthMin: number,
): string {
  const path = `$.inputs[${String(index)}]`;
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.too-few-fragments",
      "Overlapping primer design expects at least two ordered fragment inputs",
      "$.inputs",
    );
  }
  if (input.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.unsupported-molecule",
      `Fragment ${String(index + 1)} must be DNA, received ${input.molecule}`,
      `${path}.molecule`,
    );
  }
  const residues = input.residues.toUpperCase();
  const ambiguous = firstAmbiguousBase(residues);
  if (ambiguous !== null) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.non-acgt",
      `Fragment ${String(index + 1)} residue ${JSON.stringify(ambiguous.base)} at index ${String(ambiguous.position)} ` +
        "is not A, C, G or T; the legacy tm() 0.0 sentinel silently degrades an ambiguous fragment, so it is rejected",
      `${path}.residues`,
    );
  }
  if (residues.length < bindingLengthMin) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.fragment-too-short",
      `Fragment ${String(index + 1)} of ${String(residues.length)} bp is below the minimum binding length of ` +
        `${String(bindingLengthMin)} bp`,
      `${path}.residues`,
    );
  }
  return residues;
}

/** Leading/trailing edge of a fragment, guarding the legacy `[-0:]` whole-string slice. */
function leadingBases(sequence: string, length: number): string {
  return length <= 0 ? "" : sequence.slice(0, length);
}

function trailingBases(sequence: string, length: number): string {
  return length <= 0 ? "" : sequence.slice(-length);
}

/**
 * Legacy `_best_overlap_length`: the overlap whose Tm is nearest the reference
 * Tm. The reference is the independent `overlapTmTarget` when the caller set
 * one, otherwise the forward binding region's Tm exactly as the legacy search
 * does.
 */
function bestOverlapLength(
  fragments: readonly string[],
  index: number,
  forwardBinding: string,
  params: ResolvedOverlappingPrimerDesignParameters,
): number {
  const count = fragments.length;
  const previous = fragments[(index - 1 + count) % count] ?? "";
  const referenceTmCelsius = params.overlapTmTarget ?? bindingTm(forwardBinding);
  let best = params.overlapLengthTarget;
  let bestDiff = Number.POSITIVE_INFINITY;
  // Every length past the previous fragment's end yields the same whole-fragment
  // candidate, so stopping there cannot change the choice; it also keeps a large
  // caller-supplied overlapLengthMax from forcing a needlessly long Tm loop.
  const lastLength = Math.min(
    params.overlapLengthMax,
    Math.max(params.overlapLengthMin, previous.length),
  );
  for (let length = params.overlapLengthMin; length <= lastLength; length += 1) {
    const candidate = trailingBases(previous, length);
    if (candidate.length === 0) {
      continue;
    }
    const diff = Math.abs(bindingTm(candidate) - referenceTmCelsius);
    // Strictly lower keeps the shorter overlap, matching legacy's `<`.
    if (diff < bestDiff) {
      best = length;
      bestDiff = diff;
    }
  }
  return best;
}

/**
 * The 5' tail's annealing-duplex Tm, or 0 when the tail is too short for the
 * model (empty, or a single base). A 1 bp tail can only arise from a caller's
 * sub-two-base length window, and the model's two-base floor would otherwise
 * reject a request it previously answered.
 */
function overlapTm(tail: string): number {
  return tail.length < 2 ? 0 : bindingTm(tail);
}

function publishedOverlappingPrimer(
  name: string,
  sequence: string,
  bindingRegion: string,
  bindingStart: number,
  bindingEnd: number,
  tail: string,
  phosphorylated5Prime: boolean,
): OverlappingPrimerDesignPrimer {
  return {
    name,
    sequence,
    bindingRegion,
    bindingStart,
    bindingEnd,
    tail,
    overlapLength: tail.length,
    tmCelsius: bindingTm(bindingRegion),
    overlapTmCelsius: overlapTm(tail),
    gcPercent: gcPercent(sequence),
    phosphorylated5Prime,
  };
}

/**
 * Append the missing half of a split restriction site to the requested
 * primers. A forward request restores the half downstream of the top-strand
 * nick; a reverse request restores the upstream half written on the primer's
 * own strand. `tail`, `overlapLength`, `overlapTmCelsius` and the binding span
 * stay exactly as designed: the extension is additive and only changes
 * `sequence`, `siteExtension` and the literal `gcPercent`.
 *
 * Every refusal names the request that cannot be honoured: an index outside the
 * output, the same fragment/primer twice, a recognition string the half-site
 * arithmetic cannot read, a cut that does not split the site, and a tail that
 * does not end with the half the site search says that flank already carries.
 */
/** The pair a request names, or the refusal that says why no such pair exists. */
function returnedPair(
  request: OverlappingPrimerSiteRegeneration,
  index: number,
  primers: readonly OverlappingPrimerDesignPair[],
): OverlappingPrimerDesignPair {
  const path = `$.parameters.regenerateSites[${String(index)}]`;
  if (
    !Number.isSafeInteger(request.fragmentIndex) ||
    request.fragmentIndex < 0 ||
    request.fragmentIndex >= primers.length
  ) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.regeneration-out-of-range",
      `regenerateSites[${String(index)}] names fragment ${String(request.fragmentIndex)}, but the design returned ${String(primers.length)} fragments (0-based indexes 0 to ${String(primers.length - 1)})`,
      `${path}.fragmentIndex`,
    );
  }
  const pair = primers[request.fragmentIndex];
  if (pair === undefined) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.regeneration-out-of-range",
      `regenerateSites[${String(index)}] names fragment ${String(request.fragmentIndex)}, which the design did not return`,
      path,
    );
  }
  return pair;
}

/** One primer can restore only one site, so the fragment/primer pair is claimed once. */
function claimRegenerationKey(
  request: OverlappingPrimerSiteRegeneration,
  index: number,
  seen: Set<string>,
): void {
  const key = `${String(request.fragmentIndex)}:${request.primer}`;
  if (seen.has(key)) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.duplicate-regeneration",
      `regenerateSites requests fragment ${String(request.fragmentIndex)}'s ${request.primer} primer more than once; one primer can restore only one site`,
      `$.parameters.regenerateSites[${String(index)}]`,
    );
  }
  seen.add(key);
}

/** The recognition site must be A/C/G/T and the nick must fall inside it. */
function requireRestorableSite(request: OverlappingPrimerSiteRegeneration, index: number): void {
  const path = `$.parameters.regenerateSites[${String(index)}]`;
  const recognition = request.recognition;
  if (!/^[ACGT]+$/.test(recognition)) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.degenerate-recognition",
      `Recognition ${JSON.stringify(recognition)} is not an uppercase A/C/G/T string; a degenerate site has no single top-strand occurrence to split at the nick`,
      `${path}.recognition`,
    );
  }
  if (
    !Number.isSafeInteger(request.cutOffset) ||
    request.cutOffset < 1 ||
    request.cutOffset >= recognition.length
  ) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.cut-outside-site",
      `cutOffset ${String(request.cutOffset)} does not split a ${String(recognition.length)} bp recognition site; the nick must lie inside it (1 to ${String(recognition.length - 1)}), because a cut outside the site cannot be restored by half-site logic`,
      `${path}.cutOffset`,
    );
  }
}

/**
 * The primer with the missing half-site appended between tail and binding region.
 * A forward request restores the downstream half on the top strand; a reverse
 * request restores the upstream half written on its own strand.
 */
function extendPrimer(
  request: OverlappingPrimerSiteRegeneration,
  pair: OverlappingPrimerDesignPair,
  index: number,
): OverlappingPrimerDesignPrimer {
  const forward = request.primer === "forward";
  const primer = forward ? pair.forward : pair.reverse;
  const recognition = request.recognition;
  const upstreamHalf = recognition.slice(0, request.cutOffset);
  const downstreamHalf = recognition.slice(request.cutOffset);
  const expectedTailEnd = forward ? upstreamHalf : reverseComplement(downstreamHalf);
  if (!primer.tail.endsWith(expectedTailEnd)) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.tail-mismatch",
      `Fragment ${String(request.fragmentIndex)}'s ${request.primer} tail ${JSON.stringify(primer.tail)} does not end with ${JSON.stringify(expectedTailEnd)}, the half ${recognition} keeps on that flank of the nick; the overlap was not taken from that side of the cut, so adding the other half would not restore the site`,
      `$.parameters.regenerateSites[${String(index)}].recognition`,
    );
  }
  const extension = forward ? downstreamHalf : reverseComplement(upstreamHalf);
  const sequence = primer.tail + extension + primer.bindingRegion;
  return {
    ...primer,
    sequence,
    siteExtension: extension,
    gcPercent: gcPercent(sequence),
  };
}

/** Replace exactly the requested primer of the named pair. */
function withRegeneratedPrimer(
  entry: OverlappingPrimerDesignPair,
  position: number,
  request: OverlappingPrimerSiteRegeneration,
  extended: OverlappingPrimerDesignPrimer,
): OverlappingPrimerDesignPair {
  if (position !== request.fragmentIndex) {
    return entry;
  }
  return request.primer === "forward"
    ? { ...entry, forward: extended }
    : { ...entry, reverse: extended };
}

function applySiteRegeneration(
  primers: readonly OverlappingPrimerDesignPair[],
  requests: readonly OverlappingPrimerSiteRegeneration[],
): readonly OverlappingPrimerDesignPair[] {
  const seen = new Set<string>();
  let next = primers;
  for (const [index, request] of requests.entries()) {
    const pair = returnedPair(request, index, next);
    claimRegenerationKey(request, index, seen);
    requireRestorableSite(request, index);
    const extended = extendPrimer(request, pair, index);
    next = next.map((entry, position) => withRegeneratedPrimer(entry, position, request, extended));
  }
  return next;
}

/** A junction has an upstream neighbour to copy from: always on a circle. */
function hasUpstreamNeighbour(
  params: ResolvedOverlappingPrimerDesignParameters,
  index: number,
): boolean {
  return params.circularAssembly || index > 0;
}

/** A junction has a downstream neighbour to copy from: always on a circle. */
function hasDownstreamNeighbour(
  params: ResolvedOverlappingPrimerDesignParameters,
  index: number,
  count: number,
): boolean {
  return params.circularAssembly || index < count - 1;
}

/**
 * Shared arm entries must name an input fragment and cannot request a tail from
 * a neighbour a linear free end does not have. Refuse by name instead of
 * letting the free-end branch silently publish an empty tail.
 */
function requireSharedArmsInRange(
  params: ResolvedOverlappingPrimerDesignParameters,
  count: number,
): void {
  const arms = params.sharedOverlapArms;
  if (arms === undefined) {
    return;
  }
  for (const [position, arm] of arms.entries()) {
    const path = `$.parameters.sharedOverlapArms[${String(position)}]`;
    if (arm.fragmentIndex >= count) {
      throw new ScienceHandlerRejection(
        "science.overlapping-primer-design.invalid-parameters",
        `sharedOverlapArms[${String(position)}].fragmentIndex (${String(arm.fragmentIndex)}) is outside the input fragments 0..${String(count - 1)}`,
        `${path}.fragmentIndex`,
      );
    }
    if (!hasUpstreamNeighbour(params, arm.fragmentIndex) && arm.forwardArm !== 0) {
      throw new ScienceHandlerRejection(
        "science.overlapping-primer-design.invalid-parameters",
        `sharedOverlapArms[${String(position)}].forwardArm (${String(arm.forwardArm)}) requests a tail on linear fragment ${String(arm.fragmentIndex + 1)}, the first part; a linear free end has no previous neighbour to copy from`,
        `${path}.forwardArm`,
      );
    }
    if (!hasDownstreamNeighbour(params, arm.fragmentIndex, count) && arm.reverseArm !== 0) {
      throw new ScienceHandlerRejection(
        "science.overlapping-primer-design.invalid-parameters",
        `sharedOverlapArms[${String(position)}].reverseArm (${String(arm.reverseArm)}) requests a tail on linear fragment ${String(arm.fragmentIndex + 1)}, the last part; a linear free end has no next neighbour to copy from`,
        `${path}.reverseArm`,
      );
    }
  }
}

/** The chosen arm length: an Tm-nearest search only where a junction exists. */
function overlapLengthFor(
  fragments: readonly string[],
  index: number,
  forwardBinding: string,
  params: ResolvedOverlappingPrimerDesignParameters,
): number {
  const searchesOverlap = params.matchOverlapTm || params.overlapTmTarget !== undefined;
  return searchesOverlap && hasUpstreamNeighbour(params, index)
    ? bestOverlapLength(fragments, index, forwardBinding, params)
    : params.overlapLengthTarget;
}

/**
 * A requested tail must be copied in full. The legacy `slice` silently shortens
 * an arm when its neighbour is shorter than the requested length, publishing a
 * shorter tail under the requested name. A junction that actually requests a
 * tail therefore refuses by name instead: the requested length, the available
 * bases and both fragments are stated. A linear free end requests no tail at
 * all and never reaches this check.
 */
function requireNeighbourSuppliesOverlap(
  fragments: readonly string[],
  neighbourIndex: number,
  fragmentIndex: number,
  side: "forward" | "reverse",
  requested: number,
): void {
  const available = fragments[neighbourIndex]?.length ?? 0;
  if (available >= requested) return;
  throw new ScienceHandlerRejection(
    "science.overlapping-primer-design.overlap-length-shortfall",
    `Fragment ${String(fragmentIndex + 1)}'s ${side} tail requests ${String(requested)} bp from neighbour fragment ${String(neighbourIndex + 1)} of ${String(available)} bp at that junction; the requested length is refused rather than published as a shorter arm`,
    `$.inputs[${String(neighbourIndex)}].residues`,
  );
}

/** The exact arm override for one part, or `undefined` to keep the legacy path. */
function sharedArmFor(
  params: ResolvedOverlappingPrimerDesignParameters,
  index: number,
): OverlappingPrimerSharedOverlapArm | undefined {
  return params.sharedOverlapArms?.find((arm) => arm.fragmentIndex === index);
}

/** The two overlap lengths for one part: exact supplied arms or the legacy window. */
function fragmentOverlapLengths(
  fragments: readonly string[],
  index: number,
  forwardBinding: string,
  params: ResolvedOverlappingPrimerDesignParameters,
  sharedArm: OverlappingPrimerSharedOverlapArm | undefined,
): { readonly forward: number; readonly reverse: number } {
  if (sharedArm !== undefined) {
    // A supplied pair replaces both window lengths and skips the Tm search.
    return { forward: sharedArm.forwardArm, reverse: sharedArm.reverseArm };
  }
  // Without an override both sides use the single window-derived length.
  const window = overlapLengthFor(fragments, index, forwardBinding, params);
  return { forward: window, reverse: window };
}

/** One fragment's forward/reverse pair, tails copied from its neighbours. */
function designFragmentPair(
  fragments: readonly string[],
  residues: string,
  index: number,
  params: ResolvedOverlappingPrimerDesignParameters,
): OverlappingPrimerDesignPair {
  const count = fragments.length;
  const forwardBinding = findBindingRegion(residues, true, params).binding;
  const { forward: forwardLength, reverse: reverseLength } = fragmentOverlapLengths(
    fragments,
    index,
    forwardBinding,
    params,
    sharedArmFor(params, index),
  );
  const previousIndex = (index - 1 + count) % count;
  const nextIndex = (index + 1) % count;
  if (hasUpstreamNeighbour(params, index)) {
    requireNeighbourSuppliesOverlap(fragments, previousIndex, index, "forward", forwardLength);
  }
  if (hasDownstreamNeighbour(params, index, count)) {
    requireNeighbourSuppliesOverlap(fragments, nextIndex, index, "reverse", reverseLength);
  }
  const forwardTail = hasUpstreamNeighbour(params, index)
    ? trailingBases(fragments[previousIndex] ?? "", forwardLength)
    : "";
  const reverseBinding = reverseComplement(findBindingRegion(residues, false, params).binding);
  const reverseTail = hasDownstreamNeighbour(params, index, count)
    ? reverseComplement(leadingBases(fragments[nextIndex] ?? "", reverseLength))
    : "";
  return {
    index,
    forward: publishedOverlappingPrimer(
      `fragment_${String(index + 1)}_forward`,
      forwardTail + forwardBinding,
      forwardBinding,
      0,
      forwardBinding.length,
      forwardTail,
      params.phosphorylate5Prime,
    ),
    reverse: publishedOverlappingPrimer(
      `fragment_${String(index + 1)}_reverse`,
      reverseTail + reverseBinding,
      reverseBinding,
      residues.length - reverseBinding.length,
      residues.length,
      reverseTail,
      params.phosphorylate5Prime,
    ),
  };
}

/**
 * GX3 — design pairs only for the fragments that are actually amplified.
 *
 * Neighbour homology is still read from the full ordered fragment list, so a
 * direct part supplies the arm at a junction without receiving a primer pair.
 * The returned pairs keep their original fragment indexes; the caller maps
 * them back to its own rows. An index outside the list, a duplicate or an
 * empty target list is refused by name instead of silently omitting a needed
 * pair. `regenerateSites` still names original fragment indexes and is remapped
 * to the emitted list, so a site request for a direct fragment is impossible.
 */
export function designRequiredOverlappingPrimerPairs(
  parameters: OverlappingPrimerDesignParameters,
  inputs: readonly ScienceSequenceInput[],
  requiredIndices: readonly number[],
): OverlappingPrimerDesignOutput {
  const params = resolveOverlappingParameters(parameters);
  const parameterError = overlappingParameterError(params);
  if (parameterError !== null) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.invalid-parameters",
      parameterError,
      "$.parameters",
    );
  }
  if (inputs.length < 2) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.too-few-fragments",
      `Overlapping primer design expects at least two ordered fragments, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  if (
    requiredIndices.length === 0 ||
    requiredIndices.some(
      (index, position) =>
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= inputs.length ||
        requiredIndices.indexOf(index) !== position,
    )
  ) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.invalid-targets",
      `requiredTargets must be a non-empty list of distinct fragment indexes in 0..${String(
        inputs.length - 1,
      )}, received ${JSON.stringify(requiredIndices)}`,
      "$.parameters.requiredTargets",
    );
  }
  requireSharedArmsInRange(params, inputs.length);
  const fragments = inputs.map((input, index) =>
    requireOverlappingFragment(input, index, params.bindingLengthMin),
  );
  const primers = requiredIndices.map((index) =>
    designFragmentPair(fragments, fragments[index] ?? "", index, params),
  );
  const regeneration = parameters.regenerateSites;
  if (regeneration === undefined || regeneration.length === 0) return { primers };
  const mapped = regeneration.map((request) => {
    const position = requiredIndices.indexOf(request.fragmentIndex);
    if (position < 0) {
      throw new ScienceHandlerRejection(
        "science.overlapping-primer-design.regeneration-out-of-range",
        `regenerateSites names fragment ${String(
          request.fragmentIndex,
        )}, which is not a required PCR target and therefore has no emitted pair`,
        "$.parameters.regenerateSites",
      );
    }
    return { ...request, fragmentIndex: position };
  });
  return { primers: applySiteRegeneration(primers, mapped) };
}

/**
 * Handler for `overlapping-primer-design`: one forward/reverse pair per
 * fragment, in input order, each carrying the 5' homology arm copied from the
 * adjacent fragment. Inputs are never reordered or reverse-complemented; the
 * caller orders the vector first and supplies each fragment on the strand the
 * assembly uses, exactly as the legacy `design_overlapping_primers` does.
 *
 * For a circular assembly the first forward tail wraps from the last fragment
 * and the last reverse tail wraps from the first; for a linear assembly those
 * two tails are empty. `matchOverlapTm` searches the overlap-length window for
 * the arm whose Tm is nearest the forward binding Tm; an `overlapTmTarget`
 * makes that independent target the reference instead, and either one enables
 * the search. Without both, the target length is used. Note the length chosen
 * for a junction is applied to both of its primers, so the reverse primer's
 * published `overlapTmCelsius` is its own tail's Tm (the leading end of the
 * same neighbour), which can differ slightly from the forward arm's.
 * `bindingStart`/`bindingEnd` always describe the top-strand
 * span, so a reverse primer's published `bindingRegion` is the reverse
 * complement of that span, as the legacy builder received it.
 *
 * `regenerateSites` adds the half of a restriction site that a cut left on the
 * vector. The recognition sequence is split at the top-strand nick, so the
 * flank the overlap was copied from already ends with one half and the amplicon
 * needs the other; `applySiteRegeneration` appends it between the tail and the
 * binding region and publishes it as `siteExtension`. Without the parameter the
 * answer is byte-identical to the legacy design.
 */
export function runOverlappingPrimerDesign(
  parameters: OverlappingPrimerDesignParameters,
  inputs: readonly ScienceSequenceInput[],
): OverlappingPrimerDesignOutput {
  const params = resolveOverlappingParameters(parameters);
  const parameterError = overlappingParameterError(params);
  if (parameterError !== null) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.invalid-parameters",
      parameterError,
      "$.parameters",
    );
  }
  if (inputs.length < 2) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.too-few-fragments",
      `Overlapping primer design expects at least two ordered fragments, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  requireSharedArmsInRange(params, inputs.length);
  const fragments = inputs.map((input, index) =>
    requireOverlappingFragment(input, index, params.bindingLengthMin),
  );
  const primers = fragments.map((residues, index) =>
    designFragmentPair(fragments, residues, index, params),
  );
  const regeneration = parameters.regenerateSites;
  return {
    primers:
      regeneration === undefined || regeneration.length === 0
        ? primers
        : applySiteRegeneration(primers, regeneration),
  };
}

/**
 * GX5 — the actual shared terminal length two prepared parts already have.
 * The search is exact and longest-first: a suffix of the left part equals a
 * prefix of the right part. It never treats a serialized circular origin as a
 * free end, because the caller supplies already prepared parts.
 */
function nativeSharedLength(left: string, right: string): number {
  const maximum = Math.min(left.length, right.length);
  for (let length = maximum; length > 0; length -= 1) {
    if (left.endsWith(right.slice(0, length))) return length;
  }
  return 0;
}

export interface SharedOverlapRequest {
  /** All prepared parts in assembly order, including direct parts. */
  readonly fragments: readonly string[];
  /** The indexes of the parts whose primers may be changed; one is enough. */
  readonly requiredIndices: readonly number[];
  /**
   * Requested shared terminal length at every physical junction. Native
   * homology already longer than this is reported as achieved and kept.
   */
  readonly requestedShared: number;
  /**
   * A circular science result supplies a closing join from the last part back
   * to the first. Absent means linear: the two ends are free and no closing
   * junction is considered, so no arm is added at either free end.
   */
  readonly circular?: boolean;
  /** Additive alias for `circular`, matching the science topology vocabulary. */
  readonly topology?: "linear" | "circular";
}

export interface SharedOverlapAllocation {
  readonly fragmentIndex: number;
  /** Bases copied from the previous neighbour onto the forward primer. */
  readonly forwardArm: number;
  /** Bases copied from the next neighbour onto the reverse primer. */
  readonly reverseArm: number;
  /** Largest achieved shared length at a physical junction this part touches. */
  readonly achievedShared: number;
}

/** An internal adjacency or, only for a circular request, the closing join. */
interface SharedOverlapJunction {
  readonly from: number;
  readonly to: number;
  readonly closure: boolean;
}

function sharedJunctions(fragments: readonly string[], circular: boolean): SharedOverlapJunction[] {
  const junctions: SharedOverlapJunction[] = [];
  for (let from = 0; from + 1 < fragments.length; from += 1) {
    junctions.push({ from, to: from + 1, closure: false });
  }
  if (circular) {
    junctions.push({ from: fragments.length - 1, to: 0, closure: true });
  }
  return junctions;
}

/**
 * Allocate a shared overlap target over the physical adjacencies of one
 * assembly. Every consecutive pair is a junction; a circular request adds the
 * last/first closing junction, while a linear request leaves both ends free.
 * The requested length applies at each junction, whatever the PCR/direct mix:
 * two PCR sides split the requested target (an odd base goes upstream), one PCR
 * side supplies all of it, and two direct sides can only keep their native
 * homology. A direct part is never given an arm. When native homology already
 * meets the target it is kept and reported as achieved, never trimmed; when it
 * covers only part of the target, the arms still total the whole requested
 * length because the native bases sit inside that shared span, not beside it.
 *
 * A target that cannot be met is refused by name: direct/direct distinctions
 * and a mutable side too short to copy the requested bases are named separately
 * from an invalid request. Achieved is `max(native, requested)` at every
 * junction of a feasible request.
 */
// eslint-disable-next-line complexity, project/cognitive-complexity -- R1: one target is checked across every physical junction with two allocation capacities per junction; splitting would duplicate the allocation
export function planSharedOverlapArms(
  request: SharedOverlapRequest,
): readonly SharedOverlapAllocation[] {
  const { fragments, requiredIndices, requestedShared } = request;
  const malformedTopology =
    (request.circular !== undefined && typeof request.circular !== "boolean") ||
    (request.topology !== undefined &&
      request.topology !== "linear" &&
      request.topology !== "circular") ||
    (request.circular !== undefined &&
      request.topology !== undefined &&
      request.circular !== (request.topology === "circular"));
  if (
    !Number.isSafeInteger(requestedShared) ||
    requestedShared <= 0 ||
    fragments.length < 2 ||
    requiredIndices.length === 0 ||
    malformedTopology ||
    requiredIndices.some(
      (index, position) =>
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= fragments.length ||
        requiredIndices.indexOf(index) !== position,
    )
  ) {
    throw new ScienceHandlerRejection(
      "science.overlapping-primer-design.invalid-shared-target",
      "A shared overlap request needs distinct required fragment indexes, a positive whole-base target, and a linear or circular topology",
      "$.parameters.sharedOverlap",
    );
  }
  const circular = request.circular ?? request.topology === "circular";
  const required = new Set(requiredIndices);
  type MutableAllocation = {
    readonly fragmentIndex: number;
    forwardArm: number;
    reverseArm: number;
    achievedShared: number;
  };
  const allocations = new Map<number, MutableAllocation>();
  for (const index of requiredIndices) {
    allocations.set(index, {
      fragmentIndex: index,
      forwardArm: 0,
      reverseArm: 0,
      achievedShared: 0,
    });
  }
  const reportAchieved = (index: number, achieved: number): void => {
    const allocation = allocations.get(index);
    if (allocation !== undefined)
      allocation.achievedShared = Math.max(allocation.achievedShared, achieved);
  };

  for (const junction of sharedJunctions(fragments, circular)) {
    const from = fragments[junction.from] ?? "";
    const to = fragments[junction.to] ?? "";
    const native = nativeSharedLength(from, to);
    const join = `${String(junction.from)} to ${String(junction.to)} (${junction.closure ? "closure" : "internal"})`;
    if (native >= requestedShared) {
      reportAchieved(junction.from, native);
      reportAchieved(junction.to, native);
      continue;
    }
    const fromMutable = required.has(junction.from);
    const toMutable = required.has(junction.to);
    if (!fromMutable && !toMutable) {
      throw new ScienceHandlerRejection(
        "science.overlapping-primer-design.shared-overlap-infeasible",
        `Junction ${join} joins two direct parts with ${String(native)} shared bases; the requested ${String(
          requestedShared,
        )} bp target cannot be met without mutating direct DNA`,
        "$.parameters.sharedOverlap",
      );
    }
    const armTotal = requestedShared;
    // The upstream reverse primer copies from `to`'s leading bases; the
    // downstream forward primer copies from `from`'s trailing bases.
    const fromCapacity = fromMutable ? to.length : 0;
    const toCapacity = toMutable ? from.length : 0;
    if (fromCapacity + toCapacity < armTotal) {
      throw new ScienceHandlerRejection(
        "science.overlapping-primer-design.shared-overlap-infeasible",
        `Junction ${join} has ${String(native)} native bases; its mutable sides can copy at most ${String(
          fromCapacity + toCapacity,
        )}, so the requested ${String(requestedShared)} bp target cannot be met`,
        "$.parameters.sharedOverlap",
      );
    }
    let upstream = fromMutable && toMutable ? Math.ceil(armTotal / 2) : fromMutable ? armTotal : 0;
    let downstream = armTotal - upstream;
    // An asymmetric split keeps the target when one neighbour is too short to
    // donate its half; the summed capacity check above guarantees the move.
    if (upstream > fromCapacity) {
      downstream += upstream - fromCapacity;
      upstream = fromCapacity;
    }
    if (downstream > toCapacity) {
      upstream += downstream - toCapacity;
      downstream = toCapacity;
    }
    const fromAllocation = allocations.get(junction.from);
    const toAllocation = allocations.get(junction.to);
    if (fromAllocation !== undefined) fromAllocation.reverseArm += upstream;
    if (toAllocation !== undefined) toAllocation.forwardArm += downstream;
    reportAchieved(junction.from, requestedShared);
    reportAchieved(junction.to, requestedShared);
  }
  return requiredIndices.map(
    (index) =>
      allocations.get(index) ?? {
        fragmentIndex: index,
        forwardArm: 0,
        reverseArm: 0,
        achievedShared: 0,
      },
  );
}
