import type {
  HistoryEvent,
  HistoryGraph,
  HistoryState,
  MoleculeDocument,
} from "../../src/index.js";
import { at } from "../helpers.js";

/**
 * Extends a valid single-snapshot History with a second event whose current
 * output is a reconstructible transform, not a snapshot document.
 *
 * The graph stays valid under `validateHistoryGraph`; it exists to drive the
 * authority and checkpoint rules that require the current event to carry a
 * complete snapshot.
 */
export function historyWithTransformCurrent(
  document: MoleculeDocument,
  history: HistoryGraph,
): HistoryGraph {
  const root = at(history.events, 0);
  const rootStateId = at(root.outputStateIds, 0);
  const rootState = history.states.find((state) => state.stateId === rootStateId);
  if (rootState === undefined) {
    throw new Error("Expected the root history state");
  }
  const revision = root.revision + 1;
  const transformStateId = "state-transform-current";
  const operation = {
    kind: "set-methylation" as const,
    flags: { dam: true, dcm: false, ecoki: false },
  };
  const transformState: HistoryState = {
    kind: "transform",
    stateId: transformStateId,
    sourceId: rootState.sourceId,
    documentId: document.documentId,
    revision,
    baseStateId: rootStateId,
    baseRevision: root.revision,
    operation,
  };
  const event: HistoryEvent = {
    id: "hist-transform-current",
    branchId: root.branchId,
    parents: [root.id],
    children: [],
    operation: {
      operationId: "op-transform-current",
      label: "Transform",
      parameters: {},
      execution: { kind: "mutation", operation },
    },
    author: "Test Agent",
    timestamp: "2026-02-01T00:01:00Z",
    revision,
    inputs: [
      {
        occurrenceId: "occ-transform-current",
        stateId: rootStateId,
        sourceId: rootState.sourceId,
        revision: root.revision,
        role: null,
        contribution: null,
      },
    ],
    outputStateIds: [transformStateId],
    legacyBlocks: [],
  };
  return {
    schemaVersion: 2,
    documentId: history.documentId,
    states: [...history.states, transformState],
    events: [{ ...root, children: [event.id] }, event],
    branches: [{ ...at(history.branches, 0), headEventId: event.id }],
    currentBranchId: history.currentBranchId,
    currentEventId: event.id,
    currentStateId: transformStateId,
  };
}
