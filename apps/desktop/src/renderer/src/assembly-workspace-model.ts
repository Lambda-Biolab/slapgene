/**
 * Selection and inspection model behind `AssemblyWorkspace`.
 *
 * The wizard's DNA surface is a pinned OVE `SimpleCircularOrLinearView` whose
 * gestures speak OVE's own dialect: a selection layer is a **0-based inclusive**
 * `{start, end}` pair and a caret is an insertion position. Every dialog
 * coordinate is core's **0-based half-open** `Span`. This module is the one
 * place that conversion happens, so neither the component nor the dialog does
 * its own arithmetic and a wrapped (origin-spanning) OVE selection is refused
 * by name instead of being flattened into a guessed range.
 *
 * It also derives the Product tab's junction schematic. `resolvedGibsonJunctions`
 * is the builder: it consumes the science's own junction facts (the actual
 * terminal match between two prepared parts, its side intervals, shared
 * sequence, closure flag and product placement) and produces the frozen
 * `ResolvedJunction` shape. It never reads a planned part length or a designed
 * primer tail, so a 40 bp tail cannot stand in for an 80 bp shared homology.
 * It does not search the product string for an overlap and does not re-derive
 * a junction the science did not report.
 *
 * No React, no OVE import: the conversions are unit-tested headlessly.
 */
import type { OveSequenceData } from "@slapgene/ove-adapter";
import type { Span } from "@slapgene/core";
import {
  PRIMER_TM_NA_MILLIMOLAR,
  PRIMER_TM_OLIGO_NANOMOLAR,
  runMeltingTemperature,
  type GibsonAssemblyJunction,
  type GibsonAssemblyJunctionSide,
} from "@slapgene/science";

import type {
  JunctionCaution,
  JunctionEvidenceProjection,
  JunctionOverlapTm,
  JunctionSideMatch,
  JunctionTerminalSide,
  ResolvedJunction,
} from "./assembly-contracts";

/** The four panes the workspace tab strip exposes. */
export type WorkspaceView = "map" | "sequence" | "enzymes" | "primers";

/** One clickable row in the workspace's Enzymes or Primers list. */
export interface WorkspaceRow {
  /** Stable row key: the science site key or the projection's annotation id. */
  readonly key: string;
  readonly label: string;
  /** 0-based half-open span the row selects. */
  readonly span: { readonly start: number; readonly end: number };
  /** Secondary text, e.g. `cut 64` or `reverse`. */
  readonly detail: string;
}

/** A named refusal from an OVE gesture that cannot become a core span. */
export type WorkspaceSelectionRefusal = {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
};

export type WorkspaceSelectionOutcome =
  | { readonly ok: true; readonly span: Span | null }
  | WorkspaceSelectionRefusal;

export const WORKSPACE_SELECTION_WRAPS_ORIGIN = "assembly.workspace.selection-wraps-origin";
export const WORKSPACE_SELECTION_INVALID_CARET = "assembly.workspace.invalid-caret";
export const WORKSPACE_SELECTION_EMPTY_DOCUMENT = "assembly.workspace.empty-document";

function refusal(code: string, message: string): WorkspaceSelectionRefusal {
  return { ok: false, code, message };
}

/**
 * OVE gesture -> core span.
 *
 * - A caret (`caretPosition >= 0`) wins over a selection layer, exactly as the
 *   fork's own `updateSelectionOrCaret` clears one when the other is set. A
 *   linear molecule accepts `0..length` (an insertion point may sit after the
 *   last base); a circular one wraps `length` to `0` because the origin is the
 *   same insertion point.
 * - A selection layer is inclusive, so `[start, end]` becomes `[start, end+1)`.
 *   `end < start` means the gesture crossed the origin. Core's `Span` cannot
 *   express that shape, and splitting it would silently turn one selection into
 *   two regions, so the outcome is a named refusal.
 * - `start: -1` is the fork's "no selection" sentinel and becomes `null`.
 */
export function selectionFromOve(
  input: {
    readonly selectionLayer?: { readonly start: number; readonly end: number } | null;
    readonly caretPosition?: number | null;
  },
  length: number,
  topology: "linear" | "circular",
): WorkspaceSelectionOutcome {
  if (length <= 0) {
    return refusal(
      WORKSPACE_SELECTION_EMPTY_DOCUMENT,
      "The document has no residues, so a map gesture cannot select a base",
    );
  }
  const caret = input.caretPosition ?? -1;
  if (caret >= 0) return caretSelection(caret, length, topology);
  return layerSelection(input.selectionLayer ?? null, length);
}

/** The caret branch: a wrapped position on a circle, a bounded one on a line. */
function caretSelection(
  caret: number,
  length: number,
  topology: "linear" | "circular",
): WorkspaceSelectionOutcome {
  if (!Number.isSafeInteger(caret)) {
    return refusal(
      WORKSPACE_SELECTION_INVALID_CARET,
      `The caret position ${String(caret)} is not a whole number`,
    );
  }
  if (topology === "circular") {
    const position = caret % length;
    return { ok: true, span: { kind: "caret", start: position, end: position } };
  }
  if (caret > length) {
    return refusal(
      WORKSPACE_SELECTION_INVALID_CARET,
      `The caret position ${String(caret)} is past the ${String(length)} bases of this molecule`,
    );
  }
  return { ok: true, span: { kind: "caret", start: caret, end: caret } };
}

/** The selection-layer branch, including the fork's inclusive-to-half-open shift. */
function layerSelection(
  layer: { readonly start: number; readonly end: number } | null,
  length: number,
): WorkspaceSelectionOutcome {
  if (layer === null || layer.start < 0 || layer.end < 0) {
    return { ok: true, span: null };
  }
  if (!Number.isSafeInteger(layer.start) || !Number.isSafeInteger(layer.end)) {
    return refusal(
      "assembly.workspace.invalid-selection",
      `The selection ${String(layer.start)}–${String(layer.end)} is not a pair of whole numbers`,
    );
  }
  if (layer.end < layer.start) {
    return refusal(
      WORKSPACE_SELECTION_WRAPS_ORIGIN,
      `The selection crosses the origin (${String(layer.start)}–${String(layer.end)}); select a region that does not wrap so it can be used as one span`,
    );
  }
  const start = Math.min(layer.start, length - 1);
  const end = Math.min(layer.end + 1, length);
  if (end <= start) return { ok: true, span: null };
  return { ok: true, span: { kind: "range", start, end } };
}

/** `residues 61–66` (1-based, as the guide labels a selection) or `insertion point 64`. */
export function describeWorkspaceSelection(span: Span | null): string {
  if (span === null) return "no selection";
  if (span.kind === "caret") {
    return `insertion point ${String(span.start + 1)}`;
  }
  return `residues ${String(span.start + 1)}–${String(span.end)}`;
}

/**
 * The projected document's features and primers as clickable rows. Coordinates
 * come from the adapter projection (already inclusive), so the conversion is
 * the same one every gesture uses and the dialog selects the span the map
 * draws.
 */
export function workspaceRows(sequenceData: OveSequenceData | null): {
  readonly enzymes: readonly WorkspaceRow[];
  readonly primers: readonly WorkspaceRow[];
} {
  if (sequenceData === null) return { enzymes: [], primers: [] };
  const primers = sequenceData.primers.map((primer) => ({
    key: primer.id,
    label: primer.name,
    span: { start: primer.start, end: primer.end + 1 },
    detail: `${primer.strand === 1 ? "forward" : "reverse"} · ${String(primer.bases.length)} bp`,
  }));
  return { enzymes: [], primers };
}

/** One enzyme-site row built from the science's site search. */
export function siteRow(input: {
  readonly key: string;
  readonly label: string;
  readonly siteStart: number;
  readonly cut: number;
  readonly strand: 1 | -1;
}): WorkspaceRow {
  return {
    key: input.key,
    label: input.label,
    // A one-base marker at the recognition start: the science reports the
    // recognition start and the nick, not the recognition length, so the row
    // highlights where the site begins instead of guessing its extent.
    span: { start: input.siteStart, end: input.siteStart + 1 },
    detail: `cut ${String(input.cut + 1)} · ${input.strand === 1 ? "forward" : "reverse"}`,
  };
}

/** One fusion point of the planned product. */
export interface GibsonProductJunction {
  readonly id: string;
  /** Index of the boundary in the product order. */
  readonly index: number;
  /**
   * 0-based product position of the boundary between the two sources, or null
   * when the science did not place the junction inside the product.
   */
  readonly position: number | null;
  /** `+200` (circular) or `at 201` (linear); empty when the position is unknown. */
  readonly positionLabel: string;
  readonly overlapLength: number | null;
  readonly tmCelsius: number | null;
  readonly overlap: string;
  readonly leftLabel: string;
  readonly rightLabel: string;
  /**
   * Half-open product windows to highlight: one for an internal boundary, two
   * for a circular product's origin closure (the end and the start).
   */
  readonly windows: readonly { readonly start: number; readonly end: number }[];
  /** The window's residues, with the boundary marked by `|`. */
  readonly sequence: string;
  /**
   * The candidate-scoped junction-evidence projection (CU06), attached only
   * when the derivation was requested with a candidate key: the science's
   * authoritative closure, placement and occurrence identity for this join.
   * Absent when the caller asked for views alone.
   */
  readonly evidence?: JunctionEvidenceProjection;
}

/** Half the inspection window shown on each side of a junction by default. */
const JUNCTION_WINDOW_HALF = 30;

/** The fusion point's caption: circular offsets are relative, linear ones are 1-based. */
function positionLabelFor(position: number | null, circular: boolean): string {
  if (position === null) return "";
  return circular ? `+${String(position)}` : `at ${String(position + 1)}`;
}

function joinWindows(
  residues: string,
  windows: readonly { readonly start: number; readonly end: number }[],
  closure: boolean,
  position: number | null,
): string {
  const [first, second] = windows;
  if (first === undefined) return "";
  const head = residues.slice(first.start, first.end);
  if (second !== undefined) {
    // Reason: the origin closure's two windows are shown end-then-start, so the
    // boundary between them is the product's origin and the `|` marks it the
    // same way an internal boundary's marker does.
    return `${head}|${residues.slice(second.start, second.end)}`;
  }
  if (closure || position === null) return head;
  const offset = position - first.start;
  if (offset <= 0 || offset >= head.length) return head;
  return `${head.slice(0, offset)}|${head.slice(offset)}`;
}

/* ------------------------------------------------------------------------- *
 * Science-authoritative junctions
 * ------------------------------------------------------------------------- */

/**
 * The Tm model a junction's `overlapTm` is tagged with. It is the science
 * package's own nearest-neighbour calculation (SantaLucia & Hicks 2004
 * DNA_NN4 stacking, Biopython method-5 salt correction) at the primer
 * conditions, so a junction Tm and a primer Tm come from one model instead of
 * two.
 */
export const JUNCTION_OVERLAP_TM_MODEL =
  "SantaLucia & Hicks (2004) DNA_NN4 nearest-neighbour at 50 mM Na+ and 250 nM oligo";

/** One ordered part, named for the junction captions. */
export interface GibsonJunctionPart {
  /** 0-based request fragment index, the same index the science reports. */
  readonly fragment: number;
  readonly name: string;
  /** The composed strand, so the caption keeps the shipped `(forward)` suffix. */
  readonly orientation?: "+" | "-";
  /**
   * Stable occurrence identity of this part. Supplied by the caller from the
   * wizard's row key so the same source used twice stays distinct; when absent
   * the science's request index is used, which is stable for one request.
   */
  readonly occurrenceId?: string;
}

/**
 * A `ResolvedJunction` plus the product windows the Product tab highlights.
 *
 * The frozen contract carries one `product` interval plus `wraps`. The display
 * shows the shared sequence with context on both sides and, for a circular
 * closing join, the product's end as the upstream flank, so the fusion point at
 * the origin is visible from both sides. `windows` is that display projection
 * and is not a second derivation: it is the junction's own `homology` extent
 * grown by `JUNCTION_WINDOW_HALF` and clamped to the product.
 */
export interface ResolvedProductJunction extends ResolvedJunction {
  readonly windows: readonly { readonly start: number; readonly end: number }[];
}

/**
 * The selected product's junctions from the science's own facts.
 *
 * This is the junction model the defect was about: the shared sequence, its
 * length, both side intervals and the closure flag come from the science, which
 * matched the prepared parts' terminals. `parts` only supplies captions and
 * occurrence identity; planned lengths and designed tails are not inputs, so a
 * 40 bp tail cannot be reported as the match. `junctions` is `undefined` or
 * empty when the science published none, and the result is then empty rather
 * than a tail-derived fallback.
 */
export function resolvedGibsonJunctions(input: {
  readonly product: { readonly residues: string; readonly circular: boolean } | null;
  readonly parts: readonly GibsonJunctionPart[];
  readonly junctions: readonly GibsonAssemblyJunction[] | undefined;
}): readonly ResolvedProductJunction[] {
  const junctions = input.junctions ?? [];
  if (junctions.length === 0) return [];
  const productLength = input.product?.residues.length ?? null;
  return junctions.map((junction, index) => {
    const left = junctionSideMatch(input.parts, junction.left);
    const right = junctionSideMatch(input.parts, junction.right);
    const placeable = placementIsInside(junction, productLength);
    const cautions: JunctionCaution[] = cautionsFor(junction, left, right, placeable);
    return {
      index,
      left,
      right,
      leftName: junctionPartName(input.parts, junction.left.fragment),
      rightName: junctionPartName(input.parts, junction.right.fragment),
      closure: junction.closure,
      homology: { sequence: junction.sequence, length: junction.length },
      overlapTm: overlapTmFor(junction.sequence),
      product: placeable ? primaryPlacement(junction) : null,
      cautions,
      windows: placeable && productLength !== null ? displayWindows(junction, productLength) : [],
    };
  });
}

/**
 * The fusion boundary coordinate under the existing Product-tab presentation
 * convention: the circular closing join sits at the product origin, an internal
 * join sits at the end of the retained shared run, and an unplaced junction has
 * no coordinate. This is a presentation convention shared by the Product-tab
 * readout and the junction-evidence facade, not a scientific derivation; the
 * shared interval itself is carried separately by the homology evidence.
 */
function fusionBoundaryPosition(
  product: { readonly end: number } | null,
  closure: boolean,
): number | null {
  if (product === null) return null;
  return closure ? 0 : product.end;
}

/**
 * Project one science junction onto the Product tab's readout.
 *
 * The overlap length and sequence are the science's shared terminal match, not
 * a designed tail; `windows` is the junction's own display projection. This is
 * a pure view mapping for the existing panel, not a second derivation.
 */
export function junctionView(
  junction: ResolvedProductJunction,
  product: { readonly residues: string; readonly circular: boolean } | null,
): GibsonProductJunction {
  // Reason: the existing readout places a boundary after the left part's kept
  // run, which is the end of the actual shared homology. The closing join is
  // the product origin. Using the start would shift every internal label by the
  // homology length and break the shipped junction positions.
  const position = fusionBoundaryPosition(junction.product, junction.closure);
  const circular = product?.circular ?? true;
  const windows = junction.windows;
  return {
    id: `junction-${String(junction.index)}`,
    index: junction.index,
    position,
    positionLabel: positionLabelFor(position, circular),
    overlapLength: junction.homology.length,
    tmCelsius: junction.overlapTm.kind === "unavailable" ? null : junction.overlapTm.celsius,
    overlap: junction.homology.sequence,
    leftLabel: junction.leftName,
    rightLabel: junction.rightName,
    windows,
    sequence:
      product === null || windows.length === 0
        ? ""
        : joinWindows(product.residues, windows, junction.closure, position),
  };
}

/**
 * Project already-resolved Gibson junctions onto the method-independent
 * junction-evidence facade (CU06).
 *
 * This computes nothing. The shared homology's sequence, length and real shared
 * interval (including its `wraps`) are carried by identity from the science's
 * own resolved facts, as are the tagged overlap Tm and the two oriented prepared
 * spans, so a 40 bp tail still cannot stand in for an 80 bp match and the Tm is
 * never recomputed. The fusion boundary is the separate coordinate the Product
 * tab already uses. A junction the science did not place carries a null
 * fusion boundary and a null shared interval (unplaced), never a guessed
 * coordinate, and that is distinct from a boundary at the origin. The status is
 * `resolved` because each junction is the science's authoritative terminal
 * match, so `compatible` is true from that verdict and both oriented terminal
 * sides carry the shared match sequence.
 */
export function projectGibsonJunctionEvidence(input: {
  readonly candidateKey: string;
  readonly junctions: readonly ResolvedJunction[];
}): readonly JunctionEvidenceProjection[] {
  return input.junctions.map((junction) => ({
    candidateKey: input.candidateKey,
    junctionKey: `junction-${String(junction.index)}`,
    status: "resolved",
    fusionBoundary: fusionBoundaryPosition(junction.product, junction.closure),
    closure: junction.closure,
    wraps: junction.product?.wraps ?? null,
    evidence: {
      kind: "homology",
      sequence: junction.homology.sequence,
      length: junction.homology.length,
      interval: junction.product,
    },
    overlapTm: junction.overlapTm,
    sides: [junction.left, junction.right],
    terminalSides: [
      homologyTerminalSide(junction.left, junction, "left", junction.leftName),
      homologyTerminalSide(junction.right, junction, "right", junction.rightName),
    ],
    compatible: true,
  }));
}

/**
 * One homology terminal side from the science's prepared side and shared match.
 * The left junction side is a suffix of its prepared part (that part's right
 * end) and the right side is a prefix (its left end). The sequence is the
 * science's shared match on both sides, never a primer tail; no physical end
 * chemistry is attributed to a homology join.
 */
function homologyTerminalSide(
  side: JunctionSideMatch,
  junction: ResolvedJunction,
  junctionSide: "left" | "right",
  partName: string,
): JunctionTerminalSide {
  return {
    occurrenceId: side.occurrenceId,
    partName,
    junctionSide,
    partEnd: junctionSide === "left" ? "right" : "left",
    orientation: side.orientation ?? null,
    sequence: junction.homology.sequence,
    physicalEnd: null,
    preparedStart: side.preparedStart,
    preparedEnd: side.preparedEnd,
    wraps: side.wraps,
  };
}

/**
 * One side as the frozen `JunctionSideMatch`: the interval on the oriented
 * prepared strand, already 0-based half-open, and the science side's
 * orientation. `end <= start` is the science's origin-wrap convention, carried
 * through unchanged.
 */
function junctionSideMatch(
  parts: readonly GibsonJunctionPart[],
  side: GibsonAssemblyJunctionSide,
): JunctionSideMatch {
  return {
    occurrenceId: occurrenceIdFor(parts, side.fragment),
    preparedStart: side.start,
    preparedEnd: side.end,
    wraps: side.end <= side.start,
    orientation: side.orientation === 1 ? "+" : "-",
  };
}

function occurrenceIdFor(parts: readonly GibsonJunctionPart[], fragment: number): string {
  return (
    parts.find((part) => part.fragment === fragment)?.occurrenceId ?? `fragment-${String(fragment)}`
  );
}

function junctionPartName(parts: readonly GibsonJunctionPart[], fragment: number): string {
  const part = parts.find((entry) => entry.fragment === fragment);
  if (part === undefined) return `Fragment ${String(fragment + 1)}`;
  if (part.orientation === undefined) return part.name;
  return `${part.name} (${part.orientation === "+" ? "forward" : "reverse complement"})`;
}

/**
 * The homology Tm. The science Tm refuses an oligo shorter than two bases or
 * outside A/C/G/T; that is reported as `unavailable` with the model's own
 * reason instead of a bare number.
 */
function overlapTmFor(sequence: string): JunctionOverlapTm {
  if (sequence.length < 2 || !/^[ACGT]+$/.test(sequence)) {
    return {
      kind: "unavailable",
      reason: `the nearest-neighbour model needs at least two A/C/G/T bases, received ${String(
        sequence.length,
      )}`,
    };
  }
  try {
    const { celsius } = runMeltingTemperature(
      {
        naMillimolar: PRIMER_TM_NA_MILLIMOLAR,
        oligoNanomolar: PRIMER_TM_OLIGO_NANOMOLAR,
      },
      [
        {
          kind: "sequence",
          molecule: "dna",
          topology: "linear",
          strandedness: "single",
          residues: sequence,
        },
      ],
    );
    return { kind: "model", celsius, model: JUNCTION_OVERLAP_TM_MODEL };
  } catch (error) {
    return {
      kind: "unavailable",
      reason:
        error instanceof Error ? error.message : "the nearest-neighbour model refused the sequence",
    };
  }
}

/** True when every science placement window fits the product string. */
function placementIsInside(
  junction: GibsonAssemblyJunction,
  productLength: number | null,
): boolean {
  if (productLength === null) return false;
  if (junction.productWindows.length === 0) return false;
  return junction.productWindows.every(
    (window) =>
      Number.isSafeInteger(window.start) &&
      Number.isSafeInteger(window.end) &&
      window.start >= 0 &&
      window.end <= productLength &&
      window.start <= window.end,
  );
}

/**
 * The frozen `product` placement: the retained copy of the shared sequence.
 *
 * An internal join keeps the left part's suffix, so its window ends at that
 * part's retained run. The circular closing join is trimmed from the end of the
 * concatenation, so the retained copy is the first part's prefix and its window
 * is the product's start; the fusion point itself is the product origin, which
 * `closure` already says. `wraps` is true only if the science reports more than
 * one retained window, which the current blunt terminal match never does: the
 * closing join's tail flank is display context, not a second copy.
 */
function primaryPlacement(junction: GibsonAssemblyJunction): ResolvedJunction["product"] {
  const first = junction.productWindows[0];
  if (first === undefined) return null;
  return {
    start: first.start,
    end: first.end,
    wraps: junction.productWindows.length > 1,
  };
}

/**
 * The display windows: the shared sequence plus `JUNCTION_WINDOW_HALF` of
 * context on each side, so the whole homology is visible instead of a fixed
 * window that could cut an 80 bp overlap to 60.
 *
 * A circular closing join gets two windows: the product's end (the last part's
 * upstream flank) and the product's start (the shared bases and what follows),
 * so the fusion point at the origin is visible from both sides.
 */
function displayWindows(
  junction: GibsonAssemblyJunction,
  productLength: number,
): readonly { readonly start: number; readonly end: number }[] {
  const [first, second] = junction.productWindows;
  if (first === undefined) return [];
  if (second !== undefined) {
    return [
      { start: first.start, end: Math.min(productLength, first.end) },
      { start: 0, end: Math.min(productLength, second.end + JUNCTION_WINDOW_HALF) },
    ];
  }
  if (junction.closure) {
    return [
      {
        start: Math.max(0, productLength - JUNCTION_WINDOW_HALF),
        end: productLength,
      },
      {
        start: 0,
        end: Math.min(productLength, first.end + JUNCTION_WINDOW_HALF),
      },
    ];
  }
  return [
    {
      start: Math.max(0, first.start - JUNCTION_WINDOW_HALF),
      end: Math.min(productLength, first.end + JUNCTION_WINDOW_HALF),
    },
  ];
}

function cautionsFor(
  junction: GibsonAssemblyJunction,
  left: JunctionSideMatch,
  right: JunctionSideMatch,
  placeable: boolean,
): JunctionCaution[] {
  const cautions: JunctionCaution[] = [];
  const expected = junction.length;
  if (sideMismatch(left, expected) || sideMismatch(right, expected)) {
    cautions.push({
      code: "assembly.junction.length-mismatch",
      message: `The shared sequence is ${String(
        expected,
      )} bp but a side interval is ${String(primaryLength(left))}/${String(
        primaryLength(right),
      )} bp; the junction is reported as published and not re-derived`,
    });
  }
  if (junction.sequence.length !== expected) {
    cautions.push({
      code: "assembly.junction.sequence-length-mismatch",
      message: `The junction length ${String(
        expected,
      )} does not match its ${String(junction.sequence.length)}-base shared sequence`,
    });
  }
  if (!placeable) {
    cautions.push({
      code: "assembly.junction.unplaceable",
      message:
        "The science did not place this junction inside the selected product, so no product window is shown instead of a guessed coordinate",
    });
  }
  return cautions;
}

/** A non-wrapping side interval's length; a wrapping one needs the part length. */
function primaryLength(side: JunctionSideMatch): number {
  return side.preparedEnd - side.preparedStart;
}

/** A wrapping side interval is checked against the homology by its caller only. */
function sideMismatch(side: JunctionSideMatch, expected: number): boolean {
  return !side.wraps && primaryLength(side) !== expected;
}
