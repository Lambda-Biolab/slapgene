/**
 * A created document's History.
 *
 * A new document normally starts with the single `Initial` root event the core
 * authority mints when it is seeded. A science product can record the run that
 * produced it: the renderer passes one provenance record whose `detail.history`
 * names the node's label and structured parameters, and `createdDocumentHistory`
 * appends exactly that event as a child of `Initial`. When a workflow also names
 * an explicit creation root (the PCR amplification of a Gibson insert), the
 * provenance nodes are appended under that root by `appendCreatedHistory`
 * instead, so the product is born with one chain rather than two roots.
 *
 * Nothing here invents biology. The label and parameters are copied from the
 * provenance record; a record without a well-formed request is ignored, and a
 * graph the frozen core contract rejects is dropped rather than returned half
 * built.
 */
import {
  parseHistoryGraph,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type JsonObject,
  type MoleculeDocument,
  type ProvenanceRecord,
  type Timestamp,
} from "@slapgene/core";

/** The author the core authority records for its own edits. */
const AUTHOR = "SlapGene Core";

interface HistoryRequest {
  readonly label: string;
  readonly parameters: JsonObject;
  readonly timestamp: Timestamp;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function historyRequestOf(record: ProvenanceRecord, fallback: Timestamp): HistoryRequest | null {
  const request = record.detail["history"];
  if (!isRecord(request)) return null;
  const label = request["label"];
  const parameters = request["parameters"];
  if (typeof label !== "string" || label.trim().length === 0) return null;
  if (!isRecord(parameters)) return null;
  return {
    label,
    parameters: parameters,
    timestamp: record.timestamp ?? fallback,
  };
}

/**
 * The three-event-or-more graph a created document carries, or null when no
 * provenance record asks for a node.
 */
export function createdDocumentHistory(
  document: MoleculeDocument,
  provenance: readonly ProvenanceRecord[],
  now: Timestamp,
): HistoryGraph | null {
  const requests = provenance.flatMap((record) => {
    const request = historyRequestOf(record, now);
    return request === null ? [] : [request];
  });
  const firstRequest = requests[0];
  if (firstRequest === undefined) return null;

  const documentId = document.documentId;
  const branchId = `${documentId}:branch:main`;
  const rootId = `${documentId}:event:0`;
  const rootStateId = `${documentId}:state:0`;
  const sourceId = `${documentId}:source:main`;
  const eventIds = requests.map((_request, index) => `${documentId}:event:${String(index + 1)}`);
  const firstEventId = eventIds[0];
  const headEventId = eventIds.at(-1);
  if (firstEventId === undefined || headEventId === undefined) return null;

  const rootState: HistoryState = {
    kind: "snapshot",
    availability: "available",
    stateId: rootStateId,
    sourceId,
    documentId,
    revision: document.revision,
    document,
  };
  const states: HistoryState[] = [rootState];
  const events: HistoryEvent[] = [
    {
      id: rootId,
      branchId,
      parents: [],
      children: [firstEventId],
      operation: {
        operationId: `${documentId}:operation:0`,
        label: "Initial",
        parameters: {},
        execution: { kind: "root" },
      },
      author: AUTHOR,
      timestamp: now,
      revision: document.revision,
      inputs: [],
      outputStateIds: [rootStateId],
      legacyBlocks: [],
    },
  ];
  let parentEventId = rootId;
  let parentState = rootState;
  requests.forEach((request, index) => {
    const id = eventIds[index];
    if (id === undefined) return;
    const stateId = `${documentId}:state:${String(index + 1)}`;
    const state: HistoryState = {
      kind: "snapshot",
      availability: "available",
      stateId,
      sourceId,
      documentId,
      revision: document.revision,
      document,
    };
    states.push(state);
    const child = eventIds[index + 1];
    events.push({
      id,
      branchId,
      parents: [parentEventId],
      children: child === undefined ? [] : [child],
      operation: {
        operationId: `${documentId}:operation:${String(index + 1)}`,
        label: request.label,
        parameters: request.parameters,
        execution: { kind: "unavailable", reason: null },
      },
      author: AUTHOR,
      timestamp: request.timestamp,
      revision: document.revision,
      inputs: [
        {
          occurrenceId: `${documentId}:occurrence:${String(index + 1)}`,
          stateId: parentState.stateId,
          sourceId: parentState.sourceId,
          revision: parentState.revision,
          role: null,
          contribution: null,
        },
      ],
      outputStateIds: [stateId],
      legacyBlocks: [],
    });
    parentEventId = id;
    parentState = state;
  });

  const parsed = parseHistoryGraph({
    schemaVersion: 2,
    documentId,
    states,
    events,
    branches: [
      {
        id: branchId,
        name: "main",
        headEventId,
        createdAt: now,
      },
    ],
    currentBranchId: branchId,
    currentEventId: headEventId,
    currentStateId: parentState.stateId,
  });
  return parsed.ok ? parsed.value : null;
}

function uniqueId(base: string, existing: ReadonlySet<string>): string {
  if (!existing.has(base)) return base;
  for (let attempt = 1; attempt <= 1_000; attempt += 1) {
    const candidate = `${base}:${String(attempt)}`;
    if (!existing.has(candidate)) return candidate;
  }
  throw new RangeError(`Could not generate a unique History ID for ${base}`);
}

/**
 * Append the provenance's History nodes under an existing creation root.
 *
 * This is the two-node shape a product with a PCR step needs: the creation
 * root (relabelled by `create` from `payload.creation`) is the PCR
 * amplification, and each provenance record that names a History node becomes
 * its child on the same branch. The child records the parent state as one
 * ordered input occurrence; the vector and insert are recorded in
 * `parameters.sources` as logical sources rather than faked as input states.
 * Its one output is a revision-0 snapshot of the created document.
 *
 * A graph the frozen core contract rejects is returned as null, and the caller
 * keeps the valid single-node creation graph instead of a half-built one.
 */
interface AppendedChain {
  readonly events: readonly HistoryEvent[];
  readonly states: readonly HistoryState[];
  readonly headEventId: string;
  readonly currentStateId: string;
}

function appendProvenanceNodes(
  root: HistoryGraph,
  branch: HistoryGraph["branches"][number],
  document: MoleculeDocument,
  requests: readonly HistoryRequest[],
): AppendedChain | null {
  let headEventId = branch.headEventId;
  const events: HistoryEvent[] = [...root.events];
  const states: HistoryState[] = [...root.states];
  const documentId = document.documentId;
  const eventIds = new Set(events.map((event) => event.id));
  const stateIds = new Set(states.map((state) => state.stateId));
  const operationIds = new Set(events.map((event) => event.operation.operationId));
  const occurrenceIds = new Set(
    events.flatMap((event) => event.inputs.map((occurrence) => occurrence.occurrenceId)),
  );
  for (const [index, request] of requests.entries()) {
    const headIndex = events.findIndex((event) => event.id === headEventId);
    const head = headIndex < 0 ? undefined : events[headIndex];
    const headStateId = head?.outputStateIds[0];
    const headState =
      headStateId === undefined ? undefined : states.find((state) => state.stateId === headStateId);
    if (head === undefined || headStateId === undefined || headState === undefined) return null;
    const id = uniqueId(`${documentId}:provenance:${String(index)}`, eventIds);
    const stateId = uniqueId(`${documentId}:provenance-state:${String(index)}`, stateIds);
    const operationId = uniqueId(
      `${documentId}:provenance-operation:${String(index)}`,
      operationIds,
    );
    const occurrenceId = uniqueId(
      `${documentId}:provenance-occurrence:${String(index)}`,
      occurrenceIds,
    );
    eventIds.add(id);
    stateIds.add(stateId);
    operationIds.add(operationId);
    occurrenceIds.add(occurrenceId);
    const state: HistoryState = {
      kind: "snapshot",
      availability: "available",
      stateId,
      sourceId: headState.sourceId,
      documentId,
      revision: document.revision,
      document,
    };
    states.push(state);
    events[headIndex] = { ...head, children: [...head.children, id] };
    events.push({
      id,
      branchId: branch.id,
      parents: [head.id],
      children: [],
      operation: {
        operationId,
        label: request.label,
        parameters: request.parameters,
        execution: { kind: "unavailable", reason: null },
      },
      author: AUTHOR,
      timestamp: request.timestamp,
      revision: document.revision,
      inputs: [
        {
          occurrenceId,
          stateId: headState.stateId,
          sourceId: headState.sourceId,
          revision: headState.revision,
          role: null,
          contribution: null,
        },
      ],
      outputStateIds: [stateId],
      legacyBlocks: [],
    });
    headEventId = id;
  }
  const lastEvent = events.find((event) => event.id === headEventId);
  const currentStateId = lastEvent?.outputStateIds[0];
  if (currentStateId === undefined) return null;
  return { events, states, headEventId, currentStateId };
}

export function appendCreatedHistory(
  root: HistoryGraph,
  document: MoleculeDocument,
  provenance: readonly ProvenanceRecord[],
  now: Timestamp,
): HistoryGraph | null {
  const requests = provenance.flatMap((record) => {
    const request = historyRequestOf(record, now);
    return request === null ? [] : [request];
  });
  if (requests.length === 0) return root;

  const branch = root.branches.find((entry) => entry.id === root.currentBranchId);
  if (branch === undefined) return null;
  const appended = appendProvenanceNodes(root, branch, document, requests);
  if (appended === null) return null;

  const parsed = parseHistoryGraph({
    schemaVersion: root.schemaVersion,
    documentId: root.documentId,
    states: appended.states,
    events: appended.events,
    branches: root.branches.map((entry) =>
      entry.id === branch.id ? { ...entry, headEventId: appended.headEventId } : entry,
    ),
    currentBranchId: branch.id,
    currentEventId: appended.headEventId,
    currentStateId: appended.currentStateId,
  });
  return parsed.ok ? parsed.value : null;
}
