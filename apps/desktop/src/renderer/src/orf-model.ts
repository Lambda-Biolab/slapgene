/**
 * Open-reading-frame view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module never finds an ORF,
 * chooses a start codon or reads a genetic code. It chooses the analysed scope
 * (one contiguous range selection when one exists, otherwise the whole
 * document), calls the existing in-process `orf-finding` operation with the
 * parameters unchanged, and turns the validated output into rows, sorting and
 * a strand filter.
 *
 * Conventions this module owns, defined once for the UI:
 * - the operation returns 0-based half-open coordinates on the top-strand
 *   axis, for both strands. A row's `start` is the 1-based first base
 *   (`orf.start + 1`) and `end` is the 1-based last base (`orf.end`), so the
 *   pair is inclusive at both ends and a 12-base ORF spans, for example, 1–12;
 * - the operation's span includes the terminal stop codon. The length in amino
 *   acids is therefore `(end - start) / 3 - 1`, the finder's own codon count
 *   minus that stop. With "Require a start codon" off the finder reports
 *   stop-to-stop spans, so this is the legacy count rather than a translated
 *   protein length;
 * - the start codon, when required, is read from the analysed sequence at the
 *   ORF's first top-strand base on the forward strand, or from the span's last
 *   three top-strand bases reverse-complemented on the reverse strand;
 * - the finder scans frames relative to the supplied sequence's first base, so
 *   a selection that starts mid-codon frames the selection, not the document.
 *
 * Scope rules the UI owns:
 * - one contiguous range selection is the analysed scope;
 * - a caret-only or empty selection falls back to the whole document;
 * - more than one range is refused instead of concatenating disjoint regions
 *   into a sequence the user did not select.
 */
import type { MoleculeDocument, ScienceEngine, ScienceResult, Span } from "@slapgene/core";
import {
  SUPPORTED_CODON_TABLES,
  createSlapGeneScienceEngine,
  reverseComplement,
  type Orf,
  type OrfOutput,
} from "@slapgene/science";
import type { SequenceContent } from "./document-content";

/**
 * The legacy stranded finder's default (`find_orfs_stranded(min_aa=75)`),
 * documented there as matching SnapGene's ORF overlay. The operation itself
 * requires an explicit value, so this is a stated product default.
 */
export const DEFAULT_ORF_MIN_AMINO_ACIDS = 75;
/** NCBI table 1, the standard code. */
export const DEFAULT_ORF_CODON_TABLE = 1;
export const DEFAULT_ORF_REQUIRE_START = true;
/** Rows the table renders before it states how many were hidden. */
export const ORF_TABLE_LIMIT = 500;

export type OrfScopeSource = "document" | "selection";

/** The subsequence sent to `orf-finding`, with document coordinates. */
export interface OrfScope {
  readonly residues: string;
  readonly source: OrfScopeSource;
  /** 0-based inclusive start in the document. */
  readonly documentStart: number;
  /** 0-based exclusive end in the document. */
  readonly documentEnd: number;
  /** How many range spans the selection carried. */
  readonly selectionRanges: number;
}

export interface OrfRow {
  readonly id: string;
  /** 1-based first base of the top-strand span. */
  readonly start: number;
  /** 1-based last base of the top-strand span, stop codon included. */
  readonly end: number;
  readonly strand: "+" | "-";
  /** Amino acids encoded before the terminal stop, as the finder counts them. */
  readonly aminoAcids: number;
  /** The initiator triplet, or null when a start codon was not required. */
  readonly startCodon: string | null;
  /** 0-based half-open top-strand span, written through the core selection. */
  readonly span: Span;
}

export type OrfSortKey = "length" | "position" | "strand";
export type OrfSortDirection = "ascending" | "descending";

export interface OrfSort {
  readonly key: OrfSortKey;
  readonly direction: OrfSortDirection;
}

export const DEFAULT_ORF_SORT: OrfSort = Object.freeze({
  key: "length",
  direction: "descending",
});

export interface OrfFilters {
  readonly strand: "all" | "+" | "-";
}

export const NO_ORF_FILTERS: OrfFilters = Object.freeze({ strand: "all" });

export interface CappedOrfRows {
  readonly rows: readonly OrfRow[];
  readonly total: number;
  readonly hidden: number;
}

/**
 * Choose the analysed scope. A single range selection wins; a caret-only or
 * empty selection falls back to the whole document. Several ranges are kept
 * countable so the caller can refuse instead of folding disjoint regions.
 */
export function chooseOrfScope(
  document: Pick<MoleculeDocument, "residues">,
  selection: readonly Span[],
): OrfScope {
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

/** Human label for the analysed scope; coordinates are 1-based. */
export function describeOrfScope(scope: OrfScope): string {
  return scope.source === "selection"
    ? `selection ${String(scope.documentStart + 1)}–${String(scope.documentEnd)}`
    : "whole document";
}

/**
 * Read the initiator triplet for an ORF. A forward-strand ORF starts at its
 * first top-strand base; a reverse-strand ORF starts at the top-strand base
 * immediately after its span (`end`), so its initiator is the reverse
 * complement of the last three top-strand bases in the span.
 */
export function readStartCodon(residues: string, offset: number, strand: "+" | "-"): string | null {
  const triple = residues
    .slice(offset, offset + 3)
    .toUpperCase()
    .replaceAll("U", "T");
  if (triple.length < 3) return null;
  return strand === "+" ? triple : reverseComplement(triple);
}

/** Convert one validated operation ORF into a row in document coordinates. */
export function orfRow(orf: Orf, scope: OrfScope, requireStart: boolean): OrfRow {
  const spanStart = scope.documentStart + orf.start;
  const spanEnd = scope.documentStart + orf.end;
  const strand = orf.strand === 1 ? "+" : "-";
  return {
    id: `${strand}${String(spanStart)}-${String(spanEnd)}`,
    start: spanStart + 1,
    end: spanEnd,
    strand,
    aminoAcids: Math.floor((orf.end - orf.start) / 3) - 1,
    startCodon: requireStart
      ? readStartCodon(scope.residues, orf.strand === 1 ? orf.start : orf.end - 3, strand)
      : null,
    span: { kind: "range", start: spanStart, end: spanEnd },
  };
}

export function buildOrfRows(
  output: OrfOutput,
  scope: OrfScope,
  requireStart: boolean,
): readonly OrfRow[] {
  return output.orfs.map((orf) => orfRow(orf, scope, requireStart));
}

function defaultDirection(key: OrfSortKey): OrfSortDirection {
  return key === "length" ? "descending" : "ascending";
}

export function nextOrfSort(current: OrfSort, key: OrfSortKey): OrfSort {
  if (current.key === key) {
    return {
      key,
      direction: current.direction === "ascending" ? "descending" : "ascending",
    };
  }
  return { key, direction: defaultDirection(key) };
}

/**
 * Stable sort with an explicit tie-break, so equal lengths keep a deterministic
 * position order. Position and strand ties break on the other field and then
 * the row id.
 */
export function sortOrfRows(
  rows: readonly OrfRow[],
  sort: OrfSort = DEFAULT_ORF_SORT,
): readonly OrfRow[] {
  const sign = sort.direction === "ascending" ? 1 : -1;
  const primary = (left: OrfRow, right: OrfRow): number => {
    switch (sort.key) {
      case "position":
        return left.start - right.start;
      case "strand":
        return left.strand === right.strand
          ? left.start - right.start
          : left.strand === "+"
            ? -1
            : 1;
      case "length":
        return left.aminoAcids - right.aminoAcids;
    }
  };
  return [...rows].sort((left, right) => {
    const result = primary(left, right) * sign;
    if (result !== 0) return result;
    if (left.start !== right.start) return left.start - right.start;
    if (left.strand !== right.strand) return left.strand === "+" ? -1 : 1;
    return left.id.localeCompare(right.id);
  });
}

/** Apply the strand filter; every other field is shown as the operation returned it. */
export function filterOrfRows(rows: readonly OrfRow[], filters: OrfFilters): readonly OrfRow[] {
  if (filters.strand === "all") return rows;
  return rows.filter((row) => row.strand === filters.strand);
}

/** Cap the rendered rows and state the remainder instead of hiding it. */
export function capOrfRows(
  rows: readonly OrfRow[],
  limit: number = ORF_TABLE_LIMIT,
): CappedOrfRows {
  const safeLimit = Math.max(0, Math.floor(limit));
  const visible = rows.slice(0, safeLimit);
  return {
    rows: visible,
    total: rows.length,
    hidden: rows.length - visible.length,
  };
}

export interface OrfRequest {
  /** The sequence content scanned; a whole `MoleculeDocument` satisfies it. */
  readonly document: SequenceContent;
  readonly selection: readonly Span[];
  /** Captured by the dialog so a later selection change cannot re-scope it. */
  readonly scope?: OrfScope;
  /** Passed unchanged; the operation's schema requires an integer of at least 1. */
  readonly minAminoAcids: number;
  /** Passed unchanged; only the ids in `SUPPORTED_CODON_TABLES` are implemented. */
  readonly codonTable: number;
  readonly requireStart: boolean;
}

export interface OrfSuccess {
  readonly ok: true;
  readonly scope: OrfScope;
  readonly minAminoAcids: number;
  readonly codonTable: number;
  readonly requireStart: boolean;
  readonly rows: readonly OrfRow[];
}

export interface OrfFailure {
  readonly ok: false;
  readonly scope: OrfScope;
  readonly code: string;
  readonly message: string;
}

export type OrfOutcome = OrfSuccess | OrfFailure;

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function orfScienceEngine(): ScienceEngine {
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

function failureFrom(result: Extract<ScienceResult, { status: "error" }>): {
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

/**
 * Run `orf-finding` for one document and parameter set.
 *
 * The only guards added here are the ones the operation cannot see: a
 * multi-range selection, a non-DNA document and an empty document. The minimum
 * length, genetic code and start-codon policy cross unchanged, so a bad minimum
 * fails as `science.invalid-parameters` and an unsupported table id as
 * `science.orf.unsupported-codon-table`.
 */
export async function computeOrfs(engine: ScienceEngine, request: OrfRequest): Promise<OrfOutcome> {
  const scope = request.scope ?? chooseOrfScope(request.document, request.selection);
  if (scope.selectionRanges > 1) {
    return {
      ok: false,
      scope,
      code: "orf.multi-range",
      message:
        `The selection has ${String(scope.selectionRanges)} ranges. ORF finding needs one ` +
        "contiguous scope; select a single region, or clear the selection to use the whole " +
        "document, and run the command again.",
    };
  }
  if (request.document.molecule !== "dna") {
    return {
      ok: false,
      scope,
      code: "orf.unsupported-molecule",
      message: `ORF finding needs a DNA document; this document is ${request.document.molecule.toUpperCase()}`,
    };
  }
  if (scope.residues.length === 0) {
    return {
      ok: false,
      scope,
      code: "orf.empty-document",
      message: "The active document has no residues to scan",
    };
  }

  const result = await engine.run({
    schemaVersion: 1,
    requestId: "orf-finding-view",
    operation: "orf-finding",
    capabilityVersion: capabilityVersion(engine, "orf-finding"),
    parameters: {
      minAminoAcids: request.minAminoAcids,
      codonTable: request.codonTable,
      requireStart: request.requireStart,
    },
    inputs: [
      {
        kind: "sequence",
        molecule: request.document.molecule,
        topology: request.document.topology,
        strandedness: request.document.strandedness,
        residues: scope.residues,
      },
    ],
  });
  if (result.status !== "ok") {
    return { ok: false, scope, ...failureFrom(result) };
  }
  const output = result.outputs[0]?.value as unknown as OrfOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      scope,
      code: "science.invalid-output",
      message: "The ORF operation returned no output",
    };
  }
  return {
    ok: true,
    scope,
    minAminoAcids: request.minAminoAcids,
    codonTable: request.codonTable,
    requireStart: request.requireStart,
    rows: buildOrfRows(output, scope, request.requireStart),
  };
}

/** Label one supported table for the selector; the ids are the shipped NCBI ids. */
export function codonTableLabel(id: number, name: string): string {
  return `${String(id)} (${name})`;
}

/** The shipped tables, in id order, for the dialog's selector. */
export const ORF_CODON_TABLES = SUPPORTED_CODON_TABLES;

/** The dialog's parameter hint; kept next to the pass-through contract. */
export const ORF_PARAMETER_HINT =
  "The minimum length must be a whole number of amino acids from 1 upward; the genetic code is one of the shipped NCBI tables.";

/** One sentence that fixes the position convention for both strands. */
export function describeOrfSpan(row: OrfRow): string {
  return `top-strand bases ${String(row.start)}–${String(row.end)} on strand ${row.strand}`;
}
