/**
 * Gibson PCR planning on the original source molecule.
 *
 * Two scientifically exact designs live here, and both are verified against the
 * molecule the user actually has, never against a pre-sliced fragment:
 *
 * - **Vector inverse PCR** (`planGibsonVectorPcr`): a circular vector whose
 *   selected region leaves the molecule. The forward primer anneals on the top
 *   strand starting at the first kept base after the removed arc (the junction),
 *   the reverse primer anneals on the bottom strand ending at the removed arc's
 *   start, and both binding sites are published in source coordinates. The pair
 *   is re-amplified against the original circle and the product must equal the
 *   planned backbone byte for byte. Passing `removed: null` designs the
 *   whole-vector PCR case at one junction with the same machinery.
 * - **Insert PCR** (`planInsertPcr`): a region of a linear or circular source.
 *   The physical primer pair always amplifies that region from the source; the
 *   row's orientation only decides how the double-stranded product is labelled.
 *   The 5' homology tails are carried verbatim, and the oriented product must
 *   equal the assembly input byte for byte.
 *
 * Every failure is named: template validity, region validity, primer
 * specificity, amplification, planned-backbone identity and assembly-input
 * identity are separate codes. An equal-length product that differs in one base
 * is refused by the identity gates, never accepted because the lengths agree.
 *
 * The PCR model itself is `pcr-amplification` (`pcr.ts`): an exact 3'-anchored
 * footprint, the longest terminal match, and exactly one product. This module
 * only chooses the binding window and maps the answer back to source
 * coordinates.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { reverseComplement, sliceRegion } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import { runPcrAmplification } from "./pcr.js";
import { PRIMER_TM_NA_MILLIMOLAR, PRIMER_TM_OLIGO_NANOMOLAR } from "./primer-binding-sites.js";
import { findPrimerAnnealingSites } from "./primer-annealing.js";
import {
  PRIMER_BINDING_LENGTH_MAX,
  PRIMER_BINDING_LENGTH_MIN,
  PRIMER_BINDING_TM_WINDOW,
  PRIMER_GC_CLAMP_RUN,
  PRIMER_GC_MAX,
  PRIMER_GC_MIN,
  SCIENCE_PARAMETER_LIMITS,
} from "./primer-design.js";
import { runMeltingTemperature } from "./thermo.js";

/** The guide's default primer binding target (°C). */
const GIBSON_PCR_DEFAULT_TARGET_TM = 60;

/** A template as the source molecule: topology matters to the PCR model. */
interface GibsonPcrTemplate {
  /** The source molecule's residues, top strand, 5' to 3'. */
  readonly residues: string;
  readonly topology: "linear" | "circular";
}

/**
 * A half-open span in the source molecule's frame, 0-based. `start >= end`
 * removes (or selects) an arc that crosses the origin of a circular molecule.
 */
interface GibsonPcrSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * Why one candidate was selected. `target` means it met every requested rule;
 * `fallback` names the rule that failed and carries the achieved values so a
 * caller can explain the real cause. This is a diagnostic about candidate
 * selection, not a claim about experimental reaction yield or success.
 */
interface GibsonPcrSelectionReason {
  readonly kind: "target" | "fallback";
  readonly cause: "tm" | "gc" | "clamp" | "uniqueness" | null;
  readonly requestedTmCelsius: number;
  readonly achievedTmCelsius: number;
  readonly requestedGcRange: { readonly min: number; readonly max: number };
  readonly achievedGcPercent: number;
}

/** One designed primer with its source-coordinate footprint. */
export interface GibsonPcrPrimer {
  readonly name: string;
  /** The full synthesized primer, 5' to 3', including any 5' tail. */
  readonly sequence: string;
  /** The annealing region written 5' to 3' in primer orientation. */
  readonly bindingRegion: string;
  /** The top-strand bases the primer anneals, 5' to 3'. */
  readonly templateBinding: string;
  /** The 5' bases that do not anneal to the source. */
  readonly tail: string;
  /** The template strand the primer reads: `+` top, `-` bottom. */
  readonly strand: "+" | "-";
  /** 0-based start of the footprint on the top strand. */
  readonly bindingStart: number;
  /** 0-based half-open end; `end <= start` means a circular origin wrap. */
  readonly bindingEnd: number;
  readonly annealedLength: number;
  /** Nearest-neighbour Tm of the annealing duplex at primer conditions. */
  readonly tmCelsius: number;
  /** Tm of the 5' tail, or null when the tail is shorter than two bases. */
  readonly overlapTmCelsius: number | null;
  /** Literal G/C percentage of the full primer. */
  readonly gcPercent: number;
  /**
   * Additive diagnostic: why this annealing region was chosen. Optional so an
   * existing typed fixture or caller still compiles; every science-produced
   * primer publishes it.
   */
  readonly selection?: GibsonPcrSelectionReason;
}

/** One PCR product with the source region it came from. */
interface GibsonPcrAmplicon {
  readonly residues: string;
  readonly length: number;
  /** 0-based start of the amplified source region on the top strand. */
  readonly sourceStart: number;
  /** 0-based half-open end; `end <= start` means a circular origin wrap. */
  readonly sourceEnd: number;
  readonly wraps: boolean;
}

/** One named refusal. `code` is stable; `message` is the user-facing sentence. */
interface GibsonPcrFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  /** Present when a candidate was chosen but the specificity gate refused it. */
  readonly selection?: GibsonPcrSelectionReason;
}

/** The vector request. `retained` is the planned backbone, junction first. */
interface GibsonVectorPcrRequest {
  /** The original molecule, before any slicing or rotation. */
  readonly template: GibsonPcrTemplate;
  /** The assembly input the PCR product must equal. */
  readonly retained: string;
  /** The arc that leaves the molecule, or null for whole-vector PCR. */
  readonly removed: GibsonPcrSpan | null;
  /** The source position the backbone opens at; derived when omitted. */
  readonly junction?: number;
  /** The vector row's orientation; `-` labels the same dsDNA product reversed. */
  readonly orientation?: "+" | "-";
  readonly targetTmCelsius?: number;
  readonly bindingLengthMin?: number;
  readonly bindingLengthMax?: number;
}

export interface GibsonVectorPcrPlan {
  readonly kind: "inverse-pcr" | "whole-vector-pcr";
  readonly templateLength: number;
  /** The 0-based source position the backbone opens at. */
  readonly junction: number;
  readonly removed: GibsonPcrSpan | null;
  readonly retainedLength: number;
  readonly forward: GibsonPcrPrimer;
  readonly reverse: GibsonPcrPrimer;
  /** The oriented amplicon; equals the assembly input. */
  readonly amplicon: GibsonPcrAmplicon;
  /** The physical product's top strand, before the row's orientation is applied. */
  readonly product: string;
  /** True when the binding window fell back to the nearest Tm candidate. */
  readonly bestEffort: boolean;
}

type GibsonVectorPcrOutcome =
  | { readonly ok: true; readonly plan: GibsonVectorPcrPlan }
  | GibsonPcrFailure;

/** The insert request: a source region plus the assembly-frame homology tails. */
interface GibsonInsertPcrRequest {
  /** The original molecule the region belongs to. */
  readonly template: GibsonPcrTemplate;
  /** The row's region in source coordinates. */
  readonly region: GibsonPcrSpan;
  /** The row's orientation in the assembly. */
  readonly orientation: "+" | "-";
  /** The 5' homology tail that must lead the assembly input. */
  readonly forwardTail: string;
  /** The 5' homology tail that must close the assembly input (primer frame). */
  readonly reverseTail: string;
  /** The assembly input the oriented product must equal. */
  readonly expected: string;
  readonly targetTmCelsius?: number;
  readonly bindingLengthMin?: number;
  readonly bindingLengthMax?: number;
}

interface GibsonInsertPcrPlan {
  readonly orientation: "+" | "-";
  readonly forward: GibsonPcrPrimer;
  readonly reverse: GibsonPcrPrimer;
  /** The oriented amplicon; equals the assembly input. */
  readonly amplicon: GibsonPcrAmplicon;
  /** The physical product's top strand, before the row's orientation is applied. */
  readonly product: string;
  readonly bestEffort: boolean;
}

type GibsonInsertPcrOutcome =
  | { readonly ok: true; readonly plan: GibsonInsertPcrPlan }
  | GibsonPcrFailure;

function failure(code: string, message: string): GibsonPcrFailure {
  return { ok: false, code, message };
}

/** A request whose template is upper-case, so the exact search reads every base. */
function withUppercaseTemplate<T extends { readonly template: GibsonPcrTemplate }>(request: T): T {
  return {
    ...request,
    template: { ...request.template, residues: request.template.residues.toUpperCase() },
  };
}

/** A template base the shared Tm model accepts; nothing else can be designed. */
function isAcgt(residues: string): boolean {
  return /^[ACGT]+$/.test(residues.toUpperCase());
}

function templateFailure(template: GibsonPcrTemplate): GibsonPcrFailure | null {
  if (template.residues.length === 0) {
    return failure(
      "science.gibson-pcr.template-empty",
      "The source molecule has no residues, so no primer can anneal to it",
    );
  }
  if (!isAcgt(template.residues)) {
    return failure(
      "science.gibson-pcr.template-not-acgt",
      "The source molecule contains bases outside A/C/G/T; primer Tm and the exact annealing model need an unambiguous DNA sequence",
    );
  }
  return null;
}

/** A 0-based position folded into the molecule, or null when it is not one. */
function foldedPosition(value: number, size: number): number | null {
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return value % size;
}

/** The number of bases a half-open span covers, wrap included. */
function spanLength(span: GibsonPcrSpan, size: number): number {
  return span.start < span.end ? span.end - span.start : size - span.start + span.end;
}

/** The kept backbone of a circular molecule, junction first. */
function backboneOf(residues: string, removed: GibsonPcrSpan): string {
  if (removed.start < removed.end) {
    return `${residues.slice(removed.end)}${residues.slice(0, removed.start)}`;
  }
  return residues.slice(removed.end, removed.start);
}

/** Rotate a circular molecule so `position` is the first base. */
function rotate(residues: string, position: number): string {
  return `${residues.slice(position)}${residues.slice(0, position)}`;
}

interface PreparedVector {
  readonly kind: "inverse-pcr" | "whole-vector-pcr";
  readonly removed: GibsonPcrSpan | null;
  readonly junction: number;
  readonly retained: string;
  readonly orientation: "+" | "-";
}

function invalidSpan(span: GibsonPcrSpan, size: number): boolean {
  return (
    !Number.isSafeInteger(span.start) ||
    !Number.isSafeInteger(span.end) ||
    span.start < 0 ||
    span.start >= size ||
    span.end <= 0 ||
    span.end > size ||
    span.start === span.end
  );
}

function prepareRemovedVector(
  request: GibsonVectorPcrRequest,
  size: number,
): PreparedVector | GibsonPcrFailure {
  const removed = request.removed;
  if (removed === null) {
    return failure(
      "science.gibson-pcr.invalid-region",
      "A replacement preparation needs the span it removes; whole-vector PCR names a junction instead",
    );
  }
  if (invalidSpan(removed, size)) {
    return failure(
      "science.gibson-pcr.invalid-region",
      `The removed span ${String(removed.start)}-${String(
        removed.end,
      )} is not a non-empty half-open range inside the ${String(size)} residue vector`,
    );
  }
  if (spanLength(removed, size) >= size) {
    return failure(
      "science.gibson-pcr.region-covers-template",
      "The removed span covers the whole circular vector, so no backbone is left to amplify",
    );
  }
  return {
    kind: "inverse-pcr",
    removed,
    junction: removed.end % size,
    retained: orientedRetained(backboneOf(request.template.residues, removed), request.orientation),
    orientation: request.orientation ?? "+",
  };
}

function prepareVector(request: GibsonVectorPcrRequest): PreparedVector | GibsonPcrFailure {
  const templateFailureValue = templateFailure(request.template);
  if (templateFailureValue !== null) return templateFailureValue;
  if (request.template.topology !== "circular") {
    return failure(
      "science.gibson-pcr.template-not-circular",
      "A vector PCR preparation amplifies a circular template; use the linear vector directly or select a region of a circular one",
    );
  }
  const size = request.template.residues.length;
  const prepared =
    request.removed === null ? wholeVector(request, size) : prepareRemovedVector(request, size);
  if (!("kind" in prepared)) return prepared;
  const backbone = verifyBackbone(request.retained, prepared.retained);
  return backbone === null ? prepared : backbone;
}

function wholeVector(
  request: GibsonVectorPcrRequest,
  size: number,
): PreparedVector | GibsonPcrFailure {
  const requested = request.junction;
  const junction = requested === undefined ? null : foldedPosition(requested, size);
  if (junction === null) {
    return failure(
      "science.gibson-pcr.invalid-junction",
      "Whole-vector PCR needs a non-negative source position to open the circle at",
    );
  }
  return {
    kind: "whole-vector-pcr",
    removed: null,
    junction,
    retained: orientedRetained(rotate(request.template.residues, junction), request.orientation),
    orientation: request.orientation ?? "+",
  };
}

/** The backbone as the assembly input labels it: the chosen strand's sequence. */
function orientedRetained(retained: string, orientation: "+" | "-" | undefined): string {
  return orientation === "-" ? reverseComplement(retained) : retained;
}

/** The consistent backbone, or the refusal that says the plan does not match. */
function verifyBackbone(planned: string, derived: string): GibsonPcrFailure | null {
  if (planned.toUpperCase() === derived.toUpperCase()) return null;
  return failure(
    "science.gibson-pcr.backbone-mismatch",
    `The planned backbone does not equal the source's kept arc: ${differenceText(
      derived,
      planned,
    )}; the removed span and the planned backbone must describe the same molecule`,
  );
}

/** One sentence naming how two sequences differ; never accepts equal length. */
function differenceText(expected: string, actual: string): string {
  const left = expected.toUpperCase();
  const right = actual.toUpperCase();
  if (left.length !== right.length) {
    return `the product is ${String(right.length)} bp and the planned molecule is ${String(
      left.length,
    )} bp`;
  }
  const index = firstDifference(left, right);
  return `both sequences are ${String(
    left.length,
  )} bp but they differ at position ${String(index + 1)} (${left.charAt(
    index,
  )} versus ${right.charAt(index)})`;
}

function firstDifference(left: string, right: string): number {
  for (let index = 0; index < left.length; index += 1) {
    if (left.charAt(index) !== right.charAt(index)) return index;
  }
  return left.length;
}

/**
 * The identity gate every Gibson PCR product passes. Equal length alone is
 * never identity: a product that differs in one base is refused by name.
 */
export function verifyGibsonPcrProduct(
  expected: string,
  product: string,
): { readonly ok: true } | GibsonPcrFailure {
  if (expected.toUpperCase() === product.toUpperCase()) return { ok: true };
  return failure(
    "science.gibson-pcr.amplicon-identity",
    `The amplified product does not equal the planned molecule: ${differenceText(
      expected,
      product,
    )}; an equal-length product that is not byte-identical is refused`,
  );
}

interface BindingChoice {
  /** The top-strand footprint, 5' to 3'. */
  readonly region: string;
  readonly tmCelsius: number;
  /** True when the region met the Tm/GC/clamp rules at its intended site alone. */
  readonly exact: boolean;
  /** True when the region anneals at its intended site alone. */
  readonly unique: boolean;
  /** True when the written primer ends in a too-long G/C run. */
  readonly clamp: boolean;
  /** Literal G/C percentage of the top-strand region the search scored. */
  readonly gcPercent: number;
}

/** A candidate plus the reason it was selected. */
type SelectedBinding = BindingChoice & { readonly selection: GibsonPcrSelectionReason };

function bindingTm(region: string): number {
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
        residues: region,
      },
    ],
  );
  return celsius;
}

function gcPercentOf(region: string): number {
  let gc = 0;
  for (const base of region) {
    if (base === "G" || base === "C") gc += 1;
  }
  return (gc / region.length) * 100;
}

/** More than five identical G/C at the primer's 3' end is a clamp the model rejects. */
function hasThreePrimeGcRun(primer: string): boolean {
  const last = primer.charAt(primer.length - 1);
  if (last !== "G" && last !== "C") return false;
  let run = 0;
  for (let index = primer.length - 1; index >= 0 && primer.charAt(index) === last; index -= 1) {
    run += 1;
    if (run > PRIMER_GC_CLAMP_RUN) return true;
  }
  return false;
}

function regionAt(
  residues: string,
  start: number,
  length: number,
  circular: boolean,
): string | null {
  const size = residues.length;
  if (length <= 0 || length > size || !Number.isSafeInteger(start) || start < 0) return null;
  if (!circular && start + length > size) return null;
  return sliceRegion(residues, start, length, circular);
}

function qualifies(choice: BindingChoice, primer: string, target: number): boolean {
  const gc = gcPercentOf(choice.region);
  return (
    Math.abs(choice.tmCelsius - target) <= PRIMER_BINDING_TM_WINDOW &&
    gc >= PRIMER_GC_MIN &&
    gc <= PRIMER_GC_MAX &&
    !hasThreePrimeGcRun(primer)
  );
}

function scoreOf(choice: BindingChoice, primer: string, target: number): number {
  const gc = gcPercentOf(choice.region);
  const clamp = hasThreePrimeGcRun(primer) ? 1000 : 0;
  const gcPenalty = gc >= PRIMER_GC_MIN && gc <= PRIMER_GC_MAX ? 0 : 100;
  return Math.abs(choice.tmCelsius - target) + clamp + gcPenalty;
}

/** The top-strand start for one candidate length, or null past a linear end. */
type StartForLength = (length: number) => number | null;

/** True when the candidate's intended start is its only exact site at that length. */
type IntendedSiteUnique = (region: string, start: number) => boolean;

function evaluateCandidate(
  residues: string,
  start: number,
  length: number,
  circular: boolean,
): BindingChoice | null {
  const region = regionAt(residues, start, length, circular);
  if (region === null || !isAcgt(region)) return null;
  return {
    region,
    tmCelsius: bindingTm(region),
    exact: false,
    unique: false,
    clamp: false,
    gcPercent: gcPercentOf(region),
  };
}

interface BindingLimits {
  readonly target: number;
  readonly min: number;
  readonly max: number;
}

interface ArmSearch {
  bestUnique: BindingChoice | null;
  bestUniqueScore: number;
  bestAny: BindingChoice | null;
  bestAnyScore: number;
}

/**
 * Fold one arm into the search state. Returns true when the arm is both unique
 * and inside the Tm/GC rules, which ends the search. A repeated arm may still
 * become the nearest fallback only when no unique arm exists at all.
 */
function foldArm(
  search: ArmSearch,
  choice: BindingChoice,
  primer: string,
  target: number,
  unique: boolean,
): boolean {
  const score = scoreOf(choice, primer, target);
  if (unique && qualifies(choice, primer, target)) return true;
  const scored: BindingChoice = {
    ...choice,
    exact: false,
    unique,
    clamp: hasThreePrimeGcRun(primer),
  };
  if (unique && score < search.bestUniqueScore) {
    search.bestUniqueScore = score;
    search.bestUnique = scored;
  }
  if (score < search.bestAnyScore) {
    search.bestAnyScore = score;
    search.bestAny = scored;
  }
  return false;
}

/**
 * Name the one rule the selected candidate failed. The order follows the
 * legacy fallback score: clamp first (penalty 1000), then GC (penalty 100),
 * then Tm; a candidate with no unique site is a uniqueness fallback regardless
 * of its other measurements. A target hit has no cause.
 */
function selectionFor(choice: BindingChoice, target: number): GibsonPcrSelectionReason {
  let cause: GibsonPcrSelectionReason["cause"] = null;
  if (!choice.exact) {
    if (!choice.unique) {
      cause = "uniqueness";
    } else if (choice.clamp) {
      cause = "clamp";
    } else if (choice.gcPercent < PRIMER_GC_MIN || choice.gcPercent > PRIMER_GC_MAX) {
      cause = "gc";
    } else {
      cause = "tm";
    }
  }
  return {
    kind: choice.exact ? "target" : "fallback",
    cause,
    requestedTmCelsius: target,
    achievedTmCelsius: choice.tmCelsius,
    requestedGcRange: { min: PRIMER_GC_MIN, max: PRIMER_GC_MAX },
    achievedGcPercent: choice.gcPercent,
  };
}

/**
 * The shortest binding window in `[min, max]` that meets the Tm, GC and clamp
 * rules *and* anneals at its intended site alone. A candidate that meets the
 * Tm rules but is repeated elsewhere is skipped, so a longer unique arm within
 * the window can still answer; when no unique candidate exists the nearest
 * candidate is returned and the downstream specificity gate names the refusal.
 *
 * The returned `exact` flag says whether the Tm rules answered or the legacy
 * nearest-Tm fallback did.
 */
function chooseBinding(
  residues: string,
  startFor: StartForLength,
  strand: "+" | "-",
  circular: boolean,
  limits: BindingLimits,
  isUnique: IntendedSiteUnique,
): SelectedBinding | null {
  const last = Math.min(limits.max, residues.length);
  const search: ArmSearch = {
    bestUnique: null,
    bestUniqueScore: Number.POSITIVE_INFINITY,
    bestAny: null,
    bestAnyScore: Number.POSITIVE_INFINITY,
  };
  for (let length = limits.min; length <= last; length += 1) {
    const start = startFor(length);
    if (start === null) continue;
    const choice = evaluateCandidate(residues, start, length, circular);
    if (choice === null) continue;
    const primer = strand === "+" ? choice.region : reverseComplement(choice.region);
    if (foldArm(search, choice, primer, limits.target, isUnique(choice.region, start))) {
      const met: BindingChoice = {
        ...choice,
        exact: true,
        unique: true,
        clamp: hasThreePrimeGcRun(primer),
      };
      return { ...met, selection: selectionFor(met, limits.target) };
    }
  }
  const chosen = search.bestUnique ?? search.bestAny;
  return chosen === null ? null : { ...chosen, selection: selectionFor(chosen, limits.target) };
}

interface AnnealProbe {
  readonly label: string;
  readonly sequence: string;
  readonly strand: "+" | "-";
  readonly expectedStart: number;
  /** The selection facts of the primer being checked, when it was designed. */
  readonly selection?: GibsonPcrSelectionReason;
}

/** Every exact site of `primer` on its intended strand, at the full primer length. */
function exactAnnealSites(
  residues: string,
  topology: "linear" | "circular",
  primer: string,
  strand: "+" | "-",
) {
  return findPrimerAnnealingSites({
    primer,
    template: residues,
    topology,
    strands: strand === "+" ? "forward" : "reverse",
    minimumAnnealedBases: primer.length,
    matchMode: "exact",
  }).filter((site) => site.annealedLength === primer.length);
}

/**
 * True when the intended footprint is the primer's only exact site. The
 * candidate search uses this before accepting an arm, so a repeated short
 * candidate cannot hide a longer unique one that is still inside the window.
 */
function intendedSiteUnique(
  residues: string,
  topology: "linear" | "circular",
  region: string,
  strand: "+" | "-",
  expectedStart: number,
): boolean {
  const primer = strand === "+" ? region : reverseComplement(region);
  const sites = exactAnnealSites(residues, topology, primer, strand);
  return sites.length === 1 && sites[0]?.start === expectedStart;
}

/**
 * The primer must anneal exactly once, on the intended strand, at the
 * coordinate the design claims. Anything else is the named specificity or
 * binding refusal, never a silently accepted primer.
 */
function checkAnneal(
  residues: string,
  topology: "linear" | "circular",
  probe: AnnealProbe,
): GibsonPcrFailure | null {
  const sites = exactAnnealSites(residues, topology, probe.sequence, probe.strand);
  if (sites.length === 0) {
    return failure(
      "science.gibson-pcr.primer-not-annealed",
      `${probe.label} has no exact binding site on the source molecule, so the design cannot be amplified`,
    );
  }
  if (sites.length > 1) {
    const positions = sites.map((site) => String(site.start + 1)).join(", ");
    const named = failure(
      "science.gibson-pcr.primer-not-unique",
      `${probe.label} anneals at ${String(
        sites.length,
      )} sites on the source (1-based ${positions}); Gibson PCR needs one specific product, so a repeated binding site is refused`,
    );
    return probe.selection === undefined ? named : { ...named, selection: probe.selection };
  }
  const only = sites[0];
  if (only === undefined || only.start !== probe.expectedStart) {
    return failure(
      "science.gibson-pcr.primer-binding-mismatch",
      `${probe.label} does not bind at source position ${String(
        probe.expectedStart + 1,
      )}; the planned region and the designed primer disagree`,
    );
  }
  return null;
}

/**
 * The physical PCR product, or the named amplification refusal the handler raised.
 *
 * Only the designed annealing regions enter the PCR engine: a non-annealing 5'
 * tail can coincidentally match the circular template base just upstream of a
 * binding site, and the 3'-anchored search would count it as extra annealing.
 * The designed tails are applied to the core product afterwards.
 */
function amplifyOn(
  template: GibsonPcrTemplate,
  forward: GibsonPcrPrimer,
  reverse: GibsonPcrPrimer,
): { readonly ok: true; readonly product: string } | GibsonPcrFailure {
  const input: ScienceSequenceInput = {
    kind: "sequence",
    molecule: "dna",
    topology: template.topology,
    strandedness: "double",
    residues: template.residues,
  };
  try {
    const output = runPcrAmplification(
      {
        forwardPrimer: forward.bindingRegion,
        reversePrimer: reverse.bindingRegion,
        circular: template.topology === "circular",
      },
      [input],
    );
    return {
      ok: true,
      product: `${forward.tail}${output.product}${reverseComplement(reverse.tail)}`,
    };
  } catch (error) {
    if (error instanceof ScienceHandlerRejection) {
      return failure(
        "science.gibson-pcr.amplification-failed",
        `The primer pair does not amplify one product from the source molecule (${error.code}): ${error.message}`,
      );
    }
    throw error;
  }
}

interface PrimerRequest {
  readonly name: string;
  readonly strand: "+" | "-";
  readonly choice: SelectedBinding;
  readonly bindingStart: number;
  readonly tail: string;
}

function primerPlan(residues: string, request: PrimerRequest): GibsonPcrPrimer {
  const size = residues.length;
  const bindingRegion =
    request.strand === "+" ? request.choice.region : reverseComplement(request.choice.region);
  const sequence = request.tail + bindingRegion;
  const rawEnd = request.bindingStart + request.choice.region.length;
  const bindingEnd = rawEnd > size ? rawEnd - size : rawEnd;
  return {
    name: request.name,
    sequence,
    bindingRegion,
    templateBinding: request.choice.region,
    tail: request.tail,
    strand: request.strand,
    bindingStart: request.bindingStart,
    bindingEnd,
    annealedLength: request.choice.region.length,
    tmCelsius: bindingTm(bindingRegion),
    overlapTmCelsius: request.tail.length < 2 ? null : bindingTm(request.tail),
    gcPercent: gcPercentOf(sequence),
    selection: request.choice.selection,
  };
}

interface DesignedPair {
  readonly forward: GibsonPcrPrimer;
  readonly reverse: GibsonPcrPrimer;
  readonly bestEffort: boolean;
}

/** The annealing-target bound check, one rule per named refusal. */
function targetLimitFailure(target: number): GibsonPcrFailure | null {
  const limits = SCIENCE_PARAMETER_LIMITS.targetTmCelsius;
  if (Number.isFinite(target) && target >= limits.min && target <= limits.max) return null;
  return failure(
    "science.gibson-pcr.unsupported-target-tm",
    `targetTmCelsius (${String(target)}) is outside the supported [${String(limits.min)}, ${String(limits.max)}] °C range`,
  );
}

/** The binding-window bound check, one rule per named refusal. */
function bindingLimitFailure(min: number, max: number): GibsonPcrFailure | null {
  const limits = SCIENCE_PARAMETER_LIMITS.bindingLength;
  const inRange =
    Number.isSafeInteger(min) &&
    Number.isSafeInteger(max) &&
    min >= limits.min &&
    max <= limits.max &&
    min <= max;
  if (inRange) return null;
  return failure(
    "science.gibson-pcr.unsupported-binding-length",
    `the binding window [${String(min)}, ${String(max)}] is not an ordered whole-base range inside [${String(limits.min)}, ${String(limits.max)}]`,
  );
}

/**
 * Resolve and check the annealing request against the one documented bound set.
 * An unsupported target or binding window is refused by name rather than
 * silently scanned with no candidates or answered with an unrelated fallback.
 */
function limitsOf(request: {
  readonly targetTmCelsius?: number;
  readonly bindingLengthMin?: number;
  readonly bindingLengthMax?: number;
}): BindingLimits | GibsonPcrFailure {
  const target = request.targetTmCelsius ?? GIBSON_PCR_DEFAULT_TARGET_TM;
  const min = request.bindingLengthMin ?? PRIMER_BINDING_LENGTH_MIN;
  const max = request.bindingLengthMax ?? PRIMER_BINDING_LENGTH_MAX;
  return targetLimitFailure(target) ?? bindingLimitFailure(min, max) ?? { target, min, max };
}

function unsatisfiable(label: string): GibsonPcrFailure {
  return failure(
    "science.gibson-pcr.primer-unsatisfiable",
    `No ${label} binding window of A/C/G/T bases fits the template, so no specific primer can be designed`,
  );
}

function designVectorPair(
  template: GibsonPcrTemplate,
  prepared: PreparedVector,
  limits: BindingLimits,
): DesignedPair | GibsonPcrFailure {
  const residues = template.residues;
  const size = residues.length;
  const reverseEnd = prepared.removed === null ? prepared.junction : prepared.removed.start;
  const forwardChoice = chooseBinding(
    residues,
    () => prepared.junction,
    "+",
    true,
    limits,
    (region, start) => intendedSiteUnique(residues, "circular", region, "+", start),
  );
  if (forwardChoice === null) return unsatisfiable("forward");
  const reverseChoice = chooseBinding(
    residues,
    (length) => (((reverseEnd - length) % size) + size) % size,
    "-",
    true,
    limits,
    (region, start) => intendedSiteUnique(residues, "circular", region, "-", start),
  );
  if (reverseChoice === null) return unsatisfiable("reverse");
  const forwardStart = prepared.junction;
  const reverseBindingStart = (((reverseEnd - reverseChoice.region.length) % size) + size) % size;
  const forward = primerPlan(residues, {
    name: "vector_forward",
    strand: "+",
    choice: forwardChoice,
    bindingStart: forwardStart,
    tail: "",
  });
  const reverse = primerPlan(residues, {
    name: "vector_reverse",
    strand: "-",
    choice: reverseChoice,
    bindingStart: reverseBindingStart,
    tail: "",
  });
  const forwardCheck = checkAnneal(residues, "circular", {
    label: "The vector forward primer",
    sequence: forward.bindingRegion,
    strand: "+",
    expectedStart: forwardStart,
    ...(forward.selection === undefined ? {} : { selection: forward.selection }),
  });
  if (forwardCheck !== null) return forwardCheck;
  const reverseCheck = checkAnneal(residues, "circular", {
    label: "The vector reverse primer",
    sequence: reverse.bindingRegion,
    strand: "-",
    expectedStart: reverseBindingStart,
    ...(reverse.selection === undefined ? {} : { selection: reverse.selection }),
  });
  if (reverseCheck !== null) return reverseCheck;
  return {
    forward,
    reverse,
    bestEffort: !forwardChoice.exact || !reverseChoice.exact,
  };
}

function vectorAmplicon(
  product: string,
  prepared: PreparedVector,
  forward: GibsonPcrPrimer,
  reverse: GibsonPcrPrimer,
): GibsonPcrAmplicon {
  const oriented = orientedProduct(product, prepared.orientation);
  const sourceStart = forward.bindingStart;
  const sourceEnd = reverse.bindingEnd;
  return {
    residues: oriented,
    length: oriented.length,
    sourceStart,
    sourceEnd,
    wraps: sourceEnd <= sourceStart,
  };
}

/**
 * Design, amplify and verify a vector PCR preparation against the original
 * circular molecule. `removed: null` is whole-vector PCR at `junction`; a span
 * is inverse PCR, and the product is the kept backbone rotated to the junction.
 */
export function planGibsonVectorPcr(request: GibsonVectorPcrRequest): GibsonVectorPcrOutcome {
  const normalised = withUppercaseTemplate(request);
  const prepared = prepareVector(normalised);
  if ("ok" in prepared) return prepared;
  const limits = limitsOf(normalised);
  if ("ok" in limits) return limits;
  const designed = designVectorPair(normalised.template, prepared, limits);
  if ("ok" in designed) return designed;
  const amplified = amplifyOn(normalised.template, designed.forward, designed.reverse);
  if (!amplified.ok) return amplified;
  const product = amplified.product;
  const oriented = orientedProduct(product, prepared.orientation);
  const identity = verifyGibsonPcrProduct(prepared.retained, oriented);
  if (!identity.ok) return identity;
  return {
    ok: true,
    plan: {
      kind: prepared.kind,
      templateLength: normalised.template.residues.length,
      junction: prepared.junction,
      removed: prepared.removed,
      retainedLength: prepared.retained.length,
      forward: designed.forward,
      reverse: designed.reverse,
      amplicon: vectorAmplicon(product, prepared, designed.forward, designed.reverse),
      product,
      bestEffort: designed.bestEffort,
    },
  };
}

/**
 * The assembly input an insert PCR must produce: the oriented source region
 * between the 5' forward tail and the reverse complement of the reverse tail.
 * The one rule every caller (and the planner's own identity gate) shares.
 */
export function expectedInsertPcrProduct(
  sourceRegion: string,
  orientation: "+" | "-",
  forwardTail: string,
  reverseTail: string,
): string {
  const oriented = orientation === "+" ? sourceRegion : reverseComplement(sourceRegion);
  return `${forwardTail}${oriented}${reverseComplement(reverseTail)}`;
}

interface PreparedInsert {
  readonly region: GibsonPcrSpan;
  readonly source: string;
  readonly orientation: "+" | "-";
  readonly expected: string;
  readonly sourceForwardTail: string;
  readonly sourceReverseTail: string;
}

function validAcgtTail(tail: string): boolean {
  return /^[ACGT]*$/.test(tail.toUpperCase());
}

/** The region refusal for an insert, or null when it is a readable span. */
function insertRegionFailure(
  request: GibsonInsertPcrRequest,
  size: number,
  circular: boolean,
): GibsonPcrFailure | null {
  if (invalidSpan(request.region, size)) {
    return failure(
      "science.gibson-pcr.invalid-region",
      `The selected region ${String(request.region.start)}-${String(
        request.region.end,
      )} is not a non-empty half-open range inside the ${String(size)} residue source`,
    );
  }
  if (!circular && request.region.start >= request.region.end) {
    return failure(
      "science.gibson-pcr.region-wraps-linear-source",
      "A linear source cannot amplify a region that crosses its end; select one contiguous region",
    );
  }
  return null;
}

/** The tail refusal for an insert, or null when both tails are plain DNA. */
function insertTailFailure(request: GibsonInsertPcrRequest): GibsonPcrFailure | null {
  if (validAcgtTail(request.forwardTail) && validAcgtTail(request.reverseTail)) return null;
  return failure(
    "science.gibson-pcr.invalid-tail",
    "The 5' homology tails must be A/C/G/T bases only; a tail is copied into the PCR product and cannot carry another code",
  );
}

function sourceRegion(request: GibsonInsertPcrRequest, circular: boolean): string {
  const size = request.template.residues.length;
  if (!circular) return request.template.residues.slice(request.region.start, request.region.end);
  const length = spanLength(request.region, size);
  return sliceRegion(request.template.residues, request.region.start, length, true);
}

function prepareInsert(request: GibsonInsertPcrRequest): PreparedInsert | GibsonPcrFailure {
  const templateFailureValue = templateFailure(request.template);
  if (templateFailureValue !== null) return templateFailureValue;
  const size = request.template.residues.length;
  const circular = request.template.topology === "circular";
  const regionFailure = insertRegionFailure(request, size, circular);
  if (regionFailure !== null) return regionFailure;
  const tailFailure = insertTailFailure(request);
  if (tailFailure !== null) return tailFailure;
  const source = sourceRegion(request, circular);
  const expected = expectedInsertPcrProduct(
    source,
    request.orientation,
    request.forwardTail,
    request.reverseTail,
  );
  if (expected.toUpperCase() !== request.expected.toUpperCase()) {
    return failure(
      "science.gibson-pcr.input-mismatch",
      `The assembly input does not equal the selected region plus its tails: ${differenceText(
        expected,
        request.expected,
      )}`,
    );
  }
  // The physical PCR always reads the source region top strand, so a reversed
  // row swaps which homology tail each physical primer carries. The molecule is
  // unchanged; only the strand labelling of the double-stranded product flips.
  return {
    region: request.region,
    source,
    orientation: request.orientation,
    expected,
    sourceForwardTail: request.orientation === "+" ? request.forwardTail : request.reverseTail,
    sourceReverseTail: request.orientation === "+" ? request.reverseTail : request.forwardTail,
  };
}

function designInsertPair(
  request: GibsonInsertPcrRequest,
  prepared: PreparedInsert,
  limits: BindingLimits,
): DesignedPair | GibsonPcrFailure {
  const residues = request.template.residues;
  const size = residues.length;
  const circular = request.template.topology === "circular";
  const start = prepared.region.start;
  const end = prepared.region.end;
  const forwardChoice = chooseBinding(
    residues,
    () => start,
    "+",
    circular,
    limits,
    (region, candidateStart) =>
      intendedSiteUnique(residues, request.template.topology, region, "+", candidateStart),
  );
  if (forwardChoice === null) return unsatisfiable("forward");
  const reverseChoice = chooseBinding(
    residues,
    (length) => (circular ? (((end - length) % size) + size) % size : end - length),
    "-",
    circular,
    limits,
    (region, candidateStart) =>
      intendedSiteUnique(residues, request.template.topology, region, "-", candidateStart),
  );
  if (reverseChoice === null) return unsatisfiable("reverse");
  const reverseBindingStart = circular
    ? (((end - reverseChoice.region.length) % size) + size) % size
    : end - reverseChoice.region.length;
  const forward = primerPlan(residues, {
    name: "insert_forward",
    strand: "+",
    choice: forwardChoice,
    bindingStart: start,
    tail: prepared.sourceForwardTail,
  });
  const reverse = primerPlan(residues, {
    name: "insert_reverse",
    strand: "-",
    choice: reverseChoice,
    bindingStart: reverseBindingStart,
    tail: prepared.sourceReverseTail,
  });
  const forwardCheck = checkAnneal(residues, request.template.topology, {
    label: `The forward primer for the region at ${String(start + 1)}`,
    sequence: forward.bindingRegion,
    strand: "+",
    expectedStart: start,
    ...(forward.selection === undefined ? {} : { selection: forward.selection }),
  });
  if (forwardCheck !== null) return forwardCheck;
  const reverseCheck = checkAnneal(residues, request.template.topology, {
    label: `The reverse primer for the region ending at ${String(end)}`,
    sequence: reverse.bindingRegion,
    strand: "-",
    expectedStart: reverseBindingStart,
    ...(reverse.selection === undefined ? {} : { selection: reverse.selection }),
  });
  if (reverseCheck !== null) return reverseCheck;
  return {
    forward,
    reverse,
    bestEffort: !forwardChoice.exact || !reverseChoice.exact,
  };
}

function orientedProduct(product: string, orientation: "+" | "-"): string {
  return orientation === "+" ? product : reverseComplement(product);
}

function insertAmplicon(
  prepared: PreparedInsert,
  product: string,
  forward: GibsonPcrPrimer,
  reverse: GibsonPcrPrimer,
): GibsonPcrAmplicon {
  const oriented = orientedProduct(product, prepared.orientation);
  return {
    residues: oriented,
    length: oriented.length,
    sourceStart: forward.bindingStart,
    sourceEnd: reverse.bindingEnd,
    wraps: reverse.bindingEnd <= forward.bindingStart,
  };
}

/**
 * Design, amplify and verify an insert PCR against its source molecule.
 *
 * The binding sites are chosen from the source at the region's own coordinates,
 * never from a pre-sliced fragment; the 5' tails are carried into the product;
 * and the oriented product must equal the assembly input byte for byte.
 */
export function planInsertPcr(request: GibsonInsertPcrRequest): GibsonInsertPcrOutcome {
  const normalised = withUppercaseTemplate(request);
  const prepared = prepareInsert(normalised);
  if ("ok" in prepared) return prepared;
  const limits = limitsOf(normalised);
  if ("ok" in limits) return limits;
  const designed = designInsertPair(normalised, prepared, limits);
  if ("ok" in designed) return designed;
  const amplified = amplifyOn(normalised.template, designed.forward, designed.reverse);
  if (!amplified.ok) return amplified;
  const amplicon = insertAmplicon(prepared, amplified.product, designed.forward, designed.reverse);
  const identity = verifyGibsonPcrProduct(prepared.expected, amplicon.residues);
  if (!identity.ok) return identity;
  return {
    ok: true,
    plan: {
      orientation: prepared.orientation,
      forward: designed.forward,
      reverse: designed.reverse,
      amplicon,
      product: amplified.product,
      bestEffort: designed.bestEffort,
    },
  };
}
