/**
 * CRISPR guide-design view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module never enumerates a
 * guide, scores an efficacy or validates a PAM. It chooses the input scope (the
 * first range selection when one exists, otherwise the whole document), calls
 * the existing in-process `crispr-guide-finding` operation, and turns its
 * validated output into rows, sorting and filters.
 *
 * Conventions this module owns, defined once for the UI:
 * - a guide's **position** is the 1-based first base of its top-strand spacer
 *   span (the operation's `spacerStart` offset into the document), for both
 *   strands;
 * - the **cut bond** is 3 bases from the PAM into the spacer, as Cas9 cleaves.
 *   On the top-strand axis a forward guide's PAM follows its spacer and a
 *   reverse guide's PAM precedes it, so the bond is inside the spacer on both
 *   strands. The displayed bond is the top-strand nick of the blunt cut: RuvC
 *   on a forward guide (the top strand is the non-target strand) and HNH on a
 *   reverse guide (the top strand is the target strand). It is reported as the
 *   1-based top-strand base immediately before the bond, so "cut after base N"
 *   means the bond between bases N and N+1.
 *
 * The operation's indices are 0-based; every position the UI reads is converted
 * to the 1-based convention a molecular biologist reads.
 */
import type { MoleculeDocument, ScienceEngine, ScienceResult, Span } from "@slapgene/core";
import {
  DEFAULT_CRISPR_GUIDE_LENGTH,
  DEFAULT_CRISPR_PAM,
  createSlapGeneScienceEngine,
  type CrisprEfficacy,
  type CrisprGuide,
  type CrisprGuideOutput,
} from "@slapgene/science";
import type { SequenceContent } from "./document-content";

export { DEFAULT_CRISPR_GUIDE_LENGTH, DEFAULT_CRISPR_PAM };

/**
 * The largest scope the tool accepts. Beyond this the dialog refuses by name
 * and asks for a smaller selection instead of enumerating a genome-scale span.
 */
export const CRISPR_MAX_SCOPE = 50_000;
/** Rows the table renders before it states how many were hidden. */
export const CRISPR_TABLE_LIMIT = 500;
/** The operation's parameter schema bounds `guideLength` to 1..100. */
export const CRISPR_GUIDE_LENGTH_MIN = 1;
export const CRISPR_GUIDE_LENGTH_MAX = 100;
/** Cas9 cleaves 3 bases from the PAM, into the spacer. */
export const CRISPR_CUT_OFFSET_FROM_PAM = 3;

export type GuideScopeSource = "document" | "selection";

/** The subsequence sent to `crispr-guide-finding`, with document coordinates. */
export interface GuideScope {
  readonly residues: string;
  readonly source: GuideScopeSource;
  /** 0-based inclusive start in the document. */
  readonly documentStart: number;
  /** 0-based exclusive end in the document. */
  readonly documentEnd: number;
  /** How many range spans the selection carried; only the first is scanned. */
  readonly selectionRanges: number;
}

export interface GuideRow {
  readonly id: string;
  readonly spacer: string;
  readonly pam: string;
  /** 1-based first base of the top-strand spacer span. */
  readonly position: number;
  readonly strand: "+" | "-";
  /** 0..1, exactly as the operation reports it. */
  readonly gcContent: number;
  /** One-decimal percentage for display and the minimum-GC filter. */
  readonly gcPercent: number;
  readonly polyT: boolean;
  readonly efficacy: CrisprEfficacy;
  /** 1-based top-strand base immediately before the cut; null when undefined. */
  readonly cutPosition: number | null;
  /** 0-based half-open top-strand spacer span, written through the core selection. */
  readonly span: Span;
}

export type GuideSortKey = "efficacy" | "position" | "gc" | "strand";
export type GuideSortDirection = "ascending" | "descending";

export interface GuideSort {
  readonly key: GuideSortKey;
  readonly direction: GuideSortDirection;
}

export const DEFAULT_GUIDE_SORT: GuideSort = Object.freeze({
  key: "efficacy",
  direction: "descending",
});

export interface GuideFilters {
  /** Inclusive minimum GC percentage, 0..100. */
  readonly minimumGcPercent: number;
  readonly strand: "all" | "+" | "-";
  readonly hidePolyT: boolean;
  readonly search: string;
}

export const NO_GUIDE_FILTERS: GuideFilters = Object.freeze({
  minimumGcPercent: 0,
  strand: "all",
  hidePolyT: false,
  search: "",
});

export interface CappedGuideRows {
  readonly rows: readonly GuideRow[];
  readonly total: number;
  readonly hidden: number;
}

/**
 * Choose the scan scope. A range selection wins, even on a long document; a
 * caret-only or empty selection falls back to the whole document. Only the
 * first range is scanned because concatenating disjoint ranges would invent a
 * sequence the user did not select.
 */
export function chooseGuideScope(
  document: Pick<MoleculeDocument, "residues">,
  selection: readonly Span[],
): GuideScope {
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

/** Human label for the scanned scope; coordinates are 1-based. */
export function describeGuideScope(scope: GuideScope): string {
  return scope.source === "selection"
    ? `selection ${String(scope.documentStart + 1)}–${String(scope.documentEnd)}`
    : "whole document";
}

/**
 * The 0-based bond Cas9 cuts, relative to the supplied sequence.
 *
 * The PAM sits after a forward guide's spacer and before a reverse guide's
 * spacer on the top strand. Moving 3 bases from the PAM into the spacer is the
 * same rule on both strands; the legacy coordinates already place both guides
 * on the forward axis. For a reverse guide the operation reports the PAM
 * immediately before the spacer (`pamStart + pam.length === spacerStart`), so
 * the result is `spacerStart + 3`, inside the spacer. A guide shorter than 3
 * bases has no in-spacer cut, so it is null instead of a guessed coordinate.
 */
export function cutBondFor(
  guide: Pick<CrisprGuide, "strand" | "pamStart" | "pam">,
  guideLength: number,
): number | null {
  if (guideLength < CRISPR_CUT_OFFSET_FROM_PAM) return null;
  return guide.strand === "+"
    ? guide.pamStart - CRISPR_CUT_OFFSET_FROM_PAM
    : guide.pamStart + guide.pam.length + CRISPR_CUT_OFFSET_FROM_PAM;
}

/** Convert one validated guide into a row in document coordinates. */
export function guideRow(guide: CrisprGuide, guideLength: number, documentStart: number): GuideRow {
  const spanStart = documentStart + guide.spacerStart;
  const spanEnd = spanStart + guide.spacer.length;
  const cutBond = cutBondFor(guide, guideLength);
  return {
    id: `${guide.strand}-${String(spanStart)}-${String(guide.pamStart)}`,
    spacer: guide.spacer,
    pam: guide.pam,
    position: spanStart + 1,
    strand: guide.strand,
    gcContent: guide.gcContent,
    gcPercent: Math.round(guide.gcContent * 1000) / 10,
    polyT: guide.polyT,
    efficacy: guide.efficacy,
    cutPosition: cutBond === null ? null : documentStart + cutBond,
    span: { kind: "range", start: spanStart, end: spanEnd },
  };
}

export function buildGuideRows(output: CrisprGuideOutput, scope: GuideScope): readonly GuideRow[] {
  return output.guides.map((guide) => guideRow(guide, output.guideLength, scope.documentStart));
}

/** One sentence that fixes the cut-site convention for both strands. */
export function describeCut(row: GuideRow): string {
  if (row.cutPosition === null) {
    return "Cut position is undefined: the guide is shorter than 3 bases.";
  }
  return `Cut after top-strand base ${String(row.cutPosition)} (between bases ${String(
    row.cutPosition,
  )} and ${String(row.cutPosition + 1)}), 3 bases from the PAM`;
}

/**
 * Stable sort with an explicit tie-break, so equal efficacy totals keep a
 * deterministic position order. Position and strand ties break on the other
 * field and then the row id.
 */
export function sortGuideRows(
  rows: readonly GuideRow[],
  sort: GuideSort = DEFAULT_GUIDE_SORT,
): readonly GuideRow[] {
  const sign = sort.direction === "ascending" ? 1 : -1;
  const primary = (left: GuideRow, right: GuideRow): number => {
    switch (sort.key) {
      case "position":
        return left.position - right.position;
      case "gc":
        return left.gcContent - right.gcContent;
      case "strand":
        return left.strand === right.strand
          ? left.position - right.position
          : left.strand === "+"
            ? -1
            : 1;
      case "efficacy":
        return left.efficacy.total - right.efficacy.total;
    }
  };
  return [...rows].sort((left, right) => {
    const result = primary(left, right) * sign;
    if (result !== 0) return result;
    if (left.position !== right.position) return left.position - right.position;
    if (left.strand !== right.strand) return left.strand === "+" ? -1 : 1;
    return left.id.localeCompare(right.id);
  });
}

/** Apply the four filters; the search matches the spacer only. */
export function filterGuideRows(
  rows: readonly GuideRow[],
  filters: GuideFilters,
): readonly GuideRow[] {
  const needle = filters.search.trim().toUpperCase();
  return rows.filter((row) => {
    if (row.gcPercent < filters.minimumGcPercent) return false;
    if (filters.strand !== "all" && row.strand !== filters.strand) return false;
    if (filters.hidePolyT && row.polyT) return false;
    if (needle.length > 0 && !row.spacer.toUpperCase().includes(needle)) return false;
    return true;
  });
}

/** Cap the rendered rows and state the remainder instead of hiding it. */
export function capGuideRows(
  rows: readonly GuideRow[],
  limit: number = CRISPR_TABLE_LIMIT,
): CappedGuideRows {
  const safeLimit = Math.max(0, Math.floor(limit));
  const visible = rows.slice(0, safeLimit);
  return {
    rows: visible,
    total: rows.length,
    hidden: rows.length - visible.length,
  };
}

export interface GuideRequest {
  /** The sequence content scanned; a whole `MoleculeDocument` satisfies it. */
  readonly document: SequenceContent;
  readonly selection: readonly Span[];
  /** Passed unchanged to the operation; an invalid PAM is its diagnostic. */
  readonly pam: string;
  /** Passed unchanged; the operation's schema bounds it to 1..100. */
  readonly guideLength: number;
  /** Captured by the dialog so a later selection change cannot re-scope it. */
  readonly scope?: GuideScope;
}

export interface GuideSuccess {
  readonly ok: true;
  readonly scope: GuideScope;
  readonly pam: string;
  readonly guideLength: number;
  readonly rows: readonly GuideRow[];
}

export interface GuideFailure {
  readonly ok: false;
  readonly scope: GuideScope;
  readonly code: string;
  readonly message: string;
}

export type GuideOutcome = GuideSuccess | GuideFailure;

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function crisprScienceEngine(): ScienceEngine {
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
 * Run `crispr-guide-finding` for one document and parameter set.
 *
 * Every science rejection is the operation's own named diagnostic; this module
 * adds only the UI-level guards an operation cannot see (a non-DNA document, an
 * empty document, a scope above 50,000 bases). The PAM and guide length cross
 * unchanged, so an invalid PAM fails as `science.crispr.invalid-pam` and an
 * out-of-range length as `science.invalid-parameters`.
 */
export async function computeGuides(
  engine: ScienceEngine,
  request: GuideRequest,
): Promise<GuideOutcome> {
  const scope = request.scope ?? chooseGuideScope(request.document, request.selection);
  if (request.document.molecule !== "dna") {
    return {
      ok: false,
      scope,
      code: "crispr.unsupported-molecule",
      message: `CRISPR guide design needs a DNA document; this document is ${request.document.molecule.toUpperCase()}`,
    };
  }
  if (request.document.residues.length === 0) {
    return {
      ok: false,
      scope,
      code: "crispr.empty-document",
      message: "The active document has no residues to scan",
    };
  }
  if (scope.residues.length > CRISPR_MAX_SCOPE) {
    const subject = scope.source === "selection" ? "Selected region" : "Document";
    return {
      ok: false,
      scope,
      code: "crispr.scope-too-large",
      message: `${subject} is ${scope.residues.length.toLocaleString("en-US")} bases; guide design accepts at most ${CRISPR_MAX_SCOPE.toLocaleString("en-US")}. Select a region of ${CRISPR_MAX_SCOPE.toLocaleString("en-US")} bases or fewer and run the command again.`,
    };
  }

  const result = await engine.run({
    schemaVersion: 1,
    requestId: "crispr-guide-finding",
    operation: "crispr-guide-finding",
    capabilityVersion: capabilityVersion(engine, "crispr-guide-finding"),
    parameters: { pam: request.pam, guideLength: request.guideLength },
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
  const output = result.outputs[0]?.value as unknown as CrisprGuideOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      scope,
      code: "science.invalid-output",
      message: "The guide operation returned no output",
    };
  }
  return {
    ok: true,
    scope,
    pam: output.pam,
    guideLength: output.guideLength,
    rows: buildGuideRows(output, scope),
  };
}

export function formatGcPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

export function formatEfficacy(value: number): string {
  return value.toFixed(3);
}
