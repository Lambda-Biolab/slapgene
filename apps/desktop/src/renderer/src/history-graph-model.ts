/**
 * Pure layout model for the graphical History view.
 *
 * The table renders `HistoryGraph.events` in array order, which is neither
 * root-first nor a chain. The graph needs the opposite: one root-first node
 * list, the ancestry of the current event as the drawn chain, and the snapshot
 * documents each node can actually show. A transform-only output has no
 * document to project, so the node is reported as unresolvable with a named
 * reason instead of borrowing a neighbouring snapshot.
 *
 * This module owns no numbering. The text History view (when present) is the
 * single source for event ordinals; the graph shows the recorded revision,
 * label and author only.
 */
import {
  mutationOperationSchema,
  rangeSpan,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type JsonValue,
  type MoleculeDocument,
  type MutationOperation,
  type Span,
} from "@slapgene/core";

/** Named refusal for a node whose output is a transform, not a snapshot. */
export const HISTORY_TRANSFORM_UNRESOLVED = "history.transform-unresolved";
/** Named refusal for a node whose recorded output snapshot is unavailable. */
export const HISTORY_SNAPSHOT_UNAVAILABLE = "history.snapshot-unavailable";
/** Named refusal for a non-current multi-output event with no explicit output selection. */
export const HISTORY_OUTPUT_SELECTION_REQUIRED = "history.output-selection-required";
/** Named unavailability for an event that records no typed core operation. */
export const HISTORY_COLORS_UNAVAILABLE = "history.colors-unavailable";

/**
 * Stable callback requests for ancestor recovery and event-time primer
 * inspection. They carry the recorded event and, when one is selected or
 * authoritative, its exact output state id; no selection is inferred from
 * output order or document identity.
 */
export interface HistoryAncestorOpenRequest {
  readonly eventId: string;
  /** Explicit output state for a multi-output event; the UI always carries it. */
  readonly stateId?: string;
}

export interface HistoryPrimerOpenRequest {
  readonly eventId: string;
  readonly primerId: string;
  /** Explicit output state for a multi-output event; the UI always carries it. */
  readonly stateId?: string;
}

/** A pan/zoom transform over the graphical History content canvas. */
export interface HistoryViewport {
  readonly zoom: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

export interface HistoryViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface HistoryContentRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const HISTORY_MIN_ZOOM = 0.25;
export const HISTORY_MAX_ZOOM = 2.5;
export const HISTORY_ZOOM_STEP = 1.25;
export const HISTORY_IDENTITY_VIEWPORT: HistoryViewport = Object.freeze({
  zoom: 1,
  offsetX: 0,
  offsetY: 0,
});

function clampViewportNumber(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.min(Math.max(value, minimum), maximum);
}

function fitZoomFor(
  content: HistoryViewportSize,
  viewport: HistoryViewportSize,
  padding: number,
): number {
  const contentWidth = Math.max(1, content.width);
  const contentHeight = Math.max(1, content.height);
  const usableWidth = Math.max(1, viewport.width - 2 * padding);
  const usableHeight = Math.max(1, viewport.height - 2 * padding);
  return Math.min(1, usableWidth / contentWidth, usableHeight / contentHeight);
}

/**
 * Smallest zoom allowed for one graph: the manual readability floor, or the
 * scale that fits the entire history when the graph is larger than that floor
 * allows. Fit Entire History must be able to show every recorded generation.
 */
export function historyMinZoom(
  content: HistoryViewportSize,
  viewport: HistoryViewportSize,
  padding = 8,
): number {
  const fit = fitZoomFor(content, viewport, padding);
  return Number.isFinite(fit) && fit > 0 ? Math.min(HISTORY_MIN_ZOOM, fit) : HISTORY_MIN_ZOOM;
}

/**
 * Fit content to the viewport without magnifying beyond 1x. Small trees that
 * already fit keep their readable natural fit; a tall or wide large graph
 * shrinks only when the user asks for Fit Entire History.
 */
export function fitHistoryViewport(
  content: HistoryViewportSize,
  viewport: HistoryViewportSize,
  padding = 8,
): HistoryViewport {
  const contentWidth = Math.max(1, content.width);
  const contentHeight = Math.max(1, content.height);
  const zoom = clampViewportNumber(
    fitZoomFor(content, viewport, padding),
    historyMinZoom(content, viewport, padding),
    HISTORY_MAX_ZOOM,
  );
  return clampHistoryViewport(
    {
      zoom,
      offsetX: (viewport.width - contentWidth * zoom) / 2,
      offsetY: (viewport.height - contentHeight * zoom) / 2,
    },
    content,
    viewport,
  );
}

/**
 * Initial large-graph viewport: readable 1x scale centred on the current
 * product, with the product row visible at the top when the tree is taller than
 * the pane.
 */
export function initialHistoryViewport(
  content: HistoryViewportSize,
  viewport: HistoryViewportSize,
  productCenterX?: number,
): HistoryViewport {
  const offsetX =
    productCenterX === undefined
      ? (viewport.width - content.width) / 2
      : viewport.width / 2 - productCenterX;
  const offsetY = content.height > viewport.height ? 0 : (viewport.height - content.height) / 2;
  return clampHistoryViewport({ zoom: 1, offsetX, offsetY }, content, viewport);
}

/** Keep panning bounded so some content is always reachable in the pane. */
export function clampHistoryViewport(
  viewport: HistoryViewport,
  content: HistoryViewportSize,
  pane: HistoryViewportSize,
): HistoryViewport {
  const zoom = clampViewportNumber(viewport.zoom, historyMinZoom(content, pane), HISTORY_MAX_ZOOM);
  const scaledWidth = Math.max(1, content.width) * zoom;
  const scaledHeight = Math.max(1, content.height) * zoom;
  const xRange = pane.width - scaledWidth;
  const yRange = pane.height - scaledHeight;
  return {
    zoom,
    offsetX: clampViewportNumber(viewport.offsetX, Math.min(0, xRange), Math.max(0, xRange)),
    offsetY: clampViewportNumber(viewport.offsetY, Math.min(0, yRange), Math.max(0, yRange)),
  };
}

/** Scale around a viewport anchor so the point under the cursor stays fixed. */
export function zoomHistoryViewport(
  current: HistoryViewport,
  factor: number,
  anchor: { readonly x: number; readonly y: number },
  content: HistoryViewportSize,
  pane: HistoryViewportSize,
): HistoryViewport {
  const zoom = clampViewportNumber(
    current.zoom * factor,
    historyMinZoom(content, pane),
    HISTORY_MAX_ZOOM,
  );
  const worldX = (anchor.x - current.offsetX) / current.zoom;
  const worldY = (anchor.y - current.offsetY) / current.zoom;
  return clampHistoryViewport(
    {
      zoom,
      offsetX: anchor.x - worldX * zoom,
      offsetY: anchor.y - worldY * zoom,
    },
    content,
    pane,
  );
}

/** Translate the viewport by a pointer or wheel delta, staying bounded. */
export function panHistoryViewport(
  current: HistoryViewport,
  deltaX: number,
  deltaY: number,
  content: HistoryViewportSize,
  pane: HistoryViewportSize,
): HistoryViewport {
  return clampHistoryViewport(
    {
      zoom: current.zoom,
      offsetX: current.offsetX + deltaX,
      offsetY: current.offsetY + deltaY,
    },
    content,
    pane,
  );
}

/**
 * Pan just enough to bring a focused/selected node box into view. Used by the
 * pannable large graph so keyboard traversal never leaves focus off-screen.
 */
export function revealHistoryNodeInViewport(
  current: HistoryViewport,
  node: HistoryContentRect,
  content: HistoryViewportSize,
  pane: HistoryViewportSize,
  margin = 16,
): HistoryViewport {
  const zoom = current.zoom;
  const left = node.left * zoom + current.offsetX;
  const right = (node.left + node.width) * zoom + current.offsetX;
  const top = node.top * zoom + current.offsetY;
  const bottom = (node.top + node.height) * zoom + current.offsetY;
  let offsetX = current.offsetX;
  let offsetY = current.offsetY;
  if (left < margin) offsetX += margin - left;
  else if (right > pane.width - margin) offsetX -= right - (pane.width - margin);
  if (top < margin) offsetY += margin - top;
  else if (bottom > pane.height - margin) offsetY -= bottom - (pane.height - margin);
  return clampHistoryViewport({ zoom, offsetX, offsetY }, content, pane);
}

/** True when the content exceeds the pane and needs the pan/zoom viewport. */
export function historyContentExceedsViewport(
  content: HistoryViewportSize,
  pane: HistoryViewportSize,
): boolean {
  return content.width > pane.width + 1 || content.height > pane.height + 1;
}

export function historyViewportsEqual(left: HistoryViewport, right: HistoryViewport): boolean {
  return (
    left.zoom === right.zoom && left.offsetX === right.offsetX && left.offsetY === right.offsetY
  );
}

/** Half-open spans on one side of an operation, in that document's coordinates. */
export interface HistoryHighlightSides {
  /** Region the operation removed, or the extent an in-place change covered. */
  readonly replaced: readonly Span[];
  /** New residues the operation introduced. */
  readonly inserted: readonly Span[];
}

/**
 * History Colors for one event.
 *
 * `product` is in the event's output coordinates; `ancestor` is in its parent's
 * coordinates. A side that records no region stays an empty list rather than a
 * guessed span.
 */
export interface HistoryHighlightSpans {
  readonly product: HistoryHighlightSides;
  readonly ancestor: HistoryHighlightSides;
}

export interface HistoryHighlightExtraction {
  /** Null when the event records no typed core operation. */
  readonly spans: HistoryHighlightSpans | null;
  /** Readable sentence when `spans` is null; null otherwise. */
  readonly note: string | null;
}

export interface HistoryGraphNode {
  readonly event: HistoryEvent;
  /** 0 for a root, parent depth + 1 otherwise. */
  readonly depth: number;
  /** Visual row: 0 is the current product, larger values are older ancestors. */
  readonly row: number;
  /** Deterministic horizontal slot; 0 is the product column, siblings differ by >= 1. */
  readonly column: number;
  readonly parentIds: readonly string[];
  /** `documentId \u0000 revision` of this node's output state. */
  readonly stateKey: string | null;
  /**
   * Snapshot inputs this node introduces beyond its parents' output states. A
   * linear edit's input is its parent's snapshot and a multi-parent product's
   * inputs are already drawn as parent event maps, so those are excluded;
   * fragment inputs from elsewhere are kept.
   */
  readonly inputSnapshots: readonly MoleculeDocument[];
  /** The parent's recorded output, i.e. this event's ancestor state. */
  readonly ancestorSnapshot: MoleculeDocument | null;
  /** The chain parent whose map carries the ancestor-side highlight. */
  readonly ancestorEventId: string | null;
  /** The snapshot this node produced, or null when its output is a transform. */
  readonly outputSnapshot: MoleculeDocument | null;
  readonly resolvable: boolean;
  /** Named code when `resolvable` is false; null otherwise. */
  readonly unresolvedReason: string | null;
  /** Recorded unavailability reason when the output snapshot is unavailable. */
  readonly outputSnapshotReason: string | null;
  /** Spans this event's typed operation replaced and inserted; null when untyped. */
  readonly highlight: HistoryHighlightSpans | null;
  /** Readable sentence when `highlight` is null; null otherwise. */
  readonly highlightNote: string | null;
  /** `INSERT FRAGMENTS`, `PCR`, `CHANGE METHYLATION` and friends. */
  readonly operationLabel: string;
  /** Compact, ordered parameter facts for the operation label. */
  readonly parameterSummary: readonly string[];
}

/** One recorded parent → child edge, including the parent's input order. */
interface HistoryGraphEdge {
  readonly parentId: string;
  readonly childId: string;
  /** Position of the parent in the child's recorded `parents` array. */
  readonly inputIndex: number;
}

export interface HistoryGraphModel {
  /** Root-first, deterministic order over every event. */
  readonly nodes: readonly HistoryGraphNode[];
  /** Event ids from the root to `currentEventId` (parents-first). */
  readonly chain: readonly string[];
  readonly currentNodeId: string;
  readonly rootIds: readonly string[];
  /** True when every event has exactly one known root (the frozen contract). */
  readonly singleRoot: boolean;
  /** Every recorded parent→child edge over all inputs, not only first parents. */
  readonly edges: readonly HistoryGraphEdge[];
  readonly maxRow: number;
  readonly minColumn: number;
  readonly maxColumn: number;
}

function statesById(history: HistoryGraph): ReadonlyMap<string, HistoryState> {
  return new Map(history.states.map((state) => [state.stateId, state] as const));
}

function stateKey(state: HistoryState): string {
  return `${state.documentId}\u0000${String(state.revision)}`;
}

function snapshotStateDocument(state: HistoryState | undefined): MoleculeDocument | null {
  return state !== undefined && state.kind === "snapshot" && state.availability === "available"
    ? state.document
    : null;
}

/**
 * The exact output state for an event under the explicit selection rule.
 *
 * The current event resolves only through `currentStateId`; a single-output
 * event has no ambiguity; a non-current multi-output event resolves only from
 * an explicitly selected member of its output list. Output array order, names,
 * content equality and revisions never select a state.
 */
export function historyOutputStateIdFor(
  history: HistoryGraph,
  event: HistoryEvent,
  selectedStateId?: string | null,
): string | null {
  if (
    event.id === history.currentEventId &&
    event.outputStateIds.includes(history.currentStateId)
  ) {
    return history.currentStateId;
  }
  if (event.outputStateIds.length === 1) return event.outputStateIds[0] ?? null;
  return selectedStateId !== undefined &&
    selectedStateId !== null &&
    event.outputStateIds.includes(selectedStateId)
    ? selectedStateId
    : null;
}

function snapshotForOutputState(
  stateId: string | null,
  states: ReadonlyMap<string, HistoryState>,
): MoleculeDocument | null {
  return stateId === null ? null : snapshotStateDocument(states.get(stateId));
}

function unavailableSnapshotForOutputState(
  stateId: string | null,
  states: ReadonlyMap<string, HistoryState>,
):
  | Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "unavailable" }>
  | undefined {
  if (stateId === null) return undefined;
  const state = states.get(stateId);
  return state !== undefined && state.kind === "snapshot" && state.availability === "unavailable"
    ? state
    : undefined;
}

function outputStateKey(
  stateId: string | null,
  states: ReadonlyMap<string, HistoryState>,
): string | null {
  if (stateId === null) return null;
  const state = states.get(stateId);
  return state === undefined ? null : stateKey(state);
}

function objectValue(value: JsonValue | undefined): { readonly [key: string]: JsonValue } | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as { readonly [key: string]: JsonValue })
    : null;
}

function stringValue(value: JsonValue | undefined): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * The cloning operation the event records. Canonical edits record the typed
 * operation in `execution`; historical metadata may also carry
 * `parameters.operation.kind`, and imported SnapGene nodes write
 * `parameters.snapgene.manipulation.action`. Anything else falls back to the
 * label so the badge never appears empty.
 */
export function historyOperationLabel(event: HistoryEvent): string {
  const execution = event.operation.execution;
  if (execution.kind === "mutation") return execution.operation.kind.toUpperCase();
  const parameters = event.operation.parameters;
  const operation = objectValue(parameters["operation"]);
  const kind = stringValue(operation?.["kind"]);
  if (kind !== null) return kind.toUpperCase();

  const snapgene = objectValue(parameters["snapgene"]);
  const manipulation = objectValue(snapgene?.["manipulation"]);
  const action = stringValue(manipulation?.["action"]);
  if (action !== null) return action.toUpperCase();

  return event.operation.label.toUpperCase();
}

/**
 * One slice of the evolving document mapped back to its parent.
 *
 * `ancestorStart` is null for residues an earlier edit added: they have no
 * parent position, so a later edit over them contributes nothing to the
 * ancestor map.
 */
interface AncestorPiece {
  readonly start: number;
  readonly end: number;
  readonly ancestorStart: number | null;
}

interface EditableHighlight {
  replacedProduct: Span[];
  insertedProduct: Span[];
  readonly replacedAncestor: Span[];
  /** The evolving document, in parent coordinates, at this point in the walk. */
  pieces: AncestorPiece[];
  /** Evolving residue count, or null while the parent length is unknown. */
  currentLength: number | null;
}

/** A span that crosses the molecule end: the head, then the wrapped tail. */
function wrappedAncestorSpans(
  pieces: readonly AncestorPiece[],
  start: number,
  end: number,
  length: number,
): Span[] {
  if (start >= length) return [];
  const head = ancestorSpans(pieces, start, length, null);
  const tailEnd = Math.min(end - length, length);
  const tail = tailEnd > 0 ? ancestorSpans(pieces, 0, tailEnd, null) : [];
  return [...head, ...tail];
}

/**
 * The parent-coordinate portions of one evolving-document span.
 *
 * Pieces are walked in document order, so adjacent parent pieces merge; pieces
 * separated by an earlier deletion stay separate rather than claiming the
 * removed ancestor region.
 */
function ancestorSpans(
  pieces: readonly AncestorPiece[],
  start: number,
  end: number,
  length: number | null,
): Span[] {
  if (length !== null && length > 0 && end > length) {
    return wrappedAncestorSpans(pieces, start, end, length);
  }
  const spans: Span[] = [];
  for (const piece of pieces) {
    if (piece.ancestorStart === null) continue;
    const overlapStart = Math.max(start, piece.start);
    const overlapEnd = Math.min(end, piece.end);
    if (overlapEnd <= overlapStart) continue;
    const ancestorStart = piece.ancestorStart + (overlapStart - piece.start);
    const ancestorEnd = piece.ancestorStart + (overlapEnd - piece.start);
    const previous = spans[spans.length - 1];
    if (previous !== undefined && previous.end === ancestorStart) {
      spans[spans.length - 1] = rangeSpan(previous.start, ancestorEnd);
    } else {
      spans.push(rangeSpan(ancestorStart, ancestorEnd));
    }
  }
  return spans;
}

/**
 * Move an earlier product-coordinate span through one later splice.
 *
 * A later edit replaces `[start, end)` with `inserted` residues (an insertion
 * when `start === end`), so an earlier span before it is unchanged, one after
 * it shifts, and one across it loses the spliced region and splits if material
 * survives on both sides. Ignoring this would leave a recorded span in an
 * intermediate coordinate space.
 */
function adjustedProductSpans(
  spans: readonly Span[],
  start: number,
  end: number,
  inserted: number,
): Span[] {
  if (spans.length === 0) return [];
  const delta = inserted - (end - start);
  const adjusted: Span[] = [];
  for (const span of spans) {
    if (span.end <= start) {
      adjusted.push(span);
      continue;
    }
    if (span.start >= end) {
      adjusted.push(rangeSpan(span.start + delta, span.end + delta));
      continue;
    }
    if (span.start < start) {
      adjusted.push(rangeSpan(span.start, start));
    }
    const rightStart = Math.max(span.start, end) + delta;
    const rightEnd = span.end + delta;
    if (rightEnd > rightStart) {
      adjusted.push(rangeSpan(rightStart, rightEnd));
    }
  }
  return adjusted;
}

/** Sort product spans into document order and merge touching or overlapping ones. */
function mergeAdjacentSpans(spans: readonly Span[]): readonly Span[] {
  const merged: Span[] = [];
  for (const span of [...spans].sort((left, right) => left.start - right.start)) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && span.start <= previous.end) {
      merged[merged.length - 1] = rangeSpan(previous.start, Math.max(previous.end, span.end));
    } else {
      merged.push(span);
    }
  }
  return merged;
}

/** Apply one splice to the evolving-document pieces. */
function spliceAncestorPieces(
  pieces: readonly AncestorPiece[],
  start: number,
  end: number,
  inserted: number,
): AncestorPiece[] {
  const delta = inserted - (end - start);
  const next: AncestorPiece[] = [];
  for (const piece of pieces) {
    if (piece.end <= start) {
      next.push(piece);
      continue;
    }
    if (piece.start >= end) {
      next.push({
        start: piece.start + delta,
        end: piece.end + delta,
        ancestorStart: piece.ancestorStart,
      });
      continue;
    }
    if (piece.start < start) {
      next.push({ start: piece.start, end: start, ancestorStart: piece.ancestorStart });
    }
    if (piece.end > end) {
      const consumed = end - piece.start;
      next.push({
        start: start + inserted,
        end: start + inserted + (piece.end - end),
        ancestorStart: piece.ancestorStart === null ? null : piece.ancestorStart + consumed,
      });
    }
  }
  if (inserted > 0) {
    next.push({ start, end: start + inserted, ancestorStart: null });
  }
  return next.sort((left, right) => left.start - right.start);
}

function collectInsert(
  operation: Extract<MutationOperation, { readonly kind: "insert" }>,
  collected: EditableHighlight,
): boolean {
  if (operation.at.kind !== "caret") return false;
  const length = operation.residues.length;
  const at = operation.at.start;
  if (length > 0) {
    collected.insertedProduct = adjustedProductSpans(collected.insertedProduct, at, at, length);
    collected.replacedProduct = adjustedProductSpans(collected.replacedProduct, at, at, length);
    collected.insertedProduct.push(rangeSpan(at, at + length));
    collected.pieces = spliceAncestorPieces(collected.pieces, at, at, length);
    if (collected.currentLength !== null) collected.currentLength += length;
  }
  return true;
}

function collectDelete(
  operation: Extract<MutationOperation, { readonly kind: "delete" }>,
  collected: EditableHighlight,
): boolean {
  if (operation.span.kind !== "range" || operation.span.end <= operation.span.start) {
    return false;
  }
  const { start, end } = operation.span;
  collected.replacedAncestor.push(
    ...ancestorSpans(collected.pieces, start, end, collected.currentLength),
  );
  // A deletion leaves no region in the product; the ancestor map carries it.
  collected.insertedProduct = adjustedProductSpans(collected.insertedProduct, start, end, 0);
  collected.replacedProduct = adjustedProductSpans(collected.replacedProduct, start, end, 0);
  collected.pieces = spliceAncestorPieces(collected.pieces, start, end, 0);
  if (collected.currentLength !== null) {
    collected.currentLength -= end - start;
  }
  return true;
}

function collectReplace(
  operation: Extract<MutationOperation, { readonly kind: "replace" }>,
  collected: EditableHighlight,
): boolean {
  if (operation.span.kind !== "range" || operation.span.end <= operation.span.start) {
    return false;
  }
  const { start, end } = operation.span;
  const inserted = operation.residues.length;
  collected.replacedAncestor.push(
    ...ancestorSpans(collected.pieces, start, end, collected.currentLength),
  );
  collected.insertedProduct = adjustedProductSpans(collected.insertedProduct, start, end, inserted);
  collected.replacedProduct = adjustedProductSpans(collected.replacedProduct, start, end, inserted);
  // The product position of the removal; an insertion drawn over it wins
  // where the replacement is longer than nothing. A replacement at the end
  // shrinks the product, so its removal extent stops at the last surviving
  // base instead of wrapping to the origin; an already out-of-bounds span
  // is a circular wrap and is left for the normaliser to split.
  const currentLength = collected.currentLength;
  const postLength = currentLength === null ? null : currentLength - (end - start) + inserted;
  const replacedEnd =
    currentLength !== null && end <= currentLength && postLength !== null
      ? Math.min(end, postLength)
      : end;
  if (replacedEnd > start) {
    collected.replacedProduct.push(rangeSpan(start, replacedEnd));
  }
  if (inserted > 0) {
    collected.insertedProduct.push(rangeSpan(start, start + inserted));
  }
  collected.pieces = spliceAncestorPieces(collected.pieces, start, end, inserted);
  if (collected.currentLength !== null) {
    collected.currentLength += inserted - (end - start);
  }
  return true;
}

function collectReverseComplement(
  operation: Extract<MutationOperation, { readonly kind: "reverse-complement" }>,
  collected: EditableHighlight,
): boolean {
  if (operation.target.kind === "whole") {
    // An in-place change across the whole molecule: every surviving parent
    // residue is part of the change.
    const length = collected.currentLength;
    if (length !== null && length > 0) {
      collected.replacedProduct.push(rangeSpan(0, length));
      collected.replacedAncestor.push(...ancestorSpans(collected.pieces, 0, length, length));
    }
    return true;
  }
  if (
    operation.target.span.kind !== "range" ||
    operation.target.span.end <= operation.target.span.start
  ) {
    return false;
  }
  const { start, end } = operation.target.span;
  collected.replacedAncestor.push(
    ...ancestorSpans(collected.pieces, start, end, collected.currentLength),
  );
  collected.replacedProduct.push(rangeSpan(start, end));
  return true;
}

/**
 * Walk an operation's edits, recording each replaced and inserted region.
 *
 * Compound edits run in order on the evolving document, so each edit's span is
 * in intermediate coordinates. `pieces` maps that evolving document back to the
 * parent at every step, which keeps an out-of-order compound (the shell deletes
 * multi-range selections high-coordinate first) in the parent's coordinates;
 * product spans are likewise moved through each later splice. A malformed
 * operation returns false so the caller can name the unavailability instead of
 * throwing or drawing a guessed region.
 */
function collectHighlight(operation: MutationOperation, collected: EditableHighlight): boolean {
  switch (operation.kind) {
    case "insert":
      return collectInsert(operation, collected);
    case "delete":
      return collectDelete(operation, collected);
    case "replace":
      return collectReplace(operation, collected);
    case "reverse-complement":
      return collectReverseComplement(operation, collected);
    case "compound": {
      for (const edit of operation.edits) {
        if (!collectHighlight(edit, collected)) return false;
      }
      return true;
    }
    default:
      // Feature, primer, translation, topology and methylation edits name no
      // residue region, so there is nothing to colour and nothing to guess.
      return true;
  }
}

/**
 * Normalise half-open spans to one document: split a circular wrap, clamp to
 * the molecule, and drop empty or out-of-bounds pieces.
 */
export function normalizeHighlightSpans(spans: readonly Span[], length: number): readonly Span[] {
  if (length <= 0) return [];
  const normalized: Span[] = [];
  for (const span of spans) {
    if (span.kind !== "range") continue;
    const start = Math.max(0, Math.min(Math.trunc(span.start), length));
    const end = Math.max(start, Math.trunc(span.end));
    if (end <= start || start >= length) continue;
    if (end > length) {
      normalized.push(rangeSpan(start, length));
      const tail = Math.min(end - length, length);
      if (tail > 0) normalized.push(rangeSpan(0, tail));
    } else {
      normalized.push(rangeSpan(start, end));
    }
  }
  return normalized;
}

/**
 * The regions one event's typed operation replaced and inserted.
 *
 * Core's schema is the only decoder: a stored `parameters.operation` that does
 * not parse as a mutation (an imported SnapGene node, an unrecognised action, a
 * malformed value) yields null and the readable unavailable note instead of a
 * string search over the label.
 */
export function historyOperationHighlight(
  event: HistoryEvent,
  lengths: { readonly product: number; readonly ancestor: number },
): HistoryHighlightExtraction {
  if (event.operation.execution.kind !== "mutation") {
    return {
      spans: null,
      note:
        "Region highlighting is unavailable because this event records no typed core " +
        "operation, so the regions it replaced and inserted cannot be derived.",
    };
  }
  const parsed = mutationOperationSchema.safeParse(event.operation.execution.operation);
  if (!parsed.success) {
    return {
      spans: null,
      note:
        "Region highlighting is unavailable because the recorded operation is not a typed core " +
        "mutation, so the regions it replaced and inserted cannot be derived.",
    };
  }
  const collected: EditableHighlight = {
    replacedProduct: [],
    insertedProduct: [],
    replacedAncestor: [],
    pieces: lengths.ancestor > 0 ? [{ start: 0, end: lengths.ancestor, ancestorStart: 0 }] : [],
    currentLength: lengths.ancestor > 0 ? lengths.ancestor : null,
  };
  if (!collectHighlight(parsed.data, collected)) {
    return {
      spans: null,
      note:
        "Region highlighting is unavailable because the recorded operation contains a malformed " +
        "residue span, so the regions it replaced and inserted cannot be derived.",
    };
  }
  return {
    spans: {
      product: {
        replaced: normalizeHighlightSpans(
          mergeAdjacentSpans(collected.replacedProduct),
          lengths.product,
        ),
        inserted: normalizeHighlightSpans(
          mergeAdjacentSpans(collected.insertedProduct),
          lengths.product,
        ),
      },
      ancestor: {
        replaced: normalizeHighlightSpans(collected.replacedAncestor, lengths.ancestor),
        inserted: [],
      },
    },
    note: null,
  };
}

interface OrderedEvent {
  readonly event: HistoryEvent;
  readonly depth: number;
}

interface EventGraph {
  readonly indegree: Map<string, number>;
  readonly children: Map<string, string[]>;
  readonly rootIds: readonly string[];
}

function buildEventGraph(
  events: readonly HistoryEvent[],
  byId: ReadonlyMap<string, HistoryEvent>,
): EventGraph {
  const indegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  const rootIds: string[] = [];
  for (const event of events) {
    const knownParents = event.parents.filter((parentId) => byId.has(parentId));
    indegree.set(event.id, knownParents.length);
    if (knownParents.length === 0) rootIds.push(event.id);
    for (const parentId of knownParents) {
      const list = children.get(parentId) ?? [];
      list.push(event.id);
      children.set(parentId, list);
    }
  }
  return { indegree, children, rootIds };
}

/** One event's depth: one past its deepest already-ordered parent, or 0. */
function eventDepth(event: HistoryEvent, depthById: ReadonlyMap<string, number>): number {
  const parents = event.parents
    .map((parentId) => depthById.get(parentId))
    .filter((depth): depth is number => depth !== undefined);
  return parents.length === 0 ? 0 : Math.max(...parents) + 1;
}

/**
 * Root-first order. Kahn's algorithm over the recorded parent links keeps the
 * output stable for a valid graph and still terminates for a malformed one:
 * events left in a cycle are appended in graph order rather than dropped.
 */
function orderEvents(events: readonly HistoryEvent[]): {
  readonly ordered: readonly OrderedEvent[];
  readonly rootIds: readonly string[];
} {
  const byId = new Map(events.map((event) => [event.id, event] as const));
  const { indegree, children, rootIds } = buildEventGraph(events, byId);
  const ready = events.filter((event) => indegree.get(event.id) === 0).map((event) => event.id);
  const depthById = new Map<string, number>();
  const ordered: OrderedEvent[] = [];
  while (ready.length > 0) {
    const id = ready.shift();
    if (id === undefined) break;
    const event = byId.get(id);
    if (event === undefined) continue;
    const depth = eventDepth(event, depthById);
    depthById.set(id, depth);
    ordered.push({ event, depth });
    for (const childId of children.get(id) ?? []) {
      const remaining = (indegree.get(childId) ?? 1) - 1;
      indegree.set(childId, remaining);
      if (remaining === 0) ready.push(childId);
    }
  }

  // A cycle leaves events unordered; keep them visible and let the core
  // validator be the authority that refused the graph.
  for (const event of events) {
    if (depthById.has(event.id)) continue;
    depthById.set(event.id, 0);
    ordered.push({ event, depth: 0 });
  }
  return { ordered, rootIds };
}

function chainFor(
  events: readonly HistoryEvent[],
  ordered: readonly OrderedEvent[],
  currentEventId: string,
): readonly string[] {
  const byId = new Map(events.map((event) => [event.id, event] as const));
  if (!byId.has(currentEventId)) return ordered.map((entry) => entry.event.id);
  const chain: string[] = [];
  const seen = new Set<string>();
  let cursor: string | null = currentEventId;
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    chain.push(cursor);
    const event = byId.get(cursor);
    cursor = event?.parents[0] ?? null;
  }
  return chain.reverse();
}

/** `documentId \u0000 revision`, the display key for a document snapshot. */
export function historyStateKey(document: {
  readonly documentId: string;
  readonly revision: number;
}): string {
  return `${document.documentId}\u0000${String(document.revision)}`;
}

/**
 * The exact recorded state that matches the live document, or null when no
 * recorded state does. State identity is `stateId`, never `documentId \u0000
 * revision`: two states may share a document revision while differing by
 * identity.
 */
export function liveHistoryStateId(
  history: HistoryGraph,
  document: { readonly documentId: string; readonly revision: number },
): string | null {
  const current = history.states.find((state) => state.stateId === history.currentStateId);
  if (current === undefined) return null;
  if (current.documentId !== document.documentId || current.revision !== document.revision) {
    return null;
  }
  return current.stateId;
}

/** The chain predecessor inside the current chain, else the first parent. */
function chainPredecessor(
  event: HistoryEvent,
  chain: readonly string[],
  chainIndex: ReadonlyMap<string, number>,
): string | undefined {
  const index = chainIndex.get(event.id);
  if (index === undefined || index === 0) return event.parents[0];
  return chain[index - 1];
}

function previousEvent(
  previousId: string | undefined,
  events: readonly HistoryEvent[],
): HistoryEvent | undefined {
  if (previousId === undefined) return undefined;
  return events.find((candidate) => candidate.id === previousId);
}

/** Input snapshots minus every parent event's recorded outputs and repeats. */
function inputSnapshots(
  event: HistoryEvent,
  excludedStateIds: ReadonlySet<string>,
  states: ReadonlyMap<string, HistoryState>,
): MoleculeDocument[] {
  const seen = new Set<string>();
  const snapshots: MoleculeDocument[] = [];
  for (const occurrence of event.inputs) {
    const state = states.get(occurrence.stateId);
    if (state === undefined) continue;
    const document = snapshotStateDocument(state);
    if (document === null) continue;
    if (excludedStateIds.has(state.stateId) || seen.has(state.stateId)) continue;
    seen.add(state.stateId);
    snapshots.push(document);
  }
  return snapshots;
}

function parentOutputStateIds(event: HistoryEvent, events: readonly HistoryEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const parentId of event.parents) {
    const parent = events.find((candidate) => candidate.id === parentId);
    if (parent === undefined) continue;
    for (const stateId of parent.outputStateIds) ids.add(stateId);
  }
  return ids;
}

function operationSummaryParts(operation: { readonly [key: string]: JsonValue } | null): string[] {
  if (operation === null) return [];
  const parts: string[] = [];
  const residues = operation["residues"];
  if (typeof residues === "string" && residues.length > 0) {
    parts.push(`${String(residues.length)} bp`);
  }
  const span = objectValue(operation["span"]);
  const start = span?.["start"];
  const end = span?.["end"];
  if (typeof start === "number" && typeof end === "number") {
    parts.push(`${String(start)}-${String(end)}`);
  }
  return parts;
}

function manipulationSummaryParts(params: { readonly [key: string]: JsonValue }): string[] {
  const snapgene = objectValue(params["snapgene"]);
  const manipulation = objectValue(snapgene?.["manipulation"]);
  if (manipulation === null) return [];
  const parts: string[] = [];
  const fragments = manipulation["fragment_names"];
  if (Array.isArray(fragments) && fragments.length > 0) {
    parts.push(`${String(fragments.length)} fragment${fragments.length === 1 ? "" : "s"}`);
  }
  const overlap = manipulation["overlap"];
  if (typeof overlap === "number") parts.push(`overlap ${String(overlap)} bp`);
  return parts;
}

function sourceSummaryParts(params: { readonly [key: string]: JsonValue }): string[] {
  const sources = params["sources"];
  if (!Array.isArray(sources) || sources.length === 0) return [];
  return [`${String(sources.length)} source${sources.length === 1 ? "" : "s"}`];
}

/**
 * Compact facts shown with an operation label, in a stable order. The full
 * parameters remain in the inspector; the graph only needs enough to tell two
 * operations of the same family apart.
 */
function compactParameterSummary(event: HistoryEvent): readonly string[] {
  const params = event.operation.parameters;
  return [
    ...operationSummaryParts(objectValue(params["operation"])),
    ...manipulationSummaryParts(params),
    ...sourceSummaryParts(params),
  ].slice(0, 4);
}

function parentChildLinks(events: readonly HistoryEvent[]): Map<string, string[]> {
  const byId = new Set(events.map((event) => event.id));
  const children = new Map<string, string[]>();
  for (const event of events) {
    for (const parentId of event.parents) {
      if (!byId.has(parentId)) continue;
      const list = children.get(parentId) ?? [];
      list.push(event.id);
      children.set(parentId, list);
    }
  }
  return children;
}

function depthRows(ordered: readonly OrderedEvent[]): Map<string, number> {
  const rows = new Map<string, number>();
  const deepest = ordered.reduce((max, entry) => Math.max(max, entry.depth), 0);
  for (const { event, depth } of ordered) rows.set(event.id, deepest - depth);
  return rows;
}

function collectAncestors(
  byId: ReadonlyMap<string, HistoryEvent>,
  currentEventId: string,
): Set<string> {
  const ancestors = new Set<string>();
  const pending = [currentEventId];
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || ancestors.has(id)) continue;
    ancestors.add(id);
    for (const parentId of byId.get(id)?.parents ?? []) {
      if (byId.has(parentId) && !ancestors.has(parentId)) pending.push(parentId);
    }
  }
  return ancestors;
}

function ancestorRowFor(
  id: string,
  children: ReadonlyMap<string, readonly string[]>,
  ancestors: ReadonlySet<string>,
  rows: Map<string, number>,
  visiting: Set<string>,
): number {
  const known = rows.get(id);
  if (known !== undefined) return known;
  if (visiting.has(id)) return 0;
  visiting.add(id);
  const childRows = (children.get(id) ?? [])
    .filter((childId) => ancestors.has(childId))
    .map((childId) => ancestorRowFor(childId, children, ancestors, rows, visiting));
  const row = childRows.length === 0 ? 0 : Math.max(...childRows) + 1;
  visiting.delete(id);
  rows.set(id, row);
  return row;
}

function assignAncestorRows(
  ancestors: ReadonlySet<string>,
  currentEventId: string,
  children: ReadonlyMap<string, readonly string[]>,
  rows: Map<string, number>,
): void {
  const visiting = new Set<string>();
  for (const id of ancestors) {
    if (id !== currentEventId) ancestorRowFor(id, children, ancestors, rows, visiting);
  }
}

function knownParentRows(event: HistoryEvent, rows: ReadonlyMap<string, number>): number[] {
  return event.parents
    .map((parentId) => rows.get(parentId))
    .filter((row): row is number => row !== undefined);
}

function assignBranchRows(ordered: readonly OrderedEvent[], rows: Map<string, number>): void {
  for (const { event } of ordered) {
    if (rows.has(event.id)) continue;
    const parentRows = knownParentRows(event, rows);
    if (parentRows.length > 0) {
      rows.set(event.id, Math.max(0, Math.min(...parentRows) - 1));
    }
  }
}

function assignDisconnectedRows(ordered: readonly OrderedEvent[], rows: Map<string, number>): void {
  let maxRow = [...rows.values()].reduce((max, row) => Math.max(max, row), 0);
  for (const { event } of ordered) {
    if (rows.has(event.id)) continue;
    const parentRows = knownParentRows(event, rows);
    maxRow = parentRows.length > 0 ? maxRow : maxRow + 1;
    const row = parentRows.length > 0 ? Math.max(0, Math.min(...parentRows) - 1) : maxRow;
    rows.set(event.id, row);
  }
}

function ancestorRows(
  events: readonly HistoryEvent[],
  ordered: readonly OrderedEvent[],
  currentEventId: string,
): Map<string, number> {
  const byId = new Map(events.map((event) => [event.id, event] as const));
  if (!byId.has(currentEventId)) return depthRows(ordered);
  const rows = new Map<string, number>();
  const children = parentChildLinks(events);
  const ancestors = collectAncestors(byId, currentEventId);
  rows.set(currentEventId, 0);
  assignAncestorRows(ancestors, currentEventId, children, rows);
  // Branches that do not lead to the current product remain visible. Their
  // children sit one visual row above their parents, clamped at the product
  // row, so a side branch never pushes the product off the top.
  assignBranchRows(ordered, rows);
  assignDisconnectedRows(ordered, rows);
  return rows;
}

interface ColumnCandidate {
  readonly id: string;
  readonly desired: number;
  readonly tie: number;
  readonly order: number;
}

function parentOrderTie(
  parentId: string,
  childIds: readonly string[],
  byId: ReadonlyMap<string, HistoryEvent>,
): number {
  let index = Number.MAX_SAFE_INTEGER;
  for (const childId of childIds) {
    const inputIndex = byId.get(childId)?.parents.indexOf(parentId);
    if (inputIndex !== undefined && inputIndex >= 0) {
      index = Math.min(index, inputIndex);
    }
  }
  return index;
}

function compareRowZero(
  left: string,
  right: string,
  currentEventId: string,
  eventOrder: ReadonlyMap<string, number>,
): number {
  if (left === currentEventId) return -1;
  if (right === currentEventId) return 1;
  return (eventOrder.get(left) ?? 0) - (eventOrder.get(right) ?? 0);
}

function assignRowZeroColumns(
  ids: readonly string[],
  currentEventId: string,
  eventOrder: ReadonlyMap<string, number>,
  columns: Map<string, number>,
): void {
  const sorted = [...ids].sort((left, right) =>
    compareRowZero(left, right, currentEventId, eventOrder),
  );
  let next = 0;
  for (const id of sorted) {
    if (id === currentEventId) {
      columns.set(id, 0);
      continue;
    }
    next = next === 0 ? 1 : next + 1;
    columns.set(id, next);
  }
}

function placedChildIds(
  id: string,
  children: ReadonlyMap<string, readonly string[]>,
  columns: ReadonlyMap<string, number>,
): string[] {
  return (children.get(id) ?? []).filter((childId) => columns.has(childId));
}

function desiredColumn(
  childIds: readonly string[],
  order: number,
  columns: ReadonlyMap<string, number>,
): number {
  if (childIds.length === 0) return order;
  const total = childIds.reduce((sum, childId) => sum + (columns.get(childId) ?? 0), 0);
  return total / childIds.length;
}

function rowCandidates(
  ids: readonly string[],
  children: ReadonlyMap<string, readonly string[]>,
  columns: ReadonlyMap<string, number>,
  byId: ReadonlyMap<string, HistoryEvent>,
): ColumnCandidate[] {
  return ids.map((id, order) => {
    const childIds = placedChildIds(id, children, columns);
    return {
      id,
      desired: desiredColumn(childIds, order, columns),
      tie: parentOrderTie(id, childIds, byId),
      order,
    };
  });
}

function compareCandidates(left: ColumnCandidate, right: ColumnCandidate): number {
  return left.desired - right.desired || left.tie - right.tie || left.order - right.order;
}

interface PlacedCandidate {
  readonly id: string;
  readonly slot: number;
  readonly desired: number;
}

function packCandidates(candidates: readonly ColumnCandidate[]): PlacedCandidate[] {
  const assigned: PlacedCandidate[] = [];
  for (const candidate of candidates) {
    const previous = assigned[assigned.length - 1];
    const slot =
      previous === undefined ? candidate.desired : Math.max(candidate.desired, previous.slot + 1);
    assigned.push({ id: candidate.id, slot, desired: candidate.desired });
  }
  return assigned;
}

function applyRowShift(assigned: readonly PlacedCandidate[], columns: Map<string, number>): void {
  const meanSlot = assigned.reduce((sum, entry) => sum + entry.slot, 0) / assigned.length;
  const meanDesired = assigned.reduce((sum, entry) => sum + entry.desired, 0) / assigned.length;
  const shift = meanDesired - meanSlot;
  for (const entry of assigned) columns.set(entry.id, entry.slot + shift);
}

function assignRowColumns(
  ids: readonly string[],
  children: ReadonlyMap<string, readonly string[]>,
  columns: Map<string, number>,
  byId: ReadonlyMap<string, HistoryEvent>,
): void {
  const candidates = rowCandidates(ids, children, columns, byId).sort(compareCandidates);
  applyRowShift(packCandidates(candidates), columns);
}

function indexEventsByRow(
  ordered: readonly OrderedEvent[],
  rows: ReadonlyMap<string, number>,
): Map<number, string[]> {
  const idsByRow = new Map<number, string[]>();
  for (const { event } of ordered) {
    const row = rows.get(event.id) ?? 0;
    const list = idsByRow.get(row) ?? [];
    list.push(event.id);
    idsByRow.set(row, list);
  }
  return idsByRow;
}

function assignColumns(
  events: readonly HistoryEvent[],
  ordered: readonly OrderedEvent[],
  rows: ReadonlyMap<string, number>,
  currentEventId: string,
): Map<string, number> {
  const columns = new Map<string, number>();
  const eventOrder = new Map(ordered.map(({ event }, index) => [event.id, index] as const));
  const children = parentChildLinks(events);
  const byId = new Map(events.map((event) => [event.id, event] as const));
  const maxRow = [...rows.values()].reduce((max, row) => Math.max(max, row), 0);
  const idsByRow = indexEventsByRow(ordered, rows);
  for (let row = 0; row <= maxRow; row += 1) {
    const ids = idsByRow.get(row) ?? [];
    if (ids.length === 0) continue;
    if (row === 0) assignRowZeroColumns(ids, currentEventId, eventOrder, columns);
    else assignRowColumns(ids, children, columns, byId);
  }
  return columns;
}

function graphEdges(events: readonly HistoryEvent[]): readonly HistoryGraphEdge[] {
  const known = new Set(events.map((event) => event.id));
  const edges: HistoryGraphEdge[] = [];
  for (const event of events) {
    event.parents.forEach((parentId, inputIndex) => {
      if (known.has(parentId)) {
        edges.push({ parentId, childId: event.id, inputIndex });
      }
    });
  }
  return edges;
}

function graphNodeHighlight(
  event: HistoryEvent,
  outputSnapshot: MoleculeDocument | null,
  ancestorSnapshot: MoleculeDocument | null,
): HistoryHighlightExtraction {
  if (outputSnapshot === null) {
    return {
      spans: null,
      note:
        "Region highlighting is unavailable because this event has no available output snapshot, " +
        "so the regions it replaced and inserted cannot be derived.",
    };
  }
  if (event.parents.length > 0 && ancestorSnapshot === null) {
    return {
      spans: null,
      note:
        "Region highlighting is unavailable because this event's ancestor snapshot is unavailable, " +
        "so the regions it replaced and inserted cannot be derived.",
    };
  }
  return historyOperationHighlight(event, {
    product: outputSnapshot.residues.length,
    ancestor: ancestorSnapshot?.residues.length ?? 0,
  });
}

function graphNodeUnresolvedReason(
  outputStateId: string | null,
  outputSnapshot: MoleculeDocument | null,
  unavailableOutput: HistoryState | undefined,
): string | null {
  if (outputSnapshot !== null) return null;
  if (outputStateId === null) return HISTORY_OUTPUT_SELECTION_REQUIRED;
  return unavailableOutput !== undefined
    ? HISTORY_SNAPSHOT_UNAVAILABLE
    : HISTORY_TRANSFORM_UNRESOLVED;
}

function graphNodeOutputSnapshotReason(
  outputSnapshot: MoleculeDocument | null,
  unavailableOutput: HistoryState | undefined,
): string | null {
  if (outputSnapshot !== null || unavailableOutput === undefined) return null;
  return unavailableOutput.kind === "snapshot" && unavailableOutput.availability === "unavailable"
    ? unavailableOutput.reason
    : null;
}

function graphNode(
  event: HistoryEvent,
  depth: number,
  history: HistoryGraph,
  states: ReadonlyMap<string, HistoryState>,
  chain: readonly string[],
  chainIndex: ReadonlyMap<string, number>,
  explicitOutputStateIds: ReadonlyMap<string, string>,
): HistoryGraphNode {
  const outputStateId = historyOutputStateIdFor(
    history,
    event,
    explicitOutputStateIds.get(event.id),
  );
  const outputSnapshot = snapshotForOutputState(outputStateId, states);
  const unavailableOutput = unavailableSnapshotForOutputState(outputStateId, states);
  const previousId = chainPredecessor(event, chain, chainIndex);
  const previous = previousEvent(previousId, history.events);
  const excludedStateIds = parentOutputStateIds(event, history.events);
  if (previous !== undefined) {
    for (const stateId of previous.outputStateIds) excludedStateIds.add(stateId);
  }
  const ancestorStateId =
    previous === undefined
      ? null
      : historyOutputStateIdFor(history, previous, explicitOutputStateIds.get(previous.id));
  const ancestorSnapshot = snapshotForOutputState(ancestorStateId, states);
  const highlight = graphNodeHighlight(event, outputSnapshot, ancestorSnapshot);
  return {
    event,
    depth,
    row: 0,
    column: 0,
    parentIds: event.parents,
    stateKey: outputStateKey(outputStateId, states),
    inputSnapshots: inputSnapshots(event, excludedStateIds, states),
    ancestorSnapshot,
    ancestorEventId: previousId ?? null,
    outputSnapshot,
    resolvable: outputSnapshot !== null,
    unresolvedReason: graphNodeUnresolvedReason(outputStateId, outputSnapshot, unavailableOutput),
    outputSnapshotReason: graphNodeOutputSnapshotReason(outputSnapshot, unavailableOutput),
    highlight: highlight.spans,
    highlightNote: highlight.note,
    operationLabel: historyOperationLabel(event),
    parameterSummary: compactParameterSummary(event),
  };
}

/**
 * Build the graphical History model from the canonical graph.
 *
 * `inputSnapshots` are distinct by canonical `stateId` and exclude every
 * parent event's recorded outputs, so a linear event never draws the same
 * state twice and equal revisions with different identities stay distinct.
 * Only available snapshot documents are exposed; a transform or unavailable
 * output is `resolvable: false` with its named refusal reason.
 */
interface HistoryGraphModelOptions {
  /** Explicit output state per event id; limited to non-current multi-output events. */
  readonly outputStateIdByEvent?: Readonly<Record<string, string>>;
}

export function buildHistoryGraphModel(
  history: HistoryGraph,
  options?: HistoryGraphModelOptions,
): HistoryGraphModel {
  const states = statesById(history);
  const { ordered, rootIds } = orderEvents(history.events);
  const chain = chainFor(history.events, ordered, history.currentEventId);
  const chainIndex = new Map(chain.map((id, index) => [id, index] as const));
  const explicitOutputStateIds = new Map(Object.entries(options?.outputStateIdByEvent ?? {}));
  const rows = ancestorRows(history.events, ordered, history.currentEventId);
  const columns = assignColumns(history.events, ordered, rows, history.currentEventId);

  const nodes = ordered.map(({ event, depth }) => {
    const node = graphNode(
      event,
      depth,
      history,
      states,
      chain,
      chainIndex,
      explicitOutputStateIds,
    );
    return {
      ...node,
      row: rows.get(event.id) ?? 0,
      column: columns.get(event.id) ?? 0,
    };
  });
  const edges = graphEdges(history.events);
  const columnsForNodes = nodes.map((node) => node.column);
  const lastColumn = columnsForNodes.reduce((max, column) => Math.max(max, column), 0);
  const firstColumn = columnsForNodes.reduce((min, column) => Math.min(min, column), 0);

  return {
    nodes,
    chain,
    currentNodeId: history.currentEventId,
    rootIds,
    singleRoot: rootIds.length === 1,
    edges,
    maxRow: nodes.reduce((max, node) => Math.max(max, node.row), 0),
    minColumn: Math.min(0, firstColumn),
    maxColumn: Math.max(0, lastColumn),
  };
}
