/**
 * Manual primer management: add, edit, recolour and remove one primer.
 *
 * The science lives in `@slapgene/science`: this module never searches the
 * template for a primer and never computes a Tm or a GC percent. The dialog
 * analysis uses the in-process `primer-hybridization` operation, which splits a
 * full primer into its nonannealing 5' extension and its 3'-anchored annealed
 * region per candidate site and scans both strands of the active document. The
 * operation is exact matching; there is no mismatch-tolerant search in the
 * science package, so this slice refuses a sequence with no exact site instead
 * of inventing a near match. The older `primer-binding-sites` operation is still
 * what the library add path (`deriveLibraryPrimerSite`) uses.
 *
 * The operation's coordinates are 0-based half-open. Every position exposed to
 * the UI is converted to the 1-based convention a molecular biologist reads,
 * and the binding site written into core metadata uses the established SnapGene
 * convention: a 0-based inclusive `start-end` location on the top strand plus
 * `boundStrand` `0` for a top-strand footprint (forward primer) and `1` for a
 * bottom-strand one (reverse primer).
 *
 * Command shape is fixed here so every caller submits exactly one transaction:
 * `add-primer` for add, `update-primer` for edit and colour, `remove-primer` for
 * removal. One command means one undo and one History node.
 */
import type {
  JsonObject,
  JsonValue,
  MoleculeDocument,
  MutationOperation,
  Primer,
  ScienceEngine,
  ScienceResult,
  Span,
  Timestamp,
} from "@slapgene/core";
import { isRangeSpan } from "@slapgene/core";
import {
  reverseComplement,
  type PrimerBindingSite,
  type PrimerBindingSitesOutput,
  type PrimerHybridizationMismatch,
  type PrimerHybridizationOutput,
  type PrimerHybridizationSite,
} from "@slapgene/science";
import type { NamedSequenceContent, SequenceContent } from "./document-content";
import { scienceCapabilityVersion } from "./primer-design-model";

/** Longest primer the core `primerSchema` accepts. */
export const MAX_PRIMER_BASES = 10_000;
/** Longest primer name `displayTextSchema` accepts. */
export const MAX_PRIMER_NAME_LENGTH = 1_024;
/** Longest primer description the core `primerSchema` accepts. */
export const MAX_PRIMER_NOTES_LENGTH = 100_000;

/** One exact site the science operation found for the entered sequence. */
export interface PrimerBindingCandidate {
  /** 0-based half-open top-strand span; `end < start` wraps a circular origin. */
  readonly start: number;
  readonly end: number;
  /** 1 means the primer reads along the top strand, -1 along the bottom. */
  readonly strand: 1 | -1;
  /** 1-based inclusive display of the top-strand span, for example `1–21`. */
  readonly spanLabel: string;
  readonly strandLabel: "top strand (+)" | "bottom strand (−)";
  readonly directionLabel: "forward" | "reverse";
  /**
   * The annealed sequence (5'->3' of the primer) this site was found for. It is
   * never the whole tailed primer: binding-site search and the preview always
   * see the annealing portion, which is what occurs in the template.
   */
  readonly primerSequence: string;
  /**
   * The whole primer the site was validated for: the 5' tail followed by the
   * annealed sequence, or just the annealed sequence when no tail is set. The
   * store compares this with the submitted draft so an older check's site
   * cannot be written against a changed primer.
   */
  readonly wholeSequence: string;
  /** The 5' tail bases as they appear before the annealed sequence, or "". */
  readonly tailBases: string;
  /** Length of the annealed portion, which is what the binding caption reports. */
  readonly annealedLength: number;
  /** SnapGene `boundStrand`: 0 for a top-strand footprint, 1 for a bottom one. */
  readonly boundStrand: "0" | "1";
  /** Primer footprint on the top strand; a bottom-strand site is the reverse complement. */
  readonly footprint: string;
  readonly tm: number | null;
  readonly gcPercent: number;
  /**
   * Unpaired bases in the annealed region. Empty for an exact site; a kept
   * `single-isolated` site names its one mismatch here.
   */
  readonly mismatches: readonly PrimerHybridizationMismatch[];
  /** Whether the Tm model evaluated this site; `unknown` exactly when `tm` is null. */
  readonly tmStatus: "evaluated" | "unknown";
}

export type PrimerSequenceAnalysis =
  | {
      readonly ok: true;
      readonly sequence: string;
      readonly length: number;
      readonly tm: number | null;
      readonly gcPercent: number;
      readonly sites: readonly PrimerBindingCandidate[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** What the dialog collected. The store turns it into one core command. */
export interface PrimerEditDraft {
  readonly name: string;
  readonly sequence: string;
  readonly notes: string;
  readonly color: string | null;
  /** 5' phosphorylation, a core primer field the SnapGene dialog also offers. */
  readonly phosphorylated5Prime: boolean;
  /**
   * The chosen site, or null for an edit that leaves the sequence unchanged, in
   * which case the stored binding site is authoritative and untouched.
   */
  readonly site: PrimerBindingCandidate | null;
  /** Document residues the site was computed against, for the staleness check. */
  readonly documentResidues: string;
}

export type PrimerColorResult =
  | { readonly ok: true; readonly color: string | null }
  | { readonly ok: false; readonly message: string };

export type PrimerTextResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string };

function firstError(result: Extract<ScienceResult, { status: "error" }>): {
  readonly code: string;
  readonly message: string;
} {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

/** The 1-based inclusive top-strand span, with a wrapped circular site kept readable. */
function bindingSpanLabel(start: number, end: number, documentLength: number): string {
  if (end < start) {
    return `${String(start + 1)}–${String(documentLength)} + 1–${String(end)}`;
  }
  return `${String(start + 1)}–${String(end)}`;
}

/**
 * The dialog's own 1-based display span for one binding site.
 *
 * A linear site reads `start..end`; a site that wraps the circular origin names
 * both sides of the origin instead of printing an inverted range.
 */
export function formatPrimerSiteSpan(start: number, end: number, documentLength: number): string {
  if (end < start) {
    return `${String(start + 1)}–${String(documentLength)} + 1–${String(end)}`;
  }
  return `${String(start + 1)}..${String(end)}`;
}

function candidate(
  site: PrimerBindingSite,
  primerSequence: string,
  documentLength: number,
  tailBases = "",
): PrimerBindingCandidate {
  return {
    start: site.start,
    end: site.end,
    strand: site.strand,
    spanLabel: bindingSpanLabel(site.start, site.end, documentLength),
    strandLabel: site.strand === 1 ? "top strand (+)" : "bottom strand (−)",
    directionLabel: site.strand === 1 ? "forward" : "reverse",
    primerSequence,
    wholeSequence: tailBases + primerSequence,
    tailBases,
    annealedLength: primerSequence.length,
    boundStrand: site.strand === 1 ? "0" : "1",
    footprint: site.sequence,
    tm: site.tm,
    gcPercent: site.gcPercent,
    mismatches: [],
    tmStatus: site.tm === null ? "unknown" : "evaluated",
  };
}

/** Input refusals before the binding search: empty, non-DNA or over-length. */
function primerSequenceRefusal(
  document: Pick<MoleculeDocument, "molecule" | "name">,
  sequence: string,
): Extract<PrimerSequenceAnalysis, { readonly ok: false }> | null {
  if (sequence.length === 0) {
    return {
      ok: false,
      code: "primer-edit.empty-sequence",
      message: "Enter a primer sequence before binding it.",
    };
  }
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "primer-edit.not-dna",
      message: `Primer management needs a DNA document; ${document.name} is ${document.molecule.toUpperCase()}.`,
    };
  }
  if (sequence.length > MAX_PRIMER_BASES) {
    return {
      ok: false,
      code: "primer-edit.primer-too-long",
      message:
        `The primer is ${String(sequence.length)} bases; a primer is at most ` +
        `${String(MAX_PRIMER_BASES)} bases.`,
    };
  }
  return null;
}

function primerBindingRequest(
  document: SequenceContent,
  sequence: string,
  engine: ScienceEngine,
): Parameters<ScienceEngine["run"]>[0] {
  return {
    schemaVersion: 1,
    requestId: "primer-binding-sites-view",
    operation: "primer-binding-sites",
    capabilityVersion: scienceCapabilityVersion(engine, "primer-binding-sites"),
    parameters: { primer: sequence },
    inputs: [
      {
        kind: "sequence",
        molecule: document.molecule,
        topology: document.topology,
        strandedness: document.strandedness,
        residues: document.residues,
      },
    ],
  };
}

/** Project a successful binding-site result, or the named no-site refusal. */
function primerSequenceResult(
  document: Pick<MoleculeDocument, "name" | "residues">,
  sequence: string,
  result: Extract<ScienceResult, { readonly status: "ok" }>,
): PrimerSequenceAnalysis {
  const output = result.outputs[0]?.value as unknown as PrimerBindingSitesOutput | undefined;
  const sites = output?.sites ?? [];
  const documentLength = document.residues.length;
  if (sites.length === 0) {
    return {
      ok: false,
      code: "primer-edit.no-exact-site",
      message:
        `The sequence ${sequence} does not occur exactly once on either strand of ` +
        `${document.name}. This slice binds exact matches only: IUPAC ambiguity codes ` +
        "match their own base set, and mismatch-tolerant binding is not implemented.",
    };
  }
  const first = sites[0];
  return {
    ok: true,
    sequence,
    length: sequence.length,
    tm: first?.tm ?? null,
    gcPercent: first?.gcPercent ?? 0,
    sites: sites.map((site) => candidate(site, sequence, documentLength)),
  };
}

/**
 * Validate one primer sequence against the active document.
 *
 * Refusals are named: an empty sequence, a non-DNA document, an over-length
 * primer, the operation's own alphabet/length diagnostics, and
 * `primer-edit.no-exact-site` when the sequence occurs nowhere. The last one
 * states the limit rather than implying a near match exists.
 */
export async function analysePrimerSequence(
  engine: ScienceEngine,
  document: NamedSequenceContent,
  rawSequence: string,
): Promise<PrimerSequenceAnalysis> {
  const sequence = rawSequence.trim().toUpperCase();
  const inputRefusal = primerSequenceRefusal(document, sequence);
  if (inputRefusal !== null) return inputRefusal;
  const result = await engine.run(primerBindingRequest(document, sequence, engine));
  if (result.status !== "ok") {
    return { ok: false, ...firstError(result) };
  }
  return primerSequenceResult(document, sequence, result);
}

/** One derived library-primer binding, or the named reason no binding exists. */
export type LibraryPrimerBinding =
  | { readonly ok: true; readonly site: PrimerBindingCandidate }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * Derive the binding site for a library primer added to the open document.
 *
 * This is the Add Primer dialog's own `primer-binding-sites` check, with two
 * rules specific to an add that has no site picker. Exactly one exact site binds
 * automatically; several sites are refused by `primer-edit.multiple-exact-sites`
 * with the count and a pointer at Add Primer, which is where a site is chosen;
 * none is the existing `primer-edit.no-exact-site` refusal. The first site is
 * never guessed, so an ambiguous sequence cannot be silently bound.
 */
export async function deriveLibraryPrimerSite(
  engine: ScienceEngine,
  document: MoleculeDocument,
  rawSequence: string,
): Promise<LibraryPrimerBinding> {
  const analysis = await analysePrimerSequence(engine, document, rawSequence);
  if (!analysis.ok) return analysis;
  const count = analysis.sites.length;
  if (count > 1) {
    return {
      ok: false,
      code: "primer-edit.multiple-exact-sites",
      message:
        `The sequence ${analysis.sequence} occurs at ${String(count)} exact sites on ` +
        `${document.name}. A library primer is added only when its site is unambiguous; ` +
        `use Add Primer to choose which of the ${String(count)} sites it binds.`,
    };
  }
  const site = analysis.sites[0];
  if (site === undefined) {
    // `analysePrimerSequence` already refuses an empty site list, so this branch
    // is unreachable; it keeps the return type honest without inventing a site.
    return {
      ok: false,
      code: "primer-edit.no-exact-site",
      message: `The sequence ${analysis.sequence} has no exact site in ${document.name}.`,
    };
  }
  return { ok: true, site };
}

/**
 * True when the candidate was computed for exactly this whole primer. The store
 * uses this as a second guard after the dialog's own staleness check, so an
 * older check's site can never be bound to a changed sequence. A 5' tail is
 * validated as part of the whole primer (binding search still uses only the
 * annealed portion), so the whole sequence is the honest comparison.
 */
export function siteMatchesSequence(site: PrimerBindingCandidate, sequence: string): boolean {
  return site.wholeSequence === sequence;
}

/** Trimmed, non-empty, bounded name with no control characters. */
export function normalisePrimerName(raw: string): PrimerTextResult {
  const value = raw.trim();
  if (value.length === 0) {
    return { ok: false, message: "Enter a primer name." };
  }
  if (value.length > MAX_PRIMER_NAME_LENGTH) {
    return {
      ok: false,
      message: `A primer name is at most ${String(MAX_PRIMER_NAME_LENGTH)} characters.`,
    };
  }
  // eslint-disable-next-line no-control-regex -- primer names must reject C0 controls and DEL
  if (/[\u0000-\u001f\u007f]/u.test(value)) {
    return { ok: false, message: "A primer name cannot contain control characters." };
  }
  return { ok: true, value };
}

/** Bounded description; an empty description is recorded as an empty string. */
export function normalisePrimerNotes(raw: string): PrimerTextResult {
  if (raw.length > MAX_PRIMER_NOTES_LENGTH) {
    return {
      ok: false,
      message: `A primer description is at most ${String(MAX_PRIMER_NOTES_LENGTH)} characters.`,
    };
  }
  return { ok: true, value: raw };
}

/**
 * Accept a hex colour of three or six hexadecimal digits, with a leading `#`,
 * or an empty value for "no colour". The value is stored in core as-is, so it is
 * expanded, lowercased and bounded before it ever reaches the document.
 */
export function normalisePrimerColor(raw: string): PrimerColorResult {
  const value = raw.trim();
  if (value.length === 0) return { ok: true, color: null };
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/iu.exec(value);
  if (match === null) {
    return {
      ok: false,
      message:
        "Enter a hex colour: a leading # followed by three or six hexadecimal digits, " +
        "or leave the field empty for no colour.",
    };
  }
  const digits = match[1] ?? "";
  const expanded =
    digits.length === 3
      ? digits
          .split("")
          .map((digit) => `${digit}${digit}`)
          .join("")
      : digits;
  return { ok: true, color: `#${expanded.toLowerCase()}` };
}

/** Human length readout: `20 bases`, `1 base`. */
export function formatPrimerLength(length: number): string {
  return `${String(length)} ${length === 1 ? "base" : "bases"}`;
}

/** Tm readout that keeps the operation's `null` sentinel visible. */
export function formatPrimerTm(tm: number | null): string {
  return tm === null ? "Tm unknown" : `${tm.toFixed(1)} °C`;
}

/** True when every annealed base pairs, the only case that is an exact site. */
export function siteIsExact(site: {
  readonly mismatches: readonly PrimerHybridizationMismatch[];
}): boolean {
  return site.mismatches.length === 0;
}

/**
 * One unpaired base, named in the reader's convention: the 1-based primer base
 * and its substitution, then the 1-based top-strand template base it faces.
 */
function formatPrimerMismatch(mismatch: PrimerHybridizationMismatch): string {
  return (
    `primer base ${String(mismatch.primerIndex + 1)} ` +
    `(${mismatch.primerBase}→${mismatch.templateBase}) at template base ` +
    `${String(mismatch.templateIndex + 1)}`
  );
}

/** `exact`, or `not exact · 1 mismatch: …` so an imperfect site never reads as exact. */
export function formatPrimerExactness(site: {
  readonly mismatches: readonly PrimerHybridizationMismatch[];
}): string {
  const count = site.mismatches.length;
  if (count === 0) return "exact";
  const noun = count === 1 ? "mismatch" : "mismatches";
  return `not exact · ${String(count)} ${noun}: ${site.mismatches.map(formatPrimerMismatch).join("; ")}`;
}

/** One contiguous core range selection, 0-based half-open. */
export interface PrimerSelectionRange {
  readonly start: number;
  readonly end: number;
}

export type PrimerSelectionResult =
  | { readonly ok: true; readonly range: PrimerSelectionRange }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * The active selection as one primer-sized range.
 *
 * Add Primer is "make a primer from the selection" when a range exists, so the
 * same rule the feature dialog uses applies: a caret-only or empty selection has
 * nothing to copy (`primer-edit.no-range-selection`), and several ranges are
 * refused by name instead of being flattened into one span
 * (`primer-edit.multi-range-selection`).
 */
export function primerSelectionRange(spans: readonly Span[]): PrimerSelectionResult {
  const ranges = spans.filter(isRangeSpan);
  if (ranges.length === 0) {
    return {
      ok: false,
      code: "primer-edit.no-range-selection",
      message:
        "The document has no range selection, so there are no bases to make a primer from. " +
        "Select one contiguous range and choose Add Primer again, or add a primer manually.",
    };
  }
  if (ranges.length > 1) {
    return {
      ok: false,
      code: "primer-edit.multi-range-selection",
      message:
        `The selection has ${String(ranges.length)} ranges. A primer binds one contiguous ` +
        "site; disjoint ranges are not joined or flattened. Select one range.",
    };
  }
  const only = ranges[0];
  if (only === undefined) {
    return {
      ok: false,
      code: "primer-edit.no-range-selection",
      message: "Select a range in the document first.",
    };
  }
  return { ok: true, range: { start: only.start, end: only.end } };
}

/**
 * The 5'->3' sequence for a primer made from `range` on the chosen strand.
 *
 * Top Strand is the selected top-strand bases; Bottom Strand is the reverse
 * complement of the same span. The complement comes from `@slapgene/science`
 * (`reverseComplement`, IUPAC-aware), never from a local table.
 */
export function primerSequenceFromSelection(
  document: MoleculeDocument,
  range: PrimerSelectionRange,
  strand: "top" | "bottom",
): PrimerTextResult {
  if (document.molecule !== "dna") {
    return {
      ok: false,
      message: `A primer needs a DNA document; ${document.name} is ${document.molecule.toUpperCase()}.`,
    };
  }
  if (range.start < 0 || range.end > document.residues.length || range.end <= range.start) {
    return {
      ok: false,
      message:
        `The selection ${String(range.start)}..${String(range.end)} is outside the ` +
        `${String(document.residues.length)} residue document. Select a range again.`,
    };
  }
  const topStrand = document.residues.slice(range.start, range.end).toUpperCase();
  if (strand === "top") {
    return { ok: true, value: topStrand };
  }
  try {
    return { ok: true, value: reverseComplement(topStrand) };
  } catch (error) {
    return {
      ok: false,
      message:
        "The selection cannot be reverse-complemented: " +
        (error instanceof Error ? error.message : String(error)),
    };
  }
}

/** The primer a strand prompt chose: the sequence and the locus it came from. */
export interface PrimerSelectionChoice {
  /** The 5'->3' primer sequence, already oriented by the chosen strand. */
  readonly sequence: string;
  /** The selected top-strand span start and the strand the primer reads. */
  readonly site: PrimerBindingSiteIdentity;
}

type PrimerSelectionChoiceResult =
  | { readonly ok: true; readonly choice: PrimerSelectionChoice }
  | { readonly ok: false; readonly message: string };

/**
 * Build the Add Primer choice for a selected `range` on `strand`.
 *
 * The sequence is the selected top-strand bases for `1` (Top Strand) and their
 * science reverse complement for `-1` (Bottom Strand). The site identity is the
 * 0-based top-strand start of the selected span, which is the coordinate the
 * hybridization candidates report for both strands, so the dialog can keep the
 * intended locus even when the same sequence occurs more than once.
 */
export function primerSelectionChoice(
  document: MoleculeDocument,
  range: PrimerSelectionRange,
  strand: 1 | -1,
): PrimerSelectionChoiceResult {
  const sequence = primerSequenceFromSelection(document, range, strand === 1 ? "top" : "bottom");
  if (!sequence.ok) return { ok: false, message: sequence.message };
  return { ok: true, choice: { sequence: sequence.value, site: { start: range.start, strand } } };
}

/**
 * Default minimum annealed 3' overlap the dialog asks `primer-hybridization`
 * for: SnapGene's floor of 8 bases. The operation accepts any positive value,
 * so a preference can raise it without a contract change.
 */
const PRIMER_HYBRIDIZATION_MIN_ANNEALED_BASES = 8;
/** Default annealed-region Tm floor, in degrees Celsius (SnapGene's floor is 10). */
const PRIMER_HYBRIDIZATION_MIN_TM_CELSIUS = 10;
/** Monovalent salt concentration requested for the nearest-neighbour Tm. */
const PRIMER_HYBRIDIZATION_NA_MILLIMOLAR = 50;
/** Total oligo strand concentration requested for the nearest-neighbour Tm. */
const PRIMER_HYBRIDIZATION_OLIGO_NANOMOLAR = 250;

/** The two frozen mismatch policies the dialog can ask for. */
export type PrimerMismatchPolicy = "exact" | "single-isolated";

/** Which primer end the dialog asks the operation to anchor on. */
export type PrimerAnchoring = "3-prime" | "5-prime";

/** The policy knobs the dialog can vary; every other parameter is fixed here. */
export interface PrimerHybridizationPolicy {
  readonly minimumAnnealedBases?: number;
  readonly minimumTmCelsius?: number | null;
  readonly mismatchPolicy?: PrimerMismatchPolicy;
  readonly anchoring?: PrimerAnchoring | undefined;
}

/** A fully resolved request policy: no member is optional or implicit. */
export interface ResolvedHybridizationPolicy {
  readonly minimumAnnealedBases: number;
  readonly minimumTmCelsius: number | null;
  readonly mismatchPolicy: PrimerMismatchPolicy;
  readonly anchoring: PrimerAnchoring;
}

function resolvedHybridizationPolicy(
  policy: PrimerHybridizationPolicy,
): ResolvedHybridizationPolicy {
  return {
    minimumAnnealedBases: policy.minimumAnnealedBases ?? PRIMER_HYBRIDIZATION_MIN_ANNEALED_BASES,
    minimumTmCelsius:
      policy.minimumTmCelsius === undefined
        ? PRIMER_HYBRIDIZATION_MIN_TM_CELSIUS
        : policy.minimumTmCelsius,
    mismatchPolicy: policy.mismatchPolicy ?? "exact",
    anchoring: policy.anchoring ?? "3-prime",
  };
}

/** The control a refused policy text is about; the dialog points its message there. */
type PrimerHybridizationPolicyField = "annealed" | "tm";

/** The text a dialog's policy controls start from for one stored policy. */
export function hybridizationPolicyInputOf(policy: PrimerHybridizationPolicy): {
  readonly mismatchPolicy: PrimerMismatchPolicy;
  readonly anchoring: PrimerAnchoring;
  readonly minimumAnnealedBases: string;
  readonly minimumTmCelsius: string;
} {
  const resolved = resolvedHybridizationPolicy(policy);
  return {
    mismatchPolicy: resolved.mismatchPolicy,
    anchoring: resolved.anchoring,
    minimumAnnealedBases: String(resolved.minimumAnnealedBases),
    minimumTmCelsius: resolved.minimumTmCelsius === null ? "" : String(resolved.minimumTmCelsius),
  };
}

/** The raw text the dialog's policy controls hold. */
interface PrimerHybridizationPolicyInput {
  readonly mismatchPolicy: PrimerMismatchPolicy;
  /** Absent means `3-prime`; the dialog always supplies its visible value. */
  readonly anchoring?: PrimerAnchoring | undefined;
  /** Minimum annealed bases as typed; empty is invalid, not a hidden default. */
  readonly minimumAnnealedBases: string;
  /** Minimum Tm in °C as typed; empty means "no Tm floor". */
  readonly minimumTmCelsius: string;
}

export type PrimerHybridizationPolicyResult =
  | { readonly ok: true; readonly policy: ResolvedHybridizationPolicy }
  | {
      readonly ok: false;
      readonly field: PrimerHybridizationPolicyField;
      readonly code: string;
      readonly message: string;
    };

/**
 * Turn the dialog's typed policy into the one request policy, or refuse it.
 *
 * A cleared or malformed field is refused by name rather than falling back to
 * the default: the dialog must never run a request with a policy the user cannot
 * see. An empty Tm field is the explicit "no Tm floor" state, not a refusal.
 */
export function resolveHybridizationPolicyInput(
  input: PrimerHybridizationPolicyInput,
): PrimerHybridizationPolicyResult {
  const annealed = input.minimumAnnealedBases.trim();
  if (!/^\d+$/u.test(annealed)) {
    return {
      ok: false,
      field: "annealed",
      code: "primer-edit.invalid-annealed-bases",
      message:
        "Enter the minimum annealed bases as a whole number of at least 1, " +
        `or press Default to use ${String(PRIMER_HYBRIDIZATION_MIN_ANNEALED_BASES)}.`,
    };
  }
  const minimumAnnealedBases = Number(annealed);
  if (
    !Number.isSafeInteger(minimumAnnealedBases) ||
    minimumAnnealedBases < 1 ||
    minimumAnnealedBases > MAX_PRIMER_BASES
  ) {
    return {
      ok: false,
      field: "annealed",
      code: "primer-edit.invalid-annealed-bases",
      message:
        `The minimum annealed bases must be from 1 to ${String(MAX_PRIMER_BASES)}; ` +
        `${annealed} is outside that range.`,
    };
  }
  const tm = input.minimumTmCelsius.trim();
  if (tm.length === 0) {
    return {
      ok: true,
      policy: {
        minimumAnnealedBases,
        minimumTmCelsius: null,
        mismatchPolicy: input.mismatchPolicy,
        anchoring: input.anchoring ?? "3-prime",
      },
    };
  }
  if (!/^\d+(\.\d+)?$/u.test(tm)) {
    return {
      ok: false,
      field: "tm",
      code: "primer-edit.invalid-tm-floor",
      message:
        "Enter the minimum Tm as a non-negative number of °C, or leave the field empty " +
        "for no Tm floor.",
    };
  }
  const minimumTmCelsius = Number(tm);
  if (!Number.isFinite(minimumTmCelsius)) {
    return {
      ok: false,
      field: "tm",
      code: "primer-edit.invalid-tm-floor",
      message: `The minimum Tm ${tm} °C is not a finite number.`,
    };
  }
  return {
    ok: true,
    policy: {
      minimumAnnealedBases,
      minimumTmCelsius,
      mismatchPolicy: input.mismatchPolicy,
      anchoring: input.anchoring ?? "3-prime",
    },
  };
}

/** The one-line policy statement under the site table. */
export function hybridizationPolicyLine(policy: PrimerHybridizationPolicy): string {
  const resolved = resolvedHybridizationPolicy(policy);
  const match =
    resolved.mismatchPolicy === "exact" ? "Exact match" : "At most one internal mismatch";
  const anchor =
    resolved.anchoring === "5-prime"
      ? "anchored at the 5\u2032 end"
      : "anchored at the 3\u2032 end";
  const floor =
    resolved.minimumTmCelsius === null
      ? "no Tm floor"
      : `Tm at least ${String(resolved.minimumTmCelsius)} °C`;
  return `${match}, ${anchor}: at least ${String(resolved.minimumAnnealedBases)} bases and ${floor}.`;
}

/** One engine warning, kept with its code so the dialog can name a dropped site. */
interface PrimerHybridizationWarning {
  readonly code: string;
  readonly message: string;
}

/**
 * The full-primer hybridization analysis the dialog renders.
 *
 * `primer` is the normalised full 5'->3' oligo, `sites` are the mapped
 * `PrimerBindingCandidate`s (annealed sequence, 5' extension and per-site Tm),
 * and `hybridization` is the science output the extension-aware preview
 * consumes directly. `warnings` are the engine's own warning diagnostics, shown
 * verbatim with their codes so a dropped site can be explained.
 */
export type PrimerHybridizationAnalysis =
  | {
      readonly ok: true;
      readonly primer: string;
      readonly length: number;
      readonly gcPercent: number;
      readonly sites: readonly PrimerBindingCandidate[];
      readonly hybridization: PrimerHybridizationOutput;
      readonly warnings: readonly PrimerHybridizationWarning[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Project one science hybridization site onto the dialog's candidate shape. */
function hybridizationCandidate(
  site: PrimerHybridizationSite,
  hybridization: PrimerHybridizationOutput,
  documentLength: number,
): PrimerBindingCandidate {
  return {
    start: site.start,
    end: site.end,
    strand: site.strand,
    spanLabel: bindingSpanLabel(site.start, site.end, documentLength),
    strandLabel: site.strand === 1 ? "top strand (+)" : "bottom strand (−)",
    directionLabel: site.strand === 1 ? "forward" : "reverse",
    primerSequence: site.annealedSequence,
    wholeSequence: hybridization.primer,
    tailBases: site.extensionSequence,
    annealedLength: site.annealedLength,
    boundStrand: site.strand === 1 ? "0" : "1",
    footprint: site.footprint,
    tm: site.tmCelsius,
    gcPercent: hybridization.gcPercent,
    mismatches: site.mismatches,
    tmStatus: site.tmStatus,
  };
}

function hybridizationRequest(
  document: SequenceContent,
  sequence: string,
  policy: ResolvedHybridizationPolicy,
  engine: ScienceEngine,
): Parameters<ScienceEngine["run"]>[0] {
  return {
    schemaVersion: 1,
    requestId: "primer-hybridization-view",
    operation: "primer-hybridization",
    capabilityVersion: scienceCapabilityVersion(engine, "primer-hybridization"),
    parameters: {
      primer: sequence,
      minimumAnnealedBases: policy.minimumAnnealedBases,
      minimumTmCelsius: policy.minimumTmCelsius,
      mismatchPolicy: policy.mismatchPolicy,
      anchoring: policy.anchoring,
      naMillimolar: PRIMER_HYBRIDIZATION_NA_MILLIMOLAR,
      oligoNanomolar: PRIMER_HYBRIDIZATION_OLIGO_NANOMOLAR,
    },
    inputs: [
      {
        kind: "sequence",
        molecule: document.molecule,
        topology: document.topology,
        strandedness: document.strandedness,
        residues: document.residues,
      },
    ],
  };
}

/**
 * Analyse one full primer against the active document with `primer-hybridization`.
 *
 * The full primer is the only sequence input: the operation derives the annealed
 * 3' region and the nonannealing 5' extension per site, so a restriction-site or
 * codon tail can never take part in the match but is still reported. Every site
 * carries the full-primer GC and its own annealed-region Tm. A sequence with no
 * site is not an error here: the dialog's nonbinding state is a valid result
 * until the user submits an add or a changed sequence.
 */
export async function analysePrimerHybridization(
  engine: ScienceEngine,
  document: NamedSequenceContent,
  rawSequence: string,
  policy: PrimerHybridizationPolicy = {},
): Promise<PrimerHybridizationAnalysis> {
  const sequence = rawSequence.trim().toUpperCase();
  const inputRefusal = primerSequenceRefusal(document, sequence);
  if (inputRefusal !== null) return inputRefusal;
  const resolved = resolvedHybridizationPolicy(policy);
  const result = await engine.run(hybridizationRequest(document, sequence, resolved, engine));
  if (result.status !== "ok") {
    return { ok: false, ...firstError(result) };
  }
  const output = result.outputs[0]?.value as unknown as PrimerHybridizationOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "primer-edit.missing-hybridization",
      message: "The hybridization operation returned no binding result.",
    };
  }
  return {
    ok: true,
    primer: output.primer,
    length: output.length,
    gcPercent: output.gcPercent,
    sites: output.sites.map((site) =>
      hybridizationCandidate(site, output, document.residues.length),
    ),
    hybridization: output,
    warnings: result.diagnostics
      .filter((entry) => entry.severity === "warning")
      .map((entry) => ({ code: entry.code, message: entry.message })),
  };
}

/** A binding site's stable identity: the annealed start and the strand it reads. */
export interface PrimerBindingSiteIdentity {
  readonly start: number;
  readonly strand: 1 | -1;
}

/**
 * The binding site recorded on a stored primer, as a stable identity.
 *
 * `snapgene.bindingSite.location` is the 0-based inclusive `start-end` span on
 * the top strand and `boundStrand` is `"0"` for a top-strand footprint or `"1"`
 * for a bottom-strand one. Anything missing or malformed returns null: the
 * dialog then starts with no choice rather than guessing a locus.
 */
export function storedPrimerBindingSite(primer: Primer): PrimerBindingSiteIdentity | null {
  const snapgene = asJsonObject(primer.metadata["snapgene"]);
  if (snapgene === null) return null;
  const bindingSite = asJsonObject(snapgene["bindingSite"]);
  if (bindingSite === null) return null;
  const location = bindingSite["location"];
  const boundStrand = bindingSite["boundStrand"];
  if (typeof location !== "string") return null;
  const match = /^(\d+)-(\d+)$/u.exec(location);
  if (match === null) return null;
  const start = Number(match[1]);
  const strand = boundStrand === "0" ? 1 : boundStrand === "1" ? -1 : null;
  if (!Number.isSafeInteger(start) || strand === null) return null;
  return { start, strand };
}

/**
 * The candidate a chosen `{ start, strand }` identity resolves to.
 *
 * A choice that is still among the current candidates is kept, so a selection
 * made before the analysis finished, or a stored binding site, is never moved to
 * another locus. A choice that is absent and exactly one candidate remains
 * selects that candidate, which is how a stale stored binding is displayed
 * against the re-analysed sequence. A choice that is absent with several
 * candidates selects nothing: the user chooses, and the dialog never guesses.
 */
export function resolvePrimerSiteChoice(
  sites: readonly PrimerBindingCandidate[],
  choice: PrimerBindingSiteIdentity | null,
): PrimerBindingCandidate | null {
  if (choice !== null) {
    const present = sites.find(
      (site) => site.start === choice.start && site.strand === choice.strand,
    );
    if (present !== undefined) return present;
  }
  return sites.length === 1 ? (sites[0] ?? null) : null;
}

/**
 * Read `count` template bases from `start`, wrapping the origin only on a
 * circular document. A linear window that runs off the end is unavailable.
 */
function flankFrom(
  residues: string,
  start: number,
  count: number,
  circular: boolean,
): string | null {
  let bases = "";
  for (let offset = 0; offset < count; offset += 1) {
    const position = start + offset;
    if (position < residues.length) {
      bases += residues[position];
    } else if (circular) {
      bases += residues[position % residues.length];
    } else {
      return null;
    }
  }
  return bases.toUpperCase();
}

/** The top-strand 5' flank of a forward footprint, or null when unavailable. */
function upstreamTopFlank(
  residues: string,
  start: number,
  count: number,
  circular: boolean,
): string | null {
  if (start < 0 && !circular) return null;
  return flankFrom(
    residues,
    ((start % residues.length) + residues.length) % residues.length,
    count,
    circular,
  );
}

/** The bottom-strand 5' flank of a reverse footprint, already reverse-complemented. */
function upstreamBottomFlank(
  residues: string,
  end: number,
  count: number,
  circular: boolean,
): string {
  if (residues.length === 0) return "";
  // A linear document has no bases past its end; only a circle wraps to base 0.
  if (!circular && end >= residues.length) return "";
  const start = circular ? end % residues.length : end;
  const flank = flankFrom(residues, start, count, circular);
  if (flank === null) return "";
  try {
    return reverseComplement(flank);
  } catch {
    return "";
  }
}

/**
 * The template bases immediately 5' of the annealed footprint, read in the
 * primer's own 5'->3' orientation.
 *
 * A top-strand primer reads the template forward, so the bases are
 * `[start-count, start)`. A bottom-strand primer reads the bottom strand, whose
 * 5' direction runs past the footprint's end, so the answer is the reverse
 * complement of `[end, end+count)`. A circular document wraps the window through
 * the origin; a linear document whose window runs off either edge is
 * unavailable and returns "". The enzyme tool uses this only as an editable
 * suggestion, so an unavailable window leaves the field empty.
 */
export function upstreamPrimerBases(
  document: Pick<MoleculeDocument, "molecule" | "residues" | "topology">,
  site: Pick<PrimerBindingCandidate, "start" | "end" | "strand"> | null,
  count: number,
): string {
  const length = document.residues.length;
  if (
    site === null ||
    count <= 0 ||
    count > length ||
    length === 0 ||
    document.molecule !== "dna"
  ) {
    return "";
  }
  const circular = document.topology === "circular";
  if (site.strand === 1) {
    return upstreamTopFlank(document.residues, site.start - count, count, circular) ?? "";
  }
  return upstreamBottomFlank(document.residues, site.end, count, circular);
}

/**
 * The SnapGene-shaped binding readout for the chosen site, for example
 * `Binding site: (1/1) 1..21 · 21 annealed bases · Tm = 58.4 °C`.
 *
 * The span is the 1-based inclusive top-strand span the site table shows, and
 * the annealed length is the portion that exactly matches the template, so a
 * 5' tail never inflates the binding caption.
 */
export function formatPrimerBindingReadout(
  site: PrimerBindingCandidate,
  ordinal: number,
  total: number,
): string {
  const annealedLength = site.annealedLength;
  const annealed = `${String(annealedLength)} annealed ${annealedLength === 1 ? "base" : "bases"}`;
  const tm = site.tm === null ? "Tm unknown" : `Tm = ${formatPrimerTm(site.tm)}`;
  const span =
    site.end < site.start ? site.spanLabel : `${String(site.start + 1)}..${String(site.end)}`;
  return `Binding site: (${String(ordinal)}/${String(total)}) ${span} · ${annealed} · ${tm}`;
}

function bindingSiteMetadata(site: PrimerBindingCandidate): JsonObject {
  return {
    // SnapGene stores a BindingSite as 0-based inclusive coordinates.
    location: `${String(site.start)}-${String(site.end - 1)}`,
    boundStrand: site.boundStrand,
  };
}

function asJsonObject(value: JsonValue | undefined): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

/**
 * Metadata for an added primer: the chosen site under `snapgene.bindingSite`, the
 * same block the designed-pair path (R7e) writes and the SnapGene codec reads.
 */
function addedMetadata(site: PrimerBindingCandidate | null): JsonObject {
  return site === null ? {} : { snapgene: { bindingSite: bindingSiteMetadata(site) } };
}

/**
 * Metadata for an edited primer. The name and sequence the codec recorded are
 * updated and the retained raw XML is dropped, because the frozen element no
 * longer describes this primer; the codec then regenerates the Primer element
 * from the core fields. A changed sequence replaces the binding site and drops
 * the extra retained sites, which described the old sequence. A name-only or
 * colour-only edit keeps the stored binding site untouched, so an imported
 * autoritative site is never re-derived.
 */
function editedMetadata(
  existing: Primer,
  name: string,
  sequence: string,
  site: PrimerBindingCandidate | null,
): JsonObject {
  const metadata: Record<string, JsonValue> = { ...existing.metadata };
  const snapgene: Record<string, JsonValue> = { ...(asJsonObject(metadata["snapgene"]) ?? {}) };
  delete snapgene["rawXml"];
  snapgene["parsedName"] = name;
  snapgene["parsedSequence"] = sequence;
  if (site !== null) {
    snapgene["bindingSite"] = bindingSiteMetadata(site);
    delete snapgene["bindingSites"];
  }
  metadata["snapgene"] = snapgene;
  return metadata;
}

/** The core `Primer` for a new primer; the caller supplies the session-minted id. */
export function buildAddedPrimer(draft: PrimerEditDraft, id: string, dateAdded: Timestamp): Primer {
  return {
    id,
    name: draft.name,
    sequence: draft.sequence,
    notes: draft.notes,
    color: draft.color,
    phosphorylated5Prime: draft.phosphorylated5Prime,
    dateAdded,
    metadata: addedMetadata(draft.site),
  };
}

/**
 * The core `Primer` for an edited primer. The sequence is only treated as new
 * when it differs from the stored one, so a name/description/colour edit never
 * rewrites the binding site.
 */
export function buildUpdatedPrimer(existing: Primer, draft: PrimerEditDraft): Primer {
  const sequenceChanged = draft.sequence !== existing.sequence;
  return {
    ...existing,
    name: draft.name,
    sequence: draft.sequence,
    notes: draft.notes,
    color: draft.color,
    phosphorylated5Prime: draft.phosphorylated5Prime,
    metadata: editedMetadata(
      existing,
      draft.name,
      draft.sequence,
      sequenceChanged ? draft.site : null,
    ),
  };
}

/** One `add-primer` command: one undo, one History node. */
export function buildAddPrimerOperation(primer: Primer): MutationOperation {
  return { kind: "add-primer", primer };
}

/** One `update-primer` command for any edit, including a colour-only change. */
export function buildUpdatePrimerOperation(primer: Primer): MutationOperation {
  return { kind: "update-primer", primerId: primer.id, primer };
}

/** One `remove-primer` command; undo restores the whole record. */
export function buildRemovePrimerOperation(primerId: string): MutationOperation {
  return { kind: "remove-primer", primerId };
}
