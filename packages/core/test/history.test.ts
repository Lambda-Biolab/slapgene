import { describe, expect, it } from "vitest";

import {
  DocumentAuthority,
  EMPTY_DOCUMENT_PROPERTIES,
  parseMoleculeDocument,
  validateDocumentCommand,
  validateHistoryGraph,
  type JsonObject,
  type MoleculeDocument,
  type MutationOperation,
} from "../src/index.js";
import { parseHistoryGraph, type HistoryGraph, type HistoryState } from "../src/history.js";
import {
  appendSnapshotEvent,
  createRootHistory,
  currentSnapshotDocument,
} from "../src/history-runtime.js";

type HistoryEventRecord = HistoryGraph["events"][number];
type HistoryInputOccurrenceRecord = HistoryEventRecord["inputs"][number];
import {
  array,
  at,
  cloneJson,
  expectIssue,
  expectValid,
  fixtureRecord,
  minimalDocument,
  record,
} from "./helpers.js";
import {
  commandFor,
  createAuthority,
  expectAccepted,
  expectRejected,
  feature,
  makeDocument,
  sameContent,
  seed,
  translation,
} from "./runtime/helpers.js";

const TIMESTAMP = "2026-12-21T00:00:00Z";
type HistoryOperationRecord = HistoryEventRecord["operation"];

function historyIssues(input: unknown) {
  const parsed = parseHistoryGraph(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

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
  document: MoleculeDocument,
): HistoryState {
  return {
    kind: "snapshot",
    availability: "available",
    stateId,
    sourceId,
    documentId: document.documentId,
    revision: document.revision,
    document,
  };
}

function unavailableState(
  stateId: string,
  sourceId: string,
  documentId: string,
  revision: number,
  reason: string | null,
): HistoryState {
  return {
    kind: "snapshot",
    availability: "unavailable",
    stateId,
    sourceId,
    documentId,
    revision,
    reason,
  };
}

function transformState(
  stateId: string,
  sourceId: string,
  documentId: string,
  baseStateId: string,
  baseRevision: number,
  revision: number,
  operation: MutationOperation,
): HistoryState {
  return {
    kind: "transform",
    stateId,
    sourceId,
    documentId,
    revision,
    baseStateId,
    baseRevision,
    operation,
  };
}

function mutationRecord(
  operationId: string,
  operation: MutationOperation,
  label = "Historical edit",
  parameters: JsonObject = {},
): HistoryOperationRecord {
  return {
    operationId,
    label,
    parameters,
    execution: { kind: "mutation", operation },
  };
}

function unavailableRecord(
  operationId: string,
  label: string,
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
  label: string,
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
  role: string | null = null,
  contribution: HistoryInputOccurrenceRecord["contribution"] = null,
): HistoryInputOccurrenceRecord {
  return {
    occurrenceId,
    stateId: state.stateId,
    sourceId: state.sourceId,
    revision: state.revision,
    role,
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
  readonly inputs?: readonly HistoryInputOccurrenceRecord[];
  readonly author?: string | null;
  readonly timestamp?: string | null;
  readonly branchId?: string;
  readonly legacyBlocks?: HistoryEventRecord["legacyBlocks"];
}

function eventRecord(options: EventOptions): HistoryEventRecord {
  return {
    id: options.id,
    branchId: options.branchId ?? "branch-main",
    parents: options.parents ?? [],
    children: options.children ?? [],
    operation: options.operation,
    author: options.author === undefined ? "SlapGene Test" : options.author,
    timestamp: options.timestamp === undefined ? TIMESTAMP : options.timestamp,
    revision: options.revision,
    inputs: options.inputs ?? [],
    outputStateIds: options.outputStateIds,
    legacyBlocks: options.legacyBlocks ?? [],
  };
}

interface GraphOptions {
  readonly documentId?: string;
  readonly branches?: HistoryGraph["branches"];
  readonly currentBranchId?: string;
  readonly currentEventId?: string;
  readonly currentStateId?: string;
}

function currentStateIdFor(events: readonly HistoryEventRecord[], eventId: string): string {
  return events.find((event) => event.id === eventId)?.outputStateIds[0] ?? "state-missing";
}

function graphRecord(
  states: readonly HistoryState[],
  events: readonly HistoryEventRecord[],
  options: GraphOptions = {},
): HistoryGraph {
  const currentEventId = options.currentEventId ?? events.at(-1)?.id ?? "event-missing";
  const branches: HistoryGraph["branches"] = options.branches ?? [
    {
      id: "branch-main",
      name: "main",
      headEventId: currentEventId,
      createdAt: TIMESTAMP,
    },
  ];
  return {
    schemaVersion: 2,
    documentId: options.documentId ?? "doc-product",
    states,
    events,
    branches,
    currentBranchId: options.currentBranchId ?? "branch-main",
    currentEventId,
    currentStateId: options.currentStateId ?? currentStateIdFor(events, currentEventId),
  };
}

function availableDocument(state: HistoryState | undefined): MoleculeDocument | null {
  if (state === undefined || state.kind !== "snapshot" || state.availability !== "available") {
    return null;
  }
  return state.document;
}

function requiredState(graph: HistoryGraph, stateId: string): HistoryState {
  const state = graph.states.find((candidate) => candidate.stateId === stateId);
  if (state === undefined) {
    throw new Error(`Missing test state ${stateId}`);
  }
  return state;
}

function requiredAvailableDocument(graph: HistoryGraph, stateId: string): MoleculeDocument {
  const document = availableDocument(requiredState(graph, stateId));
  if (document === null) {
    throw new Error(`State ${stateId} is not an available snapshot`);
  }
  return document;
}

function independentSourceGraph(): HistoryGraph {
  const vector = documentValue({
    documentId: "doc-vector",
    revision: 2,
    name: "vector",
    residues: "ACGT",
    metadata: { sourceKind: "vector", note: "vector metadata" },
  });
  const insert = documentValue({
    documentId: "doc-insert",
    revision: 4,
    name: "insert",
    residues: "ACGT",
    metadata: { sourceKind: "insert", note: "insert metadata" },
  });
  const product = documentValue({
    documentId: "doc-product",
    revision: 1,
    name: "product",
    residues: "ACGTACGT",
  });
  const vectorState = availableState("state-vector", "source-vector", vector);
  const insertState = availableState("state-insert", "source-insert", insert);
  const productState = availableState("state-product", "source-product", product);
  const vectorRoot = eventRecord({
    id: "event-vector-root",
    operation: rootRecord("op-vector-root", "Imported vector source"),
    revision: vector.revision,
    children: ["event-product"],
    outputStateIds: [vectorState.stateId],
  });
  const insertRoot = eventRecord({
    id: "event-insert-root",
    operation: rootRecord("op-insert-root", "Imported insert source"),
    revision: insert.revision,
    children: ["event-product"],
    outputStateIds: [insertState.stateId],
  });
  const productEvent = eventRecord({
    id: "event-product",
    operation: mutationRecord(
      "op-product",
      { kind: "insert", at: { kind: "caret", start: 0, end: 0 }, residues: "ACGTACGT" },
      "Ligate independent sources",
      { method: "test-ligation" },
    ),
    revision: 1,
    parents: [vectorRoot.id, insertRoot.id],
    inputs: [
      occurrence("occ-vector", vectorState, "vector", {
        kind: "recorded",
        outputStateId: productState.stateId,
        orientation: "forward",
        inputSpans: [{ kind: "range", start: 0, end: 4 }],
        outputSpans: [{ kind: "range", start: 0, end: 4 }],
      }),
      occurrence("occ-insert", insertState, "insert", {
        kind: "recorded",
        outputStateId: productState.stateId,
        orientation: "reverse",
        inputSpans: [{ kind: "range", start: 0, end: 4 }],
        outputSpans: [{ kind: "range", start: 4, end: 8 }],
      }),
    ],
    outputStateIds: ["state-product"],
  });
  return graphRecord(
    [vectorState, insertState, productState],
    [vectorRoot, insertRoot, productEvent],
    {
      documentId: "doc-product",
    },
  );
}

function multiGenerationIndependentSourceGraph(): HistoryGraph {
  const vector0 = availableState(
    "state-vector-0",
    "source-vector",
    documentValue({ documentId: "doc-vector", revision: 0, name: "vector root", residues: "ACGT" }),
  );
  const vector1 = availableState(
    "state-vector-1",
    "source-vector",
    documentValue({
      documentId: "doc-vector",
      revision: 1,
      name: "vector edited",
      residues: "ACGTA",
      metadata: { note: "vector-specific annotation" },
    }),
  );
  const insert0 = availableState(
    "state-insert-0",
    "source-insert",
    documentValue({ documentId: "doc-insert", revision: 0, name: "insert root", residues: "ACGT" }),
  );
  const insert1 = availableState(
    "state-insert-1",
    "source-insert",
    documentValue({
      documentId: "doc-insert",
      revision: 1,
      name: "insert edited",
      residues: "ACGTC",
      metadata: { note: "insert-specific annotation" },
    }),
  );
  const product = availableState(
    "state-product",
    "source-product",
    documentValue({
      documentId: "doc-product",
      revision: 1,
      name: "product",
      residues: "ACGTACGTC",
    }),
  );
  const edit: MutationOperation = {
    kind: "set-methylation",
    flags: { dam: true, dcm: false, ecoki: false },
  };
  const root = (id: string, state: HistoryState, operationId: string): HistoryEventRecord =>
    eventRecord({
      id,
      operation: rootRecord(operationId, "Imported source root"),
      revision: state.revision,
      outputStateIds: [state.stateId],
    });
  const vectorRoot = root("event-vector-0", vector0, "op-vector-0");
  const vectorEdit = eventRecord({
    id: "event-vector-1",
    operation: mutationRecord("op-vector-1", edit, "Vector annotation"),
    revision: 1,
    parents: [vectorRoot.id],
    inputs: [occurrence("occ-vector-1", vector0, "vector", null)],
    outputStateIds: [vector1.stateId],
  });
  const insertRoot = root("event-insert-0", insert0, "op-insert-0");
  const insertEdit = eventRecord({
    id: "event-insert-1",
    operation: mutationRecord("op-insert-1", edit, "Insert annotation"),
    revision: 1,
    parents: [insertRoot.id],
    inputs: [occurrence("occ-insert-1", insert0, "insert", null)],
    outputStateIds: [insert1.stateId],
  });
  const productEvent = eventRecord({
    id: "event-product",
    operation: unavailableRecord("op-product", "Ligation", { method: "unknown-preserved" }),
    revision: 1,
    parents: [vectorEdit.id, insertEdit.id],
    inputs: [
      occurrence("occ-vector", vector1, "vector", null),
      occurrence("occ-insert", insert1, "insert", null),
    ],
    outputStateIds: [product.stateId],
  });
  const events = [vectorRoot, vectorEdit, insertRoot, insertEdit, productEvent].map((event) => ({
    ...event,
    children:
      event.id === vectorRoot.id
        ? [vectorEdit.id]
        : event.id === insertRoot.id
          ? [insertEdit.id]
          : event.id === vectorEdit.id || event.id === insertEdit.id
            ? [productEvent.id]
            : [],
  }));
  return graphRecord([vector0, vector1, insert0, insert1, product], events, {
    currentEventId: productEvent.id,
  });
}

function nestedDiamondGraph(): HistoryGraph {
  const documents = [
    ["state-a", 0, "AAAA"],
    ["state-b", 1, "AAAT"],
    ["state-c", 1, "AAAG"],
    ["state-d", 2, "AATT"],
    ["state-e", 2, "AAGG"],
    ["state-f", 3, "AATGG"],
  ] as const;
  const states = documents.map(([stateId, revision, residues]) =>
    availableState(
      stateId,
      "source-product",
      documentValue({ documentId: "doc-product", revision, name: stateId, residues }),
    ),
  );
  const state = (stateId: string): HistoryState => {
    const found = states.find((candidate) => candidate.stateId === stateId);
    if (found === undefined) throw new Error(`Missing nested-diamond state ${stateId}`);
    return found;
  };
  const edit: MutationOperation = {
    kind: "set-methylation",
    flags: { dam: true, dcm: false, ecoki: false },
  };
  const events: HistoryEventRecord[] = [
    eventRecord({
      id: "event-a",
      operation: rootRecord("op-a", "Ancestor"),
      revision: 0,
      outputStateIds: ["state-a"],
      children: ["event-b", "event-c"],
    }),
    eventRecord({
      id: "event-b",
      operation: mutationRecord("op-b", edit),
      revision: 1,
      parents: ["event-a"],
      children: ["event-d"],
      inputs: [occurrence("occ-b-a", state("state-a"))],
      outputStateIds: ["state-b"],
    }),
    eventRecord({
      id: "event-c",
      operation: mutationRecord("op-c", edit),
      revision: 1,
      parents: ["event-a"],
      children: ["event-e"],
      inputs: [occurrence("occ-c-a", state("state-a"))],
      outputStateIds: ["state-c"],
    }),
    eventRecord({
      id: "event-d",
      operation: mutationRecord("op-d", edit),
      revision: 2,
      parents: ["event-b"],
      children: ["event-f"],
      inputs: [occurrence("occ-d-b", state("state-b"))],
      outputStateIds: ["state-d"],
    }),
    eventRecord({
      id: "event-e",
      operation: mutationRecord("op-e", edit),
      revision: 2,
      parents: ["event-c"],
      children: ["event-f"],
      inputs: [occurrence("occ-e-c", state("state-c"))],
      outputStateIds: ["state-e"],
    }),
    eventRecord({
      id: "event-f",
      operation: mutationRecord("op-f", edit),
      revision: 3,
      parents: ["event-d", "event-e"],
      inputs: [occurrence("occ-f-d", state("state-d")), occurrence("occ-f-e", state("state-e"))],
      outputStateIds: ["state-f"],
    }),
  ];
  return graphRecord(states, events, { currentEventId: "event-f" });
}

function sharedAncestorGraph(): HistoryGraph {
  const ancestor = documentValue({
    documentId: "doc-product",
    revision: 0,
    name: "ancestor",
    residues: "AAAA",
  });
  const branchB = documentValue({
    documentId: "doc-product",
    revision: 1,
    name: "branch-b",
    residues: "AAAT",
  });
  const branchC = documentValue({
    documentId: "doc-product",
    revision: 1,
    name: "branch-c",
    residues: "AAAG",
  });
  const productD = documentValue({
    documentId: "doc-product",
    revision: 2,
    name: "product-d",
    residues: "AAATG",
  });
  const stateA = availableState("state-a", "source-product", ancestor);
  const stateB = availableState("state-b", "source-product", branchB);
  const stateC = availableState("state-c", "source-product", branchC);
  const stateD = availableState("state-d", "source-product", productD);
  const edit = (): MutationOperation => ({
    kind: "set-methylation",
    flags: { dam: true, dcm: false, ecoki: false },
  });
  const eventA = eventRecord({
    id: "event-a",
    operation: rootRecord("op-a", "Ancestor"),
    revision: 0,
    children: ["event-b", "event-c"],
    outputStateIds: ["state-a"],
  });
  const eventB = eventRecord({
    id: "event-b",
    operation: mutationRecord("op-b", edit(), "Branch B"),
    revision: 1,
    parents: ["event-a"],
    children: ["event-d"],
    inputs: [occurrence("occ-b-a", stateA, "template", null)],
    outputStateIds: ["state-b"],
  });
  const eventC = eventRecord({
    id: "event-c",
    operation: mutationRecord("op-c", edit(), "Branch C"),
    revision: 1,
    parents: ["event-a"],
    children: ["event-d"],
    inputs: [occurrence("occ-c-a", stateA, "template", null)],
    outputStateIds: ["state-c"],
  });
  const eventD = eventRecord({
    id: "event-d",
    operation: mutationRecord("op-d", edit(), "Merge branches"),
    revision: 2,
    parents: ["event-b", "event-c"],
    inputs: [
      occurrence("occ-d-b", stateB, "branch", null),
      occurrence("occ-d-c", stateC, "branch", null),
    ],
    outputStateIds: ["state-d"],
  });
  return graphRecord([stateA, stateB, stateC, stateD], [eventA, eventB, eventC, eventD], {
    currentEventId: "event-d",
  });
}

function repeatedSourceGraph(): HistoryGraph {
  const source = documentValue({
    documentId: "doc-product",
    revision: 0,
    name: "ancestor",
    residues: "ACGT",
  });
  const product = documentValue({
    documentId: "doc-product",
    revision: 1,
    name: "repeat product",
    residues: "ACGTACGT",
  });
  const sourceState = availableState("state-source", "source-product", source);
  const productState = availableState("state-product", "source-product", product);
  const sourceEvent = eventRecord({
    id: "event-source",
    operation: rootRecord("op-source", "Imported source"),
    revision: source.revision,
    children: ["event-repeat"],
    outputStateIds: [sourceState.stateId],
  });
  const event = eventRecord({
    id: "event-repeat",
    operation: mutationRecord(
      "op-repeat",
      { kind: "insert", at: { kind: "caret", start: 4, end: 4 }, residues: "ACGT" },
      "Use the same source twice",
    ),
    revision: 1,
    parents: [sourceEvent.id],
    inputs: [
      occurrence("occ-first", sourceState, "first", { kind: "unknown", raw: { slot: 1 } }),
      occurrence("occ-second", sourceState, "second", { kind: "unknown", raw: { slot: 2 } }),
    ],
    outputStateIds: ["state-product"],
  });
  return graphRecord([sourceState, productState], [sourceEvent, event]);
}

function transformChainGraph(): HistoryGraph {
  const baseDocument = documentValue({
    documentId: "doc-product",
    revision: 0,
    name: "base",
    residues: "ACGT",
  });
  const baseState = availableState("state-base", "source-product", baseDocument);
  const edit: MutationOperation = {
    kind: "set-methylation",
    flags: { dam: true, dcm: false, ecoki: false },
  };
  const transformOne = transformState(
    "state-transform-one",
    "source-product",
    "doc-product",
    "state-base",
    0,
    1,
    edit,
  );
  const transformTwo = transformState(
    "state-transform-two",
    "source-product",
    "doc-product",
    "state-transform-one",
    1,
    2,
    edit,
  );
  const baseEvent = eventRecord({
    id: "event-base",
    operation: rootRecord("op-base", "Imported base"),
    revision: 0,
    children: ["event-transform-one"],
    outputStateIds: ["state-base"],
  });
  const firstEvent = eventRecord({
    id: "event-transform-one",
    operation: mutationRecord("op-transform-one", edit, "First transform"),
    revision: 1,
    parents: ["event-base"],
    children: ["event-transform-two"],
    inputs: [occurrence("occ-transform-one", baseState)],
    outputStateIds: ["state-transform-one"],
  });
  const secondEvent = eventRecord({
    id: "event-transform-two",
    operation: mutationRecord("op-transform-two", edit, "Second transform"),
    revision: 2,
    parents: ["event-transform-one"],
    inputs: [occurrence("occ-transform-two", transformOne)],
    outputStateIds: ["state-transform-two"],
  });
  return graphRecord(
    [baseState, transformOne, transformTwo],
    [baseEvent, firstEvent, secondEvent],
    {
      currentEventId: "event-transform-two",
      currentStateId: "state-transform-two",
    },
  );
}

function descendantTransformBaseGraph(): HistoryGraph {
  const ancestorDocument = documentValue({
    documentId: "doc-product",
    revision: 1,
    name: "ancestor",
    residues: "ACGT",
  });
  const descendantDocument = documentValue({
    documentId: "doc-product",
    revision: 0,
    name: "descendant",
    residues: "ACG",
  });
  const ancestorState = availableState("state-ancestor", "source-product", ancestorDocument);
  const descendantState = availableState("state-descendant", "source-product", descendantDocument);
  const edit: MutationOperation = {
    kind: "set-methylation",
    flags: { dam: true, dcm: false, ecoki: false },
  };
  const transform = transformState(
    "state-transform",
    "source-product",
    "doc-product",
    "state-descendant",
    0,
    1,
    edit,
  );
  const ancestorEvent = eventRecord({
    id: "event-ancestor",
    operation: rootRecord("op-ancestor", "Ancestor with a transform"),
    revision: 1,
    children: ["event-descendant"],
    outputStateIds: ["state-ancestor", "state-transform"],
  });
  const descendantEvent = eventRecord({
    id: "event-descendant",
    operation: mutationRecord("op-descendant", edit, "Descendant base"),
    revision: 0,
    parents: ["event-ancestor"],
    inputs: [occurrence("occ-descendant", ancestorState)],
    outputStateIds: ["state-descendant"],
  });
  return graphRecord(
    [ancestorState, descendantState, transform],
    [ancestorEvent, descendantEvent],
    {
      currentEventId: "event-descendant",
      currentStateId: "state-descendant",
    },
  );
}

function unrelatedBranchTransformGraph(): HistoryGraph {
  const sharedDocument = documentValue({
    documentId: "doc-product",
    revision: 0,
    name: "shared",
    residues: "ACGT",
  });
  const branchDocument = documentValue({
    documentId: "doc-product",
    revision: 1,
    name: "sibling branch",
    residues: "ACGTA",
  });
  const sharedState = availableState("state-shared", "source-product", sharedDocument);
  const branchState = availableState("state-branch", "source-product", branchDocument);
  const edit: MutationOperation = {
    kind: "set-methylation",
    flags: { dam: true, dcm: false, ecoki: false },
  };
  const transform = transformState(
    "state-transform",
    "source-product",
    "doc-product",
    "state-branch",
    1,
    2,
    edit,
  );
  const sharedEvent = eventRecord({
    id: "event-shared",
    operation: rootRecord("op-shared", "Shared root"),
    revision: 0,
    children: ["event-main", "event-branch"],
    outputStateIds: ["state-shared"],
  });
  const mainEvent = eventRecord({
    id: "event-main",
    operation: mutationRecord("op-main", edit, "Main transform"),
    revision: 2,
    parents: ["event-shared"],
    inputs: [occurrence("occ-main", sharedState)],
    outputStateIds: ["state-transform"],
  });
  const branchEvent = eventRecord({
    id: "event-branch",
    operation: mutationRecord("op-branch", edit, "Sibling branch"),
    revision: 1,
    parents: ["event-shared"],
    inputs: [occurrence("occ-branch", sharedState)],
    outputStateIds: ["state-branch"],
    branchId: "branch-alt",
  });
  return graphRecord([sharedState, branchState, transform], [sharedEvent, mainEvent, branchEvent], {
    branches: [
      {
        id: "branch-main",
        name: "main",
        headEventId: "event-main",
        createdAt: TIMESTAMP,
      },
      {
        id: "branch-alt",
        name: "alternative",
        headEventId: "event-branch",
        createdAt: TIMESTAMP,
      },
    ],
    currentBranchId: "branch-main",
    currentEventId: "event-main",
    currentStateId: "state-transform",
  });
}

function alternateBranchGraph(): HistoryGraph {
  const ancestor = documentValue({
    documentId: "doc-product",
    revision: 0,
    name: "ancestor",
    residues: "AAAA",
  });
  const branchB = documentValue({
    documentId: "doc-product",
    revision: 1,
    name: "branch-b",
    residues: "AAAT",
  });
  const branchC = documentValue({
    documentId: "doc-product",
    revision: 1,
    name: "branch-c",
    residues: "AAAG",
  });
  const stateA = availableState("state-a", "source-product", ancestor);
  const stateB = availableState("state-b", "source-product", branchB);
  const stateC = availableState("state-c", "source-product", branchC);
  const edit: MutationOperation = {
    kind: "set-methylation",
    flags: { dam: true, dcm: false, ecoki: false },
  };
  const eventA = eventRecord({
    id: "event-a",
    operation: rootRecord("op-a", "Ancestor"),
    revision: 0,
    children: ["event-b", "event-c"],
    outputStateIds: ["state-a"],
  });
  const eventB = eventRecord({
    id: "event-b",
    operation: mutationRecord("op-b", edit, "Main branch"),
    revision: 1,
    parents: ["event-a"],
    inputs: [occurrence("occ-b-a", stateA)],
    outputStateIds: ["state-b"],
  });
  const eventC = eventRecord({
    id: "event-c",
    operation: mutationRecord("op-c", edit, "Alternate branch"),
    revision: 1,
    parents: ["event-a"],
    inputs: [occurrence("occ-c-a", stateA)],
    outputStateIds: ["state-c"],
    branchId: "branch-alt",
  });
  return graphRecord([stateA, stateB, stateC], [eventA, eventB, eventC], {
    branches: [
      {
        id: "branch-main",
        name: "main",
        headEventId: "event-b",
        createdAt: TIMESTAMP,
      },
      {
        id: "branch-alt",
        name: "alternative",
        headEventId: "event-c",
        createdAt: TIMESTAMP,
      },
    ],
    currentBranchId: "branch-main",
    currentEventId: "event-b",
    currentStateId: "state-b",
  });
}

function unavailableSnapshotGraph(): HistoryGraph {
  const rootDocument = documentValue({
    documentId: "doc-product",
    revision: 0,
    name: "root",
    residues: "ACGT",
  });
  const rootState = availableState("state-root", "source-product", rootDocument);
  const unavailable = unavailableState(
    "state-unavailable",
    "source-product",
    "doc-product",
    1,
    "sequence unavailable",
  );
  const rootEvent = eventRecord({
    id: "event-root",
    operation: rootRecord("op-root", "Imported root"),
    revision: 0,
    children: ["event-unavailable"],
    outputStateIds: [rootState.stateId],
  });
  const event = eventRecord({
    id: "event-unavailable",
    operation: unavailableRecord(
      "op-unavailable",
      "Unknown imported operation",
      { raw: 1 },
      "no executor",
    ),
    revision: 1,
    parents: [rootEvent.id],
    inputs: [occurrence("occ-unavailable", rootState)],
    author: null,
    timestamp: null,
    outputStateIds: ["state-unavailable"],
  });
  return graphRecord([rootState, unavailable], [rootEvent, event]);
}

function unavailableRootAncestorGraph(): HistoryGraph {
  const unavailableRoot = unavailableState(
    "state-root-unavailable",
    "source-product",
    "doc-product",
    0,
    "root snapshot unavailable",
  );
  const currentDocument = documentValue({
    documentId: "doc-product",
    revision: 1,
    name: "current after unavailable root",
    residues: "ACGT",
  });
  const currentState = availableState("state-current", "source-product", currentDocument);
  const unavailableRootEvent = eventRecord({
    id: "event-root-unavailable",
    operation: unavailableRecord(
      "op-root-unavailable",
      "Imported modifier-only leaf",
      { raw: 1 },
      "no executor",
    ),
    revision: 0,
    children: ["event-current"],
    outputStateIds: [unavailableRoot.stateId],
  });
  const currentEvent = eventRecord({
    id: "event-current",
    operation: mutationRecord(
      "op-current",
      { kind: "set-methylation", flags: { dam: true, dcm: false, ecoki: false } },
      "Current edit",
    ),
    revision: 1,
    parents: [unavailableRootEvent.id],
    inputs: [occurrence("occ-current-root", unavailableRoot)],
    outputStateIds: [currentState.stateId],
  });
  return graphRecord([unavailableRoot, currentState], [unavailableRootEvent, currentEvent]);
}

function mutableGraph(graph: HistoryGraph): Record<string, unknown> {
  return cloneJson(graph);
}

function requiredEvent(graph: HistoryGraph, eventId: string): HistoryEventRecord {
  const event = graph.events.find((entry) => entry.id === eventId);
  if (event === undefined) {
    throw new Error(`Missing test event ${eventId}`);
  }
  return event;
}

function requiredAvailableSnapshotState(
  graph: HistoryGraph,
  stateId: string,
): Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "available" }> {
  const state = requiredState(graph, stateId);
  if (state.kind !== "snapshot" || state.availability !== "available") {
    throw new Error(`State ${stateId} is not an available snapshot`);
  }
  return state;
}

function authorityHistory(authority: DocumentAuthority, documentId: string): HistoryGraph {
  const history = authority.getHistory(documentId);
  if (history === null) {
    throw new Error(`History ${documentId} is missing`);
  }
  return history;
}

function acceptedEventId(result: { readonly historyEventId: string | null }): string {
  if (result.historyEventId === null) {
    throw new Error("Expected an accepted history event");
  }
  return result.historyEventId;
}

function primerValue(id: string, sequence = "ACGT"): Record<string, unknown> {
  return {
    id,
    name: id,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

function operationFor(value: Record<string, unknown>): MutationOperation {
  return value as unknown as MutationOperation;
}

interface MutationRecordingCase {
  readonly kind: MutationOperation["kind"];
  readonly document: MoleculeDocument;
  readonly operation: MutationOperation;
  readonly failure: Record<string, unknown>;
  readonly failureReason: "invalid" | "forbidden";
  readonly failureCode: string;
}

function recordingMutationCases(): readonly MutationRecordingCase[] {
  const residues = "A".repeat(12);
  const baseDocument = makeDocument({ residues });
  const featureDocument = makeDocument({
    residues,
    features: [feature("f1", 0, 2)],
  });
  const primerDocument = makeDocument({
    residues,
    primers: [primerValue("p1")],
  });
  const translationDocument = makeDocument({
    residues,
    translations: [translation("t1", 0, 6)],
  });
  return [
    {
      kind: "insert",
      document: baseDocument,
      operation: operationFor({
        kind: "insert",
        at: { kind: "caret", start: 12, end: 12 },
        residues: "GG",
      }),
      failure: {
        kind: "insert",
        at: { kind: "caret", start: 13, end: 13 },
        residues: "GG",
      },
      failureReason: "invalid",
      failureCode: "span.caret-out-of-bounds",
    },
    {
      kind: "delete",
      document: baseDocument,
      operation: operationFor({
        kind: "delete",
        span: { kind: "range", start: 1, end: 3 },
      }),
      failure: {
        kind: "delete",
        span: { kind: "range", start: 0, end: 13 },
      },
      failureReason: "invalid",
      failureCode: "span.range-out-of-bounds",
    },
    {
      kind: "replace",
      document: baseDocument,
      operation: operationFor({
        kind: "replace",
        span: { kind: "range", start: 1, end: 3 },
        residues: "TT",
      }),
      failure: {
        kind: "replace",
        span: { kind: "range", start: 1, end: 3 },
        residues: "X",
      },
      failureReason: "invalid",
      failureCode: "command.invalid-residues",
    },
    {
      kind: "reverse-complement",
      document: baseDocument,
      operation: operationFor({
        kind: "reverse-complement",
        target: { kind: "whole" },
      }),
      failure: {
        kind: "reverse-complement",
        target: {
          kind: "range",
          span: { kind: "range", start: 0, end: 13 },
        },
      },
      failureReason: "invalid",
      failureCode: "span.range-out-of-bounds",
    },
    {
      kind: "add-feature",
      document: featureDocument,
      operation: operationFor({
        kind: "add-feature",
        feature: feature("f2", 0, 2),
      }),
      failure: {
        kind: "add-feature",
        feature: feature("f1", 0, 2),
      },
      failureReason: "invalid",
      failureCode: "command.feature-id-exists",
    },
    {
      kind: "update-feature",
      document: featureDocument,
      operation: operationFor({
        kind: "update-feature",
        featureId: "f1",
        feature: feature("f1", 1, 3, { name: "edited" }),
      }),
      failure: {
        kind: "update-feature",
        featureId: "missing",
        feature: feature("missing", 0, 2),
      },
      failureReason: "invalid",
      failureCode: "command.feature-not-found",
    },
    {
      kind: "remove-feature",
      document: featureDocument,
      operation: operationFor({
        kind: "remove-feature",
        featureId: "f1",
      }),
      failure: {
        kind: "remove-feature",
        featureId: "missing",
      },
      failureReason: "invalid",
      failureCode: "command.feature-not-found",
    },
    {
      kind: "add-primer",
      document: primerDocument,
      operation: operationFor({
        kind: "add-primer",
        primer: primerValue("p2"),
      }),
      failure: {
        kind: "add-primer",
        primer: primerValue("p1"),
      },
      failureReason: "invalid",
      failureCode: "command.primer-id-exists",
    },
    {
      kind: "update-primer",
      document: primerDocument,
      operation: operationFor({
        kind: "update-primer",
        primerId: "p1",
        primer: primerValue("p1", "TGCA"),
      }),
      failure: {
        kind: "update-primer",
        primerId: "missing",
        primer: primerValue("missing"),
      },
      failureReason: "invalid",
      failureCode: "command.primer-not-found",
    },
    {
      kind: "remove-primer",
      document: primerDocument,
      operation: operationFor({
        kind: "remove-primer",
        primerId: "p1",
      }),
      failure: {
        kind: "remove-primer",
        primerId: "missing",
      },
      failureReason: "invalid",
      failureCode: "command.primer-not-found",
    },
    {
      kind: "add-translation",
      document: translationDocument,
      operation: operationFor({
        kind: "add-translation",
        translation: translation("t2", 0, 6),
      }),
      failure: {
        kind: "add-translation",
        translation: translation("t1", 0, 6),
      },
      failureReason: "invalid",
      failureCode: "command.translation-id-exists",
    },
    {
      kind: "update-translation",
      document: translationDocument,
      operation: operationFor({
        kind: "update-translation",
        translationId: "t1",
        translation: translation("t1", 0, 6, { notes: "edited" }),
      }),
      failure: {
        kind: "update-translation",
        translationId: "missing",
        translation: translation("missing", 0, 6),
      },
      failureReason: "invalid",
      failureCode: "command.translation-not-found",
    },
    {
      kind: "remove-translation",
      document: translationDocument,
      operation: operationFor({
        kind: "remove-translation",
        translationId: "t1",
      }),
      failure: {
        kind: "remove-translation",
        translationId: "missing",
      },
      failureReason: "invalid",
      failureCode: "command.translation-not-found",
    },
    {
      kind: "set-topology",
      document: baseDocument,
      operation: operationFor({
        kind: "set-topology",
        topology: "circular",
        origin: 0,
      }),
      failure: {
        kind: "set-topology",
        topology: "circular",
        origin: 2,
      },
      failureReason: "forbidden",
      failureCode: "authority.origin-unsupported",
    },
    {
      kind: "set-methylation",
      document: baseDocument,
      operation: operationFor({
        kind: "set-methylation",
        flags: { dam: true, dcm: false, ecoki: false },
      }),
      failure: {
        kind: "set-methylation",
        flags: { dam: "yes", dcm: false, ecoki: false },
      },
      failureReason: "invalid",
      failureCode: "schema.invalid_union",
    },
    {
      kind: "set-document-properties",
      document: baseDocument,
      operation: operationFor({
        kind: "set-document-properties",
        name: "after",
        properties: { ...EMPTY_DOCUMENT_PROPERTIES, description: "recorded" },
      }),
      failure: {
        kind: "set-document-properties",
        name: " ",
        properties: EMPTY_DOCUMENT_PROPERTIES,
      },
      failureReason: "invalid",
      failureCode: "command.name-blank",
    },
    {
      kind: "compound",
      document: featureDocument,
      operation: operationFor({
        kind: "compound",
        edits: [
          {
            kind: "insert",
            at: { kind: "caret", start: 12, end: 12 },
            residues: "GG",
          },
          {
            kind: "add-feature",
            feature: feature("f2", 0, 2),
          },
        ],
      }),
      failure: {
        kind: "compound",
        edits: [
          {
            kind: "insert",
            at: { kind: "caret", start: 12, end: 12 },
            residues: "GG",
          },
          {
            kind: "add-feature",
            feature: feature("f1", 0, 2),
          },
        ],
      },
      failureReason: "invalid",
      failureCode: "command.feature-id-exists",
    },
  ];
}

describe("History contract", () => {
  it("expresses a two-independent-source product with ordered occurrences", () => {
    const graph = expectValid(parseHistoryGraph(independentSourceGraph()));
    expect(graph.schemaVersion).toBe(2);
    const event = graph.events.find((entry) => entry.id === "event-product");
    if (event === undefined) throw new Error("Missing product event");
    expect(event.inputs.map((input) => [input.occurrenceId, input.role])).toEqual([
      ["occ-vector", "vector"],
      ["occ-insert", "insert"],
    ]);
    expect(requiredState(graph, "state-vector").sourceId).toBe("source-vector");
    expect(requiredState(graph, "state-insert").sourceId).toBe("source-insert");
    const vectorDocument = requiredAvailableDocument(graph, "state-vector");
    const insertDocument = requiredAvailableDocument(graph, "state-insert");
    expect(vectorDocument.residues).toBe("ACGT");
    expect(insertDocument.residues).toBe("ACGT");
    expect(vectorDocument.metadata).toEqual({ sourceKind: "vector", note: "vector metadata" });
    expect(insertDocument.metadata).toEqual({ sourceKind: "insert", note: "insert metadata" });
    expect(vectorDocument.documentId).toBe("doc-vector");
    expect(insertDocument.documentId).toBe("doc-insert");
    expect(at(event.inputs, 0).contribution).toMatchObject({
      kind: "recorded",
      outputStateId: "state-product",
      orientation: "forward",
    });
    expect(at(event.inputs, 1).contribution).toMatchObject({
      kind: "recorded",
      outputStateId: "state-product",
      orientation: "reverse",
    });
  });

  it("retains multi-generation ancestry from independent roots into one product", () => {
    const parsed = parseHistoryGraph(multiGenerationIndependentSourceGraph());
    const graph = expectValid(parsed);
    expect(
      graph.events.filter((event) => event.parents.length === 0).map((event) => event.id),
    ).toEqual(["event-vector-0", "event-insert-0"]);
    const productEvent = graph.events.find((event) => event.id === "event-product");
    expect(productEvent?.parents).toEqual(["event-vector-1", "event-insert-1"]);
    expect(productEvent?.inputs.map((input) => input.stateId)).toEqual([
      "state-vector-1",
      "state-insert-1",
    ]);
    expect(requiredAvailableDocument(graph, "state-vector-0").name).toBe("vector root");
    expect(requiredAvailableDocument(graph, "state-vector-1").metadata).toEqual({
      note: "vector-specific annotation",
    });
    expect(requiredAvailableDocument(graph, "state-insert-1").metadata).toEqual({
      note: "insert-specific annotation",
    });
    expect(productEvent?.operation.parameters).toEqual({ method: "unknown-preserved" });
  });

  it("round-trips v2 graphs through JSON without changing identities or order", () => {
    const graph = expectValid(parseHistoryGraph(sharedAncestorGraph()));
    const text = JSON.stringify(graph);
    const reparsed = expectValid(parseHistoryGraph(JSON.parse(text) as unknown));
    expect(reparsed).toEqual(graph);
    expect(JSON.stringify(reparsed)).toBe(text);
  });

  it("retains shared ancestor identity across A -> B/C -> D branches", () => {
    const graph = expectValid(parseHistoryGraph(sharedAncestorGraph()));
    expect(graph.states.filter((state) => state.stateId === "state-a")).toHaveLength(1);
    const eventB = graph.events.find((event) => event.id === "event-b");
    const eventC = graph.events.find((event) => event.id === "event-c");
    const eventD = graph.events.find((event) => event.id === "event-d");
    expect(eventB?.inputs.map((input) => input.stateId)).toEqual(["state-a"]);
    expect(eventC?.inputs.map((input) => input.stateId)).toEqual(["state-a"]);
    expect(eventB?.inputs[0]?.occurrenceId).not.toBe(eventC?.inputs[0]?.occurrenceId);
    expect(eventD?.parents).toEqual(["event-b", "event-c"]);
    expect(eventD?.inputs.map((input) => input.stateId)).toEqual(["state-b", "state-c"]);
    expect(eventD?.outputStateIds).toEqual(["state-d"]);
  });

  it("retains ancestry through a nested diamond without duplicating shared states", () => {
    const graph = expectValid(parseHistoryGraph(nestedDiamondGraph()));
    expect(graph.states.filter((state) => state.stateId === "state-a")).toHaveLength(1);
    const product = graph.events.find((event) => event.id === "event-f");
    expect(product?.parents).toEqual(["event-d", "event-e"]);
    expect(product?.inputs.map((input) => input.stateId)).toEqual(["state-d", "state-e"]);
  });

  it("selects the current output by state identity, not output array order", () => {
    const first = availableState(
      "state-output-a",
      "source-output-a",
      documentValue({
        documentId: "doc-product",
        revision: 1,
        name: "same sequence, annotation A",
        residues: "ACGT",
        metadata: { annotation: "A" },
      }),
    );
    const second = availableState(
      "state-output-b",
      "source-output-b",
      documentValue({
        documentId: "doc-product",
        revision: 1,
        name: "same sequence, annotation B",
        residues: "ACGT",
        metadata: { annotation: "B" },
      }),
    );
    const event = eventRecord({
      id: "event-two-outputs",
      operation: rootRecord("op-two-outputs", "Imported multi-output event"),
      revision: 1,
      outputStateIds: [first.stateId, second.stateId],
    });
    const graph = graphRecord([first, second], [event], {
      currentStateId: second.stateId,
    });
    const reversed = {
      ...graph,
      events: [{ ...event, outputStateIds: [second.stateId, first.stateId] }],
    };
    expect(currentSnapshotDocument(expectValid(parseHistoryGraph(graph)))?.metadata).toEqual({
      annotation: "B",
    });
    expect(currentSnapshotDocument(expectValid(parseHistoryGraph(reversed)))?.metadata).toEqual({
      annotation: "B",
    });
  });

  it("treats repeated use of one source as two distinct ordered occurrences", () => {
    const graph = expectValid(parseHistoryGraph(repeatedSourceGraph()));
    const event = graph.events.find((entry) => entry.id === "event-repeat");
    if (event === undefined) throw new Error("Missing repeated-input event");
    expect(event.inputs).toHaveLength(2);
    expect(event.inputs.map((input) => input.occurrenceId)).toEqual(["occ-first", "occ-second"]);
    expect(event.inputs.map((input) => input.stateId)).toEqual(["state-source", "state-source"]);
    expect(event.inputs.map((input) => input.sourceId)).toEqual([
      "source-product",
      "source-product",
    ]);
    expect(event.inputs.map((input) => input.role)).toEqual(["first", "second"]);
    expect(event.inputs.map((input) => input.contribution)).toEqual([
      { kind: "unknown", raw: { slot: 1 } },
      { kind: "unknown", raw: { slot: 2 } },
    ]);
    expect(graph.states.filter((state) => state.stateId === "state-source")).toHaveLength(1);
  });

  it("validates explicit contribution references and bounds while preserving unknown metadata", () => {
    const graph = expectValid(parseHistoryGraph(independentSourceGraph()));
    const productEvent = graph.events.find((event) => event.id === "event-product");
    const contribution = productEvent?.inputs[1]?.contribution;
    expect(contribution?.kind).toBe("recorded");
    if (contribution?.kind === "recorded") {
      expect(contribution.orientation).toBe("reverse");
      expect(contribution.outputStateId).toBe("state-product");
    }

    const unknown = expectValid(parseHistoryGraph(repeatedSourceGraph()));
    expect(
      unknown.events
        .find((event) => event.id === "event-repeat")
        ?.inputs.map((input) => input.contribution),
    ).toEqual([
      { kind: "unknown", raw: { slot: 1 } },
      { kind: "unknown", raw: { slot: 2 } },
    ]);

    const invalidOutput = mutableGraph(independentSourceGraph());
    const product = array(invalidOutput["events"]).find(
      (entry) => record(entry)["id"] === "event-product",
    );
    if (product === undefined) throw new Error("Missing product event");
    const input = record(at(array(record(product)["inputs"]), 0));
    record(input["contribution"])["outputStateId"] = "state-vector";
    expectIssue(historyIssues(invalidOutput), "history.contribution-output-not-produced");

    const outOfBounds = mutableGraph(independentSourceGraph());
    const outProduct = array(outOfBounds["events"]).find(
      (entry) => record(entry)["id"] === "event-product",
    );
    if (outProduct === undefined) throw new Error("Missing product event");
    const outInput = record(at(array(record(outProduct)["inputs"]), 0));
    const recorded = record(outInput["contribution"]);
    recorded["inputSpans"] = [{ kind: "range", start: 0, end: 5 }];
    expectIssue(historyIssues(outOfBounds), "span.range-out-of-bounds");
  });

  it("distinguishes available from unavailable snapshots without fabricating sequence", () => {
    const available = expectValid(parseHistoryGraph(independentSourceGraph()));
    const availableStateEntry = available.states.find((state) => state.stateId === "state-vector");
    expect(availableStateEntry?.kind).toBe("snapshot");
    if (availableStateEntry?.kind === "snapshot") {
      expect(availableStateEntry.availability).toBe("available");
    }
    expect(availableDocument(availableStateEntry)?.residues).toBe("ACGT");

    const unavailable = expectValid(parseHistoryGraph(unavailableSnapshotGraph()));
    const unavailableEntry = unavailable.states.find(
      (state) => state.stateId === "state-unavailable",
    );
    expect(unavailableEntry?.kind).toBe("snapshot");
    if (unavailableEntry?.kind === "snapshot" && unavailableEntry.availability === "unavailable") {
      expect("document" in unavailableEntry).toBe(false);
      expect(unavailableEntry.reason).toBe("sequence unavailable");
    }
    expect(currentSnapshotDocument(unavailable)).toBeNull();

    const missingDocument = mutableGraph(independentSourceGraph());
    const state = record(at(array(missingDocument["states"]), 0));
    delete state["document"];
    expect(historyIssues(missingDocument)).not.toHaveLength(0);

    const extraDocument = mutableGraph(unavailableSnapshotGraph());
    const extraStates = array(extraDocument["states"]);
    const extraUnavailable = extraStates.find(
      (entry) => record(entry)["stateId"] === "state-unavailable",
    );
    if (extraUnavailable === undefined) throw new Error("Missing unavailable state");
    record(extraUnavailable)["document"] = documentValue({
      documentId: "doc-product",
      revision: 1,
      residues: "ACGT",
    });
    expect(historyIssues(extraDocument)).not.toHaveLength(0);

    const invalid = mutableGraph(independentSourceGraph());
    record(at(array(invalid["states"]), 1))["stateId"] = "state-vector";
    expect(currentSnapshotDocument(invalid as unknown as HistoryGraph)).toBeNull();
  });

  it("retains unknown historical operation metadata as non-executable", () => {
    const graph = expectValid(parseHistoryGraph(unavailableSnapshotGraph()));
    const event = at(graph.events, 1);
    expect(event.operation.label).toBe("Unknown imported operation");
    expect(event.operation.parameters).toEqual({ raw: 1 });
    expect(event.operation.execution).toEqual({ kind: "unavailable", reason: "no executor" });
    expect(event.author).toBeNull();
    expect(event.timestamp).toBeNull();
    expect(currentSnapshotDocument(graph)).toBeNull();

    const badMutation = mutableGraph(sharedAncestorGraph());
    const badEvent = record(at(array(badMutation["events"]), 0));
    record(badEvent["operation"])["execution"] = {
      kind: "mutation",
      operation: { kind: "historical-teleport" },
    };
    expect(historyIssues(badMutation)).not.toHaveLength(0);

    const command = cloneJson(fixtureRecord("command-compound.json"));
    command["operation"] = { kind: "historical-teleport" };
    expect(validateDocumentCommand(command)).not.toHaveLength(0);
  });

  it("rejects duplicate occurrence identity and dangling references", () => {
    const duplicate = mutableGraph(repeatedSourceGraph());
    const repeatedEvent = array(duplicate["events"]).find(
      (entry) => record(entry)["id"] === "event-repeat",
    );
    if (repeatedEvent === undefined) throw new Error("Missing repeated event");
    const inputs = array(record(repeatedEvent)["inputs"]);
    record(at(inputs, 1))["occurrenceId"] = record(at(inputs, 0))["occurrenceId"];
    expectIssue(historyIssues(duplicate), "history.duplicate-occurrence-id");

    const danglingInput = mutableGraph(independentSourceGraph());
    const productEvent = array(danglingInput["events"]).find(
      (entry) => record(entry)["id"] === "event-product",
    );
    if (productEvent === undefined) throw new Error("Missing product event");
    const firstInput = record(at(array(record(productEvent)["inputs"]), 0));
    firstInput["stateId"] = "state-missing";
    expectIssue(historyIssues(danglingInput), "history.unknown-state");

    const danglingOutput = mutableGraph(independentSourceGraph());
    const outputEvent = array(danglingOutput["events"]).find(
      (entry) => record(entry)["id"] === "event-product",
    );
    if (outputEvent === undefined) throw new Error("Missing product output event");
    record(outputEvent)["outputStateIds"] = ["state-missing"];
    expectIssue(historyIssues(danglingOutput), "history.unknown-state");

    const sourceDocument = documentValue({
      documentId: "doc-product",
      revision: 0,
      residues: "ACGT",
    });
    const sourceState = availableState("state-source", "source-product", sourceDocument);
    const danglingBase = transformState(
      "state-transform",
      "source-product",
      "doc-product",
      "state-missing",
      0,
      1,
      { kind: "set-methylation", flags: { dam: true, dcm: false, ecoki: false } },
    );
    const baseEvent = eventRecord({
      id: "event-transform",
      operation: mutationRecord("op-transform", {
        kind: "set-methylation",
        flags: { dam: true, dcm: false, ecoki: false },
      }),
      revision: 1,
      outputStateIds: ["state-transform"],
    });
    expectIssue(
      historyIssues(graphRecord([sourceState, danglingBase], [baseEvent])),
      "history.unknown-state",
    );
  });

  it("rejects duplicate state producers, self-consumption, and input/parent contradictions", () => {
    const duplicateProducer = mutableGraph(independentSourceGraph());
    const productEventRecord = array(duplicateProducer["events"]).find(
      (entry) => record(entry)["id"] === "event-product",
    );
    if (productEventRecord === undefined) throw new Error("Missing product event");
    const productEvent = record(productEventRecord);
    productEvent["outputStateIds"] = ["state-product", "state-product"];
    expectIssue(historyIssues(duplicateProducer), "history.duplicate-state-producer");

    const selfConsumer = mutableGraph(independentSourceGraph());
    const selfEventRecord = array(selfConsumer["events"]).find(
      (entry) => record(entry)["id"] === "event-product",
    );
    if (selfEventRecord === undefined) throw new Error("Missing product event");
    const selfEvent = record(selfEventRecord);
    const selfState = requiredState(independentSourceGraph(), "state-product");
    selfEvent["inputs"] = [occurrence("occ-self", selfState)];
    expectIssue(historyIssues(selfConsumer), "history.self-consuming-event");

    const contradictory = mutableGraph(nestedDiamondGraph());
    const branch = record(at(array(contradictory["events"]), 1));
    const branchInput = record(at(array(branch["inputs"]), 0));
    branchInput["stateId"] = "state-c";
    expectIssue(historyIssues(contradictory), "history.event-parent-input-producer-mismatch");

    const missingParent = mutableGraph(nestedDiamondGraph());
    record(at(array(missingParent["events"]), 1))["parents"] = [];
    expectIssue(historyIssues(missingParent), "history.event-parent-input-producer-mismatch");
  });

  it("rejects consuming a state produced by a future descendant", () => {
    const futureDependency = mutableGraph(nestedDiamondGraph());
    const events = array(futureDependency["events"]);
    const branch = events.find((entry) => record(entry)["id"] === "event-b");
    if (branch === undefined) throw new Error("Missing branch event");
    const input = record(at(array(record(branch)["inputs"]), 0));
    input["stateId"] = "state-f";
    input["sourceId"] = "source-product";
    input["revision"] = 3;
    expectIssue(historyIssues(futureDependency), "history.event-parent-input-producer-mismatch");
  });

  it("rejects event cycles even when the cycle has no root", () => {
    const cyclic = mutableGraph(nestedDiamondGraph());
    const events = array(cyclic["events"]);
    const root = events.find((entry) => record(entry)["id"] === "event-a");
    const product = events.find((entry) => record(entry)["id"] === "event-f");
    if (root === undefined || product === undefined)
      throw new Error("Missing cycle fixture events");
    record(root)["parents"] = ["event-f"];
    record(product)["children"] = ["event-a"];
    expectIssue(historyIssues(cyclic), "history.cycle");
  });

  it("rejects duplicate state/operation identity and source document conflicts", () => {
    const duplicateState = mutableGraph(independentSourceGraph());
    const states = array(duplicateState["states"]);
    record(at(states, 1))["stateId"] = record(at(states, 0))["stateId"];
    expectIssue(historyIssues(duplicateState), "history.duplicate-state-id");

    const duplicateOperation = mutableGraph(sharedAncestorGraph());
    const events = array(duplicateOperation["events"]);
    const firstOperation = record(record(at(events, 0))["operation"]);
    const secondOperation = record(record(at(events, 1))["operation"]);
    secondOperation["operationId"] = firstOperation["operationId"];
    expectIssue(historyIssues(duplicateOperation), "history.duplicate-operation-id");

    const sourceConflict = mutableGraph(independentSourceGraph());
    const conflictStates = array(sourceConflict["states"]);
    conflictStates.push(
      unavailableState("state-conflict-1", "source-shared", "doc-one", 0, null),
      unavailableState("state-conflict-2", "source-shared", "doc-two", 0, null),
    );
    expectIssue(historyIssues(sourceConflict), "history.source-document-conflict");
  });

  it("rejects invalid transform ancestry and event links", () => {
    const productDocument = documentValue({
      documentId: "doc-product",
      revision: 0,
      residues: "ACGT",
    });
    const availableBase = availableState("state-base", "source-product", productDocument);
    const unavailableBase = unavailableState(
      "state-unavailable-base",
      "source-product",
      "doc-product",
      0,
      null,
    );
    const edit: MutationOperation = {
      kind: "set-methylation",
      flags: { dam: true, dcm: false, ecoki: false },
    };
    const eventFor = (revision: number): HistoryEventRecord =>
      eventRecord({
        id: `event-transform-${String(revision)}`,
        operation: mutationRecord(`op-transform-${String(revision)}`, edit),
        revision,
        outputStateIds: ["state-transform"],
      });

    const baseRevisionMismatch = transformState(
      "state-transform",
      "source-product",
      "doc-product",
      "state-base",
      1,
      2,
      edit,
    );
    expectIssue(
      historyIssues(graphRecord([availableBase, baseRevisionMismatch], [eventFor(2)])),
      "history.transform-base-revision-mismatch",
    );

    const unavailableBaseTransform = transformState(
      "state-transform",
      "source-product",
      "doc-product",
      "state-unavailable-base",
      0,
      1,
      edit,
    );
    expectIssue(
      historyIssues(graphRecord([unavailableBase, unavailableBaseTransform], [eventFor(1)])),
      "history.transform-base-unavailable",
    );

    const cycleA = transformState(
      "state-transform-a",
      "source-product",
      "doc-product",
      "state-transform-b",
      0,
      1,
      edit,
    );
    const cycleB = transformState(
      "state-transform-b",
      "source-product",
      "doc-product",
      "state-transform-a",
      0,
      1,
      edit,
    );
    const cycleEvent = eventRecord({
      id: "event-cycle",
      operation: mutationRecord("op-cycle", edit),
      revision: 1,
      outputStateIds: ["state-transform-a"],
    });
    expectIssue(historyIssues(graphRecord([cycleA, cycleB], [cycleEvent])), "history.state-cycle");

    const asymmetric = mutableGraph(sharedAncestorGraph());
    record(at(array(asymmetric["events"]), 0))["children"] = ["event-b"];
    expectIssue(historyIssues(asymmetric), "history.parent-child-asymmetry");

    const unknownParent = mutableGraph(sharedAncestorGraph());
    record(at(array(unknownParent["events"]), 1))["parents"] = ["event-missing"];
    expectIssue(historyIssues(unknownParent), "history.unknown-parent");
  });

  it("accepts a valid transform chain whose bases come from ancestor events", () => {
    const graph = expectValid(parseHistoryGraph(transformChainGraph()));
    expect(graph.events.map((event) => event.id)).toEqual([
      "event-base",
      "event-transform-one",
      "event-transform-two",
    ]);
  });

  it("rejects transform bases produced by descendants, sibling branches and combined cycles", () => {
    expectIssue(
      historyIssues(descendantTransformBaseGraph()),
      "history.transform-base-not-ancestor",
    );
    expectIssue(
      historyIssues(unrelatedBranchTransformGraph()),
      "history.transform-base-not-ancestor",
    );
  });

  it("retains alternate branches and shared ancestry", () => {
    const graph = expectValid(parseHistoryGraph(alternateBranchGraph()));
    expect(graph.events.map((event) => event.id)).toEqual(["event-a", "event-b", "event-c"]);
    expect(graph.states.map((state) => state.stateId)).toEqual(["state-a", "state-b", "state-c"]);
  });

  it("rejects orphan states and disconnected or unretained history events", () => {
    const orphan = mutableGraph(independentSourceGraph());
    array(orphan["states"]).push(
      availableState(
        "state-orphan",
        "source-orphan",
        documentValue({
          documentId: "doc-product",
          revision: 0,
          name: "orphaned history payload",
          residues: "ACGT",
          metadata: { opaque: "must not survive trimming" },
        }),
      ),
    );
    expectIssue(historyIssues(orphan), "history.unproduced-state");

    const disconnected = mutableGraph(sharedAncestorGraph());
    array(disconnected["states"]).push(
      availableState(
        "state-detached",
        "source-detached",
        documentValue({
          documentId: "doc-product",
          revision: 0,
          name: "detached history",
          residues: "ACGT",
        }),
      ),
    );
    array(disconnected["events"]).push(
      eventRecord({
        id: "event-detached",
        operation: rootRecord("op-detached", "Detached imported history"),
        revision: 0,
        outputStateIds: ["state-detached"],
        branchId: "branch-orphan",
        legacyBlocks: [
          {
            blockType: "snapgene:opaque-history",
            payload: { raw: "detached opaque payload" },
            diagnostic: {
              code: "history.opaque",
              path: "$",
              message: "Preserved opaque block",
              severity: "warning",
            },
          },
        ],
      }),
    );
    array(disconnected["branches"]).push({
      id: "branch-orphan",
      name: "orphan",
      headEventId: "event-detached",
      createdAt: TIMESTAMP,
    });
    expectIssue(historyIssues(disconnected), "history.disconnected-event");

    const unretained = mutableGraph(sharedAncestorGraph());
    const stateD = requiredState(sharedAncestorGraph(), "state-d");
    array(unretained["states"]).push(
      availableState(
        "state-unretained",
        "source-product",
        documentValue({
          documentId: "doc-product",
          revision: 3,
          name: "stale future event",
          residues: "AAATG",
        }),
      ),
    );
    array(unretained["events"]).push(
      eventRecord({
        id: "event-unretained",
        operation: mutationRecord(
          "op-unretained",
          { kind: "set-methylation", flags: { dam: true, dcm: false, ecoki: false } },
          "Unretained descendant",
        ),
        revision: 3,
        parents: ["event-d"],
        inputs: [occurrence("occ-unretained", stateD)],
        outputStateIds: ["state-unretained"],
      }),
    );
    const currentEvent = array(unretained["events"]).find(
      (entry) => record(entry)["id"] === "event-d",
    );
    if (currentEvent === undefined) throw new Error("Missing current event");
    array(record(currentEvent)["children"]).push("event-unretained");
    expectIssue(historyIssues(unretained), "history.unretained-event");
  });

  it("preserves opaque legacy blocks on retained events", () => {
    const graph = mutableGraph(sharedAncestorGraph());
    const currentEvent = array(graph["events"]).find((entry) => record(entry)["id"] === "event-d");
    if (currentEvent === undefined) throw new Error("Missing current event");
    const block = {
      blockType: "snapgene:opaque-history",
      payload: { raw: "retained opaque payload" },
      diagnostic: {
        code: "history.opaque",
        path: "$",
        message: "Preserved opaque block",
        severity: "warning",
      },
    };
    record(currentEvent)["legacyBlocks"] = [block];
    const parsed = expectValid(parseHistoryGraph(graph));
    const retained = parsed.events.find((event) => event.id === "event-d");
    expect(retained?.legacyBlocks).toEqual([block]);
  });

  it("preserves in-place source identity and allocates a derived product source identity", () => {
    const source = documentValue({
      documentId: "doc-source",
      revision: 0,
      name: "source",
      residues: "ACGT",
    });
    const clock = {
      author: null,
      now: null,
      nextId: (() => {
        let counter = 0;
        return (prefix: string) => {
          counter += 1;
          return `${prefix}-${String(counter)}`;
        };
      })(),
    };
    const root = expectValid(parseHistoryGraph(createRootHistory(source, clock)));
    const rootStateId = at(at(root.events, 0).outputStateIds, 0);
    const rootState = requiredState(root, rootStateId);
    expect(root.events[0]?.author).toBeNull();
    expect(root.events[0]?.timestamp).toBeNull();

    const editedDocument = documentValue({
      documentId: "doc-source",
      revision: 1,
      name: "in place",
      residues: "ACGTT",
    });
    const operation: MutationOperation = {
      kind: "insert",
      at: { kind: "caret", start: 4, end: 4 },
      residues: "T",
    };
    const edited = expectValid(
      parseHistoryGraph(
        appendSnapshotEvent(root, {
          inputDocument: source,
          outputDocument: editedDocument,
          label: "In-place edit",
          parameters: {},
          clock,
          operation,
        }),
      ),
    );
    const editedEvent = at(edited.events, 1);
    expect(editedEvent.operation.execution).toEqual({ kind: "mutation", operation });
    const editedState = requiredState(edited, at(editedEvent.outputStateIds, 0));
    expect(editedState.sourceId).toBe(rootState.sourceId);

    const product = documentValue({
      documentId: "doc-product",
      revision: 2,
      name: "derived product",
      residues: "ACGTT",
    });
    const derived = expectValid(
      parseHistoryGraph(
        appendSnapshotEvent(edited, {
          inputDocument: editedDocument,
          outputDocument: product,
          label: "Derived product",
          parameters: {},
          clock,
          operation,
          derived: true,
        }),
      ),
    );
    expect(derived.documentId).toBe("doc-product");
    const derivedEvent = at(derived.events, 2);
    const derivedState = requiredState(derived, at(derivedEvent.outputStateIds, 0));
    expect(derivedState.sourceId).not.toBe(rootState.sourceId);
    expect(at(derivedEvent.inputs, 0).stateId).toBe(editedState.stateId);
    expect(at(derivedEvent.inputs, 0).sourceId).toBe(rootState.sourceId);
  });

  it("requires roots to be explicit root execution with no inputs and an available snapshot", () => {
    const rootGraph = sharedAncestorGraph();
    const rootEvent = rootGraph.events[0];
    expect(rootEvent?.operation.execution).toEqual({ kind: "root" });
    expect(rootEvent?.inputs).toEqual([]);

    const mislabeled = mutableGraph(sharedAncestorGraph());
    record(record(at(array(mislabeled["events"]), 0))["operation"])["execution"] = {
      kind: "unavailable",
      reason: null,
    };
    expectIssue(historyIssues(mislabeled), "history.root-execution");

    const withInputs = mutableGraph(sharedAncestorGraph());
    const rootInput = record(at(array(withInputs["events"]), 0));
    const rootState = record(at(array(withInputs["states"]), 0));
    array(rootInput["inputs"]).push({
      occurrenceId: "occ-root",
      stateId: record(rootState)["stateId"],
      sourceId: record(rootState)["sourceId"],
      revision: record(rootState)["revision"],
      role: null,
      contribution: null,
    });
    expectIssue(historyIssues(withInputs), "history.root-inputs");

    const parentedRoot = mutableGraph(sharedAncestorGraph());
    record(at(array(parentedRoot["events"]), 0))["parents"] = ["event-d"];
    expectIssue(historyIssues(parentedRoot), "history.root-parented");

    const descendantRoot = mutableGraph(sharedAncestorGraph());
    record(record(at(array(descendantRoot["events"]), 1))["operation"])["execution"] = {
      kind: "root",
    };
    expectIssue(historyIssues(descendantRoot), "history.root-parented");

    const unavailableRoot = mutableGraph(unavailableSnapshotGraph());
    const unavailableEvent = record(at(array(unavailableRoot["events"]), 1));
    const unavailableStateRecord = record(at(array(unavailableRoot["states"]), 1));
    record(at(array(unavailableRoot["events"]), 0))["outputStateIds"] = [
      record(unavailableStateRecord)["stateId"],
    ];
    record(unavailableEvent)["outputStateIds"] = [record(unavailableStateRecord)["stateId"]];
    expectIssue(historyIssues(unavailableRoot), "history.root-output-not-available-snapshot");
  });

  it("accepts a retained non-executable root with an unavailable output feeding the current event", () => {
    const graph = expectValid(parseHistoryGraph(unavailableRootAncestorGraph()));
    const rootState = requiredState(graph, "state-root-unavailable");
    expect(graph.currentEventId).toBe("event-current");
    expect(graph.currentStateId).toBe("state-current");
    expect(currentSnapshotDocument(graph)).toEqual(
      requiredAvailableDocument(graph, "state-current"),
    );
    expect(currentSnapshotDocument(graph)?.residues).toBe("ACGT");
    expect(rootState.kind).toBe("snapshot");
    if (rootState.kind === "snapshot" && rootState.availability === "unavailable") {
      expect(rootState.reason).toBe("root snapshot unavailable");
      expect("document" in rootState).toBe(false);
    }
    const currentEvent = graph.events.find((event) => event.id === "event-current");
    expect(currentEvent?.parents).toEqual(["event-root-unavailable"]);
    expect(currentEvent?.inputs.map((input) => input.stateId)).toEqual(["state-root-unavailable"]);
  });

  it("rejects unavailable root outputs for root execution, active or head events, and orphans", () => {
    const rootExecution = mutableGraph(unavailableRootAncestorGraph());
    const rootOperation = record(record(at(array(rootExecution["events"]), 0))["operation"]);
    rootOperation["execution"] = { kind: "root" };
    expectIssue(historyIssues(rootExecution), "history.root-output-not-available-snapshot");

    const unavailableCurrent = mutableGraph(unavailableRootAncestorGraph());
    array(unavailableCurrent["events"]).splice(1, 1);
    array(unavailableCurrent["states"]).splice(1, 1);
    record(at(array(unavailableCurrent["events"]), 0))["children"] = [];
    unavailableCurrent["currentEventId"] = "event-root-unavailable";
    unavailableCurrent["currentStateId"] = "state-root-unavailable";
    record(at(array(unavailableCurrent["branches"]), 0))["headEventId"] = "event-root-unavailable";
    expectIssue(historyIssues(unavailableCurrent), "history.root-output-not-available-snapshot");

    const unavailableHead = mutableGraph(unavailableRootAncestorGraph());
    record(at(array(unavailableHead["events"]), 1))["branchId"] = "branch-alt";
    unavailableHead["branches"] = [
      {
        id: "branch-main",
        name: "main",
        headEventId: "event-root-unavailable",
        createdAt: TIMESTAMP,
      },
      {
        id: "branch-alt",
        name: "alternative",
        headEventId: "event-current",
        createdAt: TIMESTAMP,
      },
    ];
    unavailableHead["currentBranchId"] = "branch-alt";
    expectIssue(historyIssues(unavailableHead), "history.root-output-not-available-snapshot");

    const unavailableOrphan = mutableGraph(sharedAncestorGraph());
    array(unavailableOrphan["states"]).push(
      unavailableState(
        "state-orphan-unavailable",
        "source-orphan",
        "doc-product",
        0,
        "orphan root snapshot unavailable",
      ),
    );
    array(unavailableOrphan["events"]).push(
      eventRecord({
        id: "event-orphan-unavailable",
        operation: unavailableRecord(
          "op-orphan-unavailable",
          "Orphan imported leaf",
          { raw: 1 },
          "no executor",
        ),
        revision: 0,
        outputStateIds: ["state-orphan-unavailable"],
      }),
    );
    expectIssue(historyIssues(unavailableOrphan), "history.root-output-not-available-snapshot");
  });

  it("accepts unavailable contributions and preserves null, unknown and recorded states", () => {
    const graph = mutableGraph(repeatedSourceGraph());
    const repeatEvent = array(graph["events"]).find(
      (entry) => record(entry)["id"] === "event-repeat",
    );
    if (repeatEvent === undefined) throw new Error("Missing repeated event");
    const inputs = array(record(repeatEvent)["inputs"]);
    record(at(inputs, 0))["contribution"] = { kind: "unavailable", reason: null };
    record(at(inputs, 1))["contribution"] = {
      kind: "unavailable",
      reason: "mapping not recorded",
    };
    const parsed = expectValid(parseHistoryGraph(graph));
    const parsedEvent = parsed.events.find((entry) => entry.id === "event-repeat");
    expect(parsedEvent?.inputs.map((input) => input.contribution)).toEqual([
      { kind: "unavailable", reason: null },
      { kind: "unavailable", reason: "mapping not recorded" },
    ]);

    const nullContribution = expectValid(parseHistoryGraph(sharedAncestorGraph()));
    const templateInput = nullContribution.events
      .find((entry) => entry.id === "event-b")
      ?.inputs.find((input) => input.role === "template");
    expect(templateInput?.contribution).toBeNull();

    const invalidUnavailable = mutableGraph(repeatedSourceGraph());
    const badEvent = array(invalidUnavailable["events"]).find(
      (entry) => record(entry)["id"] === "event-repeat",
    );
    if (badEvent === undefined) throw new Error("Missing repeated event");
    const badInput = record(at(array(record(badEvent)["inputs"]), 0));
    record(badInput["contribution"])["reason"] = 7;
    expect(historyIssues(invalidUnavailable)).not.toHaveLength(0);
  });

  it("rejects v1 graphs through the v2 parser and schema versions other than 2", () => {
    const v1 = cloneJson(fixtureRecord("history-graph.json"));
    v1["schemaVersion"] = 1;
    expectIssue(historyIssues(v1), "schema.unsupported-version");

    const future = cloneJson(independentSourceGraph()) as Record<string, unknown>;
    future["schemaVersion"] = 3;
    expectIssue(historyIssues(future), "schema.unsupported-version");
  });
});

describe("History identity: equal-content states and ordered occurrences", () => {
  it("keeps equal-content source states distinct and preserves ordered repeated occurrences through JSON", () => {
    const sourceDocument = {
      documentId: "doc-product",
      revision: 0,
      name: "equal source",
      residues: "ACGT",
      metadata: { note: "identical" },
    };
    const firstSource = availableState(
      "state-equal-first",
      "source-equal-first",
      documentValue(sourceDocument),
    );
    const secondSource = availableState(
      "state-equal-second",
      "source-equal-second",
      documentValue(sourceDocument),
    );
    const productState = availableState(
      "state-equal-product",
      "source-equal-product",
      documentValue({
        documentId: "doc-product",
        revision: 1,
        name: "equal product",
        residues: "ACGTACGT",
      }),
    );
    const firstRoot = eventRecord({
      id: "event-equal-first",
      operation: rootRecord("op-equal-first", "Imported first source"),
      revision: 0,
      children: ["event-equal-product"],
      outputStateIds: [firstSource.stateId],
    });
    const secondRoot = eventRecord({
      id: "event-equal-second",
      operation: rootRecord("op-equal-second", "Imported second source"),
      revision: 0,
      children: ["event-equal-product"],
      outputStateIds: [secondSource.stateId],
    });
    const productEvent = eventRecord({
      id: "event-equal-product",
      operation: mutationRecord(
        "op-equal-product",
        { kind: "insert", at: { kind: "caret", start: 4, end: 4 }, residues: "ACGT" },
        "Combine equal-content sources",
      ),
      revision: 1,
      parents: [firstRoot.id, secondRoot.id],
      inputs: [
        occurrence("occ-equal-first", firstSource, "first", {
          kind: "recorded",
          outputStateId: productState.stateId,
          orientation: "forward",
          inputSpans: [{ kind: "range", start: 0, end: 4 }],
          outputSpans: [{ kind: "range", start: 0, end: 4 }],
        }),
        occurrence("occ-equal-second", secondSource, "second", {
          kind: "recorded",
          outputStateId: productState.stateId,
          orientation: "reverse",
          inputSpans: [{ kind: "range", start: 0, end: 4 }],
          outputSpans: [{ kind: "range", start: 4, end: 8 }],
        }),
      ],
      outputStateIds: [productState.stateId],
    });

    const graph = expectValid(
      parseHistoryGraph(
        graphRecord(
          [firstSource, secondSource, productState],
          [firstRoot, secondRoot, productEvent],
        ),
      ),
    );
    expect(graph.states).toHaveLength(3);
    const firstState = requiredAvailableSnapshotState(graph, "state-equal-first");
    const secondState = requiredAvailableSnapshotState(graph, "state-equal-second");
    expect(firstState.document).toEqual(secondState.document);
    expect(firstState.stateId).not.toBe(secondState.stateId);
    expect(firstState.sourceId).not.toBe(secondState.sourceId);
    expect(requiredAvailableDocument(graph, "state-equal-first")).toEqual(
      requiredAvailableDocument(graph, "state-equal-second"),
    );

    const parsedProduct = requiredEvent(graph, "event-equal-product");
    expect(parsedProduct.parents).toEqual(["event-equal-first", "event-equal-second"]);
    expect(parsedProduct.inputs.map((input) => input.occurrenceId)).toEqual([
      "occ-equal-first",
      "occ-equal-second",
    ]);
    expect(parsedProduct.inputs.map((input) => input.stateId)).toEqual([
      "state-equal-first",
      "state-equal-second",
    ]);
    expect(parsedProduct.inputs.map((input) => input.role)).toEqual(["first", "second"]);
    expect(parsedProduct.inputs.map((input) => input.contribution)).toEqual([
      {
        kind: "recorded",
        outputStateId: "state-equal-product",
        orientation: "forward",
        inputSpans: [{ kind: "range", start: 0, end: 4 }],
        outputSpans: [{ kind: "range", start: 0, end: 4 }],
      },
      {
        kind: "recorded",
        outputStateId: "state-equal-product",
        orientation: "reverse",
        inputSpans: [{ kind: "range", start: 0, end: 4 }],
        outputSpans: [{ kind: "range", start: 4, end: 8 }],
      },
    ]);

    const text = JSON.stringify(graph);
    const reparsed = expectValid(parseHistoryGraph(JSON.parse(text) as unknown));
    expect(reparsed).toEqual(graph);
    expect(JSON.stringify(reparsed)).toBe(text);
  });
});

describe("History authority: mutation recording identity", () => {
  const cases = recordingMutationCases();

  it("covers all 17 mutation command discriminants", () => {
    expect(cases).toHaveLength(17);
    expect(cases.map((entry) => entry.kind).sort()).toEqual([
      "add-feature",
      "add-primer",
      "add-translation",
      "compound",
      "delete",
      "insert",
      "remove-feature",
      "remove-primer",
      "remove-translation",
      "replace",
      "reverse-complement",
      "set-document-properties",
      "set-methylation",
      "set-topology",
      "update-feature",
      "update-primer",
      "update-translation",
    ]);
  });

  for (const entry of cases) {
    it(`records accepted ${entry.kind} as one ordered event with distinct identities through undo and redo`, () => {
      const documentId = entry.document.documentId;
      const authority = createAuthority([seed(entry.document)]);
      const rootHistory = expectValid(parseHistoryGraph(authorityHistory(authority, documentId)));
      const rootEvent = requiredEvent(rootHistory, rootHistory.currentEventId);
      const rootStateId = at(rootEvent.outputStateIds, 0);
      const rootState = requiredAvailableSnapshotState(rootHistory, rootStateId);

      const result = expectAccepted(
        authority.execute(
          commandFor(entry.document, entry.operation, {
            transactionId: `tx-record-${entry.kind}`,
          }),
        ),
      );
      expect(result.scope).toBe("mutation");
      expect(result.baseRevision).toBe(entry.document.revision);
      expect(result.revision).toBe(entry.document.revision + 1);
      expect(result.document.documentId).toBe(documentId);
      expect(result.document.revision).toBe(result.revision);
      const editEventId = acceptedEventId(result);

      const afterEdit = expectValid(parseHistoryGraph(authorityHistory(authority, documentId)));
      expect(validateHistoryGraph(afterEdit)).toEqual([]);
      expect(afterEdit.events).toHaveLength(2);
      expect(afterEdit.states).toHaveLength(2);
      expect(afterEdit.currentEventId).toBe(editEventId);
      expect(at(afterEdit.events, 0)).toEqual({ ...rootEvent, children: [editEventId] });

      const editEvent = requiredEvent(afterEdit, editEventId);
      expect(editEvent.id).not.toBe(rootEvent.id);
      expect(editEvent.branchId).toBe(rootEvent.branchId);
      expect(editEvent.parents).toEqual([rootEvent.id]);
      expect(editEvent.revision).toBe(result.revision);
      expect(editEvent.operation.operationId).not.toBe(rootEvent.operation.operationId);
      expect(editEvent.operation.execution).toEqual({
        kind: "mutation",
        operation: entry.operation,
      });
      expect(editEvent.operation.parameters).toEqual(cloneJson({ operation: entry.operation }));
      expect(editEvent.inputs).toHaveLength(1);
      const editInput = at(editEvent.inputs, 0);
      expect(editInput.stateId).toBe(rootStateId);
      expect(editInput.sourceId).toBe(rootState.sourceId);
      expect(editInput.revision).toBe(rootState.revision);
      expect(editInput.role).toBeNull();
      expect(editInput.contribution).toBeNull();

      const editOutputId = at(editEvent.outputStateIds, 0);
      expect(editOutputId).not.toBe(rootStateId);
      expect(afterEdit.currentStateId).toBe(editOutputId);
      const editOutput = requiredAvailableSnapshotState(afterEdit, editOutputId);
      expect(editOutput.sourceId).toBe(rootState.sourceId);
      expect(editOutput.revision).toBe(result.revision);
      expect(editOutput.document).toEqual(result.document);

      const undone = expectAccepted(authority.undo(documentId));
      expect(undone.baseRevision).toBe(result.revision);
      expect(undone.revision).toBe(result.revision + 1);
      expect(sameContent(undone.document, entry.document)).toBe(true);
      const undoEventId = acceptedEventId(undone);

      const afterUndo = expectValid(parseHistoryGraph(authorityHistory(authority, documentId)));
      expect(validateHistoryGraph(afterUndo)).toEqual([]);
      expect(afterUndo.events).toHaveLength(3);
      expect(afterUndo.states).toHaveLength(3);
      expect(afterUndo.currentEventId).toBe(undoEventId);
      const undoEvent = requiredEvent(afterUndo, undoEventId);
      expect(undoEvent.id).not.toBe(editEventId);
      expect(undoEvent.parents).toEqual([editEventId]);
      expect(undoEvent.revision).toBe(undone.revision);
      expect(undoEvent.operation.label).toBe("Undo");
      expect(undoEvent.operation.execution).toEqual({ kind: "unavailable", reason: null });
      expect(undoEvent.inputs).toHaveLength(1);
      const undoInput = at(undoEvent.inputs, 0);
      expect(undoInput.stateId).toBe(editOutputId);
      expect(undoInput.sourceId).toBe(rootState.sourceId);
      expect(undoInput.revision).toBe(editOutput.revision);
      const undoOutputId = at(undoEvent.outputStateIds, 0);
      expect(undoOutputId).not.toBe(rootStateId);
      expect(undoOutputId).not.toBe(editOutputId);
      const undoOutput = requiredAvailableSnapshotState(afterUndo, undoOutputId);
      expect(undoOutput.sourceId).toBe(rootState.sourceId);
      expect(undoOutput.document).toEqual(undone.document);
      expect(afterUndo.currentStateId).toBe(undoOutputId);
      expect(authority.canUndo(documentId)).toBe(false);
      expect(authority.canRedo(documentId)).toBe(true);

      const redone = expectAccepted(authority.redo(documentId));
      expect(redone.baseRevision).toBe(undone.revision);
      expect(redone.revision).toBe(undone.revision + 1);
      expect(sameContent(redone.document, result.document)).toBe(true);
      const redoEventId = acceptedEventId(redone);

      const afterRedo = expectValid(parseHistoryGraph(authorityHistory(authority, documentId)));
      expect(validateHistoryGraph(afterRedo)).toEqual([]);
      expect(afterRedo.events).toHaveLength(4);
      expect(afterRedo.states).toHaveLength(4);
      expect(afterRedo.currentEventId).toBe(redoEventId);
      const redoEvent = requiredEvent(afterRedo, redoEventId);
      expect(redoEvent.id).not.toBe(undoEventId);
      expect(redoEvent.parents).toEqual([undoEventId]);
      expect(redoEvent.revision).toBe(redone.revision);
      expect(redoEvent.operation.label).toBe("Redo");
      expect(redoEvent.operation.execution).toEqual({ kind: "unavailable", reason: null });
      expect(redoEvent.inputs).toHaveLength(1);
      const redoInput = at(redoEvent.inputs, 0);
      expect(redoInput.stateId).toBe(undoOutputId);
      expect(redoInput.sourceId).toBe(rootState.sourceId);
      expect(redoInput.revision).toBe(undoOutput.revision);
      const redoOutputId = at(redoEvent.outputStateIds, 0);
      expect([rootStateId, editOutputId, undoOutputId]).not.toContain(redoOutputId);
      const redoOutput = requiredAvailableSnapshotState(afterRedo, redoOutputId);
      expect(redoOutput.sourceId).toBe(rootState.sourceId);
      expect(redoOutput.document).toEqual(redone.document);
      expect(afterRedo.currentStateId).toBe(redoOutputId);
      expect(authority.canUndo(documentId)).toBe(true);
      expect(authority.canRedo(documentId)).toBe(false);

      expect(new Set(afterRedo.events.map((event) => event.id)).size).toBe(4);
      expect(new Set(afterRedo.events.map((event) => event.operation.operationId)).size).toBe(4);
      expect(new Set(afterRedo.states.map((state) => state.stateId)).size).toBe(4);
      expect(afterRedo.states.every((state) => state.sourceId === rootState.sourceId)).toBe(true);
      const occurrenceIds = afterRedo.events.flatMap((event) =>
        event.inputs.map((input) => input.occurrenceId),
      );
      expect(occurrenceIds).toHaveLength(3);
      expect(new Set(occurrenceIds).size).toBe(3);
      expect(afterRedo.events.some((event) => event.id === rootEvent.id)).toBe(true);
      expect(afterRedo.events.some((event) => event.id === editEventId)).toBe(true);
    });

    it(`rejects invalid ${entry.kind} without changing document, history, stacks or replay ids`, () => {
      const documentId = entry.document.documentId;
      const authority = createAuthority([seed(entry.document)]);
      const beforeDocument = authority.getDocument(documentId);
      const beforeHistory = authority.getHistory(documentId);
      const beforeCheckpoint = authority.toCheckpoint();
      expect(beforeDocument).not.toBeNull();
      expect(beforeHistory).not.toBeNull();
      if (beforeHistory !== null) {
        expect(validateHistoryGraph(beforeHistory)).toEqual([]);
      }

      const rejected = authority.execute(
        commandFor(entry.document, entry.failure as unknown as MutationOperation, {
          transactionId: `tx-fail-${entry.kind}`,
        }),
      );
      expectRejected(rejected, entry.failureReason, entry.failureCode);

      expect(authority.getDocument(documentId)).toBe(beforeDocument);
      expect(authority.getHistory(documentId)).toBe(beforeHistory);
      expect(authority.canUndo(documentId)).toBe(false);
      expect(authority.canRedo(documentId)).toBe(false);
      expect(authority.toCheckpoint()).toEqual(beforeCheckpoint);
    });
  }
});

describe("History active-document metadata policy", () => {
  it("keeps active native History packets and preservation context only on the current snapshot", () => {
    const activeMetadata = {
      historyNativePreservation: { marker: "native-context" },
      snapgene: {
        format: "snapgene-dna",
        blockOrder: [
          { role: "raw", type: 0x07, label: "history-tree", payloadBase64: "TREE_ACTIVE" },
          { role: "raw", type: 0x0b, label: "history-node", payloadBase64: "NODE_ACTIVE" },
          { role: "raw", type: 0x06, label: "notes", payloadBase64: "NOTES_KEEP" },
        ],
      },
      snapshotLocal: { note: "kept on every snapshot" },
    };
    const rootDocument = documentValue({ metadata: activeMetadata });
    let sequence = 0;
    const clock = {
      nextId: (prefix: string): string => {
        sequence += 1;
        return `${prefix}:policy:${String(sequence)}`;
      },
    };
    const root = createRootHistory(rootDocument, clock);
    const first: MoleculeDocument = documentValue({
      revision: 1,
      residues: "ACGTACGT",
      metadata: activeMetadata,
    });
    const firstHistory = appendSnapshotEvent(root, {
      inputDocument: rootDocument,
      outputDocument: first,
      label: "First edit",
      parameters: {},
      clock,
    });
    const second: MoleculeDocument = documentValue({
      revision: 2,
      residues: "ACGTACGTTT",
      metadata: activeMetadata,
    });
    const history = expectValid(
      parseHistoryGraph(
        appendSnapshotEvent(firstHistory, {
          inputDocument: first,
          outputDocument: second,
          label: "Second edit",
          parameters: {},
          clock,
        }),
      ),
    );

    const available = history.states.filter(
      (state) => state.kind === "snapshot" && state.availability === "available",
    );
    expect(available).toHaveLength(3);
    for (const state of available.slice(0, -1)) {
      expect(state.document.metadata["historyNativePreservation"]).toBeUndefined();
      const snapgene = recordRecord(state.document.metadata["snapgene"]);
      expect(snapgene["format"]).toBe("snapgene-dna");
      expect(snapgene["blockOrder"]).toEqual([
        { role: "raw", type: 0x06, label: "notes", payloadBase64: "NOTES_KEEP" },
      ]);
      expect(state.document.metadata["snapshotLocal"]).toEqual({
        note: "kept on every snapshot",
      });
    }
    const current = available.at(-1);
    if (current === undefined) throw new Error("missing current snapshot");
    expect(current.stateId).toBe(history.currentStateId);
    expect(current.document).toEqual(second);
    expect(current.document.metadata["historyNativePreservation"]).toEqual({
      marker: "native-context",
    });
    const serialized = JSON.stringify(history);
    expect(serialized.split("TREE_ACTIVE").length - 1).toBe(1);
    expect(serialized.split("NODE_ACTIVE").length - 1).toBe(1);
    expect(serialized.split("native-context").length - 1).toBe(1);
  });
});

function recordRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Expected a metadata object");
  }
  return value as Record<string, unknown>;
}
