import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { HistoryEvent, HistoryGraph } from "@slapgene/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HistoryActionsMenu } from "../../src/renderer/src/components/HistoryActionsMenu";
import {
  applyHistoryAction,
  historyActionItems,
  historyActionVisibility,
  type HistoryActionContext,
} from "../../src/renderer/src/history-actions-model";
import {
  emptyHistoryDisplayState,
  hiddenEventIdsFor,
  hideSelectedOperationPlusAncestors,
  historyVisibility,
  historyVisibilityForDisplay,
  showEntireHistory,
  type HistoryDisplayScope,
  type HistoryDisplayState,
} from "../../src/renderer/src/history-display-state";

const TIMESTAMP = "2026-01-02T03:04:05.000Z";

const DOCUMENT = {
  schemaVersion: 1,
  documentId: "doc-1",
  revision: 0,
  name: "fixture",
  molecule: "dna",
  topology: "linear",
  strandedness: "double",
  residues: "ACGT",
  features: [],
  primers: [],
  translations: [],
  editMarkers: [],
  methylation: { dam: false, dcm: false, ecoki: false },
  metadata: {},
  provenance: [],
} as const;

function event(id: string, parents: readonly string[], children: readonly string[]): HistoryEvent {
  return {
    id,
    branchId: "branch-1",
    parents,
    children,
    operation: {
      operationId: `${id}-operation`,
      label: id,
      parameters: {},
      execution: parents.length === 0 ? { kind: "root" } : { kind: "unavailable", reason: null },
    },
    author: "Ada",
    timestamp: TIMESTAMP,
    revision: 0,
    inputs: parents.map((parentId, index) => ({
      occurrenceId: `${id}-occurrence-${String(index)}`,
      stateId: `${parentId}-state`,
      sourceId: "source-main",
      revision: 0,
      role: null,
      contribution: null,
    })),
    outputStateIds: [`${id}-state`],
    legacyBlocks: [],
  };
}

function branchingGraph(): HistoryGraph {
  const specs: readonly (readonly [string, readonly string[], readonly string[]])[] = [
    ["root", [], ["left", "right"]],
    ["left", ["root"], ["selected"]],
    ["selected", ["left"], ["middle"]],
    ["middle", ["selected"], ["leaf"]],
    ["leaf", ["middle"], []],
    ["right", ["root"], []],
  ];
  const states = specs.map(([id]) => ({
    kind: "snapshot" as const,
    availability: "available" as const,
    stateId: `${id}-state`,
    sourceId: "source-main",
    documentId: DOCUMENT.documentId,
    revision: 0,
    document: DOCUMENT,
  }));
  const events = specs.map(([id, parents, children]) => event(id, parents, children));
  return {
    schemaVersion: 2,
    documentId: "doc-1",
    states,
    events,
    branches: [{ id: "branch-1", name: "main", headEventId: "leaf", createdAt: TIMESTAMP }],
    currentBranchId: "branch-1",
    currentEventId: "leaf",
    currentStateId: "leaf-state",
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

const PRIMARY: HistoryDisplayScope = { documentId: "doc-1", paneId: "primary" };
const SECONDARY: HistoryDisplayScope = { documentId: "doc-1", paneId: "secondary" };
const OTHER_DOCUMENT: HistoryDisplayScope = { documentId: "doc-2", paneId: "primary" };

function edges(history: HistoryGraph): readonly string[] {
  return history.events.flatMap((child) =>
    child.parents.map((parentId) => `${parentId}->${child.id}`),
  );
}

describe("History display state", () => {
  it("hides the selected operation and exclusive ancestors without dropping descendants or branches", () => {
    const history = branchingGraph();
    const initial = emptyHistoryDisplayState();
    const hidden = hideSelectedOperationPlusAncestors(initial, history, PRIMARY, "selected");

    expect(hiddenEventIdsFor(hidden, PRIMARY)).toEqual(["left", "selected"]);
    const visibility = historyVisibilityForDisplay(hidden, history, PRIMARY);
    expect(visibility.hiddenEventIds).toEqual(["left", "selected"]);
    expect(visibility.visibleEventIds).toEqual(["root", "middle", "leaf", "right"]);
    expect(visibility.visibleEdges).toEqual([
      { parentId: "middle", childId: "leaf" },
      { parentId: "root", childId: "right" },
    ]);
    expect(hiddenEventIdsFor(initial, PRIMARY)).toEqual([]);
  });

  it("retains a shared root needed by an independent branch with no dangling edge", () => {
    const history = branchingGraph();
    const hidden = hideSelectedOperationPlusAncestors(
      emptyHistoryDisplayState(),
      history,
      PRIMARY,
      "selected",
    );
    const visibility = historyVisibilityForDisplay(hidden, history, PRIMARY);

    // Root supports the independent right branch, so it must stay visible.
    expect(visibility.hiddenEventIds).toEqual(["left", "selected"]);
    expect(visibility.visibleEventIds).toContain("root");
    expect(visibility.visibleEventIds).toContain("right");
    expect(visibility.visibleEdges).toContainEqual({ parentId: "root", childId: "right" });
    expect(visibility.visibleEdges).not.toContainEqual({ parentId: "root", childId: "left" });

    const visible = new Set(visibility.visibleEventIds);
    for (const edge of visibility.visibleEdges) {
      expect(visible.has(edge.parentId)).toBe(true);
      expect(visible.has(edge.childId)).toBe(true);
    }
  });

  it("is scope-isolated per document and pane and reverses with Show Entire History", () => {
    const history = branchingGraph();
    const initial = emptyHistoryDisplayState();
    const primaryHidden = hideSelectedOperationPlusAncestors(initial, history, PRIMARY, "selected");
    const bothHidden = hideSelectedOperationPlusAncestors(
      primaryHidden,
      history,
      SECONDARY,
      "right",
    );
    expect(hiddenEventIdsFor(bothHidden, PRIMARY)).toEqual(["left", "selected"]);
    expect(hiddenEventIdsFor(bothHidden, SECONDARY)).toEqual(["right"]);
    expect(hiddenEventIdsFor(bothHidden, OTHER_DOCUMENT)).toEqual([]);
    expect(hiddenEventIdsFor(primaryHidden, SECONDARY)).toEqual([]);

    const restoredPrimary = showEntireHistory(bothHidden, PRIMARY);
    expect(hiddenEventIdsFor(restoredPrimary, PRIMARY)).toEqual([]);
    expect(hiddenEventIdsFor(restoredPrimary, SECONDARY)).toEqual(["right"]);
    expect(historyVisibilityForDisplay(restoredPrimary, history, PRIMARY)).toEqual(
      historyVisibility(history, []),
    );

    const restoredAll = showEntireHistory(restoredPrimary, SECONDARY);
    expect(restoredAll).toEqual(emptyHistoryDisplayState());
    expect(historyVisibilityForDisplay(restoredAll, history, PRIMARY).visibleEventIds).toEqual(
      history.events.map((entry) => entry.id),
    );
    expect(historyVisibilityForDisplay(restoredAll, history, PRIMARY).visibleEdges).toEqual(
      history.events.flatMap((child) =>
        child.parents.map((parentId) => ({ parentId, childId: child.id })),
      ),
    );
  });

  it("is idempotent for a missing selection and returns a new immutable state", () => {
    const history = branchingGraph();
    const initial = deepFreeze(emptyHistoryDisplayState());
    expect(hideSelectedOperationPlusAncestors(initial, history, PRIMARY, "missing")).toBe(initial);
    const hidden = hideSelectedOperationPlusAncestors(initial, history, PRIMARY, "right");
    const again = hideSelectedOperationPlusAncestors(hidden, history, PRIMARY, "right");
    expect(hiddenEventIdsFor(again, PRIMARY)).toEqual(["right"]);
    expect(hiddenEventIdsFor(hidden, PRIMARY)).toEqual(["right"]);
    expect(showEntireHistory(emptyHistoryDisplayState(), PRIMARY)).toEqual(
      emptyHistoryDisplayState(),
    );
  });

  it("never mutates the History payload or unrelated document state", () => {
    const history = branchingGraph();
    const state = emptyHistoryDisplayState();
    const before = JSON.stringify(history);
    const protectedDocumentState = deepFreeze({
      documentId: "doc-1",
      revision: 7,
      dirty: true,
      undoDepth: 2,
      redoDepth: 1,
      savedBytes: "previous .dna bytes",
      fileStorage: { path: "memory-only", bytes: "previous .dna bytes" },
    });
    const beforeProtected = JSON.stringify(protectedDocumentState);

    const context: HistoryActionContext = {
      history,
      selectedEventId: "selected",
      display: state,
      scope: PRIMARY,
    };
    const hidden = applyHistoryAction(context, "hide-selected-ancestors");
    const shown = applyHistoryAction({ ...context, display: hidden }, "show-entire");

    expect(JSON.stringify(history)).toBe(before);
    expect(JSON.stringify(protectedDocumentState)).toBe(beforeProtected);
    expect(hiddenEventIdsFor(shown, PRIMARY)).toEqual([]);
    expect(historyVisibility(history, []).visibleEdges).toEqual(
      history.events.flatMap((child) =>
        child.parents.map((parentId) => ({ parentId, childId: child.id })),
      ),
    );
    expect(edges(history)).toHaveLength(5);
  });
});

describe("History Actions model and menu", () => {
  it("enables Hide only with a selected operation and Show only with hidden events", () => {
    const history = branchingGraph();
    const empty = emptyHistoryDisplayState();
    const none = historyActionItems({
      history,
      selectedEventId: null,
      display: empty,
      scope: PRIMARY,
    });
    expect(none.slice(0, 2).map((item) => [item.label, item.enabled])).toEqual([
      ["Hide Selected Operation Plus Ancestors", false],
      ["Show Entire History", false],
    ]);
    expect(none.slice(2).every((item) => !item.enabled)).toBe(true);
    expect(none[0]?.reason).toContain("Select a History operation");
    expect(none[1]?.reason).toContain("already shown");

    const selected = historyActionItems({
      history,
      selectedEventId: "selected",
      display: empty,
      scope: PRIMARY,
    });
    expect(selected.slice(0, 2).map((item) => item.enabled)).toEqual([true, false]);

    const hidden = applyHistoryAction(
      { history, selectedEventId: "selected", display: empty, scope: PRIMARY },
      "hide-selected-ancestors",
    );
    const withHidden = historyActionItems({
      history,
      selectedEventId: "missing",
      display: hidden,
      scope: PRIMARY,
    });
    expect(withHidden.slice(0, 2).map((item) => item.enabled)).toEqual([false, true]);
    expect(withHidden[0]?.reason).toContain("not in this graph");
  });

  it("applies actions only as display state and reports visibility counts", () => {
    const history = branchingGraph();
    const initial = emptyHistoryDisplayState();
    const context: HistoryActionContext = {
      history,
      selectedEventId: "selected",
      display: initial,
      scope: PRIMARY,
    };
    const hiddenContext: HistoryActionContext = {
      ...context,
      display: applyHistoryAction(context, "hide-selected-ancestors"),
    };
    const visibility = historyActionVisibility(hiddenContext);
    expect(visibility.hiddenEventIds).toEqual(["left", "selected"]);
    expect(visibility.visibleEventIds).toEqual(["root", "middle", "leaf", "right"]);

    const disabled = applyHistoryAction(
      { ...context, selectedEventId: null },
      "hide-selected-ancestors",
    );
    expect(disabled).toBe(initial);
    const shown = applyHistoryAction(hiddenContext, "show-entire");
    expect(hiddenEventIdsFor(shown, PRIMARY)).toEqual([]);
  });

  it("renders accessible menu items with enabled and disabled states", () => {
    const history = branchingGraph();
    const initial: HistoryDisplayState = emptyHistoryDisplayState();
    const markup = renderToStaticMarkup(
      createElement(HistoryActionsMenu, {
        context: {
          history,
          selectedEventId: "selected",
          display: initial,
          scope: PRIMARY,
        },
      }),
    );
    expect(markup).toContain('role="menu"');
    expect(markup).toContain('aria-label="History Actions"');
    expect(markup).toContain("Hide Selected Operation Plus Ancestors");
    expect(markup).toContain("Show Entire History");
    expect(markup.match(/role="menuitem"/g)).toHaveLength(7);
    expect(markup.match(/tabindex="-1"/g)).toHaveLength(7);
    expect(markup).toContain('data-testid="history-action-hide-selected-ancestors"');
    expect(markup).toContain('data-testid="history-action-show-entire"');
    expect(markup).toContain('data-visible-events="6"');
    expect(markup).toContain('data-hidden-events="0"');

    const hidden = hideSelectedOperationPlusAncestors(initial, history, PRIMARY, "selected");
    const hiddenMarkup = renderToStaticMarkup(
      createElement(HistoryActionsMenu, {
        context: {
          history,
          selectedEventId: "selected",
          display: hidden,
          scope: PRIMARY,
        },
      }),
    );
    expect(hiddenMarkup).toContain('data-visible-events="4"');
    expect(hiddenMarkup).toContain('data-hidden-events="2"');
    expect(markup).toContain('aria-disabled="true"');
    expect(markup).toContain('aria-disabled="false"');
    const showItem = /<button[^>]*data-testid="history-action-show-entire"[^>]*>/u.exec(
      markup,
    )?.[0];
    expect(showItem).toContain('title="All History operations are already shown"');
  });

  it("styles History actions, text and print controls as 24px targets with focus cues", () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(
      path.resolve(testDir, "../../src/renderer/src/styles.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const rules = new Map<string, string>();
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      const selectors = match[1] ?? "";
      const declarations = match[2] ?? "";
      for (const selector of selectors.split(",")) {
        const key = selector.replace(/\s+/gu, " ").trim();
        if (key.length > 0 && !rules.has(key)) rules.set(key, declarations);
      }
    }
    for (const selector of [
      ".view-panel__mode-toggle",
      ".history-toggle",
      ".history-actions button",
      ".history-text-view__toolbar button",
      ".history-print-view__toolbar button",
    ]) {
      const declarations = rules.get(selector);
      expect(declarations, `style rule for ${selector}`).toBeDefined();
      expect(declarations).toMatch(/min-height:\s*var\(--og-space-9\)/u);
      expect(declarations).toMatch(/min-width:\s*var\(--og-space-9\)/u);
    }
    expect(rules.get(".history-print-view")).toMatch(/display:\s*flex/u);
    expect(rules.get(".history-print-view:focus")).toMatch(/outline:/u);
  });

  it("keeps management undo reachable when project History is null and hides it for flat files", () => {
    const empty = emptyHistoryDisplayState();
    const project = historyActionItems({
      history: null,
      selectedEventId: null,
      display: empty,
      scope: PRIMARY,
      isProject: true,
      canUndoManagement: true,
      canRedoManagement: false,
    });
    expect(project.find((item) => item.id === "trim-history")?.enabled).toBe(false);
    expect(project.find((item) => item.id === "erase-all")?.enabled).toBe(false);
    expect(project.find((item) => item.id === "undo-management")?.enabled).toBe(true);
    expect(project.find((item) => item.id === "redo-management")?.enabled).toBe(false);
    expect(
      historyActionVisibility({
        history: null,
        selectedEventId: null,
        display: empty,
        scope: PRIMARY,
        isProject: true,
        canUndoManagement: true,
        canRedoManagement: false,
      }),
    ).toEqual({ hiddenEventIds: [], visibleEventIds: [], visibleEdges: [] });

    const flat = historyActionItems({
      history: branchingGraph(),
      selectedEventId: "selected",
      display: empty,
      scope: PRIMARY,
      isProject: false,
      canUndoManagement: true,
      canRedoManagement: true,
    });
    expect(flat.slice(2).every((item) => !item.enabled)).toBe(true);
  });
});
