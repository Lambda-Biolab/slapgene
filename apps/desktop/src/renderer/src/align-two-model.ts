/**
 * Align Two Sequences view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module never aligns or scores,
 * never recomputes the operation's gap count, and never changes its gapped
 * strings. It selects the two inputs, refuses the cases the operation cannot
 * see (a multi-range selection, an empty input, two different molecule types)
 * by name, sends the pair to the existing `pairwise-alignment` operation with
 * the shared legacy default scoring, and classifies the gapped strings the
 * operation returns for display.
 *
 * Conventions this module owns:
 * - identity, score and gaps are the operation's published values, copied
 *   unchanged; the dialog formats them for display, but every calculation and
 *   the raw `data-*` values use the operation's number, not the display text;
 * - a covered span is the count of non-gap residues on one side of the returned
 *   gapped strings, not the gapped length and not the source length. The
 *   operation publishes no coordinates, so the dialog reports coverage as an
 *   aligned-residue count for each side rather than inventing document offsets;
 * - a mismatch column is a column where both sides carry a non-gap residue and
 *   the residues differ. A column with a gap on either side is an indel column,
 *   never a mismatch, so positional coverage and mismatch markers stay
 *   consistent with the identity the operation printed;
 * - a pasted sequence carries no molecule of its own and is read as the active
 *   document's molecule, which is what makes the mixed-type refusal a refusal
 *   of two known, disagreeing documents rather than a guess.
 */
import type {
  MoleculeDocument,
  MoleculeType,
  ScienceEngine,
  ScienceResult,
  Span,
} from "@slapgene/core";
import {
  DEFAULT_ALIGNMENT_SCORING,
  createSlapGeneScienceEngine,
  type AlignmentMode,
  type PairwiseAlignmentOutput,
} from "@slapgene/science";

/** The two alignments this slice offers; semi-global is not implemented. */
export const ALIGN_TWO_MODES: readonly {
  readonly mode: AlignmentMode;
  readonly label: string;
}[] = Object.freeze([
  { mode: "local", label: "Local (Smith-Waterman)" },
  { mode: "global", label: "Global (Needleman-Wunsch)" },
]);

/** The legacy dialog's default algorithm. */
export const DEFAULT_ALIGN_TWO_MODE: AlignmentMode = "local";

/** Columns the dialog renders before it states how many were not drawn. */
export const ALIGNMENT_RENDER_LIMIT = 2000;

export type AlignSideSource = "document" | "selection" | "paste";

/** One input sequence, with the provenance the dialog names. */
export interface AlignSide {
  readonly label: string;
  readonly residues: string;
  readonly molecule: MoleculeType;
  readonly source: AlignSideSource;
  /** 0-based inclusive first residue when a selection scoped the side. */
  readonly documentStart: number | null;
  /** 0-based exclusive end of that selection. */
  readonly documentEnd: number | null;
}

export interface AlignRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export type AlignSideResult = { readonly ok: true; readonly side: AlignSide } | AlignRefusal;

/**
 * The active document fields Sequence A reads. A whole `MoleculeDocument`
 * satisfies it; the dialog passes the values it already holds, so the choice is
 * not tied to an object whose identity changes on every store refresh.
 */
export type AlignFirstDocument = Pick<MoleculeDocument, "name" | "residues" | "molecule">;

export type AlignColumnKind = "match" | "mismatch" | "indel";

export interface AlignColumn {
  /** 1-based column number in the gapped alignment. */
  readonly column: number;
  /** First-sequence residue, or `-` for a gap. */
  readonly a: string;
  /** Second-sequence residue, or `-` for a gap. */
  readonly b: string;
  readonly kind: AlignColumnKind;
}

/** The operation's summary plus the classification of its gapped strings. */
export interface AlignTwoResult {
  readonly mode: AlignmentMode;
  /** The operation's gapped first sequence. */
  readonly target: string;
  /** The operation's gapped second sequence. */
  readonly query: string;
  /** The operation's score, unchanged. */
  readonly score: number;
  /** The operation's identity fraction (0 to 1), unchanged. */
  readonly identity: number;
  /** The operation's gap count, unchanged. */
  readonly gaps: number;
  readonly columnCount: number;
  /** Non-gap first-sequence residues inside the aligned block. */
  readonly coveredTarget: number;
  /** Non-gap second-sequence residues inside the aligned block. */
  readonly coveredQuery: number;
  readonly matches: number;
  readonly mismatches: number;
  readonly indels: number;
  readonly columns: readonly AlignColumn[];
}

export interface AlignTwoRequest {
  readonly first: AlignSide;
  readonly second: AlignSide;
  readonly mode: AlignmentMode;
}

export interface AlignTwoSuccess {
  readonly ok: true;
  readonly first: AlignSide;
  readonly second: AlignSide;
  readonly result: AlignTwoResult;
}

export type AlignTwoOutcome = AlignTwoSuccess | AlignRefusal;

export function moleculeLabel(molecule: MoleculeType): string {
  return molecule.toUpperCase();
}

function residueUnit(molecule: MoleculeType): string {
  return molecule === "protein" ? "aa" : "bp";
}

/** 1-based inclusive label for a selected segment on the top strand. */
function describeSelection(start: number, end: number): string {
  return `selection ${String(start + 1)}–${String(end)}`;
}

/** The range spans of the active selection, clamped to the document. */
function selectedRanges(
  document: Pick<MoleculeDocument, "residues">,
  selection: readonly Span[],
): readonly {
  readonly start: number;
  readonly end: number;
}[] {
  const length = document.residues.length;
  return selection
    .filter((span) => span.kind === "range" && span.end > span.start)
    .map((span) => ({
      start: Math.min(Math.max(span.start, 0), length),
      end: Math.min(Math.max(span.end, 0), length),
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start || right.end - left.end);
}

function refusal(code: string, message: string): AlignRefusal {
  return { ok: false, code, message };
}

/** The side built from the document text, with selection provenance when scoped. */
function describeSide(
  document: AlignFirstDocument,
  range: { readonly start: number; readonly end: number } | undefined,
): AlignSide {
  const residues =
    range === undefined ? document.residues : document.residues.slice(range.start, range.end);
  return {
    label:
      range === undefined
        ? document.name
        : `${document.name} (${describeSelection(range.start, range.end)})`,
    residues,
    molecule: document.molecule,
    source: range === undefined ? "document" : "selection",
    documentStart: range?.start ?? null,
    documentEnd: range?.end ?? null,
  };
}

/**
 * Sequence A: the active document, or its one contiguous range selection.
 *
 * A caret or an empty selection falls back to the whole document. Several
 * disjoint ranges are refused by name instead of being concatenated or reduced
 * to their first and last position.
 */
export function chooseFirstSide(
  document: AlignFirstDocument | null,
  selection: readonly Span[],
): AlignSideResult {
  if (document === null) {
    return refusal(
      "align.no-document",
      "Open a DNA or protein document first; the dialog aligns an open document, not a sample sequence.",
    );
  }
  if (document.molecule === "rna") {
    return refusal(
      "align.unsupported-molecule",
      `Align Two Sequences compares DNA or protein; ${document.name} is RNA.`,
    );
  }
  const ranges = selectedRanges(document, selection);
  if (ranges.length > 1) {
    return refusal(
      "align.multi-range",
      `The selection has ${String(ranges.length)} ranges. Pairwise alignment needs one contiguous ` +
        "sequence; select a single region, or clear the selection to use the whole document, and " +
        "open the command again.",
    );
  }
  const range = ranges[0];
  const side = describeSide(document, range);
  if (side.residues.length === 0) {
    return refusal(
      "align.empty-input",
      range === undefined
        ? `The active document ${document.name} has no residues to align.`
        : `The selected region of ${document.name} has no residues to align.`,
    );
  }
  return { ok: true, side };
}

/** Sequence B from another open document; its own molecule type is kept. */
export function chooseSecondDocumentSide(document: MoleculeDocument): AlignSideResult {
  if (document.residues.length === 0) {
    return {
      ok: false,
      code: "align.empty-input",
      message: `Sequence B, ${document.name}, has no residues to align.`,
    };
  }
  return {
    ok: true,
    side: {
      label: document.name,
      residues: document.residues,
      molecule: document.molecule,
      source: "document",
      documentStart: null,
      documentEnd: null,
    },
  };
}

/**
 * Sequence B from pasted text. Sequence white space is stripped (the paste box
 * accepts wrapped sequence) and every other character crosses unchanged; the
 * molecule is the first side's, because pasted text carries no molecule of its
 * own.
 */
export function chooseSecondPasteSide(text: string, molecule: MoleculeType): AlignSideResult {
  const residues = text.replace(/\s+/gu, "");
  if (residues.length === 0) {
    return {
      ok: false,
      code: "align.empty-input",
      message: "Sequence B is empty; paste a sequence or choose another open document.",
    };
  }
  return {
    ok: true,
    side: {
      label: "Pasted sequence",
      residues,
      molecule,
      source: "paste",
      documentStart: null,
      documentEnd: null,
    },
  };
}

/**
 * The pair-level guards shared by the dialog and `alignTwo`: both sides must be
 * non-empty and the same molecule type. Two known types that disagree are
 * refused rather than coerced into the first side's alphabet.
 */
export function checkAlignPair(first: AlignSide, second: AlignSide): AlignRefusal | null {
  if (first.residues.length === 0) {
    return {
      ok: false,
      code: "align.empty-input",
      message: `Sequence A, ${first.label}, has no residues to align.`,
    };
  }
  if (second.residues.length === 0) {
    return {
      ok: false,
      code: "align.empty-input",
      message: `Sequence B, ${second.label}, has no residues to align.`,
    };
  }
  if (first.molecule !== second.molecule) {
    return {
      ok: false,
      code: "align.mixed-molecule",
      message:
        `Sequence A is ${moleculeLabel(first.molecule)} and sequence B is ` +
        `${moleculeLabel(second.molecule)}. Pairwise alignment compares one molecule type at a time; ` +
        "choose a second sequence of the same type.",
    };
  }
  return null;
}

function markerSymbol(kind: AlignColumnKind): string {
  if (kind === "match") return "|";
  if (kind === "mismatch") return "x";
  return " ";
}

/**
 * Classify the operation's gapped strings column by column. The gapped length is
 * the number of aligned columns; a non-gap residue on each side is covered
 * sequence; a differing non-gap pair is a mismatch and any gap is an indel.
 */
export function classifyAlignment(
  target: string,
  query: string,
): {
  readonly columns: readonly AlignColumn[];
  readonly columnCount: number;
  readonly coveredTarget: number;
  readonly coveredQuery: number;
  readonly matches: number;
  readonly mismatches: number;
  readonly indels: number;
} {
  const columnCount = Math.max(target.length, query.length);
  const columns: AlignColumn[] = [];
  let coveredTarget = 0;
  let coveredQuery = 0;
  let matches = 0;
  let mismatches = 0;
  let indels = 0;
  for (let index = 0; index < columnCount; index += 1) {
    const a = target.charAt(index) || "-";
    const b = query.charAt(index) || "-";
    if (a !== "-") coveredTarget += 1;
    if (b !== "-") coveredQuery += 1;
    let kind: AlignColumnKind;
    if (a === "-" || b === "-") {
      kind = "indel";
      indels += 1;
    } else if (a === b) {
      kind = "match";
      matches += 1;
    } else {
      kind = "mismatch";
      mismatches += 1;
    }
    columns.push({ column: index + 1, a, b, kind });
  }
  return { columns, columnCount, coveredTarget, coveredQuery, matches, mismatches, indels };
}

/** The operation's own gapped strings and numbers, plus the classification. */
export function buildAlignTwoResult(
  output: PairwiseAlignmentOutput,
  mode: AlignmentMode,
): AlignTwoResult {
  const classification = classifyAlignment(output.target, output.query);
  return {
    mode,
    target: output.target,
    query: output.query,
    score: output.score,
    identity: output.identity,
    gaps: output.gaps,
    ...classification,
  };
}

/** The operation's identity as a percentage, for display only. */
export function formatIdentityPercent(identity: number): string {
  return `${(identity * 100).toFixed(1)}%`;
}

/** The operation's score, trimmed of floating-point noise for display only. */
export function formatAlignScore(score: number): string {
  return String(Number(score.toFixed(3)));
}

/** The marker line between the two gapped rows. */
export function formatMarkerLine(columns: readonly AlignColumn[]): string {
  return columns.map((column) => markerSymbol(column.kind)).join("");
}

/**
 * The copyable aligned block: a summary line, both named gapped rows and the
 * marker line. It contains the operation's numbers and the returned gapped
 * strings, not a re-alignment.
 */
export function formatAlignmentText(
  firstLabel: string,
  secondLabel: string,
  result: AlignTwoResult,
): string {
  const summary =
    `; Align Two Sequences ${result.mode}: score ${formatAlignScore(result.score)}, ` +
    `identity ${formatIdentityPercent(result.identity)}, gaps ${String(result.gaps)}, ` +
    `mismatches ${String(result.mismatches)}, columns ${String(result.columnCount)}`;
  return [
    summary,
    `A ${firstLabel}`,
    result.target,
    formatMarkerLine(result.columns),
    `B ${secondLabel}`,
    result.query,
  ].join("\n");
}

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function alignScienceEngine(): ScienceEngine {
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

function failureFrom(result: Extract<ScienceResult, { status: "error" }>): AlignRefusal {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    ok: false,
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

/**
 * Run `pairwise-alignment` for one pair.
 *
 * Both sides cross with linear topology (DNA double-stranded, protein
 * single-stranded); the residues are compared as the displayed string, so a
 * circular document is not rotated. The scoring is the shared legacy default
 * and the mode is the only parameter the user chooses.
 * Empty inputs, mixed molecule types and an empty operation result are named
 * refusals, never a blank panel.
 */
export async function alignTwo(
  engine: ScienceEngine,
  request: AlignTwoRequest,
): Promise<AlignTwoOutcome> {
  const refused = checkAlignPair(request.first, request.second);
  if (refused !== null) return refused;
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "align-two",
    operation: "pairwise-alignment",
    capabilityVersion: capabilityVersion(engine, "pairwise-alignment"),
    parameters: { ...DEFAULT_ALIGNMENT_SCORING, mode: request.mode },
    inputs: [
      {
        kind: "sequence",
        molecule: request.first.molecule,
        topology: "linear",
        strandedness: request.first.molecule === "dna" ? "double" : "single",
        residues: request.first.residues,
      },
      {
        kind: "sequence",
        molecule: request.second.molecule,
        topology: "linear",
        strandedness: request.second.molecule === "dna" ? "double" : "single",
        residues: request.second.residues,
      },
    ],
  });
  if (result.status !== "ok") return failureFrom(result);
  const output = result.outputs[0]?.value as unknown as PairwiseAlignmentOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The pairwise-alignment operation returned no output",
    };
  }
  const built = buildAlignTwoResult(output, request.mode);
  if (built.columnCount === 0) {
    return {
      ok: false,
      code: "align.empty-alignment",
      message:
        "The operation returned an empty alignment (0 columns); there is no aligned block to display.",
    };
  }
  return { ok: true, first: request.first, second: request.second, result: built };
}

/** A short, self-describing label for an input's provenance. */
export function describeSideSource(side: AlignSide): string {
  if (side.source === "selection") {
    const start = side.documentStart ?? 0;
    const end = side.documentEnd ?? 0;
    return `${describeSelection(start, end)} of the active document, ${String(
      side.residues.length,
    )} ${residueUnit(side.molecule)}`;
  }
  if (side.source === "paste") {
    return `pasted sequence, ${String(side.residues.length)} ${residueUnit(side.molecule)}`;
  }
  return `${moleculeLabel(side.molecule)}, ${String(side.residues.length)} ${residueUnit(
    side.molecule,
  )}`;
}
