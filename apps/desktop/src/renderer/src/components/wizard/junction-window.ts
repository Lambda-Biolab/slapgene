/**
 * The annotated sequence window around one product junction.
 *
 * The Junctions panel used to draw the whole product at thumbnail size and a
 * bare 60-base line, so a 21 bp junction was invisible and no annotation near
 * it could be read. This module builds a linear window around the boundary,
 * with the product's features and primers clipped into window coordinates, so
 * the panel can draw and list what actually meets at the junction.
 *
 * Pure: it reads the product document and the junction the model published and
 * never infers a boundary.
 */
import {
  moleculeDocumentFromDraft,
  type Feature,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";

import type { JunctionEvidenceProjection } from "../../assembly-contracts";
import type { GibsonProductJunction } from "../../assembly-workspace-model";

/** One annotation placed in the window's own coordinates. */
export interface JunctionWindowItem {
  readonly kind: "feature" | "primer";
  readonly name: string;
  /**
   * The source annotation's exact `Feature.id` / `Primer.id`. This is the
   * item's identity: two annotations may share a display name, so the name is
   * only a label and is never used to look the source back up.
   */
  readonly sourceId: string;
  /** Window offsets, 0-based half-open. */
  readonly start: number;
  readonly end: number;
  readonly strand: "+" | "-";
  /** Source product coordinates, for the list. */
  readonly productStart: number;
  readonly productEnd: number;
}

export interface JunctionWindowView {
  /** A linear document of the window, for the annotated preview. */
  readonly document: MoleculeDocument;
  /** Product coordinate of the window's first base. */
  readonly productStart: number;
  /** True when the window runs across a circular product's origin. */
  readonly closure: boolean;
  /** Window offset of the fusion boundary. */
  readonly boundary: number;
  /**
   * Window offsets covered by the homology, merged; empty when unknown. When
   * the junction carries a CU06 evidence projection this is its exact shared
   * interval, mapped into window coordinates; without evidence it is the
   * caller's display-window projection, and evidence without a placed interval
   * highlights nothing rather than guessing.
   */
  readonly homology: readonly WindowSpan[];
  readonly sequence: string;
  readonly features: readonly JunctionWindowItem[];
  readonly primers: readonly JunctionWindowItem[];
}

/** A 0-based half-open interval in the window's own coordinates. */
interface WindowSpan {
  readonly start: number;
  readonly end: number;
}

const DEFAULT_FLANK = 90;

/**
 * The window around a junction, or null when the product or its positions are
 * unknown. A circular origin closure is shown as one linear window that runs
 * across the origin (product end then product start), so the closing junction
 * reads exactly like an internal one.
 *
 * The closure flag and the homology highlight prefer the junction's CU06
 * evidence projection when the caller attached one: an explicit closure, and
 * the science's exact shared interval rather than the grown display windows.
 * Without evidence the legacy display-window projection stays, and a caller
 * that published evidence without a placed interval gets an empty highlight
 * instead of a guessed one.
 */
export function junctionWindowView(
  document: MoleculeDocument | null,
  junction: GibsonProductJunction,
  flank = DEFAULT_FLANK,
): JunctionWindowView | null {
  if (document === null || junction.position === null) return null;
  const size = document.residues.length;
  if (size === 0 || flank <= 0) return null;
  const evidence = junction.evidence;
  // Reason: an attached evidence projection is the only closure authority when
  // present, so a null closure (the source cannot tell) is not upgraded into
  // one by counting display windows; only an explicit evidence closure draws
  // the origin window. Legacy callers without evidence keep the shipped
  // two-window heuristic.
  const closure = evidence === undefined ? junction.windows.length > 1 : evidence.closure === true;
  const position = junction.position;
  const { start, end } = windowBounds(position, size, flank, closure);
  const residues = windowResidues(document.residues, start, end, closure);
  const boundary = fusionBoundaryOffset(closure, position, start, size);
  const ranges = windowRanges(start, end, size, closure);
  const homology =
    evidenceHomologySpans(evidence, ranges, start, size, closure) ??
    mergedHomology(junction.windows, ranges, start, size, closure);
  const features = document.features.flatMap((feature) =>
    itemsOfFeature(feature, ranges, start, size, closure),
  );
  const primers = document.primers.flatMap((primer) =>
    itemsOfPrimer(primer, ranges, start, size, closure),
  );
  const windowDocument = moleculeDocumentFromDraft({
    documentId: `${junction.id}:window`,
    name: `Junction ${String(junction.index + 1)} region`,
    molecule: "dna",
    topology: "linear",
    residues,
    features: features.flatMap((item, index) => featureOfItem(item, index, document)),
    primers: primers.flatMap((item, index) => primerOfItem(item, index, document)),
  });
  return {
    document: windowDocument,
    productStart: start,
    closure,
    boundary,
    homology,
    sequence: residues,
    features,
    primers,
  };
}

/** The product interval the window covers; a closure runs end then start. */
function windowBounds(
  position: number,
  size: number,
  flank: number,
  closure: boolean,
): { readonly start: number; readonly end: number } {
  if (!closure) {
    return { start: Math.max(0, position - flank), end: Math.min(size, position + flank) };
  }
  const start = Math.max(0, size - flank);
  // Reason: on a product shorter than twice the flank the two closure intervals
  // would overlap and read the same residues twice, so the head is clamped to
  // the tail's length: every base appears at most once (one copy) and the
  // origin stays the exact displayed boundary.
  const end = Math.min(size, position + flank, start);
  return { start, end };
}

/**
 * The fusion boundary's window offset. A closure's boundary is the origin:
 * the window's first base when the tail clamp emptied it (start 0), otherwise
 * the tail's length. An internal boundary is its product position shifted.
 */
function fusionBoundaryOffset(
  closure: boolean,
  position: number,
  start: number,
  size: number,
): number {
  return closure ? (start === 0 ? 0 : size - start) : position - start;
}

/** The window's residues, joined across the origin for a closure. */
function windowResidues(residues: string, start: number, end: number, closure: boolean): string {
  return closure ? `${residues.slice(start)}${residues.slice(0, end)}` : residues.slice(start, end);
}

/** The product intervals the window covers, in window reading order. */
function windowRanges(
  start: number,
  end: number,
  size: number,
  closure: boolean,
): readonly WindowRange[] {
  return closure
    ? [
        { from: start, to: size },
        { from: 0, to: end },
      ]
    : [{ from: start, to: end }];
}

/**
 * The junction's display windows mapped into window coordinates and merged.
 * Each window is intersected with the window's own product ranges, so a
 * clamped short-circle window highlights only bases it actually displays and
 * the legacy callers' published intervals keep their shipped spans.
 */
function mergedHomology(
  windows: readonly WindowSpan[],
  ranges: readonly WindowRange[],
  start: number,
  size: number,
  closure: boolean,
): readonly WindowSpan[] {
  const shifted = windows.flatMap((window) =>
    windowOffsetsAll(window, ranges, start, size, closure),
  );
  return mergeSpans(shifted);
}

/**
 * The exact shared interval from the junction's CU06 evidence projection,
 * mapped into window coordinates. Null when the caller attached no evidence;
 * empty when the evidence carries no placed homology interval (unplaced,
 * physical ends or unavailable), because the grown display windows are
 * context, not the homology, and must not stand in for it.
 */
function evidenceHomologySpans(
  evidence: JunctionEvidenceProjection | undefined,
  ranges: readonly WindowRange[],
  start: number,
  size: number,
  closure: boolean,
): readonly WindowSpan[] | null {
  if (evidence === undefined) return null;
  if (evidence.evidence.kind !== "homology") return [];
  const interval = evidence.evidence.interval;
  if (interval === null) return [];
  // A wrapping shared interval reads as two product pieces, end then start,
  // exactly like the closure window itself.
  const pieces = interval.wraps
    ? [
        { start: interval.start, end: size },
        { start: 0, end: interval.end },
      ]
    : [{ start: interval.start, end: interval.end }];
  const spans = pieces.flatMap((piece) => windowOffsetsAll(piece, ranges, start, size, closure));
  return mergeSpans(spans);
}

/** Sort and merge touching or overlapping window spans. */
function mergeSpans(spans: readonly WindowSpan[]): readonly WindowSpan[] {
  const sorted = [...spans].sort((left, right) => left.start - right.start);
  const merged: WindowSpan[] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && span.start <= last.end) {
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, span.end) };
    } else {
      merged.push(span);
    }
  }
  return merged;
}

interface WindowRange {
  readonly from: number;
  readonly to: number;
}

/** Map one product interval into every window range it meets, in reading order. */
function windowOffsetsAll(
  interval: { readonly start: number; readonly end: number },
  ranges: readonly WindowRange[],
  start: number,
  size: number,
  closure: boolean,
): readonly WindowSpan[] {
  const spans: WindowSpan[] = [];
  for (const range of ranges) {
    const from = Math.max(interval.start, range.from);
    const to = Math.min(interval.end, range.to);
    if (to <= from) continue;
    const offset = closure && range.from === 0 ? size - start : range.from - start;
    spans.push({ start: offset + (from - range.from), end: offset + (to - range.from) });
  }
  return spans;
}

function itemsOfFeature(
  feature: Feature,
  ranges: readonly WindowRange[],
  start: number,
  size: number,
  closure: boolean,
): readonly JunctionWindowItem[] {
  const items: JunctionWindowItem[] = [];
  for (const segment of feature.location.segments) {
    // Reason: one segment can meet both sides of a closure window, and each
    // visible piece is retained with the source's identity; dropping the later
    // pieces would hide half of the annotation that meets the window.
    for (const placed of windowOffsetsAll(segment, ranges, start, size, closure)) {
      items.push({
        kind: "feature",
        name: feature.name,
        sourceId: feature.id,
        start: placed.start,
        end: placed.end,
        strand: feature.strand === "reverse" ? "-" : "+",
        productStart: segment.start,
        productEnd: segment.end,
      });
    }
  }
  return items;
}

function itemsOfPrimer(
  primer: Primer,
  ranges: readonly WindowRange[],
  start: number,
  size: number,
  closure: boolean,
): readonly JunctionWindowItem[] {
  const binding = primerBinding(primer);
  if (binding === null) return [];
  // As for features, every window piece the binding meets is retained, each
  // keeping the primer's exact identity.
  return windowOffsetsAll(binding, ranges, start, size, closure).map((placed) => ({
    kind: "primer" as const,
    name: primer.name,
    sourceId: primer.id,
    start: placed.start,
    end: placed.end,
    strand: binding.strand,
    productStart: binding.start,
    productEnd: binding.end,
  }));
}

/** The primer's product binding from its core metadata, when it published one. */
export function primerBinding(
  primer: Primer,
): { readonly start: number; readonly end: number; readonly strand: "+" | "-" } | null {
  const binding = primer.metadata["binding"];
  if (typeof binding !== "object" || binding === null || Array.isArray(binding)) return null;
  const record = binding as {
    readonly start?: unknown;
    readonly end?: unknown;
    readonly strand?: unknown;
  };
  if (typeof record.start !== "number" || typeof record.end !== "number") return null;
  return {
    start: record.start,
    end: record.end,
    strand: record.strand === "reverse" ? "-" : "+",
  };
}

/**
 * A window display feature; the source document's name/type/colour are kept.
 * The source is found by its exact id, never by display name, so two
 * annotations sharing a name keep their own provenance.
 */
function featureOfItem(
  item: JunctionWindowItem,
  index: number,
  source: MoleculeDocument,
): readonly Feature[] {
  const original = source.features.find((feature) => feature.id === item.sourceId);
  if (original === undefined) return [];
  return [
    {
      ...original,
      id: `junction-window:feature:${String(index)}`,
      location: { kind: "single", segments: [{ start: item.start, end: item.end }] },
      strand: item.strand === "-" ? "reverse" : "forward",
    },
  ];
}

/**
 * A window display primer; only its footprint is placed. The source is found
 * by its exact id, never by display name.
 */
function primerOfItem(
  item: JunctionWindowItem,
  index: number,
  source: MoleculeDocument,
): readonly Primer[] {
  const original = source.primers.find((primer) => primer.id === item.sourceId);
  if (original === undefined) return [];
  return [
    {
      ...original,
      id: `junction-window:primer:${String(index)}`,
      // Reason: only the displayed binding is replaced by the window footprint;
      // the source primer's other metadata is preserved, not dropped.
      metadata: {
        ...original.metadata,
        binding: {
          start: item.start,
          end: item.end,
          strand: item.strand === "-" ? "reverse" : "forward",
        },
      },
    },
  ];
}
