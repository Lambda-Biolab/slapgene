/**
 * History Actions model for reversible display controls.
 *
 * Only Hide Selected Operation Plus Ancestors and Show Entire History are
 * modelled here. Retention, trim and erase are separate destructive features
 * outside this slice. Both actions change only the session display state; the
 * History payload, document revision, dirty/undo/redo state and saved bytes
 * are never inputs to a mutation.
 */
import type { HistoryGraph } from "@slapgene/core";
import type {
  HistoryDisplayScope,
  HistoryDisplayState,
  HistoryVisibility,
} from "./history-display-state";
import {
  hiddenEventIdsFor,
  hideSelectedOperationPlusAncestors,
  historyVisibilityForDisplay,
  showEntireHistory,
} from "./history-display-state";

export interface HistoryActionContext {
  readonly history: HistoryGraph | null;
  readonly selectedEventId: string | null;
  readonly display: HistoryDisplayState;
  readonly scope: HistoryDisplayScope;
  readonly isProject?: boolean;
  readonly canUndoManagement?: boolean;
  readonly canRedoManagement?: boolean;
}

type HistoryActionId =
  | "hide-selected-ancestors"
  | "show-entire"
  | "trim-history"
  | "erase-selected-ancestors"
  | "erase-all"
  | "undo-management"
  | "redo-management";

export type HistoryManagementRequest =
  | { readonly action: "trim-history"; readonly ancestorLevels: number }
  | { readonly action: "erase-selected-ancestors"; readonly eventId: string }
  | { readonly action: "erase-all" }
  | { readonly action: "undo-management" }
  | { readonly action: "redo-management" };

export type HistoryManagementOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

export interface HistoryActionItem {
  readonly id: HistoryActionId;
  readonly label: string;
  readonly enabled: boolean;
  readonly reason: string | null;
}

const HIDE_SELECTED_LABEL = "Hide Selected Operation Plus Ancestors";
const SHOW_ENTIRE_LABEL = "Show Entire History";

function selectionReason(context: HistoryActionContext): string | null {
  if (context.history === null) return "This document has no History graph";
  if (context.selectedEventId === null) {
    return "Select a History operation to hide it and its ancestors";
  }
  return context.history.events.some((event) => event.id === context.selectedEventId)
    ? null
    : "The selected History operation is not in this graph";
}

function showEntireReason(context: HistoryActionContext): string | null {
  if (context.history === null) return "This document has no History graph";
  return hiddenEventIdsFor(context.display, context.scope).length === 0
    ? "All History operations are already shown"
    : null;
}

function projectReason(context: HistoryActionContext): string | null {
  return context.isProject ? null : "History management is only available for SlapGene projects";
}

function managementUndoReason(context: HistoryActionContext, undo: boolean): string | null {
  const unavailable = projectReason(context);
  if (unavailable !== null) return unavailable;
  const canRun = undo ? context.canUndoManagement === true : context.canRedoManagement === true;
  if (canRun) return null;
  return undo
    ? "There is no History-management action to undo"
    : "There is no History-management action to redo";
}

/** The two reversible History display actions for the current selection. */
export function historyActionItems(context: HistoryActionContext): readonly HistoryActionItem[] {
  const hideReason = selectionReason(context);
  const showReason = showEntireReason(context);
  const project = projectReason(context);
  const eraseSelectionReason = hideReason ?? project;
  const eraseAllReason =
    project ?? (context.history === null ? "This document has no History graph" : null);
  return [
    {
      id: "hide-selected-ancestors",
      label: HIDE_SELECTED_LABEL,
      enabled: hideReason === null,
      reason: hideReason,
    },
    {
      id: "show-entire",
      label: SHOW_ENTIRE_LABEL,
      enabled: showReason === null,
      reason: showReason,
    },
    {
      id: "trim-history",
      label: "Trim History to Depth…",
      enabled: project === null && context.history !== null,
      reason: project ?? (context.history === null ? "This document has no History graph" : null),
    },
    {
      id: "erase-selected-ancestors",
      label: "Erase Selected Operation Plus Ancestors…",
      enabled: eraseSelectionReason === null,
      reason: eraseSelectionReason,
    },
    {
      id: "erase-all",
      label: "Erase All History…",
      enabled: eraseAllReason === null,
      reason: eraseAllReason,
    },
    {
      id: "undo-management",
      label: "Undo History Management",
      enabled: managementUndoReason(context, true) === null,
      reason: managementUndoReason(context, true),
    },
    {
      id: "redo-management",
      label: "Redo History Management",
      enabled: managementUndoReason(context, false) === null,
      reason: managementUndoReason(context, false),
    },
  ];
}

/** Apply one display action, returning only the next display state. */
export function applyHistoryAction(
  context: HistoryActionContext,
  actionId: HistoryActionItem["id"],
): HistoryDisplayState {
  const item = historyActionItems(context).find((candidate) => candidate.id === actionId);
  if (item === undefined || !item.enabled) return context.display;
  if (
    actionId === "hide-selected-ancestors" &&
    context.history !== null &&
    context.selectedEventId !== null
  ) {
    return hideSelectedOperationPlusAncestors(
      context.display,
      context.history,
      context.scope,
      context.selectedEventId,
    );
  }
  return actionId === "show-entire"
    ? showEntireHistory(context.display, context.scope)
    : context.display;
}

/** The pane's current visibility projection for the action context. */
export function historyActionVisibility(context: HistoryActionContext): HistoryVisibility {
  if (context.history === null) {
    return { hiddenEventIds: [], visibleEventIds: [], visibleEdges: [] };
  }
  return historyVisibilityForDisplay(context.display, context.history, context.scope);
}
