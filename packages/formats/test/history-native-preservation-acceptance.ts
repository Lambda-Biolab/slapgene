/**
 * Test-only acceptance harness and PRESERVE-2 execution adapter for configured
 * private preservation evidence.
 *
 * Private artifacts are named only through an environment-configured manifest
 * outside tracked tests. The loader hash-verifies every selected artifact; the
 * PRESERVE-2 adapter drives the production controlled candidate builder and
 * reports structured internal-readback evidence without claiming independent
 * reference acceptance.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

import {
  stableJson,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
} from "@slapgene/core";

import { diagnostic, fail, succeed, type CodecResult } from "../src/diagnostics.js";
import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { nativeHistoryProfiles } from "../src/history-snapgene-profiles.js";
import { nativeHistoryWriter } from "../src/history-snapgene-writer.js";
import { parseSnapGeneDna } from "../src/snapgene.js";

export const PRESERVATION_ACCEPTANCE_MANIFEST_ENV =
  "SLAPGENE_NATIVE_PRESERVATION_ACCEPTANCE_MANIFEST";

const CODE = Object.freeze({
  manifest: "test.preservation-acceptance.manifest",
  preserve2: "test.preservation-acceptance.preserve2",
});

interface PrivateAcceptanceArtifactRecord {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly classification: string;
}

export interface PrivateAcceptanceArtifact {
  readonly path: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly classification: string;
  readonly bytes: Uint8Array;
}

export interface PrivatePreservationAcceptanceManifest {
  readonly schemaVersion: 1;
  readonly classification: string;
  readonly actualReturnedColdClose: PrivateAcceptanceArtifact;
  readonly metadataAction: {
    readonly input: PrivateAcceptanceArtifact;
    readonly control: {
      readonly noopImmediateSave: PrivateAcceptanceArtifact;
      readonly coldClose: PrivateAcceptanceArtifact;
      readonly reopenCopyAfterExitRewrite: PrivateAcceptanceArtifact;
    };
    readonly action: {
      readonly immediateSave: PrivateAcceptanceArtifact;
      readonly coldClose: PrivateAcceptanceArtifact;
      readonly reopenCopyAfterExitRewrite: PrivateAcceptanceArtifact;
    };
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return asRecord(value) !== null;
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function manifestString(record: Record<string, unknown>, field: string, label: string): string {
  const value = record[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must declare a non-empty ${field}`);
  }
  return value;
}

function manifestSha256(record: Record<string, unknown>, label: string): string {
  const value = manifestString(record, "sha256", label);
  if (!/^[0-9a-f]{64}$/u.test(value)) {
    throw new Error(`${label} must declare a lowercase SHA-256`);
  }
  return value;
}

function manifestByteLength(record: Record<string, unknown>, label: string): number {
  const value = record["bytes"];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must declare a non-negative byte length`);
  }
  return value;
}

function manifestArtifactRecord(value: unknown, label: string): PrivateAcceptanceArtifactRecord {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return {
    path: manifestString(value, "path", label),
    sha256: manifestSha256(value, label),
    bytes: manifestByteLength(value, label),
    classification: manifestString(value, "classification", label),
  };
}

function verifyArtifact(
  record: PrivateAcceptanceArtifactRecord,
  manifestDirectory: string,
  label: string,
): PrivateAcceptanceArtifact {
  const target = isAbsolute(record.path) ? record.path : resolve(manifestDirectory, record.path);
  const data = new Uint8Array(readFileSync(target));
  if (data.length !== record.bytes) {
    throw new Error(
      `${label} byte length mismatch: declared ${String(record.bytes)}, observed ${String(data.length)}`,
    );
  }
  const actualHash = sha256Bytes(data);
  if (actualHash !== record.sha256) {
    throw new Error(`${label} SHA-256 mismatch: declared ${record.sha256}, observed ${actualHash}`);
  }
  return {
    path: target,
    sha256: record.sha256,
    byteLength: data.length,
    classification: record.classification,
    bytes: data,
  };
}

function manifestStage(
  record: Record<string, unknown>,
  key: string,
  manifestDirectory: string,
  label: string,
): PrivateAcceptanceArtifact {
  const raw = record[key];
  const artifact = manifestArtifactRecord(raw, `${label}.${key}`);
  return verifyArtifact(artifact, manifestDirectory, `${label}.${key}`);
}

export function loadPrivatePreservationAcceptanceManifest(
  manifestPath: string,
): PrivatePreservationAcceptanceManifest {
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!isRecord(parsed)) throw new Error("Manifest root must be an object");
  if (parsed["schema_version"] !== 1) throw new Error("Manifest schema_version must be 1");
  if (parsed["classification"] !== "authorized-private-acceptance-evidence") {
    throw new Error("Manifest classification must be authorized-private-acceptance-evidence");
  }
  const manifestDirectory = dirname(resolve(manifestPath));
  const returned = manifestArtifactRecord(
    parsed["actual_returned_cold_close"],
    "actual_returned_cold_close",
  );
  const metadataAction = asRecord(parsed["metadata_action"]);
  if (metadataAction === null) throw new Error("Manifest metadata_action must be an object");
  const input = manifestArtifactRecord(metadataAction["input"], "metadata_action.input");
  const control = asRecord(metadataAction["control"]);
  if (control === null) throw new Error("Manifest metadata_action.control must be an object");
  const action = asRecord(metadataAction["action"]);
  if (action === null) throw new Error("Manifest metadata_action.action must be an object");
  return {
    schemaVersion: 1,
    classification: "authorized-private-acceptance-evidence",
    actualReturnedColdClose: verifyArtifact(
      returned,
      manifestDirectory,
      "actual_returned_cold_close",
    ),
    metadataAction: {
      input: verifyArtifact(input, manifestDirectory, "metadata_action.input"),
      control: {
        noopImmediateSave: manifestStage(
          control,
          "noop_immediate_save",
          manifestDirectory,
          "metadata_action.control",
        ),
        coldClose: manifestStage(
          control,
          "cold_close",
          manifestDirectory,
          "metadata_action.control",
        ),
        reopenCopyAfterExitRewrite: manifestStage(
          control,
          "reopen_copy_after_exit_rewrite",
          manifestDirectory,
          "metadata_action.control",
        ),
      },
      action: {
        immediateSave: manifestStage(
          action,
          "immediate_save",
          manifestDirectory,
          "metadata_action.action",
        ),
        coldClose: manifestStage(action, "cold_close", manifestDirectory, "metadata_action.action"),
        reopenCopyAfterExitRewrite: manifestStage(
          action,
          "reopen_copy_after_exit_rewrite",
          manifestDirectory,
          "metadata_action.action",
        ),
      },
    },
  };
}

function productionInsertProfile(position: number, base: string) {
  const family = nativeHistoryProfiles.NATIVE_HISTORY_PROFILE_REGISTRY.find(
    (entry) => entry.family === "insert-literal-base",
  );
  if (family === undefined) {
    throw new RangeError("Production insert-literal-base profile family is missing");
  }
  return nativeHistoryProfiles.createControlledHistoryOperationProfile({
    profile: family.profile,
    operationLabel: "insert",
    representation:
      nativeHistoryProfiles.CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
    edit: { kind: "insert", position, base },
  });
}

function parseBoundSource(
  bytes: Uint8Array,
  options: { readonly documentId: string; readonly revision: number; readonly name: string },
): CodecResult<{
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
  readonly source: ReturnType<typeof nativeHistoryWriter.bindNativeHistorySource>;
}> {
  const document = parseSnapGeneDna(bytes, options);
  if (!document.ok) {
    return fail([
      diagnostic(
        CODE.preserve2,
        "$.source.bytes",
        `Source parse failed: ${document.diagnostics.map((entry) => entry.message).join("; ")}`,
      ),
    ]);
  }
  const history = decodeSnapgeneNativeDocumentHistory(document.value);
  if (!history.ok || history.value === null) {
    return fail([
      diagnostic(CODE.preserve2, "$.source.history", "Source does not decode native History"),
    ]);
  }
  try {
    return succeed({
      document: document.value,
      history: history.value,
      source: nativeHistoryWriter.bindNativeHistorySource(bytes, document.value, history.value),
    });
  } catch (error) {
    return fail([
      diagnostic(
        CODE.preserve2,
        "$.source",
        `Source binding failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    ]);
  }
}

function parseCandidate(
  bytes: Uint8Array,
  options: { readonly documentId: string; readonly revision: number; readonly name: string },
): CodecResult<{ readonly document: MoleculeDocument; readonly history: HistoryGraph }> {
  const document = parseSnapGeneDna(bytes, options);
  if (!document.ok) {
    return fail([diagnostic(CODE.preserve2, "$.candidate.bytes", "Candidate parse failed")]);
  }
  const history = decodeSnapgeneNativeDocumentHistory(document.value);
  if (!history.ok || history.value === null) {
    return fail([
      diagnostic(CODE.preserve2, "$.candidate.history", "Candidate does not decode native History"),
    ]);
  }
  return succeed({ document: document.value, history: history.value });
}

interface PacketSpan {
  readonly type: number;
  readonly payload: Uint8Array;
}

function packetSpans(bytes: Uint8Array): readonly PacketSpan[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const spans: PacketSpan[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const type = bytes[offset] as number;
    const length = view.getUint32(offset + 1, false);
    const start = offset + 5;
    const end = start + length;
    spans.push({ type, payload: bytes.subarray(start, end) });
    offset = end;
  }
  return spans;
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function nodePacketIds(bytes: Uint8Array): readonly number[] {
  return packetSpans(bytes)
    .filter((span) => span.type === 0x0b)
    .map((span) =>
      new DataView(span.payload.buffer, span.payload.byteOffset, span.payload.byteLength).getUint32(
        0,
        false,
      ),
    );
}

function eventNodeAttributes(
  event: HistoryGraph["events"][number],
): Record<string, unknown> | null {
  const snapgene = event.operation.parameters["snapgene"];
  if (typeof snapgene !== "object" || snapgene === null || Array.isArray(snapgene)) return null;
  const attributes = (snapgene as Record<string, unknown>)["attributes"];
  if (typeof attributes !== "object" || attributes === null || Array.isArray(attributes))
    return null;
  return { ...(attributes as Record<string, unknown>) };
}

function availableSnapshotDocument(
  history: HistoryGraph,
  stateId: string,
): MoleculeDocument | null {
  const state = history.states.find((candidate) => candidate.stateId === stateId);
  return state?.kind === "snapshot" && state.availability === "available" ? state.document : null;
}

function sameJson(left: unknown, right: unknown): boolean {
  return stableJson(left) === stableJson(right);
}

function sourceDocumentFieldsMatch(
  expected: MoleculeDocument,
  actual: MoleculeDocument,
  includeName = true,
): boolean {
  const checks = [
    expected.documentId === actual.documentId,
    !includeName || expected.name === actual.name,
    expected.revision === actual.revision,
    expected.molecule === actual.molecule,
    expected.topology === actual.topology,
    expected.strandedness === actual.strandedness,
    expected.residues === actual.residues,
    sameJson(expected.features, actual.features),
    sameJson(expected.primers, actual.primers),
    sameJson(expected.metadata["properties"], actual.metadata["properties"]),
  ];
  return checks.every(Boolean);
}

function priorEventShapeIssue(
  event: HistoryGraph["events"][number],
  retained: HistoryGraph["events"][number],
): string | null {
  const matches = [
    retained.operation.label === event.operation.label,
    sameJson(retained.parents, event.parents),
    sameJson(retained.inputs, event.inputs),
    sameJson(retained.outputStateIds, event.outputStateIds),
    retained.revision === event.revision,
  ].every(Boolean);
  return matches ? null : `Candidate changed prior event ${event.id}`;
}

function priorEventAttributesIssue(
  event: HistoryGraph["events"][number],
  retained: HistoryGraph["events"][number],
  source: HistoryGraph,
  newNodeId: number,
): string | null {
  const expectedChildren =
    event.id === source.currentEventId
      ? [`snapgene:native:event:${String(newNodeId)}`]
      : event.children;
  if (!sameJson(retained.children, expectedChildren)) {
    return `Candidate changed prior event ${event.id} relationships`;
  }
  const sourceAttributes = eventNodeAttributes(event);
  const expectedAttributes =
    event.id === source.currentEventId && sourceAttributes !== null
      ? { ...sourceAttributes, resurrectable: "1" }
      : sourceAttributes;
  return sameJson(eventNodeAttributes(retained), expectedAttributes)
    ? null
    : `Candidate changed prior event ${event.id} node attributes`;
}

function priorEventPairIssue(
  event: HistoryGraph["events"][number],
  retained: HistoryGraph["events"][number] | undefined,
  source: HistoryGraph,
  newNodeId: number,
): string | null {
  if (retained === undefined) return `Candidate lost event ${event.id}`;
  return (
    priorEventShapeIssue(event, retained) ??
    priorEventAttributesIssue(event, retained, source, newNodeId)
  );
}

function priorEventIssue(
  source: HistoryGraph,
  candidate: HistoryGraph,
  newNodeId: number,
): string | null {
  if (candidate.events.length !== source.events.length + 1) {
    return "Candidate event count is not source events plus one";
  }
  const candidateById = new Map(candidate.events.map((event) => [event.id, event]));
  const issues = source.events.map((event) =>
    priorEventPairIssue(event, candidateById.get(event.id), source, newNodeId),
  );
  return issues.find((issue): issue is string => issue !== null) ?? null;
}

function priorStateIssue(
  source: HistoryGraph,
  candidate: HistoryGraph,
  sourceDocument: MoleculeDocument,
): string | null {
  const sourceStateIds = new Set(source.states.map((state) => state.stateId));
  if (candidate.states.length !== source.states.length + 1) {
    return "Candidate state count is not source states plus one";
  }
  for (const state of source.states) {
    if (!candidate.states.some((entry) => entry.stateId === state.stateId)) {
      return `Candidate lost prior state ${state.stateId}`;
    }
    const expectedDocument =
      state.stateId === source.currentStateId
        ? sourceDocument
        : availableSnapshotDocument(source, state.stateId);
    const actualDocument = availableSnapshotDocument(candidate, state.stateId);
    if (
      expectedDocument === null ||
      actualDocument === null ||
      !sourceDocumentFieldsMatch(
        expectedDocument,
        actualDocument,
        state.stateId !== source.currentStateId,
      )
    ) {
      return `Candidate changed prior state ${state.stateId} snapshot fields`;
    }
  }
  if (sourceStateIds.size !== source.states.length) return "Source History has duplicate state IDs";
  return null;
}

function packetPairIssue(
  index: number,
  source: PacketSpan,
  candidate: PacketSpan | undefined,
): string | null {
  if (candidate === undefined || candidate.type !== source.type) {
    return `Candidate packet ${String(index)} type or order changed`;
  }
  const regenerated = source.type === 0x00 || source.type === 0x07;
  if (regenerated || bytesEqual(candidate.payload, source.payload)) return null;
  return `Candidate packet ${String(index)} payload changed`;
}

function appendedNodeIssue(
  candidate: readonly PacketSpan[],
  priorCurrentNodeId: number,
): string | null {
  const appended = candidate[candidate.length - 1];
  if (appended === undefined || appended.type !== 0x0b) {
    return "Candidate does not append a 0x0b node packet";
  }
  const appendedId = new DataView(
    appended.payload.buffer,
    appended.payload.byteOffset,
    appended.payload.byteLength,
  ).getUint32(0, false);
  return appendedId === priorCurrentNodeId
    ? null
    : `Candidate appended node ID ${String(appendedId)} is not the prior current node ${String(priorCurrentNodeId)}`;
}

function priorNodeIdsIssue(sourceBytes: Uint8Array, candidateBytes: Uint8Array): string | null {
  const sourceIds = nodePacketIds(sourceBytes);
  const candidateIds = nodePacketIds(candidateBytes);
  const preserved = sourceIds.every((id, index) => candidateIds[index] === id);
  return preserved ? null : "Candidate changed retained prior node packet IDs";
}

function packetObligationIssue(
  sourceBytes: Uint8Array,
  candidateBytes: Uint8Array,
  priorCurrentNodeId: number,
): string | null {
  const source = packetSpans(sourceBytes);
  const candidate = packetSpans(candidateBytes);
  if (candidate.length !== source.length + 1) {
    return "Candidate packet count is not source packets plus one appended node";
  }
  const pairIssues = source.map((packet, index) =>
    packetPairIssue(index, packet, candidate[index]),
  );
  const pairIssue = pairIssues.find((issue): issue is string => issue !== null);
  if (pairIssue !== undefined) return pairIssue;
  return (
    appendedNodeIssue(candidate, priorCurrentNodeId) ??
    priorNodeIdsIssue(sourceBytes, candidateBytes)
  );
}

function insertBase(residues: string, position: number, base: string): string {
  return `${residues.slice(0, position)}${base}${residues.slice(position)}`;
}

export interface Preserve2ExecutionEvidence {
  readonly level: "PRESERVE-2";
  readonly profile: string;
  readonly source: {
    readonly bytesSha256: string;
    readonly byteLength: number;
    readonly documentId: string;
    readonly revision: number;
    readonly name: string;
    readonly residues: string;
    readonly eventIds: readonly string[];
    readonly stateIds: readonly string[];
    readonly currentEventId: string;
    readonly currentStateId: string;
    readonly nodePacketIds: readonly number[];
  };
  readonly candidate: {
    readonly bytesSha256: string;
    readonly byteLength: number;
    readonly revision: number;
    readonly residues: string;
    readonly eventIds: readonly string[];
    readonly stateIds: readonly string[];
    readonly currentEventId: string;
    readonly currentStateId: string;
    readonly nodePacketIds: readonly number[];
  };
  readonly retainedEventsPreserved: boolean;
  readonly priorSnapshotsPreserved: boolean;
  readonly packetObligationsPreserved: boolean;
  readonly notesPacketPreserved: boolean;
  readonly newEvent: {
    readonly id: string;
    readonly stateId: string;
    readonly label: string;
    readonly parentEventId: string;
    readonly inputStateId: string;
    readonly operationSummary: Readonly<Record<string, string>>;
  };
  readonly newState: {
    readonly stateId: string;
    readonly residues: string;
    readonly revision: number;
    readonly documentFieldsPreserved: boolean;
  };
  readonly productionBuilderEvidence: ReturnType<
    typeof nativeHistoryWriter.emitControlledHistoryCandidateForProfile
  > extends CodecResult<infer Emission>
    ? Emission extends { readonly evidence: infer Evidence }
      ? Evidence
      : never
    : never;
  readonly internalReadback: "verified";
  readonly referenceAcceptance: {
    readonly accepted: false;
    readonly status: "internal-readback-only";
    readonly detail: string;
  };
}

export interface Preserve2ExecutionResult {
  readonly bytes: Uint8Array;
  readonly evidence: Preserve2ExecutionEvidence;
}

export interface Preserve2ContinuationInput {
  readonly bytes: Uint8Array;
  readonly documentId: string;
  readonly revision: number;
  readonly name: string;
  readonly position: number;
  readonly base: string;
}

type ParsedBoundSource = Extract<
  ReturnType<typeof parseBoundSource>,
  { readonly ok: true }
>["value"];
type EmittedControlledCandidate = Extract<
  ReturnType<typeof nativeHistoryWriter.emitControlledHistoryCandidateForProfile>,
  { readonly ok: true }
>["value"];

interface PreparedPreserve2Run {
  readonly input: Preserve2ContinuationInput;
  readonly source: ParsedBoundSource;
  readonly profile: ReturnType<typeof productionInsertProfile>;
  readonly emitted: EmittedControlledCandidate;
  readonly sourceHash: string;
  readonly candidateDocument: MoleculeDocument;
  readonly candidateHistory: HistoryGraph;
  readonly newNodeId: number;
  readonly expectedResidues: string;
}

function preparePreserve2Run(input: Preserve2ContinuationInput): CodecResult<PreparedPreserve2Run> {
  const parsedSource = parseBoundSource(input.bytes, {
    documentId: input.documentId,
    revision: input.revision,
    name: input.name,
  });
  if (!parsedSource.ok) return parsedSource;
  const source = parsedSource.value;
  const sourceHash = sha256Bytes(input.bytes);
  const sourceCopy = input.bytes.slice();
  const profile = productionInsertProfile(input.position, input.base);
  const emitted = nativeHistoryWriter.emitControlledHistoryCandidateForProfile(
    source.source,
    profile,
  );
  if (!emitted.ok) return emitted;
  if (sha256Bytes(input.bytes) !== sourceHash || !bytesEqual(input.bytes, sourceCopy)) {
    return fail([
      diagnostic(CODE.preserve2, "$.source.bytes", "Candidate builder mutated source bytes"),
    ]);
  }
  const candidateParsed = parseCandidate(emitted.value.bytes, {
    documentId: input.documentId,
    revision: input.revision + 1,
    name: input.name,
  });
  if (!candidateParsed.ok) return candidateParsed;
  const newNodeId = source.history.events.length;
  return succeed({
    input,
    source,
    profile,
    emitted: emitted.value,
    sourceHash,
    candidateDocument: candidateParsed.value.document,
    candidateHistory: candidateParsed.value.history,
    newNodeId,
    expectedResidues: insertBase(source.document.residues, input.position, input.base),
  });
}

function notesPacketPreserved(sourceBytes: Uint8Array, candidateBytes: Uint8Array): boolean {
  const sourceNotes = packetSpans(sourceBytes).filter((span) => span.type === 0x06);
  const candidateNotes = packetSpans(candidateBytes).filter((span) => span.type === 0x06);
  if (sourceNotes.length !== candidateNotes.length) return false;
  return sourceNotes.every((span, index) => {
    const other = candidateNotes[index];
    return other !== undefined && bytesEqual(span.payload, other.payload);
  });
}

interface VerifiedNewEvent {
  readonly event: HistoryGraph["events"][number];
  readonly eventId: string;
  readonly stateId: string;
}

function verifyNewEvent(
  candidateHistory: HistoryGraph,
  source: HistoryGraph,
  newNodeId: number,
  operationSummary: Readonly<Record<string, string>>,
):
  | { readonly ok: true; readonly value: VerifiedNewEvent }
  | { readonly ok: false; readonly issue: string } {
  const eventId = `snapgene:native:event:${String(newNodeId)}`;
  const stateId = `snapgene:native:state:${String(newNodeId)}`;
  const event = candidateHistory.events.find((candidate) => candidate.id === eventId);
  if (event === undefined) {
    return { ok: false, issue: "Candidate new event is missing" };
  }
  const matches = [
    event.operation.label === "insert",
    sameJson(event.parents, [source.currentEventId]),
    event.children.length === 0,
    event.inputs.length === 1,
    event.inputs[0]?.stateId === source.currentStateId,
    sameJson(event.inputs[0]?.contribution, { kind: "unknown", raw: operationSummary }),
    candidateHistory.currentEventId === eventId,
    candidateHistory.currentStateId === stateId,
  ].every(Boolean);
  return matches
    ? { ok: true, value: { event, eventId, stateId } }
    : { ok: false, issue: "Candidate new event does not match the linear insert profile" };
}

interface VerifiedNewState {
  readonly state: Extract<
    HistoryState,
    { readonly kind: "snapshot"; readonly availability: "available" }
  >;
  readonly stateId: string;
}

function verifyNewState(
  candidateHistory: HistoryGraph,
  candidateDocument: MoleculeDocument,
  newStateId: string,
  expectedDocument: MoleculeDocument,
):
  | { readonly ok: true; readonly value: VerifiedNewState }
  | { readonly ok: false; readonly issue: string } {
  const state = candidateHistory.states.find((candidate) => candidate.stateId === newStateId);
  if (state?.kind !== "snapshot" || state.availability !== "available") {
    return { ok: false, issue: "Candidate new state is missing or unavailable" };
  }
  const matches = [
    state.document.residues === expectedDocument.residues,
    state.revision === expectedDocument.revision,
    candidateDocument.residues === expectedDocument.residues,
    candidateDocument.revision === expectedDocument.revision,
    sourceDocumentFieldsMatch(expectedDocument, candidateDocument),
  ].every(Boolean);
  return matches
    ? { ok: true, value: { state, stateId: newStateId } }
    : { ok: false, issue: "Candidate new state or document does not preserve the expected fields" };
}

function preserve2Evidence(input: {
  readonly prepared: PreparedPreserve2Run;
  readonly notesPreserved: boolean;
  readonly newEvent: VerifiedNewEvent;
  readonly operationSummary: Readonly<Record<string, string>>;
  readonly newState: VerifiedNewState;
}): Preserve2ExecutionEvidence {
  const { prepared } = input;
  const { source, emitted, candidateDocument, candidateHistory } = prepared;
  return {
    level: "PRESERVE-2",
    profile: prepared.profile.profile,
    source: {
      bytesSha256: prepared.sourceHash,
      byteLength: prepared.input.bytes.length,
      documentId: source.document.documentId,
      revision: source.document.revision,
      name: source.document.name,
      residues: source.document.residues,
      eventIds: source.history.events.map((event) => event.id),
      stateIds: source.history.states.map((state) => state.stateId),
      currentEventId: source.history.currentEventId,
      currentStateId: source.history.currentStateId,
      nodePacketIds: nodePacketIds(prepared.input.bytes),
    },
    candidate: {
      bytesSha256: sha256Bytes(emitted.bytes),
      byteLength: emitted.bytes.length,
      revision: candidateDocument.revision,
      residues: candidateDocument.residues,
      eventIds: candidateHistory.events.map((event) => event.id),
      stateIds: candidateHistory.states.map((state) => state.stateId),
      currentEventId: candidateHistory.currentEventId,
      currentStateId: candidateHistory.currentStateId,
      nodePacketIds: nodePacketIds(emitted.bytes),
    },
    retainedEventsPreserved: true,
    priorSnapshotsPreserved: true,
    packetObligationsPreserved: true,
    notesPacketPreserved: input.notesPreserved,
    newEvent: {
      id: input.newEvent.eventId,
      stateId: input.newEvent.stateId,
      label: input.newEvent.event.operation.label,
      parentEventId: source.history.currentEventId,
      inputStateId: source.history.currentStateId,
      operationSummary: input.operationSummary,
    },
    newState: {
      stateId: input.newState.stateId,
      residues: prepared.expectedResidues,
      revision: input.newState.state.revision,
      documentFieldsPreserved: true,
    },
    productionBuilderEvidence: emitted.evidence,
    internalReadback: "verified",
    referenceAcceptance: {
      accepted: false,
      status: "internal-readback-only",
      detail:
        "Internal production-builder readback only; no independent SnapGene acceptance claimed.",
    },
  };
}

export function runPreserve2LinearInsertContinuation(
  input: Preserve2ContinuationInput,
): CodecResult<Preserve2ExecutionResult> {
  const prepared = preparePreserve2Run(input);
  if (!prepared.ok) return prepared;
  const { source, emitted, candidateDocument, candidateHistory, newNodeId, expectedResidues } =
    prepared.value;
  const priorEventCheck = priorEventIssue(source.history, candidateHistory, newNodeId);
  if (priorEventCheck !== null) {
    return fail([diagnostic(CODE.preserve2, "$.candidate.history", priorEventCheck)]);
  }
  const priorStateCheck = priorStateIssue(source.history, candidateHistory, source.document);
  if (priorStateCheck !== null) {
    return fail([diagnostic(CODE.preserve2, "$.candidate.history", priorStateCheck)]);
  }
  const priorCurrentNodeId = newNodeId - 1;
  const packetCheck = packetObligationIssue(input.bytes, emitted.bytes, priorCurrentNodeId);
  if (packetCheck !== null) {
    return fail([diagnostic(CODE.preserve2, "$.candidate.bytes", packetCheck)]);
  }
  const notesPreserved = notesPacketPreserved(input.bytes, emitted.bytes);
  if (!notesPreserved) {
    return fail([
      diagnostic(CODE.preserve2, "$.candidate.bytes", "Candidate changed the source Notes packet"),
    ]);
  }
  const operationSummary = { manipulation: "insertAt", val1: String(input.position) } as const;
  const newEvent = verifyNewEvent(candidateHistory, source.history, newNodeId, operationSummary);
  if (!newEvent.ok) {
    return fail([diagnostic(CODE.preserve2, "$.candidate.history", newEvent.issue)]);
  }
  const expectedDocument: MoleculeDocument = {
    ...source.document,
    residues: expectedResidues,
    revision: input.revision + 1,
  };
  const newState = verifyNewState(
    candidateHistory,
    candidateDocument,
    newEvent.value.stateId,
    expectedDocument,
  );
  if (!newState.ok) {
    return fail([diagnostic(CODE.preserve2, "$.candidate.document", newState.issue)]);
  }
  return succeed({
    bytes: emitted.bytes,
    evidence: preserve2Evidence({
      prepared: prepared.value,
      notesPreserved,
      newEvent: newEvent.value,
      operationSummary,
      newState: newState.value,
    }),
  });
}
