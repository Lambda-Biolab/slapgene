/**
 * Silent restriction-site engineering.
 *
 * Given a coding region, a recognition site and a mode, this module designs
 * synonymous codon substitutions that add at least one site occurrence
 * (`create`) or remove every one (`destroy`) while the region's translation is
 * byte-identical. It owns no document and no I/O: the caller supplies the
 * molecule, the region coordinates and the enzyme, and receives the candidate
 * edit set as values.
 *
 * What is searched, exactly:
 * - only the coding span is editable: the region from `start + frameStart` to
 *   `end`, which the parameter contract requires to be a whole number of codons.
 *   The `frameStart` bases before the first codon are kept verbatim;
 * - a create candidate changes only bases that the site pattern does not already
 *   match at one occurrence window, so every changed base of the candidate sits
 *   inside the site it creates. A base that already matches is never changed, so
 *   no candidate carries a redundant substitution;
 * - a destroy candidate changes only bases inside the existing occurrences (a
 *   base outside them cannot break one), and is accepted only when the edited
 *   region contains no occurrence at all;
 * - both strands are searched: a match of the reverse complement of the
 *   recognition sequence is a site on the minus strand, reported at the 0-based
 *   start of its top-strand match, exactly as `restriction.findSites` reports
 *   one. IUPAC recognition codes are matched with the shared
 *   `dna.iupacOccurrences` scanner;
 * - a candidate is dropped when a strict subset of its changes is itself a
 *   qualified candidate, so the list holds the minimal edits only and the
 *   smallest substitution count always comes first. Ordering is by substituted
 *   bases, then changed positions left to right, then the substituted bases, so
 *   two runs on the same input return the same list;
 * - every candidate's affected codon is translated again with the requested
 *   genetic code and must yield the original residue. A codon the code lists as
 *   a stop but does not translate as `*` (for example `TGA` in code 27) is a stop
 *   introduction and is never returned: when such an edit is the only way to
 *   satisfy the mode the request is refused by that name.
 *
 * Work is bounded rather than exponential: a create search walks one window per
 * region base and only expands windows within `maxChanges` mismatches; a destroy
 * search combines positions taken from the existing occurrences. Both spend a
 * shared evaluation budget and refuse `science.silent-site.search-limited`
 * instead of running unbounded.
 */
import { diagnostic, type ScienceSequenceInput } from "@slapgene/core";

import { aminoAcidFor, codonTableById, UNASSIGNED_CODON_TABLE_IDS } from "./codon-tables.js";
import type { CodonTableDefinition } from "./codon-tables.js";
import { iupacOccurrences, reverseComplement } from "./dna.js";
import {
  ScienceHandlerRejection,
  withScienceDiagnostics,
  type ScienceHandlerResult,
} from "./engine.js";
import { FULL_ENZYME_CATALOG } from "./enzyme-catalog.generated.js";
import {
  SILENT_SITE_DEFAULT_MAX_CHANGES,
  type SilentSiteCandidate,
  type SilentSiteChange,
  type SilentSiteEditOutput,
  type SilentSiteEditParameters,
  type SilentSiteMode,
  type SilentSiteOccurrence,
} from "./operations.js";

const PREFIX = "science.silent-site";
const CODON_LENGTH = 3;
const CONCRETE_CODON = /^[ACGT]{3}$/;
const IUPAC_PATTERN = /^[ACGTRYSWKMBDHVN]+$/;
const DNA_BASES = ["A", "C", "G", "T"] as const;

/**
 * An input with more site occurrences than this is refused: every occurrence
 * contributes editable positions, and a bounded synonymous design stops being a
 * meaningful answer once the region is saturated with the site.
 */
const MAX_OCCURRENCES = 64;
/** Position combinations the destroy search may combine, before the budget. */
const MAX_FOCUS_POSITIONS = 96;
/** Evaluations one request may spend; a refusal is better than a slow request. */
const SEARCH_BUDGET = 20_000;

interface ResolvedEnzyme {
  readonly name: string;
  readonly site: string;
}

interface RawChange {
  readonly position: number;
  readonly to: string;
}

interface AcceptedCandidate {
  readonly candidate: SilentSiteCandidate;
}

interface SearchOutcome {
  readonly accepted: readonly AcceptedCandidate[];
  /** Qualified change sets rejected solely because a codon became a stop. */
  readonly stopIntroductions: number;
}

interface SearchContext {
  readonly residues: string;
  readonly regionStart: number;
  readonly regionEnd: number;
  readonly codingStart: number;
  readonly end: number;
  readonly table: CodonTableDefinition;
  readonly enzyme: ResolvedEnzyme;
  readonly mode: SilentSiteMode;
  readonly maxChanges: number;
  readonly originalOccurrences: readonly SilentSiteOccurrence[];
  readonly originalKeys: ReadonlySet<string>;
  readonly spent: { used: number };
}

interface CodingSpan {
  readonly start: number;
  readonly end: number;
  readonly codons: readonly string[];
}

type ChangeVerdict =
  | { readonly kind: "candidate"; readonly candidate: SilentSiteCandidate }
  | { readonly kind: "not-synonymous" }
  | { readonly kind: "stop-introduced" }
  | { readonly kind: "not-qualified" };

const BASE_SETS = new Map<string, readonly string[]>();

/**
 * The concrete bases an IUPAC code matches. The table itself is not duplicated
 * here: the shared IUPAC scanner decides, one base at a time.
 */
function patternBases(code: string): readonly string[] {
  const cached = BASE_SETS.get(code);
  if (cached !== undefined) {
    return cached;
  }
  const bases = DNA_BASES.filter((base) => iupacOccurrences(base, code).length === 1);
  BASE_SETS.set(code, bases);
  return bases;
}

function occurrenceKey(occurrence: SilentSiteOccurrence): string {
  return `${String(occurrence.position)}:${String(occurrence.strand)}`;
}

function compareOccurrences(left: SilentSiteOccurrence, right: SilentSiteOccurrence): number {
  return left.position - right.position || right.strand - left.strand;
}

function occurrencesIn(
  residues: string,
  site: string,
  from: number,
  to: number,
): readonly SilentSiteOccurrence[] {
  const length = site.length;
  const found: SilentSiteOccurrence[] = [];
  for (const position of iupacOccurrences(residues, site)) {
    if (position >= from && position + length <= to) {
      found.push({ position, strand: 1 });
    }
  }
  const reverse = reverseComplement(site);
  if (reverse !== site) {
    for (const position of iupacOccurrences(residues, reverse)) {
      if (position >= from && position + length <= to) {
        found.push({ position, strand: -1 });
      }
    }
  }
  return found.sort(compareOccurrences);
}

function enzymeByName(name: string): ResolvedEnzyme | undefined {
  const exact = FULL_ENZYME_CATALOG.find((entry) => entry.name === name);
  const found =
    exact ?? FULL_ENZYME_CATALOG.find((entry) => entry.name.toUpperCase() === name.toUpperCase());
  return found === undefined ? undefined : { name: found.name, site: found.site.toUpperCase() };
}

/**
 * A catalog name or an explicit IUPAC recognition sequence.
 *
 * A catalog name wins over the IUPAC reading: every shipped name contains a
 * letter the IUPAC alphabet does not (`I` or a lowercase letter), but the
 * precedence is explicit so a future name is still resolved as an enzyme.
 */
function resolveEnzyme(requested: string): ResolvedEnzyme {
  const name = requested.trim();
  const catalog = name.length === 0 ? undefined : enzymeByName(name);
  if (catalog !== undefined) {
    return catalog;
  }
  const upper = name.toUpperCase();
  if (name.length > 0 && IUPAC_PATTERN.test(upper)) {
    return { name: upper, site: upper };
  }
  throw new ScienceHandlerRejection(
    `${PREFIX}.unknown-enzyme`,
    `${JSON.stringify(requested)} is neither a name in the shipped enzyme catalog nor an IUPAC recognition sequence`,
    "$.parameters.enzyme",
  );
}

function requireTemplate(inputs: readonly ScienceSequenceInput[]): string {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.input-count`,
      `Silent-site editing expects exactly one DNA input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const input = inputs[0];
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.input-count`,
      "Silent-site editing expects exactly one DNA input",
      "$.inputs",
    );
  }
  if (input.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      `${PREFIX}.unsupported-molecule`,
      `Silent-site editing requires a DNA input, received ${input.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  const residues = input.residues.toUpperCase();
  if (residues.length === 0) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.empty-template`,
      "Silent-site editing requires a non-empty DNA input",
      "$.inputs[0].residues",
    );
  }
  return residues;
}

function requireTable(id: number, parameterPath: string): CodonTableDefinition {
  const table = codonTableById(id);
  if (table !== undefined) {
    return table;
  }
  const reason = UNASSIGNED_CODON_TABLE_IDS.includes(id)
    ? `NCBI does not define genetic code ${String(id)}; unassigned ids in the 1-33 range are ${UNASSIGNED_CODON_TABLE_IDS.join(", ")}`
    : `NCBI genetic code ${String(id)} is outside the 1-33 range`;
  throw new ScienceHandlerRejection(
    `${PREFIX}.unsupported-codon-table`,
    `${reason}; the code names the table every candidate is translated with`,
    parameterPath,
  );
}

function codingSpan(residues: string, parameters: SilentSiteEditParameters): CodingSpan {
  const { start, end, frameStart } = parameters;
  if (start < 0 || end > residues.length || end <= start) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.region-out-of-range`,
      `The coding region ${String(start)}..${String(end)} is not a non-empty span inside a ${String(residues.length)}-base molecule`,
      "$.parameters.start",
    );
  }
  const codingStart = start + frameStart;
  if (codingStart >= end) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.region-out-of-range`,
      `The frame offset ${String(frameStart)} leaves no coding base before ${String(end)}`,
      "$.parameters.frameStart",
    );
  }
  const spanLength = end - codingStart;
  if (spanLength % CODON_LENGTH !== 0) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.region-not-codon-multiple`,
      `The region is ${String(end - start)} bases and its frame offset is ${String(frameStart)}, leaving ${String(spanLength)} coding bases; a whole number of codons is required`,
      "$.parameters.end",
    );
  }
  const codons: string[] = [];
  for (let offset = 0; offset < spanLength; offset += CODON_LENGTH) {
    codons.push(residues.slice(codingStart + offset, codingStart + offset + CODON_LENGTH));
  }
  return { start: codingStart, end, codons };
}

function synonymsOf(codon: string, table: CodonTableDefinition): readonly string[] {
  const residue = aminoAcidFor(codon, table);
  return Object.entries(table.codons)
    .filter(([, coded]) => coded === residue)
    .map(([synonym]) => synonym)
    .sort();
}

function isStopCodon(codon: string, table: CodonTableDefinition): boolean {
  return table.stopCodons.includes(codon);
}

function applyChanges(residues: string, changes: readonly RawChange[]): string {
  let edited = "";
  let cursor = 0;
  for (const change of changes) {
    edited += residues.slice(cursor, change.position) + change.to;
    cursor = change.position + 1;
  }
  return edited + residues.slice(cursor);
}

function changeKey(changes: readonly { readonly position: number; readonly to: string }[]): string {
  return changes.map((change) => `${String(change.position)}${change.to}`).join(",");
}

function spend(context: SearchContext): void {
  context.spent.used += 1;
  if (context.spent.used > SEARCH_BUDGET) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.search-limited`,
      `The search passed its ${String(SEARCH_BUDGET)}-evaluation budget without a deciding answer; narrow the region or lower maxChanges`,
      "$.parameters",
    );
  }
}

/**
 * Prove one change set.
 *
 * Every affected codon is rebuilt from the original codon and the substituted
 * bases and must translate to its original residue. Synopsis is checked before
 * the site qualification so a stop introduction is counted only for a change set
 * that would otherwise satisfy the mode.
 */
function evaluateChanges(context: SearchContext, rawChanges: readonly RawChange[]): ChangeVerdict {
  const changes = [...rawChanges].sort((left, right) => left.position - right.position);
  const codons = new Map<number, string>();
  for (const change of changes) {
    if (change.position < context.codingStart || change.position >= context.end) {
      return { kind: "not-synonymous" };
    }
    const index = Math.floor((change.position - context.codingStart) / CODON_LENGTH);
    const offset = (change.position - context.codingStart) % CODON_LENGTH;
    const current =
      codons.get(index) ??
      context.residues.slice(
        context.codingStart + index * CODON_LENGTH,
        context.codingStart + index * CODON_LENGTH + CODON_LENGTH,
      );
    const rebuilt = current.slice(0, offset) + change.to + current.slice(offset + 1);
    codons.set(index, rebuilt);
  }
  return finishEvaluation(context, changes, codons);
}

function finishEvaluation(
  context: SearchContext,
  changes: readonly RawChange[],
  rebuiltCodons: ReadonlyMap<number, string>,
): ChangeVerdict {
  for (const [index, codon] of rebuiltCodons) {
    const original = context.residues.slice(
      context.codingStart + index * CODON_LENGTH,
      context.codingStart + index * CODON_LENGTH + CODON_LENGTH,
    );
    if (!CONCRETE_CODON.test(original)) {
      return { kind: "not-synonymous" };
    }
    if (aminoAcidFor(codon, context.table) !== aminoAcidFor(original, context.table)) {
      return { kind: "not-synonymous" };
    }
  }

  const edited = applyChanges(context.residues, changes);
  const remaining = occurrencesIn(
    edited,
    context.enzyme.site,
    context.regionStart,
    context.regionEnd,
  );
  const remainingKeys = new Set(remaining.map(occurrenceKey));
  const createdSites = remaining.filter(
    (occurrence) => !context.originalKeys.has(occurrenceKey(occurrence)),
  );
  const removedSites = context.originalOccurrences.filter(
    (occurrence) => !remainingKeys.has(occurrenceKey(occurrence)),
  );
  const qualified = context.mode === "create" ? createdSites.length > 0 : remaining.length === 0;
  if (!qualified) {
    return { kind: "not-qualified" };
  }

  for (const [index, codon] of rebuiltCodons) {
    const original = context.residues.slice(
      context.codingStart + index * CODON_LENGTH,
      context.codingStart + index * CODON_LENGTH + CODON_LENGTH,
    );
    if (isStopCodon(codon, context.table) && !isStopCodon(original, context.table)) {
      return { kind: "stop-introduced" };
    }
  }

  const silentChanges: SilentSiteChange[] = changes.map((change) => ({
    position: change.position,
    from: context.residues.charAt(change.position),
    to: change.to,
  }));
  return {
    kind: "candidate",
    candidate: {
      changes: silentChanges,
      residues: edited.slice(context.regionStart, context.regionEnd),
      createdSites,
      removedSites,
    },
  };
}

function* combinations(
  options: readonly (readonly string[])[],
  index = 0,
  prefix: readonly string[] = [],
): Generator<readonly string[]> {
  if (index === options.length) {
    yield prefix;
    return;
  }
  for (const option of options[index] ?? []) {
    yield* combinations(options, index + 1, [...prefix, option]);
  }
}

function* choosePositions(
  positions: readonly number[],
  size: number,
  index = 0,
  prefix: readonly number[] = [],
): Generator<readonly number[]> {
  if (prefix.length === size) {
    yield prefix;
    return;
  }
  for (let cursor = index; cursor <= positions.length - (size - prefix.length); cursor += 1) {
    const position = positions[cursor];
    if (position === undefined) {
      continue;
    }
    yield* choosePositions(positions, size, cursor + 1, [...prefix, position]);
  }
}

function patternOrder(site: string): readonly string[] {
  const reverse = reverseComplement(site);
  return reverse === site ? [site] : [site, reverse];
}

interface ChangeSetOptions {
  readonly position: number;
  readonly options: readonly string[];
}

/**
 * Evaluate every combination of the allowed substitutions, recording accepted
 * candidates. Returns the number of edits rejected only for introducing a stop.
 */
function evaluateChangeSets(
  context: SearchContext,
  fields: readonly ChangeSetOptions[],
  accepted: Map<string, AcceptedCandidate>,
  evaluated: Set<string>,
): number {
  let stopIntroductions = 0;
  for (const combination of combinations(fields.map((field) => field.options))) {
    const rawChanges = fields.map((field, index) => ({
      position: field.position,
      to: combination[index] ?? "",
    }));
    const key = changeKey(rawChanges);
    if (evaluated.has(key)) {
      continue;
    }
    evaluated.add(key);
    spend(context);
    const verdict = evaluateChanges(context, rawChanges);
    if (verdict.kind === "candidate") {
      accepted.set(key, { candidate: verdict.candidate });
    } else if (verdict.kind === "stop-introduced") {
      stopIntroductions += 1;
    }
  }
  return stopIntroductions;
}

/**
 * The substitutions that would create one site pattern in one window, or `null`
 * when the window cannot be reached by an edit inside the coding region.
 */
function windowChanges(
  context: SearchContext,
  windowStart: number,
  pattern: string,
): readonly ChangeSetOptions[] | null {
  const mismatches: ChangeSetOptions[] = [];
  for (let offset = 0; offset < context.enzyme.site.length; offset += 1) {
    const position = windowStart + offset;
    const allowed = patternBases(pattern.charAt(offset));
    if (allowed.length === 0) {
      return null;
    }
    const base = context.residues.charAt(position);
    if (allowed.includes(base)) {
      continue;
    }
    if (position < context.codingStart || position >= context.end) {
      return null;
    }
    mismatches.push({
      position,
      options: allowed.filter((option) => option !== base),
    });
  }
  return mismatches;
}

function createSearch(context: SearchContext): SearchOutcome {
  const accepted = new Map<string, AcceptedCandidate>();
  const evaluated = new Set<string>();
  let stopIntroductions = 0;
  const length = context.enzyme.site.length;
  const patterns = patternOrder(context.enzyme.site);
  // Start one window per region base, including a window that begins in the
  // kept leading bases: such a site can still be created by changing a codon
  // base inside the window while the leading base already matches. A window
  // whose mismatch falls in the leading bases is unreachable and is skipped.
  for (
    let windowStart = context.regionStart;
    windowStart + length <= context.end;
    windowStart += 1
  ) {
    for (const pattern of patterns) {
      const fields = windowChanges(context, windowStart, pattern);
      if (fields === null || fields.length === 0 || fields.length > context.maxChanges) {
        continue;
      }
      stopIntroductions += evaluateChangeSets(context, fields, accepted, evaluated);
    }
  }
  return { accepted: minimals([...accepted.values()]), stopIntroductions };
}

function touchesEvery(
  positions: readonly number[],
  occurrences: readonly SilentSiteOccurrence[],
  siteLength: number,
): boolean {
  return occurrences.every((occurrence) => {
    const end = occurrence.position + siteLength;
    return positions.some((position) => position >= occurrence.position && position < end);
  });
}

/** Every editable position covered by an existing site, deduplicated and sorted. */
function destroyFocus(context: SearchContext): number[] {
  const focus: number[] = [];
  const seen = new Set<number>();
  for (const occurrence of context.originalOccurrences) {
    for (let offset = 0; offset < context.enzyme.site.length; offset += 1) {
      const position = occurrence.position + offset;
      if (position < context.codingStart || position >= context.end || seen.has(position)) {
        continue;
      }
      seen.add(position);
      focus.push(position);
    }
  }
  return focus.sort((left, right) => left - right);
}

function destroySearch(context: SearchContext): SearchOutcome {
  const focus = destroyFocus(context);
  if (focus.length > MAX_FOCUS_POSITIONS) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.search-limited`,
      `The site occurs ${String(context.originalOccurrences.length)} times, touching ${String(focus.length)} editable positions; the bounded search accepts at most ${String(MAX_FOCUS_POSITIONS)}`,
      "$.parameters",
    );
  }

  const accepted = new Map<string, AcceptedCandidate>();
  const evaluated = new Set<string>();
  let stopIntroductions = 0;
  for (let size = 1; size <= context.maxChanges; size += 1) {
    for (const positions of choosePositions(focus, size)) {
      if (!touchesEvery(positions, context.originalOccurrences, context.enzyme.site.length)) {
        continue;
      }
      const fields: ChangeSetOptions[] = positions.map((position) => ({
        position,
        options: DNA_BASES.filter((base) => base !== context.residues.charAt(position)),
      }));
      stopIntroductions += evaluateChangeSets(context, fields, accepted, evaluated);
    }
  }
  return { accepted: minimals([...accepted.values()]), stopIntroductions };
}

/**
 * Drop every candidate that contains a smaller qualified candidate, so the list
 * reports the fewest substitutions that achieve the mode.
 */
function minimals(accepted: readonly AcceptedCandidate[]): readonly AcceptedCandidate[] {
  const keys = new Set(accepted.map((entry) => changeKey(entry.candidate.changes)));
  return accepted.filter((entry) => {
    const changes = entry.candidate.changes;
    if (changes.length === 1) {
      return true;
    }
    for (let mask = 1; mask < (1 << changes.length) - 1; mask += 1) {
      const subset = changes.filter((_, index) => (mask & (1 << index)) !== 0);
      if (subset.length === 0 || subset.length === changes.length) {
        continue;
      }
      if (keys.has(changeKey(subset))) {
        return false;
      }
    }
    return true;
  });
}

function compareCandidates(left: SilentSiteCandidate, right: SilentSiteCandidate): number {
  if (left.changes.length !== right.changes.length) {
    return left.changes.length - right.changes.length;
  }
  for (let index = 0; index < left.changes.length; index += 1) {
    const leftChange = left.changes[index];
    const rightChange = right.changes[index];
    if (leftChange === undefined || rightChange === undefined) {
      return 0;
    }
    if (leftChange.position !== rightChange.position) {
      return leftChange.position - rightChange.position;
    }
    if (leftChange.to !== rightChange.to) {
      return leftChange.to < rightChange.to ? -1 : 1;
    }
  }
  return left.residues < right.residues ? -1 : left.residues > right.residues ? 1 : 0;
}

/** Every editable codon must be a concrete triplet the tables can translate. */
function requireConcreteCodons(codons: readonly string[]): void {
  codons.forEach((codon, index) => {
    if (!CONCRETE_CODON.test(codon)) {
      throw new ScienceHandlerRejection(
        `${PREFIX}.ambiguous-codon`,
        `Codon ${String(index + 1)} of the region is ${JSON.stringify(codon)}; every editable codon must be a concrete A/C/G/T triplet`,
        "$.parameters.start",
      );
    }
  });
}

/** At least one codon must have a synonymous alternative, or no silent edit exists. */
function requireEditableCodons(codons: readonly string[], table: CodonTableDefinition): void {
  const editable = codons.some((codon) => synonymsOf(codon, table).length > 1);
  if (!editable) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.no-editable-codon`,
      `None of the region's ${String(codons.length)} codons has a synonymous alternative in genetic code ${String(table.id)}; no silent substitution exists`,
      "$.parameters.start",
    );
  }
}

/** Destroy mode needs at least one occurrence, and no more than the bounded search accepts. */
function requireDestroyOccurrences(
  parameters: SilentSiteEditParameters,
  occurrences: readonly SilentSiteOccurrence[],
  enzyme: ResolvedEnzyme,
): void {
  if (parameters.mode !== "destroy") {
    return;
  }
  if (occurrences.length === 0) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.no-site`,
      `${enzyme.name} (${enzyme.site}) occurs nowhere in the coding region; there is no occurrence to remove`,
      "$.parameters.enzyme",
    );
  }
  if (occurrences.length > MAX_OCCURRENCES) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.search-limited`,
      `${enzyme.name} occurs ${String(occurrences.length)} times in the coding region; the bounded search accepts at most ${String(MAX_OCCURRENCES)}`,
      "$.parameters.enzyme",
    );
  }
}

/** No qualified candidate: either every attempt introduced a stop, or nothing was reachable. */
function refuseNoCandidate(
  mode: SilentSiteMode,
  outcome: SearchOutcome,
  maxChanges: number,
  enzyme: ResolvedEnzyme,
  table: CodonTableDefinition,
): never {
  if (outcome.stopIntroductions > 0) {
    throw new ScienceHandlerRejection(
      `${PREFIX}.stop-introduced`,
      `The only ${mode === "create" ? "site-creating" : "site-breaking"} synonymous edits within ${String(maxChanges)} substituted base(s) turn a codon into a stop in genetic code ${String(table.id)}; a stop is never introduced`,
      "$.parameters.maxChanges",
    );
  }
  throw new ScienceHandlerRejection(
    `${PREFIX}.no-candidate`,
    `No ${mode === "create" ? "new " + enzyme.name : "synonymous edit that removes every " + enzyme.name} site is reachable within ${String(maxChanges)} substituted base(s); raise maxChanges or choose another enzyme`,
    "$.parameters.maxChanges",
  );
}

/** Annotate the candidates that also change the other strand's site count. */
function withSideEffectWarning(
  output: SilentSiteEditOutput,
  candidates: readonly SilentSiteCandidate[],
  mode: SilentSiteMode,
  enzyme: ResolvedEnzyme,
): SilentSiteEditOutput | ScienceHandlerResult<SilentSiteEditOutput> {
  const sideEffects = candidates.filter((candidate) =>
    mode === "create" ? candidate.removedSites.length > 0 : candidate.createdSites.length > 0,
  ).length;
  if (sideEffects === 0) {
    return output;
  }
  return withScienceDiagnostics(output, [
    diagnostic(
      `${PREFIX}.side-effect`,
      "$.outputs[0].value.candidates",
      `${String(sideEffects)} of ${String(candidates.length)} candidates also ${mode === "create" ? "remove an existing" : "create a new"} ${enzyme.name} occurrence; inspect the candidate's createdSites and removedSites before applying it`,
      "warning",
    ),
  ]);
}

/**
 * Handler for `silent-site-edit`.
 *
 * The input is the molecule the region coordinates index; the parameters are the
 * region, the enzyme, the mode and the bounds. Nothing is written: the answer is
 * a candidate edit set the caller previews and applies as one replacement.
 */
export function runSilentSiteEdit(
  parameters: SilentSiteEditParameters,
  inputs: readonly ScienceSequenceInput[],
): SilentSiteEditOutput | ScienceHandlerResult<SilentSiteEditOutput> {
  const residues = requireTemplate(inputs);
  const table = requireTable(parameters.codonTable ?? 1, "$.parameters.codonTable");
  const enzyme = resolveEnzyme(parameters.enzyme);
  const span = codingSpan(residues, parameters);

  requireConcreteCodons(span.codons);

  const protein = span.codons.map((codon) => aminoAcidFor(codon, table)).join("");
  requireEditableCodons(span.codons, table);

  const originalOccurrences = occurrencesIn(
    residues,
    enzyme.site,
    parameters.start,
    parameters.end,
  );
  requireDestroyOccurrences(parameters, originalOccurrences, enzyme);

  const context: SearchContext = {
    residues,
    regionStart: parameters.start,
    regionEnd: parameters.end,
    codingStart: span.start,
    end: span.end,
    table,
    enzyme,
    mode: parameters.mode,
    maxChanges: parameters.maxChanges ?? SILENT_SITE_DEFAULT_MAX_CHANGES,
    originalOccurrences,
    originalKeys: new Set(originalOccurrences.map(occurrenceKey)),
    spent: { used: 0 },
  };
  const outcome = parameters.mode === "create" ? createSearch(context) : destroySearch(context);
  const candidates = outcome.accepted.map((entry) => entry.candidate).sort(compareCandidates);

  if (candidates.length === 0) {
    refuseNoCandidate(parameters.mode, outcome, context.maxChanges, enzyme, table);
  }

  const output: SilentSiteEditOutput = {
    protein,
    enzyme,
    mode: parameters.mode,
    candidates,
  };
  return withSideEffectWarning(output, candidates, parameters.mode, enzyme);
}
