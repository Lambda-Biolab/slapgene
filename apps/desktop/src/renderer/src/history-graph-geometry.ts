/**
 * Pure layout geometry for the graphical History view.
 *
 * The view owns DOM measurement and painting; this module computes deterministic
 * node boxes, row heights, and caption slots from the History graph model and
 * measured caption sizes. It has no React or DOM dependencies so the dense
 * stacked-caption layout can be exercised directly by unit tests.
 */
import type { Feature, MoleculeDocument } from "@slapgene/core";
import { resolvePrimerBinding } from "@slapgene/ove-adapter/primer-binding";

import type {
  buildHistoryGraphModel,
  HistoryGraphNode,
  HistoryViewportSize,
} from "./history-graph-model";

const MIN_MAP_HEIGHT = 48;
const MIN_NODE_WIDTH = 96;
const MIN_SIDE_NODE_WIDTH = 150;
const MIN_CAPTION_WIDTH = 84;
const MAX_CAPTION_WIDTH = 150;
const WIDE_LABEL_CAPTION_WIDTH = 220;
const MIN_MAP_WIDTH = 64;
const MIN_READABLE_MAP_WIDTH = 75;
const TIGHT_ROW_MAP_WIDTH = 48;
const CAPTION_ROW_INSET = 2;
export const STACK_CAPTION_GAP = 10;
/** Vertical room a row reserves for its beside-map caption before measured linear content. */
const LINEAR_ROW_MIN_HEIGHT = 84;
/** Initial linear frame height before the preview reports its measured content. */
const LINEAR_FALLBACK_FRAME_HEIGHT = 45;
/** Row minimum once a chain is taller than three map rows. */
const DENSE_ROW_MIN_MAP_HEIGHT = 104;
/**
 * OVE linear preview layout constants mirrored from its RowItem renderer.
 * History previews hide annotation labels and draw no enzyme sites; each
 * visible annotation group contributes one normal-flow container sized by its
 * stacked y-offset lanes. Reserving that deterministic height means deferred
 * previews, mounted previews, and view switches agree without waiting for DOM
 * measurement.
 */
const LINEAR_PREVIEW_BASE_HEIGHT = 23;
const LINEAR_FEATURE_LANE_HEIGHT = 15;
const LINEAR_FEATURE_CONTAINER_MARGIN = 5;
const LINEAR_PRIMER_LANE_HEIGHT = 18;
const LINEAR_PRIMER_CONTAINER_MARGIN = 5;
const LINEAR_PREVIEW_BORDER_HEIGHT = 2;
/** Mirrors the large-graph threshold in history-graph-render.ts. */
const LARGE_GRAPH_THRESHOLD = 12;

function belowExtra(width: number): number {
  return width >= 260 ? 42 : 54;
}
const FALLBACK_WIDTH = 720;
const FALLBACK_HEIGHT = 420;
export interface ViewportArea {
  readonly width: number;
  readonly height: number;
}

function clampNumber(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

interface HorizontalSizing {
  readonly nodeWidth: number;
  readonly columnStep: number;
  readonly mapWidth: number;
  readonly captionWidth: number;
  readonly sideCaption: boolean;
}

function extentZeroNodeCap(rowCount: number, height: number): number {
  const linkGap = clampNumber(Math.round(height * 0.04), 12, 26);
  const rows = Math.max(1, rowCount);
  const availablePerRow = (height - Math.max(0, rows - 1) * linkGap) / rows;
  const rowHeight = Math.max(rows > 4 ? DENSE_ROW_MIN_MAP_HEIGHT : MIN_MAP_HEIGHT, availablePerRow);
  return clampNumber(Math.round(rowHeight * 3.2), 300, 620);
}

function horizontalSizing(
  model: ReturnType<typeof buildHistoryGraphModel>,
  width: number,
  height: number,
): HorizontalSizing {
  const extent = Math.max(Math.abs(model.minColumn), Math.abs(model.maxColumn));
  const gapX = clampNumber(Math.round(width * 0.03), 12, 24);
  const slotCount = Math.max(1, Math.round(extent * 2) + 1);
  const maxByWidth = Math.floor((width - 2 * extent * gapX) / slotCount);
  const rowCount = model.maxRow + 1;
  // A short single-parent tree has only two visual rows; let it use the wider
  // pane instead of shrinking the circular frame to its row-height cap.
  const cap = extent === 0 ? (rowCount <= 2 ? 620 : extentZeroNodeCap(rowCount, height)) : 420;
  const nodeWidth = Math.max(MIN_NODE_WIDTH, Math.min(cap, maxByWidth));
  const columnStep = extent > 0 ? Math.min(420, (width - nodeWidth) / (2 * extent)) : 0;
  if (nodeWidth < MIN_SIDE_NODE_WIDTH) {
    return {
      nodeWidth,
      columnStep,
      mapWidth: nodeWidth,
      captionWidth: nodeWidth,
      sideCaption: false,
    };
  }
  // Compact side captions need room for the map-label, callout and operation
  // lines without stacking past the allocated row height; keep the map at its
  // minimum readable width while giving the caption the rest. Four-row trees
  // have less height per row, and three-row trees can carry long labels, so
  // those layouts reserve more caption width than the baseline side caption.
  const tightRows = rowCount === 4;
  // Keep the map at a readable width when the node is wide enough for the
  // minimum caption and the readable map together; narrower nodes still fall
  // back to the small map floor instead of overflowing the node.
  const preferredMinimumMapWidth = tightRows ? TIGHT_ROW_MAP_WIDTH : MIN_READABLE_MAP_WIDTH;
  const minimumMapWidth = Math.min(
    preferredMinimumMapWidth,
    Math.max(MIN_MAP_WIDTH, nodeWidth - MIN_CAPTION_WIDTH - 4),
  );
  const maximumCaptionWidth = rowCount === 3 ? WIDE_LABEL_CAPTION_WIDTH : MAX_CAPTION_WIDTH;
  const maxCaptionForMap = Math.max(MIN_CAPTION_WIDTH, nodeWidth - minimumMapWidth - 4);
  // Reason: a single-column three-row tree has vertical room for only three
  // caption bands, so long labels wrap into one more line on wider system fonts
  // and overflow their node. Prefer the wide caption there, where the node owns
  // the full pane width. Branching trees split that width across columns, so
  // the wide caption would starve the map until its linear axis labels
  // collapse; keep their proportional caption split.
  const preferredCaptionWidth =
    rowCount === 3 && extent === 0
      ? WIDE_LABEL_CAPTION_WIDTH
      : Math.round(nodeWidth * (tightRows ? 0.68 : 0.58));
  const captionWidth = clampNumber(
    preferredCaptionWidth,
    MIN_CAPTION_WIDTH,
    Math.min(maximumCaptionWidth, maxCaptionForMap),
  );
  return {
    nodeWidth,
    columnStep,
    mapWidth: Math.max(minimumMapWidth, nodeWidth - captionWidth - 4),
    captionWidth,
    sideCaption: true,
  };
}

function nodeTopology(
  node: HistoryGraphNode,
  currentNodeId: string,
  document: MoleculeDocument,
): "linear" | "circular" | null {
  if (node.event.id === currentNodeId) return document.topology;
  return node.outputSnapshot?.topology ?? null;
}

function belowCaptionRows(
  model: ReturnType<typeof buildHistoryGraphModel>,
  sideCaption: boolean,
): ReadonlySet<number> {
  if (sideCaption) return new Set();
  return new Set(model.nodes.map((node) => node.row));
}

function linearRowCap(mapWidth: number): number {
  return Math.max(LINEAR_ROW_MIN_HEIGHT, Math.round(mapWidth * 0.36));
}

function rowCapHeights(
  model: ReturnType<typeof buildHistoryGraphModel>,
  sizing: HorizontalSizing,
  document: MoleculeDocument,
  linearFrameHeights: ReadonlyMap<string, number>,
): Map<number, number> {
  const caps = new Map<number, number>();
  for (const row of new Set(model.nodes.map((node) => node.row))) {
    const nodes = model.nodes.filter((node) => node.row === row);
    const allLinear = nodes.every(
      (node) => nodeTopology(node, model.currentNodeId, document) === "linear",
    );
    const mapWidth = sizing.sideCaption ? sizing.mapWidth : sizing.nodeWidth;
    let cap = allLinear ? linearRowCap(mapWidth) : Number.POSITIVE_INFINITY;
    if (allLinear) {
      // The baseline cap only limits empty filler. A measured linear frame is
      // real content: raise the cap so the row reserves its actual height.
      for (const node of nodes) {
        const measured = linearFrameHeights.get(node.event.id);
        if (measured !== undefined) cap = Math.max(cap, measured);
      }
    }
    caps.set(row, cap);
  }
  return caps;
}

function linearRowMinimums(
  model: ReturnType<typeof buildHistoryGraphModel>,
  linearFrameHeights: ReadonlyMap<string, number>,
): Map<number, number> {
  const minimums = new Map<number, number>();
  for (const node of model.nodes) {
    const measured = linearFrameHeights.get(node.event.id);
    if (measured === undefined) continue;
    minimums.set(node.row, Math.max(minimums.get(node.row) ?? 0, measured));
  }
  return minimums;
}

interface LinearAnnotationRange {
  readonly start: number;
  readonly end: number;
}

interface LinearPreviewAnnotation extends LinearAnnotationRange {
  readonly forward: boolean;
}

interface LinearDocumentAnnotations {
  readonly features: readonly LinearPreviewAnnotation[];
  readonly primers: readonly LinearPreviewAnnotation[];
}

function featureLinearRange(feature: Feature): LinearAnnotationRange | null {
  if (feature.location.segments.length === 0) return null;
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const segment of feature.location.segments) {
    if (segment.start < start) start = segment.start;
    if (segment.end > end) end = segment.end;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end: end - 1 };
}

function linearDocumentAnnotations(document: MoleculeDocument): LinearDocumentAnnotations {
  const features: LinearPreviewAnnotation[] = [];
  for (const feature of document.features) {
    const range = featureLinearRange(feature);
    if (range !== null) features.push({ ...range, forward: feature.strand !== "reverse" });
  }
  const primers: LinearPreviewAnnotation[] = [];
  for (const primer of document.primers) {
    const resolution = resolvePrimerBinding(primer, {
      residues: document.residues,
      topology: document.topology,
      strandedness: document.strandedness,
    });
    if (!resolution.ok) continue;
    primers.push({
      start: resolution.binding.start,
      end: resolution.binding.end - 1,
      forward: resolution.binding.strand !== "reverse",
    });
  }
  return { features, primers };
}

function linearRangesOverlap(left: LinearAnnotationRange, right: LinearAnnotationRange): boolean {
  if (left.start < right.start) return left.end >= right.start;
  return left.start <= right.end;
}

function linearAnnotationLane(
  levels: LinearAnnotationRange[][],
  range: LinearAnnotationRange,
): number {
  for (let index = 0; index < levels.length; index += 1) {
    const level = levels[index];
    if (level !== undefined && level.every((existing) => !linearRangesOverlap(range, existing))) {
      level.push(range);
      return index;
    }
  }
  levels.push([range]);
  return levels.length - 1;
}

function maxLinearAnnotationLane(annotations: readonly LinearPreviewAnnotation[]): number | null {
  if (annotations.length === 0) return null;
  const levels: LinearAnnotationRange[][] = [];
  let maximum = 0;
  for (const annotation of annotations) {
    const lane = linearAnnotationLane(levels, annotation);
    if (lane > maximum) maximum = lane;
  }
  return maximum;
}

const linearPreviewHeightCache = new WeakMap<MoleculeDocument, number | null>();

/**
 * The exact OVE linear preview frame height for a document under the History
 * preview options, or null when it cannot be projected.
 */
function linearPreviewHeightForDocument(document: MoleculeDocument): number | null {
  const cached = linearPreviewHeightCache.get(document);
  if (cached !== undefined) return cached;
  if (
    document.molecule !== "dna" ||
    document.topology !== "linear" ||
    document.residues.length === 0
  ) {
    linearPreviewHeightCache.set(document, null);
    return null;
  }
  const annotations = linearDocumentAnnotations(document);
  let contentHeight = LINEAR_PREVIEW_BASE_HEIGHT;
  const featureLane = maxLinearAnnotationLane(annotations.features);
  if (featureLane !== null) {
    contentHeight +=
      LINEAR_FEATURE_CONTAINER_MARGIN + (featureLane + 1) * LINEAR_FEATURE_LANE_HEIGHT;
  }
  const forwardPrimerLane = maxLinearAnnotationLane(
    annotations.primers.filter((primer) => primer.forward),
  );
  if (forwardPrimerLane !== null) {
    contentHeight +=
      LINEAR_PRIMER_CONTAINER_MARGIN + (forwardPrimerLane + 1) * LINEAR_PRIMER_LANE_HEIGHT;
  }
  const reversePrimerLane = maxLinearAnnotationLane(
    annotations.primers.filter((primer) => !primer.forward),
  );
  if (reversePrimerLane !== null) {
    contentHeight +=
      LINEAR_PRIMER_CONTAINER_MARGIN + (reversePrimerLane + 1) * LINEAR_PRIMER_LANE_HEIGHT;
  }
  const frameHeight = contentHeight + LINEAR_PREVIEW_BORDER_HEIGHT;
  linearPreviewHeightCache.set(document, frameHeight);
  return frameHeight;
}

function linearFrameReserves(
  model: ReturnType<typeof buildHistoryGraphModel>,
  document: MoleculeDocument,
): Map<string, number> {
  const reserves = new Map<string, number>();
  for (const node of model.nodes) {
    if (nodeTopology(node, model.currentNodeId, document) !== "linear") continue;
    const source = node.event.id === model.currentNodeId ? document : node.outputSnapshot;
    if (source === null) continue;
    const height = linearPreviewHeightForDocument(source);
    if (height !== null) reserves.set(node.event.id, height);
  }
  return reserves;
}

function mergedLinearFrameHeights(
  model: ReturnType<typeof buildHistoryGraphModel>,
  document: MoleculeDocument,
  measured: ReadonlyMap<string, number>,
): Map<string, number> {
  // Small trees mount every preview immediately, so their measured frame
  // heights stay authoritative; only large deferred graphs need the
  // viewport-independent deterministic reserve.
  if (model.nodes.length < LARGE_GRAPH_THRESHOLD) return new Map(measured);
  const merged = linearFrameReserves(model, document);
  for (const [id, height] of measured) {
    const reserve = merged.get(id);
    merged.set(id, reserve === undefined ? height : Math.max(reserve, height));
  }
  return merged;
}

function minimumRowHeights(
  rowCount: number,
  present: ReadonlySet<number>,
  caps: ReadonlyMap<number, number>,
  minimum: number,
  minimums: ReadonlyMap<number, number>,
): Map<number, number> {
  const base = new Map<number, number>();
  for (let row = 0; row < rowCount; row += 1) {
    const cap = caps.get(row) ?? Number.POSITIVE_INFINITY;
    const rowMinimum = Math.max(minimum, minimums.get(row) ?? 0);
    // Round required heights up so the later integer floor never reserves
    // less than a measured fractional linear frame or caption height.
    base.set(row, present.has(row) ? Math.ceil(Math.min(rowMinimum, cap)) : 0);
  }
  return base;
}

function sumValues(values: Iterable<number>): number {
  let sum = 0;
  for (const value of values) sum += value;
  return sum;
}

function fillRowHeights(
  initial: ReadonlyMap<number, number>,
  caps: ReadonlyMap<number, number>,
  present: ReadonlySet<number>,
  weightFor: (row: number) => number,
  available: number,
): Map<number, number> {
  const heights = new Map(initial);
  let remaining = Math.max(0, available - sumValues(heights.values()));
  const rowCount = heights.size;
  for (let pass = 0; pass < rowCount && remaining > 0.5; pass += 1) {
    const open = Array.from({ length: rowCount }, (_, row) => row).filter(
      (row) => present.has(row) && (heights.get(row) ?? 0) < (caps.get(row) ?? Infinity),
    );
    if (open.length === 0) break;
    const totalWeight = sumValues(open.map((row) => weightFor(row)));
    let consumed = 0;
    for (const row of open) {
      const current = heights.get(row) ?? 0;
      const next = Math.min(
        caps.get(row) ?? Infinity,
        current + (remaining * weightFor(row)) / totalWeight,
      );
      consumed += next - current;
      heights.set(row, next);
    }
    remaining -= consumed;
  }
  return heights;
}

function rowMapHeights(
  model: ReturnType<typeof buildHistoryGraphModel>,
  height: number,
  belowExtras: ReadonlyMap<number, number>,
  linkGap: number,
  caps: ReadonlyMap<number, number>,
  linearMinimums: ReadonlyMap<number, number>,
): Map<number, number> {
  const rowCount = model.maxRow + 1;
  const present = new Set(model.nodes.map((node) => node.row));
  const weightFor = (row: number): number => (present.has(row) ? (row === 0 ? 1.15 : 1) : 0);
  const captionExtra = sumValues(belowExtras.values());
  const available = height - captionExtra - Math.max(0, rowCount - 1) * linkGap;
  const minimum = rowCount > 4 ? DENSE_ROW_MIN_MAP_HEIGHT : MIN_MAP_HEIGHT;
  const base = minimumRowHeights(rowCount, present, caps, minimum, linearMinimums);
  const filled = fillRowHeights(base, caps, present, weightFor, available);
  const mapHeights = new Map<number, number>();
  for (let row = 0; row < rowCount; row += 1) {
    // Keep the sum of rounded row heights inside the allocated pane height;
    // rounding each row up can exceed it by a pixel per row and trigger a
    // body scrollbar that feeds back into the measured viewport size.
    mapHeights.set(row, Math.max(MIN_MAP_HEIGHT, Math.floor(filled.get(row) ?? 0)));
  }
  return mapHeights;
}

export interface NodeBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly mapLeft: number;
  readonly mapWidth: number;
  readonly mapHeight: number;
  readonly mapTop: number;
  readonly mapBottom: number;
  readonly mapCenterX: number;
  readonly captionLeft: number;
  readonly captionWidth: number;
  readonly captionHeight: number;
  readonly captionMode: "side" | "below";
  readonly captionOnLeft: boolean;
}

export interface GraphGeometry {
  readonly width: number;
  readonly height: number;
  readonly boxes: ReadonlyMap<string, NodeBox>;
  readonly linkGap: number;
}

function rowGeometry(
  model: ReturnType<typeof buildHistoryGraphModel>,
  mapHeights: ReadonlyMap<number, number>,
  belowExtras: ReadonlyMap<number, number>,
  linkGap: number,
): {
  readonly tops: ReadonlyMap<number, number>;
  readonly heights: ReadonlyMap<number, number>;
  readonly height: number;
} {
  const tops = new Map<number, number>();
  const heights = new Map<number, number>();
  let cursor = 0;
  for (let row = 0; row <= model.maxRow; row += 1) {
    tops.set(row, cursor);
    const extra = belowExtras.get(row) ?? 0;
    const rowHeight = (mapHeights.get(row) ?? 0) + extra;
    heights.set(row, rowHeight);
    cursor += rowHeight + linkGap;
  }
  return { tops, heights, height: Math.max(0, cursor - linkGap) };
}

function nodeMapHeight(
  topology: "linear" | "circular" | null,
  allocatedMapHeight: number,
  measuredLinearHeight: number | undefined,
): number {
  if (topology !== "linear") return allocatedMapHeight;
  return Math.max(1, measuredLinearHeight ?? LINEAR_FALLBACK_FRAME_HEIGHT);
}

function nodeMapOffset(
  below: boolean,
  rowHeight: number,
  mapHeight: number,
  extra: number,
): number {
  if (below) return Math.max(0, rowHeight - (mapHeight + extra));
  return Math.max(0, Math.floor((rowHeight - mapHeight) / 2));
}

function nodeBoxFor(
  node: HistoryGraphNode,
  sizing: HorizontalSizing,
  centerX: number,
  top: number,
  rowHeight: number,
  allocatedMapHeight: number,
  measuredLinearHeight: number | undefined,
  below: boolean,
  belowExtraHeight: number,
  document: MoleculeDocument,
  currentNodeId: string,
): NodeBox {
  const extra = below ? belowExtraHeight : 0;
  const mapWidth = below ? sizing.nodeWidth : sizing.mapWidth;
  const topology = nodeTopology(node, currentNodeId, document);
  const mapHeight = nodeMapHeight(topology, allocatedMapHeight, measuredLinearHeight);
  const offset = nodeMapOffset(below, rowHeight, mapHeight, extra);
  const left = centerX + node.column * sizing.columnStep - sizing.nodeWidth / 2;
  const captionOnLeft = !below && node.column > 0;
  const mapLeft = captionOnLeft ? left + sizing.nodeWidth - mapWidth : left;
  const captionLeft = !below && !captionOnLeft ? left + mapWidth + 4 : left;
  return {
    left,
    top,
    width: sizing.nodeWidth,
    height: rowHeight,
    mapLeft,
    mapWidth,
    mapHeight,
    mapTop: top + offset,
    mapBottom: top + offset + mapHeight,
    mapCenterX: mapLeft + mapWidth / 2,
    captionLeft,
    captionWidth: below ? sizing.nodeWidth : sizing.captionWidth,
    captionHeight: below ? Math.max(0, extra - STACK_CAPTION_GAP) : 0,
    captionMode: below ? "below" : "side",
    captionOnLeft,
  };
}

/** Minimum column gap for a wide graph whose natural content widens past the pane. */
const MIN_COLUMN_GAP = 24;

function contentWidthForModel(
  model: ReturnType<typeof buildHistoryGraphModel>,
  width: number,
): number {
  const extent = Math.max(Math.abs(model.minColumn), Math.abs(model.maxColumn));
  if (extent === 0) return width;
  const required = Math.ceil(MIN_NODE_WIDTH * (2 * extent + 1) + 2 * extent * MIN_COLUMN_GAP);
  return Math.max(width, required);
}

export interface CaptionSize {
  readonly width: number;
  readonly height: number;
}

export function captionSizeKey(id: string, compact: boolean): string {
  return `${id}\u0000${compact ? "compact" : "full"}`;
}

function measuredCaptionHeight(
  captionSizes: ReadonlyMap<string, CaptionSize>,
  id: string,
  compact: boolean,
  width: number,
): number | undefined {
  const entry = captionSizes.get(captionSizeKey(id, compact));
  if (entry === undefined || Math.abs(entry.width - width) > 1) return undefined;
  return entry.height;
}

export function captionRequiredHeight(
  model: ReturnType<typeof buildHistoryGraphModel>,
  captionSizes: ReadonlyMap<string, CaptionSize>,
  compact: boolean,
  width: number,
): number | null {
  const rowHeights = new Map<number, number>();
  for (const node of model.nodes) {
    const height = measuredCaptionHeight(captionSizes, node.event.id, compact, width);
    if (height === undefined) return null;
    rowHeights.set(node.row, Math.max(rowHeights.get(node.row) ?? 0, height));
  }
  return sumValues(rowHeights.values());
}

function captionRowMinimums(
  model: ReturnType<typeof buildHistoryGraphModel>,
  captionSizes: ReadonlyMap<string, CaptionSize>,
  compact: boolean,
  width: number,
): Map<number, number> {
  const minimums = new Map<number, number>();
  for (const node of model.nodes) {
    const height = measuredCaptionHeight(captionSizes, node.event.id, compact, width);
    if (height === undefined) continue;
    minimums.set(node.row, Math.max(minimums.get(node.row) ?? 0, height + CAPTION_ROW_INSET));
  }
  return minimums;
}

interface GraphSizingContext {
  readonly width: number;
  readonly height: number;
  readonly sizing: HorizontalSizing;
  readonly linkGap: number;
  readonly belowRows: ReadonlySet<number>;
}

export function graphSizingContext(
  model: ReturnType<typeof buildHistoryGraphModel>,
  area: ViewportArea,
): GraphSizingContext {
  const areaWidth = Math.max(200, Math.round(area.width || FALLBACK_WIDTH));
  const width = contentWidthForModel(model, areaWidth);
  const height = Math.max(160, Math.round(area.height || FALLBACK_HEIGHT));
  const sizing = horizontalSizing(model, width, height);
  const linkGap = clampNumber(Math.round(height * 0.04), 12, 26);
  const belowRows = belowCaptionRows(model, sizing.sideCaption);
  return { width, height, sizing, linkGap, belowRows };
}

function mapHeightsWithinCaptions(
  model: ReturnType<typeof buildHistoryGraphModel>,
  sizing: HorizontalSizing,
  height: number,
  belowExtras: ReadonlyMap<number, number>,
  linkGap: number,
  caps: ReadonlyMap<number, number>,
  minimums: ReadonlyMap<number, number>,
  mapHeights: ReadonlyMap<number, number>,
  captionSizes: ReadonlyMap<string, CaptionSize>,
  forceCompact: boolean,
): Map<number, number> {
  if (!sizing.sideCaption) return new Map(mapHeights);
  const compactCaptions = sizing.captionWidth < 125 || forceCompact;
  const captionMinimums = captionRowMinimums(
    model,
    captionSizes,
    compactCaptions,
    sizing.captionWidth,
  );
  const overflows = [...captionMinimums].some(
    ([row, minimum]) => minimum - CAPTION_ROW_INSET > (mapHeights.get(row) ?? 0) + 0.5,
  );
  if (!overflows) return new Map(mapHeights);
  // Small trees must keep their prior fit-to-pane geometry; large dense trees
  // reserve every measured side-caption height even when the sum exceeds the
  // pane so the History canvas becomes pannable instead of letting captions
  // spill over the next row.
  if (model.nodes.length < LARGE_GRAPH_THRESHOLD) {
    const rowCount = model.maxRow + 1;
    const availableRows = height - Math.max(0, rowCount - 1) * linkGap;
    if (sumValues(captionMinimums.values()) > availableRows) return new Map(mapHeights);
  }
  const raisedCaps = new Map(caps);
  const combinedMinimums = new Map(minimums);
  for (const [row, minimum] of captionMinimums) {
    raisedCaps.set(row, Math.max(raisedCaps.get(row) ?? Number.POSITIVE_INFINITY, minimum));
    combinedMinimums.set(row, Math.max(combinedMinimums.get(row) ?? 0, minimum));
  }
  return rowMapHeights(model, height, belowExtras, linkGap, raisedCaps, combinedMinimums);
}

function stackedCaptionExtras(
  model: ReturnType<typeof buildHistoryGraphModel>,
  sizing: HorizontalSizing,
  captionSizes: ReadonlyMap<string, CaptionSize>,
  forceCompact: boolean,
): Map<number, number> {
  const extras = new Map<number, number>();
  if (sizing.sideCaption) return extras;
  const baseline = belowExtra(sizing.nodeWidth);
  for (const node of model.nodes) {
    extras.set(node.row, baseline);
  }
  const compact = sizing.nodeWidth < 125 || forceCompact;
  for (const node of model.nodes) {
    const measured = measuredCaptionHeight(captionSizes, node.event.id, compact, sizing.nodeWidth);
    if (measured === undefined) continue;
    const required = measured + STACK_CAPTION_GAP + CAPTION_ROW_INSET;
    extras.set(node.row, Math.max(extras.get(node.row) ?? baseline, required));
  }
  return extras;
}

export function graphGeometry(
  model: ReturnType<typeof buildHistoryGraphModel>,
  area: ViewportArea,
  document: MoleculeDocument,
  linearFrameHeights: ReadonlyMap<string, number>,
  captionSizes: ReadonlyMap<string, CaptionSize>,
  forceCompact: boolean,
): GraphGeometry {
  const { width, height, sizing, linkGap, belowRows } = graphSizingContext(model, area);
  const belowExtras = stackedCaptionExtras(model, sizing, captionSizes, forceCompact);
  const resolvedLinearFrameHeights = mergedLinearFrameHeights(model, document, linearFrameHeights);
  const caps = rowCapHeights(model, sizing, document, resolvedLinearFrameHeights);
  const linearMinimums = linearRowMinimums(model, resolvedLinearFrameHeights);
  const baselineHeights = rowMapHeights(model, height, belowExtras, linkGap, caps, linearMinimums);
  const mapHeights = mapHeightsWithinCaptions(
    model,
    sizing,
    height,
    belowExtras,
    linkGap,
    caps,
    linearMinimums,
    baselineHeights,
    captionSizes,
    forceCompact,
  );
  const rows = rowGeometry(model, mapHeights, belowExtras, linkGap);
  const centerX = width / 2;
  const boxes = new Map<string, NodeBox>();
  for (const node of model.nodes) {
    const top = rows.tops.get(node.row) ?? 0;
    const allocated = mapHeights.get(node.row) ?? MIN_MAP_HEIGHT;
    const rowHeight = rows.heights.get(node.row) ?? allocated;
    const below = belowRows.has(node.row);
    boxes.set(
      node.event.id,
      nodeBoxFor(
        node,
        sizing,
        centerX,
        top,
        rowHeight,
        allocated,
        resolvedLinearFrameHeights.get(node.event.id),
        below,
        belowExtras.get(node.row) ?? 0,
        document,
        model.currentNodeId,
      ),
    );
  }
  return { width, height: rows.height, boxes, linkGap };
}

export function paneSizeFor(area: ViewportArea): HistoryViewportSize {
  return {
    width: Math.max(200, Math.round(area.width || FALLBACK_WIDTH)),
    height: Math.max(160, Math.round(area.height || FALLBACK_HEIGHT)),
  };
}
