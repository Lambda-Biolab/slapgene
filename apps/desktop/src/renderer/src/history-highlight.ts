/**
 * Session store for History Colors on the live map.
 *
 * A selected History event colours the regions its typed operation replaced and
 * inserted. The graph draws them on its own static maps; this store carries the
 * same layers to the live OVE surface so Map and Sequence show them too. It is
 * deliberately not document state: nothing here writes residues, a revision,
 * History or save bytes, and the entries are scoped per document so two panes
 * can never borrow each other's highlight.
 *
 * The store is written by `ViewPanel` (which always sees the shell's selection)
 * and read by `OveSurface` (which owns the mounted handle).
 */
import type { HistoryGraph, MoleculeDocument, Span } from "@slapgene/core";
import {
  highlightLayersFromSpans,
  strictHighlightLayersFromSpans,
  type OveHighlightLayer,
} from "@slapgene/ove-adapter";
import { tokenValue } from "@slapgene/ui";

import { projectHistoryContributionEvent } from "./history-contributions";
import { buildHistoryGraphModel, liveHistoryStateId } from "./history-graph-model";
import type { EntityRef } from "./tables";

/** One document's current highlight: the event and its drawable layers. */
export interface HistoryHighlightEntry {
  readonly eventId: string;
  readonly layers: readonly OveHighlightLayer[];
}

/**
 * Resolve a design token as a theme-following CSS value with its light value as
 * the fallback. The OVE renderer paints both SVG `fill` and linear-row
 * `background` from the layer colour, so `var()` follows the active
 * `data-theme` instead of freezing the light palette at module load.
 */
function themedToken(token: string): string {
  return `var(${token}, ${tokenValue(token)})`;
}

/**
 * The two History Colors tokens, read from the design-token module rather than
 * written as literals: `danger` is the replaced/removed extent and `accent` the
 * inserted material. The legend names both, so colour is never the only carrier
 * of meaning.
 */
export const HISTORY_REPLACED_COLOR = themedToken("--og-color-danger");
export const HISTORY_INSERTED_COLOR = themedToken("--og-color-accent");

const REPLACED_STYLE = {
  color: HISTORY_REPLACED_COLOR,
  className: "history-color--replaced",
} as const;
const INSERTED_STYLE = {
  color: HISTORY_INSERTED_COLOR,
  className: "history-color--inserted",
} as const;
/**
 * Typed contribution regions reuse the two existing History Colors tokens:
 * source (input) regions use the removed red token and product (output) regions
 * the inserted blue token. The v2 contract calls these independent input and
 * output region sets, not a replaced/inserted rewrite, so the projection keeps
 * the arrays separate and the legend names them by their recorded role.
 */
const CONTRIBUTION_INPUT_STYLE = REPLACED_STYLE;
const CONTRIBUTION_OUTPUT_STYLE = INSERTED_STYLE;

function layersFor(
  spans: readonly Span[],
  length: number,
  style: typeof REPLACED_STYLE | typeof INSERTED_STYLE,
): readonly OveHighlightLayer[] {
  if (spans.length === 0) return [];
  return highlightLayersFromSpans(spans, length, style);
}

function strictLayersForSpans(
  spans: readonly Span[],
  length: number,
  style: typeof REPLACED_STYLE | typeof INSERTED_STYLE,
): readonly OveHighlightLayer[] {
  const ranges = spans.filter((span) => span.kind === "range");
  if (ranges.length === 0) return [];
  return strictHighlightLayersFromSpans(ranges, length, style);
}

/**
 * The live map's highlight for the current shell selection.
 *
 * Returns null when the selection is not a History event of this document, so
 * the caller clears the entry instead of re-drawing a stale one. The layered
 * regions are only valid on the live map when the selected event produced the
 * live state; an ancestor selection keeps its colours on the graph maps and
 * returns an empty layer list here.
 */
export function historyHighlightForSelection(
  selection: EntityRef | null,
  document: MoleculeDocument | null,
  history: HistoryGraph | null,
): HistoryHighlightEntry | null {
  if (selection === null || selection.kind !== "history") return null;
  if (document === null || history === null) return null;
  const model = buildHistoryGraphModel(history);
  const node = model.nodes.find((candidate) => candidate.event.id === selection.id);
  if (node === undefined) return null;
  if (node.highlight === null) return { eventId: node.event.id, layers: [] };
  const liveStateId = liveHistoryStateId(history, document);
  if (liveStateId === null || !node.event.outputStateIds.includes(liveStateId)) {
    return { eventId: node.event.id, layers: [] };
  }
  const length = document.residues.length;
  return {
    eventId: node.event.id,
    layers: [
      ...layersFor(node.highlight.product.replaced, length, REPLACED_STYLE),
      ...layersFor(node.highlight.product.inserted, length, INSERTED_STYLE),
    ],
  };
}

interface ContributionStateLayers {
  readonly stateId: string;
  readonly layers: readonly OveHighlightLayer[];
}

/**
 * Typed contribution layers keyed by state identity, never by a
 * `documentId\0revision` key: two branches may share a document revision while
 * differing by `stateId`. Only strict recorded spans on available snapshot
 * states produce layers; null, unavailable, unknown, transform and missing
 * states produce none. Recorded order and overlaps are preserved, carets stay
 * anchors, and the output state named by each contribution decides its output
 * coordinate axis.
 */
export function historyContributionLayersByState(
  history: HistoryGraph,
  eventId: string,
): readonly ContributionStateLayers[] {
  const projected = projectHistoryContributionEvent(history, eventId);
  if (projected === null) return [];
  const grouped = new Map<string, OveHighlightLayer[]>();
  const append = (
    state: {
      readonly availability: string;
      readonly stateId: string;
      readonly residueLength: number | null;
    },
    spans: readonly Span[],
    style: typeof REPLACED_STYLE | typeof INSERTED_STYLE,
  ): void => {
    if (state.availability !== "available" || state.residueLength === null) return;
    const layers = strictLayersForSpans(spans, state.residueLength, style);
    if (layers.length === 0) return;
    const current = grouped.get(state.stateId) ?? [];
    current.push(...layers);
    grouped.set(state.stateId, current);
  };
  for (const occurrence of projected.occurrences) {
    const contribution = occurrence.contribution;
    if (contribution.kind !== "recorded") continue;
    append(occurrence.state, contribution.inputSpans, CONTRIBUTION_INPUT_STYLE);
    if (contribution.outputState !== null) {
      append(contribution.outputState, contribution.outputSpans, CONTRIBUTION_OUTPUT_STYLE);
    }
  }
  return [...grouped.entries()].map(([stateId, layers]) => ({ stateId, layers }));
}

/**
 * The live map's typed contribution highlight for the selected event.
 *
 * Layers apply only when the selected event names the live state by exact
 * `stateId`, and only for recorded contributions that name that output state.
 * An ancestor selection, another output of the same event, a shared document
 * revision or an unavailable product state never borrows another state's
 * coordinates.
 */
export function historyContributionHighlightForSelection(
  selection: EntityRef | null,
  liveStateId: string | null,
  history: HistoryGraph | null,
): HistoryHighlightEntry | null {
  if (selection === null || selection.kind !== "history") return null;
  if (liveStateId === null || history === null) return null;
  const projected = projectHistoryContributionEvent(history, selection.id);
  if (projected === null) return null;
  const producesLiveState = projected.outputStates.some((state) => state.stateId === liveStateId);
  if (!producesLiveState) return { eventId: projected.eventId, layers: [] };
  const layers =
    historyContributionLayersByState(history, projected.eventId).find(
      (entry) => entry.stateId === liveStateId,
    )?.layers ?? [];
  return { eventId: projected.eventId, layers };
}

function sameLayers(
  left: readonly OveHighlightLayer[],
  right: readonly OveHighlightLayer[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((layer, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      layer.start === other.start &&
      layer.end === other.end &&
      layer.color === other.color &&
      layer.className === other.className
    );
  });
}

class HistoryHighlightStore {
  private entries = new Map<string, HistoryHighlightEntry>();
  private listeners = new Set<(documentId: string) => void>();

  subscribe = (listener: (documentId: string) => void): (() => void) => {
    this.listeners.add(listener);
    return (): void => {
      this.listeners.delete(listener);
    };
  };

  /** The layers the live surface of this document should draw. */
  layersFor(documentId: string): readonly OveHighlightLayer[] {
    return this.entries.get(documentId)?.layers ?? [];
  }

  eventIdFor(documentId: string): string | null {
    return this.entries.get(documentId)?.eventId ?? null;
  }

  /** Set one document's highlight; a no-op when the value did not change. */
  apply(documentId: string, eventId: string, layers: readonly OveHighlightLayer[]): void {
    const previous = this.entries.get(documentId);
    if (
      previous !== undefined &&
      previous.eventId === eventId &&
      sameLayers(previous.layers, layers)
    ) {
      return;
    }
    this.entries.set(documentId, { eventId, layers });
    for (const listener of this.listeners) listener(documentId);
  }

  /** Drop one document's highlight (selection cleared or moved to another entity). */
  clear(documentId: string): void {
    if (!this.entries.delete(documentId)) return;
    for (const listener of this.listeners) listener(documentId);
  }

  /** Test-only reset so one case cannot inherit another's session state. */
  reset(): void {
    const documents = [...this.entries.keys()];
    this.entries.clear();
    for (const documentId of documents) {
      for (const listener of this.listeners) listener(documentId);
    }
  }
}

/** The renderer's one History Colors store; session-scoped, not persisted. */
export const historyHighlights = new HistoryHighlightStore();
