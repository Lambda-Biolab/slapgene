/**
 * Test-only X0-X8 interaction runner built on the exchange evidence model.
 *
 * Each stage produces one immutable report with source/output digests, runtime
 * revision and tree identity, reference application and environment, input
 * lineage, native record inventory, event/relationship counts, snapshot
 * availability, current and historical comparisons, warning classification,
 * normalizations, information loss, reopen result, explicit unverified fields
 * and a PASS/FAIL/BLOCKED/NOT_RUN status. Missing external evidence is blocked
 * or not run rather than reported as a software-level failure.
 */
import {
  stableJson,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
} from "@slapgene/core";

import {
  ComparisonAccumulator,
  EXCHANGE_STAGES,
  collectWarnings,
  currentSnapshotAssociationIssue,
  diffDocuments,
  diffHistories,
  diffSnapshotDocuments,
  diffNativeInventories,
  documentContentEqual,
  historyContentEqual,
  historyLinkIssues,
  isOfficialReferenceVerified,
  lineageEntry,
  notRunReopenResult,
  recordCumulativeLosses,
  unverifiedFieldsForContext,
  type ExchangeAcceptedDifference,
  type ExchangeArtifactObservation,
  type ExchangeCheck,
  type ExchangeComparisonStatus,
  type ExchangeComparisonSummary,
  type ExchangeDifference,
  type ExchangeDifferenceAllowance,
  type ExchangeExpectedWarning,
  type ExchangeInformationLoss,
  type ExchangeLineageEntry,
  type ExchangeStageId,
  type ExchangeStatus,
  type ExchangeWarningRecord,
  type ExchangeWarningsSummary,
  type NativeInventoryPolicy,
  type ReopenResult,
  type RuntimeTreeSummary,
  type ExchangeGraphCounts,
  type SnapshotAvailabilitySummary,
  type NativeRecordInventory,
  type ExchangeEvidenceContext,
  type ExchangeDigest,
  type ExchangeRawDifference,
} from "./history-snapgene-exchange-report.js";

export interface ExchangeExpectedExtension {
  readonly addedEvents?: number;
  readonly addedStates?: number;
  readonly expectedResidues?: string;
  readonly expectedOperationLabel?: string;
  readonly expectedInputSummary?: Readonly<Record<string, string>>;
}

export interface ExchangeExpectedPredecessor {
  readonly sha256: string;
  readonly label: string;
}

export interface ExchangeReferenceSequenceStep {
  readonly role: string;
  readonly observation: ExchangeArtifactObservation;
  readonly allowedDifferences?: readonly ExchangeDifferenceAllowance[];
  readonly expectedWarnings?: readonly ExchangeExpectedWarning[];
  readonly nativeInventoryPolicy?: NativeInventoryPolicy;
  readonly requireByteIdentity?: boolean;
  readonly notes?: string;
}

export interface ExchangeEarlierDocumentExpectation {
  readonly label: string;
  readonly stateId?: string;
  readonly eventId?: string;
  readonly expected: ExchangeArtifactObservation | MoleculeDocument;
  readonly allowedDifferences?: readonly ExchangeDifferenceAllowance[];
}

export interface ExchangeStageSpec {
  readonly stage: ExchangeStageId;
  readonly name?: string;
  readonly availability?: "available" | "blocked" | "not-run";
  readonly blockedReason?: string;
  readonly notRunReason?: string;
  readonly context: ExchangeEvidenceContext;
  readonly source: ExchangeArtifactObservation | null;
  readonly output?: ExchangeArtifactObservation | null;
  readonly reopen?: ExchangeArtifactObservation | null;
  readonly referenceSequence?: readonly ExchangeReferenceSequenceStep[];
  readonly allowedDifferences?: readonly ExchangeDifferenceAllowance[];
  readonly expectedWarnings?: readonly ExchangeExpectedWarning[];
  readonly expectedPredecessor?: ExchangeExpectedPredecessor | null;
  readonly requireLineageSourceMatch?: boolean;
  readonly lineage?: readonly ExchangeLineageEntry[];
  readonly lineageBaseline?: ExchangeArtifactObservation | null;
  readonly nativeInventoryPolicy?: NativeInventoryPolicy;
  readonly expectedExtension?: ExchangeExpectedExtension;
  readonly earlierDocuments?: readonly ExchangeEarlierDocumentExpectation[];
  readonly requireByteIdentity?: boolean;
  readonly unverifiedFields?: readonly string[];
  readonly notes?: readonly string[];
  readonly dependsOn?: readonly ExchangeStageId[];
}

export interface ExchangeStageResult {
  readonly stage: ExchangeStageId;
  readonly name: string;
  readonly status: ExchangeStatus;
  readonly statusReasons: readonly string[];
  readonly sourceDigest: ExchangeDigest | null;
  readonly outputDigest: ExchangeDigest | null;
  readonly sourceDocumentFingerprint: string | null;
  readonly outputDocumentFingerprint: string | null;
  readonly sourceHistoryFingerprint: string | null;
  readonly outputHistoryFingerprint: string | null;
  readonly runtimeRevision: {
    readonly source: number | null;
    readonly output: number | null;
  };
  readonly runtimeTree: {
    readonly source: RuntimeTreeSummary | null;
    readonly output: RuntimeTreeSummary | null;
  };
  readonly referenceApplication: ExchangeEvidenceContext["referenceApplication"];
  readonly environment: ExchangeEvidenceContext["environment"];
  readonly evidenceLevel: ExchangeEvidenceContext["evidenceLevel"];
  readonly evidenceContext: string;
  readonly officialVerified: boolean;
  readonly inputLineage: readonly ExchangeLineageEntry[];
  readonly nativeRecordInventory: {
    readonly source: NativeRecordInventory | null;
    readonly output: NativeRecordInventory | null;
  };
  readonly eventRelationshipCounts: {
    readonly source: ExchangeGraphCounts | null;
    readonly output: ExchangeGraphCounts | null;
  };
  readonly snapshotAvailability: {
    readonly source: SnapshotAvailabilitySummary | null;
    readonly output: SnapshotAvailabilitySummary | null;
  };
  readonly currentComparison: ExchangeComparisonSummary;
  readonly historicalComparison: ExchangeComparisonSummary;
  readonly warnings: ExchangeWarningsSummary;
  readonly normalizations: readonly ExchangeAcceptedDifference[];
  readonly acceptedChanges: readonly ExchangeAcceptedDifference[];
  readonly informationLoss: readonly ExchangeInformationLoss[];
  readonly reopen: ReopenResult;
  readonly checks: readonly ExchangeCheck[];
  readonly differences: readonly ExchangeDifference[];
  readonly discrepancies: readonly ExchangeDifference[];
  readonly unverifiedFields: readonly string[];
  readonly notes: readonly string[];
}

export interface ExchangeScenarioSpec {
  readonly context: ExchangeEvidenceContext;
  readonly stages: readonly ExchangeStageSpec[];
  readonly lineageBaseline?: ExchangeArtifactObservation | null;
}

export interface ExchangeScenarioReport {
  readonly context: ExchangeEvidenceContext;
  readonly results: readonly ExchangeStageResult[];
  readonly status: ExchangeStatus;
  readonly unverifiedFields: readonly string[];
}

const STAGE_NAMES: Readonly<Record<ExchangeStageId, string>> = Object.freeze({
  X0: "SnapGene-origin opened by OpenGene",
  X1: "Unchanged preservation and fresh reopen",
  X2: "OpenGene-created native independently inspected",
  X3: "Existing History extended",
  X4: "Reference Save As, immediate copy, cold close and fresh reopen",
  X5: "Reimport actual returned bytes",
  X6: "Further supported extension of returned bytes",
  X7: "Independent reopen, resave and fresh verification",
  X8: "Recovery and comparison of earlier documents",
});

interface EvaluationState {
  readonly checks: ExchangeCheck[];
  readonly reasons: string[];
  readonly unverified: string[];
  readonly notes: string[];
  readonly warnings: { expected: ExchangeWarningRecord[]; unexpected: ExchangeWarningRecord[] };
  readonly acc: ComparisonAccumulator;
  reopen: ReopenResult;
  compared: boolean;
}

function createState(spec: ExchangeStageSpec): EvaluationState {
  return {
    checks: [],
    reasons: [],
    unverified: [...(spec.unverifiedFields ?? [])],
    notes: [...(spec.notes ?? [])],
    warnings: { expected: [], unexpected: [] },
    acc: new ComparisonAccumulator(),
    reopen: notRunReopenResult(),
    compared: false,
  };
}

function addCheck(
  state: EvaluationState,
  id: string,
  status: ExchangeStatus,
  detail: string,
): void {
  state.checks.push({ id, status, detail });
}

function resolveOutputObservation(spec: ExchangeStageSpec): ExchangeArtifactObservation | null {
  if (spec.output !== undefined && spec.output !== null) return spec.output;
  const lastStep = spec.referenceSequence?.at(-1);
  if (lastStep !== undefined) return lastStep.observation;
  if (spec.stage === "X8") return spec.source;
  return null;
}

function hasFreshReopenStep(spec: ExchangeStageSpec): boolean {
  return spec.referenceSequence?.some((step) => step.role === "fresh-reopen") === true;
}

function missingRequiredObservations(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation | null,
  output: ExchangeArtifactObservation | null,
): readonly string[] {
  const missing: string[] = [];
  if (source === null) missing.push("source");
  if (output === null) missing.push("output");
  const needsReopen =
    spec.stage === "X1" ||
    spec.stage === "X7" ||
    (spec.stage === "X4" && !hasFreshReopenStep(spec));
  if (needsReopen && (spec.reopen === undefined || spec.reopen === null))
    missing.push("fresh-reopen");
  return missing;
}

function collectWarningCheck(state: EvaluationState): void {
  const unexpected = state.warnings.unexpected;
  if (unexpected.length === 0) {
    addCheck(state, "warnings", "PASS", "no unexpected warnings");
    return;
  }
  const labels = unexpected.map((entry) => `${entry.artifact}:${entry.diagnostic.code}`).join(", ");
  addCheck(state, "warnings", "FAIL", `unexpected warnings: ${labels}`);
}

function validateArtifact(
  role: string,
  observation: ExchangeArtifactObservation,
  expectedWarnings: readonly ExchangeExpectedWarning[],
  state: EvaluationState,
): boolean {
  collectWarnings(role, observation.warnings, expectedWarnings, state.warnings);
  if (!observation.ok) {
    addCheck(state, `${role}:valid`, "FAIL", observation.failure ?? "artifact inspection failed");
    return false;
  }
  addCheck(state, `${role}:valid`, "PASS", "artifact parsed and decoded");
  if (observation.history === null) {
    addCheck(state, `${role}:history-links`, "PASS", "no native History graph retained");
    addCheck(
      state,
      `${role}:current-snapshot-association`,
      "PASS",
      "no native History graph retained",
    );
    return true;
  }
  const linkIssues = historyLinkIssues(observation.history);
  addCheck(
    state,
    `${role}:history-links`,
    linkIssues.length === 0 ? "PASS" : "FAIL",
    linkIssues.length === 0
      ? "event, state and branch links are consistent"
      : linkIssues.join("; "),
  );
  const association = currentSnapshotAssociationIssue(observation);
  addCheck(
    state,
    `${role}:current-snapshot-association`,
    association === null ? "PASS" : "FAIL",
    association ?? "current state is an available snapshot equal to the active document",
  );
  return true;
}

function comparePair(
  state: EvaluationState,
  baseline: ExchangeArtifactObservation,
  candidate: ExchangeArtifactObservation,
  allowances: readonly ExchangeDifferenceAllowance[],
  nativePolicy: NativeInventoryPolicy,
): readonly ExchangeDifference[] {
  const before = state.acc.differences.length;
  if (baseline.document !== null && candidate.document !== null) {
    const raw: ExchangeRawDifference[] = [];
    diffDocuments("current.document", baseline.document, candidate.document, "current", raw);
    if (baseline.history !== null && candidate.history !== null) {
      diffHistories("history", baseline.history, candidate.history, raw);
    } else if (baseline.history !== null) {
      raw.push({
        domain: "historical",
        path: "history",
        kind: "removed",
        baseline: baseline.historyFingerprint,
        candidate: null,
        loss: "Native History graph was removed",
      });
    } else if (candidate.history !== null) {
      raw.push({
        domain: "historical",
        path: "history",
        kind: "added",
        baseline: null,
        candidate: candidate.historyFingerprint,
      });
    }
    if (baseline.inventory !== null && candidate.inventory !== null) {
      diffNativeInventories(baseline.inventory, candidate.inventory, nativePolicy, raw);
    }
    state.acc.addAll(raw, allowances);
  }
  state.compared = true;
  return state.acc.differences.slice(before);
}

function addCheckForDifferences(
  state: EvaluationState,
  id: string,
  differences: readonly ExchangeDifference[],
): void {
  const failures = differences.filter(
    (entry) => entry.classification === "UNEXPECTED" || entry.classification === "LOSS",
  );
  if (failures.length === 0) {
    addCheck(state, id, "PASS", "comparison differences are exact, normalized or intended");
    return;
  }
  addCheck(
    state,
    id,
    "FAIL",
    failures
      .slice(0, 8)
      .map((entry) => `${entry.classification} ${entry.path}`)
      .join("; "),
  );
}

function checkByteIdentity(
  state: EvaluationState,
  id: string,
  baseline: ExchangeArtifactObservation,
  candidate: ExchangeArtifactObservation,
): void {
  const matched =
    baseline.digest.sha256 === candidate.digest.sha256 &&
    baseline.digest.byteLength === candidate.digest.byteLength;
  addCheck(
    state,
    id,
    matched ? "PASS" : "FAIL",
    matched
      ? `byte identity preserved (${baseline.digest.sha256})`
      : `byte digest changed: ${baseline.digest.sha256} -> ${candidate.digest.sha256}`,
  );
}

function checkExpectedPredecessor(
  expected: ExchangeExpectedPredecessor | null | undefined,
  source: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  if (expected === undefined || expected === null) return;
  const matched = source.digest.sha256 === expected.sha256;
  addCheck(
    state,
    "predecessor",
    matched ? "PASS" : "FAIL",
    matched
      ? `source matches expected ${expected.label} digest`
      : `stale or wrong predecessor: expected ${expected.label} ${expected.sha256}, got ${source.digest.sha256}`,
  );
}

function checkLineageSource(
  lineage: readonly ExchangeLineageEntry[] | undefined,
  source: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  const last = lineage?.at(-1);
  if (last === undefined) {
    addCheck(state, "lineage-source", "FAIL", "lineage is empty but source match is required");
    return;
  }
  const matched = last.digest.sha256 === source.digest.sha256;
  addCheck(
    state,
    "lineage-source",
    matched ? "PASS" : "FAIL",
    matched
      ? `source matches last lineage entry ${last.role}`
      : `source ${source.digest.sha256} does not match last lineage entry ${last.role} ${last.digest.sha256}`,
  );
}

function checkPredecessor(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  checkExpectedPredecessor(spec.expectedPredecessor, source, state);
  if (spec.requireLineageSourceMatch === true) checkLineageSource(spec.lineage, source, state);
}

function sameDigest(
  left: ExchangeArtifactObservation,
  right: ExchangeArtifactObservation,
): boolean {
  return (
    left.digest.sha256 === right.digest.sha256 && left.digest.byteLength === right.digest.byteLength
  );
}

function reopenDocumentsMatch(
  baseline: ExchangeArtifactObservation,
  reopened: ExchangeArtifactObservation,
): boolean {
  if (baseline.document === null || reopened.document === null) return false;
  return documentContentEqual(baseline.document, reopened.document);
}

function reopenHistoryMatches(
  baseline: ExchangeArtifactObservation,
  reopened: ExchangeArtifactObservation,
): boolean {
  if (baseline.history === null || reopened.history === null) {
    return baseline.history === null && reopened.history === null;
  }
  return historyContentEqual(baseline.history, reopened.history);
}

function reopenReasons(
  reopened: ExchangeArtifactObservation,
  digestMatched: boolean,
  documentMatched: boolean,
  historyMatched: boolean,
): readonly string[] {
  const failures = [
    reopened.ok ? null : (reopened.failure ?? "reopened artifact is invalid"),
    digestMatched ? null : "reopened bytes digest differs",
    documentMatched ? null : "reopened document content differs",
    historyMatched ? null : "reopened History content differs",
  ].filter((entry): entry is string => entry !== null);
  if (failures.length === 0)
    return ["fresh reopen matched the prior file bytes, document and History"];
  return failures;
}

function makeReopenResult(
  baseline: ExchangeArtifactObservation,
  reopened: ExchangeArtifactObservation,
): ReopenResult {
  const digestMatched = sameDigest(baseline, reopened);
  const documentMatched = reopenDocumentsMatch(baseline, reopened);
  const historyMatched = reopenHistoryMatches(baseline, reopened);
  const passed = reopened.ok && digestMatched && documentMatched && historyMatched;
  return {
    performed: true,
    status: passed ? "PASS" : "FAIL",
    digestMatched,
    documentMatched,
    historyMatched,
    diagnostics: reopened.diagnostics,
    reasons: reopenReasons(reopened, digestMatched, documentMatched, historyMatched),
  };
}

function evaluateReopenCheck(
  state: EvaluationState,
  id: string,
  baseline: ExchangeArtifactObservation,
  reopened: ExchangeArtifactObservation,
  expectedWarnings: readonly ExchangeExpectedWarning[],
): void {
  validateArtifact(id, reopened, expectedWarnings, state);
  const result = makeReopenResult(baseline, reopened);
  state.reopen = result;
  addCheck(state, id, result.status, result.reasons.join("; ") || `reopen status ${result.status}`);
}

interface ExtensionValidationResult {
  readonly issues: readonly string[];
  readonly addedEventIds: readonly string[];
  readonly addedStateIds: readonly string[];
}

function chainEventsByParent(
  addedEvents: readonly HistoryEvent[],
  startEventId: string,
): { readonly chain: readonly HistoryEvent[]; readonly issue: string | null } {
  const remaining = new Map(addedEvents.map((event) => [event.id, event]));
  const chain: HistoryEvent[] = [];
  let previousEventId = startEventId;
  while (remaining.size > 0 && chain.length <= addedEvents.length) {
    const candidates = Array.from(remaining.values()).filter(
      (event) => event.parents.length === 1 && event.parents[0] === previousEventId,
    );
    if (candidates.length !== 1) {
      return {
        chain,
        issue:
          candidates.length === 0
            ? `no new event links to predecessor ${previousEventId}`
            : `multiple new events link to predecessor ${previousEventId}`,
      };
    }
    const event = candidates[0];
    if (event === undefined) return { chain, issue: "new event chain is malformed" };
    chain.push(event);
    remaining.delete(event.id);
    previousEventId = event.id;
  }
  return {
    chain,
    issue:
      remaining.size === 0
        ? null
        : "new events do not form one chain from the source current event",
  };
}

function eventOutputStateIssue(
  event: HistoryEvent,
  addedStateIds: ReadonlySet<string>,
): string | null {
  const outputStateId = event.outputStateIds.length === 1 ? event.outputStateIds[0] : undefined;
  if (outputStateId !== undefined && addedStateIds.has(outputStateId)) return null;
  return `new event ${event.id} must output exactly one newly added state`;
}

function eventInputStateIssue(event: HistoryEvent, expectedInputStateId: string): string | null {
  if (event.inputs.length === 1 && event.inputs[0]?.stateId === expectedInputStateId) return null;
  return `new event ${event.id} must reference predecessor state ${expectedInputStateId}`;
}

function eventParentIssue(event: HistoryEvent, expectedParentId: string): string | null {
  if (event.parents.length === 1 && event.parents[0] === expectedParentId) return null;
  return `new event ${event.id} must reference predecessor event ${expectedParentId}`;
}

function eventChildIssue(event: HistoryEvent, expectedChildId: string | null): string | null {
  const expectedChildren = expectedChildId === null ? [] : [expectedChildId];
  if (stableJson(event.children) === stableJson(expectedChildren)) return null;
  return `new event ${event.id} does not have the expected successor child link`;
}

function singleChainEventIssues(
  event: HistoryEvent,
  expectedParentId: string,
  expectedChildId: string | null,
  expectedInputStateId: string,
  addedStateIds: ReadonlySet<string>,
): readonly string[] {
  return [
    eventOutputStateIssue(event, addedStateIds),
    eventInputStateIssue(event, expectedInputStateId),
    eventParentIssue(event, expectedParentId),
    eventChildIssue(event, expectedChildId),
  ].filter((entry): entry is string => entry !== null);
}

function chainAssociationIssues(
  sourceHistory: HistoryGraph,
  chain: readonly HistoryEvent[],
  addedStateIds: ReadonlySet<string>,
): readonly string[] {
  const issues: string[] = [];
  let previousEventId = sourceHistory.currentEventId;
  let previousStateId = sourceHistory.currentStateId;
  for (let index = 0; index < chain.length; index += 1) {
    const event = chain[index];
    if (event === undefined) continue;
    const next = chain[index + 1];
    issues.push(
      ...singleChainEventIssues(
        event,
        previousEventId,
        next?.id ?? null,
        previousStateId,
        addedStateIds,
      ),
    );
    previousEventId = event.id;
    previousStateId = event.outputStateIds[0] ?? previousStateId;
  }
  return issues;
}

function chainEndpointIssues(
  candidateHistory: HistoryGraph,
  chain: readonly HistoryEvent[],
): readonly string[] {
  const last = chain.at(-1);
  if (last === undefined) return [];
  const issues: string[] = [];
  if (candidateHistory.currentEventId !== last.id) {
    issues.push("candidate current event is not the last added event");
  }
  const lastStateId = last.outputStateIds[0];
  if (lastStateId === undefined || candidateHistory.currentStateId !== lastStateId) {
    issues.push("candidate current state is not the last added event output");
  }
  const currentBranch = candidateHistory.branches.find(
    (branch) => branch.id === candidateHistory.currentBranchId,
  );
  if (currentBranch?.headEventId !== last.id) {
    issues.push("candidate current branch head is not the last added event");
  }
  return issues;
}

function extensionChainIssues(
  sourceHistory: HistoryGraph,
  candidateHistory: HistoryGraph,
  addedEvents: readonly HistoryEvent[],
  addedStateIds: ReadonlySet<string>,
): readonly string[] {
  const built = chainEventsByParent(addedEvents, sourceHistory.currentEventId);
  const issues = built.issue === null ? [] : [built.issue];
  issues.push(...chainAssociationIssues(sourceHistory, built.chain, addedStateIds));
  issues.push(...chainEndpointIssues(candidateHistory, built.chain));
  return issues;
}

function residueExpectationIssues(
  outputDocument: MoleculeDocument,
  expected: ExchangeExpectedExtension,
): readonly string[] {
  if (expected.expectedResidues === undefined) return [];
  if (outputDocument.residues === expected.expectedResidues) return [];
  return [`expected current residues ${expected.expectedResidues}, got ${outputDocument.residues}`];
}

function labelExpectationIssues(
  currentEvent: HistoryEvent | undefined,
  expected: ExchangeExpectedExtension,
): readonly string[] {
  if (expected.expectedOperationLabel === undefined) return [];
  if (currentEvent?.operation.label === expected.expectedOperationLabel) return [];
  return [
    `expected current event label ${expected.expectedOperationLabel}, got ${currentEvent?.operation.label ?? "missing"}`,
  ];
}

function inputSummaryExpectationIssues(
  currentEvent: HistoryEvent | undefined,
  expected: ExchangeExpectedExtension,
): readonly string[] {
  if (expected.expectedInputSummary === undefined) return [];
  const contribution = currentEvent?.inputs[0]?.contribution;
  const matched =
    contribution?.kind === "unknown" &&
    stableJson(contribution.raw) === stableJson(expected.expectedInputSummary);
  return matched ? [] : ["current event InputSummary does not match expectation"];
}

function extensionExpectationIssues(
  candidateHistory: HistoryGraph,
  outputDocument: MoleculeDocument,
  expected: ExchangeExpectedExtension,
): readonly string[] {
  const currentEvent = candidateHistory.events.find(
    (event) => event.id === candidateHistory.currentEventId,
  );
  return [
    ...residueExpectationIssues(outputDocument, expected),
    ...labelExpectationIssues(currentEvent, expected),
    ...inputSummaryExpectationIssues(currentEvent, expected),
  ];
}

function missingRetainedIssues(
  kind: string,
  sourceIds: ReadonlySet<string>,
  candidateIds: ReadonlySet<string>,
): readonly string[] {
  const issues: string[] = [];
  for (const id of sourceIds) {
    if (!candidateIds.has(id)) issues.push(`source ${kind} ${id} was not retained`);
  }
  return issues;
}

function countExpectationIssue(kind: string, expected: number, actual: number): readonly string[] {
  if (expected === actual) return [];
  return [`expected ${String(expected)} added ${kind}, got ${String(actual)}`];
}

function currentEventChildrenIssues(
  sourceHistory: HistoryGraph,
  candidateHistory: HistoryGraph,
  firstAddedId: string | undefined,
): readonly string[] {
  if (firstAddedId === undefined) return [];
  const sourceCurrent = sourceHistory.events.find(
    (event) => event.id === sourceHistory.currentEventId,
  );
  const outputCurrent = candidateHistory.events.find(
    (event) => event.id === sourceHistory.currentEventId,
  );
  const expectedChildren = [...(sourceCurrent?.children ?? []), firstAddedId];
  if (stableJson(outputCurrent?.children) === stableJson(expectedChildren)) return [];
  return ["source current event children do not link exactly to the first added event"];
}

function validateExtension(
  source: ExchangeArtifactObservation,
  candidate: ExchangeArtifactObservation,
  expected: ExchangeExpectedExtension,
): ExtensionValidationResult {
  const sourceHistory = source.history;
  const candidateHistory = candidate.history;
  if (sourceHistory === null || candidateHistory === null || candidate.document === null) {
    return {
      issues: ["source and output must both retain native History"],
      addedEventIds: [],
      addedStateIds: [],
    };
  }
  const sourceEventIds = new Set(sourceHistory.events.map((event) => event.id));
  const sourceStateIds = new Set(sourceHistory.states.map((state) => state.stateId));
  const addedEvents = candidateHistory.events.filter((event) => !sourceEventIds.has(event.id));
  const addedStates = candidateHistory.states.filter((state) => !sourceStateIds.has(state.stateId));
  const expectedAddedEvents = expected.addedEvents ?? 1;
  const expectedAddedStates = expected.addedStates ?? expectedAddedEvents;
  const retainedEventIds = new Set(candidateHistory.events.map((event) => event.id));
  const retainedStateIds = new Set(candidateHistory.states.map((state) => state.stateId));
  const addedStateIdSet = new Set(addedStates.map((state) => state.stateId));
  const firstAddedId = addedEvents.find(
    (event) => event.parents.length === 1 && event.parents[0] === sourceHistory.currentEventId,
  )?.id;
  const issues = [
    ...countExpectationIssue("events", expectedAddedEvents, addedEvents.length),
    ...countExpectationIssue("states", expectedAddedStates, addedStates.length),
    ...missingRetainedIssues("event", sourceEventIds, retainedEventIds),
    ...missingRetainedIssues("state", sourceStateIds, retainedStateIds),
    ...extensionChainIssues(sourceHistory, candidateHistory, addedEvents, addedStateIdSet),
    ...currentEventChildrenIssues(sourceHistory, candidateHistory, firstAddedId),
    ...extensionExpectationIssues(candidateHistory, candidate.document, expected),
  ];
  return {
    issues,
    addedEventIds: addedEvents.map((event) => event.id),
    addedStateIds: addedStates.map((state) => state.stateId),
  };
}

function buildExtensionAllowances(
  source: ExchangeArtifactObservation,
  addedEventIds: readonly string[],
  addedStateIds: readonly string[],
  supplied: readonly ExchangeDifferenceAllowance[] | undefined,
): readonly ExchangeDifferenceAllowance[] {
  const allowances: ExchangeDifferenceAllowance[] = [...(supplied ?? [])];
  const paths = [
    ...addedEventIds.map((id) => `history.events[id:${id}]`),
    ...addedStateIds.map((id) => `history.states[id:${id}]`),
    `history.currentEventId`,
    `history.currentStateId`,
  ];
  paths.push("current.document.metadata.snapgene.blockOrder*");
  if (source.history !== null) {
    const currentId = source.history.currentEventId;
    paths.push(`history.events[id:${currentId}].children*`);
    paths.push(
      `history.events[id:${currentId}].operation.parameters.snapgene.attributes.resurrectable`,
    );
    paths.push(`history.events[id:${currentId}].operation.parameters.snapgene.lowercaseRanges`);
    paths.push(`history.events[id:${currentId}].operation.parameters.snapgene.spans`);
    paths.push(`history.branches[id:${source.history.currentBranchId}].headEventId`);
  }
  allowances.push({
    kind: "intended-extension",
    paths,
    description:
      "Supported extension adds one linked event/state snapshot and advances current identity",
    evidence: "extension structure validation",
  });
  allowances.push({
    kind: "intended-current-change",
    paths: ["current.document.residues"],
    description: "Supported extension updates current document residues",
    evidence: "extension structure validation",
  });
  return allowances;
}

function evaluateExtensionStage(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  const validation = validateExtension(source, output, spec.expectedExtension ?? {});
  addCheck(
    state,
    "extension-structure",
    validation.issues.length === 0 ? "PASS" : "FAIL",
    validation.issues.length === 0
      ? "source prefix retained and one linked extension added"
      : validation.issues.join("; "),
  );
  const allowances = buildExtensionAllowances(
    source,
    validation.addedEventIds,
    validation.addedStateIds,
    spec.allowedDifferences,
  );
  const nativePolicy = spec.nativeInventoryPolicy ?? { mode: "extension" };
  const differences = comparePair(state, source, output, allowances, nativePolicy);
  addCheckForDifferences(state, "extension-transition", differences);
}

function evaluateX0(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  if (spec.requireByteIdentity !== false) checkByteIdentity(state, "byte-identity", source, output);
  const differences = comparePair(
    state,
    source,
    output,
    spec.allowedDifferences ?? [],
    spec.nativeInventoryPolicy ?? { mode: "exact" },
  );
  addCheckForDifferences(state, "open-comparison", differences);
}

function evaluateX1(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  checkByteIdentity(state, "byte-identity", source, output);
  const differences = comparePair(
    state,
    source,
    output,
    spec.allowedDifferences ?? [],
    spec.nativeInventoryPolicy ?? { mode: "exact" },
  );
  addCheckForDifferences(state, "preservation-comparison", differences);
  const reopened = spec.reopen ?? null;
  if (reopened !== null) {
    evaluateReopenCheck(state, "fresh-reopen", source, reopened, spec.expectedWarnings ?? []);
  }
}

function evaluateX2(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  if (spec.requireByteIdentity !== false) checkByteIdentity(state, "byte-identity", source, output);
  const differences = comparePair(
    state,
    source,
    output,
    spec.allowedDifferences ?? [],
    spec.nativeInventoryPolicy ?? { mode: "exact" },
  );
  addCheckForDifferences(state, "independent-inspection", differences);
}

function stepExpectedWarnings(
  spec: ExchangeStageSpec,
  step: ExchangeReferenceSequenceStep,
): readonly ExchangeExpectedWarning[] {
  return [...(spec.expectedWarnings ?? []), ...(step.expectedWarnings ?? [])];
}

function evaluateReferenceStep(
  spec: ExchangeStageSpec,
  step: ExchangeReferenceSequenceStep,
  previous: ExchangeArtifactObservation,
  state: EvaluationState,
): ExchangeArtifactObservation | null {
  const role = `reference:${step.role}`;
  const warnings = stepExpectedWarnings(spec, step);
  const valid = validateArtifact(role, step.observation, warnings, state);
  const requireIdentity =
    step.requireByteIdentity === true ||
    (step.role === "fresh-reopen" && step.requireByteIdentity !== false);
  if (requireIdentity)
    checkByteIdentity(state, `${role}:byte-identity`, previous, step.observation);
  if (!valid) return null;
  const allowances = [...(spec.allowedDifferences ?? []), ...(step.allowedDifferences ?? [])];
  const differences = comparePair(
    state,
    previous,
    step.observation,
    allowances,
    step.nativeInventoryPolicy ?? spec.nativeInventoryPolicy ?? { mode: "semantic" },
  );
  addCheckForDifferences(state, `${role}:transition`, differences);
  if (step.role === "fresh-reopen") {
    const reopen = makeReopenResult(previous, step.observation);
    state.reopen = reopen;
    addCheck(state, "fresh-reopen", reopen.status, reopen.reasons.join("; "));
  }
  return step.observation;
}

function referenceApplicationAvailable(context: ExchangeEvidenceContext): boolean {
  const app = context.referenceApplication;
  if (app.application === "none" || app.version === null || app.version.length === 0) return false;
  if (app.registration === "patched-unregistered") return context.evidenceLevel === "B";
  if (app.registration === "official") {
    return (
      (context.evidenceLevel === "C" || context.evidenceLevel === "D") &&
      app.build !== null &&
      app.build.length > 0
    );
  }
  return false;
}

function requireReferenceApplication(spec: ExchangeStageSpec, state: EvaluationState): boolean {
  if (referenceApplicationAvailable(spec.context)) return true;
  addCheck(
    state,
    "reference-application",
    "BLOCKED",
    "reference application identity is unavailable, unknown or inconsistent with its evidence level",
  );
  state.unverified.push(`${spec.stage}.reference-application`);
  return false;
}

function evaluateX4Single(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  const differences = comparePair(
    state,
    source,
    output,
    spec.allowedDifferences ?? [],
    spec.nativeInventoryPolicy ?? { mode: "semantic" },
  );
  addCheckForDifferences(state, "reference-transition", differences);
  const reopened = spec.reopen ?? null;
  if (reopened !== null) {
    evaluateReopenCheck(state, "fresh-reopen", output, reopened, spec.expectedWarnings ?? []);
  }
}

function checkReferenceOutputConsistency(
  spec: ExchangeStageSpec,
  last: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  if (spec.output === undefined || spec.output === null) return;
  const matched = spec.output.digest.sha256 === last.digest.sha256;
  addCheck(
    state,
    "reference-output-consistency",
    matched ? "PASS" : "FAIL",
    matched
      ? "declared stage output equals the final reference step"
      : "declared stage output differs from the final reference step",
  );
}

function evaluateX4Sequence(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  let previous = source;
  for (const step of spec.referenceSequence ?? []) {
    const next = evaluateReferenceStep(spec, step, previous, state);
    if (next === null) return;
    previous = next;
  }
  checkReferenceOutputConsistency(spec, previous, state);
  if (!hasFreshReopenStep(spec) && spec.reopen !== undefined && spec.reopen !== null) {
    evaluateReopenCheck(state, "fresh-reopen", previous, spec.reopen, spec.expectedWarnings ?? []);
  }
}

function evaluateX4(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  if (!requireReferenceApplication(spec, state)) return;
  if ((spec.referenceSequence ?? []).length === 0) {
    evaluateX4Single(spec, source, output, state);
    return;
  }
  evaluateX4Sequence(spec, source, state);
}

function evaluateX5(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  if (spec.requireByteIdentity !== false) checkByteIdentity(state, "byte-identity", source, output);
  const differences = comparePair(
    state,
    source,
    output,
    spec.allowedDifferences ?? [],
    spec.nativeInventoryPolicy ?? { mode: "exact" },
  );
  addCheckForDifferences(state, "reimport-comparison", differences);
}

function evaluateX6(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  evaluateExtensionStage(spec, source, output, state);
}

function evaluateX7(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  if (!requireReferenceApplication(spec, state)) return;
  if (spec.requireByteIdentity === true) checkByteIdentity(state, "byte-identity", source, output);
  const differences = comparePair(
    state,
    source,
    output,
    spec.allowedDifferences ?? [],
    spec.nativeInventoryPolicy ?? { mode: "semantic" },
  );
  addCheckForDifferences(state, "independent-verification", differences);
  if (spec.reopen !== undefined && spec.reopen !== null) {
    evaluateReopenCheck(state, "fresh-reopen", output, spec.reopen, spec.expectedWarnings ?? []);
  }
}

function isArtifactObservation(value: unknown): value is ExchangeArtifactObservation {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    "digest" in value &&
    "inventory" in value
  );
}

function expectedDocument(
  value: ExchangeArtifactObservation | MoleculeDocument,
): MoleculeDocument | null {
  if (isArtifactObservation(value)) return value.ok ? value.document : null;
  return value;
}

function recoveryTargetState(
  history: HistoryGraph,
  expectation: ExchangeEarlierDocumentExpectation,
): { readonly stateId: string | null; readonly issue: string | null } {
  if (expectation.stateId !== undefined) {
    const exists = history.states.some((state) => state.stateId === expectation.stateId);
    return {
      stateId: exists ? expectation.stateId : null,
      issue: exists ? null : "state is missing",
    };
  }
  if (expectation.eventId !== undefined) {
    const event = history.events.find((entry) => entry.id === expectation.eventId);
    const stateId = event?.outputStateIds[0];
    if (stateId === undefined) return { stateId: null, issue: "event has no output state" };
    const exists = history.states.some((state) => state.stateId === stateId);
    return {
      stateId: exists ? stateId : null,
      issue: exists ? null : "event output state is missing",
    };
  }
  return { stateId: null, issue: "expectation must name stateId or eventId" };
}

function recordMissingRecovery(
  expectation: ExchangeEarlierDocumentExpectation,
  issue: string | null,
  state: EvaluationState,
): void {
  const path = `history.states[id:${expectation.stateId ?? expectation.eventId ?? expectation.label}]`;
  const detail = issue ?? "missing historical association";
  state.acc.addRaw(
    {
      domain: "historical",
      path,
      kind: "removed",
      baseline: expectation.label,
      candidate: null,
      loss: `Earlier document association missing: ${detail}`,
    },
    [],
  );
  addCheck(
    state,
    `earlier-document:${expectation.label}`,
    "FAIL",
    `${expectation.label}: ${detail}`,
  );
}

function recordUnavailableRecovery(
  expectation: ExchangeEarlierDocumentExpectation,
  stateId: string,
  snapshot: HistoryState | undefined,
  state: EvaluationState,
): void {
  const candidate =
    snapshot?.kind === "snapshot" ? snapshot.availability : (snapshot?.kind ?? "missing");
  state.acc.addRaw(
    {
      domain: "historical",
      path: `history.states[id:${stateId}].availability`,
      kind: "changed",
      baseline: "available",
      candidate,
      loss: `Earlier document snapshot ${stateId} is unavailable`,
    },
    [],
  );
  addCheck(
    state,
    `earlier-document:${expectation.label}`,
    "FAIL",
    `${expectation.label}: snapshot ${stateId} is unavailable`,
  );
}

function recordRecoveryComparison(
  spec: ExchangeStageSpec,
  expectation: ExchangeEarlierDocumentExpectation,
  stateId: string,
  expected: MoleculeDocument,
  actual: MoleculeDocument,
  state: EvaluationState,
): void {
  const raw: ExchangeRawDifference[] = [];
  diffSnapshotDocuments(`recovery[${expectation.label}].document`, expected, actual, raw);
  const before = state.acc.differences.length;
  state.acc.addAll(raw, [
    ...(spec.allowedDifferences ?? []),
    ...(expectation.allowedDifferences ?? []),
  ]);
  state.compared = true;
  const failures = state.acc.differences
    .slice(before)
    .filter((entry) => entry.classification === "UNEXPECTED" || entry.classification === "LOSS");
  const id = `earlier-document:${expectation.label}`;
  if (failures.length === 0) {
    addCheck(
      state,
      id,
      "PASS",
      `${expectation.label}: recovered snapshot ${stateId} matches expected document`,
    );
    return;
  }
  addCheck(
    state,
    id,
    "FAIL",
    failures.map((entry) => `${entry.classification} ${entry.path}`).join("; "),
  );
}

function evaluateRecoveryExpectation(
  spec: ExchangeStageSpec,
  expectation: ExchangeEarlierDocumentExpectation,
  history: HistoryGraph,
  state: EvaluationState,
): void {
  const target = recoveryTargetState(history, expectation);
  if (target.stateId === null) {
    recordMissingRecovery(expectation, target.issue, state);
    return;
  }
  const snapshot = history.states.find((entry) => entry.stateId === target.stateId);
  if (snapshot?.kind !== "snapshot" || snapshot.availability !== "available") {
    recordUnavailableRecovery(expectation, target.stateId, snapshot, state);
    return;
  }
  const expected = expectedDocument(expectation.expected);
  if (expected === null) {
    addCheck(
      state,
      `earlier-document:${expectation.label}`,
      "FAIL",
      `${expectation.label}: expected earlier document is unavailable or invalid`,
    );
    return;
  }
  recordRecoveryComparison(spec, expectation, target.stateId, expected, snapshot.document, state);
}

function evaluateX8(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  const differences = comparePair(
    state,
    source,
    output,
    spec.allowedDifferences ?? [],
    spec.nativeInventoryPolicy ?? { mode: "exact" },
  );
  addCheckForDifferences(state, "current-document-comparison", differences);
  const expectations = spec.earlierDocuments ?? [];
  if (expectations.length === 0) {
    addCheck(state, "earlier-documents", "BLOCKED", "earlier documents were not supplied");
    state.unverified.push(`${spec.stage}.earlier-documents`);
    return;
  }
  if (output.history === null) {
    addCheck(state, "earlier-documents", "FAIL", "output retains no native History graph");
    return;
  }
  for (const expectation of expectations) {
    evaluateRecoveryExpectation(spec, expectation, output.history, state);
  }
}

function evaluateStageBranch(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  switch (spec.stage) {
    case "X0":
      evaluateX0(spec, source, output, state);
      return;
    case "X1":
      evaluateX1(spec, source, output, state);
      return;
    case "X2":
      evaluateX2(spec, source, output, state);
      return;
    case "X3":
      evaluateExtensionStage(spec, source, output, state);
      return;
    case "X4":
      evaluateX4(spec, source, output, state);
      return;
    case "X5":
      evaluateX5(spec, source, output, state);
      return;
    case "X6":
      evaluateX6(spec, source, output, state);
      return;
    case "X7":
      evaluateX7(spec, source, output, state);
      return;
    case "X8":
      evaluateX8(spec, source, output, state);
      return;
  }
}

function genericReopenCheck(
  spec: ExchangeStageSpec,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): void {
  if (spec.stage === "X1" || spec.stage === "X4" || spec.stage === "X7") return;
  if (spec.reopen === undefined || spec.reopen === null) return;
  evaluateReopenCheck(state, "reopen", output, spec.reopen, spec.expectedWarnings ?? []);
}

function deriveStageStatus(
  state: EvaluationState,
  overrideStatus?: { readonly status: ExchangeStatus; readonly reason: string },
): ExchangeStatus {
  if (overrideStatus !== undefined) return overrideStatus.status;
  const hasFail =
    state.checks.some((check) => check.status === "FAIL") ||
    state.acc.discrepancies.length > 0 ||
    state.warnings.unexpected.length > 0 ||
    state.acc.informationLoss.length > 0;
  if (hasFail) return "FAIL";
  if (state.checks.some((check) => check.status === "BLOCKED")) return "BLOCKED";
  return "PASS";
}

function collectStageReasons(
  state: EvaluationState,
  overrideStatus?: { readonly status: ExchangeStatus; readonly reason: string },
): readonly string[] {
  const reasons: string[] = [];
  if (overrideStatus !== undefined) reasons.push(overrideStatus.reason);
  for (const check of state.checks) {
    if (check.status !== "PASS") reasons.push(`${check.id}: ${check.detail}`);
  }
  reasons.push(...state.reasons);
  if (reasons.length === 0) reasons.push("all required stage checks passed");
  return reasons;
}

function emptyComparisonSummary(): ExchangeComparisonSummary {
  const status: ExchangeComparisonStatus = "NOT_AVAILABLE";
  return {
    status,
    differenceCount: 0,
    unresolvedCount: 0,
    normalizedCount: 0,
    intendedCount: 0,
    lossCount: 0,
  };
}

function comparisonSummary(
  state: EvaluationState,
  domain: "current-or-native" | "historical",
): ExchangeComparisonSummary {
  if (!state.compared) return emptyComparisonSummary();
  return state.acc.summary(domain);
}

function digestOf(observation: ExchangeArtifactObservation | null): ExchangeDigest | null {
  if (observation === null) return null;
  return observation.digest;
}

function documentFingerprintOf(observation: ExchangeArtifactObservation | null): string | null {
  if (observation === null) return null;
  return observation.documentFingerprint;
}

function historyFingerprintOf(observation: ExchangeArtifactObservation | null): string | null {
  if (observation === null) return null;
  return observation.historyFingerprint;
}

function runtimeRevisionOf(observation: ExchangeArtifactObservation | null): number | null {
  if (observation === null) return null;
  return observation.runtimeRevision;
}

function runtimeTreeOf(observation: ExchangeArtifactObservation | null): RuntimeTreeSummary | null {
  if (observation === null) return null;
  return observation.runtimeTree;
}

function inventoryOf(
  observation: ExchangeArtifactObservation | null,
): NativeRecordInventory | null {
  if (observation === null) return null;
  return observation.inventory;
}

function countsOf(observation: ExchangeArtifactObservation | null): ExchangeGraphCounts | null {
  if (observation === null) return null;
  return observation.counts;
}

function snapshotsOf(
  observation: ExchangeArtifactObservation | null,
): SnapshotAvailabilitySummary | null {
  if (observation === null) return null;
  return observation.snapshotAvailability;
}

function stageNameOf(spec: ExchangeStageSpec): string {
  if (spec.name !== undefined) return spec.name;
  return STAGE_NAMES[spec.stage];
}

function inputLineageOf(spec: ExchangeStageSpec): readonly ExchangeLineageEntry[] {
  if (spec.lineage === undefined) return [];
  return [...spec.lineage];
}

function notesOf(state: EvaluationState): readonly string[] {
  return [...state.notes];
}

function finishResult(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation | null,
  output: ExchangeArtifactObservation | null,
  state: EvaluationState,
  overrideStatus?: { readonly status: ExchangeStatus; readonly reason: string },
): ExchangeStageResult {
  return {
    stage: spec.stage,
    name: stageNameOf(spec),
    status: deriveStageStatus(state, overrideStatus),
    statusReasons: collectStageReasons(state, overrideStatus),
    sourceDigest: digestOf(source),
    outputDigest: digestOf(output),
    sourceDocumentFingerprint: documentFingerprintOf(source),
    outputDocumentFingerprint: documentFingerprintOf(output),
    sourceHistoryFingerprint: historyFingerprintOf(source),
    outputHistoryFingerprint: historyFingerprintOf(output),
    runtimeRevision: {
      source: runtimeRevisionOf(source),
      output: runtimeRevisionOf(output),
    },
    runtimeTree: {
      source: runtimeTreeOf(source),
      output: runtimeTreeOf(output),
    },
    referenceApplication: spec.context.referenceApplication,
    environment: spec.context.environment,
    evidenceLevel: spec.context.evidenceLevel,
    evidenceContext: spec.context.description,
    officialVerified: isOfficialReferenceVerified(spec.context),
    inputLineage: inputLineageOf(spec),
    nativeRecordInventory: {
      source: inventoryOf(source),
      output: inventoryOf(output),
    },
    eventRelationshipCounts: {
      source: countsOf(source),
      output: countsOf(output),
    },
    snapshotAvailability: {
      source: snapshotsOf(source),
      output: snapshotsOf(output),
    },
    currentComparison: comparisonSummary(state, "current-or-native"),
    historicalComparison: comparisonSummary(state, "historical"),
    warnings: {
      expected: [...state.warnings.expected],
      unexpected: [...state.warnings.unexpected],
    },
    normalizations: [...state.acc.normalizations],
    acceptedChanges: [...state.acc.acceptedChanges],
    informationLoss: [...state.acc.informationLoss],
    reopen: state.reopen,
    checks: [...state.checks],
    differences: [...state.acc.differences],
    discrepancies: [...state.acc.discrepancies],
    unverifiedFields: unverifiedFieldsForContext(spec.context, state.unverified),
    notes: notesOf(state),
  };
}

function finalizeEvaluatedStage(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  state: EvaluationState,
): ExchangeStageResult {
  genericReopenCheck(spec, output, state);
  if (spec.lineageBaseline !== undefined && spec.lineageBaseline !== null) {
    recordCumulativeLosses(spec.lineageBaseline, source, output, state.acc);
  }
  addCheckForDifferences(state, "comparisons", state.acc.discrepancies);
  if (state.acc.informationLoss.length === 0) {
    addCheck(state, "preservation", "PASS", "no information loss detected");
  } else {
    const losses = state.acc.informationLoss
      .slice(0, 8)
      .map((entry) => `${entry.origin}:${entry.path}`)
      .join(", ");
    addCheck(state, "preservation", "FAIL", `information loss: ${losses}`);
  }
  collectWarningCheck(state);
  return finishResult(spec, source, output, state);
}

function explicitAvailabilityResult(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation | null,
  output: ExchangeArtifactObservation | null,
  state: EvaluationState,
): ExchangeStageResult | null {
  if (spec.availability === "not-run") {
    state.unverified.push(`${spec.stage}.not-run`);
    return finishResult(spec, source, output, state, {
      status: "NOT_RUN",
      reason: spec.notRunReason ?? "stage was explicitly not run",
    });
  }
  if (spec.availability === "blocked") {
    state.unverified.push(`${spec.stage}.blocked`);
    return finishResult(spec, source, output, state, {
      status: "BLOCKED",
      reason: spec.blockedReason ?? "stage is blocked by unavailable evidence",
    });
  }
  return null;
}

function missingEvidenceResult(
  spec: ExchangeStageSpec,
  source: ExchangeArtifactObservation | null,
  output: ExchangeArtifactObservation | null,
  state: EvaluationState,
): ExchangeStageResult | null {
  const missing = missingRequiredObservations(spec, source, output);
  if (missing.length === 0) return null;
  for (const name of missing) state.unverified.push(`${spec.stage}.${name}`);
  addCheck(state, "evidence", "BLOCKED", `missing required evidence: ${missing.join(", ")}`);
  return finishResult(spec, source, output, state);
}

export function evaluateExchangeStage(spec: ExchangeStageSpec): ExchangeStageResult {
  const state = createState(spec);
  const source = spec.source;
  const output = resolveOutputObservation(spec);
  const unavailable = explicitAvailabilityResult(spec, source, output, state);
  if (unavailable !== null) return unavailable;
  const missing = missingEvidenceResult(spec, source, output, state);
  if (missing !== null) return missing;
  if (source === null || output === null) {
    addCheck(state, "evidence", "BLOCKED", "required artifact observation is absent");
    return finishResult(spec, source, output, state);
  }
  const expectedWarnings = spec.expectedWarnings ?? [];
  const sourceValid = validateArtifact("source", source, expectedWarnings, state);
  const outputValid = validateArtifact("output", output, expectedWarnings, state);
  if (!sourceValid || !outputValid) {
    collectWarningCheck(state);
    return finishResult(spec, source, output, state);
  }
  checkPredecessor(spec, source, state);
  evaluateStageBranch(spec, source, output, state);
  return finalizeEvaluatedStage(spec, source, output, state);
}

function scenarioAggregateStatus(results: readonly ExchangeStageResult[]): ExchangeStatus {
  if (results.length === 0) return "NOT_RUN";
  if (results.some((result) => result.status === "FAIL")) return "FAIL";
  if (results.some((result) => result.status === "BLOCKED")) return "BLOCKED";
  if (results.some((result) => result.status === "NOT_RUN")) return "NOT_RUN";
  return "PASS";
}

function scenarioStageOrder(spec: ExchangeStageSpec): number {
  const index = EXCHANGE_STAGES.indexOf(spec.stage);
  return index === -1 ? EXCHANGE_STAGES.length : index;
}

function scenarioBlockedSpec(
  spec: ExchangeStageSpec,
  results: readonly ExchangeStageResult[],
): ExchangeStageSpec | null {
  for (const dependency of spec.dependsOn ?? []) {
    const result = results.find((entry) => entry.stage === dependency);
    if (result === undefined || result.status !== "PASS") {
      return {
        ...spec,
        availability: "blocked",
        blockedReason: `upstream ${dependency} status is ${result?.status ?? "MISSING"}`,
      };
    }
  }
  return null;
}

function appendOutputLineage(lineage: ExchangeLineageEntry[], result: ExchangeStageResult): void {
  if (result.outputDigest === null) return;
  lineage.push({
    role: `${result.stage} output`,
    stage: result.stage,
    digest: result.outputDigest,
    documentFingerprint: result.outputDocumentFingerprint,
    historyFingerprint: result.outputHistoryFingerprint,
    revision: result.runtimeRevision.output,
  });
}

function evaluateScenarioStage(
  spec: ExchangeStageSpec,
  results: readonly ExchangeStageResult[],
  lineage: readonly ExchangeLineageEntry[],
  lineageBaseline: ExchangeArtifactObservation | null | undefined,
): ExchangeStageResult {
  const blocked = scenarioBlockedSpec(spec, results);
  if (blocked !== null) return evaluateExchangeStage(blocked);
  const stageSpec: ExchangeStageSpec = {
    ...spec,
    lineage: [...lineage, ...(spec.lineage ?? [])],
    ...(spec.lineageBaseline === undefined ? { lineageBaseline: lineageBaseline ?? null } : {}),
  };
  return evaluateExchangeStage(stageSpec);
}

export function runExchangeScenario(scenario: ExchangeScenarioSpec): ExchangeScenarioReport {
  const ordered = [...scenario.stages].sort(
    (left, right) => scenarioStageOrder(left) - scenarioStageOrder(right),
  );
  const results: ExchangeStageResult[] = [];
  const lineage: ExchangeLineageEntry[] = [];
  if (scenario.lineageBaseline !== undefined && scenario.lineageBaseline !== null) {
    lineage.push(lineageEntry("master", "origin", scenario.lineageBaseline));
  }
  for (const spec of ordered) {
    const result = evaluateScenarioStage(spec, results, lineage, scenario.lineageBaseline);
    results.push(result);
    appendOutputLineage(lineage, result);
  }
  const unverified = new Set<string>();
  if (results.length === 0) {
    for (const field of unverifiedFieldsForContext(scenario.context, ["scenario.empty"])) {
      unverified.add(field);
    }
  }
  for (const result of results) {
    for (const field of result.unverifiedFields) unverified.add(field);
  }
  return {
    context: scenario.context,
    results,
    status: scenarioAggregateStatus(results),
    unverifiedFields: Array.from(unverified).sort(),
  };
}
