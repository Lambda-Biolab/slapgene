/**
 * Pure rendering decisions for the graphical History view.
 *
 * The React view owns DOM measurement and painting; this module owns the
 * identity cache for the derived model/selection and the visibility budget
 * that defers large-graph map previews without removing any treeitem, caption
 * or keyboard target.
 */
import type { HistoryGraph } from "@slapgene/core";

import type { HistoryGraphNode, HistoryViewport, HistoryViewportSize } from "./history-graph-model";
import { buildHistoryGraphModel, historyOutputStateIdFor } from "./history-graph-model";
import type { GraphGeometry, NodeBox } from "./history-graph-geometry";

type HistoryGraphModel = ReturnType<typeof buildHistoryGraphModel>;

/** Stable room reserved above the viewport for selection legend/actions. */
export const SELECTION_OVERLAY_RESERVED_HEIGHT = 112;

/** Node count at which map previews switch from eager to visible-budget mount. */
const LARGE_GRAPH_PREVIEW_THRESHOLD = 12;

/** Maximum map previews mounted for a large graph at one viewport position. */
const LARGE_GRAPH_PREVIEW_BUDGET = 8;

interface SelectedHistoryGraph {
  readonly model: HistoryGraphModel;
  readonly selectedNode: HistoryGraphNode | undefined;
  readonly selectedOutputStateId: string | null;
}

interface ModelCacheEntry {
  readonly history: HistoryGraph;
  readonly eventId: string | null;
  readonly stateId: string | null;
  readonly model: HistoryGraphModel;
}

interface ResolvedCacheEntry {
  readonly history: HistoryGraph;
  readonly selectedId: string | null;
  readonly activeOutputSelection: string | null;
  readonly result: SelectedHistoryGraph;
}

interface SelectionInputs {
  readonly overrideEventId: string | null;
  readonly overrideStateId: string | null;
}

function sameResolvedEntry(
  entry: ResolvedCacheEntry | null,
  history: HistoryGraph,
  selectedId: string | null,
  activeOutputSelection: string | null,
): entry is ResolvedCacheEntry {
  if (entry === null) return false;
  return (
    entry.history === history &&
    entry.selectedId === selectedId &&
    entry.activeOutputSelection === activeOutputSelection
  );
}

function selectionInputs(
  history: HistoryGraph,
  selectedId: string | null,
  activeOutputSelection: string | null,
): SelectionInputs {
  if (selectedId === null) return { overrideEventId: null, overrideStateId: null };
  const selectedEvent = history.events.find((event) => event.id === selectedId);
  if (selectedEvent === undefined) {
    return { overrideEventId: null, overrideStateId: null };
  }
  const explicitStateId = historyOutputStateIdFor(history, selectedEvent, activeOutputSelection);
  const eligible =
    selectedEvent.id !== history.currentEventId &&
    selectedEvent.outputStateIds.length > 1 &&
    explicitStateId !== null;
  if (!eligible) return { overrideEventId: null, overrideStateId: null };
  return { overrideEventId: selectedEvent.id, overrideStateId: explicitStateId };
}

/**
 * Reuses the derived selected History graph while its inputs keep their
 * identity. Selecting a different ordinary event reuses the same layout model;
 * a new History object, or an explicit multi-output selection, rebuilds it.
 * Selected node/state lookup runs against the current model on every miss so
 * a previous selection can never leak across an event or history change.
 */
export class HistoryGraphModelCache {
  private modelEntry: ModelCacheEntry | null = null;
  private resolvedEntry: ResolvedCacheEntry | null = null;

  resolve(
    history: HistoryGraph,
    selectedId: string | null,
    activeOutputSelection: string | null,
  ): SelectedHistoryGraph {
    const resolved = this.resolvedEntry;
    if (sameResolvedEntry(resolved, history, selectedId, activeOutputSelection)) {
      return resolved.result;
    }
    const inputs = selectionInputs(history, selectedId, activeOutputSelection);
    const model = this.modelFor(history, inputs.overrideEventId, inputs.overrideStateId);
    const selectedNode =
      selectedId === null ? undefined : model.nodes.find((node) => node.event.id === selectedId);
    const selectedOutputStateId =
      selectedNode === undefined
        ? null
        : historyOutputStateIdFor(history, selectedNode.event, activeOutputSelection);
    const result = { model, selectedNode, selectedOutputStateId };
    this.resolvedEntry = { history, selectedId, activeOutputSelection, result };
    return result;
  }

  private modelFor(
    history: HistoryGraph,
    eventId: string | null,
    stateId: string | null,
  ): HistoryGraphModel {
    const cached = this.modelEntry;
    if (
      cached !== null &&
      cached.history === history &&
      cached.eventId === eventId &&
      cached.stateId === stateId
    ) {
      return cached.model;
    }
    const options =
      eventId === null || stateId === null
        ? undefined
        : { outputStateIdByEvent: { [eventId]: stateId } };
    const model = buildHistoryGraphModel(history, options);
    this.modelEntry = { history, eventId, stateId, model };
    return model;
  }
}

export function isLargeHistoryGraph(model: HistoryGraphModel): boolean {
  return model.nodes.length >= LARGE_GRAPH_PREVIEW_THRESHOLD;
}

function previewNodeAvailable(node: HistoryGraphNode, model: HistoryGraphModel): boolean {
  if (node.event.id === model.currentNodeId) return true;
  return node.resolvable && node.outputSnapshot !== null;
}

/**
 * The previews that must mount immediately: the live product map and the
 * selected event's own map. Every other large-graph map starts deferred.
 */
export function initialMountedPreviewIds(
  model: HistoryGraphModel,
  selectedId: string | null,
): ReadonlySet<string> {
  const ids = new Set<string>();
  ids.add(model.currentNodeId);
  if (selectedId !== null && model.nodes.some((node) => node.event.id === selectedId)) {
    ids.add(selectedId);
  }
  return ids;
}

function boxScreenRect(
  box: NodeBox,
  viewport: HistoryViewport,
): {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
} {
  const left = box.left * viewport.zoom + viewport.offsetX;
  const top = box.top * viewport.zoom + viewport.offsetY;
  return {
    left,
    top,
    right: left + box.width * viewport.zoom,
    bottom: top + box.height * viewport.zoom,
  };
}

function nodeScreenCenter(
  box: NodeBox,
  viewport: HistoryViewport,
): { readonly x: number; readonly y: number } {
  return {
    x: (box.left + box.width / 2) * viewport.zoom + viewport.offsetX,
    y: (box.top + box.height / 2) * viewport.zoom + viewport.offsetY,
  };
}

/**
 * The map previews to keep mounted for the current large-graph viewport.
 * Selection and the live product always stay mounted; the remaining budget
 * goes to available nodes nearest the viewport centre that intersect it.
 */
export function visiblePreviewNodeIds(args: {
  readonly model: HistoryGraphModel;
  readonly geometry: GraphGeometry;
  readonly viewport: HistoryViewport;
  readonly viewportSize: HistoryViewportSize;
  readonly selectedId: string | null;
  readonly budget?: number;
}): readonly string[] {
  const budget = Math.max(1, Math.floor(args.budget ?? LARGE_GRAPH_PREVIEW_BUDGET));
  const viewportCenter = {
    x: (args.viewportSize.width / 2 - args.viewport.offsetX) / args.viewport.zoom,
    y: (args.viewportSize.height / 2 - args.viewport.offsetY) / args.viewport.zoom,
  };
  const knownIds = new Set(args.model.nodes.map((node) => node.event.id));
  const chosen: string[] = [];
  const add = (id: string): void => {
    if (chosen.length < budget && !chosen.includes(id)) chosen.push(id);
  };
  add(args.model.currentNodeId);
  if (args.selectedId !== null && knownIds.has(args.selectedId)) add(args.selectedId);
  const candidates = args.model.nodes
    .filter((node) => previewNodeAvailable(node, args.model))
    .flatMap((node, order) => {
      const id = node.event.id;
      if (chosen.includes(id)) return [];
      const box = args.geometry.boxes.get(id);
      if (box === undefined) return [];
      const rect = boxScreenRect(box, args.viewport);
      const intersects =
        rect.left < args.viewportSize.width &&
        rect.right > 0 &&
        rect.top < args.viewportSize.height &&
        rect.bottom > 0;
      if (!intersects) return [];
      const center = nodeScreenCenter(box, args.viewport);
      return [
        {
          id,
          order,
          distance:
            Math.abs(center.x - args.viewportSize.width / 2) +
            Math.abs(center.y - args.viewportSize.height / 2),
          contentDistance:
            Math.abs(box.left + box.width / 2 - viewportCenter.x) +
            Math.abs(box.top + box.height / 2 - viewportCenter.y),
        },
      ];
    })
    .sort(
      (left, right) =>
        left.distance - right.distance ||
        left.contentDistance - right.contentDistance ||
        left.order - right.order,
    );
  for (const candidate of candidates) add(candidate.id);
  return chosen;
}
