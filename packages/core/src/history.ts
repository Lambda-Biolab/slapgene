/**
 * History DAG contract.
 *
 * Schema version 2 is the sole internal and persisted model. It keeps four
 * identity layers distinct: the active document, each immutable historical
 * state/source, the operation that produced it, and each ordered input
 * occurrence. Snapshot availability is explicit, and unavailable snapshots
 * carry no fabricated document or sequence. Unknown historical operation labels
 * and parameters stay non-executable metadata, while the root is its own
 * non-executable kind with an available snapshot and no inputs. Stable IDs are
 * opaque: callers supply runtime identities first and future codecs may map
 * them to file-local IDs separately; nothing here derives identity from names,
 * filenames, residues, array position or wire details.
 */
import * as z from "zod";

import { mutationOperationIssues, mutationOperationSchema } from "./command.js";
import { documentIssues, moleculeDocumentSchema } from "./document.js";
import { checkJsonResourceBounds, jsonObjectSchema } from "./json.js";
import { spanIssues, spanSchema, spanWithinIssues, type Span } from "./span.js";
import {
  displayTextSchema,
  nonEmptyTextSchema,
  revisionSchema,
  stableIdSchema,
  timestampSchema,
} from "./scalars.js";
import {
  appendDiagnostic,
  diagnostic,
  diagnosticSchema,
  fromZodError,
  hasError,
  parseJsonText,
  rebaseDiagnostics,
  type Diagnostic,
  type ValidationResult,
} from "./validation.js";

const HISTORY_SCHEMA_VERSION = 2 as const;

const legacyHistoryBlockSchema = z
  .strictObject({
    blockType: nonEmptyTextSchema,
    payload: jsonObjectSchema,
    diagnostic: diagnosticSchema,
  })
  .readonly();

const historyInputContributionSchema = z
  .discriminatedUnion("kind", [
    z
      .strictObject({
        kind: z.literal("recorded"),
        outputStateId: stableIdSchema,
        orientation: z.enum(["forward", "reverse"]),
        inputSpans: z.array(spanSchema).max(10_000).readonly(),
        outputSpans: z.array(spanSchema).max(10_000).readonly(),
      })
      .readonly(),
    z
      .strictObject({
        kind: z.literal("unavailable"),
        reason: nonEmptyTextSchema.nullable(),
      })
      .readonly(),
    z
      .strictObject({
        kind: z.literal("unknown"),
        raw: jsonObjectSchema,
      })
      .readonly(),
  ])
  .nullable();

const historyInputOccurrenceSchema = z
  .strictObject({
    occurrenceId: stableIdSchema,
    stateId: stableIdSchema,
    sourceId: stableIdSchema,
    revision: revisionSchema,
    role: nonEmptyTextSchema.nullable(),
    contribution: historyInputContributionSchema,
  })
  .readonly();

const historyOperationExecutionSchema = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("root"),
    })
    .readonly(),
  z
    .strictObject({
      kind: z.literal("mutation"),
      operation: mutationOperationSchema,
    })
    .readonly(),
  z
    .strictObject({
      kind: z.literal("unavailable"),
      reason: nonEmptyTextSchema.nullable(),
    })
    .readonly(),
]);

const historyOperationSchema = z
  .strictObject({
    operationId: stableIdSchema,
    label: nonEmptyTextSchema,
    parameters: jsonObjectSchema,
    execution: historyOperationExecutionSchema,
  })
  .readonly();

const availableSnapshotStateSchema = z
  .strictObject({
    kind: z.literal("snapshot"),
    availability: z.literal("available"),
    stateId: stableIdSchema,
    sourceId: stableIdSchema,
    documentId: stableIdSchema,
    revision: revisionSchema,
    document: moleculeDocumentSchema,
  })
  .readonly();

const unavailableSnapshotStateSchema = z
  .strictObject({
    kind: z.literal("snapshot"),
    availability: z.literal("unavailable"),
    stateId: stableIdSchema,
    sourceId: stableIdSchema,
    documentId: stableIdSchema,
    revision: revisionSchema,
    reason: nonEmptyTextSchema.nullable(),
  })
  .readonly();

const snapshotStateSchema = z.discriminatedUnion("availability", [
  availableSnapshotStateSchema,
  unavailableSnapshotStateSchema,
]);

const transformStateSchema = z
  .strictObject({
    kind: z.literal("transform"),
    stateId: stableIdSchema,
    sourceId: stableIdSchema,
    documentId: stableIdSchema,
    revision: revisionSchema,
    baseStateId: stableIdSchema,
    baseRevision: revisionSchema,
    operation: mutationOperationSchema,
  })
  .readonly();

const historyStateSchema = z.union([snapshotStateSchema, transformStateSchema]);
export type HistoryState = z.infer<typeof historyStateSchema>;

const historyEventSchema = z
  .strictObject({
    id: stableIdSchema,
    branchId: stableIdSchema,
    parents: z.array(stableIdSchema).max(1_000).readonly(),
    children: z.array(stableIdSchema).max(10_000).readonly(),
    operation: historyOperationSchema,
    author: displayTextSchema.nullable(),
    timestamp: timestampSchema.nullable(),
    revision: revisionSchema,
    inputs: z.array(historyInputOccurrenceSchema).max(1_000).readonly(),
    outputStateIds: z.array(stableIdSchema).min(1).max(1_000).readonly(),
    legacyBlocks: z.array(legacyHistoryBlockSchema).max(10_000).readonly(),
  })
  .readonly();
export type HistoryEvent = z.infer<typeof historyEventSchema>;

const historyBranchSchema = z
  .strictObject({
    id: stableIdSchema,
    name: nonEmptyTextSchema,
    headEventId: stableIdSchema,
    createdAt: timestampSchema.nullable(),
  })
  .readonly();
type HistoryBranch = z.infer<typeof historyBranchSchema>;

const HISTORY_MAX_STATES = 100_000;

export const historyGraphSchema = z
  .strictObject({
    schemaVersion: z.literal(HISTORY_SCHEMA_VERSION),
    documentId: stableIdSchema,
    states: z.array(historyStateSchema).min(1).max(HISTORY_MAX_STATES).readonly(),
    events: z.array(historyEventSchema).min(1).max(10_000).readonly(),
    branches: z.array(historyBranchSchema).min(1).max(1_000).readonly(),
    currentBranchId: stableIdSchema,
    currentEventId: stableIdSchema,
    currentStateId: stableIdSchema,
  })
  .readonly();
export type HistoryGraph = z.infer<typeof historyGraphSchema>;

interface LinkedHistoryEvent {
  readonly id: string;
  readonly branchId: string;
  readonly parents: readonly string[];
  readonly children: readonly string[];
}

interface HistoryBranchLink {
  readonly id: string;
  readonly headEventId: string;
}

interface HistorySelectionGraph {
  readonly currentBranchId: string;
  readonly currentEventId: string;
  readonly branches: readonly HistoryBranchLink[];
}

function appendEventRelationIssues(
  event: LinkedHistoryEvent,
  path: string,
  issues: Diagnostic[],
): void {
  if (event.parents.includes(event.id)) {
    appendDiagnostic(
      issues,
      "history.self-parent",
      `${path}.parents`,
      "An event cannot be its own parent",
    );
  }
  if (event.children.includes(event.id)) {
    appendDiagnostic(
      issues,
      "history.self-child",
      `${path}.children`,
      "An event cannot be its own child",
    );
  }
  const parentIds = new Set<string>();
  event.parents.forEach((parentId, index) => {
    if (parentIds.has(parentId)) {
      appendDiagnostic(
        issues,
        "history.duplicate-parent",
        `${path}.parents[${String(index)}]`,
        `Duplicate parent ${JSON.stringify(parentId)}`,
      );
    }
    parentIds.add(parentId);
  });
  const childIds = new Set<string>();
  event.children.forEach((childId, index) => {
    if (childIds.has(childId)) {
      appendDiagnostic(
        issues,
        "history.duplicate-child",
        `${path}.children[${String(index)}]`,
        `Duplicate child ${JSON.stringify(childId)}`,
      );
    }
    childIds.add(childId);
  });
}

function historyStateIssues(state: HistoryState, path: string): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (state.kind === "snapshot") {
    if (state.availability === "available") {
      issues.push(...rebaseDiagnostics(documentIssues(state.document), `${path}.document`));
      if (state.document.documentId !== state.documentId) {
        appendDiagnostic(
          issues,
          "history.state-document-mismatch",
          `${path}.documentId`,
          `Snapshot document ID must equal state documentId ${JSON.stringify(state.documentId)}`,
        );
      }
      if (state.document.revision !== state.revision) {
        appendDiagnostic(
          issues,
          "history.state-revision-mismatch",
          `${path}.revision`,
          `Snapshot document revision must equal state revision ${String(state.revision)}`,
        );
      }
    }
    return issues;
  }
  if (state.revision !== state.baseRevision + 1) {
    appendDiagnostic(
      issues,
      "history.transform-revision-step",
      `${path}.revision`,
      "A transform advances the biological revision by exactly one",
    );
  }
  issues.push(...rebaseDiagnostics(mutationOperationIssues(state.operation), `${path}.operation`));
  return issues;
}

function isUnavailableSnapshotState(state: HistoryState | undefined): boolean {
  return state !== undefined && state.kind === "snapshot" && state.availability === "unavailable";
}

function eventHasOnlyUnavailableSnapshotOutputs(
  event: HistoryEvent,
  statesIndex: StateIndex,
): boolean {
  return event.outputStateIds.every((stateId) =>
    isUnavailableSnapshotState(statesIndex.statesById.get(stateId)),
  );
}

function appendEventExecutionIssues(
  event: HistoryEvent,
  path: string,
  statesIndex: StateIndex,
  issues: Diagnostic[],
): void {
  if (event.operation.execution.kind === "root") {
    if (event.parents.length > 0) {
      appendDiagnostic(
        issues,
        "history.root-parented",
        `${path}.parents`,
        "A root event cannot have parents",
      );
    }
    if (event.inputs.length > 0) {
      appendDiagnostic(
        issues,
        "history.root-inputs",
        `${path}.inputs`,
        "A root event cannot have inputs",
      );
    }
    return;
  }
  if (event.parents.length === 0) {
    if (
      event.operation.execution.kind === "unavailable" &&
      eventHasOnlyUnavailableSnapshotOutputs(event, statesIndex)
    ) {
      return;
    }
    appendDiagnostic(
      issues,
      "history.root-execution",
      `${path}.operation.execution`,
      "An event without parents must use root execution",
    );
  }
}

function eventPath(eventIndexById: ReadonlyMap<string, number>, eventId: string): string {
  return `$.events[${String(eventIndexById.get(eventId) ?? 0)}]`;
}

interface StateIndex {
  readonly statesById: Map<string, HistoryState>;
  readonly stateIndexById: Map<string, number>;
}

interface TransformRecord {
  readonly path: string;
  readonly state: Extract<HistoryState, { kind: "transform" }>;
}

interface EventIndexes {
  readonly eventsById: Map<string, HistoryEvent>;
  readonly eventIndexById: Map<string, number>;
  readonly branchesById: Map<string, HistoryBranch>;
}

function indexBranches<T extends HistoryBranchLink>(
  branches: readonly T[],
  issues: Diagnostic[],
): Map<string, T> {
  const branchesById = new Map<string, T>();
  branches.forEach((branch, index) => {
    const path = `$.branches[${String(index)}]`;
    if (branchesById.has(branch.id)) {
      appendDiagnostic(
        issues,
        "history.duplicate-branch-id",
        `${path}.id`,
        `Duplicate history branch ID ${JSON.stringify(branch.id)}`,
      );
    }
    branchesById.set(branch.id, branch);
  });
  return branchesById;
}

function appendSourceDocumentIssues(
  state: HistoryState,
  path: string,
  sourceDocuments: Map<string, string>,
  issues: Diagnostic[],
): void {
  const documentId = sourceDocuments.get(state.sourceId);
  if (documentId === undefined) {
    sourceDocuments.set(state.sourceId, state.documentId);
    return;
  }
  if (documentId !== state.documentId) {
    appendDiagnostic(
      issues,
      "history.source-document-conflict",
      `${path}.sourceId`,
      `Source ${JSON.stringify(state.sourceId)} already belongs to document ${JSON.stringify(documentId)}`,
    );
  }
}

function indexStates(graph: HistoryGraph, issues: Diagnostic[]): StateIndex {
  const statesById = new Map<string, HistoryState>();
  const stateIndexById = new Map<string, number>();
  const sourceDocuments = new Map<string, string>();
  graph.states.forEach((state, index) => {
    const path = `$.states[${String(index)}]`;
    if (statesById.has(state.stateId)) {
      appendDiagnostic(
        issues,
        "history.duplicate-state-id",
        `${path}.stateId`,
        `Duplicate history state ID ${JSON.stringify(state.stateId)}`,
      );
    } else {
      statesById.set(state.stateId, state);
      stateIndexById.set(state.stateId, index);
    }
    appendSourceDocumentIssues(state, path, sourceDocuments, issues);
    issues.push(...historyStateIssues(state, path));
  });
  return { statesById, stateIndexById };
}

function appendTransformBaseIssues(
  states: readonly HistoryState[],
  index: StateIndex,
  issues: Diagnostic[],
): readonly TransformRecord[] {
  const transforms: TransformRecord[] = [];
  states.forEach((state, stateIndex) => {
    if (state.kind !== "transform") return;
    const path = `$.states[${String(stateIndex)}]`;
    transforms.push({ path, state });
    const base = index.statesById.get(state.baseStateId);
    if (base === undefined) {
      appendDiagnostic(
        issues,
        "history.unknown-state",
        `${path}.baseStateId`,
        `Unknown base state ${JSON.stringify(state.baseStateId)}`,
      );
      return;
    }
    if (base.documentId !== state.documentId) {
      appendDiagnostic(
        issues,
        "history.transform-base-document-mismatch",
        `${path}.baseStateId`,
        `Transform base state must belong to document ${JSON.stringify(state.documentId)}`,
      );
    }
    if (base.revision !== state.baseRevision) {
      appendDiagnostic(
        issues,
        "history.transform-base-revision-mismatch",
        `${path}.baseRevision`,
        `Transform base revision must equal base state revision ${String(base.revision)}`,
      );
    }
  });
  return transforms;
}

function appendStateCycleIssue(stateId: string, index: StateIndex, issues: Diagnostic[]): void {
  const stateIndex = index.stateIndexById.get(stateId) ?? 0;
  appendDiagnostic(
    issues,
    "history.state-cycle",
    `$.states[${String(stateIndex)}].baseStateId`,
    `Cycle detected through history state ${JSON.stringify(stateId)}`,
  );
}

function transformBaseId(
  stateId: string,
  index: StateIndex,
  transformIds: ReadonlySet<string>,
): string | undefined {
  const state = index.statesById.get(stateId);
  if (state === undefined || state.kind !== "transform") return undefined;
  return transformIds.has(state.baseStateId) ? state.baseStateId : undefined;
}

function appendStateCycleIssues(
  transforms: readonly TransformRecord[],
  index: StateIndex,
  issues: Diagnostic[],
): void {
  const color = new Map<string, 1 | 2>();
  const transformIds = new Set(transforms.map((record) => record.state.stateId));
  for (const transform of transforms) {
    if (color.get(transform.state.stateId) === 2) continue;
    const trail: string[] = [];
    let currentId: string | undefined = transform.state.stateId;
    while (currentId !== undefined) {
      const colour = color.get(currentId);
      if (colour === 1) {
        appendStateCycleIssue(currentId, index, issues);
        break;
      }
      if (colour === 2 || !transformIds.has(currentId)) break;
      color.set(currentId, 1);
      trail.push(currentId);
      currentId = transformBaseId(currentId, index, transformIds);
    }
    for (const id of trail) color.set(id, 2);
  }
}

function appendTransformAvailabilityIssues(
  states: readonly HistoryState[],
  transforms: readonly TransformRecord[],
  index: StateIndex,
  issues: Diagnostic[],
): void {
  const availableStateIds = new Set<string>();
  const queue: string[] = [];
  const markAvailable = (stateId: string): void => {
    if (!availableStateIds.has(stateId)) {
      availableStateIds.add(stateId);
      queue.push(stateId);
    }
  };
  states.forEach((state) => {
    if (state.kind === "snapshot" && state.availability === "available") {
      markAvailable(state.stateId);
    }
  });
  const pendingByBase = new Map<string, TransformRecord[]>();
  transforms.forEach((transform) => {
    const dependents = pendingByBase.get(transform.state.baseStateId) ?? [];
    dependents.push(transform);
    pendingByBase.set(transform.state.baseStateId, dependents);
  });
  while (queue.length > 0) {
    const availableId = queue.pop();
    if (availableId === undefined) break;
    const base = index.statesById.get(availableId);
    const dependents = pendingByBase.get(availableId);
    if (base === undefined || dependents === undefined) continue;
    dependents.forEach((transform) => {
      if (
        transform.state.documentId !== base.documentId ||
        transform.state.baseRevision !== base.revision
      ) {
        return;
      }
      markAvailable(transform.state.stateId);
    });
  }
  transforms.forEach((transform) => {
    if (availableStateIds.has(transform.state.stateId)) return;
    if (!index.statesById.has(transform.state.baseStateId)) return;
    appendDiagnostic(
      issues,
      "history.transform-base-unavailable",
      transform.path,
      `Transform base state ${JSON.stringify(transform.state.baseStateId)} does not resolve to an available state`,
    );
  });
}

function appendOperationIssues(
  event: HistoryEvent,
  path: string,
  operationIds: Set<string>,
  issues: Diagnostic[],
): void {
  const operationId = event.operation.operationId;
  if (operationIds.has(operationId)) {
    appendDiagnostic(
      issues,
      "history.duplicate-operation-id",
      `${path}.operation.operationId`,
      `Duplicate operation ID ${JSON.stringify(operationId)}`,
    );
  }
  operationIds.add(operationId);
  if (event.operation.execution.kind === "mutation") {
    issues.push(
      ...rebaseDiagnostics(
        mutationOperationIssues(event.operation.execution.operation),
        `${path}.operation.execution.operation`,
      ),
    );
  }
}

function appendContributionSpanIssues(
  spans: readonly Span[],
  state: HistoryState,
  path: string,
  issues: Diagnostic[],
): void {
  spans.forEach((span, index) => {
    const spanPath = `${path}[${String(index)}]`;
    issues.push(...spanIssues(span, spanPath));
    if (state.kind === "snapshot" && state.availability === "available") {
      issues.push(...spanWithinIssues(span, state.document.residues.length, spanPath));
    }
  });
}

function appendOccurrenceIssues(
  event: HistoryEvent,
  path: string,
  statesIndex: StateIndex,
  occurrenceIds: Set<string>,
  issues: Diagnostic[],
): void {
  event.inputs.forEach((occurrence, index) => {
    const occurrencePath = `${path}.inputs[${String(index)}]`;
    if (occurrenceIds.has(occurrence.occurrenceId)) {
      appendDiagnostic(
        issues,
        "history.duplicate-occurrence-id",
        `${occurrencePath}.occurrenceId`,
        `Duplicate input occurrence ID ${JSON.stringify(occurrence.occurrenceId)}`,
      );
    }
    occurrenceIds.add(occurrence.occurrenceId);
    const state = statesIndex.statesById.get(occurrence.stateId);
    if (state === undefined) {
      appendDiagnostic(
        issues,
        "history.unknown-state",
        `${occurrencePath}.stateId`,
        `Unknown input state ${JSON.stringify(occurrence.stateId)}`,
      );
      return;
    }
    if (state.sourceId !== occurrence.sourceId) {
      appendDiagnostic(
        issues,
        "history.occurrence-source-mismatch",
        `${occurrencePath}.sourceId`,
        `Input occurrence source must equal state sourceId ${JSON.stringify(state.sourceId)}`,
      );
    }
    if (state.revision !== occurrence.revision) {
      appendDiagnostic(
        issues,
        "history.occurrence-revision-mismatch",
        `${occurrencePath}.revision`,
        `Input occurrence revision must equal state revision ${String(state.revision)}`,
      );
    }
    const contribution = occurrence.contribution;
    if (contribution?.kind === "recorded") {
      const outputState = statesIndex.statesById.get(contribution.outputStateId);
      if (outputState === undefined) {
        appendDiagnostic(
          issues,
          "history.unknown-state",
          `${occurrencePath}.contribution.outputStateId`,
          `Unknown contribution output state ${JSON.stringify(contribution.outputStateId)}`,
        );
      } else if (!event.outputStateIds.includes(contribution.outputStateId)) {
        appendDiagnostic(
          issues,
          "history.contribution-output-not-produced",
          `${occurrencePath}.contribution.outputStateId`,
          "A recorded contribution outputStateId must be an output of its event",
        );
      }
      appendContributionSpanIssues(
        contribution.inputSpans,
        state,
        `${occurrencePath}.contribution.inputSpans`,
        issues,
      );
      if (outputState !== undefined) {
        appendContributionSpanIssues(
          contribution.outputSpans,
          outputState,
          `${occurrencePath}.contribution.outputSpans`,
          issues,
        );
      }
    }
  });
}

function appendOutputIssues(
  event: HistoryEvent,
  path: string,
  statesIndex: StateIndex,
  issues: Diagnostic[],
): void {
  event.outputStateIds.forEach((stateId, index) => {
    const outputPath = `${path}.outputStateIds[${String(index)}]`;
    const state = statesIndex.statesById.get(stateId);
    if (state === undefined) {
      appendDiagnostic(
        issues,
        "history.unknown-state",
        outputPath,
        `Unknown output state ${JSON.stringify(stateId)}`,
      );
      return;
    }
    if (state.revision !== event.revision) {
      appendDiagnostic(
        issues,
        "history.output-revision-mismatch",
        outputPath,
        `Output state revision must equal event revision ${String(event.revision)}`,
      );
    }
    if (event.operation.execution.kind === "root") {
      if (state.kind !== "snapshot" || state.availability !== "available") {
        appendDiagnostic(
          issues,
          "history.root-output-not-available-snapshot",
          outputPath,
          "A root event output must be an available snapshot",
        );
      }
    }
  });
}

function indexEvents(
  graph: HistoryGraph,
  statesIndex: StateIndex,
  issues: Diagnostic[],
): EventIndexes {
  const eventsById = new Map<string, HistoryEvent>();
  const eventIndexById = new Map<string, number>();
  const operationIds = new Set<string>();
  const occurrenceIds = new Set<string>();
  graph.events.forEach((event, index) => {
    const path = `$.events[${String(index)}]`;
    appendEventRelationIssues(event, path, issues);
    appendEventExecutionIssues(event, path, statesIndex, issues);
    if (eventsById.has(event.id)) {
      appendDiagnostic(
        issues,
        "history.duplicate-event-id",
        `${path}.id`,
        `Duplicate history event ID ${JSON.stringify(event.id)}`,
      );
    } else {
      eventsById.set(event.id, event);
      eventIndexById.set(event.id, index);
    }
    appendOperationIssues(event, path, operationIds, issues);
    appendOccurrenceIssues(event, path, statesIndex, occurrenceIds, issues);
    appendOutputIssues(event, path, statesIndex, issues);
  });
  const branchesById = indexBranches(graph.branches, issues);
  return { eventsById, eventIndexById, branchesById };
}

function appendEventLinkIssues(
  eventsById: ReadonlyMap<string, LinkedHistoryEvent>,
  eventIndexById: ReadonlyMap<string, number>,
  branchesById: ReadonlyMap<string, HistoryBranchLink>,
  issues: Diagnostic[],
): void {
  for (const [eventId, event] of eventsById) {
    const path = eventPath(eventIndexById, eventId);
    if (!branchesById.has(event.branchId)) {
      appendDiagnostic(
        issues,
        "history.unknown-branch",
        `${path}.branchId`,
        `Event references unknown branch ${JSON.stringify(event.branchId)}`,
      );
    }
    event.parents.forEach((parentId) => {
      appendParentLinkIssues(eventsById, event, path, parentId, issues);
    });
    event.children.forEach((childId) => {
      appendChildLinkIssues(eventsById, event, path, childId, issues);
    });
  }
}

function appendParentLinkIssues(
  eventsById: ReadonlyMap<string, LinkedHistoryEvent>,
  event: LinkedHistoryEvent,
  path: string,
  parentId: string,
  issues: Diagnostic[],
): void {
  const parent = eventsById.get(parentId);
  if (parent === undefined) {
    appendDiagnostic(
      issues,
      "history.unknown-parent",
      `${path}.parents`,
      `Unknown parent event ${JSON.stringify(parentId)}`,
    );
    return;
  }
  if (!parent.children.includes(event.id)) {
    appendDiagnostic(
      issues,
      "history.parent-child-asymmetry",
      `${path}.parents`,
      `Parent ${JSON.stringify(parentId)} does not list ${JSON.stringify(event.id)} as a child`,
    );
  }
}

function appendChildLinkIssues(
  eventsById: ReadonlyMap<string, LinkedHistoryEvent>,
  event: LinkedHistoryEvent,
  path: string,
  childId: string,
  issues: Diagnostic[],
): void {
  const child = eventsById.get(childId);
  if (child === undefined) {
    appendDiagnostic(
      issues,
      "history.unknown-child",
      `${path}.children`,
      `Unknown child event ${JSON.stringify(childId)}`,
    );
    return;
  }
  if (!child.parents.includes(event.id)) {
    appendDiagnostic(
      issues,
      "history.child-parent-asymmetry",
      `${path}.children`,
      `Child ${JSON.stringify(childId)} does not list ${JSON.stringify(event.id)} as a parent`,
    );
  }
}

function appendCurrentSelectionIssues(
  graph: HistorySelectionGraph,
  eventsById: ReadonlyMap<string, LinkedHistoryEvent>,
  branchesById: ReadonlyMap<string, HistoryBranchLink>,
  issues: Diagnostic[],
): void {
  const currentBranch = branchesById.get(graph.currentBranchId);
  if (currentBranch === undefined) {
    appendDiagnostic(
      issues,
      "history.unknown-current-branch",
      "$.currentBranchId",
      "currentBranchId must reference an existing branch",
    );
  }
  const currentEvent = eventsById.get(graph.currentEventId);
  if (currentEvent === undefined) {
    appendDiagnostic(
      issues,
      "history.unknown-current-event",
      "$.currentEventId",
      "currentEventId must reference an existing event",
    );
  } else if (currentEvent.branchId !== graph.currentBranchId) {
    appendDiagnostic(
      issues,
      "history.current-event-branch-mismatch",
      "$.currentEventId",
      "The current event must belong to the current branch",
    );
  }

  graph.branches.forEach((branch, index) => {
    const path = `$.branches[${String(index)}]`;
    const head = eventsById.get(branch.headEventId);
    if (head === undefined) {
      appendDiagnostic(
        issues,
        "history.unknown-branch-head",
        `${path}.headEventId`,
        `Branch head ${JSON.stringify(branch.headEventId)} does not exist`,
      );
      return;
    }
    if (head.branchId !== branch.id) {
      appendDiagnostic(
        issues,
        "history.branch-head-mismatch",
        `${path}.headEventId`,
        "A branch head must belong to that branch",
      );
    }
  });
  if (currentBranch !== undefined && currentBranch.headEventId !== graph.currentEventId) {
    appendDiagnostic(
      issues,
      "history.current-branch-head-mismatch",
      "$.currentEventId",
      "The current event must be the current branch head",
    );
  }
}

function appendStateProducerIssues(
  states: readonly HistoryState[],
  eventsById: ReadonlyMap<string, HistoryEvent>,
  eventIndexById: ReadonlyMap<string, number>,
  issues: Diagnostic[],
): ReadonlyMap<string, string> {
  const producersByStateId = new Map<string, string>();
  for (const [eventId, event] of eventsById) {
    const path = eventPath(eventIndexById, eventId);
    event.outputStateIds.forEach((stateId, index) => {
      const producer = producersByStateId.get(stateId);
      if (producer !== undefined) {
        appendDiagnostic(
          issues,
          "history.duplicate-state-producer",
          `${path}.outputStateIds[${String(index)}]`,
          `State ${JSON.stringify(stateId)} is already produced by event ${JSON.stringify(producer)}`,
        );
      } else {
        producersByStateId.set(stateId, eventId);
      }
    });
  }

  states.forEach((state, index) => {
    if (!producersByStateId.has(state.stateId)) {
      appendDiagnostic(
        issues,
        "history.unproduced-state",
        `$.states[${String(index)}].stateId`,
        `State ${JSON.stringify(state.stateId)} is not produced by any event`,
      );
    }
  });

  for (const [eventId, event] of eventsById) {
    const path = eventPath(eventIndexById, eventId);
    const inputProducers = new Set<string>();
    event.inputs.forEach((input, index) => {
      const producerId = producersByStateId.get(input.stateId);
      if (producerId === undefined) {
        appendDiagnostic(
          issues,
          "history.unproduced-input-state",
          `${path}.inputs[${String(index)}].stateId`,
          `Input state ${JSON.stringify(input.stateId)} has no producing event`,
        );
        return;
      }
      if (producerId === eventId) {
        appendDiagnostic(
          issues,
          "history.self-consuming-event",
          `${path}.inputs[${String(index)}].stateId`,
          `Event ${JSON.stringify(eventId)} cannot consume a state it produces`,
        );
      }
      inputProducers.add(producerId);
    });

    const parentIds = new Set(event.parents);
    if (
      parentIds.size !== event.parents.length ||
      parentIds.size !== inputProducers.size ||
      [...parentIds].some((parentId) => !inputProducers.has(parentId))
    ) {
      appendDiagnostic(
        issues,
        "history.event-parent-input-producer-mismatch",
        `${path}.parents`,
        "Event parents must be exactly the distinct producing events of its ordered inputs",
      );
    }
  }
  return producersByStateId;
}

function isEventAncestor(
  ancestorId: string,
  descendantId: string,
  eventsById: ReadonlyMap<string, HistoryEvent>,
): boolean {
  if (ancestorId === descendantId) return false;
  const visited = new Set<string>([descendantId]);
  const stack: string[] = [];
  const descendant = eventsById.get(descendantId);
  descendant?.parents.forEach((parentId) => stack.push(parentId));
  while (stack.length > 0) {
    const eventId = stack.pop();
    if (eventId === undefined) break;
    if (eventId === ancestorId) return true;
    if (visited.has(eventId)) continue;
    visited.add(eventId);
    const event = eventsById.get(eventId);
    event?.parents.forEach((parentId) => stack.push(parentId));
  }
  return false;
}

function appendTransformAncestryIssues(
  transforms: readonly TransformRecord[],
  statesIndex: StateIndex,
  producersByStateId: ReadonlyMap<string, string>,
  eventsById: ReadonlyMap<string, HistoryEvent>,
  issues: Diagnostic[],
): void {
  const ancestryCache = new Map<string, boolean>();
  transforms.forEach((transform) => {
    if (!statesIndex.statesById.has(transform.state.baseStateId)) return;
    const baseProducer = producersByStateId.get(transform.state.baseStateId);
    const eventProducer = producersByStateId.get(transform.state.stateId);
    if (baseProducer === undefined || eventProducer === undefined) return;
    const cacheKey = JSON.stringify([baseProducer, eventProducer]);
    let isAncestor = ancestryCache.get(cacheKey);
    if (isAncestor === undefined) {
      isAncestor = isEventAncestor(baseProducer, eventProducer, eventsById);
      ancestryCache.set(cacheKey, isAncestor);
    }
    if (!isAncestor) {
      appendDiagnostic(
        issues,
        "history.transform-base-not-ancestor",
        `${transform.path}.baseStateId`,
        `Transform base state ${JSON.stringify(transform.state.baseStateId)} must be produced by a strict ancestor event of ${JSON.stringify(eventProducer)}`,
      );
    }
  });
}

interface EventFrame {
  readonly id: string;
  readonly exiting: boolean;
  readonly fromRoot: boolean;
}

function pushEventChildren(
  children: readonly string[],
  fromRoot: boolean,
  stack: EventFrame[],
): void {
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const childId = children[index];
    if (childId !== undefined) {
      stack.push({ id: childId, exiting: false, fromRoot });
    }
  }
}

function walkEventFrame(
  frame: EventFrame,
  eventsById: ReadonlyMap<string, HistoryEvent>,
  eventIndexById: ReadonlyMap<string, number>,
  color: Map<string, 0 | 1 | 2>,
  reachableFromRoot: Set<string>,
  stack: EventFrame[],
  issues: Diagnostic[],
): void {
  const event = eventsById.get(frame.id);
  if (event === undefined) return;
  if (frame.exiting) {
    color.set(frame.id, 2);
    return;
  }
  const state = color.get(frame.id) ?? 0;
  if (state === 1) {
    appendDiagnostic(
      issues,
      "history.cycle",
      eventPath(eventIndexById, frame.id),
      `Cycle detected at history event ${JSON.stringify(frame.id)}`,
    );
    return;
  }
  if (state === 2) {
    if (frame.fromRoot) reachableFromRoot.add(frame.id);
    return;
  }
  if (frame.fromRoot) reachableFromRoot.add(frame.id);
  color.set(frame.id, 1);
  stack.push({ id: frame.id, exiting: true, fromRoot: frame.fromRoot });
  pushEventChildren(event.children, frame.fromRoot, stack);
}

function visitEvent(
  startId: string,
  fromRoot: boolean,
  eventsById: ReadonlyMap<string, HistoryEvent>,
  eventIndexById: ReadonlyMap<string, number>,
  color: Map<string, 0 | 1 | 2>,
  reachableFromRoot: Set<string>,
  issues: Diagnostic[],
): void {
  const stack: EventFrame[] = [{ id: startId, exiting: false, fromRoot }];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) break;
    walkEventFrame(frame, eventsById, eventIndexById, color, reachableFromRoot, stack, issues);
  }
}

function appendRootReachabilityIssues(
  graph: HistoryGraph,
  eventsById: ReadonlyMap<string, HistoryEvent>,
  eventIndexById: ReadonlyMap<string, number>,
  issues: Diagnostic[],
): void {
  const roots = graph.events.filter((event) => event.parents.length === 0);
  if (roots.length === 0) {
    appendDiagnostic(
      issues,
      "history.root-count",
      "$.events",
      "A history graph must have at least one root event; found 0",
    );
  }
  const color = new Map<string, 0 | 1 | 2>();
  const reachableFromRoot = new Set<string>();
  roots.forEach((root) =>
    visitEvent(root.id, true, eventsById, eventIndexById, color, reachableFromRoot, issues),
  );
  graph.events.forEach((event) => {
    if ((color.get(event.id) ?? 0) !== 2) {
      visitEvent(event.id, false, eventsById, eventIndexById, color, reachableFromRoot, issues);
    }
  });
  if (roots.length === 0) return;
  graph.events.forEach((event) => {
    if (!reachableFromRoot.has(event.id)) {
      appendDiagnostic(
        issues,
        "history.unreachable-event",
        eventPath(eventIndexById, event.id),
        `History event ${JSON.stringify(event.id)} is not reachable from the root`,
      );
    }
  });
}

function eventComponent(
  startEventId: string,
  eventsById: ReadonlyMap<string, HistoryEvent>,
): Set<string> {
  const component = new Set<string>([startEventId]);
  const stack = [startEventId];
  while (stack.length > 0) {
    const eventId = stack.pop();
    if (eventId === undefined) break;
    const event = eventsById.get(eventId);
    if (event === undefined) continue;
    const adjacentIds = [...event.parents, ...event.children];
    adjacentIds.forEach((adjacentId) => {
      if (component.has(adjacentId) || !eventsById.has(adjacentId)) return;
      component.add(adjacentId);
      stack.push(adjacentId);
    });
  }
  return component;
}

function retainedEventIds(
  currentEventId: string,
  component: ReadonlySet<string>,
  eventsById: ReadonlyMap<string, HistoryEvent>,
  branchesById: ReadonlyMap<string, HistoryBranch>,
): Set<string> {
  const stack: string[] = [currentEventId];
  branchesById.forEach((branch) => {
    const head = eventsById.get(branch.headEventId);
    if (head !== undefined && head.branchId === branch.id && component.has(head.id)) {
      stack.push(head.id);
    }
  });
  const retained = new Set<string>();
  while (stack.length > 0) {
    const eventId = stack.pop();
    if (eventId === undefined || retained.has(eventId)) continue;
    retained.add(eventId);
    const event = eventsById.get(eventId);
    event?.parents.forEach((parentId) => {
      if (eventsById.has(parentId)) stack.push(parentId);
    });
  }
  return retained;
}

function appendRetainedEventIssues(
  graph: HistoryGraph,
  eventsById: ReadonlyMap<string, HistoryEvent>,
  eventIndexById: ReadonlyMap<string, number>,
  branchesById: ReadonlyMap<string, HistoryBranch>,
  issues: Diagnostic[],
): void {
  const currentEventId = graph.currentEventId;
  if (!eventsById.has(currentEventId)) return;
  const component = eventComponent(currentEventId, eventsById);
  const retained = retainedEventIds(currentEventId, component, eventsById, branchesById);
  eventsById.forEach((_event, eventId) => {
    if (!component.has(eventId)) {
      appendDiagnostic(
        issues,
        "history.disconnected-event",
        eventPath(eventIndexById, eventId),
        `History event ${JSON.stringify(eventId)} is disconnected from the current history`,
      );
    } else if (!retained.has(eventId)) {
      appendDiagnostic(
        issues,
        "history.unretained-event",
        eventPath(eventIndexById, eventId),
        `History event ${JSON.stringify(eventId)} is not an ancestor of the current state or a retained branch head`,
      );
    }
  });
}

function appendUnavailableRootOutputIssues(
  graph: HistoryGraph,
  statesIndex: StateIndex,
  eventsById: ReadonlyMap<string, HistoryEvent>,
  eventIndexById: ReadonlyMap<string, number>,
  branchesById: ReadonlyMap<string, HistoryBranch>,
  issues: Diagnostic[],
): void {
  const candidates = graph.events.filter(
    (event) =>
      event.parents.length === 0 &&
      event.operation.execution.kind === "unavailable" &&
      eventHasOnlyUnavailableSnapshotOutputs(event, statesIndex),
  );
  if (candidates.length === 0) return;
  const hasCurrentEvent = eventsById.has(graph.currentEventId);
  const component = hasCurrentEvent
    ? eventComponent(graph.currentEventId, eventsById)
    : new Set<string>();
  const retained = hasCurrentEvent
    ? retainedEventIds(graph.currentEventId, component, eventsById, branchesById)
    : new Set<string>();
  const branchHeadEventIds = new Set<string>();
  branchesById.forEach((branch) => branchHeadEventIds.add(branch.headEventId));
  candidates.forEach((event) => {
    const eligible =
      event.id !== graph.currentEventId &&
      !event.outputStateIds.includes(graph.currentStateId) &&
      !branchHeadEventIds.has(event.id) &&
      component.has(event.id) &&
      retained.has(event.id);
    if (eligible) return;
    const path = eventPath(eventIndexById, event.id);
    event.outputStateIds.forEach((stateId, index) => {
      if (!isUnavailableSnapshotState(statesIndex.statesById.get(stateId))) return;
      appendDiagnostic(
        issues,
        "history.root-output-not-available-snapshot",
        `${path}.outputStateIds[${String(index)}]`,
        "A root event output may be unavailable only when it is a retained non-current, non-head output of a non-executable event",
      );
    });
  });
}

function appendCurrentStateIssues(
  graph: HistoryGraph,
  statesIndex: StateIndex,
  eventsById: ReadonlyMap<string, HistoryEvent>,
  issues: Diagnostic[],
): void {
  const state = statesIndex.statesById.get(graph.currentStateId);
  const event = eventsById.get(graph.currentEventId);
  if (state === undefined) {
    appendDiagnostic(
      issues,
      "history.unknown-current-state",
      "$.currentStateId",
      `Current state ${JSON.stringify(graph.currentStateId)} does not exist`,
    );
    return;
  }
  if (event !== undefined && !event.outputStateIds.includes(state.stateId)) {
    appendDiagnostic(
      issues,
      "history.current-state-not-output",
      "$.currentStateId",
      "Current state must be an output of the current event",
    );
  }
  if (state.documentId !== graph.documentId) {
    appendDiagnostic(
      issues,
      "history.current-state-document-mismatch",
      "$.currentStateId",
      `Current state document must equal graph documentId ${JSON.stringify(graph.documentId)}`,
    );
  }
  if (event !== undefined && state.revision !== event.revision) {
    appendDiagnostic(
      issues,
      "history.output-revision-mismatch",
      "$.currentStateId",
      `Current state revision must equal current event revision ${String(event.revision)}`,
    );
  }
}

export function historyGraphIssues(graph: HistoryGraph): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const statesIndex = indexStates(graph, issues);
  const transforms = appendTransformBaseIssues(graph.states, statesIndex, issues);
  appendStateCycleIssues(transforms, statesIndex, issues);
  appendTransformAvailabilityIssues(graph.states, transforms, statesIndex, issues);
  const { eventsById, eventIndexById, branchesById } = indexEvents(graph, statesIndex, issues);
  appendEventLinkIssues(eventsById, eventIndexById, branchesById, issues);
  const producersByStateId = appendStateProducerIssues(
    graph.states,
    eventsById,
    eventIndexById,
    issues,
  );
  appendTransformAncestryIssues(transforms, statesIndex, producersByStateId, eventsById, issues);
  appendRootReachabilityIssues(graph, eventsById, eventIndexById, issues);
  appendRetainedEventIssues(graph, eventsById, eventIndexById, branchesById, issues);
  appendUnavailableRootOutputIssues(
    graph,
    statesIndex,
    eventsById,
    eventIndexById,
    branchesById,
    issues,
  );
  appendCurrentSelectionIssues(graph, eventsById, branchesById, issues);
  appendCurrentStateIssues(graph, statesIndex, eventsById, issues);
  return issues;
}

function historySchemaVersionIssue(input: unknown): Diagnostic | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  if (!Object.prototype.hasOwnProperty.call(input, "schemaVersion")) return null;
  const version = (input as Record<string, unknown>)["schemaVersion"];
  if (version === HISTORY_SCHEMA_VERSION) return null;
  return diagnostic(
    "schema.unsupported-version",
    "$.schemaVersion",
    `Unsupported schema version ${JSON.stringify(version)}; this parser reads History schema version ${String(HISTORY_SCHEMA_VERSION)} only`,
  );
}

function historyResourceDiagnostics(input: unknown): readonly Diagnostic[] {
  return checkJsonResourceBounds(input).map((issue) =>
    diagnostic(issue.code, issue.path, issue.message),
  );
}

export function parseHistoryGraph(input: unknown): ValidationResult<HistoryGraph> {
  const versionIssue = historySchemaVersionIssue(input);
  if (versionIssue !== null) {
    return { ok: false, diagnostics: [versionIssue] };
  }
  const resourceIssues = historyResourceDiagnostics(input);
  if (resourceIssues.length > 0) {
    return { ok: false, diagnostics: resourceIssues };
  }
  const parsed = historyGraphSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, diagnostics: fromZodError(parsed.error) };
  }
  const problems = historyGraphIssues(parsed.data);
  if (hasError(problems)) {
    return { ok: false, diagnostics: problems };
  }
  return { ok: true, value: parsed.data };
}

export function validateHistoryGraph(input: unknown): readonly Diagnostic[] {
  const parsed = parseHistoryGraph(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

export function parseHistoryGraphJson(text: string): ValidationResult<HistoryGraph> {
  const parsed = parseJsonText(text);
  if (!parsed.ok) {
    return parsed;
  }
  return parseHistoryGraph(parsed.value);
}
