import type {
  HistoryEvent,
  HistoryGraph,
  HistoryState,
  JsonObject,
  MoleculeDocument,
} from "@slapgene/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { HistoryPrintView } from "../../src/renderer/src/components/HistoryPrintView";
import { HistoryTextView } from "../../src/renderer/src/components/HistoryTextView";
import { copyHistoryText as copyHistoryToClipboard } from "../../src/renderer/src/history-clipboard";
import {
  emptyHistoryDisplayState,
  hiddenEventIdsFor,
  hideSelectedOperationPlusAncestors,
  showEntireHistory,
} from "../../src/renderer/src/history-display-state";
import { historyPrintDocument, historyPrintHtml } from "../../src/renderer/src/history-print-model";
import {
  buildHistoryTextRows,
  formatHistoryText,
  historyExportText,
} from "../../src/renderer/src/history-text-model";
import { historyCopyText } from "../../src/renderer/src/history-text-projection";

const TIMESTAMP = "2026-01-02T03:04:05.000Z";

function documentWith(
  residues: string,
  molecule: MoleculeDocument["molecule"] = "dna",
  primers: MoleculeDocument["primers"] = [],
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-1",
    revision: 0,
    name: "fixture",
    molecule,
    topology: "linear",
    strandedness: molecule === "protein" ? "single" : "double",
    residues,
    features: [],
    primers,
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

function primer(id: string, name: string, sequence: string): MoleculeDocument["primers"][number] {
  return {
    id,
    name,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

interface EventOptions {
  readonly branchId?: string;
  readonly parents?: readonly string[];
  readonly children?: readonly string[];
  readonly parameters?: JsonObject;
  readonly residues?: string;
  readonly molecule?: MoleculeDocument["molecule"];
  readonly primers?: MoleculeDocument["primers"];
  readonly inputs?: readonly HistoryState[];
  readonly outputs?: readonly HistoryState[];
  readonly legacyBlocks?: HistoryEvent["legacyBlocks"];
  /** Omit outputs to model a transform event with no recorded snapshot. */
  readonly recordOutput?: boolean;
}

function fallback<T>(value: T | undefined, defaultValue: T): T {
  return value ?? defaultValue;
}

function fixtureDocument(options: EventOptions): MoleculeDocument {
  return documentWith(
    fallback(options.residues, "ACGT"),
    fallback(options.molecule, "dna"),
    fallback(options.primers, []),
  );
}

let snapshotCounter = 0;

function snapshotState(document: MoleculeDocument): HistoryState {
  snapshotCounter += 1;
  return {
    kind: "snapshot",
    availability: "available",
    stateId: `state-${String(snapshotCounter)}`,
    sourceId: `source-${document.documentId}`,
    documentId: document.documentId,
    revision: document.revision,
    document,
  };
}

function outputStates(options: EventOptions, document: MoleculeDocument): readonly HistoryState[] {
  if (options.outputs !== undefined) return options.outputs;
  return options.recordOutput === false ? [] : [snapshotState(document)];
}

const eventStates = new WeakMap<HistoryEvent, readonly HistoryState[]>();

function event(id: string, label: string, options: EventOptions = {}): HistoryEvent {
  const document = fixtureDocument(options);
  const parents = fallback(options.parents, []);
  const inputs = fallback(options.inputs, []);
  const outputs = outputStates(options, document);
  const parameters = fallback(options.parameters, {});
  const result: HistoryEvent = {
    id,
    branchId: fallback(options.branchId, "branch-1"),
    parents,
    children: fallback(options.children, []),
    operation: {
      operationId: `${id}-operation`,
      label,
      parameters,
      execution: parents.length === 0 ? { kind: "root" } : { kind: "unavailable", reason: null },
    },
    author: "Ada",
    timestamp: TIMESTAMP,
    revision: 0,
    inputs: inputs.map((state, index) => ({
      occurrenceId: `${id}-occurrence-${String(index)}`,
      stateId: state.stateId,
      sourceId: state.sourceId,
      revision: state.revision,
      role: null,
      contribution: null,
    })),
    outputStateIds: outputs.map((state) => state.stateId),
    legacyBlocks: fallback(options.legacyBlocks, []),
  };
  eventStates.set(result, [...inputs, ...outputs]);
  return result;
}

function graph(events: readonly HistoryEvent[], branches?: HistoryGraph["branches"]): HistoryGraph {
  const current = events[events.length - 1];
  if (current === undefined) throw new Error("a graph needs one event");
  const states = new Map<string, HistoryState>();
  for (const entry of events) {
    for (const state of eventStates.get(entry) ?? []) states.set(state.stateId, state);
  }
  return {
    schemaVersion: 2,
    documentId: "doc-1",
    states: [...states.values()],
    events,
    branches: branches ?? [
      {
        id: "branch-1",
        name: "main",
        headEventId: current.id,
        createdAt: TIMESTAMP,
      },
    ],
    currentBranchId: "branch-1",
    currentEventId: current.id,
    currentStateId: current.outputStateIds[0] ?? "",
  };
}

function pageTexts(markup: string): readonly string[] {
  return [...markup.matchAll(/data-testid="history-print-page-text"[^>]*>([\s\S]*?)<\/pre>/gu)].map(
    (match) => decodeEntities(match[1] ?? ""),
  );
}

function viewText(markup: string): string {
  const match = /data-testid="history-text-view-content"[^>]*>([\s\S]*?)<\/pre>/u.exec(markup);
  return decodeEntities(match?.[1] ?? "");
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#39;/gu, "'")
    .replace(/&quot;/gu, '"')
    .replace(/&gt;/gu, ">")
    .replace(/&lt;/gu, "<")
    .replace(/&amp;/gu, "&");
}

describe("History text model", () => {
  it("numbers a branching graph depth-first in recorded child order", () => {
    const root = event("root", "Initial", { children: ["b", "a"] });
    const b = event("b", "Branch B", { parents: ["root"] });
    const a = event("a", "Branch A", { parents: ["root"], children: ["a1"] });
    const a1 = event("a1", "Leaf A1", { parents: ["a"] });

    // Event array order is not tree order, and labels are not sorted: the
    // recorded children array (b before a) is the one traversal contract.
    const rows = buildHistoryTextRows(graph([root, b, a, a1]));

    expect(rows.map((row) => [row.id, row.number, row.depth])).toEqual([
      ["root", "1", 0],
      ["b", "1.1", 1],
      ["a", "1.2", 1],
      ["a1", "1.2.1", 2],
    ]);
    expect(formatHistoryText(rows)).toBe(
      [
        "1 Initial 4 bp",
        "  1.1 Branch B 4 bp",
        "  1.2 Branch A 4 bp",
        "    1.2.1 Leaf A1 4 bp",
      ].join("\n"),
    );
  });

  it("keeps every ancestry edge of a multi-parent product without duplicating its subtree", () => {
    const root = event("root", "Initial", { children: ["left", "right"] });
    const left = event("left", "Left edit", {
      parents: ["root"],
      children: ["shared", "left-leaf"],
    });
    const right = event("right", "Right edit", {
      parents: ["root"],
      children: ["shared"],
    });
    const shared = event("shared", "Shared product", {
      parents: ["left", "right"],
      children: ["descendant"],
    });
    const leftLeaf = event("left-leaf", "Left sibling", { parents: ["left"] });
    const descendant = event("descendant", "Shared descendant", { parents: ["shared"] });
    const history = graph([root, left, right, shared, leftLeaf, descendant]);

    const rows = buildHistoryTextRows(history);
    expect(rows.map((row) => row.id)).toEqual([
      "root",
      "left",
      "shared",
      "descendant",
      "left-leaf",
      "right",
    ]);
    expect(rows.find((row) => row.id === "shared")?.number).toBe("1.1.1");
    expect(rows.find((row) => row.id === "shared")?.markers).toContain("parent: 1.2 Right edit");

    const text = formatHistoryText(rows);
    expect(text.match(/Shared product/gu)).toHaveLength(1);
    expect(text.match(/Shared descendant/gu)).toHaveLength(1);
    expect(text).toContain("parent: 1.2 Right edit");
  });

  it("separates reversible hiding from destructive trim in text projection", () => {
    const root = event("root", "Initial", { children: ["left", "right"] });
    const left = event("left", "Left edit", { parents: ["root"], children: ["middle"] });
    const middle = event("middle", "Middle edit", {
      parents: ["left"],
      inputs: [snapshotState(documentWith("ACGT"))],
    });
    const right = event("right", "Right edit", {
      parents: ["root"],
      inputs: [snapshotState(documentWith("ACGT"))],
    });
    const history = graph([root, left, middle, right]);
    const before = JSON.stringify(history);
    const scope = { documentId: "doc-1", paneId: "primary" };
    const hiddenDisplay = hideSelectedOperationPlusAncestors(
      emptyHistoryDisplayState(),
      history,
      scope,
      "left",
    );
    const hiddenIds = hiddenEventIdsFor(hiddenDisplay, scope);
    expect(hiddenIds).toEqual(["left"]);

    const hiddenRows = buildHistoryTextRows(history, { hiddenEventIds: hiddenIds });
    const hiddenText = formatHistoryText(hiddenRows);
    expect(hiddenRows.map((row) => row.id)).toEqual(["root", "right", "middle"]);
    expect(hiddenRows.find((row) => row.id === "middle")?.markers).toContain(
      "parent: left (hidden)",
    );
    expect(hiddenText).not.toContain("Left edit");
    expect(hiddenText).not.toContain("trimmed:");
    expect(hiddenText).not.toContain("(unrecorded)");
    expect(historyCopyText(history, { hiddenEventIds: hiddenIds })).toBe(hiddenText);
    expect(historyExportText(history, { hiddenEventIds: hiddenIds })).toBe(`${hiddenText}\n`);
    expect(JSON.stringify(history)).toBe(before);

    const shownIds = hiddenEventIdsFor(showEntireHistory(hiddenDisplay, scope), scope);
    expect(shownIds).toEqual([]);
    const shownRows = buildHistoryTextRows(history, { hiddenEventIds: shownIds });
    expect(shownRows).toEqual(buildHistoryTextRows(history));
    expect(shownRows.find((row) => row.id === "middle")?.number).toBe("1.1.1");
    expect(shownRows.find((row) => row.id === "middle")?.markers).not.toContain(
      "parent: left (hidden)",
    );
    expect(formatHistoryText(shownRows)).toContain("Middle edit");

    const trimmed = graph([
      event("root", "Initial"),
      event("middle", "Middle edit", {
        inputs: [snapshotState(documentWith("ACGT"))],
      }),
    ]);
    expect(historyCopyText(trimmed)).toContain("trimmed: ancestry not recorded for this event");
  });

  it("keeps a hidden non-primary parent edge explicit without rendering hidden content", () => {
    const root = event("root", "Initial", { children: ["left", "right"] });
    const left = event("left", "Left edit", { parents: ["root"], children: ["shared"] });
    const right = event("right", "Right edit", { parents: ["root"], children: ["shared"] });
    const shared = event("shared", "Shared product", { parents: ["left", "right"] });
    const history = graph([root, left, right, shared]);

    const hiddenRows = buildHistoryTextRows(history, { hiddenEventIds: ["right"] });
    expect(hiddenRows.map((row) => row.id)).toEqual(["root", "left", "shared"]);
    expect(hiddenRows.find((row) => row.id === "shared")?.markers).toContain(
      "parent: right (hidden)",
    );
    const hiddenText = formatHistoryText(hiddenRows);
    expect(hiddenText).not.toContain("Right edit");
    expect(hiddenText).not.toContain("trimmed:");
    expect(hiddenText).not.toContain("(unrecorded)");

    const restoredText = formatHistoryText(buildHistoryTextRows(history, { hiddenEventIds: [] }));
    expect(restoredText).toContain("parent: 1.2 Right edit");
    expect(restoredText).not.toContain("(hidden)");
  });

  it("renders a root-only graph as one numbered line", () => {
    const single = graph([event("root", "Initial")]);
    expect(buildHistoryTextRows(single)).toEqual([
      {
        id: "root",
        number: "1",
        depth: 0,
        label: "Initial",
        length: 4,
        unit: "bp",
        parameters: [],
        markers: [],
      },
    ]);
    expect(historyCopyText(single)).toBe("1 Initial 4 bp");
  });

  it("renders parameters and primer names as indented continuation lines", () => {
    const root = event("root", "Initial", { children: ["pcr"] });
    const pcr = event("pcr", "Amplified SEC13 insert KpnI (12)-BamHI (957)", {
      parents: ["root"],
      residues: "A".repeat(945),
      parameters: {
        operation: "pcr",
        templates: ["pIB2"],
        primers: [
          {
            template: "pIB2",
            forward: "SEC13.FOR",
            reverse: "SEC13.REV",
          },
        ],
        annealing: { forward: 65, reverse: 65 },
        polymerase: null,
      },
    });

    const text = historyCopyText(graph([root, pcr]));
    expect(text).toBe(
      [
        "1 Initial 4 bp",
        "  1.1 Amplified SEC13 insert KpnI (12)-BamHI (957) 945 bp",
        "    operation: pcr",
        "    templates: pIB2",
        "    primers[0].template: pIB2",
        "    primers[0].forward: SEC13.FOR",
        "    primers[0].reverse: SEC13.REV",
        "    annealing.forward: 65",
        "    annealing.reverse: 65",
        "    polymerase: null",
      ].join("\n"),
    );
    expect(text).toContain("SEC13.FOR");
    expect(text).toContain("SEC13.REV");
  });

  it("falls back to the event id when the recorded label is empty", () => {
    expect(historyCopyText(graph([event("event-1", "")]))).toBe("1 event-1 4 bp");
  });

  it("uses aa for a protein output and marks unavailable and transform outputs", () => {
    const protein = graph([
      event("protein", "Translated product", {
        residues: "ACDEFGHIKL",
        molecule: "protein",
      }),
    ]);
    expect(historyCopyText(protein)).toBe("1 Translated product 10 aa");

    const transformOnly = graph([
      event("transform", "Edit without snapshot", { recordOutput: false }),
    ]);
    expect(historyCopyText(transformOnly)).toBe(
      ["1 Edit without snapshot", "  output: unavailable (no recorded output)"].join("\n"),
    );

    const transformOutput: HistoryState = {
      kind: "transform",
      stateId: "state-transform",
      sourceId: "source-doc-1",
      documentId: "doc-1",
      baseStateId: "state-root",
      baseRevision: 0,
      revision: 1,
      operation: { kind: "insert", at: { kind: "caret", start: 2, end: 2 }, residues: "TT" },
    };
    const transformed = graph([event("edit", "Inserted TT", { outputs: [transformOutput] })]);
    const text = historyCopyText(transformed);
    expect(text).toContain("1 Inserted TT");
    expect(text).toContain("output[0]: unavailable (transform rev 0 to 1)");
    expect(text).toContain("output[0].operation.kind: insert");
    expect(text).toContain("output[0].operation.at.start: 2");

    const unavailableOutput: HistoryState = {
      kind: "snapshot",
      availability: "unavailable",
      stateId: "state-unavailable",
      sourceId: "source-doc-1",
      documentId: "doc-1",
      revision: 1,
      reason: "sequence withheld",
    };
    const unavailable = graph([
      event("missing", "Unavailable product", { outputs: [unavailableOutput] }),
    ]);
    const unavailableText = historyCopyText(unavailable);
    expect(unavailableText).toBe(
      ["1 Unavailable product", "  output[0]: unavailable (snapshot: sequence withheld)"].join(
        "\n",
      ),
    );
    const unavailablePrint = historyPrintDocument(unavailable);
    expect(unavailablePrint.text).toBe(unavailableText);
    expect(unavailablePrint.html).toContain("Unavailable product");
    expect(unavailablePrint.html).toContain("sequence withheld");
  });

  it("preserves every output state and reports multiple selected outputs", () => {
    const transformOutput: HistoryState = {
      kind: "transform",
      stateId: "state-transform",
      sourceId: "source-doc-1",
      documentId: "doc-1",
      baseStateId: "state-root",
      baseRevision: 0,
      revision: 1,
      operation: { kind: "insert", at: { kind: "caret", start: 2, end: 2 }, residues: "TT" },
    };
    const history = graph([
      event("multi", "Multiple outputs", {
        outputs: [
          transformOutput,
          snapshotState(documentWith("ACGTAC")),
          snapshotState(documentWith("ACDEFG", "protein")),
        ],
      }),
    ]);

    const [row] = buildHistoryTextRows(history);
    expect(row?.length).toBe(6);
    expect(row?.unit).toBe("bp");
    expect(row?.markers).toEqual(
      expect.arrayContaining([
        "output[0]: unavailable (transform rev 0 to 1)",
        "output[0].operation.kind: insert",
        "output[2]: fixture 6 aa",
      ]),
    );
    const text = historyCopyText(history);
    expect(text.split("\n")[0]).toBe("1 Multiple outputs 6 bp");
    expect(text).toContain("output[2]: fixture 6 aa");
  });

  it("keeps text, copy, export, clipboard, view and print equal under reversible hiding", async () => {
    const root = event("root", "Initial", { children: ["left", "right"] });
    const left = event("left", "Left edit", { parents: ["root"] });
    const right = event("right", "Right edit", { parents: ["root"] });
    const history = graph([root, left, right]);
    const hidden = { hiddenEventIds: ["left"] as const };
    const visible = formatHistoryText(buildHistoryTextRows(history, hidden));
    expect(visible).not.toContain("Left edit");

    const copyText = vi.fn(async () => ({ ok: true as const }));
    const copied = await copyHistoryToClipboard(history, { copyText }, hidden);
    expect(copied).toEqual({ ok: true, characters: visible.length });
    expect(copyText).toHaveBeenCalledWith({ text: visible });

    const printDocument = historyPrintDocument(history, { ...hidden, linesPerPage: 1 });
    const viewMarkup = renderToStaticMarkup(
      createElement(HistoryTextView, { history, hiddenEventIds: hidden.hiddenEventIds }),
    );
    const printMarkup = renderToStaticMarkup(
      createElement(HistoryPrintView, { document: printDocument }),
    );

    expect(historyCopyText(history, hidden)).toBe(visible);
    expect(historyExportText(history, hidden)).toBe(`${visible}\n`);
    expect(printDocument.text).toBe(visible);
    expect(printDocument.pages.map((page) => page.text).join("\n")).toBe(visible);
    expect(printDocument.html).not.toContain("Left edit");
    expect(viewText(viewMarkup)).toBe(visible);
    expect(viewMarkup).not.toContain("Left edit");
    expect(pageTexts(printMarkup).join("\n")).toBe(visible);
    expect(printMarkup).not.toContain("Left edit");
  });

  it("preserves every branch and explicit unknown, trimmed and primer markers", () => {
    const legacy = [
      {
        blockType: "snapgene:history_tree",
        payload: { raw: "unknown-legacy-block" },
        diagnostic: {
          code: "history.legacy-block-preserved",
          path: "$.legacyBlocks[0]",
          message: "Unknown legacy history block preserved verbatim",
          severity: "warning" as const,
        },
      },
      {
        blockType: "snapgene:trimmed_history",
        payload: { phase: "trimmed" },
        diagnostic: {
          code: "history.trimmed",
          path: "$.legacyBlocks[1]",
          message: "History was trimmed before this node",
          severity: "warning" as const,
        },
      },
    ];
    const rootDocument = documentWith("ACGT", "dna", [primer("p1", "New primer", "ACGT")]);
    const root = event("root", "Initial <draft>", {
      children: ["alt"],
      outputs: [snapshotState(rootDocument)],
      legacyBlocks: legacy,
    });
    const alt = event("alt", "Alt branch", {
      branchId: "branch-2",
      parents: ["root"],
      inputs: [snapshotState(documentWith("ACGT"))],
      parameters: { operation: "manual-edit" },
    });
    const history = graph(
      [root, alt],
      [
        { id: "branch-1", name: "main", headEventId: "root", createdAt: TIMESTAMP },
        { id: "branch-2", name: "alternative", headEventId: "alt", createdAt: TIMESTAMP },
      ],
    );
    const text = historyCopyText(history);
    expect(text).toContain("branch: main");
    expect(text).toContain("branch: alternative");
    expect(text).toContain("unknown: snapgene:history_tree (history.legacy-block-preserved:");
    expect(text).toContain("legacyBlocks[0].payload.raw: unknown-legacy-block");
    expect(text).toContain("trimmed: snapgene:trimmed_history (history.trimmed:");
    expect(text).toContain("primer: New primer (4 nt)");
    expect(text).toContain("primer.sequence: ACGT");
    expect(text).toContain("Initial <draft>");

    // An input with no recorded parent marks trimmed ancestry explicitly.
    const trimmed = graph([
      event("leaf", "Trimmed leaf", {
        inputs: [snapshotState(documentWith("ACGT"))],
      }),
    ]);
    expect(historyCopyText(trimmed)).toContain("trimmed: ancestry not recorded for this event");
  });

  it("renders 500 events without truncation and keeps the text stable", () => {
    const events: HistoryEvent[] = [];
    for (let index = 0; index < 500; index += 1) {
      events.push(
        event(`e${String(index)}`, `Step ${String(index)}`, {
          parents: index === 0 ? [] : [`e${String(index - 1)}`],
          children: index === 499 ? [] : [`e${String(index + 1)}`],
        }),
      );
    }
    const history = graph(events);
    const rows = buildHistoryTextRows(history);
    const text = historyCopyText(history);

    expect(rows).toHaveLength(500);
    expect(text.split("\n")).toHaveLength(500);
    expect(text).toContain("Step 0");
    expect(text).toContain("Step 499");
    expect(text).not.toContain("…");
    expect(historyCopyText(history)).toBe(text);
  });

  it("numbers a 2,000-event deep chain iteratively without losing an endpoint", () => {
    const events: HistoryEvent[] = [];
    for (let index = 0; index < 2_000; index += 1) {
      events.push(
        event(`deep-${String(index)}`, `Deep ${String(index)}`, {
          parents: index === 0 ? [] : [`deep-${String(index - 1)}`],
          children: index === 1_999 ? [] : [`deep-${String(index + 1)}`],
        }),
      );
    }
    const rows = buildHistoryTextRows(graph(events));
    expect(rows).toHaveLength(2_000);
    expect(rows[0]?.number).toBe("1");
    expect(rows[1]?.number).toBe("1.1");
    expect(rows[1_999]?.depth).toBe(1_999);
    expect(rows[1_999]?.label).toBe("Deep 1999");
    expect(rows[1_999]?.number.endsWith(".1")).toBe(true);
  });

  it("keeps text, copy, export, text view and print projections equal", () => {
    const events = Array.from({ length: 5 }, (_, index) =>
      event(`e${String(index)}`, `Unicode café step ${String(index)} ${"x".repeat(120)}`, {
        parents: index === 0 ? [] : [`e${String(index - 1)}`],
        children: index === 4 ? [] : [`e${String(index + 1)}`],
      }),
    );
    const history = graph(events);
    const rows = buildHistoryTextRows(history);
    const viewTextValue = formatHistoryText(rows);
    const copied = historyCopyText(history);
    const exported = historyExportText(history);
    const printDocument = historyPrintDocument(history, { linesPerPage: 2 });
    const viewMarkup = renderToStaticMarkup(createElement(HistoryTextView, { history }));
    const printMarkup = renderToStaticMarkup(
      createElement(HistoryPrintView, { document: printDocument }),
    );

    expect(copied).toBe(viewTextValue);
    expect(exported).toBe(`${copied}\n`);
    expect(printDocument.text).toBe(copied);
    expect(printDocument.pages.length).toBeGreaterThan(1);
    expect(printDocument.pages.map((page) => page.text).join("\n")).toBe(copied);
    expect(viewText(viewMarkup)).toBe(copied);
    expect(pageTexts(printMarkup).join("\n")).toBe(copied);
    expect(printMarkup).toContain('data-testid="history-print-view"');
    expect(printMarkup).toContain("history-print-page");
  });

  it("exposes a focusable print view, busy controls and cancellation independent of busy state", () => {
    const history = graph([event("root", "Initial")]);
    const printDocument = historyPrintDocument(history, { linesPerPage: 1 });
    const noop = (): void => undefined;
    const busyMarkup = renderToStaticMarkup(
      createElement(HistoryPrintView, {
        document: printDocument,
        busy: true,
        onPrint: noop,
        onExportPdf: noop,
        onCancel: noop,
      }),
    );
    const section = /<section[^>]*data-testid="history-print-view"[^>]*>/u.exec(busyMarkup)?.[0];
    expect(section).toBeDefined();
    expect(section).toContain('tabindex="-1"');
    expect(section).toContain('aria-label="History print view"');
    expect(section).toContain('aria-busy="true"');

    const printButton = /<button[^>]*data-testid="history-print-action"[^>]*>/u.exec(
      busyMarkup,
    )?.[0];
    const pdfButton = /<button[^>]*data-testid="history-print-pdf"[^>]*>/u.exec(busyMarkup)?.[0];
    const cancelButton = /<button[^>]*data-testid="history-print-cancel"[^>]*>/u.exec(
      busyMarkup,
    )?.[0];
    expect(printButton).toContain('type="button"');
    expect(printButton).toContain("disabled");
    expect(pdfButton).toContain('type="button"');
    expect(pdfButton).toContain("disabled");
    expect(cancelButton).toContain('type="button"');
    expect(cancelButton).not.toContain("disabled");
    expect(busyMarkup).toContain("Cancel Printing");

    const idleMarkup = renderToStaticMarkup(
      createElement(HistoryPrintView, {
        document: printDocument,
        onPrint: noop,
        onExportPdf: noop,
        onCancel: noop,
      }),
    );
    expect(idleMarkup).toContain('aria-busy="false"');
    expect(
      /<button[^>]*data-testid="history-print-action"[^>]*>/u.exec(idleMarkup)?.[0],
    ).not.toContain("disabled");
    expect(
      /<button[^>]*data-testid="history-print-pdf"[^>]*>/u.exec(idleMarkup)?.[0],
    ).not.toContain("disabled");
  });

  it("escapes print HTML without losing or discarding recorded text", () => {
    const history = graph([event("root", 'A <b>&"café"', { parameters: { note: "a&b" } })]);
    const document = historyPrintDocument(history);
    expect(document.html).toContain("A &lt;b&gt;&amp;&quot;café&quot;");
    expect(document.html).toContain("note: a&amp;b");
    expect(
      historyPrintHtml({ title: "Title <x>", text: document.text, pages: document.pages }),
    ).toContain("<title>Title &lt;x&gt;</title>");
  });

  it("copies the view text and exports that text plus one final newline", () => {
    const history = graph([event("root", "Initial")]);
    const rows = buildHistoryTextRows(history);
    const copied = historyCopyText(history);
    const exported = historyExportText(history);

    expect(copied).toBe(formatHistoryText(rows));
    expect(exported).toBe(`${copied}\n`);
    expect(exported.endsWith("\n\n")).toBe(false);
  });
});

describe("History-specific clipboard error", () => {
  it("copies the canonical text through the injected clipboard port", async () => {
    const history = graph([event("root", "Initial")]);
    const copyText = vi.fn(async () => ({ ok: true as const }));
    const result = await copyHistoryToClipboard(history, { copyText });
    expect(result).toEqual({ ok: true, characters: historyCopyText(history).length });
    expect(copyText).toHaveBeenCalledWith({ text: historyCopyText(history) });
  });

  it("refuses oversized History text with a History-specific error and no port call", async () => {
    const history = graph([
      event("root", "Initial", { parameters: { blob: "x".repeat(100_001) } }),
    ]);
    const copyText = vi.fn(async () => ({ ok: true as const }));
    const result = await copyHistoryToClipboard(history, { copyText });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("history.clipboard-too-large");
    expect(result.message).toContain("Copy History accepts at most");
    expect(result.message).not.toContain("editor");
    expect(copyText).not.toHaveBeenCalled();
  });

  it("maps a generic clipboard refusal without exposing the editor limit", async () => {
    const history = graph([event("root", "Initial")]);
    const result = await copyHistoryToClipboard(history, {
      copyText: async () => ({
        ok: false,
        code: "clipboard.too-large",
        message: "Clipboard text is 5 characters; the editor accepts at most 4",
      }),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("history.clipboard-too-large");
    expect(result.message).toContain("Copy History accepts at most");
    expect(result.message).not.toContain("editor");

    const failed = await copyHistoryToClipboard(history, {
      copyText: async () => ({
        ok: false,
        code: "clipboard.failed",
        message: "The system clipboard refused the write",
      }),
    });
    expect(failed).toEqual({
      ok: false,
      code: "history.clipboard-failed",
      message: "The system clipboard refused Copy History",
    });
  });

  it("reports a thrown clipboard write as a History failure", async () => {
    const history = graph([event("root", "Initial")]);
    const result = await copyHistoryToClipboard(history, {
      copyText: async () => {
        throw new Error("denied");
      },
    });
    expect(result).toEqual({
      ok: false,
      code: "history.clipboard-failed",
      message: "The system clipboard refused Copy History",
    });
  });
});
