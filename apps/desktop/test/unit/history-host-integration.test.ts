import { readFileSync } from "node:fs";
import type { HistoryEvent, HistoryGraph, MoleculeDocument } from "@slapgene/core";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HistoryTableView } from "../../src/renderer/src/components/DocumentTables";
import { EntityInspector } from "../../src/renderer/src/components/EntityInspector";
import { DocumentStore } from "../../src/renderer/src/document-store";
import {
  emptyHistoryDisplayState,
  hideSelectedOperationPlusAncestors,
  historyVisibility,
  type HistoryDisplayScope,
} from "../../src/renderer/src/history-display-state";
import { historyExportText } from "../../src/renderer/src/history-text-model";
import { historyCopyText } from "../../src/renderer/src/history-text-projection";
import {
  INITIAL_LAYOUT,
  reconcileLayout,
  splitPane,
  focusPane,
  type WorkspaceLayout,
} from "../../src/renderer/src/layout";
import type { MenuActionDeps } from "../../src/renderer/src/menu/action-deps";
import { fileEditHandlers } from "../../src/renderer/src/menu/handlers-file-edit";
import type { SlapGeneBridge } from "../../src/shared/ipc";

const TIMESTAMP = "2026-01-02T03:04:05.000Z";

function documentWith(documentId: string, name: string): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId,
    name,
    molecule: "dna",
    topology: "linear",
    residues: "ACGT".repeat(10),
  });
}

function event(
  document: MoleculeDocument,
  id: string,
  label: string,
  parents: readonly string[],
  children: readonly string[],
  branchId = "branch-1",
): HistoryEvent {
  return {
    id,
    branchId,
    parents,
    children,
    operation: {
      operationId: `${id}-operation`,
      label,
      parameters: {},
      execution: parents.length === 0 ? { kind: "root" } : { kind: "unavailable", reason: null },
    },
    author: "Ada",
    timestamp: TIMESTAMP,
    revision: 0,
    inputs: parents.map((parentId, index) => ({
      occurrenceId: `${id}-occurrence-${String(index)}`,
      stateId: `${parentId}-state`,
      sourceId: `source-${document.documentId}`,
      revision: document.revision,
      role: null,
      contribution: null,
    })),
    outputStateIds: [`${id}-state`],
    legacyBlocks: [],
  };
}

function branchingGraph(document: MoleculeDocument): HistoryGraph {
  const specs: readonly {
    readonly id: string;
    readonly label: string;
    readonly parents: readonly string[];
    readonly children: readonly string[];
  }[] = [
    { id: "root", label: "Initial vector", parents: [], children: ["left", "right"] },
    { id: "left", label: "Left edit", parents: ["root"], children: ["selected"] },
    { id: "selected", label: "Selected edit", parents: ["left"], children: ["middle"] },
    { id: "middle", label: "Middle edit", parents: ["selected"], children: ["leaf"] },
    { id: "leaf", label: "Leaf edit", parents: ["middle"], children: [] },
    { id: "right", label: "Right edit", parents: ["root"], children: [] },
  ];
  const states = specs.map((entry) => ({
    kind: "snapshot" as const,
    availability: "available" as const,
    stateId: `${entry.id}-state`,
    sourceId: `source-${document.documentId}`,
    documentId: document.documentId,
    revision: document.revision,
    document,
  }));
  return {
    schemaVersion: 2,
    documentId: document.documentId,
    states,
    events: specs.map((entry) =>
      event(
        document,
        entry.id,
        entry.label,
        entry.parents,
        entry.children,
        entry.id === "right" ? "branch-2" : "branch-1",
      ),
    ),
    branches: [
      { id: "branch-1", name: "main", headEventId: "leaf", createdAt: TIMESTAMP },
      { id: "branch-2", name: "alternate", headEventId: "right", createdAt: TIMESTAMP },
    ],
    currentBranchId: "branch-1",
    currentEventId: "leaf",
    currentStateId: "leaf-state",
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("History host integration: scoped text, toolbar and menu", () => {
  it("passes the active pane {documentId,paneId} scope to menu Copy and Export History", () => {
    const layout: WorkspaceLayout = focusPane(
      splitPane(reconcileLayout(INITIAL_LAYOUT, ["doc-a", "doc-b"], "doc-a"), "side-by-side", [
        "doc-a",
        "doc-b",
      ]),
      "secondary",
    );
    const store = {
      copyHistory: vi.fn(async () => undefined),
      exportHistory: vi.fn(async () => undefined),
    };
    const handlers = new Map(
      fileEditHandlers({
        layout,
        ui: {},
        commands: { store },
      } as unknown as MenuActionDeps),
    );

    handlers.get("edit:copy-history")?.();
    handlers.get("file:export-history")?.();

    expect(store.copyHistory).toHaveBeenCalledWith({ documentId: "doc-b", paneId: "secondary" });
    expect(store.exportHistory).toHaveBeenCalledWith({
      documentId: "doc-b",
      paneId: "secondary",
    });
  });

  it("renders text from the recorded graph plus hidden IDs while the table uses the filtered graph", () => {
    const history = branchingGraph(documentWith("doc-1", "fixture"));
    const hiddenEventIds = ["left", "selected"];
    const visibility = historyVisibility(history, hiddenEventIds);
    const visibleHistory = {
      ...history,
      events: history.events
        .filter((entry) => visibility.visibleEventIds.includes(entry.id))
        .map((entry) => ({
          ...entry,
          parents: entry.parents.filter((id) => visibility.visibleEventIds.includes(id)),
          children: entry.children.filter((id) => visibility.visibleEventIds.includes(id)),
        })),
    };
    const props = {
      history,
      visibleHistory,
      hiddenEventIds,
      selected: null,
      onSelect: () => undefined,
      onEdit: () => undefined,
      textMode: true,
      onTextModeChange: () => undefined,
      onCopyHistory: () => undefined,
      onExportHistory: () => undefined,
      onPrintHistory: () => undefined,
    };
    const markup = renderToStaticMarkup(React.createElement(HistoryTableView, props));

    expect(markup).toContain("parent: selected (hidden)");
    expect(markup).not.toContain("Left edit");
    expect(markup).not.toContain("Selected edit");
    expect(markup).toContain("Right edit");
    expect(markup).toContain("Middle edit");
    expect(markup).toContain("Leaf edit");
  });

  it("shows table-mode Copy and Export History controls without duplicating Print", () => {
    const history = branchingGraph(documentWith("doc-1", "fixture"));
    const markup = renderToStaticMarkup(
      React.createElement(HistoryTableView, {
        history,
        selected: null,
        onSelect: () => undefined,
        onEdit: () => undefined,
        textMode: false,
        onTextModeChange: () => undefined,
        onCopyHistory: () => undefined,
        onExportHistory: () => undefined,
        onPrintHistory: () => undefined,
      }),
    );

    expect(markup).toContain('data-testid="history-table"');
    expect(markup).toContain('data-testid="history-table-toolbar"');
    expect(markup).toContain('data-testid="history-table-copy"');
    expect(markup).toContain('data-testid="history-table-export"');
    expect(markup).toContain(">Copy History<");
    expect(markup).toContain(">Export History<");
    expect(markup).not.toContain("Print History");
    expect(markup).not.toContain('data-testid="history-text-print"');
    expect(markup).not.toContain('data-testid="history-text-toolbar"');
  });

  it("renders the selected event's snapshot recovery actions in table mode", () => {
    const history = branchingGraph(documentWith("doc-1", "fixture"));
    const markup = renderToStaticMarkup(
      React.createElement(HistoryTableView, {
        history,
        selected: { kind: "history", id: history.currentEventId },
        onSelect: () => undefined,
        onEdit: () => undefined,
        onOpenAncestor: () => undefined,
        onOpenPrimer: () => undefined,
      }),
    );

    expect(markup).toContain('data-testid="history-event-actions"');
    expect(markup).toContain('data-testid="history-open-ancestor"');
    expect(markup).toContain('data-event-id="leaf"');
    expect(markup).toContain(">Open snapshot<");
  });

  it("omits unavailable table-mode History actions", () => {
    const history = branchingGraph(documentWith("doc-1", "fixture"));
    const renderTable = (callbacks: {
      readonly onCopyHistory?: () => void;
      readonly onExportHistory?: () => void;
      readonly onPrintHistory?: () => void;
    }): string =>
      renderToStaticMarkup(
        React.createElement(HistoryTableView, {
          history,
          selected: null,
          onSelect: () => undefined,
          onEdit: () => undefined,
          textMode: false,
          ...callbacks,
        }),
      );

    const unavailable = renderTable({});
    expect(unavailable).toContain('data-testid="history-table"');
    expect(unavailable).not.toContain("history-table-toolbar");
    expect(unavailable).not.toContain("history-table-copy");
    expect(unavailable).not.toContain("history-table-export");
    expect(unavailable).not.toContain("Copy History");
    expect(unavailable).not.toContain("Export History");

    const printOnly = renderTable({ onPrintHistory: () => undefined });
    expect(printOnly).not.toContain("history-table-toolbar");
    expect(printOnly).not.toContain("Print History");

    const copyOnly = renderTable({ onCopyHistory: () => undefined });
    expect(copyOnly).toContain('data-testid="history-table-copy"');
    expect(copyOnly).not.toContain('data-testid="history-table-export"');

    const exportOnly = renderTable({ onExportHistory: () => undefined });
    expect(exportOnly).toContain('data-testid="history-table-export"');
    expect(exportOnly).not.toContain('data-testid="history-table-copy"');
  });

  it("renders table-mode Copy and Export as buttons and keeps the text toolbar", () => {
    const tableMarkup = renderToStaticMarkup(
      React.createElement(HistoryTableView, {
        history: branchingGraph(documentWith("doc-1", "fixture")),
        selected: null,
        onSelect: () => undefined,
        onEdit: () => undefined,
        textMode: false,
        onCopyHistory: () => undefined,
        onExportHistory: () => undefined,
      }),
    );
    expect(tableMarkup).toContain('<button type="button" data-testid="history-table-copy"');
    expect(tableMarkup).toContain('<button type="button" data-testid="history-table-export"');
    expect(tableMarkup).toContain(">Copy History<");
    expect(tableMarkup).toContain(">Export History<");

    const textMarkup = renderToStaticMarkup(
      React.createElement(HistoryTableView, {
        history: branchingGraph(documentWith("doc-1", "fixture")),
        selected: null,
        onSelect: () => undefined,
        onEdit: () => undefined,
        textMode: true,
        onCopyHistory: () => undefined,
        onExportHistory: () => undefined,
        onPrintHistory: () => undefined,
      }),
    );
    expect(textMarkup).toContain('data-testid="history-text-toolbar"');
    expect(textMarkup).toContain('data-testid="history-text-copy"');
    expect(textMarkup).toContain('data-testid="history-text-export"');
    expect(textMarkup).toContain('data-testid="history-text-print"');
    expect(textMarkup).not.toContain("history-table-toolbar");
  });

  it("shows recorded logical sources, not the parent chain snapshot, as a creation event's inputs", () => {
    const document = documentWith("doc-1", "PCR product");
    const parentId = "parent";
    const childId = "child";
    const parentStateId = `${parentId}-state`;
    const childStateId = `${childId}-state`;
    const history: HistoryGraph = {
      schemaVersion: 2,
      documentId: document.documentId,
      states: [parentStateId, childStateId].map((stateId) => ({
        kind: "snapshot" as const,
        availability: "available" as const,
        stateId,
        sourceId: `source-${document.documentId}`,
        documentId: document.documentId,
        revision: document.revision,
        document,
      })),
      events: [
        {
          id: parentId,
          branchId: "branch-1",
          parents: [],
          children: [childId],
          operation: {
            operationId: "parent-operation",
            label: "PCR amplification",
            parameters: {},
            execution: { kind: "root" },
          },
          author: "Ada",
          timestamp: TIMESTAMP,
          revision: 0,
          inputs: [],
          outputStateIds: [parentStateId],
          legacyBlocks: [],
        },
        {
          id: childId,
          branchId: "branch-1",
          parents: [parentId],
          children: [],
          operation: {
            operationId: "child-operation",
            label: "GIBSON ASSEMBLY",
            parameters: {
              sources: [
                { name: "Vector", role: "vector", productSpan: { start: 0, end: 20 } },
                { name: "Insert", role: "insert", productSpan: { start: 20, end: 40 } },
              ],
            },
            execution: { kind: "unavailable", reason: null },
          },
          author: "Ada",
          timestamp: TIMESTAMP,
          revision: 0,
          inputs: [
            {
              occurrenceId: "child-occurrence",
              stateId: parentStateId,
              sourceId: `source-${document.documentId}`,
              revision: document.revision,
              role: null,
              contribution: null,
            },
          ],
          outputStateIds: [childStateId],
          legacyBlocks: [],
        },
      ],
      branches: [{ id: "branch-1", name: "main", headEventId: childId, createdAt: TIMESTAMP }],
      currentBranchId: "branch-1",
      currentEventId: childId,
      currentStateId: childStateId,
    };
    const markup = renderToStaticMarkup(
      React.createElement(EntityInspector, {
        document,
        history,
        selected: { kind: "history", id: childId },
        onUpdateFeature: () => undefined,
        onUpdatePrimer: () => undefined,
      }),
    );
    const start = markup.indexOf('data-testid="inspector-history-inputs"');
    const inputList = markup.slice(start, markup.indexOf("</ul>", start));

    expect(inputList.match(/<li/gu)).toHaveLength(2);
    expect(inputList).toContain("Vector");
    expect(inputList).toContain("Insert");
    expect(inputList).not.toContain("snapshot");
    const parametersStart = markup.indexOf('data-testid="inspector-history-parameters"');
    expect(parametersStart).toBeGreaterThanOrEqual(0);
    const parametersTagStart = markup.lastIndexOf("<pre", parametersStart);
    const parametersTagEnd = markup.indexOf(">", parametersStart);
    expect(parametersTagStart).toBeGreaterThanOrEqual(0);
    expect(parametersTagEnd).toBeGreaterThan(parametersStart);
    const parametersTag = markup.slice(parametersTagStart, parametersTagEnd);
    expect(parametersTag).toContain('tabindex="0"');
    expect(parametersTag).toContain('role="region"');
    expect(parametersTag).toContain('aria-label="History event parameters"');
    expect(markup).not.toContain("branch navigation and restore remain unavailable");
    expect(markup).not.toContain("(R7)");
    expect(markup).toContain("independent unsaved document");
  });

  it("removes the stale R7 History row restore entry while keeping inspect", () => {
    const source = readFileSync(
      new URL("../../src/renderer/src/components/DocumentTables.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("Inspect event in inspector");
    expect(source).not.toContain("Restore this event (R7)");
    expect(source).not.toContain("owned by R7");
  });

  it("scopes stored display state per document and pane for copy and export without mutating documents", async () => {
    const documents = [documentWith("doc-a", "fixture"), documentWith("doc-b", "fixture")];
    const historyA = branchingGraph(documents[0]!);
    const historyB = branchingGraph(documents[1]!);
    const queue = [
      {
        ok: true as const,
        documentId: "token-a",
        formatId: "genbank" as const,
        document: documents[0]!,
        history: historyA,
        savedRevision: 0,
        recovered: false,
        diagnostics: [],
      },
      {
        ok: true as const,
        documentId: "token-b",
        formatId: "genbank" as const,
        document: documents[1]!,
        history: historyB,
        savedRevision: 0,
        recovered: false,
        diagnostics: [],
      },
    ];
    const copied: string[] = [];
    const exported: string[] = [];
    const printed: Array<string | undefined> = [];
    const bridge = {
      inspectRecords: async () => queue.shift(),
      copyText: async (payload: { readonly text: string }) => {
        copied.push(payload.text);
        return { ok: true as const };
      },
      exportHistoryText: async (payload: {
        readonly text: string;
        readonly documentId?: string;
      }) => {
        exported.push(payload.text);
        return { ok: true as const, characters: payload.text.length };
      },
      printHistory: async (payload: { readonly documentId?: string }) => {
        printed.push(payload.documentId);
        return { ok: true as const, mode: "pdf" as const, bytes: 0 };
      },
    } as unknown as SlapGeneBridge;
    vi.stubGlobal("window", { slapgene: bridge });
    const store = new DocumentStore();
    await store.openDocument();
    await store.openDocument();

    const primaryA: HistoryDisplayScope = { documentId: "doc-a", paneId: "primary" };
    const secondaryA: HistoryDisplayScope = { documentId: "doc-a", paneId: "secondary" };
    const primaryB: HistoryDisplayScope = { documentId: "doc-b", paneId: "primary" };
    let display = emptyHistoryDisplayState();
    display = hideSelectedOperationPlusAncestors(display, historyA, primaryA, "selected");
    display = hideSelectedOperationPlusAncestors(display, historyA, secondaryA, "right");
    display = hideSelectedOperationPlusAncestors(display, historyB, primaryB, "right");
    store.setHistoryDisplayState(display);

    const before = store.getSnapshot();

    await store.copyHistory(primaryA);
    await store.exportHistory(secondaryA);
    await store.copyHistory(primaryB);
    await store.exportHistory(primaryB);

    const expectedPrimaryA = historyCopyText(historyA, {
      hiddenEventIds: ["left", "selected"],
    });
    const expectedSecondaryA = historyCopyText(historyA, { hiddenEventIds: ["right"] });
    const expectedB = historyCopyText(historyB, { hiddenEventIds: ["right"] });

    expect(copied).toEqual([expectedPrimaryA, expectedB]);
    expect(exported).toEqual([
      historyExportText(historyA, { hiddenEventIds: ["right"] }),
      historyExportText(historyB, { hiddenEventIds: ["right"] }),
    ]);
    expect(expectedPrimaryA).not.toContain("Left edit");
    expect(expectedPrimaryA).not.toContain("Selected edit");
    expect(expectedPrimaryA).toContain("Right edit");
    expect(expectedSecondaryA).not.toContain("Right edit");
    expect(expectedPrimaryA).not.toBe(expectedSecondaryA);
    expect(expectedB).not.toContain("Right edit");

    expect(store.getSnapshot().activeDocumentId).toBe("doc-b");
    await store.printHistory({ html: "<html>history</html>", mode: "pdf" }, "doc-a");
    expect(printed).toEqual(["token-a"]);

    const after = store.getSnapshot();
    expect(after.documents).toEqual(before.documents);
    expect(after.activeDocumentId).toBe(before.activeDocumentId);
    expect(after.generation).toBe(before.generation);
  });
});
