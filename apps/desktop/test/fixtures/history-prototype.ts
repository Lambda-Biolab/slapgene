/**
 * Representative two-parent, three-generation History fixture for the HV07
 * prototype. The DNA snapshots come from the committed annotated core fixtures;
 * only the temporary `.opengene` container is assembled here so Electron can
 * open a real multi-parent graph through its normal production load path.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  HistoryEvent,
  HistoryGraph,
  HistoryState,
  MoleculeDocument,
  Timestamp,
} from "@slapgene/core";

import { createProjectFile, writeProjectFile } from "../../../../packages/formats/src/project";

const FIXTURE_TIME = "2026-12-21T12:00:00.000Z" as Timestamp;
export const PROTOTYPE_DOCUMENT_ID = "doc-hv07-two-parent";
export const PROTOTYPE_PRODUCT_NAME = "Two-input product";
export const PROTOTYPE_LABELS = [
  "Initial construct",
  "Amplify insert",
  "Change methylation",
  "Insert fragments",
] as const;

function fixtureDocument(relative: string): MoleculeDocument {
  return JSON.parse(
    readFileSync(path.resolve(__dirname, "../../../../", relative), "utf8"),
  ) as MoleculeDocument;
}

function availableState(
  stateId: string,
  sourceId: string,
  document: MoleculeDocument,
): Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "available" }> {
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

function occurrence(occurrenceId: string, state: HistoryState): HistoryEvent["inputs"][number] {
  return {
    occurrenceId,
    stateId: state.stateId,
    sourceId: state.sourceId,
    revision: state.revision,
    role: null,
    contribution: null,
  };
}

function variant(
  base: MoleculeDocument,
  revision: number,
  name: string,
  topology?: MoleculeDocument["topology"],
  documentId = PROTOTYPE_DOCUMENT_ID,
): MoleculeDocument {
  return {
    ...base,
    documentId,
    revision,
    name,
    ...(topology === undefined ? {} : { topology }),
  };
}

function writeHistoryProject(
  target: string,
  projectId: string,
  document: MoleculeDocument,
  history: HistoryGraph,
): HistoryGraph {
  const clock = { now: () => FIXTURE_TIME };
  const created = createProjectFile({ projectId, documents: [{ document, history }] }, clock);
  if (!created.ok) {
    throw new Error(created.diagnostics.map((entry) => entry.message).join("; "));
  }
  const written = writeProjectFile(created.value, clock);
  if (!written.ok) {
    throw new Error(written.diagnostics.map((entry) => entry.message).join("; "));
  }
  writeFileSync(target, written.value);
  return history;
}

export function writeMultiParentHistoryFixture(target: string): HistoryGraph {
  const circular = fixtureDocument("packages/core/test/fixtures/annotated-circular.document.json");
  const linear = fixtureDocument("packages/core/test/fixtures/annotated-linear.document.json");
  const rootDocument = variant(circular, 0, "Backbone vector", "circular");
  const leftDocument = variant(linear, 1, "Amplified insert", "linear");
  const rightDocument = variant(circular, 2, "Second input", "circular");
  const productDocument = variant(circular, 3, PROTOTYPE_PRODUCT_NAME, "circular");
  const rootState = availableState("hv07-root-state", "hv07-source-root", rootDocument);
  const leftState = availableState("hv07-left-state", "hv07-source-left", leftDocument);
  const rightState = availableState("hv07-right-state", "hv07-source-right", rightDocument);
  const productState = availableState("hv07-product-state", "hv07-source-product", productDocument);

  const rootEvent: HistoryEvent = {
    id: "hv07-root",
    branchId: "hv07-main",
    parents: [],
    children: ["hv07-left", "hv07-right"],
    operation: {
      operationId: "hv07-op-root",
      label: PROTOTYPE_LABELS[0],
      parameters: { source: "annotated_circular fixture" },
      execution: { kind: "root" },
    },
    author: "Ada Lovelace",
    timestamp: FIXTURE_TIME,
    revision: 0,
    inputs: [],
    outputStateIds: [rootState.stateId],
    legacyBlocks: [],
  };
  const leftEvent: HistoryEvent = {
    id: "hv07-left",
    branchId: "hv07-main",
    parents: ["hv07-root"],
    children: ["hv07-product"],
    operation: {
      operationId: "hv07-op-left",
      label: PROTOTYPE_LABELS[1],
      parameters: {
        operation: {
          kind: "insert",
          at: { kind: "caret", start: 120, end: 120 },
          residues: "ACGT",
        },
      },
      execution: {
        kind: "mutation",
        operation: {
          kind: "insert",
          at: { kind: "caret", start: 120, end: 120 },
          residues: "ACGT",
        },
      },
    },
    author: "Ada Lovelace",
    timestamp: FIXTURE_TIME,
    revision: 1,
    inputs: [occurrence("hv07-occ-left", rootState)],
    outputStateIds: [leftState.stateId],
    legacyBlocks: [],
  };
  const rightEvent: HistoryEvent = {
    id: "hv07-right",
    branchId: "hv07-main",
    parents: ["hv07-root"],
    children: ["hv07-product"],
    operation: {
      operationId: "hv07-op-right",
      label: PROTOTYPE_LABELS[2],
      parameters: { snapgene: { manipulation: { action: "change methylation" } } },
      execution: { kind: "unavailable", reason: null },
    },
    author: "Grace Hopper",
    timestamp: FIXTURE_TIME,
    revision: 2,
    inputs: [occurrence("hv07-occ-right", rootState)],
    outputStateIds: [rightState.stateId],
    legacyBlocks: [],
  };
  const productEvent: HistoryEvent = {
    id: "hv07-product",
    branchId: "hv07-main",
    parents: ["hv07-left", "hv07-right"],
    children: [],
    operation: {
      operationId: "hv07-op-product",
      label: PROTOTYPE_LABELS[3],
      parameters: {
        snapgene: {
          manipulation: {
            action: "insert fragments",
            fragment_names: ["Backbone vector", "Amplified insert", "Second input"],
            overlap: 20,
          },
        },
      },
      execution: { kind: "unavailable", reason: null },
    },
    author: "SlapGene Core",
    timestamp: FIXTURE_TIME,
    revision: 3,
    inputs: [
      occurrence("hv07-occ-product-left", leftState),
      occurrence("hv07-occ-product-right", rightState),
    ],
    outputStateIds: [productState.stateId],
    legacyBlocks: [],
  };

  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: PROTOTYPE_DOCUMENT_ID,
    states: [rootState, leftState, rightState, productState],
    events: [rootEvent, leftEvent, rightEvent, productEvent],
    branches: [
      {
        id: "hv07-main",
        name: "main",
        headEventId: productEvent.id,
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "hv07-main",
    currentEventId: productEvent.id,
    currentStateId: productState.stateId,
  };
  return writeHistoryProject(target, "hv07-two-parent-prototype", productDocument, history);
}

export const MIXED_DOCUMENT_ID = "doc-hv07-mixed-topology";
export const MIXED_PRODUCT_NAME = "Linear product";
export const MIXED_LABELS = [
  "Initial construct",
  "Circular input",
  "Linear input",
  "Insert fragments",
] as const;

export function writeMixedTopologyHistoryFixture(target: string): HistoryGraph {
  const circular = fixtureDocument("packages/core/test/fixtures/annotated-circular.document.json");
  const linear = fixtureDocument("packages/core/test/fixtures/annotated-linear.document.json");
  const rootDocument = variant(circular, 0, "Circular backbone", "circular", MIXED_DOCUMENT_ID);
  const leftDocument = variant(circular, 1, "Circular input", "circular", MIXED_DOCUMENT_ID);
  const rightDocument = variant(linear, 2, "Linear input", "linear", MIXED_DOCUMENT_ID);
  const productDocument = variant(linear, 3, MIXED_PRODUCT_NAME, "linear", MIXED_DOCUMENT_ID);
  const branchId = "mix-main";
  const rootState = availableState("mix-root-state", "mix-source-root", rootDocument);
  const leftState = availableState("mix-left-state", "mix-source-left", leftDocument);
  const rightState = availableState("mix-right-state", "mix-source-right", rightDocument);
  const productState = availableState("mix-product-state", "mix-source-product", productDocument);
  const events: HistoryEvent[] = [
    {
      id: "mix-root",
      branchId,
      parents: [],
      children: ["mix-left", "mix-right"],
      operation: {
        operationId: "mix-op-root",
        label: MIXED_LABELS[0],
        parameters: { source: "annotated_circular fixture" },
        execution: { kind: "root" },
      },
      author: "Ada Lovelace",
      timestamp: FIXTURE_TIME,
      revision: 0,
      inputs: [],
      outputStateIds: [rootState.stateId],
      legacyBlocks: [],
    },
    {
      id: "mix-left",
      branchId,
      parents: ["mix-root"],
      children: ["mix-product"],
      operation: {
        operationId: "mix-op-left",
        label: MIXED_LABELS[1],
        parameters: { snapgene: { manipulation: { action: "change methylation" } } },
        execution: { kind: "unavailable", reason: null },
      },
      author: "Ada Lovelace",
      timestamp: FIXTURE_TIME,
      revision: 1,
      inputs: [occurrence("mix-occ-left", rootState)],
      outputStateIds: [leftState.stateId],
      legacyBlocks: [],
    },
    {
      id: "mix-right",
      branchId,
      parents: ["mix-root"],
      children: ["mix-product"],
      operation: {
        operationId: "mix-op-right",
        label: MIXED_LABELS[2],
        parameters: {
          operation: {
            kind: "insert",
            at: { kind: "caret", start: 120, end: 120 },
            residues: "ACGT",
          },
        },
        execution: {
          kind: "mutation",
          operation: {
            kind: "insert",
            at: { kind: "caret", start: 120, end: 120 },
            residues: "ACGT",
          },
        },
      },
      author: "Grace Hopper",
      timestamp: FIXTURE_TIME,
      revision: 2,
      inputs: [occurrence("mix-occ-right", rootState)],
      outputStateIds: [rightState.stateId],
      legacyBlocks: [],
    },
    {
      id: "mix-product",
      branchId,
      parents: ["mix-left", "mix-right"],
      children: [],
      operation: {
        operationId: "mix-op-product",
        label: MIXED_LABELS[3],
        parameters: {
          snapgene: {
            manipulation: {
              action: "insert fragments",
              fragment_names: ["Circular input", "Linear input"],
              overlap: 20,
            },
          },
        },
        execution: { kind: "unavailable", reason: null },
      },
      author: "SlapGene Core",
      timestamp: FIXTURE_TIME,
      revision: 3,
      inputs: [
        occurrence("mix-occ-product-left", leftState),
        occurrence("mix-occ-product-right", rightState),
      ],
      outputStateIds: [productState.stateId],
      legacyBlocks: [],
    },
  ];
  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: MIXED_DOCUMENT_ID,
    states: [rootState, leftState, rightState, productState],
    events,
    branches: [{ id: branchId, name: "main", headEventId: "mix-product", createdAt: FIXTURE_TIME }],
    currentBranchId: branchId,
    currentEventId: "mix-product",
    currentStateId: productState.stateId,
  };
  return writeHistoryProject(target, "hv07-mixed-topology-prototype", productDocument, history);
}

export const DEEP_DOCUMENT_ID = "doc-hv07-deep-chain";
export const DEEP_PRODUCT_NAME = "Deep chain product";
const DEEP_GENERATIONS = 8;

function deepDocumentName(index: number): string {
  if (index === DEEP_GENERATIONS - 1) return DEEP_PRODUCT_NAME;
  if (index === 0) return "Backbone vector";
  return `Generation ${String(index)}`;
}

function deepEventParameters(index: number): HistoryEvent["operation"]["parameters"] {
  if (index % 2 === 0) {
    return { snapgene: { manipulation: { action: "change methylation" } } };
  }
  return {
    operation: {
      kind: "insert",
      at: { kind: "caret", start: 120, end: 120 },
      residues: "ACGT",
    },
  };
}

function deepEvent(
  index: number,
  states: readonly HistoryState[],
  previous: HistoryState | undefined,
): HistoryEvent {
  const id = `deep-${String(index)}`;
  const state = states[index];
  if (state === undefined) throw new Error("missing deep state");
  const parameters = deepEventParameters(index);
  const operation = {
    kind: "insert" as const,
    at: { kind: "caret" as const, start: 120, end: 120 },
    residues: "ACGT",
  };
  const execution =
    index === 0
      ? ({ kind: "root" } as const)
      : index % 2 === 0
        ? ({ kind: "unavailable", reason: null } as const)
        : ({ kind: "mutation", operation } as const);
  return {
    id,
    branchId: "deep-main",
    parents: index === 0 ? [] : [`deep-${String(index - 1)}`],
    children: index === DEEP_GENERATIONS - 1 ? [] : [`deep-${String(index + 1)}`],
    operation: {
      operationId: `deep-op-${String(index)}`,
      label: index === 0 ? "Initial construct" : `Edit generation ${String(index)}`,
      parameters,
      execution,
    },
    author: index % 2 === 0 ? "Ada Lovelace" : "Grace Hopper",
    timestamp: FIXTURE_TIME,
    revision: index,
    inputs: previous === undefined ? [] : [occurrence(`deep-occ-${String(index)}`, previous)],
    outputStateIds: [state.stateId],
    legacyBlocks: [],
  };
}

export function writeDeepHistoryFixture(target: string): HistoryGraph {
  const circular = fixtureDocument("packages/core/test/fixtures/annotated-circular.document.json");
  const events: HistoryEvent[] = [];
  const documents: MoleculeDocument[] = [];
  const states: HistoryState[] = [];
  for (let index = 0; index < DEEP_GENERATIONS; index += 1) {
    const document = variant(
      circular,
      index,
      deepDocumentName(index),
      "circular",
      DEEP_DOCUMENT_ID,
    );
    documents.push(document);
    states.push(availableState(`deep-${String(index)}-state`, "deep-source-main", document));
    events.push(deepEvent(index, states, states[index - 1]));
  }
  const productDocument = documents[DEEP_GENERATIONS - 1] as MoleculeDocument;
  const productState = states[DEEP_GENERATIONS - 1] as HistoryState;
  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: DEEP_DOCUMENT_ID,
    states,
    events,
    branches: [
      {
        id: "deep-main",
        name: "main",
        headEventId: `deep-${String(DEEP_GENERATIONS - 1)}`,
        createdAt: FIXTURE_TIME,
      },
    ],
    currentBranchId: "deep-main",
    currentEventId: `deep-${String(DEEP_GENERATIONS - 1)}`,
    currentStateId: productState.stateId,
  };
  return writeHistoryProject(target, "hv07-deep-chain-prototype", productDocument, history);
}
