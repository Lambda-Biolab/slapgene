import {
  DocumentAuthority,
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  parseMoleculeDocument,
  type Diagnostic,
  type Feature,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type JsonObject,
  type MoleculeDocument,
  type Primer,
  type StableId,
  type Timestamp,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  inspectHistoryPrimer,
  recoverHistoryAncestor,
  type HistoryAncestorRecoveryResult,
  type HistoryAncestorRecoverySuccess,
} from "../../src/renderer/src/history-inspection";

const TIMESTAMP = "2026-01-02T03:04:05.000Z" as Timestamp;
const SOURCE_DOCUMENT_ID = "doc-original";

interface DocumentOptions {
  readonly residues?: string;
  readonly topology?: MoleculeDocument["topology"];
  readonly features?: readonly Feature[];
  readonly primers?: readonly Primer[];
  readonly methylation?: MoleculeDocument["methylation"];
  readonly metadata?: JsonObject;
  readonly provenance?: MoleculeDocument["provenance"];
}

function makeDocument(
  documentId: string,
  revision: number,
  name: string,
  options: DocumentOptions = {},
): MoleculeDocument {
  const base = moleculeDocumentFromDraft({
    documentId,
    name,
    molecule: "dna",
    topology: options.topology ?? "circular",
    residues: options.residues ?? "ACGTACGT",
    ...(options.features === undefined ? {} : { features: options.features }),
    ...(options.primers === undefined ? {} : { primers: options.primers }),
    ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
    ...(options.provenance === undefined ? {} : { provenance: options.provenance }),
  });
  return {
    ...base,
    revision,
    ...(options.methylation === undefined ? {} : { methylation: options.methylation }),
  };
}

function makeFeature(id: string, name: string, color: string | null): Feature {
  return {
    id,
    name,
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start: 0, end: 4 }] },
    color,
    qualifiers: [{ key: "note", value: "recorded feature" }],
    originNodeId: null,
    metadata: { recorded: true },
  };
}

function makePrimer(
  id: string,
  name: string,
  sequence: string,
  overrides: Partial<Primer> = {},
): Primer {
  return {
    id,
    name,
    sequence,
    notes: "recorded primer",
    color: "#00AA88",
    phosphorylated5Prime: true,
    dateAdded: TIMESTAMP,
    metadata: { recorded: true },
    ...overrides,
  };
}

function availableState(
  stateId: string,
  document: MoleculeDocument,
  sourceId = `source-${document.documentId}`,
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
  reason: string,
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

interface EventInputOptions {
  readonly id: string;
  readonly label: string;
  readonly revision: number;
  readonly parents?: readonly string[];
  readonly children?: readonly string[];
  readonly inputs?: readonly HistoryState[];
  readonly outputs: readonly HistoryState[];
  readonly parameters?: JsonObject;
  readonly branchId?: string;
  readonly legacyBlocks?: HistoryEvent["legacyBlocks"];
}

function eventRecord(options: EventInputOptions): HistoryEvent {
  const parents = options.parents ?? [];
  return {
    id: options.id,
    branchId: options.branchId ?? "branch-main",
    parents,
    children: options.children ?? [],
    operation: {
      operationId: `${options.id}-operation`,
      label: options.label,
      parameters: options.parameters ?? {},
      execution: parents.length === 0 ? { kind: "root" } : { kind: "unavailable", reason: null },
    },
    author: "Ada",
    timestamp: TIMESTAMP,
    revision: options.revision,
    inputs: (options.inputs ?? []).map((state, index) => ({
      occurrenceId: `${options.id}-occurrence-${String(index)}`,
      stateId: state.stateId,
      sourceId: state.sourceId,
      revision: state.revision,
      role: null,
      contribution: null,
    })),
    outputStateIds: options.outputs.map((state) => state.stateId),
    legacyBlocks: options.legacyBlocks ?? [],
  };
}

interface GraphInput {
  readonly documentId: string;
  readonly states: readonly HistoryState[];
  readonly events: readonly HistoryEvent[];
  readonly currentEventId: string;
  readonly currentStateId: string;
  readonly branches?: HistoryGraph["branches"];
}

function validGraph(input: GraphInput): HistoryGraph {
  const graph: HistoryGraph = {
    schemaVersion: 2,
    documentId: input.documentId,
    states: input.states,
    events: input.events,
    branches: input.branches ?? [
      {
        id: "branch-main",
        name: "main",
        headEventId: input.currentEventId,
        createdAt: TIMESTAMP,
      },
    ],
    currentBranchId: "branch-main",
    currentEventId: input.currentEventId,
    currentStateId: input.currentStateId,
  };
  const parsed = parseHistoryGraph(graph);
  if (!parsed.ok) {
    throw new Error(
      `Invalid test History: ${parsed.diagnostics.map((entry) => entry.code).join(", ")}`,
    );
  }
  return parsed.value;
}

function linearFixture(): {
  readonly history: HistoryGraph;
  readonly rootDocument: MoleculeDocument;
  readonly ancestorDocument: MoleculeDocument;
  readonly currentDocument: MoleculeDocument;
} {
  const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Initial ancestor", {
    residues: "ACGTACGT",
    topology: "linear",
    features: [makeFeature("f-root", "Root feature", "#FF0000")],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: { phase: "root" },
    provenance: [
      { id: "prov-root", source: "recorded fixture", timestamp: TIMESTAMP, detail: { step: 0 } },
    ],
  });
  const ancestorDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Shared ancestor", {
    residues: "ACGTACGTAC",
    topology: "circular",
    features: [
      makeFeature("f-root", "Root feature", "#FF0000"),
      makeFeature("f-a", "Ancestor feature", "#00FF00"),
    ],
    primers: [makePrimer("p-a", "Ancestor primer", "ACGTAC")],
    methylation: { dam: true, dcm: false, ecoki: true },
    metadata: { phase: "ancestor", nested: { kept: true } },
    provenance: [
      { id: "prov-a", source: "recorded fixture", timestamp: TIMESTAMP, detail: { step: 1 } },
    ],
  });
  const currentDocument = makeDocument(SOURCE_DOCUMENT_ID, 2, "Current product", {
    residues: "ACGT",
    topology: "linear",
    metadata: { phase: "current" },
  });
  const siblingDocument = makeDocument(SOURCE_DOCUMENT_ID, 2, "Sibling branch", {
    residues: "TTTT",
  });
  const rootState = availableState("state-root", rootDocument, "source-product");
  const ancestorState = availableState("state-a", ancestorDocument, "source-product");
  const currentState = availableState("state-b", currentDocument, "source-product");
  const siblingState = availableState("state-sibling", siblingDocument, "source-product");
  const events = [
    eventRecord({
      id: "event-root",
      label: "Initial construct",
      revision: 0,
      children: ["event-a"],
      outputs: [rootState],
    }),
    eventRecord({
      id: "event-a",
      label: "Edit ancestor",
      revision: 1,
      parents: ["event-root"],
      children: ["event-b", "event-sibling"],
      inputs: [rootState],
      outputs: [ancestorState],
      parameters: { recordedOperation: "ancestor-edit" },
    }),
    eventRecord({
      id: "event-b",
      label: "Later descendant",
      revision: 2,
      parents: ["event-a"],
      inputs: [ancestorState],
      outputs: [currentState],
    }),
    eventRecord({
      id: "event-sibling",
      label: "Sibling branch",
      revision: 2,
      parents: ["event-a"],
      inputs: [ancestorState],
      outputs: [siblingState],
      branchId: "branch-alt",
    }),
  ];
  const history = validGraph({
    documentId: SOURCE_DOCUMENT_ID,
    states: [rootState, ancestorState, currentState, siblingState],
    events,
    currentEventId: "event-b",
    currentStateId: "state-b",
    branches: [
      { id: "branch-main", name: "main", headEventId: "event-b", createdAt: TIMESTAMP },
      {
        id: "branch-alt",
        name: "alternative",
        headEventId: "event-sibling",
        createdAt: TIMESTAMP,
      },
    ],
  });
  return { history, rootDocument, ancestorDocument, currentDocument };
}

function multiSourceFixture(): HistoryGraph {
  const vectorDocument = makeDocument("doc-vector", 0, "Vector source", { residues: "AAAA" });
  const insertDocument = makeDocument("doc-insert", 0, "Insert source", { residues: "CCCC" });
  const productDocument = makeDocument("doc-product", 1, "Ligated product", {
    residues: "AAAACCCC",
  });
  const vectorState = availableState("state-vector", vectorDocument, "source-vector");
  const insertState = availableState("state-insert", insertDocument, "source-insert");
  const productState = availableState("state-product", productDocument, "source-product");
  return validGraph({
    documentId: "doc-product",
    states: [vectorState, insertState, productState],
    events: [
      eventRecord({
        id: "event-vector",
        label: "Imported vector",
        revision: 0,
        children: ["event-product"],
        outputs: [vectorState],
      }),
      eventRecord({
        id: "event-insert",
        label: "Imported insert",
        revision: 0,
        children: ["event-product"],
        outputs: [insertState],
      }),
      eventRecord({
        id: "event-product",
        label: "Ligate sources",
        revision: 1,
        parents: ["event-vector", "event-insert"],
        inputs: [vectorState, insertState],
        outputs: [productState],
      }),
    ],
    currentEventId: "event-product",
    currentStateId: "state-product",
  });
}

type MultiOutputKey = "dup-a" | "dup-b" | "distinct";

interface MultiOutputFixture {
  readonly history: HistoryGraph;
  readonly rootDocument: MoleculeDocument;
  readonly duplicateDocument: MoleculeDocument;
  readonly distinctDocument: MoleculeDocument;
  readonly productDocument: MoleculeDocument;
  readonly rootEventId: string;
  readonly multiEventId: string;
  readonly productEventId: string;
  readonly stateIds: Readonly<Record<MultiOutputKey, string>>;
}

function multiOutputFixture(
  order: readonly MultiOutputKey[] = ["dup-a", "dup-b", "distinct"],
): MultiOutputFixture {
  const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Root", {
    residues: "ACGT",
    primers: [makePrimer("p-root", "Root primer", "ACGT")],
  });
  const duplicateDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Duplicate output", {
    residues: "ACGTACGT",
    primers: [
      makePrimer("p-shared", "Shared primer", "ACGTA", {
        notes: "identical recorded primer",
      }),
    ],
  });
  const duplicateDocumentCopy = makeDocument(SOURCE_DOCUMENT_ID, 1, "Duplicate output", {
    residues: "ACGTACGT",
    primers: [
      makePrimer("p-shared", "Shared primer", "ACGTA", {
        notes: "identical recorded primer",
      }),
    ],
  });
  const distinctDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Distinct output", {
    residues: "TTTTACGT",
    primers: [makePrimer("p-distinct", "Distinct primer", "TTTTA")],
  });
  const productDocument = makeDocument(SOURCE_DOCUMENT_ID, 2, "Product", {
    residues: "ACGTACGTAA",
    primers: [],
  });
  const stateIds: Record<MultiOutputKey, string> = {
    "dup-a": "state-dup-a",
    "dup-b": "state-dup-b",
    distinct: "state-distinct",
  };
  const statesByKey = {
    "dup-a": availableState("state-dup-a", duplicateDocument, "source-dup-a"),
    "dup-b": availableState("state-dup-b", duplicateDocumentCopy, "source-dup-b"),
    distinct: availableState("state-distinct", distinctDocument, "source-distinct"),
  } satisfies Record<MultiOutputKey, HistoryState>;
  const rootState = availableState("state-root", rootDocument, "source-root");
  const productState = availableState("state-product", productDocument, "source-product");
  const history = validGraph({
    documentId: SOURCE_DOCUMENT_ID,
    states: [rootState, ...order.map((key) => statesByKey[key]), productState],
    events: [
      eventRecord({
        id: "event-root",
        label: "Root event",
        revision: 0,
        children: ["event-multi"],
        outputs: [rootState],
      }),
      eventRecord({
        id: "event-multi",
        label: "Multi-output event",
        revision: 1,
        parents: ["event-root"],
        children: ["event-product"],
        inputs: [rootState],
        outputs: order.map((key) => statesByKey[key]),
      }),
      eventRecord({
        id: "event-product",
        label: "Current product",
        revision: 2,
        parents: ["event-multi"],
        inputs: [statesByKey["dup-a"]],
        outputs: [productState],
      }),
    ],
    currentEventId: "event-product",
    currentStateId: "state-product",
  });
  return {
    history,
    rootDocument,
    duplicateDocument,
    distinctDocument,
    productDocument,
    rootEventId: "event-root",
    multiEventId: "event-multi",
    productEventId: "event-product",
    stateIds,
  };
}

interface CurrentMultiOutputFixture {
  readonly history: HistoryGraph;
  readonly currentDocument: MoleculeDocument;
  readonly alternateDocument: MoleculeDocument;
  readonly currentEventId: string;
  readonly currentStateId: string;
  readonly alternateStateId: string;
}

function currentMultiOutputFixture(
  order: readonly ("alternate" | "current")[] = ["alternate", "current"],
): CurrentMultiOutputFixture {
  const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Root", { residues: "ACGT" });
  const alternateDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Alternate output", {
    residues: "GGGG",
    primers: [makePrimer("p-alt", "Alternate primer", "GGGG")],
  });
  const currentDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Current output", {
    residues: "ACGTAC",
    primers: [makePrimer("p-current", "Current primer", "ACGTA")],
  });
  const rootState = availableState("state-root", rootDocument, "source-root");
  const alternateState = availableState("state-alternate", alternateDocument, "source-alternate");
  const currentState = availableState("state-current", currentDocument, "source-current");
  const statesByKey = {
    alternate: alternateState,
    current: currentState,
  } satisfies Record<"alternate" | "current", HistoryState>;
  const history = validGraph({
    documentId: SOURCE_DOCUMENT_ID,
    states: [rootState, alternateState, currentState],
    events: [
      eventRecord({
        id: "event-root",
        label: "Root event",
        revision: 0,
        children: ["event-current"],
        outputs: [rootState],
      }),
      eventRecord({
        id: "event-current",
        label: "Current multi-output event",
        revision: 1,
        parents: ["event-root"],
        inputs: [rootState],
        outputs: order.map((key) => statesByKey[key]),
      }),
    ],
    currentEventId: "event-current",
    currentStateId: "state-current",
  });
  return {
    history,
    currentDocument,
    alternateDocument,
    currentEventId: "event-current",
    currentStateId: "state-current",
    alternateStateId: "state-alternate",
  };
}

function idProvider(documentId: StableId): {
  readonly documentId: StableId;
  readonly nextId: (prefix: string) => StableId;
} {
  let sequence = 0;
  return {
    documentId,
    nextId: (prefix) => {
      sequence += 1;
      return `${documentId}-${prefix}-${String(sequence)}`;
    },
  };
}

function requireRecovered(result: HistoryAncestorRecoveryResult): HistoryAncestorRecoverySuccess {
  if (!result.ok) {
    throw new Error(`${result.code}: ${result.message}`);
  }
  return result;
}

function createAuthority(
  seeds: readonly { readonly document: MoleculeDocument; readonly history: HistoryGraph }[],
): DocumentAuthority {
  let sequence = 0;
  const created = DocumentAuthority.create(seeds, {
    authorityId: "authority-recovery-test",
    author: "Recovery Test",
    now: () => TIMESTAMP,
    idFactory: (prefix) => {
      sequence += 1;
      return `authority-${prefix}-${String(sequence)}`;
    },
  });
  if (!created.ok) {
    throw new Error(
      `Authority refused recovered seed: ${created.diagnostics.map((entry) => entry.code).join(", ")}`,
    );
  }
  return created.value;
}

function insertCommand(document: MoleculeDocument): Record<string, unknown> {
  return {
    schemaVersion: 1,
    commandId: "cmd-recovered-edit",
    documentId: document.documentId,
    surfaceId: "surface-main",
    transactionId: "tx-recovered-edit",
    baseRevision: document.revision,
    scope: "mutation",
    operation: {
      kind: "insert",
      at: { kind: "caret", start: 0, end: 0 },
      residues: "GG",
    },
  };
}

function diagnosticCodes(diagnostics: readonly Diagnostic[]): readonly string[] {
  return diagnostics.map((entry) => entry.code);
}

describe("history ancestor recovery", () => {
  it("opens an independent document with fresh identity, recorded properties and preceding ancestry only", () => {
    const { history, ancestorDocument, currentDocument } = linearFixture();
    const before = JSON.stringify(history);
    const identity = idProvider("doc-recovered-1");
    const result = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-a" },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    );

    expect(result.kind).toBe("history-recovered-ancestor");
    expect(result.dirty).toBe(true);
    expect(result.sourceEventId).toBe("event-a");
    expect(result.sourceStateId).toBe("state-a");
    expect(result.trimStatus).toBe("unknown");
    expect(result.unavailableStateIds).toEqual([]);
    expect(result.transformStateIds).toEqual([]);
    expect(result.diagnostics).toEqual([]);

    expect(parseMoleculeDocument(result.document).ok).toBe(true);
    expect(result.document.documentId).toBe("doc-recovered-1");
    expect(result.document.revision).toBe(1);
    expect(result.document.name).toBe("Shared ancestor");
    expect(result.document.topology).toBe("circular");
    expect(result.document.strandedness).toBe(ancestorDocument.strandedness);
    expect(result.document.residues).toBe(ancestorDocument.residues);
    expect(result.document.features).toEqual(ancestorDocument.features);
    expect(result.document.primers).toEqual(ancestorDocument.primers);
    expect(result.document.methylation).toEqual(ancestorDocument.methylation);
    expect(result.document.metadata).toEqual(ancestorDocument.metadata);
    expect(result.document.provenance).toEqual(ancestorDocument.provenance);
    expect(result.document.documentId).not.toBe(SOURCE_DOCUMENT_ID);
    expect(result.document).not.toBe(ancestorDocument);

    expect(parseHistoryGraph(result.history).ok).toBe(true);
    expect(result.history.documentId).toBe("doc-recovered-1");
    expect(result.history.events.map((event) => event.operation.label)).toEqual([
      "Initial construct",
      "Edit ancestor",
    ]);
    expect(result.history.events.map((event) => event.revision)).toEqual([0, 1]);
    expect(
      result.history.events.some((event) => event.operation.label === "Later descendant"),
    ).toBe(false);
    expect(result.history.events.some((event) => event.operation.label === "Sibling branch")).toBe(
      false,
    );
    expect(result.history.branches).toHaveLength(1);
    expect(result.history.branches[0]?.name).toBe("main");
    expect(result.history.currentEventId).not.toBe("event-a");
    expect(result.history.currentStateId).not.toBe("state-a");
    expect(result.history.states.map((state) => state.stateId)).not.toContain("state-root");
    expect(result.history.states.map((state) => state.stateId)).not.toContain("state-a");

    const sourceIds = new Set([
      ...history.events.map((event) => event.id),
      ...history.states.map((state) => state.stateId),
      ...history.states.map((state) => state.sourceId),
      ...history.branches.map((branch) => branch.id),
    ]);
    const recoveredIds = [
      ...result.history.events.map((event) => event.id),
      ...result.history.states.map((state) => state.stateId),
      ...result.history.states.map((state) => state.sourceId),
      ...result.history.branches.map((branch) => branch.id),
    ];
    for (const id of recoveredIds) expect(sourceIds.has(id)).toBe(false);

    const currentState = result.history.states.find(
      (state) => state.stateId === result.history.currentStateId,
    );
    expect(currentState?.kind).toBe("snapshot");
    if (currentState?.kind === "snapshot" && currentState.availability === "available") {
      expect(currentState.document).toEqual(result.document);
      expect(currentState.documentId).toBe("doc-recovered-1");
    }
    // Historical ancestor snapshots keep their recorded document identity.
    const rootState = result.history.states.find((state) => state.revision === 0);
    expect(rootState?.documentId).toBe(SOURCE_DOCUMENT_ID);

    expect(JSON.stringify(history)).toBe(before);
    expect(currentDocument.residues).toBe("ACGT");

    const authority = createAuthority([{ document: result.document, history: result.history }]);
    const edited = authority.execute(insertCommand(result.document));
    expect(edited.status).toBe("accepted");
    if (edited.status === "accepted") {
      expect(edited.document.documentId).toBe("doc-recovered-1");
      expect(edited.document.residues).toBe(`GG${result.document.residues}`);
      expect(edited.document.revision).toBe(result.document.revision + 1);
    }
    expect(JSON.stringify(history)).toBe(before);
    expect(ancestorDocument.residues).toBe("ACGTACGTAC");
  });

  it("handles duplicate names, repeated recovery and fresh identity independently", () => {
    const { history } = linearFixture();
    const before = JSON.stringify(history);
    const firstIdentity = idProvider("doc-recovered-repeat-1");
    const secondIdentity = idProvider("doc-recovered-repeat-2");
    const first = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-a" },
        documentId: firstIdentity.documentId,
        nextId: firstIdentity.nextId,
        existingNames: ["Shared ancestor"],
      }),
    );
    const second = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-a" },
        documentId: secondIdentity.documentId,
        nextId: secondIdentity.nextId,
        existingNames: ["Shared ancestor", "Shared ancestor (recovered)"],
      }),
    );

    expect(first.name).toBe("Shared ancestor (recovered)");
    expect(first.document.name).toBe("Shared ancestor (recovered)");
    expect(second.name).toBe("Shared ancestor (recovered 2)");
    expect(second.document.name).toBe("Shared ancestor (recovered 2)");
    expect(first.document.documentId).not.toBe(second.document.documentId);
    expect(first.history.documentId).not.toBe(second.history.documentId);
    expect(first.history.events.map((event) => event.id)).not.toEqual(
      second.history.events.map((event) => event.id),
    );
    expect(first.history.states.map((state) => state.stateId)).not.toEqual(
      second.history.states.map((state) => state.stateId),
    );
    const free = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-a" },
        documentId: "doc-recovered-free",
        nextId: idProvider("doc-recovered-free").nextId,
        existingNames: ["Other"],
      }),
    );
    expect(free.name).toBe("Shared ancestor");
    expect(JSON.stringify(history)).toBe(before);

    const authority = createAuthority([
      { document: first.document, history: first.history },
      { document: second.document, history: second.history },
    ]);
    expect(authority.listDocumentIds()).toEqual([
      "doc-recovered-repeat-1",
      "doc-recovered-repeat-2",
    ]);
  });

  it("keeps every recorded input ancestor for a multi-source product", () => {
    const history = multiSourceFixture();
    const identity = idProvider("doc-recovered-product");
    const result = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-product" },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    );
    expect(result.document.documentId).toBe("doc-recovered-product");
    expect(result.document.residues).toBe("AAAACCCC");
    expect(result.history.events.map((event) => event.operation.label)).toEqual([
      "Imported vector",
      "Imported insert",
      "Ligate sources",
    ]);
    expect(result.history.events).toHaveLength(3);
    expect(result.history.states.map((state) => state.documentId).sort()).toEqual([
      "doc-insert",
      "doc-recovered-product",
      "doc-vector",
    ]);
    const currentEvent = result.history.events.find(
      (event) => event.id === result.history.currentEventId,
    );
    expect(currentEvent?.parents).toHaveLength(2);
    createAuthority([{ document: result.document, history: result.history }]);

    const vectorRecovery = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-vector" },
        documentId: "doc-recovered-vector",
        nextId: idProvider("doc-recovered-vector").nextId,
      }),
    );
    expect(vectorRecovery.history.events).toHaveLength(1);
    expect(vectorRecovery.document.documentId).toBe("doc-recovered-vector");
    expect(vectorRecovery.document.residues).toBe("AAAA");
    expect(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-vector" },
        documentId: "doc-vector",
        nextId: idProvider("doc-recovered-vector-2").nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.fresh-identity-required" });
    expect(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-vector" },
        documentId: "doc-insert",
        nextId: idProvider("doc-recovered-vector-3").nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.fresh-identity-required" });
  });

  it("preserves each ancestor branch tip independent of source event array order", () => {
    const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Merge source", { residues: "A" });
    const mainDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Main product", { residues: "AA" });
    const sideOneDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Side one", { residues: "C" });
    const sideTwoDocument = makeDocument(SOURCE_DOCUMENT_ID, 2, "Side two", { residues: "CC" });
    const sideHeadDocument = makeDocument(SOURCE_DOCUMENT_ID, 3, "Side head", {
      residues: "CCC",
    });
    const mergeDocument = makeDocument(SOURCE_DOCUMENT_ID, 4, "Merge product", {
      residues: "AACC",
    });
    const rootState = availableState("state-root", rootDocument, "source-root");
    const mainState = availableState("state-main", mainDocument, "source-main");
    const sideOneState = availableState("state-side-1", sideOneDocument, "source-side");
    const sideTwoState = availableState("state-side-2", sideTwoDocument, "source-side");
    const sideHeadState = availableState("state-side-head", sideHeadDocument, "source-side");
    const mergeState = availableState("state-merge", mergeDocument, "source-merge");
    const history = validGraph({
      documentId: SOURCE_DOCUMENT_ID,
      states: [rootState, mainState, sideOneState, sideTwoState, sideHeadState, mergeState],
      events: [
        eventRecord({
          id: "event-root",
          label: "Root",
          revision: 0,
          children: ["event-main", "event-side-1"],
          outputs: [rootState],
        }),
        eventRecord({
          id: "event-main",
          label: "Main step",
          revision: 1,
          parents: ["event-root"],
          children: ["event-merge"],
          inputs: [rootState],
          outputs: [mainState],
        }),
        // The array is neither root-first nor a chain: the retained side tip
        // appears before its own parent, while the source branch head lies
        // beyond the recovered ancestry.
        eventRecord({
          id: "event-side-2",
          label: "Side step 2",
          revision: 2,
          branchId: "branch-side",
          parents: ["event-side-1"],
          children: ["event-side-3", "event-merge"],
          inputs: [sideOneState],
          outputs: [sideTwoState],
        }),
        eventRecord({
          id: "event-side-1",
          label: "Side step 1",
          revision: 1,
          branchId: "branch-side",
          parents: ["event-root"],
          children: ["event-side-2"],
          inputs: [rootState],
          outputs: [sideOneState],
        }),
        eventRecord({
          id: "event-side-3",
          label: "Side head beyond target",
          revision: 3,
          branchId: "branch-side",
          parents: ["event-side-2"],
          inputs: [sideTwoState],
          outputs: [sideHeadState],
        }),
        eventRecord({
          id: "event-merge",
          label: "Merge branches",
          revision: 4,
          parents: ["event-main", "event-side-2"],
          inputs: [mainState, sideTwoState],
          outputs: [mergeState],
        }),
      ],
      branches: [
        { id: "branch-main", name: "main", headEventId: "event-merge", createdAt: TIMESTAMP },
        { id: "branch-side", name: "side", headEventId: "event-side-3", createdAt: TIMESTAMP },
      ],
      currentEventId: "event-merge",
      currentStateId: "state-merge",
    });
    const identity = idProvider("doc-recovered-merge");
    const result = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-merge" },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    );
    const sideBranch = result.history.branches.find((branch) => branch.name === "side");
    const sideHead = result.history.events.find((event) => event.operation.label === "Side step 2");
    expect(sideBranch).toBeDefined();
    expect(sideHead).toBeDefined();
    expect(sideBranch?.headEventId).toBe(sideHead?.id);
    expect(
      result.history.events.some((event) => event.operation.label === "Side head beyond target"),
    ).toBe(false);
    const mainBranch = result.history.branches.find((branch) => branch.name === "main");
    expect(mainBranch?.headEventId).toBe(result.history.currentEventId);
  });

  it("refuses unavailable targets and preserves unavailable ancestor states honestly", () => {
    const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Root", { residues: "ACGT" });
    const targetDocument = makeDocument(SOURCE_DOCUMENT_ID, 2, "Target", { residues: "ACGTAC" });
    const rootState = availableState("state-root", rootDocument, "source-product");
    const unavailable = unavailableState(
      "state-middle",
      "source-product",
      SOURCE_DOCUMENT_ID,
      1,
      "snapshot was trimmed from the source file",
    );
    const targetState = availableState("state-target", targetDocument, "source-product");
    const history = validGraph({
      documentId: SOURCE_DOCUMENT_ID,
      states: [rootState, unavailable, targetState],
      events: [
        eventRecord({
          id: "event-root",
          label: "Root",
          revision: 0,
          children: ["event-middle"],
          outputs: [rootState],
        }),
        eventRecord({
          id: "event-middle",
          label: "Missing middle snapshot",
          revision: 1,
          parents: ["event-root"],
          children: ["event-target"],
          inputs: [rootState],
          outputs: [unavailable],
        }),
        eventRecord({
          id: "event-target",
          label: "Recovered target",
          revision: 2,
          parents: ["event-middle"],
          inputs: [unavailable],
          outputs: [targetState],
        }),
      ],
      currentEventId: "event-target",
      currentStateId: "state-target",
    });
    const before = JSON.stringify(history);
    const identity = idProvider("doc-recovered-unavailable");
    const result = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-target" },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    );
    expect(result.unavailableStateIds).toHaveLength(1);
    const preserved = result.history.states.find(
      (state) => state.stateId === result.unavailableStateIds[0],
    );
    expect(preserved?.kind).toBe("snapshot");
    if (preserved?.kind === "snapshot" && preserved.availability === "unavailable") {
      expect(preserved.reason).toBe("snapshot was trimmed from the source file");
    }
    expect(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-middle" },
        documentId: "doc-recovered-middle",
        nextId: idProvider("doc-recovered-middle").nextId,
      }),
    ).toMatchObject({
      ok: false,
      code: "history.recovery.snapshot-unavailable",
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "history.recovery.snapshot-unavailable" }),
      ]),
    });
    expect(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-missing" },
        documentId: "doc-recovered-missing",
        nextId: idProvider("doc-recovered-missing").nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.unknown-event" });
    expect(JSON.stringify(history)).toBe(before);
  });

  it("refuses transform-only targets and primer snapshots without fabricating data", () => {
    const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Root", { residues: "ACGT" });
    const rootState = availableState("state-root", rootDocument, "source-product");
    const transformState: HistoryState = {
      kind: "transform",
      stateId: "state-transform",
      sourceId: "source-product",
      documentId: SOURCE_DOCUMENT_ID,
      revision: 1,
      baseStateId: rootState.stateId,
      baseRevision: 0,
      operation: {
        kind: "insert",
        at: { kind: "caret", start: 0, end: 0 },
        residues: "GG",
      },
    };
    const history = validGraph({
      documentId: SOURCE_DOCUMENT_ID,
      states: [rootState, transformState],
      events: [
        eventRecord({
          id: "event-root",
          label: "Root",
          revision: 0,
          children: ["event-transform"],
          outputs: [rootState],
        }),
        eventRecord({
          id: "event-transform",
          label: "Transform only",
          revision: 1,
          parents: ["event-root"],
          inputs: [rootState],
          outputs: [transformState],
        }),
      ],
      currentEventId: "event-transform",
      currentStateId: transformState.stateId,
    });
    expect(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-transform" },
        documentId: "doc-recovered-transform",
        nextId: idProvider("doc-recovered-transform").nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.transform-unavailable" });
    expect(
      inspectHistoryPrimer({
        history,
        request: { eventId: "event-transform", primerId: "primer-fwd" },
      }),
    ).toMatchObject({ ok: false, code: "history.primer.transform-unavailable" });
  });

  it("strips another document's raw History packets and preservation context from recovered states", () => {
    const activeMetadata = (phase: string): JsonObject => ({
      phase,
      snapshotLocal: { kept: true },
      historyNativePreservation: { marker: `context-${phase}` },
      snapgene: {
        format: "snapgene-dna",
        blockOrder: [
          { role: "raw", type: 0x07, label: "history-tree", payloadBase64: "TREE_PAYLOAD" },
          { role: "raw", type: 0x0b, label: "history-node", payloadBase64: "NODE_PAYLOAD" },
          { role: "raw", type: 0x06, label: "notes", payloadBase64: "NOTES_KEEP" },
        ],
      },
    });
    const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Root source", {
      residues: "ACGT",
      metadata: activeMetadata("root"),
    });
    const ancestorDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Ancestor source", {
      residues: "ACGTAC",
      metadata: activeMetadata("ancestor"),
    });
    const currentDocument = makeDocument(SOURCE_DOCUMENT_ID, 2, "Current source", {
      residues: "ACGTACGT",
      metadata: activeMetadata("current"),
    });
    const rootState = availableState("state-root", rootDocument, "source-product");
    const ancestorState = availableState("state-a", ancestorDocument, "source-product");
    const currentState = availableState("state-b", currentDocument, "source-product");
    const history = validGraph({
      documentId: SOURCE_DOCUMENT_ID,
      states: [rootState, ancestorState, currentState],
      events: [
        eventRecord({
          id: "event-root",
          label: "Root",
          revision: 0,
          children: ["event-a"],
          outputs: [rootState],
        }),
        eventRecord({
          id: "event-a",
          label: "Ancestor",
          revision: 1,
          parents: ["event-root"],
          children: ["event-b"],
          inputs: [rootState],
          outputs: [ancestorState],
        }),
        eventRecord({
          id: "event-b",
          label: "Current",
          revision: 2,
          parents: ["event-a"],
          inputs: [ancestorState],
          outputs: [currentState],
        }),
      ],
      currentEventId: "event-b",
      currentStateId: "state-b",
    });
    const identity = idProvider("doc-recovered-native");
    const result = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-a" },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    );
    expect(result.document.metadata["historyNativePreservation"]).toBeUndefined();
    expect(result.document.metadata["phase"]).toBe("ancestor");
    expect(result.document.metadata["snapshotLocal"]).toEqual({ kept: true });
    expect(result.document.metadata["snapgene"]).toEqual({
      format: "snapgene-dna",
      blockOrder: [{ role: "raw", type: 0x06, label: "notes", payloadBase64: "NOTES_KEEP" }],
    });
    for (const state of result.history.states) {
      if (state.kind !== "snapshot" || state.availability !== "available") continue;
      expect(state.document.metadata["historyNativePreservation"]).toBeUndefined();
      const snapgene = state.document.metadata["snapgene"] as
        | { readonly blockOrder?: readonly { readonly type: number }[] }
        | undefined;
      expect(
        snapgene?.blockOrder?.some((entry) => entry.type === 0x07 || entry.type === 0x0b),
      ).toBe(false);
      expect(snapgene?.blockOrder?.some((entry) => entry.type === 0x06)).toBe(true);
    }
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("TREE_PAYLOAD");
    expect(serialized).not.toContain("NODE_PAYLOAD");
    expect(serialized).not.toContain("historyNativePreservation");
    expect(serialized).not.toContain("context-ancestor");
  });

  it("marks trimmed end of ancestry without fabricating earlier events", () => {
    const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Trimmed boundary", {
      residues: "ACGT",
    });
    const leafDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Recovered leaf", {
      residues: "ACGTAC",
    });
    const rootState = availableState("state-root", rootDocument, "source-product");
    const leafState = availableState("state-leaf", leafDocument, "source-product");
    const trimBlock = {
      blockType: "snapgene:trimmed_history",
      payload: { phase: "trimmed" },
      diagnostic: {
        code: "history.trimmed",
        path: "$.legacyBlocks[0]",
        message: "History was trimmed before this node",
        severity: "warning" as const,
      },
    };
    const history = validGraph({
      documentId: SOURCE_DOCUMENT_ID,
      states: [rootState, leafState],
      events: [
        eventRecord({
          id: "event-root",
          label: "Trimmed boundary",
          revision: 0,
          children: ["event-leaf"],
          outputs: [rootState],
          legacyBlocks: [trimBlock],
        }),
        eventRecord({
          id: "event-leaf",
          label: "Recovered leaf",
          revision: 1,
          parents: ["event-root"],
          inputs: [rootState],
          outputs: [leafState],
        }),
      ],
      currentEventId: "event-leaf",
      currentStateId: "state-leaf",
    });
    const identity = idProvider("doc-recovered-trimmed");
    const result = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-leaf" },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    );
    expect(result.trimStatus).toBe("trimmed");
    expect(result.history.events).toHaveLength(2);
    expect(result.history.events[0]?.legacyBlocks).toEqual([trimBlock]);
    expect(result.history.events.map((event) => event.operation.label)).toEqual([
      "Trimmed boundary",
      "Recovered leaf",
    ]);
  });
});

describe("history primer inspection", () => {
  it("uses the event-time primer and snapshot rather than the live document", () => {
    const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Root", {
      residues: "ACGTACGT",
      primers: [makePrimer("p1", "Old primer", "ACGT", { notes: "old notes", color: "#000000" })],
    });
    const editedDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Primer edited", {
      residues: "ACGTACGTAA",
      primers: [
        makePrimer("p1", "Event-time primer", "ACGTAC", {
          notes: "recorded at this event",
          color: "#123456",
          phosphorylated5Prime: false,
          metadata: { eventTime: true },
        }),
      ],
    });
    const liveDocument = makeDocument(SOURCE_DOCUMENT_ID, 2, "Primer removed later", {
      residues: "ACGT",
      primers: [],
    });
    const rootState = availableState("state-root", rootDocument, "source-product");
    const editedState = availableState("state-edited", editedDocument, "source-product");
    const liveState = availableState("state-live", liveDocument, "source-product");
    const history = validGraph({
      documentId: SOURCE_DOCUMENT_ID,
      states: [rootState, editedState, liveState],
      events: [
        eventRecord({
          id: "event-root",
          label: "Initial primer",
          revision: 0,
          children: ["event-edited"],
          outputs: [rootState],
        }),
        eventRecord({
          id: "event-edited",
          label: "Update primer",
          revision: 1,
          parents: ["event-root"],
          children: ["event-live"],
          inputs: [rootState],
          outputs: [editedState],
        }),
        eventRecord({
          id: "event-live",
          label: "Remove primer later",
          revision: 2,
          parents: ["event-edited"],
          inputs: [editedState],
          outputs: [liveState],
        }),
      ],
      currentEventId: "event-live",
      currentStateId: "state-live",
    });
    const before = JSON.stringify(history);

    const inspected = inspectHistoryPrimer({
      history,
      request: { eventId: "event-edited", primerId: "p1" },
    });
    expect(inspected.ok).toBe(true);
    if (inspected.ok) {
      expect(inspected.eventId).toBe("event-edited");
      expect(inspected.primerId).toBe("p1");
      expect(inspected.stateId).toBe("state-edited");
      expect(inspected.eventLabel).toBe("Update primer");
      expect(inspected.primer).toEqual(editedDocument.primers[0]);
      expect(inspected.primer.sequence).toBe("ACGTAC");
      expect(inspected.primer.id).toBe("p1");
      expect(inspected.primer.name).toBe("Event-time primer");
      expect(inspected.document).toEqual(editedDocument);
    }

    const rootInspection = inspectHistoryPrimer({
      history,
      request: { eventId: "event-root", primerId: "p1" },
    });
    expect(rootInspection.ok).toBe(true);
    if (rootInspection.ok) {
      expect(rootInspection.primer.sequence).toBe("ACGT");
      expect(rootInspection.primer.name).toBe("Old primer");
      expect(rootInspection.stateId).toBe("state-root");
    }
    expect(
      inspectHistoryPrimer({
        history,
        request: { eventId: "event-live", primerId: "p1" },
      }),
    ).toMatchObject({ ok: false, code: "history.primer.not-recorded-at-event" });
    expect(
      inspectHistoryPrimer({
        history,
        request: { eventId: "event-missing", primerId: "p1" },
      }),
    ).toMatchObject({ ok: false, code: "history.primer.unknown-event" });
    expect(JSON.stringify(history)).toBe(before);
  });

  it("refuses unavailable event-time snapshots without falling back to live data", () => {
    const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Root", {
      residues: "ACGT",
      primers: [makePrimer("p1", "Root primer", "ACGT")],
    });
    const rootState = availableState("state-root", rootDocument, "source-product");
    const missing = unavailableState(
      "state-missing",
      "source-product",
      SOURCE_DOCUMENT_ID,
      1,
      "snapshot could not be decoded",
    );
    const history = validGraph({
      documentId: SOURCE_DOCUMENT_ID,
      states: [rootState, missing],
      events: [
        eventRecord({
          id: "event-root",
          label: "Root",
          revision: 0,
          children: ["event-missing"],
          outputs: [rootState],
        }),
        eventRecord({
          id: "event-missing",
          label: "Unavailable snapshot",
          revision: 1,
          parents: ["event-root"],
          inputs: [rootState],
          outputs: [missing],
        }),
      ],
      currentEventId: "event-missing",
      currentStateId: "state-missing",
    });
    const result = inspectHistoryPrimer({
      history,
      request: { eventId: "event-missing", primerId: "p1" },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("history.primer.snapshot-unavailable");
      expect(result.message).toContain("snapshot could not be decoded");
      expect(diagnosticCodes(result.diagnostics)).toContain("history.primer.snapshot-unavailable");
    }
  });
});

describe("history explicit output-state selection", () => {
  it("requires an explicit output state for non-current multi-output events without order inference", () => {
    const fixture = multiOutputFixture();
    const identity = idProvider("doc-multi-required");

    expect(
      recoverHistoryAncestor({
        history: fixture.history,
        request: { eventId: fixture.multiEventId },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.state-selection-required" });
    expect(
      inspectHistoryPrimer({
        history: fixture.history,
        request: { eventId: fixture.multiEventId, primerId: "p-shared" },
      }),
    ).toMatchObject({ ok: false, code: "history.primer.state-selection-required" });

    const selectedB = requireRecovered(
      recoverHistoryAncestor({
        history: fixture.history,
        request: { eventId: fixture.multiEventId, stateId: fixture.stateIds["dup-b"] },
        documentId: "doc-multi-selected-b",
        nextId: idProvider("doc-multi-selected-b").nextId,
      }),
    );
    expect(selectedB.sourceStateId).toBe(fixture.stateIds["dup-b"]);
    expect(selectedB.document.name).toBe("Duplicate output");
    const primerB = inspectHistoryPrimer({
      history: fixture.history,
      request: {
        eventId: fixture.multiEventId,
        primerId: "p-shared",
        stateId: fixture.stateIds["dup-b"],
      },
    });
    expect(primerB.ok).toBe(true);
    if (primerB.ok) expect(primerB.stateId).toBe(fixture.stateIds["dup-b"]);

    const reordered = multiOutputFixture(["distinct", "dup-b", "dup-a"]);
    const reorderedB = requireRecovered(
      recoverHistoryAncestor({
        history: reordered.history,
        request: { eventId: reordered.multiEventId, stateId: reordered.stateIds["dup-b"] },
        documentId: "doc-multi-reordered-b",
        nextId: idProvider("doc-multi-reordered-b").nextId,
      }),
    );
    expect(reorderedB.sourceStateId).toBe(reordered.stateIds["dup-b"]);
    expect(reorderedB.document).toEqual({
      ...fixture.duplicateDocument,
      documentId: "doc-multi-reordered-b",
    });
    const reorderedDistinct = requireRecovered(
      recoverHistoryAncestor({
        history: reordered.history,
        request: { eventId: reordered.multiEventId, stateId: reordered.stateIds.distinct },
        documentId: "doc-multi-reordered-distinct",
        nextId: idProvider("doc-multi-reordered-distinct").nextId,
      }),
    );
    expect(reorderedDistinct.sourceStateId).toBe(reordered.stateIds.distinct);
    expect(reorderedDistinct.document.name).toBe("Distinct output");
    expect(reorderedDistinct.document.residues).toBe("TTTTACGT");

    const reorderedPrimer = inspectHistoryPrimer({
      history: reordered.history,
      request: {
        eventId: reordered.multiEventId,
        primerId: "p-distinct",
        stateId: reordered.stateIds.distinct,
      },
    });
    expect(reorderedPrimer.ok).toBe(true);
    if (reorderedPrimer.ok) {
      expect(reorderedPrimer.stateId).toBe(reordered.stateIds.distinct);
      expect(reorderedPrimer.primer.name).toBe("Distinct primer");
    }
    expect(
      recoverHistoryAncestor({
        history: reordered.history,
        request: { eventId: reordered.multiEventId },
        documentId: "doc-multi-reordered-missing",
        nextId: idProvider("doc-multi-reordered-missing").nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.state-selection-required" });
  });

  it("keeps duplicate names and identical document content distinct by stateId", () => {
    const fixture = multiOutputFixture();
    expect(fixture.duplicateDocument.name).toBe("Duplicate output");
    expect(fixture.duplicateDocument.residues).toBe("ACGTACGT");
    expect(fixture.duplicateDocument.primers).toHaveLength(1);

    const first = requireRecovered(
      recoverHistoryAncestor({
        history: fixture.history,
        request: { eventId: fixture.multiEventId, stateId: fixture.stateIds["dup-a"] },
        documentId: "doc-duplicate-a",
        nextId: idProvider("doc-duplicate-a").nextId,
      }),
    );
    const second = requireRecovered(
      recoverHistoryAncestor({
        history: fixture.history,
        request: { eventId: fixture.multiEventId, stateId: fixture.stateIds["dup-b"] },
        documentId: "doc-duplicate-b",
        nextId: idProvider("doc-duplicate-b").nextId,
      }),
    );
    expect(first.sourceStateId).toBe(fixture.stateIds["dup-a"]);
    expect(second.sourceStateId).toBe(fixture.stateIds["dup-b"]);
    expect({ ...first.document, documentId: "shared" }).toEqual({
      ...second.document,
      documentId: "shared",
    });

    const firstPrimer = inspectHistoryPrimer({
      history: fixture.history,
      request: {
        eventId: fixture.multiEventId,
        primerId: "p-shared",
        stateId: fixture.stateIds["dup-a"],
      },
    });
    const secondPrimer = inspectHistoryPrimer({
      history: fixture.history,
      request: {
        eventId: fixture.multiEventId,
        primerId: "p-shared",
        stateId: fixture.stateIds["dup-b"],
      },
    });
    expect(firstPrimer.ok).toBe(true);
    expect(secondPrimer.ok).toBe(true);
    if (firstPrimer.ok && secondPrimer.ok) {
      expect(firstPrimer.stateId).toBe(fixture.stateIds["dup-a"]);
      expect(secondPrimer.stateId).toBe(fixture.stateIds["dup-b"]);
      expect(firstPrimer.primer).toEqual(secondPrimer.primer);
      expect(firstPrimer.document).toEqual(secondPrimer.document);
    }
  });

  it("refuses stale, missing, unavailable and transform selections without substituting", () => {
    const fixture = multiOutputFixture();
    const identity = idProvider("doc-multi-refusals");
    const baseRequest = { eventId: fixture.multiEventId };

    expect(
      recoverHistoryAncestor({
        history: fixture.history,
        request: { ...baseRequest, stateId: "state-stale" },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.unknown-state" });
    expect(
      recoverHistoryAncestor({
        history: fixture.history,
        request: { ...baseRequest, stateId: "state-root" },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.unknown-state" });
    expect(
      inspectHistoryPrimer({
        history: fixture.history,
        request: { eventId: fixture.multiEventId, primerId: "p-shared", stateId: "state-stale" },
      }),
    ).toMatchObject({ ok: false, code: "history.primer.unknown-state" });
    expect(
      recoverHistoryAncestor({
        history: fixture.history,
        request: { eventId: "event-stale", stateId: fixture.stateIds.distinct },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.unknown-event" });

    const rootDocument = makeDocument(SOURCE_DOCUMENT_ID, 0, "Root", { residues: "ACGT" });
    const availableDocument = makeDocument(SOURCE_DOCUMENT_ID, 1, "Available", {
      residues: "ACGTAC",
    });
    const rootState = availableState("state-root", rootDocument, "source-root");
    const available = availableState("state-available", availableDocument, "source-available");
    const unavailable = unavailableState(
      "state-unavailable",
      "source-unavailable",
      SOURCE_DOCUMENT_ID,
      1,
      "snapshot was trimmed from the source file",
    );
    const transform: HistoryState = {
      kind: "transform",
      stateId: "state-transform",
      sourceId: "source-transform",
      documentId: SOURCE_DOCUMENT_ID,
      revision: 1,
      baseStateId: rootState.stateId,
      baseRevision: 0,
      operation: { kind: "insert", at: { kind: "caret", start: 0, end: 0 }, residues: "GG" },
    };
    const productDocument = makeDocument(SOURCE_DOCUMENT_ID, 2, "Product", {
      residues: "ACGTACGT",
    });
    const productState = availableState("state-product", productDocument, "source-product");
    const history = validGraph({
      documentId: SOURCE_DOCUMENT_ID,
      states: [rootState, available, unavailable, transform, productState],
      events: [
        eventRecord({
          id: "event-root",
          label: "Root",
          revision: 0,
          children: ["event-multi"],
          outputs: [rootState],
        }),
        eventRecord({
          id: "event-multi",
          label: "Multi with unavailable and transform",
          revision: 1,
          parents: ["event-root"],
          children: ["event-product"],
          inputs: [rootState],
          outputs: [available, unavailable, transform],
        }),
        eventRecord({
          id: "event-product",
          label: "Product",
          revision: 2,
          parents: ["event-multi"],
          inputs: [available],
          outputs: [productState],
        }),
      ],
      currentEventId: "event-product",
      currentStateId: productState.stateId,
    });
    const refusedIdentity = idProvider("doc-multi-unavailable");
    expect(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-multi", stateId: unavailable.stateId },
        documentId: refusedIdentity.documentId,
        nextId: refusedIdentity.nextId,
      }),
    ).toMatchObject({
      ok: false,
      code: "history.recovery.snapshot-unavailable",
      message: expect.stringContaining("snapshot was trimmed from the source file"),
    });
    expect(
      inspectHistoryPrimer({
        history,
        request: {
          eventId: "event-multi",
          primerId: "p-shared",
          stateId: unavailable.stateId,
        },
      }),
    ).toMatchObject({ ok: false, code: "history.primer.snapshot-unavailable" });
    expect(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-multi", stateId: transform.stateId },
        documentId: refusedIdentity.documentId,
        nextId: refusedIdentity.nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.transform-unavailable" });
    expect(
      inspectHistoryPrimer({
        history,
        request: { eventId: "event-multi", primerId: "p-shared", stateId: transform.stateId },
      }),
    ).toMatchObject({ ok: false, code: "history.primer.transform-unavailable" });
    expect(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-multi" },
        documentId: refusedIdentity.documentId,
        nextId: refusedIdentity.nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.state-selection-required" });
    const availableRecovery = requireRecovered(
      recoverHistoryAncestor({
        history,
        request: { eventId: "event-multi", stateId: available.stateId },
        documentId: "doc-multi-available",
        nextId: idProvider("doc-multi-available").nextId,
      }),
    );
    expect(availableRecovery.sourceStateId).toBe(available.stateId);
  });

  it("resolves the current event only through currentStateId and keeps single-output events direct", () => {
    const fixture = currentMultiOutputFixture();
    const identity = idProvider("doc-current-multi");

    const implicitCurrent = requireRecovered(
      recoverHistoryAncestor({
        history: fixture.history,
        request: { eventId: fixture.currentEventId },
        documentId: "doc-current-implicit",
        nextId: idProvider("doc-current-implicit").nextId,
      }),
    );
    expect(implicitCurrent.sourceStateId).toBe(fixture.currentStateId);
    expect(implicitCurrent.document.name).toBe("Current output");

    const explicitCurrent = requireRecovered(
      recoverHistoryAncestor({
        history: fixture.history,
        request: { eventId: fixture.currentEventId, stateId: fixture.currentStateId },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    );
    expect(explicitCurrent.sourceStateId).toBe(fixture.currentStateId);
    expect(
      recoverHistoryAncestor({
        history: fixture.history,
        request: { eventId: fixture.currentEventId, stateId: fixture.alternateStateId },
        documentId: identity.documentId,
        nextId: identity.nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.unknown-state" });

    const implicitPrimer = inspectHistoryPrimer({
      history: fixture.history,
      request: { eventId: fixture.currentEventId, primerId: "p-current" },
    });
    expect(implicitPrimer.ok).toBe(true);
    if (implicitPrimer.ok) {
      expect(implicitPrimer.stateId).toBe(fixture.currentStateId);
      expect(implicitPrimer.primer.name).toBe("Current primer");
    }
    expect(
      inspectHistoryPrimer({
        history: fixture.history,
        request: {
          eventId: fixture.currentEventId,
          primerId: "p-alt",
          stateId: fixture.alternateStateId,
        },
      }),
    ).toMatchObject({ ok: false, code: "history.primer.unknown-state" });
    expect(
      inspectHistoryPrimer({
        history: fixture.history,
        request: {
          eventId: fixture.currentEventId,
          primerId: "p-current",
          stateId: fixture.currentStateId,
        },
      }),
    ).toMatchObject({ ok: true, stateId: fixture.currentStateId });

    const reordered = currentMultiOutputFixture(["current", "alternate"]);
    const reorderedCurrent = requireRecovered(
      recoverHistoryAncestor({
        history: reordered.history,
        request: { eventId: reordered.currentEventId },
        documentId: "doc-current-reordered",
        nextId: idProvider("doc-current-reordered").nextId,
      }),
    );
    expect(reorderedCurrent.sourceStateId).toBe(reordered.currentStateId);
    expect(reorderedCurrent.document.name).toBe("Current output");

    const singleFixture = multiOutputFixture();
    const direct = requireRecovered(
      recoverHistoryAncestor({
        history: singleFixture.history,
        request: { eventId: singleFixture.rootEventId },
        documentId: "doc-single-direct",
        nextId: idProvider("doc-single-direct").nextId,
      }),
    );
    expect(direct.sourceStateId).toBe("state-root");
    expect(direct.document.name).toBe("Root");
    const directWithStateId = requireRecovered(
      recoverHistoryAncestor({
        history: singleFixture.history,
        request: { eventId: singleFixture.rootEventId, stateId: "state-root" },
        documentId: "doc-single-explicit",
        nextId: idProvider("doc-single-explicit").nextId,
      }),
    );
    expect(directWithStateId.sourceStateId).toBe("state-root");
    expect(
      recoverHistoryAncestor({
        history: singleFixture.history,
        request: { eventId: singleFixture.rootEventId, stateId: "state-dup-a" },
        documentId: "doc-single-wrong",
        nextId: idProvider("doc-single-wrong").nextId,
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.unknown-state" });
    expect(
      inspectHistoryPrimer({
        history: singleFixture.history,
        request: { eventId: singleFixture.rootEventId, primerId: "p-root" },
      }),
    ).toMatchObject({ ok: true, stateId: "state-root" });
  });
});
