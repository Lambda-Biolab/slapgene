/**
 * Pure in-memory retention and trimming for History schema v2.
 *
 * These helpers never mutate their input, never read or write persistence and
 * never reinterpret v2 identity or state availability. Every successful result
 * is validated against the canonical v2 graph contract before it is returned.
 *
 * Retained events that lose every parent become canonical root boundaries:
 * they carry root execution, no input occurrences and an available snapshot
 * output. If a retained transform would lose its base path, or a parentless
 * boundary has no available snapshot, the helper refuses instead of inventing
 * inputs, bases or snapshots.
 *
 * Opaque History data (`legacyBlocks`, an unavailable operation execution, or
 * an unknown input contribution) has no machine-readable dependency edges in
 * the v2 contract. Removing any event while an opaque payload survives could
 * break an unmodelled dependency, so that combination is refused instead of
 * guessing. Opaque payloads on removed events are discarded with those events;
 * opaque payloads on retained events are preserved byte-for-byte when no event
 * is removed.
 *
 * Display hiding/showing is separate session state and is not part of this
 * module; neither helper removes an event because it is hidden in a pane.
 */
import {
  parseHistoryGraph,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
} from "./history.js";
import { withoutActiveDocumentMetadata } from "./history-runtime.js";
import { diagnostic, type Diagnostic } from "./validation.js";

type HistoryBranch = HistoryGraph["branches"][number];

export interface HistoryRetentionSuccess {
  readonly ok: true;
  readonly graph: HistoryGraph;
  readonly removedEventIds: readonly string[];
  readonly removedStateIds: readonly string[];
  readonly removedBranchIds: readonly string[];
  readonly diagnostics: readonly Diagnostic[];
}

export interface HistoryRetentionFailure {
  readonly ok: false;
  readonly diagnostics: readonly Diagnostic[];
}

export type HistoryRetentionResult = HistoryRetentionSuccess | HistoryRetentionFailure;

interface RetentionIndex {
  readonly eventsById: ReadonlyMap<string, HistoryEvent>;
  readonly statesById: ReadonlyMap<string, HistoryState>;
  readonly producerByStateId: ReadonlyMap<string, string>;
  readonly eventIndexById: ReadonlyMap<string, number>;
}

class DisjointSet {
  private readonly parents = new Map<string, string>();
  private readonly sizes = new Map<string, number>();
  private components = 0;

  add(id: string): void {
    if (this.parents.has(id)) return;
    this.parents.set(id, id);
    this.sizes.set(id, 1);
    this.components += 1;
  }

  private find(id: string): string {
    let root = id;
    let next = this.parents.get(root);
    while (next !== undefined && next !== root) {
      root = next;
      next = this.parents.get(root);
    }
    let current = id;
    while (current !== root) {
      const nextCurrent = this.parents.get(current);
      this.parents.set(current, root);
      if (nextCurrent === undefined) break;
      current = nextCurrent;
    }
    return root;
  }

  union(left: string, right: string): void {
    const leftRoot = this.find(left);
    const rightRoot = this.find(right);
    if (leftRoot === rightRoot) return;
    const leftSize = this.sizes.get(leftRoot) ?? 1;
    const rightSize = this.sizes.get(rightRoot) ?? 1;
    if (leftSize < rightSize) {
      this.parents.set(leftRoot, rightRoot);
      this.sizes.set(rightRoot, leftSize + rightSize);
    } else {
      this.parents.set(rightRoot, leftRoot);
      this.sizes.set(leftRoot, leftSize + rightSize);
    }
    this.components -= 1;
  }

  count(): number {
    return this.components;
  }

  connected(left: string, right: string): boolean {
    return this.find(left) === this.find(right);
  }
}

interface RetainedEventBundle {
  readonly events: readonly HistoryEvent[];
  readonly byId: ReadonlyMap<string, HistoryEvent>;
}

interface RetainedBranchBundle {
  readonly branches: readonly HistoryBranch[];
  readonly removedBranchIds: readonly string[];
}

function indexRetentionGraph(graph: HistoryGraph): RetentionIndex {
  const eventsById = new Map<string, HistoryEvent>();
  const eventIndexById = new Map<string, number>();
  const producerByStateId = new Map<string, string>();
  graph.events.forEach((event, index) => {
    eventsById.set(event.id, event);
    eventIndexById.set(event.id, index);
    event.outputStateIds.forEach((stateId) => producerByStateId.set(stateId, event.id));
  });
  const statesById = new Map<string, HistoryState>();
  graph.states.forEach((state) => statesById.set(state.stateId, state));
  return { eventsById, statesById, producerByStateId, eventIndexById };
}

function ancestorClosure(index: RetentionIndex, startIds: Iterable<string>): Set<string> {
  const found = new Set<string>();
  const stack: string[] = [];
  for (const id of startIds) {
    if (index.eventsById.has(id)) stack.push(id);
  }
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || found.has(id)) continue;
    found.add(id);
    const event = index.eventsById.get(id);
    event?.parents.forEach((parentId) => {
      if (!found.has(parentId) && index.eventsById.has(parentId)) stack.push(parentId);
    });
  }
  return found;
}

function eventHasTransformOutput(event: HistoryEvent, index: RetentionIndex): boolean {
  return event.outputStateIds.some(
    (stateId) => index.statesById.get(stateId)?.kind === "transform",
  );
}

function eventHasOpaqueData(event: HistoryEvent): boolean {
  if (event.legacyBlocks.length > 0) return true;
  if (event.operation.execution.kind === "unavailable") return true;
  return event.inputs.some((input) => input.contribution?.kind === "unknown");
}

function horizonEventIds(
  graph: HistoryGraph,
  index: RetentionIndex,
  ancestorLevels: number,
): Set<string> {
  const distances = new Map<string, number>();
  const queue: string[] = [];
  const enqueue = (eventId: string, distance: number): void => {
    if (!index.eventsById.has(eventId) || distances.has(eventId)) return;
    distances.set(eventId, distance);
    queue.push(eventId);
  };
  enqueue(graph.currentEventId, 0);
  graph.branches.forEach((branch) => enqueue(branch.headEventId, 0));
  let cursor = 0;
  while (cursor < queue.length) {
    const eventId = queue[cursor];
    cursor += 1;
    if (eventId === undefined) continue;
    const distance = distances.get(eventId) ?? 0;
    if (distance >= ancestorLevels) continue;
    index.eventsById.get(eventId)?.parents.forEach((parentId) => enqueue(parentId, distance + 1));
  }
  return new Set(distances.keys());
}

function reconstructParentPath(
  ancestorId: string,
  cameFrom: ReadonlyMap<string, string>,
): readonly string[] {
  const path: string[] = [];
  let current: string | undefined = ancestorId;
  while (current !== undefined) {
    path.push(current);
    current = cameFrom.get(current);
  }
  return path;
}

function extendParentPath(
  parentId: string,
  eventId: string,
  ancestorId: string,
  visited: Set<string>,
  cameFrom: Map<string, string>,
  stack: string[],
): readonly string[] | null {
  if (visited.has(parentId)) return null;
  visited.add(parentId);
  cameFrom.set(parentId, eventId);
  if (parentId !== ancestorId) {
    stack.push(parentId);
    return null;
  }
  return reconstructParentPath(parentId, cameFrom);
}

function findParentPath(
  index: RetentionIndex,
  descendantId: string,
  ancestorId: string,
): readonly string[] | null {
  if (descendantId === ancestorId) return [descendantId];
  const cameFrom = new Map<string, string>();
  const visited = new Set<string>([descendantId]);
  const stack = [descendantId];
  while (stack.length > 0) {
    const eventId = stack.pop();
    if (eventId === undefined) continue;
    const event = index.eventsById.get(eventId);
    if (event === undefined) continue;
    for (const parentId of event.parents) {
      if (!index.eventsById.has(parentId)) continue;
      const path = extendParentPath(parentId, eventId, ancestorId, visited, cameFrom, stack);
      if (path !== null) return path;
    }
  }
  return null;
}

function transformBaseProducerIds(event: HistoryEvent, index: RetentionIndex): readonly string[] {
  const producers: string[] = [];
  event.outputStateIds.forEach((stateId) => {
    const state = index.statesById.get(stateId);
    if (state?.kind !== "transform") return;
    const producerId = index.producerByStateId.get(state.baseStateId);
    if (producerId !== undefined) producers.push(producerId);
  });
  return producers;
}

function enqueueIfTransformOutput(index: RetentionIndex, pending: string[], eventId: string): void {
  const event = index.eventsById.get(eventId);
  if (event !== undefined && eventHasTransformOutput(event, index)) pending.push(eventId);
}

function retainTransformBasePath(
  index: RetentionIndex,
  retained: Set<string>,
  pending: string[],
  eventId: string,
  baseProducerId: string,
): void {
  const path = findParentPath(index, eventId, baseProducerId);
  if (path === null) return;
  for (const pathEventId of path) {
    if (retained.has(pathEventId)) continue;
    retained.add(pathEventId);
    enqueueIfTransformOutput(index, pending, pathEventId);
  }
}

function addTransformDependencyAncestors(index: RetentionIndex, retained: Set<string>): void {
  const pending: string[] = [];
  retained.forEach((eventId) => enqueueIfTransformOutput(index, pending, eventId));
  const visited = new Set<string>();
  while (pending.length > 0) {
    const eventId = pending.pop();
    if (eventId === undefined || visited.has(eventId)) continue;
    visited.add(eventId);
    const event = index.eventsById.get(eventId);
    if (event === undefined) continue;
    for (const baseProducerId of transformBaseProducerIds(event, index)) {
      retainTransformBasePath(index, retained, pending, eventId, baseProducerId);
    }
  }
}

// v2 requires every retained event to stay connected to the current event, so
// shared ancestors that join retained branch heads must stay even when they
// are beyond the requested per-branch depth. Explore upward from every active
// component at once and retain only the discovery paths that actually join two
// components; unrelated parents of a retained event are not pulled in.
function retainDiscoveryPath(
  retained: Set<string>,
  startId: string,
  discoveredFrom: ReadonlyMap<string, string | null>,
): void {
  let current: string | undefined = startId;
  while (current !== undefined) {
    retained.add(current);
    current = discoveredFrom.get(current) ?? undefined;
  }
}

function initializeActiveComponents(
  active: ReadonlySet<string>,
  index: RetentionIndex,
  dsu: DisjointSet,
): void {
  active.forEach((eventId) => dsu.add(eventId));
  active.forEach((eventId) => {
    index.eventsById.get(eventId)?.parents.forEach((parentId) => {
      if (active.has(parentId)) dsu.union(eventId, parentId);
    });
  });
}

function enqueueActiveSources(
  active: ReadonlySet<string>,
  ownerByEventId: Map<string, string>,
  discoveredFrom: Map<string, string | null>,
): string[] {
  const queue: string[] = [];
  active.forEach((eventId) => {
    ownerByEventId.set(eventId, eventId);
    discoveredFrom.set(eventId, null);
    queue.push(eventId);
  });
  return queue;
}

function visitConnectParent(
  index: RetentionIndex,
  retained: Set<string>,
  dsu: DisjointSet,
  parentId: string,
  eventId: string,
  owner: string,
  ownerByEventId: Map<string, string>,
  discoveredFrom: Map<string, string | null>,
  queue: string[],
): void {
  if (!index.eventsById.has(parentId)) return;
  const existingOwner = ownerByEventId.get(parentId);
  if (existingOwner === undefined) {
    ownerByEventId.set(parentId, owner);
    discoveredFrom.set(parentId, eventId);
    queue.push(parentId);
    return;
  }
  if (dsu.connected(existingOwner, owner)) return;
  retainDiscoveryPath(retained, parentId, discoveredFrom);
  retainDiscoveryPath(retained, eventId, discoveredFrom);
  dsu.union(existingOwner, owner);
}

function connectRetainedEvents(index: RetentionIndex, retained: Set<string>): void {
  const active = new Set<string>(retained);
  const dsu = new DisjointSet();
  initializeActiveComponents(active, index, dsu);
  if (dsu.count() <= 1) return;
  const ownerByEventId = new Map<string, string>();
  const discoveredFrom = new Map<string, string | null>();
  const queue = enqueueActiveSources(active, ownerByEventId, discoveredFrom);
  let cursor = 0;
  while (cursor < queue.length && dsu.count() > 1) {
    const eventId = queue[cursor];
    cursor += 1;
    if (eventId === undefined) continue;
    const owner = ownerByEventId.get(eventId);
    const event = index.eventsById.get(eventId);
    if (owner === undefined || event === undefined) continue;
    for (const parentId of event.parents) {
      visitConnectParent(
        index,
        retained,
        dsu,
        parentId,
        eventId,
        owner,
        ownerByEventId,
        discoveredFrom,
        queue,
      );
      if (dsu.count() <= 1) break;
    }
  }
}

function appendOpaqueConflictDiagnostics(
  graph: HistoryGraph,
  index: RetentionIndex,
  retained: ReadonlySet<string>,
  removedEventIds: readonly string[],
  issues: Diagnostic[],
): void {
  if (removedEventIds.length === 0) return;
  graph.events.forEach((event) => {
    if (!retained.has(event.id) || !eventHasOpaqueData(event)) return;
    issues.push(
      diagnostic(
        "history-retention.opaque-dependency-conflict",
        `$.events[${String(index.eventIndexById.get(event.id) ?? 0)}]`,
        `Retained event ${JSON.stringify(event.id)} carries opaque History data and cannot be proven independent of removed events`,
      ),
    );
  });
}

function isStrictEventAncestor(
  ancestorId: string,
  descendantId: string,
  eventsById: ReadonlyMap<string, HistoryEvent>,
): boolean {
  if (ancestorId === descendantId) return false;
  const visited = new Set<string>([descendantId]);
  const stack: string[] = [];
  eventsById.get(descendantId)?.parents.forEach((parentId) => stack.push(parentId));
  while (stack.length > 0) {
    const eventId = stack.pop();
    if (eventId === undefined) break;
    if (eventId === ancestorId) return true;
    if (visited.has(eventId)) continue;
    visited.add(eventId);
    eventsById.get(eventId)?.parents.forEach((parentId) => stack.push(parentId));
  }
  return false;
}

function appendTransformConflictDiagnostics(
  graph: HistoryGraph,
  index: RetentionIndex,
  retained: ReadonlySet<string>,
  candidateEventsById: ReadonlyMap<string, HistoryEvent>,
  issues: Diagnostic[],
): void {
  graph.states.forEach((state, stateIndex) => {
    if (state.kind !== "transform") return;
    const stateProducer = index.producerByStateId.get(state.stateId);
    if (stateProducer === undefined || !retained.has(stateProducer)) return;
    const baseProducer = index.producerByStateId.get(state.baseStateId);
    const baseRetained = baseProducer !== undefined && retained.has(baseProducer);
    if (
      !baseRetained ||
      baseProducer === undefined ||
      !isStrictEventAncestor(baseProducer, stateProducer, candidateEventsById)
    ) {
      issues.push(
        diagnostic(
          "history-retention.transform-dependency-conflict",
          `$.states[${String(stateIndex)}].baseStateId`,
          `Retained transform state ${JSON.stringify(state.stateId)} needs base state ${JSON.stringify(state.baseStateId)} from a retained ancestor event`,
        ),
      );
    }
  });
}

function retainedCandidateEvents(
  graph: HistoryGraph,
  index: RetentionIndex,
  retained: ReadonlySet<string>,
): RetainedEventBundle {
  const events: HistoryEvent[] = [];
  const byId = new Map<string, HistoryEvent>();
  graph.events.forEach((event) => {
    if (!retained.has(event.id)) return;
    const inputs = event.inputs.filter((occurrence) => {
      const producerId = index.producerByStateId.get(occurrence.stateId);
      return producerId !== undefined && retained.has(producerId);
    });
    const filtered: HistoryEvent = {
      ...event,
      parents: event.parents.filter((parentId) => retained.has(parentId)),
      children: event.children.filter((childId) => retained.has(childId)),
      inputs,
    };
    events.push(filtered);
    byId.set(filtered.id, filtered);
  });
  return { events, byId };
}

function producedStateIds(events: readonly HistoryEvent[]): Set<string> {
  const produced = new Set<string>();
  events.forEach((event) =>
    event.outputStateIds.forEach((stateId) => {
      produced.add(stateId);
    }),
  );
  return produced;
}

function candidateGraph(
  graph: HistoryGraph,
  events: readonly HistoryEvent[],
  states: readonly HistoryState[],
  branches: readonly HistoryBranch[],
): HistoryGraph {
  return {
    schemaVersion: 2,
    documentId: graph.documentId,
    states,
    events,
    branches,
    currentBranchId: graph.currentBranchId,
    currentEventId: graph.currentEventId,
    currentStateId: graph.currentStateId,
  };
}

function normalizeRootBoundaryEvents(
  index: RetentionIndex,
  states: readonly HistoryState[],
  events: readonly HistoryEvent[],
): { readonly ok: true; readonly events: readonly HistoryEvent[] } | HistoryRetentionFailure {
  const statesById = new Map(states.map((state) => [state.stateId, state]));
  const issues: Diagnostic[] = [];
  const normalized = events.map((event) => {
    if (event.parents.length > 0) return event;
    if (event.operation.execution.kind === "root") return event;
    const availableSnapshotOutputs = event.outputStateIds.every((stateId) => {
      const state = statesById.get(stateId);
      return state?.kind === "snapshot" && state.availability === "available";
    });
    if (!availableSnapshotOutputs) {
      issues.push(
        diagnostic(
          "history-retention.boundary-snapshot-unavailable",
          `$.events[${String(index.eventIndexById.get(event.id) ?? 0)}]`,
          `Retained parentless event ${JSON.stringify(event.id)} must expose an available snapshot output to become a root boundary`,
        ),
      );
      return event;
    }
    return {
      ...event,
      operation: {
        ...event.operation,
        execution: { kind: "root" as const },
      },
      inputs: [],
    };
  });
  if (issues.length > 0) return { ok: false, diagnostics: issues };
  return { ok: true, events: normalized };
}

function withoutHistoricalActiveMetadata(graph: HistoryGraph): HistoryGraph {
  let changed = false;
  const states = graph.states.map((state) => {
    if (
      state.kind !== "snapshot" ||
      state.availability !== "available" ||
      state.stateId === graph.currentStateId
    ) {
      return state;
    }
    const document = withoutActiveDocumentMetadata(state.document);
    if (document === state.document) return state;
    changed = true;
    return { ...state, document };
  });
  return changed ? { ...graph, states } : graph;
}

function finalizeRetentionCandidate(
  candidate: HistoryGraph,
  removedEventIds: readonly string[],
  removedStateIds: readonly string[],
  removedBranchIds: readonly string[],
): HistoryRetentionResult {
  const parsed = parseHistoryGraph(withoutHistoricalActiveMetadata(candidate));
  if (!parsed.ok) return { ok: false, diagnostics: parsed.diagnostics };
  return {
    ok: true,
    graph: parsed.value,
    removedEventIds,
    removedStateIds,
    removedBranchIds,
    diagnostics: [],
  };
}

function invalidDepthFailure(): HistoryRetentionFailure {
  return {
    ok: false,
    diagnostics: [
      diagnostic(
        "history-retention.invalid-depth",
        "$.ancestorLevels",
        "Ancestor levels must be a non-negative safe integer",
      ),
    ],
  };
}

function unknownEventFailure(eventId: string): HistoryRetentionFailure {
  return {
    ok: false,
    diagnostics: [
      diagnostic(
        "history-retention.unknown-event",
        "$.eventId",
        `History event ${JSON.stringify(eventId)} does not exist`,
      ),
    ],
  };
}

function currentEventRemovalFailure(): HistoryRetentionFailure {
  return {
    ok: false,
    diagnostics: [
      diagnostic(
        "history-retention.current-state-removal",
        "$.currentEventId",
        "Erasing this event would remove the current event or a current-state dependency; current molecular state must be preserved",
      ),
    ],
  };
}

function retainedAfterErase(
  graph: HistoryGraph,
  index: RetentionIndex,
  closure: ReadonlySet<string>,
  selectedEventId: string,
): Set<string> {
  const retained = new Set<string>();
  const stack: string[] = [];
  graph.events.forEach((event) => {
    if (!closure.has(event.id)) stack.push(event.id);
  });
  while (stack.length > 0) {
    const eventId = stack.pop();
    if (eventId === undefined || retained.has(eventId)) continue;
    retained.add(eventId);
    index.eventsById.get(eventId)?.parents.forEach((parentId) => {
      if (parentId === selectedEventId || !index.eventsById.has(parentId)) return;
      if (!retained.has(parentId)) stack.push(parentId);
    });
  }
  return retained;
}

function retainedBranchesForErase(
  graph: HistoryGraph,
  retained: ReadonlySet<string>,
  issues: Diagnostic[],
): RetainedBranchBundle {
  const usedBranchIds = new Set<string>();
  graph.events.forEach((event) => {
    if (retained.has(event.id)) usedBranchIds.add(event.branchId);
  });
  const branches: HistoryBranch[] = [];
  const removedBranchIds: string[] = [];
  graph.branches.forEach((branch, branchIndex) => {
    if (retained.has(branch.headEventId)) {
      branches.push(branch);
      return;
    }
    if (usedBranchIds.has(branch.id)) {
      issues.push(
        diagnostic(
          "history-retention.branch-head-removal-unsupported",
          `$.branches[${String(branchIndex)}].headEventId`,
          `Erasing this event would remove branch head ${JSON.stringify(branch.headEventId)} while retained events still belong to branch ${JSON.stringify(branch.id)}`,
        ),
      );
      return;
    }
    removedBranchIds.push(branch.id);
  });
  return { branches, removedBranchIds };
}

/**
 * Retain the current event, every branch head and up to `ancestorLevels`
 * ancestor generations behind them. Level 0 keeps the heads, level 1 keeps
 * their direct parents and so on. A retained transform output also keeps the
 * producer of its base state and a parent path to that producer because v2
 * requires every transform base to resolve to an available state produced by a
 * strict event ancestor.
 */
export function trimHistoryGraphByDepth(
  graph: HistoryGraph,
  ancestorLevels: number,
): HistoryRetentionResult {
  const parsedInput = parseHistoryGraph(graph);
  if (!parsedInput.ok) return { ok: false, diagnostics: parsedInput.diagnostics };
  if (!Number.isSafeInteger(ancestorLevels) || ancestorLevels < 0) {
    return invalidDepthFailure();
  }
  const source = parsedInput.value;
  const index = indexRetentionGraph(source);
  const retained = horizonEventIds(source, index, ancestorLevels);
  connectRetainedEvents(index, retained);
  addTransformDependencyAncestors(index, retained);
  const removedEventIds = source.events
    .filter((event) => !retained.has(event.id))
    .map((event) => event.id);
  const issues: Diagnostic[] = [];
  appendOpaqueConflictDiagnostics(source, index, retained, removedEventIds, issues);
  if (issues.length > 0) return { ok: false, diagnostics: issues };
  const eventBundle = retainedCandidateEvents(source, index, retained);
  const producedStates = producedStateIds(eventBundle.events);
  const states = source.states.filter((state) => producedStates.has(state.stateId));
  appendTransformConflictDiagnostics(source, index, retained, eventBundle.byId, issues);
  if (issues.length > 0) return { ok: false, diagnostics: issues };
  const normalized = normalizeRootBoundaryEvents(index, states, eventBundle.events);
  if (!normalized.ok) return normalized;
  const candidate = candidateGraph(source, normalized.events, states, source.branches);
  const removedStateIds = source.states
    .filter((state) => !producedStates.has(state.stateId))
    .map((state) => state.stateId);
  return finalizeRetentionCandidate(candidate, removedEventIds, removedStateIds, []);
}

/**
 * Erase a selected event and its exclusive ancestors while preserving the
 * current event/state and every branch head that remains reachable. Ancestors
 * shared with surviving history stay retained. Descendants of the selected
 * event remain as re-rooted boundary events and lose inputs from removed events.
 */
export function eraseHistoryGraphEventAndAncestors(
  graph: HistoryGraph,
  eventId: string,
): HistoryRetentionResult {
  const parsedInput = parseHistoryGraph(graph);
  if (!parsedInput.ok) return { ok: false, diagnostics: parsedInput.diagnostics };
  const source = parsedInput.value;
  const index = indexRetentionGraph(source);
  if (!index.eventsById.has(eventId)) return unknownEventFailure(eventId);
  const closure = ancestorClosure(index, [eventId]);
  if (closure.has(source.currentEventId)) return currentEventRemovalFailure();
  const retained = retainedAfterErase(source, index, closure, eventId);
  const removedEventIds = source.events
    .filter((event) => !retained.has(event.id))
    .map((event) => event.id);
  const issues: Diagnostic[] = [];
  appendOpaqueConflictDiagnostics(source, index, retained, removedEventIds, issues);
  const branchBundle = retainedBranchesForErase(source, retained, issues);
  if (issues.length > 0) return { ok: false, diagnostics: issues };
  const eventBundle = retainedCandidateEvents(source, index, retained);
  const producedStates = producedStateIds(eventBundle.events);
  const states = source.states.filter((state) => producedStates.has(state.stateId));
  appendTransformConflictDiagnostics(source, index, retained, eventBundle.byId, issues);
  if (issues.length > 0) return { ok: false, diagnostics: issues };
  const normalized = normalizeRootBoundaryEvents(index, states, eventBundle.events);
  if (!normalized.ok) return normalized;
  const candidate = candidateGraph(source, normalized.events, states, branchBundle.branches);
  const removedStateIds = source.states
    .filter((state) => !producedStates.has(state.stateId))
    .map((state) => state.stateId);
  return finalizeRetentionCandidate(
    candidate,
    removedEventIds,
    removedStateIds,
    branchBundle.removedBranchIds,
  );
}
