/**
 * RNA secondary-structure view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module does not fold anything.
 * It chooses the input window (the first range selection when one exists,
 * otherwise the whole document), calls the existing `rna-fold` operation on the
 * renderer's in-process science engine, and turns the validated dot-bracket,
 * pairs and energy into deterministic SVG arc geometry.
 *
 * The operation's indices are 0-based; every position this module exposes to the
 * UI is converted to the 1-based convention a molecular biologist reads.
 */
import type { MoleculeDocument, ScienceEngine, ScienceResult, Span } from "@slapgene/core";
import {
  RNA_FOLD_MAX_LENGTH,
  createSlapGeneScienceEngine,
  type RnaFoldOutput,
  type RnaFoldPair,
} from "@slapgene/science";

export { RNA_FOLD_MAX_LENGTH };

/** Minimum SVG width so a short fold still fills a narrow dialog. */
export const RNA_FOLD_FRAME_MIN_WIDTH = 560;
/** Horizontal space between consecutive bases; 150 bases scroll sideways. */
export const RNA_FOLD_BASE_SPACING = 11;
export const RNA_FOLD_FRAME_LEFT = 24;
export const RNA_FOLD_FRAME_TOP = 12;
/** Distance between the tallest arc and the baseline. */
export const RNA_FOLD_BASELINE_GAP = 8;
export const RNA_FOLD_ARC_MIN_HEIGHT = 18;
export const RNA_FOLD_ARC_SPAN_FACTOR = 4;
export const RNA_FOLD_ARC_MAX_HEIGHT = 140;
export const RNA_FOLD_FRAME_BOTTOM = 30;

export type FoldSource = "document" | "selection";

/** The subsequence actually sent to `rna-fold`, with document coordinates. */
export interface FoldWindow {
  readonly residues: string;
  readonly source: FoldSource;
  /** 0-based inclusive start in the document. */
  readonly documentStart: number;
  /** 0-based exclusive end in the document. */
  readonly documentEnd: number;
  /** How many range spans the selection carried; only the first is folded. */
  readonly selectionRanges: number;
}

export interface RnaFoldBaseMark {
  /** 0-based index inside the folded sequence. */
  readonly index: number;
  readonly base: string;
  readonly x: number;
}

export interface RnaFoldArc {
  /** 0-based pair ordinal, in 5-prime order. */
  readonly pairIndex: number;
  /** 0-based positions inside the folded sequence. */
  readonly left: number;
  readonly right: number;
  readonly height: number;
  readonly path: string;
}

/** One pair as the UI reads it: both positions are 1-based. */
export interface RnaFoldPairRow {
  readonly pairIndex: number;
  readonly left: number;
  readonly right: number;
  readonly leftBase: string;
  readonly rightBase: string;
}

export interface RnaFoldLayout {
  readonly width: number;
  readonly height: number;
  readonly baselineY: number;
  readonly bases: readonly RnaFoldBaseMark[];
  readonly arcs: readonly RnaFoldArc[];
  readonly pairs: readonly RnaFoldPairRow[];
  readonly structure: string;
  readonly energy: number;
  readonly pairCount: number;
  /** Pairs outside the structure or reversed; impossible by contract. */
  readonly ignoredPairCount: number;
}

export interface RnaFoldRequest {
  readonly document: MoleculeDocument;
  readonly selection: readonly Span[];
  /** Defaults to the operation's contract cap. */
  readonly maxLength?: number;
}

export interface RnaFoldSuccess {
  readonly ok: true;
  readonly window: FoldWindow;
  readonly output: RnaFoldOutput;
  readonly layout: RnaFoldLayout;
}

export interface RnaFoldFailure {
  readonly ok: false;
  readonly window: FoldWindow;
  readonly code: string;
  readonly message: string;
}

export type RnaFoldOutcome = RnaFoldSuccess | RnaFoldFailure;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Select the fold input. A range selection wins, even on a long document; a
 * caret-only or empty selection falls back to the whole document. Only the
 * first range is folded because concatenating disjoint ranges would invent a
 * molecule the user did not select.
 */
export function chooseFoldWindow(
  document: MoleculeDocument,
  selection: readonly Span[],
): FoldWindow {
  const length = document.residues.length;
  const ranges = selection
    .filter((span) => span.kind === "range" && span.end > span.start)
    .map((span) => ({
      start: Math.min(Math.max(span.start, 0), length),
      end: Math.min(Math.max(span.end, 0), length),
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start || right.end - left.end);
  const first = ranges[0];
  if (first === undefined) {
    return {
      residues: document.residues,
      source: "document",
      documentStart: 0,
      documentEnd: length,
      selectionRanges: 0,
    };
  }
  return {
    residues: document.residues.slice(first.start, first.end),
    source: "selection",
    documentStart: first.start,
    documentEnd: first.end,
    selectionRanges: ranges.length,
  };
}

/** Human label for the folded window; coordinates are 1-based. */
export function describeFoldWindow(window: FoldWindow): string {
  return window.source === "selection"
    ? `selection ${String(window.documentStart + 1)}–${String(window.documentEnd)}`
    : "whole document";
}

function arcHeight(left: number, right: number): number {
  const span = right - left;
  return Math.min(
    RNA_FOLD_ARC_MAX_HEIGHT,
    RNA_FOLD_ARC_MIN_HEIGHT + Math.max(span - 1, 0) * RNA_FOLD_ARC_SPAN_FACTOR,
  );
}

function validPairs(pairs: readonly RnaFoldPair[], length: number): RnaFoldPair[] {
  return pairs
    .filter(
      (pair) =>
        Number.isInteger(pair.i) &&
        Number.isInteger(pair.j) &&
        pair.i >= 0 &&
        pair.j > pair.i &&
        pair.j < length,
    )
    .sort((left, right) => left.i - right.i || left.j - right.j);
}

/**
 * Turn one validated fold into an arc diagram.
 *
 * `residues` is the folded window that `rna-fold` consumed, so the base line
 * and the pair table show the molecule's letters instead of the dot-bracket
 * symbols. The structure string stays the source of the arc count and the
 * dot-bracket view.
 *
 * The layout is pure and deterministic: the same output and residues always
 * produce the same viewBox, x positions, heights and path strings, so both
 * window sizes render identical geometry. Crossing pairs are impossible by
 * contract, but a defensive crossing pair is still drawn rather than throwing;
 * pairs outside the structure are counted and skipped.
 */
export function buildRnaFoldLayout(output: RnaFoldOutput, residues: string): RnaFoldLayout {
  const structure = output.structure;
  const length = structure.length;
  const maxArcHeight = Math.max(
    0,
    ...validPairs(output.pairs, length).map((pair) => arcHeight(pair.i, pair.j)),
  );
  const baselineY = RNA_FOLD_FRAME_TOP + maxArcHeight + RNA_FOLD_BASELINE_GAP;
  const width = Math.max(
    RNA_FOLD_FRAME_MIN_WIDTH,
    RNA_FOLD_FRAME_LEFT * 2 + Math.max(length - 1, 0) * RNA_FOLD_BASE_SPACING,
  );
  const xAt = (index: number): number =>
    round2(RNA_FOLD_FRAME_LEFT + index * RNA_FOLD_BASE_SPACING);
  // The operation emits one structure character per input base; a missing
  // residue can only mean a malformed output, so mark it instead of drawing a
  // bracket as if it were a base.
  const baseAt = (index: number): string => residues.charAt(index) || "?";

  const bases: RnaFoldBaseMark[] = Array.from(structure, (_symbol, index) => ({
    index,
    base: baseAt(index),
    x: xAt(index),
  }));

  const pairs = validPairs(output.pairs, length);
  const arcs: RnaFoldArc[] = pairs.map((pair, pairIndex) => {
    const left = xAt(pair.i);
    const right = xAt(pair.j);
    const height = arcHeight(pair.i, pair.j);
    const startY = round2(baselineY - 6);
    const controlY = round2(baselineY - 6 - height);
    const middle = round2((left + right) / 2);
    return {
      pairIndex,
      left: pair.i,
      right: pair.j,
      height,
      path: `M${String(left)} ${String(startY)} Q${String(middle)} ${String(controlY)} ${String(right)} ${String(startY)}`,
    };
  });

  const rows: RnaFoldPairRow[] = pairs.map((pair, pairIndex) => ({
    pairIndex,
    left: pair.i + 1,
    right: pair.j + 1,
    leftBase: baseAt(pair.i),
    rightBase: baseAt(pair.j),
  }));

  return {
    width: round2(width),
    height: round2(baselineY + RNA_FOLD_FRAME_BOTTOM),
    baselineY: round2(baselineY),
    bases,
    arcs,
    pairs: rows,
    structure,
    energy: output.energy,
    pairCount: rows.length,
    ignoredPairCount: output.pairs.length - rows.length,
  };
}

/** Render the model's energy without inventing precision. */
export function formatRnaFoldEnergy(energy: number): string {
  if (!Number.isFinite(energy)) return "n/a";
  return String(Number(energy.toFixed(2)));
}

let sharedEngine: ScienceEngine | null = null;

/** The renderer's in-process science engine; no IPC boundary for folding. */
export function rnaFoldScienceEngine(): ScienceEngine {
  if (sharedEngine === null) {
    sharedEngine = createSlapGeneScienceEngine();
  }
  return sharedEngine;
}

function capabilityVersion(engine: ScienceEngine, operation: string): string {
  const capability = engine.capabilities().find((entry) => entry.operation === operation);
  if (capability === undefined) {
    throw new Error(`The science engine does not advertise ${operation}`);
  }
  return capability.version;
}

function failureFrom(
  result: Extract<ScienceResult, { status: "error" }>,
  window: FoldWindow,
): RnaFoldFailure {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    ok: false,
    window,
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

/**
 * Fold the chosen window with the existing operation. Every rejection is the
 * operation's own named diagnostic; this module adds no local refusal. The
 * input is declared linear because the ported model has no circular-RNA term.
 */
export async function computeRnaFold(
  engine: ScienceEngine,
  request: RnaFoldRequest,
): Promise<RnaFoldOutcome> {
  const window = chooseFoldWindow(request.document, request.selection);
  const response = await engine.run({
    schemaVersion: 1,
    requestId: "rna-fold-view",
    operation: "rna-fold",
    capabilityVersion: capabilityVersion(engine, "rna-fold"),
    parameters: { maxLength: request.maxLength ?? RNA_FOLD_MAX_LENGTH },
    inputs: [
      {
        kind: "sequence",
        molecule: request.document.molecule,
        topology: "linear",
        strandedness: request.document.strandedness,
        residues: window.residues,
      },
    ],
  });
  if (response.status !== "ok") return failureFrom(response, window);
  const output = response.outputs[0]?.value as unknown as RnaFoldOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      window,
      code: "science.invalid-output",
      message: "The RNA fold returned no output",
    };
  }
  return { ok: true, window, output, layout: buildRnaFoldLayout(output, window.residues) };
}
