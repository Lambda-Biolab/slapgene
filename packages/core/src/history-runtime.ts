/**
 * Biological History DAG runtime.
 *
 * The runtime builds canonical schema-v2 graphs: one root event with an
 * available snapshot and no inputs, then one event per committed mutation or
 * explicit undo/redo. Every event carries its ordered input occurrences, a
 * fresh immutable output snapshot and opaque identities supplied by the clock.
 *
 * This module only builds serializable graph values. Callers validate graphs
 * against the schema contract before committing them.
 */
import type { MutationOperation } from "./command.js";
import type { MoleculeDocument } from "./document.js";
import {
  parseHistoryGraph,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
} from "./history.js";
import type { JsonObject } from "./json.js";
import type { StableId, Timestamp } from "./scalars.js";

export interface HistoryClock {
  readonly now?: (() => Timestamp) | null;
  readonly nextId: (prefix: string) => StableId;
  readonly author?: string | null;
}

type HistoryContribution = HistoryEvent["inputs"][number]["contribution"];

const NATIVE_PRESERVATION_FIELD = "historyNativePreservation";
const RAW_NATIVE_HISTORY_PACKET_TYPES = new Set([0x07, 0x0b]);

function asMetadataRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Active-document metadata policy.
 *
 * Snapshot-local metadata describes an immutable state and stays on every
 * History snapshot. Active-document metadata describes the source file and
 * preservation binding of the current active document: the bounded native
 * preservation context plus raw SnapGene 0x07/0x0b History packet payloads in
 * `metadata.snapgene.blockOrder`. Those fields belong only to the active
 * document and its current snapshot. Historical snapshots keep all other
 * metadata but discard these fields so repeated graph expansion never embeds
 * obsolete raw History payloads or a stale source context.
 */
export function withoutNativePreservationContext(document: MoleculeDocument): MoleculeDocument {
  const metadataRecord = asMetadataRecord(document.metadata);
  if (metadataRecord === null || !Object.hasOwn(metadataRecord, NATIVE_PRESERVATION_FIELD)) {
    return document;
  }
  const metadata: Record<string, unknown> = { ...metadataRecord };
  delete metadata[NATIVE_PRESERVATION_FIELD];
  return { ...document, metadata: metadata as JsonObject };
}

function isRawNativeHistoryPacket(entry: unknown): boolean {
  const record = asMetadataRecord(entry);
  if (record === null) return false;
  const type = record["type"];
  return (
    record["role"] === "raw" &&
    typeof type === "number" &&
    RAW_NATIVE_HISTORY_PACKET_TYPES.has(type)
  );
}

function withoutRawNativeHistoryPackets(document: MoleculeDocument): MoleculeDocument {
  const metadataRecord = asMetadataRecord(document.metadata);
  if (metadataRecord === null) return document;
  const snapgene = asMetadataRecord(metadataRecord["snapgene"]);
  if (snapgene === null) return document;
  const blockOrder = snapgene["blockOrder"];
  if (!Array.isArray(blockOrder)) return document;
  const filtered = blockOrder.filter((entry) => !isRawNativeHistoryPacket(entry));
  if (filtered.length === blockOrder.length) return document;
  return {
    ...document,
    metadata: {
      ...metadataRecord,
      snapgene: { ...snapgene, blockOrder: filtered },
    },
  };
}

export function withoutActiveDocumentMetadata(document: MoleculeDocument): MoleculeDocument {
  return withoutRawNativeHistoryPackets(withoutNativePreservationContext(document));
}

function uniqueId(prefix: string, existing: ReadonlySet<string>, clock: HistoryClock): StableId {
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    const candidate = clock.nextId(prefix);
    if (!existing.has(candidate)) {
      return candidate;
    }
  }
  throw new RangeError(`Could not generate a unique ${prefix} ID`);
}

function existingEventIds(history: HistoryGraph): Set<string> {
  return new Set(history.events.map((event) => event.id));
}

function existingStateIds(history: HistoryGraph): Set<string> {
  return new Set(history.states.map((state) => state.stateId));
}

function existingSourceIds(history: HistoryGraph): Set<string> {
  return new Set(history.states.map((state) => state.sourceId));
}

function existingOperationIds(history: HistoryGraph): Set<string> {
  return new Set(history.events.map((event) => event.operation.operationId));
}

function existingOccurrenceIds(history: HistoryGraph): Set<string> {
  const ids = new Set<string>();
  history.events.forEach((event) => {
    event.inputs.forEach((occurrence) => ids.add(occurrence.occurrenceId));
  });
  return ids;
}

function clockTimestamp(clock: HistoryClock): Timestamp | null {
  return clock.now === undefined || clock.now === null ? null : clock.now();
}

export function validatedSnapshotDocument(history: HistoryGraph): MoleculeDocument | null {
  const state: HistoryState | undefined = history.states.find(
    (candidate) => candidate.stateId === history.currentStateId,
  );
  return state !== undefined && state.kind === "snapshot" && state.availability === "available"
    ? state.document
    : null;
}

/**
 * The complete document captured by the current state, when it is an available
 * snapshot. An unavailable snapshot returns null instead of a fabricated or
 * blank sequence.
 */
export function currentSnapshotDocument(history: HistoryGraph): MoleculeDocument | null {
  const parsed = parseHistoryGraph(history);
  if (!parsed.ok) return null;
  return validatedSnapshotDocument(parsed.value);
}

export function createRootHistory(document: MoleculeDocument, clock: HistoryClock): HistoryGraph {
  const timestamp = clockTimestamp(clock);
  const author = clock.author ?? null;
  const eventId = uniqueId("history", new Set<string>(), clock);
  const operationId = uniqueId("operation", new Set<string>(), clock);
  const stateId = uniqueId("state", new Set<string>(), clock);
  const sourceId = uniqueId("source", new Set<string>(), clock);
  const branchId = uniqueId("branch", new Set<string>(), clock);
  const state: HistoryState = {
    kind: "snapshot",
    availability: "available",
    stateId,
    sourceId,
    documentId: document.documentId,
    revision: document.revision,
    document,
  };
  const event: HistoryEvent = {
    id: eventId,
    branchId,
    parents: [],
    children: [],
    operation: {
      operationId,
      label: "Initial",
      parameters: {},
      execution: { kind: "root" },
    },
    author,
    timestamp,
    revision: document.revision,
    inputs: [],
    outputStateIds: [stateId],
    legacyBlocks: [],
  };
  return {
    schemaVersion: 2,
    documentId: document.documentId,
    states: [state],
    events: [event],
    branches: [
      {
        id: branchId,
        name: "main",
        headEventId: eventId,
        createdAt: timestamp,
      },
    ],
    currentBranchId: branchId,
    currentEventId: eventId,
    currentStateId: stateId,
  };
}

interface SnapshotEventInput {
  readonly inputDocument: MoleculeDocument;
  readonly outputDocument: MoleculeDocument;
  readonly label: string;
  readonly parameters: JsonObject;
  readonly clock: HistoryClock;
  readonly operation?: MutationOperation;
  readonly derived?: boolean;
  readonly sourceId?: StableId;
  readonly role?: string | null;
  readonly contribution?: HistoryContribution;
}

function currentStateFor(history: HistoryGraph): HistoryState {
  const state = history.states.find((candidate) => candidate.stateId === history.currentStateId);
  if (state === undefined) {
    throw new RangeError("History current state must exist before appending");
  }
  return state;
}

function outputSourceFor(
  history: HistoryGraph,
  currentState: HistoryState,
  input: SnapshotEventInput,
): StableId {
  if (input.sourceId !== undefined) {
    return input.sourceId;
  }
  const derived =
    input.derived ?? input.outputDocument.documentId !== input.inputDocument.documentId;
  return derived
    ? uniqueId("source", existingSourceIds(history), input.clock)
    : currentState.sourceId;
}

function operationRecord(
  history: HistoryGraph,
  input: SnapshotEventInput,
): HistoryEvent["operation"] {
  const operationId = uniqueId("operation", existingOperationIds(history), input.clock);
  if (input.operation === undefined) {
    return {
      operationId,
      label: input.label,
      parameters: input.parameters,
      execution: { kind: "unavailable", reason: null },
    };
  }
  return {
    operationId,
    label: input.label,
    parameters: input.parameters,
    execution: { kind: "mutation", operation: input.operation },
  };
}

/**
 * Append one event as a child of the current event on the current branch.
 *
 * With an actual `MutationOperation` the event is executable; without one it is
 * an explicit non-executable event such as Undo or Redo. The caller is
 * responsible for revision validation and graph validation before publishing
 * the result.
 */
export function appendSnapshotEvent(
  history: HistoryGraph,
  input: SnapshotEventInput,
): HistoryGraph {
  if (input.outputDocument.revision !== input.inputDocument.revision + 1) {
    throw new RangeError(
      "A snapshot history event must advance the biological revision by exactly one",
    );
  }
  const branch = history.branches.find((entry) => entry.id === history.currentBranchId);
  const parent = history.events.find((entry) => entry.id === history.currentEventId);
  if (branch === undefined || parent === undefined) {
    throw new RangeError("History current branch and event must exist before appending");
  }
  const currentState = currentStateFor(history);
  const eventId = uniqueId("history", existingEventIds(history), input.clock);
  const stateId = uniqueId("state", existingStateIds(history), input.clock);
  const occurrenceId = uniqueId("occurrence", existingOccurrenceIds(history), input.clock);
  const outputState: HistoryState = {
    kind: "snapshot",
    availability: "available",
    stateId,
    sourceId: outputSourceFor(history, currentState, input),
    documentId: input.outputDocument.documentId,
    revision: input.outputDocument.revision,
    document: input.outputDocument,
  };
  const event: HistoryEvent = {
    id: eventId,
    branchId: branch.id,
    parents: [parent.id],
    children: [],
    operation: operationRecord(history, input),
    author: input.clock.author ?? null,
    timestamp: clockTimestamp(input.clock),
    revision: input.outputDocument.revision,
    inputs: [
      {
        occurrenceId,
        stateId: currentState.stateId,
        sourceId: currentState.sourceId,
        revision: currentState.revision,
        role: input.role ?? null,
        contribution: input.contribution ?? null,
      },
    ],
    outputStateIds: [stateId],
    legacyBlocks: [],
  };

  const events = history.events.map((entry) =>
    entry.id === parent.id ? { ...entry, children: [...entry.children, eventId] } : entry,
  );
  events.push(event);

  const branches = history.branches.map((entry) =>
    entry.id === branch.id ? { ...entry, headEventId: eventId } : entry,
  );

  // Every previous snapshot becomes historical: strip active-document-only
  // metadata so raw native History packets and preservation context exist only
  // on the new current snapshot, not once per recorded state. Legacy
  // histories without an active preservation context keep their historical
  // evaluation snapshots byte-for-byte for reader/extension compatibility.
  const hasActivePreservationContext =
    Object.hasOwn(input.inputDocument.metadata, NATIVE_PRESERVATION_FIELD) ||
    Object.hasOwn(input.outputDocument.metadata, NATIVE_PRESERVATION_FIELD) ||
    history.states.some(
      (state) =>
        state.kind === "snapshot" &&
        state.availability === "available" &&
        Object.hasOwn(state.document.metadata, NATIVE_PRESERVATION_FIELD),
    );
  const historicalStates = hasActivePreservationContext
    ? history.states.map((state) => {
        if (state.kind !== "snapshot" || state.availability !== "available") return state;
        const document = withoutActiveDocumentMetadata(state.document);
        return document === state.document ? state : { ...state, document };
      })
    : history.states;

  return {
    schemaVersion: 2,
    documentId: input.outputDocument.documentId,
    states: [...historicalStates, outputState],
    events,
    branches,
    currentBranchId: history.currentBranchId,
    currentEventId: eventId,
    currentStateId: stateId,
  };
}
