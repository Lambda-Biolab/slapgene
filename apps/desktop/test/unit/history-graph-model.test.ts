import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  moleculeDocumentFromDraft,
  mutationOperationSchema,
  parseHistoryGraph,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
  type Span,
  type Timestamp,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  HISTORY_COLORS_UNAVAILABLE,
  HISTORY_MAX_ZOOM,
  HISTORY_OUTPUT_SELECTION_REQUIRED,
  HISTORY_SNAPSHOT_UNAVAILABLE,
  HISTORY_TRANSFORM_UNRESOLVED,
  buildHistoryGraphModel,
  fitHistoryViewport,
  historyContentExceedsViewport,
  historyMinZoom,
  historyOperationHighlight,
  historyOperationLabel,
  historyOutputStateIdFor,
  historyViewportsEqual,
  initialHistoryViewport,
  type HistoryGraphNode,
  panHistoryViewport,
  revealHistoryNodeInViewport,
  zoomHistoryViewport,
} from "../../src/renderer/src/history-graph-model";
import { HistoryGraphModelCache } from "../../src/renderer/src/history-graph-render";
import { assertDefined } from "./helpers/assertions";

const coreFixture = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("../../../../packages/core/test/fixtures/history-graph.json", import.meta.url),
    ),
    "utf8",
  ),
) as HistoryGraph;

const provenance = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../../../packages/formats/test/fixtures/history_annotated.provenance.json",
        import.meta.url,
      ),
    ),
    "utf8",
  ),
) as {
  readonly nodes: readonly {
    readonly uuid: string;
    readonly label: string;
    readonly residues: string;
    readonly author: string;
    readonly parent: string | null;
    readonly timestamp: string;
  }[];
};

const AT = "2026-01-01T00:00:00Z" as Timestamp;

function document(
  revision: number,
  residues = "ACGT",
  name = "fixture",
  topology: "linear" | "circular" = "linear",
): MoleculeDocument {
  return {
    ...moleculeDocumentFromDraft({
      documentId: "doc-1",
      name,
      molecule: "dna",
      topology,
      residues,
    }),
    revision,
  };
}

let snapshotCounter = 0;

function snapshot(value: MoleculeDocument): HistoryState {
  snapshotCounter += 1;
  return {
    kind: "snapshot",
    availability: "available",
    stateId: `state-${String(snapshotCounter)}`,
    sourceId: `source-${value.documentId}`,
    documentId: value.documentId,
    revision: value.revision,
    document: value,
  };
}

const eventStates = new WeakMap<HistoryEvent, readonly HistoryState[]>();

function executionFor(
  candidate: ReturnType<typeof mutationOperationSchema.safeParse> | null,
  parents: readonly string[],
): HistoryEvent["operation"]["execution"] {
  if (candidate?.success === true) return { kind: "mutation", operation: candidate.data };
  return parents.length === 0 ? { kind: "root" } : { kind: "unavailable", reason: null };
}

function event(
  id: string,
  revision: number,
  options: {
    readonly parents?: readonly string[];
    readonly children?: readonly string[];
    readonly inputs?: readonly HistoryState[];
    readonly outputs?: readonly HistoryState[];
    readonly label?: string;
    readonly parameters?: HistoryEvent["operation"]["parameters"];
  } = {},
): HistoryEvent {
  const parents = options.parents ?? [];
  const inputs = options.inputs ?? [];
  const outputs = options.outputs ?? [snapshot(document(revision))];
  const parameters = options.parameters ?? {};
  const candidate =
    "operation" in parameters ? mutationOperationSchema.safeParse(parameters["operation"]) : null;
  const execution = executionFor(candidate, parents);
  const result: HistoryEvent = {
    id,
    branchId: "branch-main",
    parents,
    children: options.children ?? [],
    operation: {
      operationId: `${id}-operation`,
      label: options.label ?? id,
      parameters,
      execution,
    },
    author: "Author",
    timestamp: AT,
    revision,
    inputs: inputs.map((state, index) => ({
      occurrenceId: `${id}-occurrence-${String(index)}`,
      stateId: state.stateId,
      sourceId: state.sourceId,
      revision: state.revision,
      role: null,
      contribution: null,
    })),
    outputStateIds: outputs.map((state) => state.stateId),
    legacyBlocks: [],
  };
  eventStates.set(result, [...inputs, ...outputs]);
  return result;
}

function graph(events: readonly HistoryEvent[], currentEventId: string): HistoryGraph {
  const states = new Map<string, HistoryState>();
  for (const entry of events) {
    for (const state of eventStates.get(entry) ?? []) states.set(state.stateId, state);
  }
  const current = events.find((entry) => entry.id === currentEventId);
  return {
    schemaVersion: 2,
    documentId: "doc-1",
    states: [...states.values()],
    events,
    branches: [{ id: "branch-main", name: "main", headEventId: currentEventId, createdAt: AT }],
    currentBranchId: "branch-main",
    currentEventId,
    currentStateId: current?.outputStateIds[0] ?? "",
  };
}

function expectUnavailableHighlightNote(note: string | null, phrase: string): void {
  const text = assertDefined(note, "unavailable highlighting note");
  expect(text).toContain("Region highlighting is unavailable");
  expect(text).toContain(phrase);
  expect(text).not.toContain(HISTORY_COLORS_UNAVAILABLE);
  expect(text).not.toMatch(/\bhistory\.[a-z-]+\b/);
}

describe("history graph model", () => {
  it("orders the core fixture root-first and keeps the transform output unresolvable", () => {
    const model = buildHistoryGraphModel(coreFixture);
    expect(model.nodes.map((node) => node.event.id)).toEqual(["hist-root", "hist-alt-insert"]);
    expect(model.nodes.map((node) => node.depth)).toEqual([0, 1]);
    expect(model.singleRoot).toBe(true);

    const root = assertDefined(model.nodes[0], "root node");
    const transform = assertDefined(model.nodes[1], "transform node");
    expect(root.resolvable).toBe(true);
    expect(assertDefined(root.outputSnapshot, "root output snapshot").revision).toBe(5);
    expect(root.stateKey).toBe("doc-annotated-linear\u00005");
    expect(transform.resolvable).toBe(false);
    expect(transform.unresolvedReason).toBe(HISTORY_TRANSFORM_UNRESOLVED);
    expect(transform.outputSnapshot).toBeNull();
    expect(transform.stateKey).toBe("doc-annotated-linear\u00006");
    // The typed core insert operation names the badge.
    expect(transform.operationLabel).toBe("INSERT");
    // The input is the root's output, already drawn by the root node.
    expect(transform.inputSnapshots).toEqual([]);
  });

  it("draws the imported provenance branch with its recorded labels and authors", () => {
    const stateByEventId = new Map(
      provenance.nodes.map((node, revision) => {
        const id = `event-${String(revision + 1)}`;
        return [id, snapshot(document(revision, node.residues, node.label))] as const;
      }),
    );
    const events = provenance.nodes.map((node, revision) => {
      const id = `event-${String(revision + 1)}`;
      const parentId =
        node.parent === null ? undefined : `event-${node.parent.replace("history-node-", "")}`;
      const output = stateByEventId.get(id);
      if (output === undefined) throw new Error("missing provenance state");
      const parentState = parentId === undefined ? undefined : stateByEventId.get(parentId);
      return event(id, revision, {
        parents: parentId === undefined ? [] : [parentId],
        children: provenance.nodes
          .filter((candidate) => candidate.parent === node.uuid)
          .map((candidate) => `event-${candidate.uuid.replace("history-node-", "")}`),
        inputs: parentState === undefined ? [] : [parentState],
        label: node.label,
        outputs: [output],
      });
    });
    const model = buildHistoryGraphModel(graph(events, "event-3"));

    expect(model.nodes.map((node) => node.event.operation.label)).toEqual([
      "Initial construct",
      "Insert AC",
      "Add adapters",
      "Alternative branch",
    ]);
    expect(model.chain).toEqual(["event-1", "event-2", "event-3"]);
    // The alternate branch is not on the current chain but stays visible.
    expect(model.nodes.at(-1)?.event.id).toBe("event-4");
    // The previous event's output is never drawn twice.
    expect(model.nodes.every((node) => node.inputSnapshots.length === 0)).toBe(true);
    expect(model.nodes.map((node) => node.operationLabel)).toEqual([
      "INITIAL CONSTRUCT",
      "INSERT AC",
      "ADD ADAPTERS",
      "ALTERNATIVE BRANCH",
    ]);
  });

  it("keeps fragment inputs that the previous output does not already show", () => {
    const rootState = snapshot(document(0));
    const root = event("root", 0, { children: ["ligate"], outputs: [rootState] });
    const fragment = snapshot({
      ...document(0, "TTTT", "insert"),
      documentId: "doc-insert",
    });
    const ligate = event("ligate", 1, {
      parents: ["root"],
      inputs: [rootState, fragment],
    });
    const model = buildHistoryGraphModel(graph([root, ligate], "ligate"));
    expect(model.nodes[1]?.inputSnapshots.map((value) => value.name)).toEqual(["insert"]);
  });

  it("keeps distinct input states that share a document revision", () => {
    const rootState = snapshot(document(0));
    const root = event("root", 0, { children: ["ligate"], outputs: [rootState] });
    const first = snapshot(document(0, "AAAA", "first"));
    const second = snapshot(document(0, "CCCC", "second"));
    const ligate = event("ligate", 1, {
      parents: ["root"],
      inputs: [rootState, first, second],
    });
    const model = buildHistoryGraphModel(graph([root, ligate], "ligate"));
    expect(model.nodes[1]?.inputSnapshots.map((value) => value.name)).toEqual(["first", "second"]);
  });

  it("follows a branching graph from the current event's parents", () => {
    const events = [
      event("root", 0, { children: ["left", "right"] }),
      event("left", 1, { parents: ["root"], label: "Left branch" }),
      event("right", 1, { parents: ["root"], label: "Right branch" }),
    ];
    const model = buildHistoryGraphModel(graph(events, "right"));
    expect(model.rootIds).toEqual(["root"]);
    expect(model.singleRoot).toBe(true);
    expect(model.nodes.map((node) => node.depth)).toEqual([0, 1, 1]);
    expect(model.chain).toEqual(["root", "right"]);
  });

  it("handles a root-only graph", () => {
    const model = buildHistoryGraphModel(graph([event("root", 0)], "root"));
    expect(model.nodes).toHaveLength(1);
    expect(model.chain).toEqual(["root"]);
    expect(model.currentNodeId).toBe("root");
    expect(model.nodes[0]?.inputSnapshots).toEqual([]);
  });

  it("reports a transform-only event with a named reason and no guessed document", () => {
    const transform: HistoryState = {
      kind: "transform",
      stateId: "state-transform",
      sourceId: "source-doc-1",
      documentId: "doc-1",
      baseStateId: "state-root",
      baseRevision: 0,
      revision: 1,
      operation: { kind: "delete", span: { kind: "range", start: 0, end: 1 } },
    };
    const events = [
      event("root", 0, { children: ["edit"] }),
      event("edit", 1, { parents: ["root"], outputs: [transform] }),
    ];
    const model = buildHistoryGraphModel(graph(events, "edit"));
    const node = model.nodes[1];
    expect(node?.resolvable).toBe(false);
    expect(node?.unresolvedReason).toBe(HISTORY_TRANSFORM_UNRESOLVED);
    expect(node?.outputSnapshot).toBeNull();
    expect(node?.stateKey).toBe("doc-1\u00001");
  });

  it("does not fabricate a document for an unavailable snapshot output", () => {
    const unavailable: HistoryState = {
      kind: "snapshot",
      availability: "unavailable",
      stateId: "state-unavailable",
      sourceId: "source-doc-1",
      documentId: "doc-1",
      revision: 1,
      reason: "sequence withheld",
    };
    const model = buildHistoryGraphModel(
      graph([event("missing", 1, { outputs: [unavailable] })], "missing"),
    );
    const node = assertDefined(model.nodes[0], "unavailable node");
    expect(node.resolvable).toBe(false);
    expect(node.outputSnapshot).toBeNull();
    expect(node.unresolvedReason).toBe(HISTORY_SNAPSHOT_UNAVAILABLE);
    expect(node.outputSnapshotReason).toBe("sequence withheld");
    expect(node.stateKey).toBe("doc-1\u00001");
  });

  it("resolves the current output snapshot and highlights by currentStateId, not output order", () => {
    const rootState = snapshot(document(0, "ACGT"));
    const first = snapshot(document(1, "ACGT"));
    const selectedDocument = document(1, "ACGTACGTAC");
    const selected = snapshot(selectedDocument);
    const root = event("root", 0, { children: ["edit"], outputs: [rootState] });
    const edit = event("edit", 1, {
      parents: ["root"],
      inputs: [rootState],
      outputs: [first, selected],
      parameters: {
        operation: {
          kind: "insert",
          at: { kind: "caret", start: 5, end: 5 },
          residues: "TT",
        },
      },
    });
    const history: HistoryGraph = {
      ...graph([root, edit], "edit"),
      currentStateId: selected.stateId,
    };
    expect(parseHistoryGraph(history).ok).toBe(true);
    const model = buildHistoryGraphModel(history);
    const node = assertDefined(
      model.nodes.find((entry) => entry.event.id === "edit"),
      "edit node",
    );
    expect(node.outputSnapshot).toBe(selectedDocument);
    expect(node.highlight?.product.inserted).toEqual([{ kind: "range", start: 5, end: 7 }]);
    const overridden = buildHistoryGraphModel(history, {
      outputStateIdByEvent: { edit: first.stateId },
    });
    const overriddenNode = assertDefined(
      overridden.nodes.find((entry) => entry.event.id === "edit"),
      "overridden edit node",
    );
    expect(overriddenNode.outputSnapshot).toBe(selectedDocument);
  });

  it("requires explicit selection for non-current multi-output nodes instead of using output order", () => {
    const rootState = snapshot(document(0, "ACGT", "root"));
    const firstDocument = document(1, "ACGTAA", "Duplicate output");
    const secondDocument = document(1, "ACGTAC", "Duplicate output");
    const first = snapshot(firstDocument);
    const second = snapshot(secondDocument);
    const productState = snapshot(document(2, "ACGT", "product"));
    const build = (multiOutputs: readonly HistoryState[]): HistoryGraph => {
      const root = event("root", 0, { children: ["multi"], outputs: [rootState] });
      const multi = event("multi", 1, {
        parents: ["root"],
        children: ["product"],
        inputs: [rootState],
        outputs: multiOutputs,
      });
      const product = event("product", 2, {
        parents: ["multi"],
        inputs: [first],
        outputs: [productState],
      });
      return graph([root, multi, product], "product");
    };
    const history = build([first, second]);
    const nodeOf = (
      model: ReturnType<typeof buildHistoryGraphModel>,
    ): HistoryGraphNode | undefined => model.nodes.find((entry) => entry.event.id === "multi");

    const unresolved = assertDefined(nodeOf(buildHistoryGraphModel(history)), "multi node");
    expect(unresolved.resolvable).toBe(false);
    expect(unresolved.outputSnapshot).toBeNull();
    expect(unresolved.unresolvedReason).toBe(HISTORY_OUTPUT_SELECTION_REQUIRED);
    expect(unresolved.stateKey).toBeNull();

    const reversed = assertDefined(
      nodeOf(buildHistoryGraphModel(build([second, first]))),
      "reversed multi node",
    );
    expect(reversed.resolvable).toBe(false);
    expect(reversed.outputSnapshot).toBeNull();
    expect(reversed.unresolvedReason).toBe(HISTORY_OUTPUT_SELECTION_REQUIRED);
    expect(reversed.stateKey).toBeNull();

    const selectedSecond = assertDefined(
      nodeOf(
        buildHistoryGraphModel(history, {
          outputStateIdByEvent: { multi: second.stateId },
        }),
      ),
      "selected second multi node",
    );
    expect(selectedSecond.resolvable).toBe(true);
    expect(selectedSecond.outputSnapshot).toBe(secondDocument);
    expect(selectedSecond.unresolvedReason).toBeNull();
    expect(selectedSecond.stateKey).toBe("doc-1\u00001");

    const selectedFirst = assertDefined(
      nodeOf(
        buildHistoryGraphModel(history, {
          outputStateIdByEvent: { multi: first.stateId },
        }),
      ),
      "selected first multi node",
    );
    expect(selectedFirst.outputSnapshot).toBe(firstDocument);

    const stale = assertDefined(
      nodeOf(
        buildHistoryGraphModel(history, {
          outputStateIdByEvent: { multi: "state-not-an-output" },
        }),
      ),
      "stale selection multi node",
    );
    expect(stale.resolvable).toBe(false);
    expect(stale.unresolvedReason).toBe(HISTORY_OUTPUT_SELECTION_REQUIRED);
    expect(historyOutputStateIdFor(history, unresolved.event, null)).toBeNull();
    expect(historyOutputStateIdFor(history, unresolved.event, second.stateId)).toBe(second.stateId);
    expect(historyOutputStateIdFor(history, unresolved.event, "state-stale")).toBeNull();
  });

  it("withholds History Colors when an output or ancestor snapshot is unavailable", () => {
    const rootState = snapshot(document(0, "ACGTACGTAC"));
    const unavailable: HistoryState = {
      kind: "snapshot",
      availability: "unavailable",
      stateId: "state-unavailable",
      sourceId: "source-doc-1",
      documentId: "doc-1",
      revision: 1,
      reason: "sequence withheld",
    };
    const product = snapshot(document(2, "ACGTACGTAC"));
    const root = event("root", 0, { children: ["missing"], outputs: [rootState] });
    const missing = event("missing", 1, {
      parents: ["root"],
      children: ["edit"],
      inputs: [rootState],
      outputs: [unavailable],
      parameters: {
        operation: {
          kind: "replace",
          span: { kind: "range", start: 4, end: 5 },
          residues: "AA",
        },
      },
    });
    const edit = event("edit", 2, {
      parents: ["missing"],
      inputs: [unavailable],
      outputs: [product],
      parameters: {
        operation: {
          kind: "insert",
          at: { kind: "caret", start: 2, end: 2 },
          residues: "AA",
        },
      },
    });
    const model = buildHistoryGraphModel(graph([root, missing, edit], "edit"));
    const missingNode = assertDefined(
      model.nodes.find((node) => node.event.id === "missing"),
      "unavailable output node",
    );
    expect(missingNode.highlight).toBeNull();
    expectUnavailableHighlightNote(missingNode.highlightNote, "no available output snapshot");
    const editNode = assertDefined(
      model.nodes.find((node) => node.event.id === "edit"),
      "unavailable ancestor node",
    );
    expect(editNode.outputSnapshot).not.toBeNull();
    expect(editNode.ancestorSnapshot).toBeNull();
    expect(editNode.highlight).toBeNull();
    expectUnavailableHighlightNote(editNode.highlightNote, "ancestor snapshot is unavailable");
  });

  it("labels the operation from parameters.operation or the SnapGene manipulation action", () => {
    expect(
      historyOperationLabel(
        event("a", 0, { parameters: { operation: { kind: "insertFragments" } } }),
      ),
    ).toBe("INSERTFRAGMENTS");
    expect(
      historyOperationLabel(
        event("b", 0, {
          parameters: { snapgene: { manipulation: { action: "change methylation" } } },
        }),
      ),
    ).toBe("CHANGE METHYLATION");
    expect(historyOperationLabel(event("c", 0, { label: "pcr amplification" }))).toBe(
      "PCR AMPLIFICATION",
    );
  });

  it("reads the operation badge from typed execution when parameters do not duplicate it", () => {
    const typed: HistoryEvent = {
      id: "typed",
      branchId: "branch-main",
      parents: ["root"],
      children: [],
      operation: {
        operationId: "typed-operation",
        label: "Replace twenty residues",
        parameters: {},
        execution: {
          kind: "mutation",
          operation: {
            kind: "replace",
            span: { kind: "range", start: 4, end: 5 },
            residues: "AAA",
          },
        },
      },
      author: "Author",
      timestamp: AT,
      revision: 1,
      inputs: [],
      outputStateIds: ["state-1"],
      legacyBlocks: [],
    };
    expect(historyOperationLabel(typed)).toBe("REPLACE");
  });
});

describe("history graph all-input layout", () => {
  it("places a single parent below the current product with one upward edge", () => {
    const events = [
      event("root", 0, { children: ["edit"] }),
      event("edit", 1, { parents: ["root"], label: "Delete one base" }),
    ];
    const model = buildHistoryGraphModel(graph(events, "edit"));
    const root = assertDefined(model.nodes[0], "root node");
    const edit = assertDefined(model.nodes[1], "edit node");
    expect([edit.row, edit.column]).toEqual([0, 0]);
    expect([root.row, root.column]).toEqual([1, 0]);
    expect(model.edges).toEqual([{ parentId: "root", childId: "edit", inputIndex: 0 }]);
    expect(model.maxRow).toBe(1);
    expect(model.minColumn).toBe(0);
    expect(model.maxColumn).toBe(0);
  });

  it("places two parents side by side below a shared deeper ancestor", () => {
    const leftState = snapshot(document(1));
    const rightState = snapshot(document(2));
    const events = [
      event("root", 0, { children: ["left", "right"] }),
      event("left", 1, {
        parents: ["root"],
        children: ["product"],
        outputs: [leftState],
        label: "Left input",
      }),
      event("right", 2, {
        parents: ["root"],
        children: ["product"],
        outputs: [rightState],
        label: "Right input",
      }),
      event("product", 3, {
        parents: ["left", "right"],
        inputs: [leftState, rightState],
        parameters: {
          snapgene: {
            manipulation: {
              action: "insert fragments",
              fragment_names: ["left", "right"],
              overlap: 20,
            },
          },
        },
      }),
    ];
    const model = buildHistoryGraphModel(graph(events, "product"));
    const byId = new Map(model.nodes.map((node) => [node.event.id, node] as const));
    const product = assertDefined(byId.get("product"), "product node");
    const left = assertDefined(byId.get("left"), "left node");
    const right = assertDefined(byId.get("right"), "right node");
    const root = assertDefined(byId.get("root"), "root node");

    expect(product.row).toBe(0);
    expect(product.column).toBe(0);
    expect([left.row, right.row]).toEqual([1, 1]);
    expect(left.column).toBeLessThan(right.column);
    expect(right.column - left.column).toBeGreaterThanOrEqual(1);
    expect(root.row).toBe(2);
    expect(model.maxRow).toBe(2);
    expect(model.nodes.filter((node) => node.event.id === "root")).toHaveLength(1);

    // Every contributing input is an edge, in the child's recorded parent order.
    expect(model.edges).toEqual([
      { parentId: "root", childId: "left", inputIndex: 0 },
      { parentId: "root", childId: "right", inputIndex: 0 },
      { parentId: "left", childId: "product", inputIndex: 0 },
      { parentId: "right", childId: "product", inputIndex: 1 },
    ]);
    expect(product.parameterSummary).toEqual(["2 fragments", "overlap 20 bp"]);
    expect(product.operationLabel).toBe("INSERT FRAGMENTS");
    // Both parent snapshots are already drawn as parent event maps.
    expect(product.inputSnapshots).toEqual([]);
  });

  it("keeps a non-current sibling branch visible without duplicating shared ancestry", () => {
    const events = [
      event("root", 0, { children: ["left", "right"] }),
      event("left", 1, { parents: ["root"], label: "Side branch" }),
      event("right", 2, { parents: ["root"], label: "Current branch" }),
    ];
    const model = buildHistoryGraphModel(graph(events, "right"));
    const left = assertDefined(
      model.nodes.find((node) => node.event.id === "left"),
      "side branch",
    );
    const right = assertDefined(
      model.nodes.find((node) => node.event.id === "right"),
      "current branch",
    );
    const root = assertDefined(
      model.nodes.find((node) => node.event.id === "root"),
      "shared root",
    );
    expect(right.row).toBe(0);
    expect(left.row).toBe(0);
    expect(left.column).not.toBe(right.column);
    expect(Math.abs(left.column - right.column)).toBeGreaterThanOrEqual(1);
    expect(root.row).toBe(1);
  });

  it("is deterministic for repeated builds and keeps a transform event placed", () => {
    const transform: HistoryState = {
      kind: "transform",
      stateId: "state-transform",
      sourceId: "source-doc-1",
      documentId: "doc-1",
      baseStateId: "state-root",
      baseRevision: 0,
      revision: 1,
      operation: { kind: "delete", span: { kind: "range", start: 0, end: 1 } },
    };
    const events = [
      event("root", 0, { children: ["edit"] }),
      event("edit", 1, { parents: ["root"], outputs: [transform] }),
    ];
    const first = buildHistoryGraphModel(graph(events, "edit"));
    const second = buildHistoryGraphModel(graph(events, "edit"));
    expect(first.nodes.map((node) => [node.event.id, node.row, node.column])).toEqual(
      second.nodes.map((node) => [node.event.id, node.row, node.column]),
    );
    expect(first.edges).toEqual(second.edges);
    expect(first.nodes.find((node) => node.event.id === "edit")?.row).toBe(0);
  });

  it("summarises typed operation facts compactly", () => {
    const inserted = event("insert", 1, {
      parameters: {
        operation: {
          kind: "insert",
          at: { kind: "caret", start: 3, end: 3 },
          residues: "ACGT",
        },
      },
    });
    const model = buildHistoryGraphModel(graph([inserted], "insert"));
    expect(model.nodes[0]?.parameterSummary).toEqual(["4 bp"]);
  });
});

describe("history colors", () => {
  const lengths = { product: 10, ancestor: 10 };

  function findNode(parameters: HistoryEvent["operation"]["parameters"], lengthsForNode = lengths) {
    const result = historyOperationHighlight(event("edit", 1, { parameters }), lengthsForNode);
    return result;
  }

  function pairs(spans: readonly Span[] | undefined): number[][] {
    return (spans ?? []).map((span) => [span.start, span.end]);
  }

  it("splits a replace into the ancestor removal and the product insertion", () => {
    const { spans, note } = findNode({
      operation: { kind: "replace", span: { kind: "range", start: 2, end: 5 }, residues: "AAA" },
    });
    expect(note).toBeNull();
    expect(spans?.ancestor.replaced.map((span) => [span.start, span.end])).toEqual([[2, 5]]);
    expect(spans?.ancestor.inserted).toEqual([]);
    expect(spans?.product.replaced.map((span) => [span.start, span.end])).toEqual([[2, 5]]);
    expect(spans?.product.inserted.map((span) => [span.start, span.end])).toEqual([[2, 5]]);
  });

  it("records an insert on the product only, and a delete on the ancestor only", () => {
    const inserted = findNode({
      operation: { kind: "insert", at: { kind: "caret", start: 3, end: 3 }, residues: "ACGT" },
    });
    expect(inserted.spans?.product.inserted.map((span) => [span.start, span.end])).toEqual([
      [3, 7],
    ]);
    expect(inserted.spans?.product.replaced).toEqual([]);
    expect(inserted.spans?.ancestor).toEqual({ replaced: [], inserted: [] });

    const deleted = findNode({
      operation: { kind: "delete", span: { kind: "range", start: 1, end: 4 } },
    });
    expect(deleted.spans?.ancestor.replaced.map((span) => [span.start, span.end])).toEqual([
      [1, 4],
    ]);
    expect(deleted.spans?.product).toEqual({ replaced: [], inserted: [] });
  });

  it("shifts each compound edit back into the ancestor's coordinates", () => {
    const { spans } = findNode({
      operation: {
        kind: "compound",
        edits: [
          { kind: "insert", at: { kind: "caret", start: 0, end: 0 }, residues: "ACGT" },
          { kind: "delete", span: { kind: "range", start: 5, end: 6 } },
        ],
      },
    });
    expect(spans?.product.inserted.map((span) => [span.start, span.end])).toEqual([[0, 4]]);
    // The deleted residue is at product 5, which is ancestor 1 after a 4 bp insert.
    expect(spans?.ancestor.replaced.map((span) => [span.start, span.end])).toEqual([[1, 2]]);
  });

  it("does not invent an ancestor region for residues an earlier edit inserted", () => {
    const { spans } = findNode({
      operation: {
        kind: "compound",
        edits: [
          { kind: "insert", at: { kind: "caret", start: 0, end: 0 }, residues: "ACGT" },
          { kind: "delete", span: { kind: "range", start: 1, end: 2 } },
        ],
      },
    });
    expect(spans?.ancestor.replaced).toEqual([]);
    // Four inserted residues minus the one the second edit removed.
    expect(spans?.product.inserted.map((span) => [span.start, span.end])).toEqual([[0, 3]]);
  });

  it("keeps each descending compound deletion in ancestor coordinates", () => {
    const { spans } = findNode(
      {
        operation: {
          kind: "compound",
          edits: [
            { kind: "delete", span: { kind: "range", start: 10, end: 20 } },
            { kind: "delete", span: { kind: "range", start: 0, end: 5 } },
          ],
        },
      },
      { product: 15, ancestor: 30 },
    );
    // Kept in edit order: the high-coordinate cut is recorded first.
    expect(pairs(spans?.ancestor.replaced)).toEqual([
      [10, 20],
      [0, 5],
    ]);
    expect(spans?.product).toEqual({ replaced: [], inserted: [] });
  });

  it("keeps a trim-then-extend compound's five-prime deletion at the origin", () => {
    const { spans } = findNode(
      {
        operation: {
          kind: "compound",
          edits: [
            { kind: "delete", span: { kind: "range", start: 27, end: 30 } },
            { kind: "delete", span: { kind: "range", start: 0, end: 3 } },
            { kind: "insert", at: { kind: "caret", start: 0, end: 0 }, residues: "AA" },
            { kind: "insert", at: { kind: "caret", start: 26, end: 26 }, residues: "GG" },
          ],
        },
      },
      { product: 28, ancestor: 30 },
    );
    expect(pairs(spans?.ancestor.replaced)).toEqual([
      [27, 30],
      [0, 3],
    ]);
    expect(pairs(spans?.product.inserted)).toEqual([
      [0, 2],
      [26, 28],
    ]);
  });

  it("clamps a shorter replacement at the last base instead of wrapping to the origin", () => {
    const { spans } = findNode(
      {
        operation: {
          kind: "replace",
          span: { kind: "range", start: 8, end: 10 },
          residues: "A",
        },
      },
      { product: 9, ancestor: 10 },
    );
    expect(pairs(spans?.product.replaced)).toEqual([[8, 9]]);
    expect(pairs(spans?.product.inserted)).toEqual([[8, 9]]);
    expect(pairs(spans?.ancestor.replaced)).toEqual([[8, 10]]);
  });

  it("keeps product spans in final coordinates when a later edit lands before them", () => {
    const { spans } = findNode(
      {
        operation: {
          kind: "compound",
          edits: [
            { kind: "insert", at: { kind: "caret", start: 2, end: 2 }, residues: "GG" },
            { kind: "insert", at: { kind: "caret", start: 0, end: 0 }, residues: "TT" },
          ],
        },
      },
      { product: 10, ancestor: 6 },
    );
    expect(pairs(spans?.product.inserted)).toEqual([
      [0, 2],
      [4, 6],
    ]);
  });

  it("trims a later deletion out of an earlier inserted product span", () => {
    const { spans } = findNode(
      {
        operation: {
          kind: "compound",
          edits: [
            { kind: "insert", at: { kind: "caret", start: 2, end: 2 }, residues: "GG" },
            { kind: "delete", span: { kind: "range", start: 3, end: 4 } },
          ],
        },
      },
      { product: 7, ancestor: 6 },
    );
    expect(pairs(spans?.product.inserted)).toEqual([[2, 3]]);
    expect(spans?.ancestor.replaced).toEqual([]);
  });

  it("marks a targeted reverse complement in place and a whole one across the molecule", () => {
    const targeted = findNode({
      operation: {
        kind: "reverse-complement",
        target: { kind: "range", span: { kind: "range", start: 2, end: 5 } },
      },
    });
    expect(pairs(targeted.spans?.product.replaced)).toEqual([[2, 5]]);
    expect(pairs(targeted.spans?.ancestor.replaced)).toEqual([[2, 5]]);

    const whole = findNode(
      { operation: { kind: "reverse-complement", target: { kind: "whole" } } },
      { product: 10, ancestor: 10 },
    );
    expect(whole.note).toBeNull();
    expect(pairs(whole.spans?.product.replaced)).toEqual([[0, 10]]);
    expect(pairs(whole.spans?.ancestor.replaced)).toEqual([[0, 10]]);
  });

  it("refuses a malformed residue span instead of throwing", () => {
    const { spans, note } = findNode({
      operation: {
        kind: "reverse-complement",
        target: { kind: "range", span: { kind: "caret", start: 5, end: 5 } },
      },
    });
    expect(spans).toBeNull();
    expectUnavailableHighlightNote(note, "malformed residue span");
  });

  it("explains an imported event as unavailable instead of searching strings", () => {
    const { spans, note } = findNode({
      snapgene: { manipulation: { action: "insert fragments" } },
    });
    expect(spans).toBeNull();
    expectUnavailableHighlightNote(note, "records no typed core operation");

    const malformed = findNode({ operation: { kind: "replace" } });
    expect(malformed.spans).toBeNull();
    expectUnavailableHighlightNote(malformed.note, "records no typed core operation");
  });

  it("keeps an unknown recorded operation explicitly unknown in the note", () => {
    const malformedTyped = {
      ...event("bad-mutation", 1, {}),
      operation: {
        operationId: "bad-mutation-operation",
        label: "Unrecognised operation",
        parameters: {},
        execution: { kind: "mutation", operation: { kind: "unrecognised" } },
      },
    } as unknown as HistoryEvent;
    const result = historyOperationHighlight(malformedTyped, lengths);
    expect(result.spans).toBeNull();
    expectUnavailableHighlightNote(result.note, "recorded operation is not a typed core mutation");
  });

  it("reports an annotation-only operation with empty spans, not a refusal", () => {
    const { spans, note } = findNode({
      operation: { kind: "set-methylation", flags: { dam: false, dcm: false, ecoki: false } },
    });
    expect(note).toBeNull();
    expect(spans).toEqual({
      product: { replaced: [], inserted: [] },
      ancestor: { replaced: [], inserted: [] },
    });
  });

  it("splits a wrapped replace into the head and tail of a circular molecule", () => {
    const { spans } = findNode(
      {
        operation: {
          kind: "replace",
          span: { kind: "range", start: 8, end: 12 },
          residues: "AAA",
        },
      },
      { product: 10, ancestor: 10 },
    );
    const pairs = (list: readonly Span[]) => list.map((span) => [span.start, span.end]);
    expect(pairs(spans?.ancestor.replaced ?? [])).toEqual([
      [8, 10],
      [0, 2],
    ]);
    expect(pairs(spans?.product.replaced ?? [])).toEqual([
      [8, 10],
      [0, 2],
    ]);
    // The inserted residues occupy the same wrapped span, kept in document order.
    expect(pairs(spans?.product.inserted ?? [])).toEqual([
      [8, 10],
      [0, 1],
    ]);
  });

  it("carries the ancestor snapshot and the extracted highlight on the node", () => {
    const rootDocument = document(0, "ACGTACGTAC");
    const edited = { ...document(1, "ACGTAAAGTAC"), revision: 1 };
    const events = [
      event("root", 0, { children: ["edit"], outputs: [snapshot(rootDocument)] }),
      event("edit", 1, {
        parents: ["root"],
        outputs: [snapshot(edited)],
        parameters: {
          operation: {
            kind: "replace",
            span: { kind: "range", start: 4, end: 5 },
            residues: "AAA",
          },
        },
      }),
    ];
    const model = buildHistoryGraphModel(graph(events, "edit"));
    const node = assertDefined(model.nodes[1], "edited node");
    expect(node.ancestorEventId).toBe("root");
    expect(assertDefined(node.ancestorSnapshot, "ancestor snapshot").residues).toBe("ACGTACGTAC");
    const highlight = assertDefined(node.highlight, "operation highlight");
    expect(highlight.ancestor.replaced.map((span) => [span.start, span.end])).toEqual([[4, 5]]);
    expect(highlight.product.inserted.map((span) => [span.start, span.end])).toEqual([[4, 7]]);
    expect(node.highlightNote).toBeNull();
    // The root was imported without a typed operation.
    const root = assertDefined(model.nodes[0], "root node");
    expect(root.highlight).toBeNull();
    expectUnavailableHighlightNote(root.highlightNote, "records no typed core operation");
  });
});

describe("History graph selection model cache", () => {
  function multiOutputHistory(): {
    readonly history: HistoryGraph;
    readonly root: HistoryState;
    readonly first: HistoryState;
    readonly second: HistoryState;
  } {
    const rootState = snapshot(document(0, "ACGT", "root"));
    const first = snapshot(document(1, "AAAA", "first"));
    const second = snapshot(document(1, "CCCC", "second"));
    const product = snapshot(document(2, "ACGT", "product"));
    const root = event("root", 0, { children: ["multi"], outputs: [rootState] });
    const multi = event("multi", 1, {
      parents: ["root"],
      children: ["product"],
      inputs: [rootState],
      outputs: [first, second],
    });
    const productEvent = event("product", 2, {
      parents: ["multi"],
      inputs: [first],
      outputs: [product],
    });
    return {
      history: graph([root, multi, productEvent], "product"),
      root: rootState,
      first,
      second,
    };
  }

  it("reuses the layout model across ordinary selections and result identity on repeat", () => {
    const { history } = multiOutputHistory();
    const cache = new HistoryGraphModelCache();
    const unselected = cache.resolve(history, null, null);
    const rootSelected = cache.resolve(history, "root", null);
    expect(rootSelected.model).toBe(unselected.model);
    expect(rootSelected.selectedNode?.event.id).toBe("root");
    const productSelected = cache.resolve(history, "product", null);
    expect(productSelected.model).toBe(unselected.model);
    expect(productSelected.selectedNode?.event.id).toBe("product");
    expect(cache.resolve(history, "product", null)).toBe(productSelected);
  });

  it("invalidates on explicit output selection and history replacement", () => {
    const { history, second } = multiOutputHistory();
    const cache = new HistoryGraphModelCache();
    const base = cache.resolve(history, "multi", null);
    expect(base.selectedNode?.unresolvedReason).toBe(HISTORY_OUTPUT_SELECTION_REQUIRED);
    expect(base.selectedOutputStateId).toBeNull();

    const selectedSecond = cache.resolve(history, "multi", second.stateId);
    expect(selectedSecond.model).not.toBe(base.model);
    expect(selectedSecond.selectedNode?.outputSnapshot?.residues).toBe("CCCC");
    expect(selectedSecond.selectedOutputStateId).toBe(second.stateId);

    const staleSelection = cache.resolve(history, "multi", "state-stale");
    expect(staleSelection.model).not.toBe(selectedSecond.model);
    expect(staleSelection.selectedNode?.outputSnapshot).toBeNull();
    expect(staleSelection.selectedOutputStateId).toBeNull();

    const replacement: HistoryGraph = { ...history };
    const replacementSelected = cache.resolve(replacement, "multi", second.stateId);
    expect(replacementSelected.model).not.toBe(selectedSecond.model);
    expect(replacementSelected.selectedNode?.outputSnapshot?.residues).toBe("CCCC");
  });

  it("uses distinct explicit outputs and ignores a selection from another event", () => {
    const { history, root, first, second } = multiOutputHistory();
    const cache = new HistoryGraphModelCache();
    const selectedSecond = cache.resolve(history, "multi", second.stateId);
    const selectedFirst = cache.resolve(history, "multi", first.stateId);
    expect(selectedFirst.model).not.toBe(selectedSecond.model);
    expect(selectedFirst.selectedNode?.outputSnapshot?.residues).toBe("AAAA");
    expect(selectedFirst.selectedOutputStateId).toBe(first.stateId);

    const ordinary = cache.resolve(history, "root", second.stateId);
    expect(ordinary.selectedOutputStateId).toBe(root.stateId);
    expect(ordinary.selectedNode?.outputSnapshot?.residues).toBe("ACGT");
    expect(ordinary.selectedNode?.outputSnapshot?.name).toBe("root");
  });
});

describe("History viewport pan, zoom and fit", () => {
  const pane = { width: 800, height: 500 };

  it("fits a large content box without magnifying a small one", () => {
    const large = fitHistoryViewport({ width: 800, height: 1200 }, pane, 0);
    expect(large.zoom).toBeCloseTo(500 / 1200);
    expect(large.offsetY).toBeCloseTo(0);
    expect(large.offsetX).toBeCloseTo((800 - 800 * (500 / 1200)) / 2);

    const small = fitHistoryViewport({ width: 400, height: 300 }, pane, 0);
    expect(small.zoom).toBe(1);
    expect(small.offsetX).toBeCloseTo(200);
    expect(small.offsetY).toBeCloseTo(100);
  });

  it("fits content deeper than the manual minimum zoom", () => {
    const paneSize = { width: 500, height: 400 };
    const content = { width: 600, height: 3000 };
    const fitZoom = (paneSize.height - 16) / content.height;
    // The 25% manual floor would leave the tree clipped; Fit Entire History must reach this scale.
    expect(fitZoom).toBeLessThan(0.25);

    const fitted = fitHistoryViewport(content, paneSize, 8);
    expect(fitted.zoom).toBeCloseTo(fitZoom);
    expect(content.width * fitted.zoom + 16).toBeLessThanOrEqual(paneSize.width + 1e-9);
    expect(content.height * fitted.zoom + 16).toBeLessThanOrEqual(paneSize.height + 1e-9);

    const manualOut = zoomHistoryViewport(
      { zoom: 1, offsetX: 0, offsetY: 0 },
      0.001,
      { x: 250, y: 200 },
      content,
      paneSize,
    );
    expect(manualOut.zoom).toBeCloseTo(fitZoom);
  });

  it("centres the product at readable scale for a large tree", () => {
    const initial = initialHistoryViewport({ width: 1200, height: 900 }, pane, 700);
    expect(initial.zoom).toBe(1);
    expect(initial.offsetX).toBeCloseTo(400 - 700);
    expect(initial.offsetY).toBe(0);
  });

  it("zooms around an anchor and clamps the scale bounds", () => {
    const content = { width: 1000, height: 1000 };
    const paneSize = { width: 500, height: 500 };
    const start = { zoom: 1, offsetX: 0, offsetY: 0 };
    const anchor = { x: 250, y: 120 };
    const zoomed = zoomHistoryViewport(start, 2, anchor, content, paneSize);
    expect(zoomed.zoom).toBe(2);
    const worldBefore = {
      x: (anchor.x - start.offsetX) / start.zoom,
      y: (anchor.y - start.offsetY) / start.zoom,
    };
    expect((anchor.x - zoomed.offsetX) / zoomed.zoom).toBeCloseTo(worldBefore.x);
    expect((anchor.y - zoomed.offsetY) / zoomed.zoom).toBeCloseTo(worldBefore.y);

    expect(zoomHistoryViewport(zoomed, 100, anchor, content, paneSize).zoom).toBe(HISTORY_MAX_ZOOM);
    expect(zoomHistoryViewport(zoomed, 0.001, anchor, content, paneSize).zoom).toBe(
      historyMinZoom(content, paneSize),
    );
  });

  it("pans within bounds and reveals an off-screen node", () => {
    const content = { width: 1000, height: 1000 };
    const paneSize = { width: 500, height: 500 };
    const start = { zoom: 1, offsetX: 0, offsetY: 0 };
    const panned = panHistoryViewport(start, -200, 100, content, paneSize);
    expect(panned.offsetX).toBe(-200);
    expect(panned.offsetY).toBe(0);
    expect(panHistoryViewport(start, -1000, -1000, content, paneSize)).toEqual({
      zoom: 1,
      offsetX: -500,
      offsetY: -500,
    });

    const revealed = revealHistoryNodeInViewport(
      start,
      { left: 600, top: 700, width: 100, height: 100 },
      content,
      paneSize,
    );
    expect(revealed.offsetX).toBeLessThan(0);
    expect(revealed.offsetY).toBeLessThan(0);
    const left = 600 * revealed.zoom + revealed.offsetX;
    const right = 700 * revealed.zoom + revealed.offsetX;
    const top = 700 * revealed.zoom + revealed.offsetY;
    const bottom = 800 * revealed.zoom + revealed.offsetY;
    expect(left).toBeGreaterThanOrEqual(16);
    expect(right).toBeLessThanOrEqual(paneSize.width - 16);
    expect(top).toBeGreaterThanOrEqual(16);
    expect(bottom).toBeLessThanOrEqual(paneSize.height - 16);
  });

  it("detects when content exceeds the pane and compares viewports", () => {
    expect(historyContentExceedsViewport({ width: 800, height: 900 }, pane)).toBe(true);
    expect(historyContentExceedsViewport({ width: 800, height: 500 }, pane)).toBe(false);
    expect(
      historyViewportsEqual(
        { zoom: 1, offsetX: 0, offsetY: 0 },
        { zoom: 1, offsetX: 0, offsetY: 0 },
      ),
    ).toBe(true);
    expect(
      historyViewportsEqual(
        { zoom: 1, offsetX: 0, offsetY: 0 },
        { zoom: 1, offsetX: 1, offsetY: 0 },
      ),
    ).toBe(false);
  });
});
