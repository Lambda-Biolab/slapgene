/**
 * Reversible, session-only History visibility state.
 *
 * Hidden operations are scoped by document and pane so two panes can show
 * different branches of the same History graph. This module only reads the
 * History graph and returns a new immutable display state: it never edits the
 * graph, document revision, dirty flag, undo/redo history or any saved bytes.
 */
import type { HistoryGraph } from "@slapgene/core";

export interface HistoryDisplayScope {
  readonly documentId: string;
  readonly paneId: string;
}

export interface HistoryDisplayState {
  readonly panes: readonly {
    readonly scope: HistoryDisplayScope;
    readonly hiddenEventIds: readonly string[];
  }[];
}

export interface HistoryVisibility {
  readonly hiddenEventIds: readonly string[];
  readonly visibleEventIds: readonly string[];
  readonly visibleEdges: readonly {
    readonly parentId: string;
    readonly childId: string;
  }[];
}

export function emptyHistoryDisplayState(): HistoryDisplayState {
  return { panes: [] };
}

function scopeKey(scope: HistoryDisplayScope): string {
  return `${scope.documentId}\u0000${scope.paneId}`;
}

function sortedUnique(ids: Iterable<string>): readonly string[] {
  return [...new Set(ids)].sort();
}

/** Hidden event IDs recorded for one document and pane, in stable order. */
export function hiddenEventIdsFor(
  state: HistoryDisplayState,
  scope: HistoryDisplayScope,
): readonly string[] {
  const key = scopeKey(scope);
  const pane = state.panes.find((candidate) => scopeKey(candidate.scope) === key);
  return pane === undefined ? [] : [...pane.hiddenEventIds];
}

function replaceScopeHidden(
  state: HistoryDisplayState,
  scope: HistoryDisplayScope,
  hiddenEventIds: readonly string[],
): HistoryDisplayState {
  const key = scopeKey(scope);
  const remaining = state.panes.filter((pane) => scopeKey(pane.scope) !== key);
  if (hiddenEventIds.length === 0) {
    return { panes: remaining };
  }
  return {
    panes: [
      ...remaining,
      { scope: { documentId: scope.documentId, paneId: scope.paneId }, hiddenEventIds },
    ],
  };
}

function ancestryClosure(history: HistoryGraph, eventId: string): readonly string[] {
  const byId = new Map(history.events.map((event) => [event.id, event] as const));
  if (!byId.has(eventId)) return [];
  const hidden = new Set<string>();
  const pending = [eventId];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || hidden.has(current)) continue;
    const event = byId.get(current);
    if (event === undefined) continue;
    hidden.add(current);
    for (const parentId of event.parents) {
      if (!hidden.has(parentId)) pending.push(parentId);
    }
  }
  return sortedUnique(hidden);
}

function childIndex(history: HistoryGraph): ReadonlyMap<string, Set<string>> {
  const children = new Map<string, Set<string>>();
  const add = (parentId: string, childId: string): void => {
    const existing = children.get(parentId) ?? new Set<string>();
    existing.add(childId);
    children.set(parentId, existing);
  };
  for (const event of history.events) {
    for (const childId of event.children) add(event.id, childId);
    for (const parentId of event.parents) add(parentId, event.id);
  }
  return children;
}

function retainNeededAncestors(
  history: HistoryGraph,
  hidden: Set<string>,
  ancestors: readonly string[],
): void {
  const children = childIndex(history);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of ancestors) {
      if (!hidden.has(id)) continue;
      const childIds = children.get(id);
      if (childIds === undefined) continue;
      if ([...childIds].some((childId) => !hidden.has(childId))) {
        hidden.delete(id);
        changed = true;
      }
    }
  }
}

/**
 * Hide the selected operation and its exclusive ancestors while retaining any
 * shared ancestor still needed by a surviving visible branch. Descendants and
 * independent branches remain visible, and `historyVisibility` omits every edge
 * to a hidden event, so no dangling edge remains. The selection is a no-op when
 * the event is not in the graph.
 */
export function hideSelectedOperationPlusAncestors(
  state: HistoryDisplayState,
  history: HistoryGraph,
  scope: HistoryDisplayScope,
  eventId: string,
): HistoryDisplayState {
  const closure = ancestryClosure(history, eventId);
  if (closure.length === 0) return state;
  const hidden = new Set([...hiddenEventIdsFor(state, scope), ...closure]);
  retainNeededAncestors(
    history,
    hidden,
    closure.filter((id) => id !== eventId),
  );
  return replaceScopeHidden(state, scope, sortedUnique(hidden));
}

/** Clear the pane's hidden set so every node and edge is visible again. */
export function showEntireHistory(
  state: HistoryDisplayState,
  scope: HistoryDisplayScope,
): HistoryDisplayState {
  if (hiddenEventIdsFor(state, scope).length === 0) return state;
  return replaceScopeHidden(state, scope, []);
}

/** Filter the graph's events and parent edges by hidden event IDs. */
export function historyVisibility(
  history: HistoryGraph,
  hiddenEventIds: readonly string[],
): HistoryVisibility {
  const hidden = new Set(hiddenEventIds);
  const visible = new Set<string>();
  const visibleEventIds: string[] = [];
  for (const event of history.events) {
    if (hidden.has(event.id)) continue;
    visible.add(event.id);
    visibleEventIds.push(event.id);
  }
  const visibleEdges: { readonly parentId: string; readonly childId: string }[] = [];
  for (const event of history.events) {
    if (!visible.has(event.id)) continue;
    for (const parentId of event.parents) {
      if (visible.has(parentId)) visibleEdges.push({ parentId, childId: event.id });
    }
  }
  return {
    hiddenEventIds: sortedUnique(hiddenEventIds),
    visibleEventIds,
    visibleEdges,
  };
}

/** The current pane's visibility projection without mutating any state. */
export function historyVisibilityForDisplay(
  state: HistoryDisplayState,
  history: HistoryGraph,
  scope: HistoryDisplayScope,
): HistoryVisibility {
  return historyVisibility(history, hiddenEventIdsFor(state, scope));
}
