/**
 * Pairwise sequence alignment: Needleman-Wunsch (global), Smith-Waterman
 * (local) and an end-anchored overlap alignment, all with affine gaps.
 *
 * This is the R6a data/algorithm layer. It is a pure value-in/value-out
 * implementation: no document, filesystem, DOM or legacy Python import. The
 * scoring model mirrors the legacy `opengene.services.alignment` service
 * (Biopython `PairwiseAligner` with `match_score`, `mismatch_score`,
 * `open_gap_score` and `extend_gap_score`): a gap of length k costs
 * `gapOpen + (k - 1) * gapExtend`.
 *
 * Determinism: every optimal cell resolves ties in the order M > X > Y
 * (match/mismatch column, gap in the query, gap in the target). This matches
 * the first alignment Biopython reports on the fixture set and removes any
 * dependence on hash iteration or floating-point comparison order.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { ScienceHandlerRejection } from "./engine.js";
import type {
  AlignmentMode,
  AlignmentScoring,
  PairwiseAlignmentOutput,
  PairwiseAlignmentParameters,
} from "./operations.js";

const NEGATIVE_INFINITY = Number.NEGATIVE_INFINITY;

/** Declared DP ceiling: about 5,000 x 5,000 residues of traceback state. */
export const MAX_ALIGNMENT_CELLS = 25_000_000;

/** Legacy-compatible default scoring used by the align-two-sequences dialog. */
export const DEFAULT_ALIGNMENT_SCORING: AlignmentScoring = {
  match: 2.0,
  mismatch: -1.0,
  gapOpen: -0.5,
  gapExtend: -0.1,
};

export type AlignmentBoundary = AlignmentMode | "overlap";

/** A named, contract-level alignment rejection. */
export class AlignmentError extends Error {
  readonly code: string;
  readonly path: string;

  constructor(code: string, message: string, path = "$") {
    super(message);
    this.name = "AlignmentError";
    this.code = code;
    this.path = path;
  }
}

/** Full pairwise alignment, including the coordinate span of each side. */
export interface PairwiseAlignment extends AlignmentScoring {
  readonly mode: AlignmentMode;
  readonly target: string;
  readonly query: string;
  readonly score: number;
  readonly identity: number;
  readonly gaps: number;
  readonly targetStart: number;
  readonly targetEnd: number;
  readonly queryStart: number;
  readonly queryEnd: number;
}

/** End-anchored overlap alignment: a suffix of `target` against a prefix of `query`. */
export interface OverlapAlignment extends AlignmentScoring {
  readonly target: string;
  readonly query: string;
  readonly score: number;
  readonly targetStart: number;
  readonly targetEnd: number;
  readonly queryStart: number;
  readonly queryEnd: number;
}

export interface AlignmentSummary {
  readonly matches: number;
  readonly mismatches: number;
  readonly gaps: number;
  readonly identity: number;
}

type TraceState = 1 | 2 | 3;

interface RawAlignment {
  readonly score: number;
  readonly target: string;
  readonly query: string;
  readonly targetStart: number;
  readonly targetEnd: number;
  readonly queryStart: number;
  readonly queryEnd: number;
}

/** Compare three state scores, preferring M, then X, then Y on ties. */
function pick3(matchValue: number, gapQueryValue: number, gapTargetValue: number): TraceState {
  if (matchValue >= gapQueryValue && matchValue >= gapTargetValue) {
    return 1;
  }
  if (gapQueryValue >= gapTargetValue) {
    return 2;
  }
  return 3;
}

function stateValue(
  state: TraceState,
  matchValue: number,
  gapQueryValue: number,
  gapTargetValue: number,
): number {
  if (state === 1) {
    return matchValue;
  }
  return state === 2 ? gapQueryValue : gapTargetValue;
}

function assertAlignmentInput(target: string, query: string, scoring: AlignmentScoring): void {
  if (target.length === 0 || query.length === 0) {
    throw new AlignmentError(
      "science.alignment.empty-sequence",
      "Pairwise alignment requires two non-empty sequences",
    );
  }
  if ((target.length + 1) * (query.length + 1) > MAX_ALIGNMENT_CELLS) {
    throw new AlignmentError(
      "science.alignment.input-too-large",
      `Pairwise alignment of ${String(target.length)} x ${String(query.length)} residues exceeds the ${String(MAX_ALIGNMENT_CELLS)}-cell limit`,
    );
  }
  for (const key of ["match", "mismatch", "gapOpen", "gapExtend"] as const) {
    if (!Number.isFinite(scoring[key])) {
      throw new AlignmentError(
        "science.alignment.invalid-scoring",
        `Scoring parameter ${key} must be a finite number`,
      );
    }
  }
}

/**
 * Core affine-gap DP for all three boundary policies.
 *
 * - `global`: consume both sequences entirely; end gaps are penalized.
 * - `local`: the best positive-scoring segment; unaligned ends are free.
 * - `overlap`: a suffix of `target` against a prefix of `query`; the target
 *   prefix and the query suffix are free, which is the end-anchored overlap
 *   used by the contig check.
 */
/** The DP arrays and inputs one affine-gap alignment works on. */
interface DpMatrix {
  readonly target: string;
  readonly query: string;
  readonly boundary: AlignmentBoundary;
  readonly rows: number;
  readonly columns: number;
  readonly width: number;
  readonly match: number;
  readonly mismatch: number;
  readonly gapOpen: number;
  readonly gapExtend: number;
  readonly matchScores: Float64Array;
  readonly gapQueryScores: Float64Array;
  readonly gapTargetScores: Float64Array;
  readonly matchTrace: Int8Array;
  readonly gapQueryTrace: Int8Array;
  readonly gapTargetTrace: Int8Array;
}

/** The end cell the traceback starts from: coordinates, state and score. */
interface EndState {
  readonly row: number;
  readonly column: number;
  readonly state: TraceState;
  readonly score: number;
  readonly targetEnd: number;
  readonly queryEnd: number;
}

/** Traceback progress: the remaining cell plus the aligned columns collected so far. */
interface TraceCursor {
  row: number;
  column: number;
  state: TraceState;
  /** Set when an overlap traceback stops on its free target prefix. */
  targetStart: number;
  readonly target: string[];
  readonly query: string[];
}

function newMatrix(
  target: string,
  query: string,
  boundary: AlignmentBoundary,
  scoring: AlignmentScoring,
): DpMatrix {
  const rows = target.length;
  const columns = query.length;
  const width = columns + 1;
  const cells = (rows + 1) * width;
  return {
    target,
    query,
    boundary,
    rows,
    columns,
    width,
    match: scoring.match,
    mismatch: scoring.mismatch,
    gapOpen: scoring.gapOpen,
    gapExtend: scoring.gapExtend,
    matchScores: new Float64Array(cells).fill(NEGATIVE_INFINITY),
    gapQueryScores: new Float64Array(cells).fill(NEGATIVE_INFINITY),
    gapTargetScores: new Float64Array(cells).fill(NEGATIVE_INFINITY),
    matchTrace: new Int8Array(cells),
    gapQueryTrace: new Int8Array(cells),
    gapTargetTrace: new Int8Array(cells),
  };
}

/** Global boundaries: the first row and column pay the end-gap penalty. */
function initialiseGlobalBoundary(matrix: DpMatrix): void {
  const { rows, columns, width, gapOpen, gapExtend } = matrix;
  matrix.matchScores[0] = 0;
  for (let row = 1; row <= rows; row += 1) {
    const index = row * width;
    matrix.gapQueryScores[index] = gapOpen + (row - 1) * gapExtend;
    matrix.gapQueryTrace[index] = row > 1 ? 2 : 1;
  }
  for (let column = 1; column <= columns; column += 1) {
    matrix.gapTargetScores[column] = gapOpen + (column - 1) * gapExtend;
    matrix.gapTargetTrace[column] = column > 1 ? 3 : 1;
  }
}

/** Local boundaries: M acts as the free restart state. */
function initialiseLocalBoundary(matrix: DpMatrix): void {
  const { rows, columns, width } = matrix;
  // Gap states stay unavailable at the boundaries so a local alignment cannot
  // open with a free gap.
  for (let row = 0; row <= rows; row += 1) {
    matrix.matchScores[row * width] = 0;
  }
  for (let column = 0; column <= columns; column += 1) {
    matrix.matchScores[column] = 0;
  }
}

/** Overlap boundaries: a free target prefix, so the alignment may start anywhere. */
function initialiseOverlapBoundary(matrix: DpMatrix): void {
  const { rows, width } = matrix;
  matrix.matchScores[0] = 0;
  for (let row = 1; row <= rows; row += 1) {
    matrix.gapQueryScores[row * width] = 0;
    matrix.gapQueryTrace[row * width] = 0;
  }
}

function initialiseBoundaries(matrix: DpMatrix): void {
  switch (matrix.boundary) {
    case "global":
      initialiseGlobalBoundary(matrix);
      return;
    case "local":
      initialiseLocalBoundary(matrix);
      return;
    default:
      initialiseOverlapBoundary(matrix);
  }
}

/** One cell: a match/mismatch step, then the gap in query, then the gap in target. */
function fillCell(
  matrix: DpMatrix,
  rowOffset: number,
  previousRow: number,
  targetCode: number,
  column: number,
): void {
  const { matchScores, gapQueryScores, gapTargetScores, gapOpen, gapExtend } = matrix;
  const index = rowOffset + column;
  const diagonal = previousRow + (column - 1);
  const substitution =
    targetCode === matrix.query.charCodeAt(column - 1) ? matrix.match : matrix.mismatch;

  const diagonalState = pick3(
    matchScores[diagonal] as number,
    gapQueryScores[diagonal] as number,
    gapTargetScores[diagonal] as number,
  );
  const diagonalValue =
    stateValue(
      diagonalState,
      matchScores[diagonal] as number,
      gapQueryScores[diagonal] as number,
      gapTargetScores[diagonal] as number,
    ) + substitution;
  if (matrix.boundary === "local" && diagonalValue <= 0) {
    matchScores[index] = 0;
    matrix.matchTrace[index] = 0;
  } else {
    matchScores[index] = diagonalValue;
    matrix.matchTrace[index] = diagonalState;
  }

  const above = previousRow + column;
  const aboveMatch = (matchScores[above] as number) + gapOpen;
  const aboveGap = (gapQueryScores[above] as number) + gapExtend;
  const aboveOther = (gapTargetScores[above] as number) + gapOpen;
  const gapQueryState = pick3(aboveMatch, aboveGap, aboveOther);
  gapQueryScores[index] = stateValue(gapQueryState, aboveMatch, aboveGap, aboveOther);
  matrix.gapQueryTrace[index] = gapQueryState;

  const left = rowOffset + (column - 1);
  const leftMatch = (matchScores[left] as number) + gapOpen;
  const leftOther = (gapQueryScores[left] as number) + gapOpen;
  const leftGap = (gapTargetScores[left] as number) + gapExtend;
  const gapTargetState = pick3(leftMatch, leftOther, leftGap);
  gapTargetScores[index] = stateValue(gapTargetState, leftMatch, leftOther, leftGap);
  matrix.gapTargetTrace[index] = gapTargetState;
}

function fillMatrix(matrix: DpMatrix): void {
  for (let row = 1; row <= matrix.rows; row += 1) {
    const rowOffset = row * matrix.width;
    const previousRow = (row - 1) * matrix.width;
    const targetCode = matrix.target.charCodeAt(row - 1);
    for (let column = 1; column <= matrix.columns; column += 1) {
      fillCell(matrix, rowOffset, previousRow, targetCode, column);
    }
  }
}

/** Global end: the last cell, whatever state wins there. */
function globalEnd(matrix: DpMatrix): EndState {
  const index = matrix.rows * matrix.width + matrix.columns;
  const state = pick3(
    matrix.matchScores[index] as number,
    matrix.gapQueryScores[index] as number,
    matrix.gapTargetScores[index] as number,
  );
  const score = stateValue(
    state,
    matrix.matchScores[index] as number,
    matrix.gapQueryScores[index] as number,
    matrix.gapTargetScores[index] as number,
  );
  return {
    row: matrix.rows,
    column: matrix.columns,
    state,
    score,
    targetEnd: matrix.rows,
    queryEnd: matrix.columns,
  };
}

/** Local end: the best positive match cell anywhere in the matrix. */
function localEnd(matrix: DpMatrix): EndState {
  const { rows, columns, width, matchScores } = matrix;
  let best = -1;
  let row = 0;
  let column = 0;
  for (let searchRow = 1; searchRow <= rows; searchRow += 1) {
    const offset = searchRow * width;
    for (let searchColumn = 1; searchColumn <= columns; searchColumn += 1) {
      const value = matchScores[offset + searchColumn] as number;
      if (value > best) {
        best = value;
        row = searchRow;
        column = searchColumn;
      }
    }
  }
  if (best <= 0) {
    throw new AlignmentError(
      "science.alignment.no-local-match",
      `No positive-scoring local alignment exists for the supplied sequences`,
    );
  }
  return {
    row,
    column,
    state: 1,
    score: best,
    targetEnd: row,
    queryEnd: column,
  };
}

/** Overlap end: the best positive cell on the last target row. */
function overlapEnd(matrix: DpMatrix): EndState {
  const { rows, columns, width, matchScores, gapQueryScores, gapTargetScores } = matrix;
  let best = NEGATIVE_INFINITY;
  let bestColumn = 0;
  let bestState: TraceState = 1;
  const offset = rows * width;
  for (let searchColumn = 0; searchColumn <= columns; searchColumn += 1) {
    const index = offset + searchColumn;
    const candidateState = pick3(
      matchScores[index] as number,
      gapQueryScores[index] as number,
      gapTargetScores[index] as number,
    );
    const candidate = stateValue(
      candidateState,
      matchScores[index] as number,
      gapQueryScores[index] as number,
      gapTargetScores[index] as number,
    );
    if (candidate > best) {
      best = candidate;
      bestColumn = searchColumn;
      bestState = candidateState;
    }
  }
  if (best <= 0) {
    throw new AlignmentError(
      "science.alignment.no-local-match",
      "No positive-scoring end-anchored overlap exists for the supplied sequences",
    );
  }
  return {
    row: rows,
    column: bestColumn,
    state: bestState,
    score: best,
    targetEnd: rows,
    queryEnd: bestColumn,
  };
}

function endState(matrix: DpMatrix): EndState {
  switch (matrix.boundary) {
    case "global":
      return globalEnd(matrix);
    case "local":
      return localEnd(matrix);
    default:
      return overlapEnd(matrix);
  }
}

/** Append one aligned column for a match/mismatch cell; false ends the traceback. */
function advanceMatch(cursor: TraceCursor, matrix: DpMatrix): boolean {
  const trace = matrix.matchTrace[cursor.row * matrix.width + cursor.column] as TraceState | 0;
  if (trace === 0 || cursor.row === 0 || cursor.column === 0) {
    return false;
  }
  cursor.target.push(matrix.target.charAt(cursor.row - 1));
  cursor.query.push(matrix.query.charAt(cursor.column - 1));
  cursor.state = trace;
  cursor.row -= 1;
  cursor.column -= 1;
  return true;
}

/** Append one aligned column for a gap in the query; false ends the traceback. */
function advanceGapQuery(cursor: TraceCursor, matrix: DpMatrix): boolean {
  const trace = matrix.gapQueryTrace[cursor.row * matrix.width + cursor.column] as TraceState | 0;
  if (trace === 0) {
    if (matrix.boundary === "overlap") {
      cursor.targetStart = cursor.row;
    }
    return false;
  }
  if (cursor.row === 0) {
    return false;
  }
  cursor.target.push(matrix.target.charAt(cursor.row - 1));
  cursor.query.push("-");
  cursor.state = trace;
  cursor.row -= 1;
  return true;
}

/** Append one aligned column for a gap in the target; false ends the traceback. */
function advanceGapTarget(cursor: TraceCursor, matrix: DpMatrix): boolean {
  const trace = matrix.gapTargetTrace[cursor.row * matrix.width + cursor.column] as TraceState | 0;
  if (trace === 0 || cursor.column === 0) {
    return false;
  }
  cursor.target.push("-");
  cursor.query.push(matrix.query.charAt(cursor.column - 1));
  cursor.state = trace;
  cursor.column -= 1;
  return true;
}

/** Advance the traceback one state; false when the alignment is complete. */
function advanceTrace(cursor: TraceCursor, matrix: DpMatrix): boolean {
  switch (cursor.state) {
    case 1:
      return advanceMatch(cursor, matrix);
    case 2:
      return advanceGapQuery(cursor, matrix);
    default:
      return advanceGapTarget(cursor, matrix);
  }
}

function tracebackCells(matrix: DpMatrix, end: EndState): TraceCursor {
  const cursor: TraceCursor = {
    row: end.row,
    column: end.column,
    state: end.state,
    targetStart: 0,
    target: [],
    query: [],
  };
  for (;;) {
    if (!advanceTrace(cursor, matrix)) {
      break;
    }
  }
  return cursor;
}

/**
 * Core affine-gap DP for all three boundary policies.
 *
 * - `global`: consume both sequences entirely; end gaps are penalized.
 * - `local`: the best positive-scoring segment; unaligned ends are free.
 * - `overlap`: a suffix of `target` against a prefix of `query`; the target
 *   prefix and the query suffix are free, which is the end-anchored overlap
 *   used by the contig check.
 */
function alignRaw(
  target: string,
  query: string,
  boundary: AlignmentBoundary,
  scoring: AlignmentScoring,
): RawAlignment {
  assertAlignmentInput(target, query, scoring);

  const matrix = newMatrix(target, query, boundary, scoring);
  initialiseBoundaries(matrix);
  fillMatrix(matrix);
  const end = endState(matrix);
  const cursor = tracebackCells(matrix, end);
  const overlap = boundary === "overlap";

  return {
    score: end.score,
    target: cursor.target.reverse().join(""),
    query: cursor.query.reverse().join(""),
    targetStart: overlap ? cursor.targetStart : cursor.row,
    targetEnd: end.targetEnd,
    queryStart: overlap ? 0 : cursor.column,
    queryEnd: end.queryEnd,
  };
}

/** Summarize a gapped pair exactly as the legacy `AlignmentPair` does. */
export function summarizeAlignment(target: string, query: string): AlignmentSummary {
  let matches = 0;
  let mismatches = 0;
  let gaps = 0;
  const columns = Math.min(target.length, query.length);
  for (let index = 0; index < columns; index += 1) {
    const targetBase = target.charAt(index);
    const queryBase = query.charAt(index);
    if (targetBase === "-") {
      gaps += 1;
    }
    if (queryBase === "-") {
      gaps += 1;
    }
    if (targetBase === "-" || queryBase === "-") {
      continue;
    }
    if (targetBase === queryBase) {
      matches += 1;
    } else {
      mismatches += 1;
    }
  }
  return {
    matches,
    mismatches,
    gaps,
    identity: matches / Math.max(target.length, 1),
  };
}

/** Global (Needleman-Wunsch) or local (Smith-Waterman) affine-gap alignment. */
export function alignPair(
  target: string,
  query: string,
  parameters: PairwiseAlignmentParameters,
): PairwiseAlignment {
  const raw = alignRaw(target, query, parameters.mode, parameters);
  const summary = summarizeAlignment(raw.target, raw.query);
  return {
    mode: parameters.mode,
    match: parameters.match,
    mismatch: parameters.mismatch,
    gapOpen: parameters.gapOpen,
    gapExtend: parameters.gapExtend,
    target: raw.target,
    query: raw.query,
    score: raw.score,
    identity: summary.identity,
    gaps: summary.gaps,
    targetStart: raw.targetStart,
    targetEnd: raw.targetEnd,
    queryStart: raw.queryStart,
    queryEnd: raw.queryEnd,
  };
}

/**
 * End-anchored overlap alignment: the best suffix of `target` aligned to a
 * prefix of `query`. Used by the contig overlap check so unrelated internal
 * sequence cannot be mistaken for a read overlap.
 */
export function alignOverlap(
  target: string,
  query: string,
  scoring: AlignmentScoring,
): OverlapAlignment {
  const raw = alignRaw(target, query, "overlap", scoring);
  return {
    match: scoring.match,
    mismatch: scoring.mismatch,
    gapOpen: scoring.gapOpen,
    gapExtend: scoring.gapExtend,
    target: raw.target,
    query: raw.query,
    score: raw.score,
    targetStart: raw.targetStart,
    targetEnd: raw.targetEnd,
    queryStart: raw.queryStart,
    queryEnd: raw.queryEnd,
  };
}

/** Value-only engine handler for `pairwise-alignment`. */
export function runPairwiseAlignment(
  parameters: PairwiseAlignmentParameters,
  inputs: readonly ScienceSequenceInput[],
): PairwiseAlignmentOutput {
  if (inputs.length !== 2) {
    throw new ScienceHandlerRejection(
      "science.alignment.input-count",
      `Pairwise alignment requires exactly two sequence inputs, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const target = inputs[0];
  const query = inputs[1];
  if (target === undefined || query === undefined) {
    throw new ScienceHandlerRejection(
      "science.alignment.input-count",
      "Pairwise alignment requires exactly two sequence inputs",
      "$.inputs",
    );
  }
  try {
    const alignment = alignPair(target.residues, query.residues, parameters);
    return {
      target: alignment.target,
      query: alignment.query,
      score: alignment.score,
      identity: alignment.identity,
      gaps: alignment.gaps,
    };
  } catch (error: unknown) {
    if (error instanceof AlignmentError) {
      throw new ScienceHandlerRejection(error.code, error.message, error.path);
    }
    throw error;
  }
}
