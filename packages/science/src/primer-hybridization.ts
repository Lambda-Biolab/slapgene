/**
 * `primer-hybridization`: standalone Add Primer analysis.
 *
 * A primer is one full 5'-to-3' oligonucleotide whose 5' end may carry bases
 * that do not anneal (a restriction site, a codon, a short feature). By default
 * the annealed portion is the longest 3'-terminal region that occurs on one
 * template strand, exactly the rule `pcr.ts` applies to a PCR primer; the shared
 * search lives in `primer-annealing.ts`. `anchoring: "5-prime"` in the request
 * mirrors it: the annealed portion is the longest 5'-terminal region and the
 * nonannealing bases are the 3' suffix. This handler publishes that split per
 * binding site: the full primer's length and GC once, and per site the annealed
 * region, the nonannealing extension, the top-strand footprint, the annealed Tm
 * and the coordinates.
 *
 * Both frozen mismatch policies run through the shared anchored search. `exact`
 * is the literal PCR rule; `single-isolated` admits exactly one unpaired base
 * strictly inside the annealed region (anchor base and region far edge both
 * paired, the extension never counted), and publishes each unpaired base in
 * `mismatches`. An imperfect site has no validated nearest-neighbour Tm, so it
 * keeps `tmCelsius: null` / `tmStatus: "unknown"`; the exact anneal's Tm is never
 * borrowed. There is no implicit annealing minimum:
 * `minimumAnnealedBases` comes from the request, so the PCR 13-base floor cannot
 * leak into Add Primer. Salt and oligo concentrations must be positive; a
 * non-positive value is a named rejection, never a silently unevaluable Tm.
 *
 * The Tm floor is honest about eligibility. With `minimumTmCelsius === null`
 * every qualifying site is published, an unknown Tm is shown as `unknown` and no
 * floor diagnostic is emitted. With a numeric floor a site whose `tmStatus` is
 * `"unknown"` (an unevaluable anneal or any unpaired base) is dropped and named
 * once in the aggregate `tm-unknown-excluded` warning; it is never kept as if it
 * passed. Exact sites with an evaluated Tm keep the plain floor comparison.
 *
 * On a circular template a full-turn anneal (`annealedLength` equals the template
 * length) is canonicalized to a single site per strand at `[0, size)`: every
 * matcher start is the same physical placement, and publishing them separately
 * would read as zero-length spans. An anneal longer than one turn is excluded
 * with a warning because it has no bounded span.
 *
 * Output is deterministic and value-only: no document, no I/O, and every caveat
 * (an empty candidate set, an unknown Tm excluded by the floor, an absent
 * preferred site, a circular candidate too long to express) is a warning
 * diagnostic on a successful result, never a fabricated site.
 */
import { diagnostic, type Diagnostic, type ScienceSequenceInput } from "@slapgene/core";

import { reverseComplement } from "./dna.js";
import { ScienceHandlerRejection, ScienceHandlerResult, withScienceDiagnostics } from "./engine.js";
import type {
  PrimerHybridizationMismatch,
  PrimerHybridizationOutput,
  PrimerHybridizationParameters,
  PrimerHybridizationPreferredSite,
  PrimerHybridizationSite,
} from "./operations.js";
import {
  findPrimerAnnealingSites,
  type PrimerAnnealingMismatch,
  type PrimerAnnealingSite,
} from "./primer-annealing.js";
import { runMeltingTemperature } from "./thermo.js";

const PREFIX = "science.primer-hybridization";
/** The same alphabet rule `primer-binding-sites` applies to a primer. */
const IUPAC_DNA = /^[ACGTRYSWKMBDHVN]+$/;
/** Only a plain oligo has a nearest-neighbour Tm in the existing model. */
const CONCRETE_DNA = /^[ACGT]+$/;
/** Exact matching publishes no unpaired base; the array is immutable and shared. */
const NO_MISMATCHES: readonly PrimerHybridizationMismatch[] = [];

/** One candidate after its Tm was evaluated, before filtering and publication. */
interface EvaluatedSite {
  readonly annealing: PrimerAnnealingSite;
  readonly tmCelsius: number | null;
}

function requireTemplate(inputs: readonly ScienceSequenceInput[]): ScienceSequenceInput {
  const template = inputs[0];
  if (inputs.length !== 1 || template === undefined) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.input-count`,
      `Primer hybridization expects exactly one template input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  if (template.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      `${PREFIX}.unsupported-molecule`,
      `Primer hybridization requires a DNA template, received ${template.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  return template;
}

function requirePrimer(raw: string): string {
  if (raw.length === 0) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.empty-primer`,
      "Primer hybridization requires a non-empty primer",
      "$.parameters.primer",
    );
  }
  const primer = raw.toUpperCase();
  if (!IUPAC_DNA.test(primer)) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.non-dna-primer`,
      `Primer ${JSON.stringify(raw)} contains a non-DNA character; only A, C, G, T and the IUPAC ambiguity codes are accepted`,
      "$.parameters.primer",
    );
  }
  return primer;
}

/** The Tm model needs a positive salt and oligo concentration; each is rejected by name. */
function requireConcentrations(parameters: PrimerHybridizationParameters): void {
  if (!(parameters.naMillimolar > 0)) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.invalid-concentration`,
      `Primer hybridization requires a positive monovalent salt concentration, received ${String(parameters.naMillimolar)} mM`,
      "$.parameters.naMillimolar",
    );
  }
  if (!(parameters.oligoNanomolar > 0)) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.invalid-concentration`,
      `Primer hybridization requires a positive oligo concentration, received ${String(parameters.oligoNanomolar)} nM`,
      "$.parameters.oligoNanomolar",
    );
  }
}

/** Literal G+C over the full synthesized primer, the `primer-binding-sites` convention. */
function gcPercent(primer: string): number {
  let gc = 0;
  for (const base of primer) {
    if (base === "G" || base === "C") {
      gc += 1;
    }
  }
  return (gc / primer.length) * 100;
}

function singleStrandDna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

/**
 * The annealed region read 5' to 3' on the primer. A 5'-anchored site keeps the
 * primer's prefix; a 3'-anchored site keeps its suffix.
 */
function annealedRegion(primer: string, site: PrimerAnnealingSite): string {
  return site.anchoring === "5-prime"
    ? primer.slice(0, site.annealedLength)
    : primer.slice(site.extensionLength);
}

/** The nonannealing region read 5' to 3' on the primer, at the end opposite the anchor. */
function extensionRegion(primer: string, site: PrimerAnnealingSite): string {
  return site.anchoring === "5-prime"
    ? primer.slice(site.annealedLength)
    : primer.slice(0, site.extensionLength);
}

/**
 * The annealed region's nearest-neighbour Tm under the request's own salt and
 * oligo concentrations, or `null` when the existing model cannot evaluate it
 * (an ambiguity code or fewer than two bases). The handler validates the
 * concentrations first, so an invalid value never reaches this model. The full
 * oligo is never measured: a 5' extension cannot move a site's Tm, and neither
 * can a 3' one.
 */
function annealedTm(sequence: string, parameters: PrimerHybridizationParameters): number | null {
  if (sequence.length < 2 || !CONCRETE_DNA.test(sequence)) {
    return null;
  }
  const { celsius } = runMeltingTemperature(
    {
      naMillimolar: parameters.naMillimolar,
      oligoNanomolar: parameters.oligoNanomolar,
    },
    [singleStrandDna(sequence)],
  );
  return Number.isFinite(celsius) ? celsius : null;
}

function isPreferredSite(
  site: PrimerAnnealingSite,
  preferred: PrimerHybridizationPreferredSite | undefined,
): boolean {
  return (
    preferred !== undefined && site.start === preferred.start && site.strand === preferred.strand
  );
}

/** Deterministic order: start ascending, top before bottom, then shorter span first. */
function compareAnnealingSites(left: PrimerAnnealingSite, right: PrimerAnnealingSite): number {
  if (left.start !== right.start) {
    return left.start - right.start;
  }
  if (left.strand !== right.strand) {
    return right.strand - left.strand;
  }
  return left.end - right.end;
}

/**
 * A circular site that anneals the whole template has no distinct start: every
 * matcher placement describes the same physical molecule. Publish one site per
 * strand at `[0, size)` instead of the matcher's per-anchor starts, most of which
 * would read as zero-length `start === end` spans. An anneal longer than one
 * turn is left for the exclusion in `evaluateSites`.
 */
function canonicalTurnSites(
  annealing: readonly PrimerAnnealingSite[],
  template: ScienceSequenceInput,
): readonly PrimerAnnealingSite[] {
  if (template.topology !== "circular") {
    return annealing;
  }
  const size = template.residues.length;
  const seen = new Set<PrimerAnnealingSite["strand"]>();
  const canonical: PrimerAnnealingSite[] = [];
  for (const site of annealing) {
    if (site.annealedLength !== size) {
      canonical.push(site);
      continue;
    }
    if (seen.has(site.strand)) {
      continue;
    }
    seen.add(site.strand);
    canonical.push({ ...site, start: 0, end: size });
  }
  return canonical.sort(compareAnnealingSites);
}

function unboundedSpanWarning(unbounded: readonly PrimerAnnealingSite[], size: number): Diagnostic {
  return diagnostic(
    `${PREFIX}.circular-span-excluded`,
    "$.outputs[0].value.sites",
    `${String(unbounded.length)} candidate site(s) anneal more bases than the ${String(size)}-base circular template and cannot be expressed in [0, ${String(size)}); excluded`,
    "warning",
  );
}

/**
 * One aggregate warning for every site excluded because a numeric floor cannot
 * be applied to it. An unevaluable anneal and an unpaired base both report
 * `tmStatus: "unknown"`, so neither can be said to meet the floor.
 */
function tmUnknownExcludedWarning(count: number, floor: number): Diagnostic {
  return diagnostic(
    `${PREFIX}.tm-unknown-excluded`,
    "$.parameters.minimumTmCelsius",
    `${String(count)} site(s) have no evaluated nearest-neighbour Tm under the requested concentrations (an unevaluable anneal or an unpaired base), so the ${String(floor)} °C minimum cannot be applied; excluded from the published sites`,
    "warning",
  );
}

/**
 * One aggregate warning for every published site that carries an unpaired base.
 * There is no validated mismatch Tm model, so an imperfect site reports
 * `tmCelsius: null` instead of borrowing the exact anneal's value. Only a kept
 * site is published, so this fires only when no floor excluded the site.
 */
function mismatchTmUnavailableWarning(count: number): Diagnostic {
  return diagnostic(
    `${PREFIX}.mismatch-tm-unavailable`,
    "$.sites[].tmCelsius",
    `${String(count)} site(s) carry unpaired bases in the annealed region; no validated mismatch nearest-neighbour Tm exists, so tmCelsius is null and tmStatus is unknown`,
    "warning",
  );
}

/**
 * One candidate's fate: excluded as an unbounded circular span, excluded
 * because a numeric floor cannot be applied to an unknown Tm, dropped below
 * the floor, or kept. A mismatched site never borrows the exact anneal's Tm, so
 * it is always unknown; under a numeric floor that makes it ineligible.
 */
interface SiteDisposition {
  readonly kind: "unbounded" | "excluded-unknown" | "dropped-below-floor" | "kept";
  readonly tmCelsius: number | null;
}

function isUnboundedCircular(site: PrimerAnnealingSite, template: ScienceSequenceInput): boolean {
  return template.topology === "circular" && site.annealedLength > template.residues.length;
}

function isMismatched(site: PrimerAnnealingSite): boolean {
  return site.mismatches !== undefined && site.mismatches.length > 0;
}

function dispositionOf(
  site: PrimerAnnealingSite,
  primer: string,
  template: ScienceSequenceInput,
  parameters: PrimerHybridizationParameters,
): SiteDisposition {
  const floor = parameters.minimumTmCelsius;
  if (isUnboundedCircular(site, template)) {
    return { kind: "unbounded", tmCelsius: null };
  }
  const tmCelsius = isMismatched(site)
    ? null
    : annealedTm(annealedRegion(primer, site), parameters);
  if (floor === null) {
    return { kind: "kept", tmCelsius };
  }
  if (tmCelsius === null) {
    return { kind: "excluded-unknown", tmCelsius: null };
  }
  return tmCelsius < floor
    ? { kind: "dropped-below-floor", tmCelsius }
    : { kind: "kept", tmCelsius };
}

/** Candidates sorted per fate while the matcher's deterministic order is preserved. */
interface SiteTally {
  readonly kept: EvaluatedSite[];
  readonly unbounded: PrimerAnnealingSite[];
  unknownExcluded: number;
  readonly mismatched: PrimerAnnealingSite[];
}

/** Keep one candidate and remember why its Tm is missing, if it is. */
function recordKeptSite(
  tally: SiteTally,
  site: PrimerAnnealingSite,
  tmCelsius: number | null,
): void {
  tally.kept.push({ annealing: site, tmCelsius });
  if (isMismatched(site)) {
    tally.mismatched.push(site);
  }
}

/**
 * Evaluate, filter and keep the candidate sites in the matcher's deterministic
 * order. A circular anneal longer than the circle is excluded (its span cannot
 * stay in `[0, size]`). With a numeric floor, an unknown-Tm site is excluded
 * (a floor that was not measured must never read as passed) and an evaluated
 * site below it is dropped. With no floor every remaining site is kept and an
 * unknown Tm stays visible as `unknown` without a floor diagnostic.
 */
function evaluateSites(
  annealing: readonly PrimerAnnealingSite[],
  primer: string,
  template: ScienceSequenceInput,
  parameters: PrimerHybridizationParameters,
  diagnostics: Diagnostic[],
): readonly EvaluatedSite[] {
  const floor = parameters.minimumTmCelsius;
  const tally: SiteTally = { kept: [], unbounded: [], unknownExcluded: 0, mismatched: [] };

  for (const site of annealing) {
    const disposition = dispositionOf(site, primer, template, parameters);
    if (disposition.kind === "unbounded") {
      tally.unbounded.push(site);
    } else if (disposition.kind === "excluded-unknown") {
      tally.unknownExcluded += 1;
    } else if (disposition.kind === "kept") {
      recordKeptSite(tally, site, disposition.tmCelsius);
    }
  }

  if (tally.unbounded.length > 0) {
    diagnostics.push(unboundedSpanWarning(tally.unbounded, template.residues.length));
  }
  if (tally.mismatched.length > 0) {
    diagnostics.push(mismatchTmUnavailableWarning(tally.mismatched.length));
  }
  if (tally.unknownExcluded > 0 && floor !== null) {
    diagnostics.push(tmUnknownExcludedWarning(tally.unknownExcluded, floor));
  }
  return tally.kept;
}

/**
 * The annealed region read 5' to 3' on the template top strand. The primer's
 * annealed region is that read only when every base pairs, so an unpaired base
 * is replaced by the base the template actually carries there.
 */
function topStrandFootprint(annealing: PrimerAnnealingSite, primer: string): string {
  const annealedSequence = annealedRegion(primer, annealing);
  const footprint = annealing.strand === 1 ? annealedSequence : reverseComplement(annealedSequence);
  const mismatches = annealing.mismatches ?? NO_MISMATCHES;
  if (mismatches.length === 0) {
    return footprint;
  }
  const bases = [...footprint];
  const regionStart = annealing.anchoring === "5-prime" ? 0 : annealing.extensionLength;
  for (const mismatch of mismatches) {
    const primerOffset = mismatch.primerIndex - regionStart;
    const index = annealing.strand === 1 ? primerOffset : bases.length - 1 - primerOffset;
    if (index >= 0 && index < bases.length) {
      bases[index] = mismatch.templateBase;
    }
  }
  return bases.join("");
}

/** Publish one kept candidate in the frozen `PrimerHybridizationSite` shape. */
function hybridizedSite(
  evaluated: EvaluatedSite,
  primer: string,
  preferred: PrimerHybridizationPreferredSite | undefined,
): PrimerHybridizationSite {
  const { annealing, tmCelsius } = evaluated;
  const mismatches: readonly PrimerAnnealingMismatch[] = annealing.mismatches ?? NO_MISMATCHES;
  const site: PrimerHybridizationSite = {
    start: annealing.start,
    end: annealing.end,
    strand: annealing.strand,
    annealedSequence: annealedRegion(primer, annealing),
    annealedLength: annealing.annealedLength,
    extensionSequence: extensionRegion(primer, annealing),
    extensionLength: annealing.extensionLength,
    footprint: topStrandFootprint(annealing, primer),
    tmCelsius,
    tmStatus: tmCelsius === null ? "unknown" : "evaluated",
    mismatches,
    preferred: isPreferredSite(annealing, preferred),
  };
  return annealing.anchoring === "5-prime" ? { ...site, anchoring: "5-prime" } : site;
}

/**
 * Handler for `primer-hybridization`.
 *
 * The input is the template molecule; the parameters are the full primer and
 * the hybridization policy. Nothing is written: the answer is the candidate set
 * the dialog displays and the caller binds a preferred locus from.
 */
export function runPrimerHybridization(
  parameters: PrimerHybridizationParameters,
  inputs: readonly ScienceSequenceInput[],
): PrimerHybridizationOutput | ScienceHandlerResult<PrimerHybridizationOutput> {
  const template = requireTemplate(inputs);
  const primer = requirePrimer(parameters.primer);
  requireConcentrations(parameters);
  const annealing = canonicalTurnSites(
    findPrimerAnnealingSites({
      primer,
      template: template.residues,
      topology: template.topology,
      strands: "both",
      minimumAnnealedBases: parameters.minimumAnnealedBases,
      matchMode: "exact",
      ...(parameters.anchoring === undefined ? {} : { anchoring: parameters.anchoring }),
      mismatchPolicy: parameters.mismatchPolicy,
    }),
    template,
  );

  const diagnostics: Diagnostic[] = [];
  const evaluated = evaluateSites(annealing, primer, template, parameters, diagnostics);
  const preferred = parameters.preferredSite;
  const preferredSiteMatched =
    preferred === undefined || evaluated.some((site) => isPreferredSite(site.annealing, preferred));
  if (preferred !== undefined && !preferredSiteMatched) {
    diagnostics.push(
      diagnostic(
        `${PREFIX}.preferred-site-absent`,
        "$.parameters.preferredSite",
        `No published site has start ${String(preferred.start)} on strand ${String(preferred.strand)}; the requested selection cannot be kept`,
        "warning",
      ),
    );
  }
  if (evaluated.length === 0) {
    diagnostics.push(
      diagnostic(
        `${PREFIX}.no-site`,
        "$.parameters",
        `No locus on this ${String(template.residues.length)}-base ${template.topology} template carries a ${String(parameters.minimumAnnealedBases)}-base or longer exact ${parameters.anchoring === "5-prime" ? "5'-anchored" : "3'-anchored"} match for this primer; lengthen the primer, lower minimumAnnealedBases or choose a template that carries the primer's ${parameters.anchoring === "5-prime" ? "5'" : "3'"} end`,
        "warning",
      ),
    );
  }

  const output: PrimerHybridizationOutput = {
    primer,
    length: primer.length,
    gcPercent: gcPercent(primer),
    sites: evaluated.map((site) => hybridizedSite(site, primer, preferred)),
    preferredSiteMatched,
  };
  return diagnostics.length === 0 ? output : withScienceDiagnostics(output, diagnostics);
}
