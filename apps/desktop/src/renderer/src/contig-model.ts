/**
 * Reference-guided contig view model.
 *
 * Several Sanger reads checked against one open DNA reference, which is the
 * part of contig assembly this app can support honestly: no de novo assembly,
 * no consensus editing and no contig document kind. A read stays a view-owned
 * analysis input with no `MoleculeDocument`, revision, History or save path.
 *
 * Trimming, reverse-complement orientation, the orientation tie rule and the
 * reference guards belong to `trace-model.ts` (`trimTraceEnds`,
 * `alignTraceToReference`), which the single-trace view uses too. This module
 * does not restate them: it projects the gapped block that operation returns
 * onto reference coordinates and does the coverage/consensus arithmetic, which
 * is pure:
 *
 * 1. `describeTrimming` maps the shared trim result into the row fields the
 *    surface shows; `alignReadToReference` calls `alignTraceToReference` and
 *    exists only because the contig view needs the gapped block for per-column
 *    placement, which the trace view does not.
 * 2. `placementFromAlignment` turns that block into one base (or a gap) per
 *    reference position, verified against the coordinate the operation reported.
 * 3. Every covered column reports A/C/G/T counts, the plurality base, a tie
 *    marker and a mismatch flag. An uncovered column has no consensus at all:
 *    no base is invented for it.
 * 4. The reference is bucketed into at most 900 track columns so the SVG stays
 *    small on a long reference; the per-column arithmetic is exact everywhere.
 */
import type { MoleculeDocument, ScienceEngine } from "@slapgene/core";
import type { Trace } from "@slapgene/science";
import {
  TRACE_MIN_BASES_TO_ALIGN,
  TRACE_TRIM_QUALITY_THRESHOLD,
  alignTraceToReference,
  trimTraceEnds,
  type TraceAlignment,
  type TraceAlignmentOrientation,
} from "./trace-model";

/** The honest read-set bounds: two reads compare, eight is the held limit. */
export const CONTIG_MIN_READS = 2;
export const CONTIG_MAX_READS = 8;

/** Trimming never leaves a read below the alignment primitive's minimum. */
export const CONTIG_TRIM_MIN_BASES = TRACE_MIN_BASES_TO_ALIGN;

/** One SVG track column per reference bucket; 900 keeps the DOM bounded. */
export const CONTIG_TRACK_COLUMNS = 900;

/** Fixed plurality order; a tie is reported, not resolved as an allele call. */
export const CONTIG_CONSENSUS_ORDER = ["A", "C", "G", "T"] as const;

export type ContigConsensusBase = (typeof CONTIG_CONSENSUS_ORDER)[number];

/** The trace view's orientation vocabulary, not a second one. */
export type ContigOrientation = TraceAlignmentOrientation;

/** The trimming a row shows, mapped from the shared `trimTraceEnds` result. */
export interface TrimmedRead {
  /** Residues that enter the alignment, in the read's own 5'->3' order. */
  readonly baseCalls: string;
  readonly totalBases: number;
  readonly trimmedBases: number;
  readonly trimStart: number;
  readonly trimEnd: number;
  readonly qualityReported: boolean;
  readonly trimmed: boolean;
  /** Why trimming did nothing, when it did nothing. */
  readonly note: string | null;
}

/**
 * Map the one trimming rule into the read-row fields. `trimTraceEnds` owns the
 * threshold (`TRACE_TRIM_QUALITY_THRESHOLD`) and the rule that a byte at the
 * cutoff is kept; this function adds no second cutoff.
 */
export function describeTrimming(trace: Trace): TrimmedRead {
  const trim = trimTraceEnds(trace);
  return {
    baseCalls: trim.residues,
    totalBases: trace.baseCalls.length,
    trimmedBases: trim.length,
    trimStart: trim.trimmedStart,
    trimEnd: trim.trimmedEnd,
    qualityReported: trim.qualityReported,
    trimmed: trim.trimmedStart > 0 || trim.trimmedEnd > 0,
    note: trim.qualityReported
      ? null
      : `The format stores no quality, so no base was trimmed (the cutoff is ${String(TRACE_TRIM_QUALITY_THRESHOLD)} of 255)`,
  };
}

/** One read's aligned bases, indexed from the first reference residue it covers. */
export interface ContigPlacement {
  /** 0-based index of the first reference residue in the aligned block. */
  readonly referenceStart: number;
  /** One entry per aligned reference residue; null where the read is gapped. */
  readonly bases: readonly (string | null)[];
}

export interface ContigAlignedRead {
  readonly ok: true;
  readonly orientation: ContigOrientation;
  readonly identity: number;
  readonly score: number;
  readonly gaps: number;
  /** Non-gap reference residues in the aligned block. */
  readonly referenceSpan: number;
  /** Non-gap read residues in the aligned block. */
  readonly readSpan: number;
  /** 0-based inclusive start on the reference. */
  readonly referenceStart: number;
  /** 0-based exclusive end on the reference. */
  readonly referenceEnd: number;
  readonly placement: ContigPlacement;
  readonly trimming: TrimmedRead;
}

export interface ContigFailedRead {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly trimming: TrimmedRead;
}

export type ContigReadAlignment = ContigAlignedRead | ContigFailedRead;

/**
 * Turn the operation's gapped block into one base (or a gap) per reference
 * position.
 *
 * The start coordinate is the one `alignTraceToReference` reported; it is not
 * searched for again. The block is verified against that coordinate, because
 * the operation falls back to position 0 when its aligned segment does not occur
 * in the reference, and a guessed coordinate must not become a placed read.
 */
export function placementFromAlignment(
  referenceResidues: string,
  alignment: Pick<TraceAlignment, "target" | "query" | "referenceStart">,
): ContigPlacement | null {
  const ungapped = alignment.target.replace(/-/gu, "");
  if (ungapped.length === 0) return null;
  const { referenceStart } = alignment;
  if (referenceResidues.slice(referenceStart, referenceStart + ungapped.length) !== ungapped) {
    return null;
  }
  const bases: (string | null)[] = [];
  for (let column = 0; column < alignment.target.length; column += 1) {
    if (alignment.target.charAt(column) === "-") continue;
    const readBase = alignment.query.charAt(column);
    bases.push(readBase === "-" || readBase === "" ? null : readBase.toUpperCase());
  }
  return { referenceStart, bases };
}

function failure(trimming: TrimmedRead, code: string, message: string): ContigFailedRead {
  return { ok: false, code, message, trimming };
}

/**
 * Align one read and place it on the reference.
 *
 * This wrapper exists only for the per-column placement above: trimming,
 * reverse-complement orientation, the score tie rule and the reference guards
 * are `alignTraceToReference`'s, so the contig view and the single-trace view
 * cannot drift. A read that trims below the minimum is refused by that
 * function's `trace.too-short-after-trim`; a block whose reported coordinate
 * does not describe the reference is `contig.alignment-block-not-found` rather
 * than coverage drawn at a guessed position.
 */
export async function alignReadToReference(
  engine: ScienceEngine,
  trace: Trace,
  reference: MoleculeDocument,
): Promise<ContigReadAlignment> {
  const trimming = describeTrimming(trace);
  const outcome = await alignTraceToReference(engine, trace, reference);
  if (!outcome.ok) return failure(trimming, outcome.code, outcome.message);
  const { alignment } = outcome;
  const placement = placementFromAlignment(reference.residues, alignment);
  if (placement === null) {
    return failure(
      trimming,
      "contig.alignment-block-not-found",
      `The aligned ${reference.name} block could not be located in the reference, so the read was not placed`,
    );
  }
  return {
    ok: true,
    orientation: alignment.orientation,
    identity: alignment.identity,
    score: alignment.score,
    gaps: alignment.gaps,
    referenceSpan: alignment.referenceSpan,
    readSpan: alignment.readSpan,
    referenceStart: alignment.referenceStart,
    referenceEnd: alignment.referenceEnd,
    placement,
    trimming,
  };
}

export interface ContigBaseCounts {
  readonly A: number;
  readonly C: number;
  readonly G: number;
  readonly T: number;
  /** Read bases outside A/C/G/T, such as an `N` the base caller emitted. */
  readonly other: number;
}

/** One reference column. `consensus` is null exactly when nothing covers it. */
export interface ContigColumn {
  readonly position: number;
  readonly referenceBase: string;
  readonly coverage: number;
  readonly counts: ContigBaseCounts;
  readonly consensus: string | null;
  /** True when the plurality is shared; `consensus` is then the stated order. */
  readonly tied: boolean;
  readonly tiedBases: readonly string[];
  readonly readDisagreement: boolean;
  readonly referenceMismatch: boolean;
  readonly flagged: boolean;
}

const EMPTY_COUNTS: ContigBaseCounts = Object.freeze({ A: 0, C: 0, G: 0, T: 0, other: 0 });

function isConsensusBase(value: string): value is ContigConsensusBase {
  return (CONTIG_CONSENSUS_ORDER as readonly string[]).includes(value);
}

interface MutableCounts {
  A: number;
  C: number;
  G: number;
  T: number;
  other: number;
}

interface ColumnTally {
  readonly counts: MutableCounts;
  readonly distinct: Set<string>;
  readonly ambiguous: Map<string, number>;
  coverage: number;
}

interface ConsensusPick {
  readonly winner: string | null;
  readonly tiedBases: readonly string[];
}

function emptyCounts(): MutableCounts {
  return { A: 0, C: 0, G: 0, T: 0, other: 0 };
}

function tallyBase(tally: ColumnTally, base: string): void {
  tally.coverage += 1;
  const upper = base.toUpperCase();
  tally.distinct.add(upper);
  if (isConsensusBase(upper)) {
    tally.counts[upper] += 1;
    return;
  }
  tally.counts.other += 1;
  tally.ambiguous.set(upper, (tally.ambiguous.get(upper) ?? 0) + 1);
}

function tallyReadBases(readBases: readonly (string | null)[]): ColumnTally {
  const tally: ColumnTally = {
    counts: emptyCounts(),
    distinct: new Set<string>(),
    ambiguous: new Map<string, number>(),
    coverage: 0,
  };
  for (const base of readBases) {
    if (base === null) continue;
    tallyBase(tally, base);
  }
  return tally;
}

/** Highest A/C/G/T count; ties keep the stated base order. */
function pluralCandidate(counts: ContigBaseCounts): ConsensusPick {
  const candidates: ContigConsensusBase[] = CONTIG_CONSENSUS_ORDER.filter(
    (base) => counts[base] > 0,
  );
  if (candidates.length === 0) return { winner: null, tiedBases: [] };
  const best = Math.max(...candidates.map((base) => counts[base]));
  const top = candidates.filter((base) => counts[base] === best);
  return { winner: top[0] as string, tiedBases: top.length > 1 ? top : [] };
}

/** Highest ambiguous count, alphabetical on a tie. */
function ambiguousCandidate(ambiguous: ReadonlyMap<string, number>): ConsensusPick {
  const ranked = [...ambiguous.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0] < b[0] ? -1 : 1;
  });
  const best = ranked[0]?.[1] ?? 0;
  const top = ranked.filter((entry) => entry[1] === best).map((entry) => entry[0]);
  return { winner: top[0] ?? null, tiedBases: top.length > 1 ? top : [] };
}

function pickConsensus(
  counts: ContigBaseCounts,
  ambiguous: ReadonlyMap<string, number>,
): ConsensusPick {
  const hasCanonical = CONTIG_CONSENSUS_ORDER.some((base) => counts[base] > 0);
  return hasCanonical ? pluralCandidate(counts) : ambiguousCandidate(ambiguous);
}

/**
 * Consensus for one covered column.
 *
 * The counts are the reads' own bases; a read gapped at this column contributes
 * nothing and cannot disagree. The plurality is the highest of A/C/G/T; a tie is
 * reported as a tie and the reported base is the first tied base in A, C, G, T
 * order, so the display is deterministic without pretending the tie is an
 * allele call. When no read reports an A/C/G/T base the plurality falls to the
 * ambiguous bases the caller did emit (still no invented base).
 */
export function consensusForColumn(
  position: number,
  referenceBase: string,
  readBases: readonly (string | null)[],
): ContigColumn {
  const tally = tallyReadBases(readBases);
  const reference = referenceBase.toUpperCase();
  if (tally.coverage === 0) {
    return {
      position,
      referenceBase: reference,
      coverage: 0,
      counts: EMPTY_COUNTS,
      consensus: null,
      tied: false,
      tiedBases: [],
      readDisagreement: false,
      referenceMismatch: false,
      flagged: false,
    };
  }

  const pick = pickConsensus(tally.counts, tally.ambiguous);
  const tiedBases = [...pick.tiedBases];
  const winner = pick.winner;
  const tied = tiedBases.length > 1;
  const readDisagreement = tally.distinct.size > 1;
  const referenceMismatch = winner !== null && winner !== reference;
  return {
    position,
    referenceBase: reference,
    coverage: tally.coverage,
    counts: {
      A: tally.counts.A,
      C: tally.counts.C,
      G: tally.counts.G,
      T: tally.counts.T,
      other: tally.counts.other,
    },
    consensus: winner,
    tied,
    tiedBases,
    readDisagreement,
    referenceMismatch,
    flagged: readDisagreement || referenceMismatch,
  };
}

export interface ContigAssembly {
  readonly columns: readonly ContigColumn[];
  readonly coveredPositions: number;
  readonly coveredFraction: number;
  readonly maxCoverage: number;
  readonly flaggedPositions: number;
}

/** Every placement's bases folded into the reference columns they cover. */
function readsByPosition(
  length: number,
  placements: readonly ContigPlacement[],
): (string | null)[][] {
  const readsAt: (string | null)[][] = Array.from({ length }, () => []);
  for (const placement of placements) {
    for (let offset = 0; offset < placement.bases.length; offset += 1) {
      const position = placement.referenceStart + offset;
      if (position < 0 || position >= length) continue;
      readsAt[position]?.push(placement.bases[offset] ?? null);
    }
  }
  return readsAt;
}

interface ColumnTotals {
  readonly coveredPositions: number;
  readonly maxCoverage: number;
  readonly flaggedPositions: number;
}

function summariseColumns(columns: readonly ContigColumn[]): ColumnTotals {
  let coveredPositions = 0;
  let maxCoverage = 0;
  let flaggedPositions = 0;
  for (const column of columns) {
    if (column.coverage > 0) coveredPositions += 1;
    if (column.coverage > maxCoverage) maxCoverage = column.coverage;
    if (column.flagged) flaggedPositions += 1;
  }
  return { coveredPositions, maxCoverage, flaggedPositions };
}

/** Project every placement onto the reference and build the per-column view. */
export function buildContigColumns(
  referenceResidues: string,
  placements: readonly ContigPlacement[],
): ContigAssembly {
  const length = referenceResidues.length;
  const readsAt = readsByPosition(length, placements);
  const columns = readsAt.map((reads, position) =>
    consensusForColumn(position, referenceResidues.charAt(position), reads),
  );
  const totals = summariseColumns(columns);
  return {
    columns,
    coveredPositions: totals.coveredPositions,
    coveredFraction: length === 0 ? 0 : totals.coveredPositions / length,
    maxCoverage: totals.maxCoverage,
    flaggedPositions: totals.flaggedPositions,
  };
}

export interface ContigTrackBucket {
  /** 0-based inclusive start position. */
  readonly start: number;
  /** 0-based exclusive end position. */
  readonly end: number;
  readonly maxCoverage: number;
  readonly covered: number;
  readonly flagged: number;
}

/** Coverage statistics for one track bucket, `[start, end)` over the columns. */
function bucketCoverage(
  columns: readonly ContigColumn[],
  start: number,
  end: number,
): { readonly maxCoverage: number; readonly covered: number; readonly flagged: number } {
  let maxCoverage = 0;
  let covered = 0;
  let flagged = 0;
  for (let position = start; position < end; position += 1) {
    const column = columns[position];
    if (column === undefined) continue;
    if (column.coverage > maxCoverage) maxCoverage = column.coverage;
    if (column.coverage > 0) covered += 1;
    if (column.flagged) flagged += 1;
  }
  return { maxCoverage, covered, flagged };
}

/**
 * Bucket the reference into at most `CONTIG_TRACK_COLUMNS` track columns. A
 * short reference gets one bucket per position; a long one gets the maximum
 * coverage and the flagged count of each bucket, which is stated in the UI.
 */
export function buildContigTrack(
  columns: readonly ContigColumn[],
  bucketCount = CONTIG_TRACK_COLUMNS,
): readonly ContigTrackBucket[] {
  const length = columns.length;
  if (length === 0) return [];
  const buckets = Math.max(1, Math.min(bucketCount, length));
  const track: ContigTrackBucket[] = [];
  for (let index = 0; index < buckets; index += 1) {
    const start = Math.floor((index * length) / buckets);
    const end = Math.floor(((index + 1) * length) / buckets);
    track.push({ start, end, ...bucketCoverage(columns, start, end) });
  }
  return track;
}

/** SVG `points` for the coverage track; one point per bucket. */
export function coveragePoints(
  track: readonly ContigTrackBucket[],
  referenceLength: number,
  maxCoverage: number,
  width = CONTIG_TRACK_COLUMNS,
  height = 60,
): string {
  if (track.length === 0 || referenceLength <= 0) return "";
  const scale = Math.max(maxCoverage, 1);
  return track
    .map((bucket) => {
      const x = ((bucket.start + bucket.end) / 2 / referenceLength) * width;
      const y = height - (bucket.maxCoverage / scale) * height;
      return `${String(Math.round(x * 100) / 100)},${String(Math.round(y * 100) / 100)}`;
    })
    .join(" ");
}

/** Clamp a 0-based reference position into the reference. */
export function clampPosition(position: number, referenceLength: number): number {
  if (referenceLength <= 0) return 0;
  if (!Number.isFinite(position)) return 0;
  return Math.min(referenceLength - 1, Math.max(0, Math.round(position)));
}

/** Move the cursor by whole reference positions; an edge move is a no-op. */
export function stepPosition(position: number, delta: number, referenceLength: number): number {
  return clampPosition(clampPosition(position, referenceLength) + delta, referenceLength);
}

/** Reference position under a pointer fraction (0..1) of the track width. */
export function positionAtFraction(fraction: number, referenceLength: number): number {
  if (referenceLength <= 0) return 0;
  const bounded = Math.min(1, Math.max(0, fraction));
  return clampPosition(Math.floor(bounded * referenceLength), referenceLength);
}

export interface ReadAdmission {
  readonly ok: boolean;
  /** Names the refused file, so the ninth import is not a silent no-op. */
  readonly message: string;
}

/** Enforce the held-read cap before a decoded read enters the list. */
export function admitRead(count: number, fileName: string): ReadAdmission {
  if (count >= CONTIG_MAX_READS) {
    return {
      ok: false,
      message: `${fileName} was not added: the contig view holds at most ${String(CONTIG_MAX_READS)} reads. Remove one first.`,
    };
  }
  return { ok: true, message: "" };
}

/** Identity formatted for a read row, kept out of the component for the tests. */
export function formatIdentity(identity: number): string {
  return `${(identity * 100).toFixed(1)}%`;
}
