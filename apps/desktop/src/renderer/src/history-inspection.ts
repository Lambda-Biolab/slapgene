/**
 * Pure HV09 ancestor recovery and primer inspection projections.
 *
 * Recovery consumes only the recorded canonical History graph: it never reads
 * a source file, never touches the live document and never mutates its input.
 * A recovered ancestor becomes an independent document with a fresh document
 * identity and fresh runtime History identities, while its recorded molecular
 * fields and preceding ancestry are preserved. Unavailable or transform states
 * stay explicit instead of being replaced with a blank or fabricated snapshot.
 *
 * These helpers power the host integration for ancestor recovery and
 * event-time primer inspection; they do not mount tabs, persist files or
 * implement Save As.
 */
import {
  diagnostic,
  parseHistoryGraph,
  stableIdSchema,
  withoutActiveDocumentMetadata,
  type Diagnostic,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
  type Primer,
  type StableId,
} from "@slapgene/core";
import type { HistoryAncestorOpenRequest, HistoryPrimerOpenRequest } from "./history-graph-model";

const MAX_DOCUMENT_NAME_LENGTH = 1024;

export interface HistoryRecoveryFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly diagnostics: readonly Diagnostic[];
}

interface HistoryAncestorRecoveryOpenRequest {
  readonly kind: "history-recovered-ancestor";
  readonly sourceEventId: string;
  readonly sourceStateId: string;
  /** Independent editable document with a fresh document identity. */
  readonly document: MoleculeDocument;
  /** Validated preceding ancestry under fresh runtime History identities. */
  readonly history: HistoryGraph;
  readonly name: string;
  /** A recovered tab is unsaved work until the user explicitly saves it. */
  readonly dirty: true;
  /**
   * `trimmed` only when a recorded legacy trim marker was found; `unknown`
   * when the v2 graph carries no trustworthy canonical trim marker. Absence is
   * not evidence that the recorded ancestry is complete.
   */
  readonly trimStatus: "trimmed" | "unknown";
  readonly unavailableStateIds: readonly string[];
  readonly transformStateIds: readonly string[];
}

export interface HistoryAncestorRecoverySuccess extends HistoryAncestorRecoveryOpenRequest {
  readonly ok: true;
  readonly diagnostics: readonly Diagnostic[];
}

export type HistoryAncestorRecoveryResult = HistoryAncestorRecoverySuccess | HistoryRecoveryFailure;

interface HistoryAncestorRecoveryInput {
  readonly history: HistoryGraph;
  readonly request: HistoryAncestorOpenRequest;
  /** Fresh stable identity for the independent recovered document. */
  readonly documentId: StableId;
  readonly nextId: (prefix: string) => StableId;
  /** Names of currently open documents, used only to disambiguate a collision. */
  readonly existingNames?: readonly string[];
}

interface HistoryPrimerInspection {
  readonly ok: true;
  readonly eventId: string;
  readonly primerId: string;
  readonly stateId: string;
  /** The primer exactly as recorded in the event-time output snapshot. */
  readonly primer: Primer;
  /** The event-time snapshot that owns the primer and its binding coordinates. */
  readonly document: MoleculeDocument;
  readonly eventLabel: string;
}

export type HistoryPrimerInspectionResult = HistoryPrimerInspection | HistoryRecoveryFailure;

interface HistoryPrimerInspectionInput {
  readonly history: HistoryGraph;
  readonly request: HistoryPrimerOpenRequest;
}

type AvailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "available" }
>;
type UnavailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "unavailable" }
>;
type TransformState = Extract<HistoryState, { readonly kind: "transform" }>;

interface StateSelectionFailure {
  readonly code: string;
  readonly message: string;
}

type StateSelection =
  | { readonly ok: true; readonly state: AvailableSnapshotState }
  | { readonly ok: false; readonly failure: StateSelectionFailure };

interface RecoveryIds {
  readonly eventIds: ReadonlyMap<string, StableId>;
  readonly stateIds: ReadonlyMap<string, StableId>;
  readonly branchIds: ReadonlyMap<string, StableId>;
  readonly documentIdByStateId: ReadonlyMap<string, StableId>;
  readonly sourceIdByStateId: ReadonlyMap<string, StableId>;
}

function failure(
  code: string,
  message: string,
  path = "$",
  diagnostics?: readonly Diagnostic[],
): HistoryRecoveryFailure {
  return {
    ok: false,
    code,
    message,
    diagnostics: diagnostics ?? [diagnostic(code, path, message)],
  };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function eventById(history: HistoryGraph, eventId: string): HistoryEvent | undefined {
  return history.events.find((event) => event.id === eventId);
}

function stateById(history: HistoryGraph, stateId: string): HistoryState | undefined {
  return history.states.find((state) => state.stateId === stateId);
}

function isAvailableSnapshotState(
  state: HistoryState | undefined,
): state is AvailableSnapshotState {
  return state !== undefined && state.kind === "snapshot" && state.availability === "available";
}

function isUnavailableSnapshotState(
  state: HistoryState | undefined,
): state is UnavailableSnapshotState {
  return state !== undefined && state.kind === "snapshot" && state.availability === "unavailable";
}

function isTransformState(state: HistoryState | undefined): state is TransformState {
  return state !== undefined && state.kind === "transform";
}

type HistorySelectionArea = "recovery" | "primer";

function selectionFailure(
  area: HistorySelectionArea,
  suffix: string,
  message: string,
): StateSelectionFailure {
  return { code: `history.${area}.${suffix}`, message };
}

function unavailableOutputSuffix(state: UnavailableSnapshotState): string {
  return state.reason === null ? "" : `: ${state.reason}`;
}

function selectedOutputStateIdForRequest(
  history: HistoryGraph,
  event: HistoryEvent,
  requestedStateId: StableId | undefined,
  area: HistorySelectionArea,
):
  | { readonly ok: true; readonly stateId: string }
  | { readonly ok: false; readonly failure: StateSelectionFailure } {
  if (event.id === history.currentEventId) {
    if (requestedStateId !== undefined && requestedStateId !== history.currentStateId) {
      return {
        ok: false,
        failure: selectionFailure(
          area,
          "unknown-state",
          `State ${JSON.stringify(requestedStateId)} is not the current state of event ${JSON.stringify(event.id)}`,
        ),
      };
    }
    return { ok: true, stateId: history.currentStateId };
  }
  if (requestedStateId !== undefined) {
    if (!event.outputStateIds.includes(requestedStateId)) {
      return {
        ok: false,
        failure: selectionFailure(
          area,
          "unknown-state",
          `State ${JSON.stringify(requestedStateId)} is not an output of event ${JSON.stringify(event.id)}`,
        ),
      };
    }
    return { ok: true, stateId: requestedStateId };
  }
  const outputs = event.outputStateIds;
  if (outputs.length === 1) {
    const only = outputs[0];
    if (only !== undefined) return { ok: true, stateId: only };
  }
  if (outputs.length > 1) {
    return {
      ok: false,
      failure: selectionFailure(
        area,
        "state-selection-required",
        `Event ${JSON.stringify(event.id)} has multiple recorded output states; select an explicit output state`,
      ),
    };
  }
  return {
    ok: false,
    failure: selectionFailure(
      area,
      "output-unavailable",
      `Event ${JSON.stringify(event.id)} has no recorded output state`,
    ),
  };
}

function selectAvailableOutputState(
  history: HistoryGraph,
  event: HistoryEvent,
  requestedStateId: StableId | undefined,
  area: HistorySelectionArea,
): StateSelection {
  const selected = selectedOutputStateIdForRequest(history, event, requestedStateId, area);
  if (!selected.ok) return selected;
  const state = stateById(history, selected.stateId);
  if (state === undefined) {
    return {
      ok: false,
      failure: selectionFailure(
        area,
        "missing-state",
        `State ${JSON.stringify(selected.stateId)} is not recorded in History`,
      ),
    };
  }
  if (isAvailableSnapshotState(state)) return { ok: true, state };
  if (isUnavailableSnapshotState(state)) {
    const suffix = unavailableOutputSuffix(state);
    const message =
      area === "recovery"
        ? `The event's recorded snapshot is unavailable${suffix}. Recovery does not reconstruct a missing document.`
        : `The event-time snapshot is unavailable${suffix}. Primer inspection does not use the live document instead.`;
    return { ok: false, failure: selectionFailure(area, "snapshot-unavailable", message) };
  }
  if (isTransformState(state)) {
    const message =
      area === "recovery"
        ? "The event stores a transform, not a recorded snapshot. Recovery does not reconstruct a missing document."
        : "The event stores a transform without an event-time snapshot. Primer inspection does not use the live document instead.";
    return { ok: false, failure: selectionFailure(area, "transform-unavailable", message) };
  }
  return {
    ok: false,
    failure: selectionFailure(
      area,
      "missing-state",
      `State ${JSON.stringify(selected.stateId)} is not an available snapshot`,
    ),
  };
}

function retainedAncestorEventIds(history: HistoryGraph, targetEventId: string): Set<string> {
  const byId = new Map(history.events.map((event) => [event.id, event] as const));
  const retained = new Set<string>();
  const stack = [targetEventId];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || retained.has(id)) continue;
    const event = byId.get(id);
    if (event === undefined) continue;
    retained.add(id);
    for (const parentId of event.parents) {
      if (!retained.has(parentId) && byId.has(parentId)) stack.push(parentId);
    }
  }
  return retained;
}

function eventStateReferences(event: HistoryEvent): readonly string[] {
  const ids: string[] = [...event.outputStateIds];
  for (const occurrence of event.inputs) {
    ids.push(occurrence.stateId);
    if (occurrence.contribution?.kind === "recorded") {
      ids.push(occurrence.contribution.outputStateId);
    }
  }
  return ids;
}

function retainedStateIds(history: HistoryGraph, retainedEvents: ReadonlySet<string>): Set<string> {
  const statesById = new Map(history.states.map((state) => [state.stateId, state] as const));
  const retained = new Set<string>();
  const stack: string[] = [];
  for (const event of history.events) {
    if (retainedEvents.has(event.id)) stack.push(...eventStateReferences(event));
  }
  while (stack.length > 0) {
    const stateId = stack.pop();
    const state = stateId === undefined ? undefined : statesById.get(stateId);
    if (state === undefined || retained.has(state.stateId)) continue;
    retained.add(state.stateId);
    if (state.kind === "transform") stack.push(state.baseStateId);
  }
  return retained;
}

function suffixName(base: string, suffix: string): string {
  const room = MAX_DOCUMENT_NAME_LENGTH - suffix.length;
  return `${base.slice(0, Math.max(room, 0))}${suffix}`;
}

/**
 * Pick a recovered document name without colliding with a currently open tab.
 * A free recorded name stays verbatim; repeated recovery appends a stable
 * suffix instead of reusing an occupied display name.
 */
function uniqueHistoryRecoveryName(
  recordedName: string,
  existingNames: readonly string[] = [],
): string {
  const taken = new Set(existingNames);
  if (!taken.has(recordedName)) return recordedName;
  const first = suffixName(recordedName, " (recovered)");
  if (!taken.has(first)) return first;
  for (let index = 2; index <= 100_000; index += 1) {
    const candidate = suffixName(recordedName, ` (recovered ${String(index)})`);
    if (!taken.has(candidate)) return candidate;
  }
  return first;
}

function hasTrimMarker(event: HistoryEvent): boolean {
  return event.legacyBlocks.some((block) => {
    const searchable = `${block.blockType} ${block.diagnostic.code} ${block.diagnostic.message}`;
    return /trim/iu.test(searchable);
  });
}

function mappedId(map: ReadonlyMap<string, StableId>, oldId: string, label: string): StableId {
  const mapped = map.get(oldId);
  if (mapped !== undefined) return mapped;
  throw new RangeError(`Missing ${label} mapping for ${JSON.stringify(oldId)}`);
}

function allocateIds(
  oldIds: readonly string[],
  prefix: string,
  nextId: (prefix: string) => StableId,
): Map<string, StableId> {
  const ids = new Map<string, StableId>();
  for (const oldId of oldIds) ids.set(oldId, nextId(prefix));
  return ids;
}

function mapRetainedBranchIds(
  history: HistoryGraph,
  retainedEvents: readonly HistoryEvent[],
  nextId: (prefix: string) => StableId,
): Map<string, StableId> {
  const used = new Set(retainedEvents.map((event) => event.branchId));
  return allocateIds(
    history.branches.filter((branch) => used.has(branch.id)).map((branch) => branch.id),
    "branch",
    nextId,
  );
}

function mapRecoveredDocumentIds(
  states: readonly HistoryState[],
  targetStateId: string,
  documentId: StableId,
): Map<string, StableId> {
  const ids = new Map<string, StableId>();
  for (const state of states) {
    ids.set(state.stateId, state.stateId === targetStateId ? documentId : state.documentId);
  }
  return ids;
}

function mapRecoveredSourceIds(
  states: readonly HistoryState[],
  documentIds: ReadonlyMap<string, StableId>,
  nextId: (prefix: string) => StableId,
): Map<string, StableId> {
  const pairIds = new Map<string, StableId>();
  const ids = new Map<string, StableId>();
  for (const state of states) {
    const newDocumentId = mappedId(documentIds, state.stateId, "state");
    const pairKey = `${state.sourceId}\u0000${newDocumentId}`;
    let sourceId = pairIds.get(pairKey);
    if (sourceId === undefined) {
      sourceId = nextId("source");
      pairIds.set(pairKey, sourceId);
    }
    ids.set(state.stateId, sourceId);
  }
  return ids;
}

function allocateRecoveryIds(
  source: HistoryGraph,
  retainedEventList: readonly HistoryEvent[],
  retainedStateList: readonly HistoryState[],
  targetStateId: string,
  input: HistoryAncestorRecoveryInput,
): RecoveryIds {
  const documentIdByStateId = mapRecoveredDocumentIds(
    retainedStateList,
    targetStateId,
    input.documentId,
  );
  return {
    eventIds: allocateIds(
      retainedEventList.map((event) => event.id),
      "history",
      input.nextId,
    ),
    stateIds: allocateIds(
      retainedStateList.map((state) => state.stateId),
      "state",
      input.nextId,
    ),
    branchIds: mapRetainedBranchIds(source, retainedEventList, input.nextId),
    documentIdByStateId,
    sourceIdByStateId: mapRecoveredSourceIds(retainedStateList, documentIdByStateId, input.nextId),
  };
}

function freshIdentityFailure(
  source: HistoryGraph,
  documentId: StableId,
): HistoryRecoveryFailure | null {
  const knownDocumentIds = new Set<string>([source.documentId]);
  for (const state of source.states) knownDocumentIds.add(state.documentId);
  if (!knownDocumentIds.has(documentId)) return null;
  return failure(
    "history.recovery.fresh-identity-required",
    `Recovered document identity ${JSON.stringify(documentId)} is not fresh`,
    "$.documentId",
  );
}

function recoveredDocument(
  source: MoleculeDocument,
  documentId: StableId,
  name: string,
): MoleculeDocument {
  return withoutActiveDocumentMetadata({ ...cloneJson(source), documentId, name });
}

function remapContribution(
  contribution: HistoryEvent["inputs"][number]["contribution"],
  stateIds: ReadonlyMap<string, StableId>,
): HistoryEvent["inputs"][number]["contribution"] {
  if (contribution === null || contribution.kind !== "recorded") return contribution;
  return {
    kind: "recorded",
    outputStateId: mappedId(stateIds, contribution.outputStateId, "state"),
    orientation: contribution.orientation,
    inputSpans: [...contribution.inputSpans],
    outputSpans: [...contribution.outputSpans],
  };
}

function buildRecoveredOccurrence(
  occurrence: HistoryEvent["inputs"][number],
  ids: RecoveryIds,
  nextId: (prefix: string) => StableId,
): HistoryEvent["inputs"][number] {
  return {
    ...occurrence,
    occurrenceId: nextId("occurrence"),
    stateId: mappedId(ids.stateIds, occurrence.stateId, "state"),
    sourceId: mappedId(ids.sourceIdByStateId, occurrence.stateId, "source"),
    contribution: remapContribution(occurrence.contribution, ids.stateIds),
  };
}

function buildRecoveredState(
  state: HistoryState,
  ids: RecoveryIds,
  targetStateId: string,
  documentId: StableId,
  name: string,
): HistoryState {
  const identity = {
    stateId: mappedId(ids.stateIds, state.stateId, "state"),
    sourceId: mappedId(ids.sourceIdByStateId, state.stateId, "source"),
    documentId: mappedId(ids.documentIdByStateId, state.stateId, "state"),
  };
  if (state.kind === "transform") {
    return {
      ...state,
      ...identity,
      baseStateId: mappedId(ids.stateIds, state.baseStateId, "state"),
    };
  }
  if (state.availability === "available") {
    return {
      ...state,
      ...identity,
      document:
        state.stateId === targetStateId
          ? recoveredDocument(state.document, documentId, name)
          : withoutActiveDocumentMetadata(state.document),
    };
  }
  return { ...state, ...identity };
}

function buildRecoveredEvent(
  event: HistoryEvent,
  ids: RecoveryIds,
  retainedEvents: ReadonlySet<string>,
  nextId: (prefix: string) => StableId,
): HistoryEvent {
  return {
    ...event,
    id: mappedId(ids.eventIds, event.id, "event"),
    branchId: mappedId(ids.branchIds, event.branchId, "branch"),
    parents: event.parents.map((parentId) => mappedId(ids.eventIds, parentId, "event")),
    children: event.children
      .filter((childId) => retainedEvents.has(childId))
      .map((childId) => mappedId(ids.eventIds, childId, "event")),
    operation: {
      ...event.operation,
      operationId: nextId("operation"),
    },
    inputs: event.inputs.map((occurrence) => buildRecoveredOccurrence(occurrence, ids, nextId)),
    outputStateIds: event.outputStateIds.map((stateId) => mappedId(ids.stateIds, stateId, "state")),
  };
}

function branchHeads(
  history: HistoryGraph,
  retainedEvents: ReadonlySet<string>,
  targetEvent: HistoryEvent,
  eventIds: ReadonlyMap<string, StableId>,
): Map<string, StableId> {
  const branchByEventId = new Map(
    history.events.map((event) => [event.id, event.branchId] as const),
  );
  const retainedParentIds = new Set<string>();
  for (const event of history.events) {
    if (!retainedEvents.has(event.id)) continue;
    event.parents.forEach((parentId) => {
      // A child on another branch (a merge) does not make this branch's tip a
      // non-leaf; only a retained child on the same branch continues the chain.
      if (retainedEvents.has(parentId) && branchByEventId.get(parentId) === event.branchId) {
        retainedParentIds.add(parentId);
      }
    });
  }
  const heads = new Map<string, StableId>();
  for (const branch of history.branches) {
    if (branch.id === targetEvent.branchId) {
      heads.set(branch.id, mappedId(eventIds, targetEvent.id, "event"));
      continue;
    }
    const candidates = history.events.filter(
      (event) => retainedEvents.has(event.id) && event.branchId === branch.id,
    );
    const leaf = candidates.find((event) => !retainedParentIds.has(event.id)) ?? candidates.at(-1);
    if (leaf !== undefined) heads.set(branch.id, mappedId(eventIds, leaf.id, "event"));
  }
  return heads;
}

function buildRecoveredBranches(
  source: HistoryGraph,
  retainedEvents: ReadonlySet<string>,
  targetEvent: HistoryEvent,
  ids: RecoveryIds,
): HistoryGraph["branches"] {
  const heads = branchHeads(source, retainedEvents, targetEvent, ids.eventIds);
  return source.branches
    .filter((branch) => ids.branchIds.has(branch.id) && heads.has(branch.id))
    .map((branch) => ({
      ...branch,
      id: mappedId(ids.branchIds, branch.id, "branch"),
      headEventId: mappedId(heads, branch.id, "branch head"),
    }));
}

function buildRecoveryResult(
  candidate: HistoryGraph,
  targetEventId: string,
  targetStateId: string,
  trimStatus: "trimmed" | "unknown",
): HistoryAncestorRecoveryResult {
  const parsed = parseHistoryGraph(candidate);
  if (!parsed.ok) {
    return failure(
      "history.recovery.invalid-result",
      "The recovered History failed core validation",
      "$.history",
      parsed.diagnostics,
    );
  }
  const current = parsed.value.states.find(
    (state) => state.stateId === parsed.value.currentStateId,
  );
  if (!isAvailableSnapshotState(current)) {
    return failure(
      "history.recovery.invalid-result",
      "The recovered History current state is not an available snapshot",
    );
  }
  return {
    ok: true,
    kind: "history-recovered-ancestor",
    sourceEventId: targetEventId,
    sourceStateId: targetStateId,
    document: current.document,
    history: parsed.value,
    name: current.document.name,
    dirty: true,
    trimStatus,
    unavailableStateIds: parsed.value.states
      .filter(isUnavailableSnapshotState)
      .map((state) => state.stateId),
    transformStateIds: parsed.value.states.filter(isTransformState).map((state) => state.stateId),
    diagnostics: [],
  };
}

/**
 * Project one recorded ancestor event into an independent editable document
 * and its preceding available ancestry only.
 *
 * The source graph is validated first and returned untouched on every path.
 * The recovered graph is validated with the same canonical v2 contract before
 * success is returned, so the caller receives either a complete usable open
 * request or a named refusal with diagnostics.
 */
export function recoverHistoryAncestor(
  input: HistoryAncestorRecoveryInput,
): HistoryAncestorRecoveryResult {
  const parsedSource = parseHistoryGraph(input.history);
  if (!parsedSource.ok) {
    return failure(
      "history.recovery.invalid-history",
      "Recovery requires a valid History graph",
      "$.history",
      parsedSource.diagnostics,
    );
  }
  const source = parsedSource.value;
  if (!stableIdSchema.safeParse(input.documentId).success) {
    return failure(
      "history.recovery.invalid-identity",
      "The recovered document identity must be a non-empty stable ID",
      "$.documentId",
    );
  }
  const targetEvent = eventById(source, input.request.eventId);
  if (targetEvent === undefined) {
    return failure(
      "history.recovery.unknown-event",
      `History event ${JSON.stringify(input.request.eventId)} does not exist`,
      "$.request.eventId",
    );
  }
  const selection = selectAvailableOutputState(
    source,
    targetEvent,
    input.request.stateId,
    "recovery",
  );
  if (!selection.ok) {
    return failure(selection.failure.code, selection.failure.message, "$.request.eventId");
  }
  const targetState = selection.state;
  const retainedEvents = retainedAncestorEventIds(source, targetEvent.id);
  const retainedStateIdSet = retainedStateIds(source, retainedEvents);
  const retainedStateList = source.states.filter((state) => retainedStateIdSet.has(state.stateId));
  const retainedEventList = source.events.filter((event) => retainedEvents.has(event.id));
  const identityFailure = freshIdentityFailure(source, input.documentId);
  if (identityFailure !== null) return identityFailure;

  const ids = allocateRecoveryIds(
    source,
    retainedEventList,
    retainedStateList,
    targetState.stateId,
    input,
  );
  const name = uniqueHistoryRecoveryName(targetState.document.name, input.existingNames ?? []);
  const candidate: HistoryGraph = {
    schemaVersion: 2,
    documentId: input.documentId,
    states: retainedStateList.map((state) =>
      buildRecoveredState(state, ids, targetState.stateId, input.documentId, name),
    ),
    events: retainedEventList.map((event) =>
      buildRecoveredEvent(event, ids, retainedEvents, input.nextId),
    ),
    branches: buildRecoveredBranches(source, retainedEvents, targetEvent, ids),
    currentBranchId: mappedId(ids.branchIds, targetEvent.branchId, "branch"),
    currentEventId: mappedId(ids.eventIds, targetEvent.id, "event"),
    currentStateId: mappedId(ids.stateIds, targetState.stateId, "state"),
  };
  return buildRecoveryResult(
    candidate,
    targetEvent.id,
    targetState.stateId,
    retainedEventList.some(hasTrimMarker) ? "trimmed" : "unknown",
  );
}

/**
 * Inspect one primer link using the primer recorded in the selected event-time
 * output snapshot, never the live document. Selection errors, unavailable or
 * transform snapshots and missing primers are named refusals instead of
 * guessed data.
 */
export function inspectHistoryPrimer(
  input: HistoryPrimerInspectionInput,
): HistoryPrimerInspectionResult {
  const parsedSource = parseHistoryGraph(input.history);
  if (!parsedSource.ok) {
    return failure(
      "history.primer.invalid-history",
      "Primer inspection requires a valid History graph",
      "$.history",
      parsedSource.diagnostics,
    );
  }
  const source = parsedSource.value;
  const event = eventById(source, input.request.eventId);
  if (event === undefined) {
    return failure(
      "history.primer.unknown-event",
      `History event ${JSON.stringify(input.request.eventId)} does not exist`,
      "$.request.eventId",
    );
  }
  const selection = selectAvailableOutputState(source, event, input.request.stateId, "primer");
  if (!selection.ok) {
    return failure(selection.failure.code, selection.failure.message, "$.request.eventId");
  }
  const primer = selection.state.document.primers.find(
    (candidate) => candidate.id === input.request.primerId,
  );
  if (primer === undefined) {
    return failure(
      "history.primer.not-recorded-at-event",
      `Primer ${JSON.stringify(input.request.primerId)} is not recorded in event ${JSON.stringify(event.id)}`,
      "$.request.primerId",
    );
  }
  return {
    ok: true,
    eventId: event.id,
    primerId: primer.id,
    stateId: selection.state.stateId,
    primer,
    document: selection.state.document,
    eventLabel: event.operation.label,
  };
}
