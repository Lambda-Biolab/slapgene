/**
 * Pure search model for the documented SnapGene 9 search surface.
 *
 * It searches the open documents only, grouping hits by document and kind. The
 * query is matched as text against feature names, types and qualifiers, primer
 * names, sequences and notes, and as an IUPAC nucleotide motif against DNA/RNA
 * residues (forward and, optionally, both strands). Three further modes mirror
 * the Find menu:
 *
 * - `any` (the Find bar): features, primers, enzyme names and nucleotide motifs.
 * - `protein`: every exact occurrence of an amino-acid query in the six
 *   translated frames of a DNA/RNA document.
 * - `similar`: mismatch- or gap-tolerant nucleotide hits.
 *
 * Every biological computation comes from `@slapgene/science`: recognition
 * sites and cuts from the shipped enzyme catalog (`fullEnzymeDefinitions`,
 * `findSites`), translation from `runTranslation` over the NCBI codon tables,
 * tolerant matching from `alignPair`, GC from `runDnaCalculations` and IUPAC
 * matching from `iupacOccurrences`. This module never carries a codon table, an
 * alignment or a restriction scan of its own; it only composes the science
 * results into rows and maps coordinates back onto the document.
 *
 * Every function here is read-only: it never mutates a document, revision or
 * selection. Navigation applies a core selection in the renderer.
 */
import {
  rangeSpan,
  type MoleculeDocument,
  type ScienceSequenceInput,
  type Span,
} from "@slapgene/core";
import {
  EXCLUDED_ENZYME_RECORDS,
  MAX_ALIGNMENT_CELLS,
  alignPair,
  codonTableById,
  findSites,
  fullEnzymeDefinitions,
  iupacOccurrences,
  occurrences,
  reverseComplement,
  runDnaCalculations,
  runTranslation,
  summarizeAlignment,
  type EnzymeDefinition,
  type RestrictionSite,
} from "@slapgene/science";
import {
  featureSpans,
  formatFeatureLocation,
  formatPrimerBinding,
  formatPrimerBindingStrand,
  formatSegment,
  resolvePrimerRowBinding,
  type EntityRef,
} from "./tables";

export type SearchKind = "feature" | "primer" | "motif" | "enzyme" | "protein" | "similar";

/** Which Find command the bar emulates. */
export type SearchMode = "any" | "protein" | "similar";

export interface SearchHit {
  readonly id: string;
  readonly kind: SearchKind;
  readonly documentId: string;
  readonly title: string;
  readonly detail: string;
  readonly location: string;
  readonly spans: readonly Span[];
}

export interface SearchKindGroup {
  readonly kind: SearchKind;
  readonly label: string;
  readonly hits: readonly SearchHit[];
}

export interface SearchDocumentGroup {
  readonly documentId: string;
  readonly name: string;
  readonly groups: readonly SearchKindGroup[];
}

/** A query-level refusal: the whole search stops instead of guessing. */
export interface SearchRefusal {
  readonly code: string;
  readonly message: string;
}

export interface SearchOutcome {
  readonly query: string;
  readonly mode: SearchMode;
  readonly normalizedMotif: string | null;
  readonly documents: readonly SearchDocumentGroup[];
  readonly hits: number;
  readonly truncated: number;
  readonly refusal: SearchRefusal | null;
  readonly notes: readonly string[];
}

/** Tolerance controls shared with `Find similar DNA sequences`. */
export type SimilarToleranceMode = "mismatch" | "gap";

export interface SimilarTolerance {
  /** `mismatch`: substitutions only. `gap`: substitutions or a gap/insertion. */
  readonly mode: SimilarToleranceMode;
  /** One allowed change for every N bases, N in 5..30. */
  readonly everyBases: number;
}

/** The tolerance the bar opens with, matching the documented default. */
export const DEFAULT_SIMILAR_TOLERANCE: SimilarTolerance = Object.freeze({
  mode: "mismatch",
  everyBases: 10,
});

export const SIMILAR_TOLERANCE_MIN_EVERY = 5;
export const SIMILAR_TOLERANCE_MAX_EVERY = 30;

/** The frequencies the tolerance dropdown offers, one per value in 5..30. */
export const SIMILAR_TOLERANCE_FREQUENCIES: readonly number[] = Object.freeze(
  Array.from(
    { length: SIMILAR_TOLERANCE_MAX_EVERY - SIMILAR_TOLERANCE_MIN_EVERY + 1 },
    (_unused, index) => SIMILAR_TOLERANCE_MIN_EVERY + index,
  ),
);

/**
 * The science budget a tolerance maps to.
 *
 * `mismatches` is the total number of non-identical alignment columns allowed
 * (substitutions plus gap columns). `indels` is the largest number of gap
 * columns allowed: zero for `mismatch`, the whole budget for `gap`. The mapping
 * happens once, here, so the dialog, the scan and its tests share one rule.
 */
export interface ToleranceBudget {
  readonly mismatches: number;
  readonly indels: number;
}

export type ToleranceBudgetOutcome =
  | { readonly ok: true; readonly budget: ToleranceBudget }
  | { readonly ok: false; readonly reason: string };

/** The standard genetic code used unless a caller asks for another table. */
export const DEFAULT_CODON_TABLE = 1;

export interface SearchOptions {
  readonly bothStrands: boolean;
  /** Defaults to `any`, the existing feature/primer/enzyme/motif bar. */
  readonly mode?: SearchMode;
  /** Defaults to `DEFAULT_SIMILAR_TOLERANCE`. */
  readonly tolerance?: SimilarTolerance;
  /** Defaults to the standard code (`DEFAULT_CODON_TABLE`). */
  readonly codonTable?: number;
}

export interface SearchModelSource {
  document(documentId: string): MoleculeDocument;
}

/** The only document-summary facts search and its grouped results consume. */
export interface SearchDocumentSummary {
  readonly documentId: string;
  readonly name: string;
  readonly molecule: MoleculeDocument["molecule"];
  readonly topology: MoleculeDocument["topology"];
  readonly length: number;
  readonly featureCount: number;
  readonly primerCount: number;
  readonly revision: number;
  readonly dirty: boolean;
}

export const SEARCH_LIMITS = Object.freeze({
  /** Cap per document and kind; the UI reports how many were omitted. */
  maxHitsPerKind: 100,
});

const KIND_LABELS: Readonly<Record<SearchKind, string>> = Object.freeze({
  feature: "Features",
  primer: "Primers",
  motif: "Sequence motifs",
  enzyme: "Enzymes",
  protein: "Translated protein",
  similar: "Similar DNA",
});

const IUPAC: Readonly<Record<string, string>> = Object.freeze({
  A: "A",
  C: "C",
  G: "G",
  T: "T",
  U: "T",
  R: "AG",
  Y: "CT",
  S: "GC",
  W: "AT",
  K: "GT",
  M: "AC",
  B: "CGT",
  D: "AGT",
  H: "ACT",
  V: "ACG",
  N: "ACGT",
});

/** The 20 standard residues plus the ambiguity codes translation can emit. */
const PROTEIN_ALPHABET = "ACDEFGHIKLMNPQRSTVWYBZJX";

/** The shipped enzyme catalog the desktop already uses (612 records). */
const ENZYME_DEFINITIONS: readonly EnzymeDefinition[] = fullEnzymeDefinitions();

const ENZYME_BY_NAME: ReadonlyMap<string, EnzymeDefinition> = new Map(
  ENZYME_DEFINITIONS.map((enzyme) => [enzyme.name.toLowerCase(), enzyme] as const),
);

const EXCLUDED_ENZYME_BY_NAME = new Map(
  EXCLUDED_ENZYME_RECORDS.map((record) => [record.name.toLowerCase(), record] as const),
);

/**
 * Scoring for tolerant matching: a match gains one, and every mismatch or gap
 * column costs one, so the science alignment's penalty is exactly the number of
 * changes the budget counts.
 */
const SIMILAR_ALIGNMENT = Object.freeze({
  match: 1,
  mismatch: -1,
  gapOpen: -1,
  gapExtend: -1,
});

/**
 * Scoring for mismatch mode, where a substitution is the only change allowed.
 *
 * The gap-aware scoring above can prefer a gapped alignment for a window whose
 * ungapped comparison is within budget; that alignment is then rejected for
 * carrying a gap, hiding a hit the mode defines. Pricing a gap column beyond
 * any score a bounded window can reach makes the science aligner return the
 * ungapped comparison. The shipped gap scoring is unchanged and still used
 * whenever an indel is allowed.
 */
const SIMILAR_MISMATCH_ALIGNMENT = Object.freeze({
  ...SIMILAR_ALIGNMENT,
  gapOpen: -1_000_000,
  gapExtend: -1_000_000,
});

function foldCircular(value: number, size: number): number {
  return ((value % size) + size) % size;
}

/** The IUPAC code whose allowed bases are exactly `bases`, or null for none. */
function iupacCodeForBases(bases: readonly string[]): string | null {
  const wanted = [...bases].sort().join("");
  for (const [code, allowed] of Object.entries(IUPAC)) {
    if ([...allowed].sort().join("") === wanted) return code;
  }
  return null;
}

function normalizeMotif(query: string): string | null {
  const compact = query.replace(/\s+/gu, "").toUpperCase();
  if (compact.length === 0) return null;
  for (const character of compact) {
    if (!Object.prototype.hasOwnProperty.call(IUPAC, character)) return null;
  }
  return compact;
}

/**
 * Normalize the similar-DNA query to one IUPAC code per position.
 *
 * A plain IUPAC code keeps its own allowed bases. The documented `!` prefix is
 * an exclusion: `!T` forbids T at the next position and `!(TA)` forbids both T
 * and A there. Each exclusion is folded to the IUPAC code for the remaining
 * bases, so the existing expansion and alignment score it like any other
 * degenerate position. RNA `U` is read as `T`, and `display` keeps the query
 * spelling for the hit title.
 */
function normalizeSimilarQuery(
  query: string,
):
  | { readonly ok: true; readonly pattern: string; readonly display: string }
  | { readonly ok: false; readonly message: string } {
  const compact = query.replace(/\s+/gu, "").toUpperCase().replaceAll("U", "T");
  if (compact.length === 0) {
    return { ok: false, message: "Similar DNA search needs a nucleotide query." };
  }
  let pattern = "";
  let index = 0;
  while (index < compact.length) {
    const token = similarToken(compact, index);
    if (!token.ok) return token;
    pattern += token.pattern;
    index = token.next;
  }
  return { ok: true, pattern, display: compact };
}

/** One accepted query position and the index the scan resumes at. */
type SimilarToken =
  | { readonly ok: true; readonly pattern: string; readonly next: number }
  | { readonly ok: false; readonly message: string };

/** Read one plain IUPAC code or `!` exclusion at `index`. */
function similarToken(compact: string, index: number): SimilarToken {
  const character = compact.charAt(index);
  if (character === "!") return exclusionToken(compact, index);
  if (character === "(" || character === ")") {
    return {
      ok: false,
      message: `Similar DNA search refuses ${JSON.stringify(character)}: only a ! exclusion may use parentheses.`,
    };
  }
  if (!Object.prototype.hasOwnProperty.call(IUPAC, character)) {
    return {
      ok: false,
      message: `Similar DNA search refuses ${JSON.stringify(character)}: it is not an IUPAC nucleotide code or a ! exclusion.`,
    };
  }
  return { ok: true, pattern: character, next: index + 1 };
}

/** Read one `!` exclusion and fold it to the code for the bases it allows. */
function exclusionToken(compact: string, index: number): SimilarToken {
  const parsed = parseExclusion(compact, index);
  if (!parsed.ok) return parsed;
  const code = exclusionCode(parsed.text, compact.slice(index, parsed.end + 1));
  if (!code.ok) return code;
  return { ok: true, pattern: code.code, next: parsed.end + 1 };
}

type ExclusionParse =
  | { readonly ok: true; readonly text: string; readonly end: number }
  | { readonly ok: false; readonly message: string };

/** The text an exclusion names and the index of its last character. */
function parseExclusion(compact: string, index: number): ExclusionParse {
  if (compact.charAt(index + 1) !== "(") return singleExclusion(compact, index);
  const close = compact.indexOf(")", index + 2);
  if (close === -1) {
    return {
      ok: false,
      message: 'Similar DNA search refuses an unclosed exclusion group; close it with ")".',
    };
  }
  const text = compact.slice(index + 2, close);
  if (text.length === 0) {
    return { ok: false, message: "Similar DNA search refuses an empty exclusion group." };
  }
  return { ok: true, text, end: close };
}

/** A one-character exclusion after the `!`. */
function singleExclusion(compact: string, index: number): ExclusionParse {
  const text = compact.charAt(index + 1);
  if (text.length === 0) {
    return {
      ok: false,
      message: 'Similar DNA search refuses a trailing "!"; name the base or group to exclude.',
    };
  }
  return { ok: true, text, end: index + 1 };
}

/** The IUPAC code for the bases an exclusion leaves, or the refusal. */
function exclusionCode(
  text: string,
  source: string,
): { readonly ok: true; readonly code: string } | { readonly ok: false; readonly message: string } {
  const excluded = new Set<string>();
  for (const symbol of text) {
    const bases = IUPAC[symbol];
    if (bases === undefined) {
      return {
        ok: false,
        message: `Similar DNA search refuses ${JSON.stringify(symbol)} in an exclusion: it is not an IUPAC nucleotide code.`,
      };
    }
    for (const base of bases) excluded.add(base);
  }
  const allowed = ["A", "C", "G", "T"].filter((base) => !excluded.has(base));
  const code = iupacCodeForBases(allowed);
  if (code === null) {
    return {
      ok: false,
      message: `Similar DNA search refuses ${JSON.stringify(source)}: it excludes every base.`,
    };
  }
  return { ok: true, code };
}

/** A protein query, with a quoted sequence accepted and whitespace ignored. */
function normalizeProteinQuery(
  query: string,
):
  | { readonly ok: true; readonly sequence: string }
  | { readonly ok: false; readonly message: string } {
  const unquoted = query.replace(/^"(.*)"$/u, "$1");
  const compact = unquoted.replace(/\s+/gu, "").toUpperCase();
  if (compact.length === 0) {
    return { ok: false, message: "Protein search needs a protein sequence." };
  }
  for (const character of compact) {
    if (character === "*") {
      return {
        ok: false,
        message: 'Protein search refuses the stop symbol "*"; search a peptide without a stop.',
      };
    }
    if (!PROTEIN_ALPHABET.includes(character)) {
      return {
        ok: false,
        message: `Protein search refuses ${JSON.stringify(character)}: it is not an amino-acid letter (${PROTEIN_ALPHABET}).`,
      };
    }
  }
  return { ok: true, sequence: compact };
}

/**
 * Convert the UI tolerance to the science budget exactly once.
 *
 * A query of `floor(length / everyBases)` changes: fewer than one change cannot
 * be applied, and a frequency outside 5..30 is refused rather than clamped, so
 * the bar never searches with a tolerance the user did not choose.
 */
export function toleranceBudget(
  queryLength: number,
  tolerance: SimilarTolerance,
): ToleranceBudgetOutcome {
  if (!Number.isSafeInteger(queryLength) || queryLength <= 0) {
    return { ok: false, reason: "A similar-DNA search needs a non-empty query." };
  }
  const everyBases = tolerance.everyBases;
  if (
    !Number.isSafeInteger(everyBases) ||
    everyBases < SIMILAR_TOLERANCE_MIN_EVERY ||
    everyBases > SIMILAR_TOLERANCE_MAX_EVERY
  ) {
    return {
      ok: false,
      reason: `A tolerance of one change every ${String(everyBases)} bases is outside the ${String(SIMILAR_TOLERANCE_MIN_EVERY)}..${String(SIMILAR_TOLERANCE_MAX_EVERY)} range the bar offers.`,
    };
  }
  const changes = Math.floor(queryLength / everyBases);
  if (changes < 1) {
    return {
      ok: false,
      reason: `One change every ${String(everyBases)} bases allows no change in a ${String(queryLength)}-base query, so the tolerance cannot be applied.`,
    };
  }
  return {
    ok: true,
    budget: { mismatches: changes, indels: tolerance.mode === "gap" ? changes : 0 },
  };
}

/**
 * Motif start positions from the science IUPAC scanner.
 *
 * A circular molecule is scanned as its first `length - 1` bases appended to
 * itself, so a site that crosses the origin is found in full; only starts
 * inside the molecule are kept, which leaves the wrap itself to `wrapSpans`.
 */
function motifStarts(sequence: string, pattern: string, circular: boolean): readonly number[] {
  const length = pattern.length;
  if (length === 0 || sequence.length === 0) return [];
  const haystack = circular ? `${sequence}${sequence.slice(0, Math.max(0, length - 1))}` : sequence;
  return iupacOccurrences(haystack, pattern).filter((start) => start < sequence.length);
}

/** A span of `length` bases from `start`, split in two across a circular origin. */
function wrapSpans(
  start: number,
  length: number,
  sequenceLength: number,
  circular: boolean,
): readonly Span[] {
  const end = start + length;
  if (!circular || end <= sequenceLength) return [rangeSpan(start, Math.min(end, sequenceLength))];
  const first = rangeSpan(start, sequenceLength);
  const second = rangeSpan(0, end - sequenceLength);
  return [first, second];
}

/** True when any range in `spans` overlaps any already accepted range. */
function spansOverlap(spans: readonly Span[], accepted: readonly Span[]): boolean {
  return spans.some((span) =>
    accepted.some((other) => span.start < other.end && other.start < span.end),
  );
}

function formatSpans(spans: readonly Span[]): string {
  return spans.map((span) => formatSegment(span.start, span.end)).join(" + ");
}

function textMatches(haystack: string, needle: string): boolean {
  return haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase());
}

function featureText(document: MoleculeDocument, index: number): string {
  const feature = document.features[index];
  if (feature === undefined) return "";
  return [
    feature.name,
    feature.type,
    ...feature.qualifiers.map((qualifier) => `${qualifier.key} ${qualifier.value}`),
  ].join("\n");
}

function primerText(document: MoleculeDocument, index: number): string {
  const primer = document.primers[index];
  if (primer === undefined) return "";
  return [primer.name, primer.sequence, primer.notes].join("\n");
}

/** One science request input built from document facts, never from a copy. */
function sequenceInput(document: MoleculeDocument, residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
    residues,
  };
}

/** GC of a nucleotide span, from the science's own `dna-calculations` rule. */
function gcPercent(document: MoleculeDocument, residues: string): number | null {
  try {
    const calculation = runDnaCalculations({ doubleStranded: false, circular: false }, [
      sequenceInput(document, residues),
    ]);
    return calculation.gcFraction * 100;
  } catch {
    return null;
  }
}

function plural(count: number, singular: string, many: string): string {
  return `${String(count)} ${count === 1 ? singular : many}`;
}

function enzymeOverhangLabel(overhang: EnzymeDefinition["overhang"]): string {
  return overhang === "blunt" ? "blunt ends" : `${overhang} overhang`;
}

/**
 * Enzyme hits for a query that names exactly one catalog enzyme.
 *
 * An unknown name is not an error: the query simply returns no enzyme group. A
 * circular document is scanned as `residues + residues`, the same circle written
 * twice, so an origin-spanning site is found in full; only the first copy of a
 * site is kept and its cut is folded back into the molecule. The recognition
 * match and every cut come from the science, never from this module.
 */
function enzymeGroup(
  summary: SearchDocumentSummary,
  document: MoleculeDocument,
  query: string,
  notes: string[],
): SearchKindGroup | null {
  if (query.length === 0) return null;
  if (document.molecule !== "dna") return null;
  const excluded = EXCLUDED_ENZYME_BY_NAME.get(query.toLowerCase());
  if (excluded !== undefined) {
    notes.push(
      `${summary.name}: ${excluded.name} cuts twice at two recognition-adjacent positions, so one cut position cannot be reported for it (${excluded.reason}).`,
    );
    return null;
  }
  const enzyme = ENZYME_BY_NAME.get(query.toLowerCase());
  if (enzyme === undefined) return null;
  const hits = enzymeHits(summary, document, enzyme);
  if (hits.length === 0) return null;
  return { kind: "enzyme", label: KIND_LABELS.enzyme, hits };
}

/** Every distinct site the enzyme has in the document, capped for display. */
function enzymeHits(
  summary: SearchDocumentSummary,
  document: MoleculeDocument,
  enzyme: EnzymeDefinition,
): SearchHit[] {
  const sequence = document.residues.toUpperCase();
  const size = sequence.length;
  const circular = document.topology === "circular" && size > 1;
  const haystack = circular ? `${sequence}${sequence}` : sequence;
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  for (const site of findSites(haystack, [enzyme])) {
    if (circular && site.position >= size) continue;
    const { position, cut, strandLabel } = foldedSite(site, size, circular);
    const key = `${strandLabel}:${String(position)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (hits.length >= SEARCH_LIMITS.maxHitsPerKind) break;
    const spans = wrapSpans(position, enzyme.site.length, size, circular);
    hits.push({
      id: `enzyme:${summary.documentId}:${enzyme.name}:${strandLabel}:${String(position)}`,
      kind: "enzyme",
      documentId: summary.documentId,
      title: enzyme.name,
      detail: `${strandLabel} strand · cut at ${String(cut + 1)} · ${enzymeOverhangLabel(enzyme.overhang)}`,
      location: formatSpans(spans),
      spans,
    });
  }
  return hits;
}

/** One science site folded into the molecule, with its display strand label. */
function foldedSite(
  site: RestrictionSite,
  size: number,
  circular: boolean,
): { readonly position: number; readonly cut: number; readonly strandLabel: "top" | "bottom" } {
  return {
    position: circular ? foldCircular(site.position, size) : site.position,
    cut: circular ? foldCircular(site.cut, size) : site.cut,
    strandLabel: site.strand === 1 ? "top" : "bottom",
  };
}

function translationOf(
  document: MoleculeDocument,
  residues: string,
  frame: 0 | 1 | 2,
  codonTable: number,
): string {
  return runTranslation({ codonTable, frame }, [sequenceInput(document, residues)]).residues;
}

/**
 * Exact peptide occurrences in every frame of the document.
 *
 * Overlapping occurrences inside one frame are all reported, the same rule the
 * nucleotide motif search uses; a hit in another frame is a different reading,
 * so it is reported separately rather than merged. Translation reads the
 * document's own residue order (one rotation) on both strands, exactly as
 * `science.translation` defines it.
 */
function proteinGroup(
  summary: SearchDocumentSummary,
  document: MoleculeDocument,
  peptide: string,
  options: SearchOptions,
  notes: string[],
): { readonly group: SearchKindGroup | null; readonly truncated: number } {
  if (peptide.length === 0) return { group: null, truncated: 0 };
  const codonTable = proteinQueryRefusal(summary, document, options, notes);
  if (codonTable === null) return { group: null, truncated: 0 };
  const sequence = document.residues.toUpperCase().replaceAll("U", "T");
  const hits: SearchHit[] = [];
  let truncated = 0;
  for (const { strand, residues } of proteinStrands(sequence, options.bothStrands === true)) {
    for (const frame of [0, 1, 2] as const) {
      const frameHits = proteinFrameHits(
        { summary, document, peptide, sequence, codonTable, residues, strand, frame },
        SEARCH_LIMITS.maxHitsPerKind - hits.length,
      );
      hits.push(...frameHits.hits);
      truncated += frameHits.truncated;
    }
  }
  return {
    group: hits.length === 0 ? null : { kind: "protein", label: KIND_LABELS.protein, hits },
    truncated,
  };
}

/**
 * The codon table to translate with, or null (with the note) when this
 * document or table cannot be searched.
 */
function proteinQueryRefusal(
  summary: SearchDocumentSummary,
  document: MoleculeDocument,
  options: SearchOptions,
  notes: string[],
): number | null {
  if (document.molecule === "protein") {
    notes.push(
      `${summary.name}: translated protein search applies to DNA documents; this is a protein document.`,
    );
    return null;
  }
  const codonTable = options.codonTable ?? DEFAULT_CODON_TABLE;
  if (codonTableById(codonTable) === undefined) {
    notes.push(
      `${summary.name}: genetic code ${String(codonTable)} is not defined, so no frame was translated.`,
    );
    return null;
  }
  return codonTable;
}

/** The strands a protein search reads: forward, plus the reverse complement. */
function proteinStrands(
  sequence: string,
  bothStrands: boolean,
): readonly { readonly strand: 1 | -1; readonly residues: string }[] {
  if (!bothStrands) return [{ strand: 1, residues: sequence }];
  return [
    { strand: 1, residues: sequence },
    { strand: -1, residues: reverseComplement(sequence) },
  ];
}

/** One peptide occurrence as a hit, or null when it runs past the molecule. */
function proteinHit(
  summary: SearchDocumentSummary,
  document: MoleculeDocument,
  peptide: string,
  sequence: string,
  strand: 1 | -1,
  frame: 0 | 1 | 2,
  start: number,
): SearchHit | null {
  const length = peptide.length * 3;
  if (start + length > sequence.length) return null;
  const documentStart = strand === 1 ? start : sequence.length - (start + length);
  const documentEnd = documentStart + length;
  const spanResidues = sequence.slice(documentStart, documentEnd);
  const gc = gcPercent(document, spanResidues);
  const frameLabel = `${strand === 1 ? "+" : "-"}${String(frame + 1)}`;
  return {
    id: `protein:${summary.documentId}:${String(strand)}:${String(documentStart)}`,
    kind: "protein",
    documentId: summary.documentId,
    title: `Protein ${peptide} (frame ${frameLabel})`,
    detail: `${peptide} · frame ${frameLabel}${gc === null ? "" : ` · GC ${gc.toFixed(1)}%`}`,
    location: formatSpans([rangeSpan(documentStart, documentEnd)]),
    spans: [rangeSpan(documentStart, documentEnd)],
  };
}

/**
 * One reading frame's peptide hits, capped by the remaining per-kind budget.
 * Occurrences seen after the budget is spent count as truncated, which is the
 * same order the search reports them in.
 */
function proteinFrameHits(
  query: {
    readonly summary: SearchDocumentSummary;
    readonly document: MoleculeDocument;
    readonly peptide: string;
    readonly sequence: string;
    readonly codonTable: number;
    readonly residues: string;
    readonly strand: 1 | -1;
    readonly frame: 0 | 1 | 2;
  },
  budget: number,
): { readonly hits: readonly SearchHit[]; readonly truncated: number } {
  const translated = translationOf(query.document, query.residues, query.frame, query.codonTable);
  const hits: SearchHit[] = [];
  let truncated = 0;
  for (const index of occurrences(translated, query.peptide)) {
    if (hits.length >= budget) {
      truncated += 1;
      continue;
    }
    const hit = proteinHit(
      query.summary,
      query.document,
      query.peptide,
      query.sequence,
      query.strand,
      query.frame,
      query.frame + index * 3,
    );
    if (hit !== null) hits.push(hit);
  }
  return { hits, truncated };
}

interface SimilarScanHit {
  readonly start: number;
  readonly length: number;
  readonly mismatches: number;
  readonly gaps: number;
}

/** A cap on IUPAC expansion; a query with more concrete forms is refused. */
const MAX_SIMILAR_VARIANTS = 256;

/**
 * Expand an IUPAC pattern to the concrete sequences the character-exact
 * alignment scores, or null when the expansion exceeds the cap.
 */
function expandIupacPattern(pattern: string): readonly string[] | null {
  let variants: string[] = [""];
  for (const character of pattern) {
    const bases = IUPAC[character];
    if (bases === undefined) return null;
    const next: string[] = [];
    for (const prefix of variants) {
      for (const base of bases) next.push(prefix + base);
    }
    if (next.length > MAX_SIMILAR_VARIANTS) return null;
    variants = next;
  }
  return variants;
}

/** Split `pattern` into `count` contiguous chunks for exact-anchor seeding. */
function splitChunks(
  pattern: string,
  count: number,
): readonly { readonly offset: number; readonly text: string }[] {
  const chunks: { offset: number; text: string }[] = [];
  for (let index = 0; index < count; index += 1) {
    const start = Math.floor((index * pattern.length) / count);
    const end = Math.floor(((index + 1) * pattern.length) / count);
    if (end > start) chunks.push({ offset: start, text: pattern.slice(start, end) });
  }
  return chunks;
}

/**
 * Scan one strand for tolerant matches.
 *
 * Candidate starts come from the science's IUPAC matcher: with at most C
 * changes, the pattern splits into C + 1 chunks and at least one chunk is
 * untouched by a mismatch or gap, so its exact occurrence (shifted by at most
 * the allowed gap count when an indel precedes it) brackets the true start. The
 * candidate is then scored by the science's alignment, so this is one alignment
 * path, not a second algorithm.
 *
 * Tie order, in order: the lowest start wins; the window whose length is closest
 * to the query wins; shorter wins; hits on one strand never overlap, because a
 * start inside an accepted hit is skipped.
 */
function scanSimilar(
  haystack: string,
  pattern: string,
  variants: readonly string[],
  budget: ToleranceBudget,
): readonly SimilarScanHit[] {
  const changes = budget.mismatches;
  const maxIndel = budget.indels;
  const lengths = windowLengths(pattern.length, maxIndel);
  const candidatesByStart: SimilarScanHit[] = [];
  for (const start of candidateStarts(haystack, pattern, maxIndel, changes)) {
    const best = bestWindow(start, lengths, haystack, variants, maxIndel, changes);
    if (best !== null) candidatesByStart.push(best);
  }
  // Fewest changes wins; equal changes fall back to the lowest start, then the
  // shortest window. Accepted hits never overlap, so a shifted near-copy of an
  // accepted hit is not listed twice.
  candidatesByStart.sort((left, right) => {
    const leftChanges = left.mismatches + left.gaps;
    const rightChanges = right.mismatches + right.gaps;
    if (leftChanges !== rightChanges) return leftChanges - rightChanges;
    if (left.start !== right.start) return left.start - right.start;
    return left.length - right.length;
  });
  const hits: SimilarScanHit[] = [];
  let acceptedUntil = -1;
  for (const candidate of candidatesByStart) {
    if (candidate.start < acceptedUntil) continue;
    hits.push(candidate);
    acceptedUntil = candidate.start + candidate.length;
  }
  return hits;
}

/** Candidate starts from the exact-anchor seeding, in ascending order. */
function candidateStarts(
  haystack: string,
  pattern: string,
  maxIndel: number,
  changes: number,
): readonly number[] {
  const candidates = new Set<number>();
  for (const chunk of splitChunks(pattern, changes + 1)) {
    for (const anchor of iupacOccurrences(haystack, chunk.text)) {
      for (let delta = -maxIndel; delta <= maxIndel; delta += 1) {
        const start = anchor - chunk.offset + delta;
        if (start < 0 || start >= haystack.length) continue;
        candidates.add(start);
      }
    }
  }
  return [...candidates].sort((left, right) => left - right);
}

/** The window lengths the scan scores, from the query length and the indel budget. */
function windowLengths(length: number, maxIndel: number): number[] {
  const lengths: number[] = [length];
  for (let offset = 1; offset <= maxIndel; offset += 1) {
    if (length - offset > 0) lengths.push(length - offset);
    lengths.push(length + offset);
  }
  return lengths;
}

/** The best-scoring window at one start, or null when none is tolerated. */
function bestWindow(
  start: number,
  lengths: readonly number[],
  haystack: string,
  variants: readonly string[],
  maxIndel: number,
  changes: number,
): SimilarScanHit | null {
  let best: SimilarScanHit | null = null;
  for (const windowLength of lengths) {
    const windowBest = bestVariant(start, windowLength, haystack, variants, maxIndel, changes);
    if (windowBest !== null && (best === null || fewerChanges(windowBest, best))) {
      best = windowBest;
    }
  }
  return best;
}

/** The best-scoring variant for one window, or null when none is tolerated. */
function bestVariant(
  start: number,
  windowLength: number,
  haystack: string,
  variants: readonly string[],
  maxIndel: number,
  changes: number,
): SimilarScanHit | null {
  if (start + windowLength > haystack.length) return null;
  const window = haystack.slice(start, start + windowLength);
  let windowBest: SimilarScanHit | null = null;
  for (const variant of variants) {
    let alignment;
    try {
      alignment = alignPair(window, variant, {
        ...(maxIndel === 0 ? SIMILAR_MISMATCH_ALIGNMENT : SIMILAR_ALIGNMENT),
        mode: "global",
      });
    } catch {
      continue;
    }
    const summary = summarizeAlignment(alignment.target, alignment.query);
    if (summary.gaps > maxIndel) continue;
    if (summary.mismatches + summary.gaps > changes) continue;
    const candidate: SimilarScanHit = {
      start,
      length: windowLength,
      mismatches: summary.mismatches,
      gaps: summary.gaps,
    };
    if (windowBest === null || fewerChanges(candidate, windowBest)) windowBest = candidate;
  }
  return windowBest;
}

/** True when the left hit takes fewer changes than the right one. */
function fewerChanges(
  left: { readonly mismatches: number; readonly gaps: number },
  right: { readonly mismatches: number; readonly gaps: number },
): boolean {
  return left.mismatches + left.gaps < right.mismatches + right.gaps;
}

/**
 * Tolerant nucleotide hits on one or both strands, in forward coordinates.
 *
 * A circular document is scanned as one extra turn so an origin-spanning hit is
 * found; only starts inside the molecule are reported and the span wraps.
 */
function similarGroup(
  summary: SearchDocumentSummary,
  document: MoleculeDocument,
  pattern: string,
  display: string,
  variants: readonly string[],
  budget: ToleranceBudget,
  options: SearchOptions,
  notes: string[],
): { readonly group: SearchKindGroup | null; readonly truncated: number } {
  if (pattern.length === 0) return { group: null, truncated: 0 };
  if (document.molecule === "protein") {
    notes.push(
      `${summary.name}: similar DNA search applies to nucleotide documents; this is a protein document.`,
    );
    return { group: null, truncated: 0 };
  }
  const windowLength = pattern.length + budget.indels;
  if ((windowLength + 1) * (pattern.length + 1) > MAX_ALIGNMENT_CELLS) {
    notes.push(
      `${summary.name}: a ${String(pattern.length)}-base query with ${String(budget.mismatches)} tolerated changes is larger than the science alignment limit.`,
    );
    return { group: null, truncated: 0 };
  }
  const sequence = document.residues.toUpperCase().replaceAll("U", "T");
  const size = sequence.length;
  const circular = circularScan(document, size);
  const strands = similarStrands(sequence, circular, options.bothStrands === true);
  // Fewest changes wins across both strands, not per strand, so a forward hit
  // cannot hide an overlapping reverse hit that is a closer copy of the query.
  const matches = strands
    .flatMap(({ strand, haystack }) =>
      scanSimilar(haystack, pattern, variants, budget).map((match) => ({ strand, match })),
    )
    .sort((left, right) => similarOrder(left, right, size, circular));
  const hits: SearchHit[] = [];
  const state: SimilarMatchState = { seen: new Set<string>(), acceptedSpans: [] };
  let truncated = 0;
  for (const { strand, match } of matches) {
    const candidate = similarCandidate(match, strand, state, {
      summary,
      display,
      size,
      circular,
    });
    if (candidate === null) continue;
    if (hits.length >= SEARCH_LIMITS.maxHitsPerKind) {
      truncated += 1;
      continue;
    }
    state.acceptedSpans.push(...candidate.spans);
    hits.push(candidate.hit);
  }
  hits.sort((left, right) => {
    const leftStart = left.spans[0]?.start ?? 0;
    const rightStart = right.spans[0]?.start ?? 0;
    if (leftStart !== rightStart) return leftStart - rightStart;
    return left.id.localeCompare(right.id);
  });
  return {
    group: hits.length === 0 ? null : { kind: "similar", label: KIND_LABELS.similar, hits },
    truncated,
  };
}

/** True when the document is scanned as one circle written twice. */
function circularScan(document: MoleculeDocument, size: number): boolean {
  return document.topology === "circular" && size > 1;
}

/** The strands a similar search reads, each already doubled on a circle. */
function similarStrands(
  sequence: string,
  circular: boolean,
  bothStrands: boolean,
): readonly { readonly strand: "forward" | "reverse"; readonly haystack: string }[] {
  const doubled = circular ? `${sequence}${sequence}` : sequence;
  if (!bothStrands) return [{ strand: "forward", haystack: doubled }];
  const reverse = reverseComplement(sequence);
  return [
    { strand: "forward", haystack: doubled },
    { strand: "reverse", haystack: circular ? `${reverse}${reverse}` : reverse },
  ];
}

/** One strand's tolerated match, kept with its strand until acceptance. */
interface SimilarMatch {
  readonly strand: "forward" | "reverse";
  readonly match: SimilarScanHit;
}

/**
 * Cross-strand order: fewest changes first, then the lowest forward start, then
 * the forward strand, then the shortest window.
 *
 * The strand only breaks a start tie, so a palindromic site keeps its forward
 * row instead of two rows for one locus. One accepted hit suppresses every
 * later match it overlaps, whichever strand that match is on.
 */
function similarOrder(
  left: SimilarMatch,
  right: SimilarMatch,
  size: number,
  circular: boolean,
): number {
  const leftChanges = left.match.mismatches + left.match.gaps;
  const rightChanges = right.match.mismatches + right.match.gaps;
  if (leftChanges !== rightChanges) return leftChanges - rightChanges;
  const leftStart = matchStart(left.strand, left.match, size, circular) ?? Number.MAX_SAFE_INTEGER;
  const rightStart =
    matchStart(right.strand, right.match, size, circular) ?? Number.MAX_SAFE_INTEGER;
  if (leftStart !== rightStart) return leftStart - rightStart;
  if (left.strand !== right.strand) return left.strand === "forward" ? -1 : 1;
  return left.match.length - right.match.length;
}

/** Dedupe bookkeeping shared by every match of one similar scan. */
interface SimilarMatchState {
  readonly seen: Set<string>;
  readonly acceptedSpans: Span[];
}

/** The hit a match contributes, or null when it is outside or already taken. */
function similarCandidate(
  match: SimilarScanHit,
  strand: "forward" | "reverse",
  state: SimilarMatchState,
  context: {
    readonly summary: SearchDocumentSummary;
    readonly display: string;
    readonly size: number;
    readonly circular: boolean;
  },
): { readonly hit: SearchHit; readonly spans: readonly Span[] } | null {
  if (context.circular && match.start >= context.size) return null;
  const start = matchStart(strand, match, context.size, context.circular);
  if (start === null) return null;
  const key = `${strand}:${String(start)}`;
  if (state.seen.has(key)) return null;
  state.seen.add(key);
  const spans = wrapSpans(start, match.length, context.size, context.circular);
  // A palindrome reaches the same site from both strands; keep one row and
  // never let an opposite-strand hit overlap an accepted one.
  if (spansOverlap(spans, state.acceptedSpans)) return null;
  return {
    spans,
    hit: {
      id: `similar:${context.summary.documentId}:${strand}:${String(start)}`,
      kind: "similar",
      documentId: context.summary.documentId,
      title: `Similar ${context.display}${strand === "reverse" ? " (reverse strand)" : ""}`,
      detail: `${String(match.length)} nt · ${plural(match.mismatches, "mismatch", "mismatches")} · ${plural(match.gaps, "gap", "gaps")}`,
      location: formatSpans(spans),
      spans,
    },
  };
}

/** The forward-coordinate start for a match on either strand, or null past the origin. */
function matchStart(
  strand: "forward" | "reverse",
  match: SimilarScanHit,
  size: number,
  circular: boolean,
): number | null {
  if (strand === "forward") {
    return circular ? foldCircular(match.start, size) : match.start;
  }
  const start = circular
    ? foldCircular(size - (match.start + match.length), size)
    : size - (match.start + match.length);
  return start < 0 ? null : start;
}

interface DocumentSearchContext {
  readonly mode: SearchMode;
  readonly motif: string | null;
  readonly protein: string | null;
  readonly similar: {
    readonly pattern: string;
    readonly display: string;
    readonly variants: readonly string[];
    readonly budget: ToleranceBudget;
  } | null;
  readonly options: SearchOptions;
}

/** One kind's hits and how many further hits the display cap withheld. */
interface HitSection {
  readonly group: SearchKindGroup | null;
  readonly truncated: number;
}

function buildDocumentHits(
  summary: SearchDocumentSummary,
  document: MoleculeDocument,
  query: string,
  context: DocumentSearchContext,
): {
  readonly groups: readonly SearchKindGroup[];
  readonly truncated: number;
  readonly notes: string[];
} {
  const notes: string[] = [];
  const trimmed = query.trim();
  const sections: HitSection[] = [];

  if (context.mode === "any" && trimmed.length > 0) {
    sections.push(featureSection(summary, document, trimmed));
    sections.push(primerSection(summary, document, trimmed));
  }
  if (context.mode === "any") {
    sections.push(motifSection(summary, document, context, notes));
    sections.push({ group: enzymeGroup(summary, document, trimmed, notes), truncated: 0 });
  }
  if (context.mode === "protein" && context.protein !== null) {
    sections.push(proteinGroup(summary, document, context.protein, context.options, notes));
  }
  if (context.mode === "similar" && context.similar !== null) {
    sections.push(
      similarGroup(
        summary,
        document,
        context.similar.pattern,
        context.similar.display,
        context.similar.variants,
        context.similar.budget,
        context.options,
        notes,
      ),
    );
  }

  return {
    groups: sections.flatMap((section) => (section.group === null ? [] : [section.group])),
    truncated: sections.reduce((total, section) => total + section.truncated, 0),
    notes,
  };
}

/** Feature rows whose text contains the query. */
function featureSection(
  summary: SearchDocumentSummary,
  document: MoleculeDocument,
  trimmed: string,
): HitSection {
  const hits: SearchHit[] = [];
  let truncated = 0;
  for (let index = 0; index < document.features.length; index += 1) {
    const feature = document.features[index];
    if (feature === undefined || !textMatches(featureText(document, index), trimmed)) continue;
    if (hits.length >= SEARCH_LIMITS.maxHitsPerKind) {
      truncated += 1;
      continue;
    }
    hits.push({
      id: `feature:${feature.id}`,
      kind: "feature",
      documentId: summary.documentId,
      title: feature.name,
      detail: `${feature.type} · ${feature.strand} strand`,
      location: formatFeatureLocation(feature.location),
      spans: featureSpans(feature.location),
    });
  }
  return {
    group: hits.length === 0 ? null : { kind: "feature", label: KIND_LABELS.feature, hits },
    truncated,
  };
}

/** Primer rows whose text contains the query. */
function primerSection(
  summary: SearchDocumentSummary,
  document: MoleculeDocument,
  trimmed: string,
): HitSection {
  const hits: SearchHit[] = [];
  let truncated = 0;
  for (let index = 0; index < document.primers.length; index += 1) {
    const primer = document.primers[index];
    if (primer === undefined || !textMatches(primerText(document, index), trimmed)) continue;
    if (hits.length >= SEARCH_LIMITS.maxHitsPerKind) {
      truncated += 1;
      continue;
    }
    const resolved = resolvePrimerRowBinding(primer, document);
    hits.push({
      id: `primer:${primer.id}`,
      kind: "primer",
      documentId: summary.documentId,
      title: primer.name,
      detail: `${primer.sequence} · ${formatPrimerBindingStrand(resolved)}`,
      location: formatPrimerBinding(resolved),
      spans: resolved.binding === null ? [] : [resolved.binding.span],
    });
  }
  return {
    group: hits.length === 0 ? null : { kind: "primer", label: KIND_LABELS.primer, hits },
    truncated,
  };
}

/** Motif rows for the parsed nucleotide query, on one or both strands. */
function motifSection(
  summary: SearchDocumentSummary,
  document: MoleculeDocument,
  context: DocumentSearchContext,
  notes: string[],
): HitSection {
  const hits: SearchHit[] = [];
  let truncated = 0;
  const motif = context.motif;
  if (motif === null) return { group: null, truncated: 0 };
  if (document.molecule === "protein") {
    notes.push(`${summary.name}: nucleotide motif search is unavailable for protein documents.`);
    return { group: null, truncated: 0 };
  }
  const sequence = document.residues.toUpperCase().replaceAll("U", "T");
  const circular = document.topology === "circular";
  const strands = motifStrands(motif, context.options.bothStrands === true);
  const seen = new Set<string>();
  for (const { strand, pattern } of strands) {
    for (const start of motifStarts(sequence, pattern, circular)) {
      const key = `${strand}:${String(start)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (hits.length >= SEARCH_LIMITS.maxHitsPerKind) {
        truncated += 1;
        continue;
      }
      const spans = wrapSpans(start, motif.length, sequence.length, circular);
      hits.push({
        id: `motif:${summary.documentId}:${strand}:${String(start)}`,
        kind: "motif",
        documentId: summary.documentId,
        title: `Motif ${motif}${strand === "reverse" ? " (reverse strand)" : ""}`,
        detail: `${document.molecule.toUpperCase()} ${document.topology} · ${String(motif.length)} nt`,
        location: formatSpans(spans),
        spans,
      });
    }
  }
  return {
    group: hits.length === 0 ? null : { kind: "motif", label: KIND_LABELS.motif, hits },
    truncated,
  };
}

/** The motif strands to scan: forward, plus its reverse complement on request. */
function motifStrands(
  motif: string,
  bothStrands: boolean,
): readonly { readonly strand: "forward" | "reverse"; readonly pattern: string }[] {
  const forward = motif.replaceAll("U", "T");
  if (!bothStrands) return [{ strand: "forward", pattern: forward }];
  return [
    { strand: "forward", pattern: forward },
    { strand: "reverse", pattern: reverseComplement(forward) },
  ];
}

/** The query-level parse a mode needs before any document is scanned. */
function resolveQuery(
  query: string,
  options: SearchOptions,
):
  | {
      readonly ok: true;
      readonly motif: string | null;
      readonly protein: string | null;
      readonly similar: {
        readonly pattern: string;
        readonly display: string;
        readonly variants: readonly string[];
        readonly budget: ToleranceBudget;
      } | null;
    }
  | { readonly ok: false; readonly refusal: SearchRefusal } {
  const mode = options.mode ?? "any";
  if (mode === "protein") {
    const parsed = normalizeProteinQuery(query);
    if (!parsed.ok) {
      return {
        ok: false,
        refusal: { code: "search.protein.invalid-query", message: parsed.message },
      };
    }
    return { ok: true, motif: null, protein: parsed.sequence, similar: null };
  }
  if (mode === "similar") {
    const parsed = normalizeSimilarQuery(query);
    if (!parsed.ok) {
      return {
        ok: false,
        refusal: { code: "search.similar.invalid-query", message: parsed.message },
      };
    }
    const mapped = toleranceBudget(
      parsed.pattern.length,
      options.tolerance ?? DEFAULT_SIMILAR_TOLERANCE,
    );
    if (!mapped.ok) {
      return {
        ok: false,
        refusal: { code: "search.similar.inapplicable-tolerance", message: mapped.reason },
      };
    }
    const variants = expandIupacPattern(parsed.pattern);
    if (variants === null) {
      return {
        ok: false,
        refusal: {
          code: "search.similar.invalid-query",
          message: `Similar DNA search expands ${String(parsed.pattern.length)} bases to more than ${String(MAX_SIMILAR_VARIANTS)} concrete sequences; remove some degenerate codes and try again.`,
        },
      };
    }
    return {
      ok: true,
      motif: null,
      protein: null,
      similar: {
        pattern: parsed.pattern,
        display: parsed.display,
        variants,
        budget: mapped.budget,
      },
    };
  }
  return { ok: true, motif: normalizeMotif(query), protein: null, similar: null };
}

/**
 * Search every supplied open document. Documents stay in workspace order, and
 * each document keeps its groups in Kind order: features, primers, motifs,
 * enzymes, translated protein, similar DNA (only the groups the mode searches
 * appear). A refused query stops the whole search before any document is read.
 */
export function searchDocuments(
  documents: readonly SearchDocumentSummary[],
  source: SearchModelSource,
  query: string,
  options: SearchOptions,
): SearchOutcome {
  const trimmed = query.trim();
  const mode = options.mode ?? "any";
  const parsed = resolveQuery(trimmed, options);
  if (!parsed.ok) {
    return {
      query: trimmed,
      mode,
      normalizedMotif: null,
      documents: [],
      hits: 0,
      truncated: 0,
      refusal: parsed.refusal,
      notes: [],
    };
  }
  const documentGroups: SearchDocumentGroup[] = [];
  const notes: string[] = [];
  let hits = 0;
  let truncated = 0;
  const context: DocumentSearchContext = {
    mode,
    motif: parsed.motif,
    protein: parsed.protein,
    similar: parsed.similar,
    options,
  };
  for (const summary of documents) {
    let document: MoleculeDocument;
    try {
      document = source.document(summary.documentId);
    } catch {
      notes.push(`${summary.name}: the document is no longer open.`);
      continue;
    }
    if (trimmed.length === 0) continue;
    const result = buildDocumentHits(summary, document, trimmed, context);
    truncated += result.truncated;
    notes.push(...result.notes);
    if (result.groups.length === 0) continue;
    documentGroups.push({
      documentId: summary.documentId,
      name: summary.name,
      groups: result.groups,
    });
    for (const group of result.groups) hits += group.hits.length;
  }
  return {
    query: trimmed,
    mode,
    normalizedMotif: parsed.motif,
    documents: documentGroups,
    hits,
    truncated,
    refusal: null,
    notes,
  };
}

/** The table row a search hit selects; a sequence hit selects no row. */
export function searchHitEntity(hit: SearchHit): EntityRef | null {
  if (hit.kind === "feature") return { kind: "feature", id: hit.id.slice("feature:".length) };
  if (hit.kind === "primer") return { kind: "primer", id: hit.id.slice("primer:".length) };
  return null;
}
