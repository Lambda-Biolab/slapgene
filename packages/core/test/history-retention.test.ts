import { describe, expect, it } from "vitest";

import {
  parseMoleculeDocument,
  type JsonObject,
  type MoleculeDocument,
  type MutationOperation,
} from "../src/index.js";
import { parseHistoryGraph, type HistoryGraph, type HistoryState } from "../src/history.js";
import {
  eraseHistoryGraphEventAndAncestors,
  trimHistoryGraphByDepth,
  type HistoryRetentionResult,
} from "../src/history-retention.js";
import { cloneJson, expectValid, issueCodes, minimalDocument } from "./helpers.js";

type HistoryEvent = HistoryGraph["events"][number];
type HistoryInputOccurrence = HistoryEvent["inputs"][number];
type HistoryOperationRecord = HistoryEvent["operation"];

const TIMESTAMP = "2026-12-22T00:00:00Z";
const EDIT: MutationOperation = {
  kind: "set-methylation",
  flags: { dam: true, dcm: false, ecoki: false },
};

function documentValue(overrides: Record<string, unknown> = {}): MoleculeDocument {
  const parsed = parseMoleculeDocument(minimalDocument(overrides));
  if (!parsed.ok) {
    throw new Error(
      `Invalid test document: ${parsed.diagnostics.map((entry) => entry.code).join(", ")}`,
    );
  }
  return parsed.value;
}

function availableState(
  stateId: string,
  sourceId: string,
  documentId: string,
  revision: number,
  residues = "ACGT",
): HistoryState {
  return {
    kind: "snapshot",
    availability: "available",
    stateId,
    sourceId,
    documentId,
    revision,
    document: documentValue({
      documentId,
      revision,
      name: stateId,
      residues,
    }),
  };
}

function transformState(
  stateId: string,
  sourceId: string,
  documentId: string,
  baseStateId: string,
  baseRevision: number,
  revision: number,
): HistoryState {
  return {
    kind: "transform",
    stateId,
    sourceId,
    documentId,
    revision,
    baseStateId,
    baseRevision,
    operation: EDIT,
  };
}

function mutationRecord(
  operationId: string,
  label = "Edit",
  parameters: JsonObject = {},
): HistoryOperationRecord {
  return {
    operationId,
    label,
    parameters,
    execution: { kind: "mutation", operation: EDIT },
  };
}

function unavailableRecord(
  operationId: string,
  label = "Imported source",
  parameters: JsonObject = {},
  reason: string | null = null,
): HistoryOperationRecord {
  return {
    operationId,
    label,
    parameters,
    execution: { kind: "unavailable", reason },
  };
}

function rootRecord(
  operationId: string,
  label = "Initial",
  parameters: JsonObject = {},
): HistoryOperationRecord {
  return {
    operationId,
    label,
    parameters,
    execution: { kind: "root" },
  };
}

function occurrence(
  occurrenceId: string,
  state: HistoryState,
  contribution: HistoryInputOccurrence["contribution"] = null,
): HistoryInputOccurrence {
  return {
    occurrenceId,
    stateId: state.stateId,
    sourceId: state.sourceId,
    revision: state.revision,
    role: null,
    contribution,
  };
}

interface EventOptions {
  readonly id: string;
  readonly operation: HistoryOperationRecord;
  readonly revision: number;
  readonly outputStateIds: readonly string[];
  readonly parents?: readonly string[];
  readonly children?: readonly string[];
  readonly inputs?: readonly HistoryInputOccurrence[];
  readonly branchId?: string;
  readonly legacyBlocks?: HistoryEvent["legacyBlocks"];
}

function eventRecord(options: EventOptions): HistoryEvent {
  return {
    id: options.id,
    branchId: options.branchId ?? "branch-main",
    parents: options.parents ?? [],
    children: options.children ?? [],
    operation: options.operation,
    author: "SlapGene Test",
    timestamp: TIMESTAMP,
    revision: options.revision,
    inputs: options.inputs ?? [],
    outputStateIds: options.outputStateIds,
    legacyBlocks: options.legacyBlocks ?? [],
  };
}

function graphRecord(
  states: readonly HistoryState[],
  events: readonly HistoryEvent[],
  options: {
    readonly branches?: HistoryGraph["branches"];
    readonly currentBranchId?: string;
    readonly currentEventId?: string;
    readonly currentStateId?: string;
  } = {},
): HistoryGraph {
  const currentEventId = options.currentEventId ?? events.at(-1)?.id ?? "missing";
  const event = events.find((candidate) => candidate.id === currentEventId);
  return {
    schemaVersion: 2,
    documentId: "doc-product",
    states,
    events,
    branches: options.branches ?? [
      {
        id: "branch-main",
        name: "main",
        headEventId: currentEventId,
        createdAt: TIMESTAMP,
      },
    ],
    currentBranchId: options.currentBranchId ?? "branch-main",
    currentEventId,
    currentStateId: options.currentStateId ?? event?.outputStateIds[0] ?? "state-missing",
  };
}

function chainGraph(): HistoryGraph {
  const states = [0, 1, 2, 3].map((revision) =>
    availableState(`state-${String(revision)}`, "source-product", "doc-product", revision),
  );
  const state = (revision: number): HistoryState => {
    const found = states[revision];
    if (found === undefined) throw new Error("Missing chain state");
    return found;
  };
  const events = [
    eventRecord({
      id: "event-0",
      operation: rootRecord("op-0"),
      revision: 0,
      children: ["event-1"],
      outputStateIds: [state(0).stateId],
    }),
    eventRecord({
      id: "event-1",
      operation: mutationRecord("op-1"),
      revision: 1,
      parents: ["event-0"],
      children: ["event-2"],
      inputs: [occurrence("occ-1", state(0))],
      outputStateIds: [state(1).stateId],
    }),
    eventRecord({
      id: "event-2",
      operation: mutationRecord("op-2"),
      revision: 2,
      parents: ["event-1"],
      children: ["event-3"],
      inputs: [occurrence("occ-2", state(1))],
      outputStateIds: [state(2).stateId],
    }),
    eventRecord({
      id: "event-3",
      operation: mutationRecord("op-3"),
      revision: 3,
      parents: ["event-2"],
      inputs: [occurrence("occ-3", state(2))],
      outputStateIds: [state(3).stateId],
    }),
  ];
  return graphRecord(states, events);
}

function independentRootsGraph(): HistoryGraph {
  const vectorRoot = availableState("state-vector-0", "source-vector", "doc-vector", 0);
  const vectorEdit = availableState("state-vector-1", "source-vector", "doc-vector", 1);
  const insertRoot = availableState("state-insert-0", "source-insert", "doc-insert", 0);
  const insertEdit = availableState("state-insert-1", "source-insert", "doc-insert", 1);
  const product = availableState("state-product", "source-product", "doc-product", 1);
  const events = [
    eventRecord({
      id: "event-vector-root",
      operation: rootRecord("op-vector-root", "Initial vector"),
      revision: 0,
      children: ["event-vector-edit"],
      outputStateIds: [vectorRoot.stateId],
    }),
    eventRecord({
      id: "event-vector-edit",
      operation: mutationRecord("op-vector-edit"),
      revision: 1,
      parents: ["event-vector-root"],
      children: ["event-product"],
      inputs: [occurrence("occ-vector-edit", vectorRoot)],
      outputStateIds: [vectorEdit.stateId],
    }),
    eventRecord({
      id: "event-insert-root",
      operation: rootRecord("op-insert-root", "Initial insert"),
      revision: 0,
      children: ["event-insert-edit"],
      outputStateIds: [insertRoot.stateId],
    }),
    eventRecord({
      id: "event-insert-edit",
      operation: mutationRecord("op-insert-edit"),
      revision: 1,
      parents: ["event-insert-root"],
      children: ["event-product"],
      inputs: [occurrence("occ-insert-edit", insertRoot)],
      outputStateIds: [insertEdit.stateId],
    }),
    eventRecord({
      id: "event-product",
      operation: mutationRecord("op-product", "Ligate"),
      revision: 1,
      parents: ["event-vector-edit", "event-insert-edit"],
      inputs: [
        occurrence("occ-product-vector", vectorEdit),
        occurrence("occ-product-insert", insertEdit),
      ],
      outputStateIds: [product.stateId],
    }),
  ];
  return graphRecord([vectorRoot, vectorEdit, insertRoot, insertEdit, product], events, {
    currentEventId: "event-product",
    currentStateId: "state-product",
  });
}

function diamondGraph(): HistoryGraph {
  const stateA = availableState("state-a", "source-product", "doc-product", 0);
  const stateB = availableState("state-b", "source-product", "doc-product", 1);
  const stateC = availableState("state-c", "source-product", "doc-product", 1);
  const stateD = availableState("state-d", "source-product", "doc-product", 2);
  const events = [
    eventRecord({
      id: "event-a",
      operation: rootRecord("op-a"),
      revision: 0,
      children: ["event-b", "event-c"],
      outputStateIds: ["state-a"],
    }),
    eventRecord({
      id: "event-b",
      operation: mutationRecord("op-b"),
      revision: 1,
      parents: ["event-a"],
      children: ["event-d"],
      inputs: [occurrence("occ-b-a", stateA)],
      outputStateIds: ["state-b"],
    }),
    eventRecord({
      id: "event-c",
      operation: mutationRecord("op-c"),
      revision: 1,
      parents: ["event-a"],
      children: ["event-d"],
      inputs: [occurrence("occ-c-a", stateA)],
      outputStateIds: ["state-c"],
    }),
    eventRecord({
      id: "event-d",
      operation: mutationRecord("op-d"),
      revision: 2,
      parents: ["event-b", "event-c"],
      inputs: [occurrence("occ-d-b", stateB), occurrence("occ-d-c", stateC)],
      outputStateIds: ["state-d"],
    }),
  ];
  return graphRecord([stateA, stateB, stateC, stateD], events, {
    currentEventId: "event-d",
    currentStateId: "state-d",
  });
}

function alternateBranchGraph(options: { readonly opaqueAlt?: boolean } = {}): HistoryGraph {
  const stateA = availableState("state-a", "source-product", "doc-product", 0);
  const stateB = availableState("state-b", "source-product", "doc-product", 1);
  const stateC = availableState("state-c", "source-product", "doc-product", 1);
  const events = [
    eventRecord({
      id: "event-a",
      operation: rootRecord("op-a"),
      revision: 0,
      children: ["event-b", "event-c"],
      outputStateIds: ["state-a"],
    }),
    eventRecord({
      id: "event-b",
      operation: mutationRecord("op-b"),
      revision: 1,
      parents: ["event-a"],
      inputs: [occurrence("occ-b-a", stateA)],
      outputStateIds: ["state-b"],
    }),
    eventRecord({
      id: "event-c",
      operation: mutationRecord("op-c"),
      revision: 1,
      parents: ["event-a"],
      inputs: [occurrence("occ-c-a", stateA)],
      outputStateIds: ["state-c"],
      branchId: "branch-alt",
      legacyBlocks:
        options.opaqueAlt === true
          ? [
              {
                blockType: "snapgene:opaque-history",
                payload: { raw: "removed-with-branch" },
                diagnostic: {
                  code: "history.opaque",
                  path: "$",
                  message: "Preserved opaque block",
                  severity: "warning",
                },
              },
            ]
          : [],
    }),
  ];
  return graphRecord([stateA, stateB, stateC], events, {
    branches: [
      { id: "branch-main", name: "main", headEventId: "event-b", createdAt: TIMESTAMP },
      { id: "branch-alt", name: "alternate", headEventId: "event-c", createdAt: TIMESTAMP },
    ],
    currentBranchId: "branch-main",
    currentEventId: "event-b",
    currentStateId: "state-b",
  });
}

function sharedAndExclusiveParentGraph(): HistoryGraph {
  const stateQ = availableState("state-q", "source-q", "doc-product", 0);
  const stateP = availableState("state-p", "source-p", "doc-product", 0);
  const stateB1 = availableState("state-b1", "source-p", "doc-product", 1);
  const stateB2 = availableState("state-b2", "source-q", "doc-product", 1);
  const events = [
    eventRecord({
      id: "event-q",
      operation: rootRecord("op-q"),
      revision: 0,
      children: ["event-b1", "event-b2"],
      outputStateIds: ["state-q"],
    }),
    eventRecord({
      id: "event-p",
      operation: rootRecord("op-p"),
      revision: 0,
      children: ["event-b1"],
      outputStateIds: ["state-p"],
    }),
    eventRecord({
      id: "event-b1",
      operation: mutationRecord("op-b1"),
      revision: 1,
      parents: ["event-p", "event-q"],
      inputs: [occurrence("occ-b1-p", stateP), occurrence("occ-b1-q", stateQ)],
      outputStateIds: ["state-b1"],
    }),
    eventRecord({
      id: "event-b2",
      operation: mutationRecord("op-b2"),
      revision: 1,
      parents: ["event-q"],
      inputs: [occurrence("occ-b2-q", stateQ)],
      outputStateIds: ["state-b2"],
      branchId: "branch-alt",
    }),
  ];
  return graphRecord([stateQ, stateP, stateB1, stateB2], events, {
    branches: [
      { id: "branch-main", name: "main", headEventId: "event-b1", createdAt: TIMESTAMP },
      { id: "branch-alt", name: "alternate", headEventId: "event-b2", createdAt: TIMESTAMP },
    ],
    currentBranchId: "branch-main",
    currentEventId: "event-b1",
    currentStateId: "state-b1",
  });
}

function branchedHistoryGraph(): HistoryGraph {
  const stateP = availableState("state-p", "source-product", "doc-product", 0);
  const stateA = availableState("state-a", "source-product", "doc-product", 1);
  const stateB = availableState("state-b", "source-product", "doc-product", 2);
  const stateC = availableState("state-c", "source-product", "doc-product", 2);
  const events = [
    eventRecord({
      id: "event-p",
      operation: rootRecord("op-p"),
      revision: 0,
      children: ["event-a"],
      outputStateIds: ["state-p"],
    }),
    eventRecord({
      id: "event-a",
      operation: mutationRecord("op-a"),
      revision: 1,
      parents: ["event-p"],
      children: ["event-b", "event-c"],
      inputs: [occurrence("occ-a-p", stateP)],
      outputStateIds: ["state-a"],
    }),
    eventRecord({
      id: "event-b",
      operation: mutationRecord("op-b"),
      revision: 2,
      parents: ["event-a"],
      inputs: [occurrence("occ-b-a", stateA)],
      outputStateIds: ["state-b"],
    }),
    eventRecord({
      id: "event-c",
      operation: mutationRecord("op-c"),
      revision: 2,
      parents: ["event-a"],
      inputs: [occurrence("occ-c-a", stateA)],
      outputStateIds: ["state-c"],
      branchId: "branch-alt",
    }),
  ];
  return graphRecord([stateP, stateA, stateB, stateC], events, {
    branches: [
      { id: "branch-main", name: "main", headEventId: "event-b", createdAt: TIMESTAMP },
      { id: "branch-alt", name: "alternate", headEventId: "event-c", createdAt: TIMESTAMP },
    ],
    currentBranchId: "branch-main",
    currentEventId: "event-b",
    currentStateId: "state-b",
  });
}

function transformBaseWithUnrelatedParentsGraph(): HistoryGraph {
  const stateP = availableState("state-p", "source-p", "doc-product", 0);
  const stateX = availableState("state-x", "source-x", "doc-product", 0);
  const stateBase = availableState("state-base", "source-base", "doc-product", 1);
  const stateTransform = transformState(
    "state-transform",
    "source-base",
    "doc-product",
    "state-base",
    1,
    2,
  );
  const events = [
    eventRecord({
      id: "event-p",
      operation: rootRecord("op-p"),
      revision: 0,
      children: ["event-base"],
      outputStateIds: ["state-p"],
    }),
    eventRecord({
      id: "event-x",
      operation: rootRecord("op-x"),
      revision: 0,
      children: ["event-base"],
      outputStateIds: ["state-x"],
    }),
    eventRecord({
      id: "event-base",
      operation: mutationRecord("op-base"),
      revision: 1,
      parents: ["event-p", "event-x"],
      children: ["event-transform"],
      inputs: [occurrence("occ-base-p", stateP), occurrence("occ-base-x", stateX)],
      outputStateIds: ["state-base"],
    }),
    eventRecord({
      id: "event-transform",
      operation: mutationRecord("op-transform"),
      revision: 2,
      parents: ["event-base"],
      inputs: [occurrence("occ-transform-base", stateBase)],
      outputStateIds: ["state-transform"],
    }),
  ];
  return graphRecord([stateP, stateX, stateBase, stateTransform], events, {
    currentEventId: "event-transform",
    currentStateId: "state-transform",
  });
}

function transformChainGraph(): HistoryGraph {
  const base = availableState("state-base", "source-product", "doc-product", 0);
  const transformOne = transformState(
    "state-transform-one",
    "source-product",
    "doc-product",
    "state-base",
    0,
    1,
  );
  const transformTwo = transformState(
    "state-transform-two",
    "source-product",
    "doc-product",
    "state-transform-one",
    1,
    2,
  );
  const events = [
    eventRecord({
      id: "event-base",
      operation: rootRecord("op-base"),
      revision: 0,
      children: ["event-transform-one"],
      outputStateIds: ["state-base"],
    }),
    eventRecord({
      id: "event-transform-one",
      operation: mutationRecord("op-transform-one"),
      revision: 1,
      parents: ["event-base"],
      children: ["event-transform-two"],
      inputs: [occurrence("occ-transform-one", base)],
      outputStateIds: ["state-transform-one"],
    }),
    eventRecord({
      id: "event-transform-two",
      operation: mutationRecord("op-transform-two"),
      revision: 2,
      parents: ["event-transform-one"],
      inputs: [occurrence("occ-transform-two", transformOne)],
      outputStateIds: ["state-transform-two"],
    }),
  ];
  return graphRecord([base, transformOne, transformTwo], events, {
    currentEventId: "event-transform-two",
    currentStateId: "state-transform-two",
  });
}

function unavailableBoundaryGraph(): HistoryGraph {
  const stateA = availableState("state-a", "source-product", "doc-product", 0);
  const stateUnavailable: HistoryState = {
    kind: "snapshot",
    availability: "unavailable",
    stateId: "state-unavailable",
    sourceId: "source-product",
    documentId: "doc-product",
    revision: 1,
    reason: "snapshot not recorded",
  };
  const events = [
    eventRecord({
      id: "event-a",
      operation: rootRecord("op-a"),
      revision: 0,
      children: ["event-b"],
      outputStateIds: ["state-a"],
    }),
    eventRecord({
      id: "event-b",
      operation: mutationRecord("op-b"),
      revision: 1,
      parents: ["event-a"],
      inputs: [occurrence("occ-b-a", stateA)],
      outputStateIds: ["state-unavailable"],
    }),
  ];
  return graphRecord([stateA, stateUnavailable], events, {
    currentEventId: "event-b",
    currentStateId: "state-unavailable",
  });
}

function opaqueChainGraph(options: {
  readonly blockOn: "retained" | "removed";
  readonly opaqueKind?: "legacy" | "unavailable" | "unknown-contribution";
}): HistoryGraph {
  const stateA = availableState("state-a", "source-product", "doc-product", 0);
  const stateB = availableState("state-b", "source-product", "doc-product", 1);
  const legacyBlock = {
    blockType: "snapgene:opaque-history",
    payload: { raw: "remove-or-preserve-me" },
    diagnostic: {
      code: "history.opaque",
      path: "$",
      message: "Preserved opaque block",
      severity: "warning" as const,
    },
  };
  const opaqueKind = options.opaqueKind ?? "legacy";
  const contribution: HistoryInputOccurrence["contribution"] =
    opaqueKind === "unknown-contribution" ? { kind: "unknown", raw: { slot: 1 } } : null;
  const productOperation =
    opaqueKind === "unavailable"
      ? unavailableRecord("op-b", "Mystery operation", { raw: 1 }, "no executor")
      : mutationRecord("op-b");
  const events = [
    eventRecord({
      id: "event-a",
      operation: rootRecord("op-a"),
      revision: 0,
      children: ["event-b"],
      outputStateIds: ["state-a"],
      legacyBlocks: options.blockOn === "removed" ? [legacyBlock] : [],
    }),
    eventRecord({
      id: "event-b",
      operation: productOperation,
      revision: 1,
      parents: ["event-a"],
      inputs: [occurrence("occ-b-a", stateA, contribution)],
      outputStateIds: ["state-b"],
      legacyBlocks: options.blockOn === "retained" && opaqueKind === "legacy" ? [legacyBlock] : [],
    }),
  ];
  return graphRecord([stateA, stateB], events);
}

function expectSuccess(result: HistoryRetentionResult) {
  if (!result.ok) {
    throw new Error(
      `Expected retention success, got: ${result.diagnostics
        .map((entry) => `${entry.code} at ${entry.path}`)
        .join(" | ")}`,
    );
  }
  expectValid(parseHistoryGraph(result.graph));
  expect(result.diagnostics).toEqual([]);
  return result;
}

function expectFailure(result: HistoryRetentionResult, code: string) {
  if (result.ok) throw new Error(`Expected refusal ${code}, got success`);
  expect(issueCodes(result.diagnostics)).toContain(code);
  return result;
}

function eventIds(graph: HistoryGraph): readonly string[] {
  return graph.events.map((event) => event.id);
}

function stateIds(graph: HistoryGraph): readonly string[] {
  return graph.states.map((state) => state.stateId);
}

function eventById(graph: HistoryGraph, eventId: string): HistoryEvent {
  const event = graph.events.find((candidate) => candidate.id === eventId);
  if (event === undefined) throw new Error(`Missing event ${eventId}`);
  return event;
}

function stateById(graph: HistoryGraph, stateId: string): HistoryState {
  const state = graph.states.find((candidate) => candidate.stateId === stateId);
  if (state === undefined) throw new Error(`Missing state ${stateId}`);
  return state;
}

describe("History v2 retention and trimming", () => {
  describe("trimHistoryGraphByDepth", () => {
    it("enforces exact depth boundaries from zero through full ancestry", () => {
      const input = expectValid(parseHistoryGraph(chainGraph()));

      const depthZero = expectSuccess(trimHistoryGraphByDepth(input, 0));
      expect(eventIds(depthZero.graph)).toEqual(["event-3"]);
      expect(stateIds(depthZero.graph)).toEqual(["state-3"]);
      expect(depthZero.removedEventIds).toEqual(["event-0", "event-1", "event-2"]);
      expect(depthZero.removedStateIds).toEqual(["state-0", "state-1", "state-2"]);
      expect(eventById(depthZero.graph, "event-3")).toMatchObject({
        parents: [],
        children: [],
        inputs: [],
      });
      expect(eventById(depthZero.graph, "event-3").operation).toMatchObject({
        operationId: "op-3",
        execution: { kind: "root" },
      });
      expect(eventById(depthZero.graph, "event-3").operation.execution).toEqual({
        kind: "root",
      });

      const depthOne = expectSuccess(trimHistoryGraphByDepth(input, 1));
      expect(eventIds(depthOne.graph)).toEqual(["event-2", "event-3"]);
      expect(depthOne.removedEventIds).toEqual(["event-0", "event-1"]);
      expect(eventById(depthOne.graph, "event-2")).toMatchObject({
        parents: [],
        inputs: [],
        children: ["event-3"],
        operation: { execution: { kind: "root" } },
      });
      expect(eventById(depthOne.graph, "event-3").operation.execution.kind).toBe("mutation");
      expect(eventById(depthOne.graph, "event-3").inputs).toHaveLength(1);

      const depthTwo = expectSuccess(trimHistoryGraphByDepth(input, 2));
      expect(eventIds(depthTwo.graph)).toEqual(["event-1", "event-2", "event-3"]);
      expect(depthTwo.removedEventIds).toEqual(["event-0"]);

      for (const levels of [3, 4, 100]) {
        const full = expectSuccess(trimHistoryGraphByDepth(input, levels));
        expect(eventIds(full.graph)).toEqual(eventIds(input));
        expect(stateIds(full.graph)).toEqual(stateIds(input));
        expect(full.removedEventIds).toEqual([]);
        expect(full.removedStateIds).toEqual([]);
      }
    });

    it("rejects negative, fractional and non-finite depth values", () => {
      const input = expectValid(parseHistoryGraph(chainGraph()));
      for (const levels of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expectFailure(trimHistoryGraphByDepth(input, levels), "history-retention.invalid-depth");
      }
    });

    it("trims independent roots by generation and preserves converging product state", () => {
      const input = expectValid(parseHistoryGraph(independentRootsGraph()));
      const depthZero = expectSuccess(trimHistoryGraphByDepth(input, 0));
      expect(eventIds(depthZero.graph)).toEqual(["event-product"]);
      expect(depthZero.removedEventIds).toEqual([
        "event-vector-root",
        "event-vector-edit",
        "event-insert-root",
        "event-insert-edit",
      ]);
      expect(eventById(depthZero.graph, "event-product")).toMatchObject({
        parents: [],
        inputs: [],
        operation: { execution: { kind: "root" } },
      });
      expect(stateById(depthZero.graph, "state-product")).toEqual(
        stateById(input, "state-product"),
      );

      const depthOne = expectSuccess(trimHistoryGraphByDepth(input, 1));
      expect(eventIds(depthOne.graph)).toEqual([
        "event-vector-edit",
        "event-insert-edit",
        "event-product",
      ]);
      expect(depthOne.removedEventIds).toEqual(["event-vector-root", "event-insert-root"]);
      expect(eventById(depthOne.graph, "event-product").parents).toEqual([
        "event-vector-edit",
        "event-insert-edit",
      ]);
      expect(eventById(depthOne.graph, "event-vector-edit")).toMatchObject({
        parents: [],
        operation: { execution: { kind: "root" } },
      });

      const depthTwo = expectSuccess(trimHistoryGraphByDepth(input, 2));
      expect(eventIds(depthTwo.graph)).toEqual(eventIds(input));
      expect(depthTwo.removedEventIds).toEqual([]);
    });

    it("keeps shared and converging ancestry once and trims it only past its depth", () => {
      const input = expectValid(parseHistoryGraph(diamondGraph()));
      const depthOne = expectSuccess(trimHistoryGraphByDepth(input, 1));
      expect(eventIds(depthOne.graph)).toEqual(["event-b", "event-c", "event-d"]);
      expect(stateIds(depthOne.graph)).toEqual(["state-b", "state-c", "state-d"]);
      expect(eventById(depthOne.graph, "event-b")).toMatchObject({
        parents: [],
        inputs: [],
        children: ["event-d"],
        operation: { execution: { kind: "root" } },
      });
      expect(eventById(depthOne.graph, "event-c")).toMatchObject({
        parents: [],
        inputs: [],
        children: ["event-d"],
        operation: { execution: { kind: "root" } },
      });
      expect(eventById(depthOne.graph, "event-d").operation.execution.kind).toBe("mutation");
      expect(eventById(depthOne.graph, "event-d").inputs.map((entry) => entry.stateId)).toEqual([
        "state-b",
        "state-c",
      ]);

      const depthTwo = expectSuccess(trimHistoryGraphByDepth(input, 2));
      expect(eventIds(depthTwo.graph)).toEqual(["event-a", "event-b", "event-c", "event-d"]);
      expect(depthTwo.graph.states.filter((state) => state.stateId === "state-a")).toHaveLength(1);
      expect(depthTwo.graph.events.filter((event) => event.id === "event-a")).toHaveLength(1);
    });

    it("preserves the current snapshot document at every successful depth", () => {
      const input = expectValid(parseHistoryGraph(diamondGraph()));
      const originalState = stateById(input, "state-d");
      const result = expectSuccess(trimHistoryGraphByDepth(input, 1));
      expect(result.graph.currentBranchId).toBe(input.currentBranchId);
      expect(result.graph.currentEventId).toBe(input.currentEventId);
      expect(result.graph.currentStateId).toBe(input.currentStateId);
      expect(stateById(result.graph, "state-d")).toEqual(originalState);
      if (originalState.kind === "snapshot" && originalState.availability === "available") {
        const resultState = stateById(result.graph, "state-d");
        expect(resultState.kind === "snapshot" && resultState.availability === "available").toBe(
          true,
        );
        if (resultState.kind === "snapshot" && resultState.availability === "available") {
          expect(resultState.document).toEqual(originalState.document);
        }
      }
    });

    it("retains the full base chain when the current state is a transform", () => {
      const input = expectValid(parseHistoryGraph(transformChainGraph()));
      const result = expectSuccess(trimHistoryGraphByDepth(input, 0));
      expect(eventIds(result.graph)).toEqual(eventIds(input));
      expect(stateIds(result.graph)).toEqual(stateIds(input));
      expect(result.graph.currentStateId).toBe("state-transform-two");
      expect(stateById(result.graph, "state-transform-two")).toEqual(
        stateById(input, "state-transform-two"),
      );
    });

    it("retains only the transform base path, not unrelated ancestors of the base event", () => {
      const input = expectValid(parseHistoryGraph(transformBaseWithUnrelatedParentsGraph()));
      const depthZero = expectSuccess(trimHistoryGraphByDepth(input, 0));
      expect(eventIds(depthZero.graph)).toEqual(["event-base", "event-transform"]);
      expect(stateIds(depthZero.graph)).toEqual(["state-base", "state-transform"]);
      expect(depthZero.removedEventIds).toEqual(["event-p", "event-x"]);
      expect(depthZero.removedStateIds).toEqual(["state-p", "state-x"]);
      expect(eventById(depthZero.graph, "event-base")).toMatchObject({
        parents: [],
        inputs: [],
        operation: { execution: { kind: "root" } },
      });
      expect(eventById(depthZero.graph, "event-transform").operation.execution.kind).toBe(
        "mutation",
      );
      expect(stateById(depthZero.graph, "state-transform")).toEqual(
        stateById(input, "state-transform"),
      );
    });

    it("refuses an unavailable snapshot boundary without fabricating a snapshot or root input", () => {
      const input = expectValid(parseHistoryGraph(unavailableBoundaryGraph()));
      const snapshot = cloneJson(input);
      expectFailure(
        trimHistoryGraphByDepth(input, 0),
        "history-retention.boundary-snapshot-unavailable",
      );
      expect(input).toEqual(snapshot);
    });

    it("retains both branch heads and trims their shared ancestry without display hiding state", () => {
      const input = expectValid(parseHistoryGraph(branchedHistoryGraph()));
      const depthZero = expectSuccess(trimHistoryGraphByDepth(input, 0));
      expect(eventIds(depthZero.graph)).toEqual(["event-a", "event-b", "event-c"]);
      expect(stateIds(depthZero.graph)).toEqual(["state-a", "state-b", "state-c"]);
      expect(depthZero.removedEventIds).toEqual(["event-p"]);
      expect(depthZero.removedStateIds).toEqual(["state-p"]);
      expect(depthZero.graph.branches.map((branch) => branch.headEventId)).toEqual([
        "event-b",
        "event-c",
      ]);
      expect(eventById(depthZero.graph, "event-a")).toMatchObject({
        parents: [],
        inputs: [],
        children: ["event-b", "event-c"],
      });
      expect(Object.keys(depthZero.graph)).toEqual([
        "schemaVersion",
        "documentId",
        "states",
        "events",
        "branches",
        "currentBranchId",
        "currentEventId",
        "currentStateId",
      ]);

      const depthOne = expectSuccess(trimHistoryGraphByDepth(input, 1));
      expect(eventIds(depthOne.graph)).toEqual(["event-a", "event-b", "event-c"]);
      expect(depthOne.removedEventIds).toEqual(["event-p"]);
      expect(depthOne.graph.branches).toEqual(input.branches);

      const full = expectSuccess(trimHistoryGraphByDepth(input, 2));
      expect(eventIds(full.graph)).toEqual(["event-p", "event-a", "event-b", "event-c"]);
      expect(full.removedEventIds).toEqual([]);
      expect(full.graph.branches).toEqual(input.branches);
    });

    it("keeps only shared ancestors needed to connect retained branch heads", () => {
      const input = expectValid(parseHistoryGraph(sharedAndExclusiveParentGraph()));
      const depthZero = expectSuccess(trimHistoryGraphByDepth(input, 0));
      expect(eventIds(depthZero.graph)).toEqual(["event-q", "event-b1", "event-b2"]);
      expect(stateIds(depthZero.graph)).toEqual(["state-q", "state-b1", "state-b2"]);
      expect(depthZero.removedEventIds).toEqual(["event-p"]);
      expect(depthZero.removedStateIds).toEqual(["state-p"]);
      expect(eventById(depthZero.graph, "event-b1")).toMatchObject({
        parents: ["event-q"],
      });
      expect(eventById(depthZero.graph, "event-b1").inputs.map((entry) => entry.stateId)).toEqual([
        "state-q",
      ]);
    });

    it("refuses trimming ancestry under retained opaque data for each opaque kind", () => {
      const legacy = expectValid(parseHistoryGraph(opaqueChainGraph({ blockOn: "retained" })));
      expectFailure(
        trimHistoryGraphByDepth(legacy, 0),
        "history-retention.opaque-dependency-conflict",
      );

      const unavailable = expectValid(
        parseHistoryGraph(opaqueChainGraph({ blockOn: "retained", opaqueKind: "unavailable" })),
      );
      expectFailure(
        trimHistoryGraphByDepth(unavailable, 0),
        "history-retention.opaque-dependency-conflict",
      );

      const unknownContribution = expectValid(
        parseHistoryGraph(
          opaqueChainGraph({ blockOn: "retained", opaqueKind: "unknown-contribution" }),
        ),
      );
      expectFailure(
        trimHistoryGraphByDepth(unknownContribution, 0),
        "history-retention.opaque-dependency-conflict",
      );
    });

    it("preserves retained opaque data when nothing is removed and discards removed opaque payloads", () => {
      const retainedInput = expectValid(
        parseHistoryGraph(opaqueChainGraph({ blockOn: "retained" })),
      );
      const retainedResult = expectSuccess(trimHistoryGraphByDepth(retainedInput, 1));
      expect(retainedResult.removedEventIds).toEqual([]);
      expect(eventById(retainedResult.graph, "event-b").legacyBlocks).toEqual(
        eventById(retainedInput, "event-b").legacyBlocks,
      );
      expect(eventById(retainedResult.graph, "event-b").legacyBlocks[0]?.payload).toEqual({
        raw: "remove-or-preserve-me",
      });

      const removedInput = expectValid(parseHistoryGraph(opaqueChainGraph({ blockOn: "removed" })));
      const removedResult = expectSuccess(trimHistoryGraphByDepth(removedInput, 0));
      expect(eventIds(removedResult.graph)).toEqual(["event-b"]);
      expect(removedResult.removedEventIds).toEqual(["event-a"]);
      expect(JSON.stringify(removedResult.graph)).not.toContain("remove-or-preserve-me");
      expect(JSON.stringify(removedResult.graph)).not.toContain("snapgene:opaque-history");
    });

    it("does not mutate its input graph", () => {
      const input = expectValid(parseHistoryGraph(diamondGraph()));
      const snapshot = cloneJson(input);
      expectSuccess(trimHistoryGraphByDepth(input, 0));
      expectSuccess(trimHistoryGraphByDepth(input, 1));
      expect(input).toEqual(snapshot);
    });
  });

  describe("eraseHistoryGraphEventAndAncestors", () => {
    it("performs a complete removal of the selected event and exclusive ancestors", () => {
      const input = expectValid(parseHistoryGraph(chainGraph()));
      const result = expectSuccess(eraseHistoryGraphEventAndAncestors(input, "event-2"));
      expect(eventIds(result.graph)).toEqual(["event-3"]);
      expect(stateIds(result.graph)).toEqual(["state-3"]);
      expect(result.removedEventIds).toEqual(["event-0", "event-1", "event-2"]);
      expect(result.removedStateIds).toEqual(["state-0", "state-1", "state-2"]);
      expect(eventById(result.graph, "event-3")).toMatchObject({
        parents: [],
        children: [],
        inputs: [],
        operation: { execution: { kind: "root" } },
      });
      expect(stateById(result.graph, "state-3")).toEqual(stateById(input, "state-3"));
    });

    it("performs a partial removal and retains a shared ancestor needed by another branch", () => {
      const input = expectValid(parseHistoryGraph(diamondGraph()));
      const result = expectSuccess(eraseHistoryGraphEventAndAncestors(input, "event-b"));
      expect(eventIds(result.graph)).toEqual(["event-a", "event-c", "event-d"]);
      expect(stateIds(result.graph)).toEqual(["state-a", "state-c", "state-d"]);
      expect(result.removedEventIds).toEqual(["event-b"]);
      expect(result.removedStateIds).toEqual(["state-b"]);
      expect(eventById(result.graph, "event-a").children).toEqual(["event-c"]);
      expect(eventById(result.graph, "event-c").parents).toEqual(["event-a"]);
      expect(eventById(result.graph, "event-d")).toMatchObject({
        parents: ["event-c"],
      });
      expect(eventById(result.graph, "event-d").inputs.map((entry) => entry.stateId)).toEqual([
        "state-c",
      ]);
      expect(stateById(result.graph, "state-d")).toEqual(stateById(input, "state-d"));
    });

    it("removes an exclusive branch head and drops its empty branch entry", () => {
      const input = expectValid(parseHistoryGraph(alternateBranchGraph()));
      const result = expectSuccess(eraseHistoryGraphEventAndAncestors(input, "event-c"));
      expect(eventIds(result.graph)).toEqual(["event-a", "event-b"]);
      expect(result.removedEventIds).toEqual(["event-c"]);
      expect(result.removedBranchIds).toEqual(["branch-alt"]);
      expect(result.graph.branches.map((branch) => branch.id)).toEqual(["branch-main"]);
      expect(result.graph.currentEventId).toBe("event-b");
      expect(result.graph.currentStateId).toBe("state-b");
    });

    it("drops inputs and parent links of retained descendants after erasing their ancestors", () => {
      const input = expectValid(parseHistoryGraph(diamondGraph()));
      const result = expectSuccess(eraseHistoryGraphEventAndAncestors(input, "event-a"));
      expect(eventIds(result.graph)).toEqual(["event-b", "event-c", "event-d"]);
      expect(eventById(result.graph, "event-b")).toMatchObject({
        parents: [],
        inputs: [],
        operation: { execution: { kind: "root" } },
      });
      expect(eventById(result.graph, "event-c")).toMatchObject({
        parents: [],
        inputs: [],
        operation: { execution: { kind: "root" } },
      });
      expect(eventById(result.graph, "event-d").parents).toEqual(["event-b", "event-c"]);
      expect(result.removedEventIds).toEqual(["event-a"]);
      expect(result.removedStateIds).toEqual(["state-a"]);
    });

    it("refuses to remove the current event or a current-state ancestor", () => {
      const input = expectValid(parseHistoryGraph(chainGraph()));
      expectFailure(
        eraseHistoryGraphEventAndAncestors(input, "event-3"),
        "history-retention.current-state-removal",
      );
    });

    it("refuses an unknown event without changing the input graph", () => {
      const input = expectValid(parseHistoryGraph(chainGraph()));
      const snapshot = cloneJson(input);
      expectFailure(
        eraseHistoryGraphEventAndAncestors(input, "event-missing"),
        "history-retention.unknown-event",
      );
      expect(input).toEqual(snapshot);
    });

    it("refuses erasing a transform base while the retained transform still needs it", () => {
      const input = expectValid(parseHistoryGraph(transformChainGraph()));
      expectFailure(
        eraseHistoryGraphEventAndAncestors(input, "event-base"),
        "history-retention.transform-dependency-conflict",
      );
    });

    it("refuses removal under retained opaque data and allows removing an opaque event itself", () => {
      const opaqueRetained = expectValid(
        parseHistoryGraph(opaqueChainGraph({ blockOn: "retained" })),
      );
      expectFailure(
        eraseHistoryGraphEventAndAncestors(opaqueRetained, "event-a"),
        "history-retention.opaque-dependency-conflict",
      );

      const input = expectValid(parseHistoryGraph(alternateBranchGraph({ opaqueAlt: true })));
      const result = expectSuccess(eraseHistoryGraphEventAndAncestors(input, "event-c"));
      expect(result.removedEventIds).toEqual(["event-c"]);
      expect(JSON.stringify(result.graph)).not.toContain("removed-with-branch");
    });

    it("does not mutate its input graph", () => {
      const input = expectValid(parseHistoryGraph(diamondGraph()));
      const snapshot = cloneJson(input);
      expectSuccess(eraseHistoryGraphEventAndAncestors(input, "event-b"));
      expect(input).toEqual(snapshot);
    });

    it("strips active-document metadata from retained historical snapshots only", () => {
      const base = expectValid(parseHistoryGraph(chainGraph()));
      const activeMetadata = {
        historyNativePreservation: { marker: "retained-context" },
        snapgene: {
          format: "snapgene-dna",
          blockOrder: [
            { role: "raw", type: 0x07, payloadBase64: "TREE_RETAINED" },
            { role: "raw", type: 0x0b, payloadBase64: "NODE_RETAINED" },
            { role: "raw", type: 0x06, payloadBase64: "NOTES_RETAINED" },
          ],
        },
        snapshotLocal: { note: "history-snapshot" },
      };
      const states = base.states.map((state) => {
        if (state.kind !== "snapshot" || state.availability !== "available") return state;
        return {
          ...state,
          document: {
            ...state.document,
            metadata: cloneJson(activeMetadata),
          },
        };
      });
      const input = expectValid(parseHistoryGraph({ ...base, states }));
      const result = expectSuccess(trimHistoryGraphByDepth(input, 1));
      const retained = result.graph.states.filter(
        (state) => state.kind === "snapshot" && state.availability === "available",
      );
      expect(retained.map((state) => state.stateId)).toEqual(["state-2", "state-3"]);
      const historical = retained[0];
      const current = retained[1];
      if (
        historical === undefined ||
        current === undefined ||
        historical.kind !== "snapshot" ||
        historical.availability !== "available" ||
        current.kind !== "snapshot" ||
        current.availability !== "available"
      ) {
        throw new Error("expected available snapshot states");
      }
      expect(historical.document.metadata["historyNativePreservation"]).toBeUndefined();
      expect(historical.document.metadata["snapgene"]).toEqual({
        format: "snapgene-dna",
        blockOrder: [{ role: "raw", type: 0x06, payloadBase64: "NOTES_RETAINED" }],
      });
      expect(historical.document.metadata["snapshotLocal"]).toEqual({
        note: "history-snapshot",
      });
      expect(current.document.metadata["historyNativePreservation"]).toEqual({
        marker: "retained-context",
      });
      expect(JSON.stringify(result.graph).split("TREE_RETAINED").length - 1).toBe(1);
      expect(JSON.stringify(result.graph).split("NODE_RETAINED").length - 1).toBe(1);
      expect(JSON.stringify(result.graph).split("retained-context").length - 1).toBe(1);
    });
  });
});
