import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { compress, decompress, initWasmSync } from "lzma-wasm";

import {
  parseHistoryGraph,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
} from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { FORMAT_LIMITS } from "../src/limits.js";
import { parseSnapGeneDna } from "../src/snapgene.js";
import { parseXml, type XmlElement } from "../src/xml.js";
import {
  CONTROLLED_ARTIFACT_MANIFEST_FILENAME,
  CONTROLLED_ARTIFACT_OUTPUT_ENV,
  CONTROLLED_CURRENT_CASE,
  CONTROLLED_D5B_ARTIFACT_FILENAME,
  CONTROLLED_D5B_ARTIFACT_MANIFEST_FILENAME,
  CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV,
  buildControlledNativeHistorySource,
  buildControlledPlainCurrentDocument,
  classifyControlledExchangeChange,
  emitControlledCandidateArtifactsIfConfigured,
  emitControlledD5bReferenceReturnArtifactIfConfigured,
  type ControlledCandidateArtifact,
  type ControlledCandidateArtifactManifest,
} from "./history-snapgene-controlled-source.js";
import {
  D_REFERENCE_MANIFEST_ENV,
  D_REFERENCE_SOURCE_CASE_ID,
  loadManifestBoundNativeHistorySource,
  loadVerifiedDReferenceSource,
} from "./history-snapgene-d-reference-manifest.js";
import {
  bindNativeExchangeSource,
  decideNativeHistoryExchange,
  type NativeExchangeSource,
} from "./history-snapgene-exchange.js";
import {
  CONTROLLED_HISTORY_CANDIDATE_PROFILES,
  FIXED_INSERT_5_POSITION,
  FIXED_INSERT_POSITION,
  FIXED_REPLACE_POSITION,
  NATIVE_HISTORY_FIXED_INSERT_5_PROFILE,
  NATIVE_HISTORY_FIXED_INSERT_PROFILE,
  NATIVE_HISTORY_FIXED_REPLACE_PROFILE,
  emitControlledNativeHistoryCandidate,
  type ControlledHistoryCandidateProfile,
  type ControlledHistoryCandidateVariant,
} from "./history-snapgene-positive-emitter.js";
import { nativeHistoryWriter } from "../src/history-snapgene-writer.js";
import { writeLegacyFixtureSnapGeneDna } from "./history-snapgene-writer.js";

initWasmSync();

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const D1_VARIANT: ControlledHistoryCandidateVariant = "d1-empty-summary";
const D3_VARIANT: ControlledHistoryCandidateVariant = "d3-replace-operation-info";
const D4_VARIANT: ControlledHistoryCandidateVariant = "d4-insert-at-10";
const D5_VARIANT: ControlledHistoryCandidateVariant = "d5-insert-at-5";
const D5_INSERTED_BASE = "C";
const D_POSITIVE_MANIFEST_ENV = "SLAPGENE_D_POSITIVE_REFERENCE_MANIFEST";
const D_POSITIVE_CANDIDATE_CASE_ID = "D-POSITIVE-OPEN-GENE-REPLACE-8";
const D4_REFERENCE_RUN_MANIFEST_ENV = "SLAPGENE_D4_REFERENCE_RUN_MANIFEST";
const D4_OPEN_GENE_CASE_ID = "D4-OPEN-GENE-EXACT-INSERT-10";
const D4_SNAPGENE_COLD_CLOSE_CASE_ID = "D4-SNAPGENE-COLD-CLOSE-INSERT-10";
const D5A_REFERENCE_RUN_MANIFEST_ENV = "SLAPGENE_D5A_REFERENCE_RUN_MANIFEST";
const D5A_OPEN_GENE_CASE_ID = "D5A-OPEN-GENE-EXACT-INSERT-5";
const D5A_SNAPGENE_IMMEDIATE_CASE_ID = "D5A-SNAPGENE-IMMEDIATE-SAVE-INSERT-5";
const D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST_ENV = "SLAPGENE_D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST";
const D5B_REFERENCE_CASE_ID = "D5B-INDEPENDENT-OPEN-SAVE-COLD-CLOSE-INSERT-5";
const D5B_REFERENCE_DOCUMENT_ID = "d5b-cold-close-structural-source";
const D5B_REFERENCE_DOCUMENT_NAME = "d5b-open-gene-from-reference-return.dna";
const D_REFERENCE_MANIFEST_PATH = process.env[D_REFERENCE_MANIFEST_ENV]?.trim() ?? "";
const D_POSITIVE_MANIFEST_PATH = process.env[D_POSITIVE_MANIFEST_ENV]?.trim() ?? "";
const D4_REFERENCE_RUN_MANIFEST_PATH = process.env[D4_REFERENCE_RUN_MANIFEST_ENV]?.trim() ?? "";
const D5A_REFERENCE_RUN_MANIFEST_PATH = process.env[D5A_REFERENCE_RUN_MANIFEST_ENV]?.trim() ?? "";
const D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST_PATH =
  process.env[D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST_ENV]?.trim() ?? "";
const COMPLEMENT_BY_BASE: Readonly<Record<string, string>> = Object.freeze({
  G: "C",
  A: "T",
  T: "A",
  C: "G",
});

function candidateProfileForVariant(
  variant: ControlledHistoryCandidateVariant,
): ControlledHistoryCandidateProfile {
  const profile = CONTROLLED_HISTORY_CANDIDATE_PROFILES.find((entry) => entry.variant === variant);
  if (profile === undefined) throw new Error(`missing controlled profile for ${variant}`);
  return profile;
}

function profileEditedResidues(
  residues: string,
  edit: ControlledHistoryCandidateProfile["edit"],
): string {
  if (edit.kind === "replace") {
    const index = edit.position - 1;
    const replacement = COMPLEMENT_BY_BASE[residues.charAt(index)] ?? "";
    return `${residues.slice(0, index)}${replacement}${residues.slice(index + 1)}`;
  }
  return `${residues.slice(0, edit.position)}${edit.base}${residues.slice(edit.position)}`;
}

function expectedCandidateResidues(
  source: NativeExchangeSource,
  profile: ControlledHistoryCandidateProfile,
): string {
  return profileEditedResidues(source.document.residues, profile.edit);
}

function requireOk<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly diagnostics: readonly { readonly message: string }[] },
  label: string,
): T {
  if (!result.ok) {
    throw new Error(`${label}: ${result.diagnostics.map((entry) => entry.message).join("; ")}`);
  }
  return result.value;
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(label);
  return value;
}

function bindCandidateSource(
  bytes: Uint8Array,
  inputSource: NativeExchangeSource,
  label: string,
): NativeExchangeSource {
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: inputSource.document.documentId,
      revision: inputSource.document.revision + 1,
      name: inputSource.document.name,
    }),
    `${label} parse`,
  );
  const history = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(document), `${label} decode`),
    `${label} expected decoded native History`,
  );
  const bound = bindNativeExchangeSource(bytes, document, history);
  expect(bound.binding.bytesSha256).toBe(sha256Hex(bytes));
  return bound;
}

function expectManifestCandidateReadback(
  source: NativeExchangeSource,
  candidateBytes: Uint8Array,
  expectedInputSummary: Readonly<Record<string, string>>,
  variant: ControlledHistoryCandidateVariant,
): { readonly document: MoleculeDocument; readonly history: HistoryGraph } {
  const profile = candidateProfileForVariant(variant);
  expect(profile.operationSummary).toEqual(expectedInputSummary);
  expectRetainedOpaquePackets(source.bytes, candidateBytes);
  const expectedResidues = expectedCandidateResidues(source, profile);
  const candidateDocument = requireOk(
    parseSnapGeneDna(candidateBytes, {
      documentId: source.document.documentId,
      revision: source.document.revision + 1,
      name: source.document.name,
    }),
    "parse manifest-bound controlled candidate",
  );
  expect(candidateDocument.residues).toBe(expectedResidues);
  expect(candidateDocument.topology).toBe(source.document.topology);
  expect(candidateDocument.features).toEqual(source.document.features);
  expect(candidateDocument.primers).toEqual(source.document.primers);
  expect(candidateDocument.metadata["properties"]).toEqual(source.document.metadata["properties"]);
  const candidateHistory = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(candidateDocument), "decode candidate History"),
    "expected candidate History graph",
  );
  expect(candidateHistory.events).toHaveLength(source.history.events.length + 1);
  expect(candidateHistory.states).toHaveLength(source.history.states.length + 1);
  expectRetainedSourcePrefix(source.history, candidateHistory);
  expectRetainedParentChildLinks(candidateHistory);
  expectCandidateNewEvent(
    source,
    candidateHistory,
    new Set(source.history.events.map((event) => event.id)),
    expectedInputSummary,
    profile.operationLabel,
  );
  const sourceParentState = availableSnapshotState(source.history, "snapgene:native:state:0");
  const sourceCurrentState = availableSnapshotState(source.history, source.history.currentStateId);
  const candidateParentState = availableSnapshotState(candidateHistory, "snapgene:native:state:0");
  const candidatePriorCurrentState = availableSnapshotState(
    candidateHistory,
    source.history.currentStateId,
  );
  const candidateCurrentState = availableSnapshotState(
    candidateHistory,
    candidateHistory.currentStateId,
  );
  expect(candidateParentState.document).toEqual(sourceParentState.document);
  expect(candidatePriorCurrentState.document.revision).toBe(sourceCurrentState.document.revision);
  expect(candidatePriorCurrentState.document.residues).toBe(sourceCurrentState.document.residues);
  expect(candidatePriorCurrentState.document.features).toEqual(
    sourceCurrentState.document.features,
  );
  expect(candidatePriorCurrentState.document.primers).toEqual(sourceCurrentState.document.primers);
  expect(candidatePriorCurrentState.document.metadata["properties"]).toEqual(
    sourceCurrentState.document.metadata["properties"],
  );
  expect(candidateCurrentState.document.name).toBe(source.document.name);
  expect(candidateCurrentState.document.residues).toBe(expectedResidues);
  expect(candidateCurrentState.document.revision).toBe(source.document.revision + 1);
  expect(candidateCurrentState.document.features).toEqual(source.document.features);
  expect(candidateCurrentState.document.primers).toEqual(source.document.primers);
  expect(candidateCurrentState.document.metadata["properties"]).toEqual(
    source.document.metadata["properties"],
  );
  return { document: candidateDocument, history: candidateHistory };
}

const D5B_COLD_CLOSE_PACKET_WHITELIST: readonly number[] = Object.freeze([
  0x09, 0x00, 0x03, 0x0b, 0x0b, 0x0b, 0x07, 0x11, 0x08, 0x0a, 0x05, 0x06, 0x0d, 0x23, 0x0e, 0x1c,
]);

function d5bReferenceSourceAtRuntimeRevision(
  manifest: VerifiedD5bReferenceAcceptanceRun,
  revision: number,
): NativeExchangeSource {
  const document = requireOk(
    parseSnapGeneDna(manifest.coldCloseBytes, {
      documentId: D5B_REFERENCE_DOCUMENT_ID,
      revision,
      name: D5B_REFERENCE_DOCUMENT_NAME,
    }),
    `parse D5b cold-close source at runtime revision ${String(revision)}`,
  );
  const history = requireValue(
    requireOk(
      decodeSnapgeneNativeDocumentHistory(document),
      `decode D5b cold-close History at runtime revision ${String(revision)}`,
    ),
    "D5b cold-close source must retain native History",
  );
  const source = bindNativeExchangeSource(manifest.coldCloseBytes, document, history);
  expect(source.binding.bytesSha256).toBe(manifest.coldCloseSha256);
  expect(availableSnapshotState(history, history.currentStateId).document).toEqual(document);
  return source;
}

function expectD5bSourceNodeEvent(
  event: HistoryGraph["events"][number],
  state: AvailableSnapshotState,
  nodeId: number,
): void {
  const expectedLabels = ["Parent source.dna", "newFileFromSelection", "insert", "insert"] as const;
  const expectedResiduesByNode = [
    "GATTACAGCTAGTA",
    "ATGCGTACGTAGTT",
    "ATGCGTACGTAAGTT",
    "ATGCGCTACGTAAGTT",
  ] as const;
  expect(event.operation.label).toBe(expectedLabels[nodeId]);
  expect(event.parents).toEqual(
    nodeId === 0 ? [] : [`snapgene:native:event:${String(nodeId - 1)}`],
  );
  expect(event.children).toEqual(
    nodeId === 3 ? [] : [`snapgene:native:event:${String(nodeId + 1)}`],
  );
  expect(event.outputStateIds).toEqual([state.stateId]);
  expect(event.revision).toBe(state.revision);
  expect(state.document.residues).toBe(expectedResiduesByNode[nodeId]);
  if (nodeId === 0) {
    expect(event.inputs).toEqual([]);
    expect(event.operation.execution.kind).toBe("root");
    return;
  }
  expect(event.operation.execution.kind).toBe("unavailable");
  expect(event.inputs).toHaveLength(1);
  expect(event.inputs[0]?.stateId).toBe(`snapgene:native:state:${String(nodeId - 1)}`);
  expect(event.inputs[0]?.contribution).toEqual({
    kind: "unknown",
    raw: nodeId === 1 ? D1_INPUT_SUMMARY : nodeId === 2 ? D4_INPUT_SUMMARY : D5_INPUT_SUMMARY,
  });
}

function expectD5bColdCloseSourceStructure(
  source: NativeExchangeSource,
  manifest: VerifiedD5bReferenceAcceptanceRun,
): void {
  expect(sha256Hex(source.bytes)).toBe(manifest.coldCloseSha256);
  expect(source.binding.bytesSha256).toBe(manifest.coldCloseSha256);
  expect(source.document.documentId).toBe(D5B_REFERENCE_DOCUMENT_ID);
  expect(source.document.name).toBe(D5B_REFERENCE_DOCUMENT_NAME);
  expect(source.document.molecule).toBe("dna");
  expect(source.document.topology).toBe("linear");
  expect(source.document.residues).toBe("ATGCGCTACGTAAGTT");
  expect(source.document.residues).toHaveLength(16);
  expect(source.document.primers).toEqual([]);
  expect(source.document.features.map((entry) => entry.name)).toEqual(["Current feature"]);
  expect(readBlocks(source.bytes).map((block) => block.type)).toEqual(
    D5B_COLD_CLOSE_PACKET_WHITELIST,
  );
  expect(nodePacketIds(source.bytes)).toEqual([0, 1, 2]);

  expect(source.history.currentEventId).toBe("snapgene:native:event:3");
  expect(source.history.currentStateId).toBe("snapgene:native:state:3");
  expect(source.history.events.map((event) => event.id)).toEqual([
    "snapgene:native:event:3",
    "snapgene:native:event:2",
    "snapgene:native:event:1",
    "snapgene:native:event:0",
  ]);
  expect(source.history.states.map((state) => state.stateId)).toEqual([
    "snapgene:native:state:3",
    "snapgene:native:state:2",
    "snapgene:native:state:1",
    "snapgene:native:state:0",
  ]);
  expect(source.history.branches).toHaveLength(1);
  expect(source.history.currentBranchId).toBe(source.history.branches[0]?.id);
  expect(source.history.branches[0]?.headEventId).toBe(source.history.currentEventId);

  const eventsById = new Map(source.history.events.map((event) => [event.id, event]));
  for (let nodeId = 0; nodeId < 4; nodeId += 1) {
    const event = requireValue(
      eventsById.get(`snapgene:native:event:${String(nodeId)}`),
      `D5b source must retain event ${String(nodeId)}`,
    );
    const state = availableSnapshotState(source.history, `snapgene:native:state:${String(nodeId)}`);
    expectD5bSourceNodeEvent(event, state, nodeId);
  }
  expect(availableSnapshotState(source.history, source.history.currentStateId).document).toEqual(
    source.document,
  );
}

function expectD5bContinuationReadback(
  inputSource: NativeExchangeSource,
  candidateBytes: Uint8Array,
  expectedResidues: string,
  expectedEventCount: number,
  expectedNodeIds: readonly number[],
): { readonly document: MoleculeDocument; readonly history: HistoryGraph } {
  const candidate = expectManifestCandidateReadback(
    inputSource,
    candidateBytes,
    D5_INPUT_SUMMARY,
    D5_VARIANT,
  );
  expect(candidate.document.documentId).toBe(inputSource.document.documentId);
  expect(candidate.document.name).toBe(inputSource.document.name);
  expect(candidate.document.residues).toBe(expectedResidues);
  expect(candidate.document.residues).toHaveLength(expectedResidues.length);
  expect(candidate.document.topology).toBe("linear");
  expect(candidate.document.features).toEqual(inputSource.document.features);
  expect(candidate.document.primers).toEqual([]);
  expect(candidate.document.metadata["properties"]).toEqual(
    inputSource.document.metadata["properties"],
  );
  expect(candidate.history.events).toHaveLength(expectedEventCount);
  expect(candidate.history.states).toHaveLength(expectedEventCount);
  const currentNodeId = expectedEventCount - 1;
  expect(candidate.history.currentEventId).toBe(`snapgene:native:event:${String(currentNodeId)}`);
  expect(candidate.history.currentStateId).toBe(`snapgene:native:state:${String(currentNodeId)}`);
  expect(candidate.history.events.map((event) => event.id).sort()).toEqual(
    Array.from(
      { length: expectedEventCount },
      (_, nodeId) => `snapgene:native:event:${String(nodeId)}`,
    ).sort(),
  );
  expect(nodePacketIds(candidateBytes)).toEqual(expectedNodeIds);
  expect(candidateTreeXml(candidateBytes)).toContain(`seqLen="${String(expectedResidues.length)}"`);
  expect(
    eventNodeAttributes(candidate.history, candidate.history.currentEventId),
  ).not.toHaveProperty("resurrectable");
  return candidate;
}

function xmlElementDepth(element: XmlElement): number {
  return 1 + Math.max(0, ...element.children.map(xmlElementDepth));
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function manifestStringField(
  record: Readonly<Record<string, unknown>>,
  field: string,
  label: string,
): string {
  const value = record[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} has no ${field}`);
  }
  return value;
}

interface VerifiedPositiveReferenceCandidate {
  readonly bytes: Uint8Array;
  readonly expectedSha256: string;
  readonly fixturePath: string;
}

function positiveManifestEntries(manifestPath: string): readonly unknown[] {
  const parsedManifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!isRecord(parsedManifest)) {
    throw new Error("D positive reference manifest root must be an object");
  }
  const entries = parsedManifest["entries"];
  if (!Array.isArray(entries)) {
    throw new Error("D positive reference manifest entries must be an array");
  }
  return entries as readonly unknown[];
}

function positiveManifestEntry(entries: readonly unknown[]): Readonly<Record<string, unknown>> {
  const entry = entries.find(
    (candidate) => isRecord(candidate) && candidate["case_id"] === D_POSITIVE_CANDIDATE_CASE_ID,
  );
  if (entry === undefined || !isRecord(entry)) {
    throw new Error(
      `D positive reference manifest is missing case ${D_POSITIVE_CANDIDATE_CASE_ID}`,
    );
  }
  return entry;
}

function verifyPositiveManifestFixture(
  fixture: Readonly<Record<string, unknown>>,
  expectedSha256: string,
  label: string,
): void {
  if (fixture["hash_status"] !== undefined && fixture["hash_status"] !== "verified") {
    throw new Error(`${label} declares unmatched hash status`);
  }
  if (fixture["computed_sha256"] !== undefined && fixture["computed_sha256"] !== expectedSha256) {
    throw new Error(`${label} computed SHA-256 disagrees with its expected SHA-256`);
  }
}

function loadDPositiveReferenceCandidate(manifestPath: string): VerifiedPositiveReferenceCandidate {
  const label = `D positive reference manifest case ${D_POSITIVE_CANDIDATE_CASE_ID}`;
  const entries = positiveManifestEntries(manifestPath);
  const fixture = positiveManifestEntry(entries)["fixture"];
  if (!isRecord(fixture)) {
    throw new Error(`${label} has no fixture record`);
  }
  const fixturePath = manifestStringField(fixture, "path", label);
  const expectedSha256 = manifestStringField(fixture, "sha256", label);
  verifyPositiveManifestFixture(fixture, expectedSha256, label);
  const bytes = new Uint8Array(readFileSync(fixturePath));
  if (sha256Hex(bytes) !== expectedSha256) {
    throw new Error(`${label} SHA-256 mismatch`);
  }
  return { bytes, expectedSha256, fixturePath };
}

interface VerifiedD4ReferenceArtifact {
  readonly caseId: string;
  readonly bytes: Uint8Array;
  readonly expectedSha256: string;
  readonly fixturePath: string;
}

interface VerifiedD4ReferenceRunManifest {
  readonly candidate: VerifiedD4ReferenceArtifact;
  readonly reference: VerifiedD4ReferenceArtifact;
  readonly preCloseSaveSha256ObservedButOverwritten: string;
}

function d4ReferenceManifestEntry(
  entries: readonly unknown[],
  caseId: string,
): Readonly<Record<string, unknown>> {
  const entry = entries.find((candidate) => isRecord(candidate) && candidate["case_id"] === caseId);
  if (entry === undefined || !isRecord(entry)) {
    throw new Error(`D4 reference run manifest is missing case ${caseId}`);
  }
  return entry;
}

function loadD4ReferenceArtifact(
  entries: readonly unknown[],
  caseId: string,
): VerifiedD4ReferenceArtifact {
  const label = `D4 reference run manifest case ${caseId}`;
  const fixture = d4ReferenceManifestEntry(entries, caseId)["fixture"];
  if (!isRecord(fixture)) {
    throw new Error(`${label} has no fixture record`);
  }
  const fixturePath = manifestStringField(fixture, "path", label);
  const expectedSha256 = manifestStringField(fixture, "sha256", label);
  if (!/^[0-9a-f]{64}$/u.test(expectedSha256)) {
    throw new Error(`${label} has invalid sha256`);
  }
  verifyPositiveManifestFixture(fixture, expectedSha256, label);
  const bytes = new Uint8Array(readFileSync(fixturePath));
  if (sha256Hex(bytes) !== expectedSha256) {
    throw new Error(`${label} SHA-256 mismatch`);
  }
  return { caseId, bytes, expectedSha256, fixturePath };
}

function loadD4ReferenceRunManifest(manifestPath: string): VerifiedD4ReferenceRunManifest {
  const parsedManifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!isRecord(parsedManifest)) {
    throw new Error("D4 reference run manifest root must be an object");
  }
  if (parsedManifest["schema_version"] !== 1) {
    throw new Error("D4 reference run manifest schema_version must be 1");
  }
  const entries = parsedManifest["entries"];
  if (!Array.isArray(entries)) {
    throw new Error("D4 reference run manifest entries must be an array");
  }
  const candidate = loadD4ReferenceArtifact(entries, D4_OPEN_GENE_CASE_ID);
  const reference = loadD4ReferenceArtifact(entries, D4_SNAPGENE_COLD_CLOSE_CASE_ID);
  const observation = parsedManifest["observation"];
  if (!isRecord(observation)) {
    throw new Error("D4 reference run manifest observation must be an object");
  }
  const overwrittenHash = manifestStringField(
    observation,
    "pre_close_save_sha256_observed_but_overwritten",
    "D4 reference run manifest observation",
  );
  if (!/^[0-9a-f]{64}$/u.test(overwrittenHash)) {
    throw new Error("D4 reference run manifest overwritten observation has invalid sha256");
  }
  if (
    overwrittenHash === candidate.expectedSha256 ||
    overwrittenHash === reference.expectedSha256
  ) {
    throw new Error("D4 reference run manifest overwritten observation must stay distinct");
  }
  return {
    candidate,
    reference,
    preCloseSaveSha256ObservedButOverwritten: overwrittenHash,
  };
}

function loadD5aReferenceRunManifest(manifestPath: string): {
  readonly candidate: VerifiedD4ReferenceArtifact;
  readonly immediateSave: VerifiedD4ReferenceArtifact;
} {
  const parsedManifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!isRecord(parsedManifest) || parsedManifest["schema_version"] !== 1) {
    throw new Error("D5a reference run manifest must use schema_version 1");
  }
  const entries = parsedManifest["entries"];
  if (!Array.isArray(entries))
    throw new Error("D5a reference run manifest entries must be an array");
  return {
    candidate: loadD4ReferenceArtifact(entries, D5A_OPEN_GENE_CASE_ID),
    immediateSave: loadD4ReferenceArtifact(entries, D5A_SNAPGENE_IMMEDIATE_CASE_ID),
  };
}

interface VerifiedD5bReferenceAcceptanceRun {
  readonly manifestPath: string;
  readonly caseId: string;
  readonly coldClosePath: string;
  readonly coldCloseBytes: Uint8Array;
  readonly coldCloseSha256: string;
  readonly sourceD4Sha256: string;
}

function manifestDeclaredByteLength(
  record: Readonly<Record<string, unknown>>,
  label: string,
): number {
  const value = record["bytes"];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${label} has no integer bytes declaration`);
  }
  return value;
}

function requireManifestRecord(
  record: Readonly<Record<string, unknown>>,
  field: string,
  label: string,
): Readonly<Record<string, unknown>> {
  const value = record[field];
  if (!isRecord(value)) {
    throw new Error(`${label}.${field} must be an object`);
  }
  return value;
}

function requireManifestSha256(
  record: Readonly<Record<string, unknown>>,
  field: string,
  label: string,
): string {
  const value = manifestStringField(record, field, label);
  if (!/^[0-9a-f]{64}$/u.test(value)) {
    throw new Error(`${label} has invalid ${field}`);
  }
  return value;
}

function verifyManifestArtifactFile(
  record: Readonly<Record<string, unknown>>,
  fixturePath: string,
  expectedSha256: string,
  label: string,
): Uint8Array {
  verifyPositiveManifestFixture(record, expectedSha256, label);
  const bytes = new Uint8Array(readFileSync(fixturePath));
  if (sha256Hex(bytes) !== expectedSha256) {
    throw new Error(`${label} SHA-256 mismatch`);
  }
  if (manifestDeclaredByteLength(record, label) !== bytes.length) {
    throw new Error(`${label} byte length mismatch`);
  }
  return bytes;
}

function loadD5bReferenceAcceptanceRunManifest(
  manifestPath: string,
): VerifiedD5bReferenceAcceptanceRun {
  const parsedManifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!isRecord(parsedManifest)) {
    throw new Error("D5b reference acceptance run manifest root must be an object");
  }
  if (parsedManifest["schema_version"] !== 1) {
    throw new Error("D5b reference acceptance run manifest schema_version must be 1");
  }
  if (parsedManifest["case_id"] !== D5B_REFERENCE_CASE_ID) {
    throw new Error(
      `D5b reference acceptance run manifest case_id must be ${D5B_REFERENCE_CASE_ID}`,
    );
  }
  const stages = requireManifestRecord(
    parsedManifest,
    "stages",
    "D5b reference acceptance run manifest",
  );
  const coldClose = requireManifestRecord(stages, "cold_close", "D5b reference acceptance stages");
  const coldCloseLabel = "D5b reference acceptance stages.cold_close";
  const coldClosePath = resolve(
    dirname(manifestPath),
    manifestStringField(coldClose, "path", coldCloseLabel),
  );
  const coldCloseSha256 = requireManifestSha256(coldClose, "sha256", coldCloseLabel);
  const coldCloseBytes = verifyManifestArtifactFile(
    coldClose,
    coldClosePath,
    coldCloseSha256,
    coldCloseLabel,
  );

  const source = requireManifestRecord(
    parsedManifest,
    "source",
    "D5b reference acceptance run manifest",
  );
  const d4Source = requireManifestRecord(
    source,
    "d4_snapgene_cold_close",
    "D5b reference acceptance source",
  );
  const d4SourceLabel = "D5b reference acceptance source.d4_snapgene_cold_close";
  const d4SourcePath = resolve(
    dirname(manifestPath),
    manifestStringField(d4Source, "path", d4SourceLabel),
  );
  const d4SourceSha256 = requireManifestSha256(d4Source, "sha256", d4SourceLabel);
  verifyManifestArtifactFile(d4Source, d4SourcePath, d4SourceSha256, d4SourceLabel);
  const candidateInput = requireManifestRecord(
    source,
    "candidate_input",
    "D5b reference acceptance source",
  );
  const candidateInputSourceSha256 = manifestStringField(
    candidateInput,
    "source_sha256",
    "D5b reference acceptance source.candidate_input",
  );
  if (candidateInputSourceSha256 !== d4SourceSha256) {
    throw new Error(
      "D5b reference acceptance source binding does not point to the actual D4 return",
    );
  }
  return {
    manifestPath,
    caseId: D5B_REFERENCE_CASE_ID,
    coldClosePath,
    coldCloseBytes,
    coldCloseSha256,
    sourceD4Sha256: d4SourceSha256,
  };
}

interface RawBlock {
  readonly type: number;
  readonly payload: Uint8Array;
}

function readBlocks(bytes: Uint8Array): readonly RawBlock[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blocks: RawBlock[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 5 > bytes.length) throw new Error("truncated candidate block header");
    const type = bytes[offset] as number;
    const length = view.getUint32(offset + 1, false);
    const start = offset + 5;
    const end = start + length;
    if (end > bytes.length) throw new Error("truncated candidate block payload");
    blocks.push({ type, payload: bytes.slice(start, end) });
    offset = end;
  }
  return blocks;
}

function candidateTreeXml(bytes: Uint8Array): string {
  const treeBlock = readBlocks(bytes).find((block) => block.type === 0x07);
  if (treeBlock === undefined) throw new Error("candidate tree packet missing");
  return new TextDecoder("utf-8", { fatal: true }).decode(decompress(treeBlock.payload));
}

function concatRawBytes(parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function rawTlvPacket(type: number, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(5);
  header[0] = type;
  new DataView(header.buffer).setUint32(1, payload.length, false);
  return concatRawBytes([header, payload]);
}

function readBigNodeId(payload: Uint8Array): number {
  return new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, false);
}

function writeBigNodeId(nodeId: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, nodeId, false);
  return bytes;
}

function nodePacketIds(bytes: Uint8Array): readonly number[] {
  return readBlocks(bytes)
    .filter((block) => block.type === 0x0b)
    .map((block) => readBigNodeId(block.payload));
}

function rewriteSourceBlocks(
  bytes: Uint8Array,
  rewrite: (block: RawBlock) => RawBlock | null,
): Uint8Array {
  return concatRawBytes(
    readBlocks(bytes).map((block) => {
      const replacement = rewrite(block) ?? block;
      return rawTlvPacket(replacement.type, replacement.payload);
    }),
  );
}

function mutateTreeXml(bytes: Uint8Array, mutate: (xml: string) => string): Uint8Array {
  let changed = false;
  const output = rewriteSourceBlocks(bytes, (block) => {
    if (block.type !== 0x07) return null;
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(decompress(block.payload));
    const mutated = mutate(xml);
    if (mutated === xml) throw new Error("tree mutation did not change the tree XML");
    changed = true;
    return {
      type: 0x07,
      payload: compress(new TextEncoder().encode(mutated), { format: "xz", level: 6 }),
    };
  });
  if (!changed) throw new Error("source has no tree packet to mutate");
  return output;
}

function replaceNodePacket(
  bytes: Uint8Array,
  nodeId: number,
  replacementPayload: Uint8Array,
): Uint8Array {
  let replaced = false;
  const output = rewriteSourceBlocks(bytes, (block) => {
    if (block.type !== 0x0b || readBigNodeId(block.payload) !== nodeId) return null;
    replaced = true;
    return { type: 0x0b, payload: replacementPayload };
  });
  if (!replaced) throw new Error(`source has no node packet ${String(nodeId)} to replace`);
  return output;
}

function modifierOnlyNodePacket(nodeId: number): Uint8Array {
  const compressed = compress(new TextEncoder().encode("<Manipulation/>"), {
    format: "xz",
    level: 6,
  });
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, compressed.length, false);
  return concatRawBytes([writeBigNodeId(nodeId), new Uint8Array([29]), length, compressed]);
}

function reauthorSource(
  bytes: Uint8Array,
  prototype: NativeExchangeSource,
  label: string,
): NativeExchangeSource {
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: prototype.document.documentId,
      revision: prototype.document.revision,
      name: prototype.document.name,
    }),
    `${label} parse`,
  );
  const history = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(document), `${label} decode`),
    `${label} expected decoded native History`,
  );
  return bindNativeExchangeSource(bytes, document, history);
}

function controlledSourceAtRuntimeRevision(
  base: NativeExchangeSource,
  revision: number,
): NativeExchangeSource {
  const document = requireOk(
    parseSnapGeneDna(base.bytes, {
      documentId: base.document.documentId,
      revision,
      name: base.document.name,
    }),
    `parse controlled source at runtime revision ${String(revision)}`,
  );
  const history = requireValue(
    requireOk(
      decodeSnapgeneNativeDocumentHistory(document),
      `decode controlled History at runtime revision ${String(revision)}`,
    ),
    `expected decoded native History at runtime revision ${String(revision)}`,
  );
  const source = bindNativeExchangeSource(base.bytes, document, history);
  expect(source.binding.bytesSha256).toBe(sha256Hex(base.bytes));
  return source;
}

function expectEmitterRefusal(
  source: NativeExchangeSource,
  variant: ControlledHistoryCandidateVariant,
  label: string,
  expected: { readonly code: string; readonly path: string; readonly message?: string },
): void {
  const result = emitControlledNativeHistoryCandidate(source, variant);
  expect(result.ok, label).toBe(false);
  if (result.ok) return;
  expect(result).not.toHaveProperty("value");
  expect(result).not.toHaveProperty("bytes");
  const expectedDiagnostic = {
    code: expected.code,
    path: expected.path,
    ...(expected.message === undefined ? {} : { message: expected.message }),
  };
  expect(result.diagnostics, label).toContainEqual(expect.objectContaining(expectedDiagnostic));
}

function expectRetainedOpaquePackets(sourceBytes: Uint8Array, candidateBytes: Uint8Array): void {
  const sourceBlocks = readBlocks(sourceBytes);
  const candidateBlocks = readBlocks(candidateBytes);
  const preservedSourceBlocks = sourceBlocks.filter(
    (block) => block.type !== 0x00 && block.type !== 0x07,
  );
  expect(
    preservedSourceBlocks.some(
      (block) => block.type === 0x05 || block.type === 0x06 || block.type === 0x0a,
    ),
    "setup: source should retain opaque base packets",
  ).toBe(true);
  expect(candidateBlocks).toHaveLength(sourceBlocks.length + 1);
  expect(candidateBlocks[candidateBlocks.length - 1]?.type).toBe(0x0b);
  sourceBlocks.forEach((sourceBlock, index) => {
    const candidateBlock = candidateBlocks[index];
    expect(candidateBlock?.type, `packet ${String(index)} type`).toBe(sourceBlock.type);
    if (sourceBlock.type === 0x00 || sourceBlock.type === 0x07) return;
    expect(candidateBlock?.payload, `packet ${String(index)} payload`).toEqual(sourceBlock.payload);
  });
}

type AvailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "available" }
>;

function availableSnapshotState(graph: HistoryGraph, stateId: string): AvailableSnapshotState {
  const state = graph.states.find((candidate) => candidate.stateId === stateId);
  if (state?.kind !== "snapshot" || state.availability !== "available") {
    throw new Error(`expected available snapshot state ${stateId}`);
  }
  return state;
}

function expectRetainedParentChildLinks(graph: HistoryGraph): void {
  const eventsById = new Map(graph.events.map((event) => [event.id, event]));
  for (const event of graph.events) {
    for (const parentId of event.parents) {
      expect(eventsById.get(parentId)?.children).toContain(event.id);
    }
    for (const childId of event.children) {
      expect(eventsById.get(childId)?.parents).toContain(event.id);
    }
  }
}

const FORK_DOCUMENT_ID = "positive-emitter-fork-document";
const FORK_PARENT_RESIDUES = "GATCTAGCGATCGTAA";
const FORK_BRANCH_ONE_RESIDUES = "GATCTAGCGATCGTAC";
const FORK_BRANCH_TWO_RESIDUES = "GATCTAGCGATCGTAG";
const FORK_CURRENT_RESIDUES = "GATCTAGCGATCGTAT";
const FORK_PACKED_CODE_BY_BASE: Readonly<Record<string, number>> = Object.freeze({
  G: 0,
  A: 1,
  T: 2,
  C: 3,
});

function encodeForkCompactNodePacket(nodeId: number, residues: string): Uint8Array {
  const packed = new Uint8Array(Math.ceil(residues.length / 4));
  for (let index = 0; index < packed.length; index += 1) {
    const start = index * 4;
    const chunkLength = Math.min(4, residues.length - start);
    const firstShift = 4 - chunkLength;
    let byte = 0;
    for (let slot = 0; slot < chunkLength; slot += 1) {
      const base = residues.charAt(start + slot);
      byte |= (FORK_PACKED_CODE_BY_BASE[base] ?? 0) << ((3 - (firstShift + slot)) * 2);
    }
    packed[index] = byte;
  }
  const compactPayload = new Uint8Array(18 + packed.length);
  const view = new DataView(compactPayload.buffer);
  view.setUint32(0, residues.length, false);
  compactPayload[4] = 30;
  view.setUint32(5, 1, false);
  view.setUint32(9, 0, false);
  compactPayload[13] = 1;
  view.setUint32(14, residues.length, false);
  compactPayload.set(packed, 18);
  const nodeIdBytes = new Uint8Array(4);
  new DataView(nodeIdBytes.buffer).setUint32(0, nodeId, false);
  return concatRawBytes([nodeIdBytes, rawTlvPacket(1, compactPayload)]);
}

function forkedNativeHistoryBytes(): Uint8Array {
  const sourceNode = `<Node name="Fork source.dna" type="DNA" seqLen="${String(FORK_PARENT_RESIDUES.length)}" strandedness="double" ID="0" circular="0" operation="invalid"/>`;
  const branchOneNode = `<Node name="Branch one.dna" type="DNA" seqLen="${String(FORK_BRANCH_ONE_RESIDUES.length)}" strandedness="double" ID="1" circular="0" operation="amplifyFragment">${sourceNode}</Node>`;
  const branchTwoNode = `<Node name="Branch two.dna" type="DNA" seqLen="${String(FORK_BRANCH_TWO_RESIDUES.length)}" strandedness="double" ID="2" circular="0" operation="amplifyFragment">${sourceNode}</Node>`;
  const rootNode = `<Node name="Fork product.dna" type="DNA" seqLen="${String(FORK_CURRENT_RESIDUES.length)}" strandedness="double" ID="3" circular="0" operation="gibsonAssembly"><InputSummary manipulation="overlapAndInsert" val1="0" val2="16"/><InputSummary manipulation="overlapAndInsert" val1="0" val2="16"/>${branchOneNode}${branchTwoNode}</Node>`;
  const treeXml = `<HistoryTree>${rootNode}</HistoryTree>`;
  const cookiePayload = new Uint8Array(14);
  cookiePayload.set(new TextEncoder().encode("SnapGene"), 0);
  const cookieView = new DataView(cookiePayload.buffer);
  cookieView.setUint16(8, 1, false);
  cookieView.setUint16(10, 15, false);
  cookieView.setUint16(12, 19, false);
  const dnaPayload = new Uint8Array(1 + FORK_CURRENT_RESIDUES.length);
  dnaPayload[0] = 0x02;
  dnaPayload.set(new TextEncoder().encode(FORK_CURRENT_RESIDUES), 1);
  const treePayload = compress(new TextEncoder().encode(treeXml), { format: "xz", level: 6 });
  return concatRawBytes([
    rawTlvPacket(0x09, cookiePayload),
    rawTlvPacket(0x00, dnaPayload),
    rawTlvPacket(0x07, treePayload),
    rawTlvPacket(0x0b, encodeForkCompactNodePacket(0, FORK_PARENT_RESIDUES)),
    rawTlvPacket(0x0b, encodeForkCompactNodePacket(1, FORK_BRANCH_ONE_RESIDUES)),
    rawTlvPacket(0x0b, encodeForkCompactNodePacket(2, FORK_BRANCH_TWO_RESIDUES)),
  ]);
}

function buildForkedNativeHistorySource(): NativeExchangeSource {
  const bytes = forkedNativeHistoryBytes();
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: FORK_DOCUMENT_ID,
      revision: 0,
      name: "Fork product.dna",
    }),
    "parse forked native History source",
  );
  const history = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(document), "decode forked native History source"),
    "expected decoded forked native History",
  );
  return bindNativeExchangeSource(bytes, document, history);
}

function eventNodeAttributes(graph: HistoryGraph, eventId: string): Record<string, unknown> {
  const event = graph.events.find((candidate) => candidate.id === eventId);
  if (event === undefined) throw new Error(`missing event ${eventId}`);
  const snapgene = event.operation.parameters["snapgene"];
  if (typeof snapgene !== "object" || snapgene === null || Array.isArray(snapgene)) {
    throw new Error(`event ${eventId} has no snapgene parameters`);
  }
  const attributes = (snapgene as Record<string, unknown>)["attributes"];
  if (typeof attributes !== "object" || attributes === null || Array.isArray(attributes)) {
    throw new Error(`event ${eventId} has no node attributes`);
  }
  return { ...(attributes as Record<string, unknown>) };
}

function expectRetainedSourcePrefix(
  sourceHistory: HistoryGraph,
  candidateHistory: HistoryGraph,
): void {
  const sourceEventIds = new Set(sourceHistory.events.map((event) => event.id));
  const retainedIds = candidateHistory.events
    .filter((event) => sourceEventIds.has(event.id))
    .map((event) => event.id);
  expect(retainedIds).toEqual(sourceHistory.events.map((event) => event.id));
  const candidateById = new Map(candidateHistory.events.map((event) => [event.id, event]));
  for (const sourceEvent of sourceHistory.events) {
    const retained = candidateById.get(sourceEvent.id);
    expect(retained, `source event ${sourceEvent.id} was not retained`).toBeDefined();
    if (retained === undefined) continue;
    expect(retained.operation.label).toBe(sourceEvent.operation.label);
    expect(retained.parents).toEqual(sourceEvent.parents);
    expect(retained.inputs).toEqual(sourceEvent.inputs);
    expect(retained.outputStateIds).toEqual(sourceEvent.outputStateIds);
    expect(retained.revision).toBe(sourceEvent.revision);
    const sourceAttributes = eventNodeAttributes(sourceHistory, sourceEvent.id);
    const expectedAttributes =
      sourceEvent.id === sourceHistory.currentEventId
        ? { ...sourceAttributes, resurrectable: "1" }
        : sourceAttributes;
    expect(eventNodeAttributes(candidateHistory, sourceEvent.id)).toEqual(expectedAttributes);
  }
}

function expectEditedResidues(
  source: NativeExchangeSource,
  candidateDocument: MoleculeDocument,
  profile: ControlledHistoryCandidateProfile,
  expectedResidues: string,
): void {
  expect(candidateDocument.residues).toBe(expectedResidues);
  expect(expectedResidues).not.toBe(source.document.residues);
  if (profile.edit.kind === "insert") {
    expect(candidateDocument.residues).toHaveLength(source.document.residues.length + 1);
    expect(candidateDocument.residues.slice(0, profile.edit.position)).toBe(
      source.document.residues.slice(0, profile.edit.position),
    );
    expect(candidateDocument.residues.charAt(profile.edit.position)).toBe(profile.edit.base);
    expect(candidateDocument.residues.slice(profile.edit.position + 1)).toBe(
      source.document.residues.slice(profile.edit.position),
    );
    return;
  }
  expect(candidateDocument.residues).toHaveLength(source.document.residues.length);
  const changedIndex = profile.edit.position - 1;
  const changedPositions = Array.from(candidateDocument.residues)
    .map((base, index) => ({ base, index }))
    .filter(({ base, index }) => base !== source.document.residues.charAt(index));
  expect(changedPositions).toEqual([
    {
      base: expectedResidues.charAt(changedIndex),
      index: changedIndex,
    },
  ]);
}

function expectChangedCandidateDocument(
  source: NativeExchangeSource,
  candidateDocument: MoleculeDocument,
  profile: ControlledHistoryCandidateProfile,
  expectedResidues: string,
): void {
  expect(candidateDocument.documentId).toBe(source.document.documentId);
  expect(candidateDocument.name).toBe(source.document.name);
  expect(candidateDocument.revision).toBe(source.document.revision + 1);
  expect(candidateDocument.molecule).toBe(source.document.molecule);
  expect(candidateDocument.topology).toBe(source.document.topology);
  expect(candidateDocument.strandedness).toBe(source.document.strandedness);
  expect(candidateDocument.features).toEqual(source.document.features);
  expect(candidateDocument.primers).toEqual(source.document.primers);
  expect(candidateDocument.metadata["properties"]).toEqual(source.document.metadata["properties"]);
  expectEditedResidues(source, candidateDocument, profile, expectedResidues);
}

function expectCandidateNewEvent(
  source: NativeExchangeSource,
  candidateHistory: HistoryGraph,
  sourceEvents: ReadonlySet<string>,
  expectedInputSummary: Readonly<Record<string, string>>,
  expectedLabel: string,
): void {
  const newEvents = candidateHistory.events.filter((event) => !sourceEvents.has(event.id));
  expect(newEvents).toHaveLength(1);
  const newEvent = requireValue(newEvents[0], "expected exactly one new candidate event");
  expect(newEvent.id).toBe(candidateHistory.currentEventId);
  expect(newEvent.parents).toEqual([source.history.currentEventId]);
  expect(newEvent.children).toEqual([]);
  expect(newEvent.outputStateIds).toEqual([candidateHistory.currentStateId]);
  expect(newEvent.operation.label).toBe(expectedLabel);
  expect(newEvent.operation.execution.kind).toBe("unavailable");
  expect(newEvent.inputs).toHaveLength(1);
  expect(newEvent.inputs[0]?.stateId).toBe(source.history.currentStateId);
  expect(newEvent.inputs[0]?.contribution).toEqual({
    kind: "unknown",
    raw: expectedInputSummary,
  });
  expect(newEvent.operation.parameters).toMatchObject({
    snapgene: { inputSummaries: [expectedInputSummary] },
  });
}

const D1_INPUT_SUMMARY: Readonly<Record<string, string>> = Object.freeze({});
const D3_INPUT_SUMMARY: Readonly<Record<string, string>> = Object.freeze({
  manipulation: "replace",
  val1: String(FIXED_REPLACE_POSITION - 1),
  val2: String(FIXED_REPLACE_POSITION - 1),
});
const D4_INPUT_SUMMARY: Readonly<Record<string, string>> = Object.freeze({
  manipulation: "insertAt",
  val1: String(FIXED_INSERT_POSITION),
});
const D5_INPUT_SUMMARY: Readonly<Record<string, string>> = Object.freeze({
  manipulation: "insertAt",
  val1: String(FIXED_INSERT_5_POSITION),
});

function expectCandidateStates(
  source: NativeExchangeSource,
  candidateHistory: HistoryGraph,
  expectedResidues: string,
): void {
  const sourceParentState = availableSnapshotState(source.history, "snapgene:native:state:0");
  const sourceCurrentState = availableSnapshotState(source.history, source.history.currentStateId);
  const candidateParentState = availableSnapshotState(candidateHistory, "snapgene:native:state:0");
  const candidatePriorCurrentState = availableSnapshotState(
    candidateHistory,
    source.history.currentStateId,
  );
  const candidateCurrentState = availableSnapshotState(
    candidateHistory,
    candidateHistory.currentStateId,
  );
  expect(candidateParentState.document).toEqual(sourceParentState.document);
  expect(candidatePriorCurrentState.document.documentId).toBe(
    sourceCurrentState.document.documentId,
  );
  expect(candidatePriorCurrentState.document.revision).toBe(sourceCurrentState.document.revision);
  expect(candidatePriorCurrentState.document.name).toBe(sourceCurrentState.document.name);
  expect(candidatePriorCurrentState.document.residues).toBe(sourceCurrentState.document.residues);
  expect(candidatePriorCurrentState.document.features).toEqual(
    sourceCurrentState.document.features,
  );
  expect(candidatePriorCurrentState.document.primers).toEqual(sourceCurrentState.document.primers);
  expect(candidatePriorCurrentState.document.metadata["properties"]).toEqual(
    sourceCurrentState.document.metadata["properties"],
  );
  expect(candidateCurrentState.document.residues).toBe(expectedResidues);
  expect(candidateCurrentState.document.revision).toBe(source.document.revision + 1);
  expect(candidateCurrentState.document.features).toEqual(source.document.features);
  expect(candidateCurrentState.document.primers).toEqual(source.document.primers);
  expect(candidateCurrentState.document.metadata["properties"]).toEqual(
    source.document.metadata["properties"],
  );
}

function expectCandidateReadback(
  source: NativeExchangeSource,
  candidateBytes: Uint8Array,
  expectedInputSummary: Readonly<Record<string, string>>,
  variant: ControlledHistoryCandidateVariant,
): { readonly document: MoleculeDocument; readonly history: HistoryGraph } {
  const profile = candidateProfileForVariant(variant);
  expect(profile.operationSummary).toEqual(expectedInputSummary);
  expectRetainedOpaquePackets(source.bytes, candidateBytes);
  const candidateDocument = requireOk(
    parseSnapGeneDna(candidateBytes, {
      documentId: source.document.documentId,
      revision: source.document.revision + 1,
      name: source.document.name,
    }),
    "parse controlled candidate",
  );
  const expectedResidues = expectedCandidateResidues(source, profile);
  expectChangedCandidateDocument(source, candidateDocument, profile, expectedResidues);
  const candidateHistory = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(candidateDocument), "decode candidate History"),
    "expected candidate History graph",
  );
  expect(candidateHistory.events).toHaveLength(source.history.events.length + 1);
  expect(candidateHistory.states).toHaveLength(source.history.states.length + 1);
  expectRetainedSourcePrefix(source.history, candidateHistory);
  expectRetainedParentChildLinks(candidateHistory);
  expectCandidateNewEvent(
    source,
    candidateHistory,
    new Set(source.history.events.map((event) => event.id)),
    expectedInputSummary,
    profile.operationLabel,
  );
  expectCandidateStates(source, candidateHistory, expectedResidues);
  return { document: candidateDocument, history: candidateHistory };
}

interface D4ReferenceReadback {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
  readonly treeXml: string;
}

function expectD4ReferenceArtifact(
  artifact: VerifiedD4ReferenceArtifact,
  expectedPrimerCount: number,
): D4ReferenceReadback {
  const label = `D4 reference case ${artifact.caseId}`;
  expect(artifact.expectedSha256, `${label} verified hash`).toBe(sha256Hex(artifact.bytes));
  const document = requireOk(
    parseSnapGeneDna(artifact.bytes, {
      documentId: `d4-reference-readback:${artifact.caseId}`,
      revision: 1,
      name: `D4 reference readback ${artifact.caseId}`,
    }),
    `${label} parse`,
  );
  expect(document.residues, `${label} residues`).toBe("ATGCGTACGTAAGTT");
  expect(document.residues, `${label} residue length`).toHaveLength(15);
  expect(document.primers, `${label} document primers`).toHaveLength(expectedPrimerCount);
  const history = requireValue(
    requireOk(decodeSnapgeneNativeDocumentHistory(document), `${label} decode History`),
    `${label} expected History graph`,
  );
  expect(history.events, `${label} events`).toHaveLength(3);
  expect(history.states, `${label} states`).toHaveLength(3);
  expectRetainedParentChildLinks(history);
  expect(history.currentEventId).toBe("snapgene:native:event:2");
  expect(history.currentStateId).toBe("snapgene:native:state:2");

  const eventsById = new Map(history.events.map((event) => [event.id, event]));
  expect([...eventsById.keys()].sort()).toEqual([
    "snapgene:native:event:0",
    "snapgene:native:event:1",
    "snapgene:native:event:2",
  ]);
  const rootEvent = requireValue(eventsById.get("snapgene:native:event:0"), `${label} root event`);
  const createdEvent = requireValue(
    eventsById.get("snapgene:native:event:1"),
    `${label} created event`,
  );
  const currentEvent = requireValue(
    eventsById.get("snapgene:native:event:2"),
    `${label} current event`,
  );

  expect(rootEvent.operation.label).toBe("Parent source.dna");
  expect(rootEvent.parents).toEqual([]);
  expect(rootEvent.children).toEqual(["snapgene:native:event:1"]);
  expect(rootEvent.outputStateIds).toEqual(["snapgene:native:state:0"]);
  expect(rootEvent.inputs).toEqual([]);

  expect(createdEvent.operation.label).toBe("newFileFromSelection");
  expect(createdEvent.parents).toEqual(["snapgene:native:event:0"]);
  expect(createdEvent.children).toEqual(["snapgene:native:event:2"]);
  expect(createdEvent.outputStateIds).toEqual(["snapgene:native:state:1"]);
  expect(createdEvent.inputs).toHaveLength(1);
  expect(createdEvent.inputs[0]?.stateId).toBe("snapgene:native:state:0");
  expect(createdEvent.inputs[0]?.contribution).toEqual({ kind: "unknown", raw: {} });

  expect(currentEvent.operation.label).toBe("insert");
  expect(currentEvent.parents).toEqual(["snapgene:native:event:1"]);
  expect(currentEvent.children).toEqual([]);
  expect(currentEvent.outputStateIds).toEqual(["snapgene:native:state:2"]);
  expect(currentEvent.inputs).toHaveLength(1);
  expect(currentEvent.inputs[0]?.stateId).toBe("snapgene:native:state:1");
  expect(currentEvent.inputs[0]?.contribution).toEqual({
    kind: "unknown",
    raw: D4_INPUT_SUMMARY,
  });
  expect(currentEvent.operation.parameters).toMatchObject({
    snapgene: {
      operation: "insert",
      attributes: { operation: "insert" },
      inputSummaries: [D4_INPUT_SUMMARY],
    },
  });
  expect(eventNodeAttributes(history, currentEvent.id)).toMatchObject({ operation: "insert" });

  const rootState = availableSnapshotState(history, "snapgene:native:state:0");
  const createdState = availableSnapshotState(history, "snapgene:native:state:1");
  const currentState = availableSnapshotState(history, "snapgene:native:state:2");
  expect(rootState.document.residues).toBe("GATTACAGCTAGTA");
  expect(createdState.document.residues).toBe("ATGCGTACGTAGTT");
  expect(currentState.document.residues).toBe("ATGCGTACGTAAGTT");
  expect(currentState.document.residues).toHaveLength(15);
  expect(currentState.document.primers).toHaveLength(expectedPrimerCount);

  const treeXml = candidateTreeXml(artifact.bytes);
  expect(treeXml).toContain('operation="insert"><InputSummary manipulation="insertAt" val1="10"/>');
  expect(treeXml.match(/<InputSummary manipulation="insertAt" val1="10"\/>/gu)?.length).toBe(1);
  expect(treeXml).toContain('seqLen="15"');
  return { document, history, treeXml };
}

function expectRetainedD4HistoryStructure(
  candidateHistory: HistoryGraph,
  referenceHistory: HistoryGraph,
): void {
  expect(referenceHistory.currentEventId).toBe(candidateHistory.currentEventId);
  expect(referenceHistory.currentStateId).toBe(candidateHistory.currentStateId);
  expect(referenceHistory.events.map((event) => event.id)).toEqual(
    candidateHistory.events.map((event) => event.id),
  );
  const candidateEventsById = new Map(candidateHistory.events.map((event) => [event.id, event]));
  for (const referenceEvent of referenceHistory.events) {
    const retainedEvent = candidateEventsById.get(referenceEvent.id);
    expect(
      retainedEvent,
      `reference event ${referenceEvent.id} has no candidate source`,
    ).toBeDefined();
    if (retainedEvent === undefined) continue;
    expect(referenceEvent.operation.label).toBe(retainedEvent.operation.label);
    expect(referenceEvent.parents).toEqual(retainedEvent.parents);
    expect(referenceEvent.children).toEqual(retainedEvent.children);
    expect(referenceEvent.outputStateIds).toEqual(retainedEvent.outputStateIds);
    expect(referenceEvent.inputs).toEqual(retainedEvent.inputs);
    expect(referenceEvent.revision).toBe(retainedEvent.revision);
  }
  expect(referenceHistory.states.map((state) => state.stateId)).toEqual(
    candidateHistory.states.map((state) => state.stateId),
  );
}

describe("controlled fixed synthetic native History candidate profiles", () => {
  it("emits D1 with an empty summary while preserving source bytes, ancestry and opaque packets", () => {
    const source = buildControlledNativeHistorySource();
    const originalBytes = source.bytes.slice();
    const originalHash = sha256Hex(source.bytes);

    const candidateBytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D1_VARIANT),
      "emit controlled D1 Replace 8 candidate",
    );

    expect(candidateBytes).not.toEqual(source.bytes);
    expect(sha256Hex(candidateBytes)).not.toBe(originalHash);
    expect(source.bytes).toEqual(originalBytes);
    expect(sha256Hex(source.bytes)).toBe(originalHash);

    const candidate = expectCandidateReadback(source, candidateBytes, D1_INPUT_SUMMARY, D1_VARIANT);
    const treeXml = candidateTreeXml(candidateBytes);
    expect(treeXml).toContain("<InputSummary/>");
    expect(treeXml).toContain('resurrectable="1" operation="newFileFromSelection"');
    expect(treeXml.match(/resurrectable="1"/gu)?.length).toBe(2);
    expect(NATIVE_HISTORY_FIXED_REPLACE_PROFILE).toBe(
      "snapgene-native-history-synthetic-replace-8-v1",
    );
    expect(
      CONTROLLED_HISTORY_CANDIDATE_PROFILES.find((profile) => profile.variant === D1_VARIANT),
    ).toMatchObject({
      caseId: "D1",
      variant: D1_VARIANT,
      profile: NATIVE_HISTORY_FIXED_REPLACE_PROFILE,
      operationSummary: D1_INPUT_SUMMARY,
    });

    const refusal = decideNativeHistoryExchange({
      source,
      candidate,
    });
    expect(refusal.outcome).toBe("unsupported-change-refusal");
    if (refusal.outcome !== "unsupported-change-refusal") return;
    expect("bytes" in refusal).toBe(false);
    expect(source.bytes).toEqual(originalBytes);

    const classification = classifyControlledExchangeChange(source, candidate);
    expect(classification.kind).toBe("changed-existing-source-refusal");
    expect("bytes" in classification).toBe(false);
    if (classification.kind === "changed-existing-source-refusal") {
      expect(classification.changedPaths).toContain("$.candidate.document.residues");
    }
  });

  it("emits D3 with exact replace 7..7 operation information without changing D1", () => {
    const source = buildControlledNativeHistorySource();
    const originalBytes = source.bytes.slice();
    const originalHash = sha256Hex(source.bytes);

    const d1Bytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D1_VARIANT),
      "emit controlled D1 Replace 8 candidate",
    );
    const candidateBytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D3_VARIANT),
      "emit controlled D3 Replace 8 candidate",
    );

    expect(candidateBytes).not.toEqual(source.bytes);
    expect(candidateBytes).not.toEqual(d1Bytes);
    expect(sha256Hex(candidateBytes)).not.toBe(originalHash);
    expect(source.bytes).toEqual(originalBytes);
    expect(sha256Hex(source.bytes)).toBe(originalHash);

    const candidate = expectCandidateReadback(source, candidateBytes, D3_INPUT_SUMMARY, D3_VARIANT);
    const treeXml = candidateTreeXml(candidateBytes);
    expect(treeXml).toContain(
      'operation="replace"><InputSummary manipulation="replace" val1="7" val2="7"/>',
    );
    expect(
      treeXml.match(/<InputSummary manipulation="replace" val1="7" val2="7"\/>/gu)?.length,
    ).toBe(1);
    expect(treeXml.match(/<InputSummary\/>/gu)?.length).toBe(1);
    expect(treeXml.match(/resurrectable="1"/gu)?.length).toBe(2);
    expect(D3_INPUT_SUMMARY).toEqual({
      manipulation: "replace",
      val1: "7",
      val2: "7",
    });
    expect(
      CONTROLLED_HISTORY_CANDIDATE_PROFILES.find((profile) => profile.variant === D3_VARIANT),
    ).toMatchObject({
      caseId: "D3",
      variant: D3_VARIANT,
      profile: NATIVE_HISTORY_FIXED_REPLACE_PROFILE,
      operationSummary: D3_INPUT_SUMMARY,
    });
    expect(candidate.history.events).toHaveLength(source.history.events.length + 1);

    const refusal = decideNativeHistoryExchange({
      source,
      candidate,
    });
    expect(refusal.outcome).toBe("unsupported-change-refusal");
    if (refusal.outcome !== "unsupported-change-refusal") return;
    expect("bytes" in refusal).toBe(false);
    expect(source.bytes).toEqual(originalBytes);

    const classification = classifyControlledExchangeChange(source, candidate);
    expect(classification.kind).toBe("changed-existing-source-refusal");
    expect("bytes" in classification).toBe(false);
  });

  it("emits D4 insertAt 10 with exact inserted base, label and summary without changing D1/D3", () => {
    const source = buildControlledNativeHistorySource();
    const originalBytes = source.bytes.slice();
    const originalHash = sha256Hex(source.bytes);

    const d1Bytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D1_VARIANT),
      "emit controlled D1 Replace 8 candidate",
    );
    const d3Bytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D3_VARIANT),
      "emit controlled D3 Replace 8 candidate",
    );
    const candidateBytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D4_VARIANT),
      "emit controlled D4 InsertAt 10 candidate",
    );

    expect(candidateBytes).not.toEqual(source.bytes);
    expect(candidateBytes).not.toEqual(d1Bytes);
    expect(candidateBytes).not.toEqual(d3Bytes);
    expect(sha256Hex(candidateBytes)).not.toBe(originalHash);
    expect(source.bytes).toEqual(originalBytes);
    expect(sha256Hex(source.bytes)).toBe(originalHash);

    const candidate = expectCandidateReadback(source, candidateBytes, D4_INPUT_SUMMARY, D4_VARIANT);
    expect(candidate.document.residues).toBe("GATCCTAGCAATGCAGT");
    expect(candidate.document.residues).toHaveLength(source.document.residues.length + 1);
    expect(candidate.document.primers.map((entry) => entry.name)).toEqual([
      CONTROLLED_CURRENT_CASE.primerName,
    ]);
    expect(candidate.history.events).toHaveLength(3);

    const treeXml = candidateTreeXml(candidateBytes);
    expect(treeXml).toContain('seqLen="17"');
    expect(treeXml).toContain(
      'operation="insert"><InputSummary manipulation="insertAt" val1="10"/>',
    );
    expect(treeXml.match(/<InputSummary manipulation="insertAt" val1="10"\/>/gu)?.length).toBe(1);
    expect(treeXml.match(/<InputSummary\/>/gu)?.length).toBe(1);
    expect(treeXml.match(/resurrectable="1"/gu)?.length).toBe(2);
    expect(NATIVE_HISTORY_FIXED_INSERT_PROFILE).toBe(
      "snapgene-native-history-synthetic-insert-at-10-v1",
    );
    expect(
      CONTROLLED_HISTORY_CANDIDATE_PROFILES.find((profile) => profile.variant === D4_VARIANT),
    ).toMatchObject({
      caseId: "D4",
      variant: D4_VARIANT,
      profile: NATIVE_HISTORY_FIXED_INSERT_PROFILE,
      operationLabel: "insert",
      operationSummary: D4_INPUT_SUMMARY,
      edit: { kind: "insert", position: FIXED_INSERT_POSITION, base: "A" },
    });

    const refusal = decideNativeHistoryExchange({
      source,
      candidate,
    });
    expect(refusal.outcome).toBe("unsupported-change-refusal");
    if (refusal.outcome !== "unsupported-change-refusal") return;
    expect("bytes" in refusal).toBe(false);
    expect(source.bytes).toEqual(originalBytes);

    const classification = classifyControlledExchangeChange(source, candidate);
    expect(classification.kind).toBe("changed-existing-source-refusal");
    expect("bytes" in classification).toBe(false);
    if (classification.kind === "changed-existing-source-refusal") {
      expect(classification.changedPaths).toContain("$.candidate.document.residues");
    }
  });

  it("emits D5 insertAt 5 from the exact D4 output without changing D1/D3/D4", () => {
    const source = buildControlledNativeHistorySource();
    const originalBytes = source.bytes.slice();
    const originalHash = sha256Hex(source.bytes);

    const d1Bytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D1_VARIANT),
      "emit controlled D1 Replace 8 candidate",
    );
    const d3Bytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D3_VARIANT),
      "emit controlled D3 Replace 8 candidate",
    );
    const d4Bytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D4_VARIANT),
      "emit controlled D4 InsertAt 10 candidate",
    );
    const d4Hash = sha256Hex(d4Bytes);
    const d4OriginalBytes = d4Bytes.slice();
    const d4Source = bindCandidateSource(d4Bytes, source, "bind D4 emitted candidate as D5 source");

    const candidateBytes = requireOk(
      emitControlledNativeHistoryCandidate(d4Source, D5_VARIANT),
      "emit controlled D5 InsertAt 5 candidate",
    );

    expect(d4Source.binding.bytesSha256).toBe(d4Hash);
    expect(candidateBytes).not.toEqual(d4Bytes);
    expect(candidateBytes).not.toEqual(d1Bytes);
    expect(candidateBytes).not.toEqual(d3Bytes);
    expect(sha256Hex(d4Bytes)).toBe(d4Hash);
    expect(d4Bytes).toEqual(d4OriginalBytes);
    expect(source.bytes).toEqual(originalBytes);
    expect(sha256Hex(source.bytes)).toBe(originalHash);

    const candidate = expectCandidateReadback(
      d4Source,
      candidateBytes,
      D5_INPUT_SUMMARY,
      D5_VARIANT,
    );
    expect(candidate.document.residues).toBe("GATCCCTAGCAATGCAGT");
    expect(candidate.document.residues).toHaveLength(d4Source.document.residues.length + 1);
    expect(candidate.history.events).toHaveLength(4);
    expect(candidate.history.events.map((event) => event.id).sort()).toEqual([
      "snapgene:native:event:0",
      "snapgene:native:event:1",
      "snapgene:native:event:2",
      "snapgene:native:event:3",
    ]);
    expect(candidate.history.currentEventId).toBe("snapgene:native:event:3");
    expect(candidate.history.currentStateId).toBe("snapgene:native:state:3");

    const treeXml = candidateTreeXml(candidateBytes);
    expect(treeXml).toContain('seqLen="18"');
    expect(treeXml).toContain(
      'operation="insert"><InputSummary manipulation="insertAt" val1="5"/>',
    );
    expect(treeXml.match(/<InputSummary manipulation="insertAt" val1="5"\/>/gu)?.length).toBe(1);
    expect(treeXml.match(/<InputSummary\/>/gu)?.length).toBe(1);
    expect(treeXml.match(/resurrectable="1"/gu)?.length).toBe(3);
    expect(NATIVE_HISTORY_FIXED_INSERT_5_PROFILE).toBe(
      "snapgene-native-history-synthetic-insert-at-5-v1",
    );
    expect(
      CONTROLLED_HISTORY_CANDIDATE_PROFILES.find((profile) => profile.variant === D5_VARIANT),
    ).toMatchObject({
      caseId: "D5",
      variant: D5_VARIANT,
      profile: NATIVE_HISTORY_FIXED_INSERT_5_PROFILE,
      operationLabel: "insert",
      operationSummary: D5_INPUT_SUMMARY,
      edit: { kind: "insert", position: FIXED_INSERT_5_POSITION, base: D5_INSERTED_BASE },
    });

    const refusal = decideNativeHistoryExchange({
      source: d4Source,
      candidate,
    });
    expect(refusal.outcome).toBe("unsupported-change-refusal");
    if (refusal.outcome !== "unsupported-change-refusal") return;
    expect("bytes" in refusal).toBe(false);
    expect(d4Source.bytes).toEqual(d4OriginalBytes);

    const classification = classifyControlledExchangeChange(d4Source, candidate);
    expect(classification.kind).toBe("changed-existing-source-refusal");
    expect("bytes" in classification).toBe(false);
    if (classification.kind === "changed-existing-source-refusal") {
      expect(classification.changedPaths).toContain("$.candidate.document.residues");
    }

    const tamperedD4Source: NativeExchangeSource = {
      ...d4Source,
      binding: { ...d4Source.binding, bytesSha256: "0".repeat(64) },
    };
    const tamperedResult = emitControlledNativeHistoryCandidate(tamperedD4Source, D5_VARIANT);
    expect(tamperedResult.ok).toBe(false);
    if (!tamperedResult.ok) {
      expect(tamperedResult.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "codec.history.native-positive-unverified",
          path: "$.source.binding",
        }),
      );
    }

    const d5OriginalBytes = candidateBytes.slice();
    const d5Hash = sha256Hex(candidateBytes);
    const d5Source = bindCandidateSource(candidateBytes, d4Source, "bind D5 emitted candidate");
    expect(d5Source.binding.bytesSha256).toBe(d5Hash);
    const reusedBytes = requireOk(
      emitControlledNativeHistoryCandidate(d5Source, D5_VARIANT),
      "continue D5 emitted candidate with the shared D5 profile",
    );
    expect(reusedBytes).not.toEqual(candidateBytes);
    const reusedCandidate = expectCandidateReadback(
      d5Source,
      reusedBytes,
      D5_INPUT_SUMMARY,
      D5_VARIANT,
    );
    expect(reusedCandidate.document.residues).toBe("GATCCCCTAGCAATGCAGT");
    expect(reusedCandidate.document.residues).toHaveLength(19);
    expect(reusedCandidate.history.events).toHaveLength(5);
    expect(reusedCandidate.history.currentEventId).toBe("snapgene:native:event:4");
    expect(reusedCandidate.history.currentStateId).toBe("snapgene:native:state:4");
    expect(nodePacketIds(reusedBytes)).toEqual([0, 1, 2, 3]);
    expect(d5Source.bytes).toEqual(d5OriginalBytes);
    expect(sha256Hex(candidateBytes)).toBe(d5Hash);
    expect(d4Source.bytes).toEqual(d4OriginalBytes);
    expect(source.bytes).toEqual(originalBytes);
  });

  it("binds source identity and preserves unchanged source bytes through the refusal path", () => {
    const source = buildControlledNativeHistorySource();
    const originalBytes = source.bytes.slice();
    const originalHash = sha256Hex(source.bytes);
    expect(source.binding.bytesSha256).toBe(originalHash);
    expect(source.binding.documentFingerprint).toMatch(/^[0-9a-f]{64}$/u);
    expect(source.binding.historyFingerprint).toMatch(/^[0-9a-f]{64}$/u);

    const unchanged = classifyControlledExchangeChange(source, {
      document: source.document,
      history: source.history,
    });
    expect(unchanged.kind).toBe("unchanged-preservation");
    if (unchanged.kind === "unchanged-preservation") {
      expect(unchanged.bytes).toBe(source.bytes);
      expect(unchanged.historyFingerprint).toBe(source.binding.historyFingerprint);
    }
    expect(source.bytes).toEqual(originalBytes);
    expect(sha256Hex(source.bytes)).toBe(originalHash);
  });

  it("refuses tampered source identities and sources outside the fixed C-profile", () => {
    const source = buildControlledNativeHistorySource();
    const originalBytes = source.bytes.slice();
    for (const field of ["bytesSha256", "documentFingerprint", "historyFingerprint"] as const) {
      const tampered: NativeExchangeSource = {
        ...source,
        binding: { ...source.binding, [field]: "0".repeat(64) },
      };
      const tamperedResult = emitControlledNativeHistoryCandidate(tampered, D3_VARIANT);
      expect(tamperedResult.ok, `tampered ${field}`).toBe(false);
      if (!tamperedResult.ok) {
        expect(tamperedResult.diagnostics).toContainEqual(
          expect.objectContaining({
            code: "codec.history.native-positive-unverified",
            path: "$.source.binding",
          }),
        );
      }
      const classification = classifyControlledExchangeChange(tampered, {
        document: source.document,
        history: source.history,
      });
      expect(classification.kind, `tampered ${field} classification`).toBe(
        "source-identity-refusal",
      );
      expect("bytes" in classification).toBe(false);
      expect(source.bytes).toEqual(originalBytes);
    }

    const plainDocument = buildControlledPlainCurrentDocument();
    const baseBytes = requireOk(
      writeLegacyFixtureSnapGeneDna(plainDocument),
      "write base document",
    );
    const parsedBase = requireOk(
      parseSnapGeneDna(baseBytes, {
        documentId: plainDocument.documentId,
        revision: plainDocument.revision,
        name: plainDocument.name,
      }),
      "parse base document",
    );
    const nonHistorySource = bindNativeExchangeSource(baseBytes, parsedBase, source.history);
    const nonHistoryResult = emitControlledNativeHistoryCandidate(nonHistorySource, D1_VARIANT);
    expect(nonHistoryResult.ok).toBe(false);
    if (!nonHistoryResult.ok) {
      expect(nonHistoryResult.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "codec.history.native-positive-unsupported",
          path: "$.source.history",
        }),
      );
    }
    expect(nonHistorySource.bytes).toEqual(baseBytes);
  });

  it("refuses inconsistent relationships, stale bindings and unavailable snapshots without emitting bytes", () => {
    const base = buildControlledNativeHistorySource();

    const duplicateInputBytes = mutateTreeXml(base.bytes, (xml) => {
      const child = /<Node\b[^>]*\bID="0"[^>]*\/>/u.exec(xml)?.[0];
      if (child === undefined) throw new Error("controlled source tree child node was not found");
      return xml.replace(child, `${child}${child}`);
    });
    const duplicateInputSource = reauthorSource(
      duplicateInputBytes,
      base,
      "duplicate event input source",
    );
    expect(
      duplicateInputSource.history.events.find((event) => event.id === "snapgene:native:event:1")
        ?.inputs,
    ).toHaveLength(2);
    expectEmitterRefusal(
      duplicateInputSource,
      D5_VARIANT,
      "inconsistent event/state relationship",
      {
        code: "codec.history.native-positive-unsupported",
        path: "$.source.history",
        message: "Source event must reference only its linear predecessor snapshot input",
      },
    );

    const d4Bytes = requireOk(
      emitControlledNativeHistoryCandidate(base, D4_VARIANT),
      "emit D4 bytes for stale binding case",
    );
    expectEmitterRefusal({ ...base, bytes: d4Bytes }, D5_VARIANT, "stale source binding", {
      code: "codec.history.native-positive-unverified",
      path: "$.source.document",
      message: "Source parsed document is not the document encoded by source bytes",
    });

    const unavailableBytes = replaceNodePacket(base.bytes, 0, modifierOnlyNodePacket(0));
    const unavailableSource = reauthorSource(unavailableBytes, base, "unavailable snapshot source");
    expect(
      unavailableSource.history.states.find((state) => state.stateId === "snapgene:native:state:0"),
    ).toMatchObject({ kind: "snapshot", availability: "unavailable" });
    expectEmitterRefusal(unavailableSource, D5_VARIANT, "unavailable source snapshot", {
      code: "codec.history.native-positive-unsupported",
      path: "$.source.history",
      message: "Source History is not a sequential controlled root-to-current chain",
    });
  });

  it("refuses mismatched current-state associations, ambiguous roots and unknown base packets without emitting bytes", () => {
    const base = buildControlledNativeHistorySource();

    const mismatchedCurrentStateSource: NativeExchangeSource = {
      ...base,
      history: { ...base.history, currentStateId: "snapgene:native:state:0" },
    };
    expectEmitterRefusal(
      mismatchedCurrentStateSource,
      D5_VARIANT,
      "mismatched current-state association",
      {
        code: "codec.history.native-positive-unverified",
        path: "$.source.history",
        message: "Source History graph is not the graph retained by source bytes",
      },
    );

    const revisedDocument: MoleculeDocument = {
      ...base.document,
      revision: base.document.revision + 1,
    };
    expectEmitterRefusal(
      { ...base, document: revisedDocument },
      D5_VARIANT,
      "current-state document revision association mismatch",
      {
        code: "codec.history.native-positive-unverified",
        path: "$.source.history",
        message: "Source History graph is not the graph retained by source bytes",
      },
    );

    const ambiguousRootBytes = mutateTreeXml(base.bytes, (xml) => {
      const prefix = "<HistoryTree>";
      const suffix = "</HistoryTree>";
      const inner = xml.slice(prefix.length, xml.length - suffix.length);
      return `${prefix}${inner}${inner}${suffix}`;
    });
    const ambiguousRootDocument = requireOk(
      parseSnapGeneDna(ambiguousRootBytes, {
        documentId: base.document.documentId,
        revision: base.document.revision,
        name: base.document.name,
      }),
      "parse ambiguous root source",
    );
    const ambiguousRootSource = bindNativeExchangeSource(
      ambiguousRootBytes,
      ambiguousRootDocument,
      base.history,
    );
    expectEmitterRefusal(ambiguousRootSource, D5_VARIANT, "ambiguous current tree root", {
      code: "codec.history.native-positive-unsupported",
      path: "$.source.history",
      message: "Source bytes do not retain a decodable native History graph",
    });

    const unknownBlockBytes = concatRawBytes([
      base.bytes,
      rawTlvPacket(0x42, new Uint8Array([1, 2, 3])),
    ]);
    const unknownBlockSource = reauthorSource(
      unknownBlockBytes,
      base,
      "unknown base packet source",
    );
    expectEmitterRefusal(unknownBlockSource, D5_VARIANT, "unknown base packet layout", {
      code: "codec.history.native-positive-unsupported",
      path: "$.source.bytes",
      message:
        "Fixed positive emitter requires the controlled base and single-tree/sequential-node packet layout",
    });
  });

  it("refuses a valid forked native History source at the branch-descendant guard", () => {
    // Native History roots the tree at the current event, so the fork's two
    // sibling children merge into the current event 3.
    const source = buildForkedNativeHistorySource();
    expect(parseHistoryGraph(source.history).ok).toBe(true);
    expect(source.history.events.map((event) => event.id).sort()).toEqual([
      "snapgene:native:event:0",
      "snapgene:native:event:1",
      "snapgene:native:event:2",
      "snapgene:native:event:3",
    ]);
    expect(source.history.states).toHaveLength(4);
    expect(
      source.history.states.every(
        (state) => state.kind === "snapshot" && state.availability === "available",
      ),
    ).toBe(true);
    expect(source.history.branches).toHaveLength(1);
    expect(source.history.currentEventId).toBe("snapgene:native:event:3");
    expect(source.history.branches[0]?.headEventId).toBe(source.history.currentEventId);
    const forkParent = source.history.events.find(
      (event) => event.id === "snapgene:native:event:0",
    );
    expect(forkParent?.parents).toEqual([]);
    expect(forkParent?.children).toEqual(["snapgene:native:event:1", "snapgene:native:event:2"]);
    expectRetainedParentChildLinks(source.history);

    const originalBytes = source.bytes.slice();
    const originalHash = sha256Hex(source.bytes);
    expectEmitterRefusal(source, D5_VARIANT, "forked native History source", {
      code: "codec.history.native-positive-unsupported",
      path: "$.source.history",
      message: "Source event must link only to its single linear successor",
    });
    expect(source.bytes).toEqual(originalBytes);
    expect(sha256Hex(source.bytes)).toBe(originalHash);
  });

  it("refuses retained opaque legacy History blocks on current and non-current events before emission", () => {
    const base = buildControlledNativeHistorySource();
    const baseBytes = base.bytes.slice();
    const baseHash = sha256Hex(base.bytes);

    const opaqueCurrentBytes = mutateTreeXml(base.bytes, (xml) => {
      const mutated = xml.replace(
        "</Node></HistoryTree>",
        '<Features nextValidID="1"><Feature name="opaque-current"/></Features></Node></HistoryTree>',
      );
      if (mutated === xml) throw new Error("controlled source tree root was not found");
      return mutated;
    });
    const opaqueCurrentSource = reauthorSource(
      opaqueCurrentBytes,
      base,
      "current event opaque legacy block source",
    );
    expect(
      opaqueCurrentSource.history.events.find((event) => event.id === "snapgene:native:event:1")
        ?.legacyBlocks,
    ).toMatchObject([{ blockType: "snapgene-native-history-tree-section" }]);
    expectEmitterRefusal(opaqueCurrentSource, D5_VARIANT, "current event opaque legacy block", {
      code: "codec.history.native-positive-unsupported",
      path: "$.source.history",
      message: "Unknown or opaque legacy records are unavailable to linear profiles",
    });
    expect(opaqueCurrentSource.bytes).toEqual(opaqueCurrentBytes);

    const opaqueRetainedBytes = mutateTreeXml(base.bytes, (xml) => {
      const retained = /<Node\b[^>]*\bID="0"[^>]*\/>/u.exec(xml)?.[0];
      if (retained === undefined) {
        throw new Error("controlled source tree retained node was not found");
      }
      return xml.replace(
        retained,
        `${retained.slice(0, -2)}><Primers><Primer name="opaque-retained"/></Primers></Node>`,
      );
    });
    const opaqueRetainedSource = reauthorSource(
      opaqueRetainedBytes,
      base,
      "retained event opaque legacy block source",
    );
    expect(
      opaqueRetainedSource.history.events.find((event) => event.id === "snapgene:native:event:0")
        ?.legacyBlocks,
    ).toMatchObject([{ blockType: "snapgene-native-history-tree-section" }]);
    expectEmitterRefusal(
      opaqueRetainedSource,
      D5_VARIANT,
      "retained non-current event opaque legacy block",
      {
        code: "codec.history.native-positive-unsupported",
        path: "$.source.history",
        message: "Unknown or opaque legacy records are unavailable to linear profiles",
      },
    );
    expect(opaqueRetainedSource.bytes).toEqual(opaqueRetainedBytes);
    expect(base.bytes).toEqual(baseBytes);
    expect(sha256Hex(base.bytes)).toBe(baseHash);
  });

  it("allows the maximum safe successor revision from a source at MAX_SAFE_INTEGER - 1", () => {
    const base = buildControlledNativeHistorySource();
    const baseBytes = base.bytes.slice();
    const baseHash = sha256Hex(base.bytes);
    const source = controlledSourceAtRuntimeRevision(base, Number.MAX_SAFE_INTEGER - 1);
    const sourceBytes = source.bytes.slice();
    const sourceHash = sha256Hex(source.bytes);

    expect(source.document.revision).toBe(Number.MAX_SAFE_INTEGER - 1);
    const candidateBytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D1_VARIANT),
      "emit controlled D1 candidate at maximum safe successor revision",
    );

    expect(candidateBytes).not.toEqual(source.bytes);
    expect(source.bytes).toEqual(sourceBytes);
    expect(sha256Hex(source.bytes)).toBe(sourceHash);
    expect(base.bytes).toEqual(baseBytes);
    expect(sha256Hex(base.bytes)).toBe(baseHash);

    const candidate = expectCandidateReadback(source, candidateBytes, D1_INPUT_SUMMARY, D1_VARIANT);
    expect(candidate.document.revision).toBe(Number.MAX_SAFE_INTEGER);
    const currentState = availableSnapshotState(
      candidate.history,
      candidate.history.currentStateId,
    );
    expect(currentState.revision).toBe(Number.MAX_SAFE_INTEGER);
    expect(currentState.document.revision).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("refuses advancing a source at exact MAX_SAFE_INTEGER revision before emission", () => {
    const base = buildControlledNativeHistorySource();
    const baseBytes = base.bytes.slice();
    const baseHash = sha256Hex(base.bytes);
    const source = controlledSourceAtRuntimeRevision(base, Number.MAX_SAFE_INTEGER);
    const sourceBytes = source.bytes.slice();
    const sourceHash = sha256Hex(source.bytes);

    expect(source.document.revision).toBe(Number.MAX_SAFE_INTEGER);
    expectEmitterRefusal(
      source,
      D1_VARIANT,
      "revision-exhausted source at exact MAX_SAFE_INTEGER",
      {
        code: "codec.history.native-positive-unsupported",
        path: "$.source.document.revision",
        message: `Candidate successor revision exceeds ${String(Number.MAX_SAFE_INTEGER)}`,
      },
    );
    expect(source.bytes).toEqual(sourceBytes);
    expect(sha256Hex(source.bytes)).toBe(sourceHash);
    expect(base.bytes).toEqual(baseBytes);
    expect(sha256Hex(base.bytes)).toBe(baseHash);
  });
});

function withArtifactOutputEnv<T>(value: string | undefined, action: () => T): T {
  const previous = process.env[CONTROLLED_ARTIFACT_OUTPUT_ENV];
  if (value === undefined) {
    delete process.env[CONTROLLED_ARTIFACT_OUTPUT_ENV];
  } else {
    process.env[CONTROLLED_ARTIFACT_OUTPUT_ENV] = value;
  }
  try {
    return action();
  } finally {
    if (previous === undefined) {
      delete process.env[CONTROLLED_ARTIFACT_OUTPUT_ENV];
    } else {
      process.env[CONTROLLED_ARTIFACT_OUTPUT_ENV] = previous;
    }
  }
}

function withDReferenceManifestEnv<T>(value: string | undefined, action: () => T): T {
  const previous = process.env[D_REFERENCE_MANIFEST_ENV];
  if (value === undefined) {
    delete process.env[D_REFERENCE_MANIFEST_ENV];
  } else {
    process.env[D_REFERENCE_MANIFEST_ENV] = value;
  }
  try {
    return action();
  } finally {
    if (previous === undefined) {
      delete process.env[D_REFERENCE_MANIFEST_ENV];
    } else {
      process.env[D_REFERENCE_MANIFEST_ENV] = previous;
    }
  }
}

function withD4ReferenceManifestEnv<T>(value: string | undefined, action: () => T): T {
  const previous = process.env[D4_REFERENCE_RUN_MANIFEST_ENV];
  if (value === undefined) {
    delete process.env[D4_REFERENCE_RUN_MANIFEST_ENV];
  } else {
    process.env[D4_REFERENCE_RUN_MANIFEST_ENV] = value;
  }
  try {
    return action();
  } finally {
    if (previous === undefined) {
      delete process.env[D4_REFERENCE_RUN_MANIFEST_ENV];
    } else {
      process.env[D4_REFERENCE_RUN_MANIFEST_ENV] = previous;
    }
  }
}

function artifactOutputTarget(): { readonly directory: string; readonly cleanup: () => void } {
  const configured = process.env[CONTROLLED_ARTIFACT_OUTPUT_ENV]?.trim() ?? "";
  if (configured.length > 0) {
    return { directory: configured, cleanup: () => undefined };
  }
  const root = mkdtempSync(join(tmpdir(), "d-controlled-artifacts-"));
  return {
    directory: join(root, "output"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function withD5bArtifactOutputEnv<T>(value: string | undefined, action: () => T): T {
  const previous = process.env[CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV];
  if (value === undefined) {
    delete process.env[CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV];
  } else {
    process.env[CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV] = value;
  }
  try {
    return action();
  } finally {
    if (previous === undefined) {
      delete process.env[CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV];
    } else {
      process.env[CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV] = previous;
    }
  }
}

function d5bArtifactOutputTarget(): { readonly directory: string; readonly cleanup: () => void } {
  const configured = process.env[CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV]?.trim() ?? "";
  if (configured.length > 0) {
    return { directory: configured, cleanup: () => undefined };
  }
  const root = mkdtempSync(join(tmpdir(), "d5b-controlled-artifacts-"));
  return {
    directory: join(root, "acceptance"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function snapshotExistingFiles(
  root: string,
  excluded: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  if (!existsSync(root)) return files;
  for (const entry of readdirSync(root, { recursive: true })) {
    const relativePath = String(entry).replaceAll("\\", "/");
    if (excluded.has(relativePath)) continue;
    const fullPath = join(root, relativePath);
    if (!statSync(fullPath).isFile()) continue;
    files.set(relativePath, sha256Hex(new Uint8Array(readFileSync(fullPath))));
  }
  return files;
}

interface ControlledArtifactExpectation {
  readonly variant: ControlledHistoryCandidateVariant;
  readonly caseId: "D1" | "D3" | "D4" | "D5";
  readonly summary: Readonly<Record<string, string>>;
  readonly profile: string;
  readonly inputSource: NativeExchangeSource;
}

function expectArtifactCaseReadback(
  variant: ControlledHistoryCandidateVariant,
  candidate: { readonly document: MoleculeDocument; readonly history: HistoryGraph },
  fileBytes: Uint8Array,
): void {
  if (variant === D4_VARIANT) {
    expect(candidate.document.residues).toBe("ATGCGTACGTAAGTT");
    expect(candidate.document.residues).toHaveLength(15);
    expect(candidate.history.events).toHaveLength(3);
    expect(candidateTreeXml(fileBytes)).toContain(
      'operation="insert"><InputSummary manipulation="insertAt" val1="10"/>',
    );
  }
  if (variant === D5_VARIANT) {
    expect(candidate.document.residues).toBe("ATGCGCTACGTAAGTT");
    expect(candidate.document.residues).toHaveLength(16);
    expect(candidate.history.events).toHaveLength(4);
    expect(candidate.history.events.map((event) => event.id).sort()).toEqual([
      "snapgene:native:event:0",
      "snapgene:native:event:1",
      "snapgene:native:event:2",
      "snapgene:native:event:3",
    ]);
    expect(candidate.history.currentEventId).toBe("snapgene:native:event:3");
    expect(candidateTreeXml(fileBytes)).toContain(
      'operation="insert"><InputSummary manipulation="insertAt" val1="5"/>',
    );
  }
}

function expectControlledArtifactCandidate(
  entry: ControlledCandidateArtifact | undefined,
  expectation: ControlledArtifactExpectation,
  targetDirectory: string,
  referenceExpectedSha256: string,
  historicalCandidate: VerifiedPositiveReferenceCandidate | null,
): void {
  expect(entry).toBeDefined();
  if (entry === undefined) return;
  expect(entry.case).toBe(expectation.caseId);
  expect(entry.profile).toBe(expectation.profile);
  expect(entry.operationSummary).toEqual(expectation.summary);
  expect(entry.sourceSha256).toBe(expectation.inputSource.binding.bytesSha256);
  const fileBytes = new Uint8Array(readFileSync(join(targetDirectory, entry.filename)));
  expect(sha256Hex(fileBytes)).toBe(entry.sha256);
  expect(sha256Hex(fileBytes)).not.toBe(referenceExpectedSha256);
  if (expectation.variant === D1_VARIANT && historicalCandidate !== null) {
    expect(entry.sha256).toBe(historicalCandidate.expectedSha256);
    expect(sha256Hex(fileBytes)).toBe(historicalCandidate.expectedSha256);
    expect(fileBytes).toEqual(historicalCandidate.bytes);
  }
  if (expectation.variant !== D1_VARIANT && historicalCandidate !== null) {
    expect(entry.sha256).not.toBe(historicalCandidate.expectedSha256);
    expect(fileBytes).not.toEqual(historicalCandidate.bytes);
  }
  const directBytes = requireOk(
    emitControlledNativeHistoryCandidate(expectation.inputSource, expectation.variant),
    `emit ${expectation.caseId} controlled candidate`,
  );
  expect(fileBytes).toEqual(directBytes);
  const candidate = expectManifestCandidateReadback(
    expectation.inputSource,
    fileBytes,
    expectation.summary,
    expectation.variant,
  );
  expectArtifactCaseReadback(expectation.variant, candidate, fileBytes);
}

function expectD5ManifestBinding(
  manifest: ControlledCandidateArtifactManifest,
  d4Bytes: Uint8Array,
  referenceExpectedSha256: string,
): void {
  const d4Entry = manifest.candidates.find((candidate) => candidate.variant === D4_VARIANT);
  const d5Entry = manifest.candidates.find((candidate) => candidate.variant === D5_VARIANT);
  expect(d4Entry).toBeDefined();
  expect(d5Entry).toBeDefined();
  if (d4Entry === undefined || d5Entry === undefined) return;
  expect(d5Entry.sourceSha256).toBe(d4Entry.sha256);
  expect(d5Entry.sourceSha256).toBe(sha256Hex(d4Bytes));
  expect(d5Entry.sourceSha256).not.toBe(manifest.source.bytesSha256);
  expect(d5Entry.sourceSha256).not.toBe(referenceExpectedSha256);
}

describe("manifest-bound D reference source loader", () => {
  it("verifies manifest case, path, declaration fields and actual SHA-256 before parsing", () => {
    const root = mkdtempSync(join(tmpdir(), "d-reference-manifest-"));
    try {
      const fixturePath = join(root, "invalid-source.bin");
      const fixtureBytes = new TextEncoder().encode("not a SnapGene document");
      writeFileSync(fixturePath, fixtureBytes);
      const fixtureSha256 = sha256Hex(fixtureBytes);
      const writeManifest = (entries: unknown, filename: string): string => {
        const path = join(root, filename);
        writeFileSync(path, JSON.stringify({ entries }));
        return path;
      };

      const missingCase = writeManifest([], "missing-case.json");
      expect(() => loadManifestBoundNativeHistorySource(missingCase)).toThrow(
        new RegExp(`missing case ${D_REFERENCE_SOURCE_CASE_ID}`, "u"),
      );

      const missingFixture = writeManifest(
        [{ case_id: D_REFERENCE_SOURCE_CASE_ID }],
        "missing-fixture.json",
      );
      expect(() => loadManifestBoundNativeHistorySource(missingFixture)).toThrow(
        /no fixture record/u,
      );

      const missingPath = writeManifest(
        [{ case_id: D_REFERENCE_SOURCE_CASE_ID, fixture: { sha256: fixtureSha256 } }],
        "missing-path.json",
      );
      expect(() => loadManifestBoundNativeHistorySource(missingPath)).toThrow(/no fixture path/u);

      const missingSha = writeManifest(
        [{ case_id: D_REFERENCE_SOURCE_CASE_ID, fixture: { path: fixturePath } }],
        "missing-sha.json",
      );
      expect(() => loadManifestBoundNativeHistorySource(missingSha)).toThrow(/no sha256/u);

      const unmatchedStatus = writeManifest(
        [
          {
            case_id: D_REFERENCE_SOURCE_CASE_ID,
            fixture: { path: fixturePath, sha256: fixtureSha256, hash_status: "unmatched" },
          },
        ],
        "unmatched-status.json",
      );
      expect(() => loadManifestBoundNativeHistorySource(unmatchedStatus)).toThrow(
        /unmatched hash status/u,
      );

      const computedDisagreement = writeManifest(
        [
          {
            case_id: D_REFERENCE_SOURCE_CASE_ID,
            fixture: {
              path: fixturePath,
              sha256: fixtureSha256,
              computed_sha256: "0".repeat(64),
            },
          },
        ],
        "computed-disagreement.json",
      );
      expect(() => loadManifestBoundNativeHistorySource(computedDisagreement)).toThrow(
        /computed SHA-256 disagrees/u,
      );

      const wrongExpected = "0".repeat(64);
      const mismatchedBytes = writeManifest(
        [
          {
            case_id: D_REFERENCE_SOURCE_CASE_ID,
            fixture: {
              path: fixturePath,
              sha256: wrongExpected,
              computed_sha256: wrongExpected,
              hash_status: "verified",
            },
          },
        ],
        "mismatched-bytes.json",
      );
      expect(() => loadManifestBoundNativeHistorySource(mismatchedBytes)).toThrow(
        /SHA-256 mismatch/u,
      );

      const validManifest = writeManifest(
        [
          {
            case_id: D_REFERENCE_SOURCE_CASE_ID,
            fixture: {
              path: fixturePath,
              sha256: fixtureSha256,
              computed_sha256: fixtureSha256,
              hash_status: "verified",
            },
          },
        ],
        "valid-source.json",
      );
      const verified = loadVerifiedDReferenceSource(validManifest);
      expect(verified.expectedSha256).toBe(fixtureSha256);
      expect(verified.fixturePath).toBe(fixturePath);
      expect(verified.bytes).toEqual(fixtureBytes);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("D-positive reference manifest oracle", () => {
  it("verifies candidate case, declaration fields and actual file hash", () => {
    const root = mkdtempSync(join(tmpdir(), "d-positive-manifest-"));
    try {
      const candidatePath = join(root, "historical-candidate.dna");
      const candidateBytes = new TextEncoder().encode("not a real candidate yet");
      writeFileSync(candidatePath, candidateBytes);
      const candidateSha256 = sha256Hex(candidateBytes);
      const writeManifest = (entries: unknown, filename: string): string => {
        const path = join(root, filename);
        writeFileSync(path, JSON.stringify({ entries }));
        return path;
      };

      const missingCase = writeManifest([], "missing-case.json");
      expect(() => loadDPositiveReferenceCandidate(missingCase)).toThrow(
        new RegExp(`missing case ${D_POSITIVE_CANDIDATE_CASE_ID}`, "u"),
      );

      const missingFixture = writeManifest(
        [{ case_id: D_POSITIVE_CANDIDATE_CASE_ID }],
        "missing-fixture.json",
      );
      expect(() => loadDPositiveReferenceCandidate(missingFixture)).toThrow(/no fixture record/u);

      const missingPath = writeManifest(
        [{ case_id: D_POSITIVE_CANDIDATE_CASE_ID, fixture: { sha256: "0".repeat(64) } }],
        "missing-path.json",
      );
      expect(() => loadDPositiveReferenceCandidate(missingPath)).toThrow(/no path/u);

      const missingSha = writeManifest(
        [{ case_id: D_POSITIVE_CANDIDATE_CASE_ID, fixture: { path: candidatePath } }],
        "missing-sha.json",
      );
      expect(() => loadDPositiveReferenceCandidate(missingSha)).toThrow(/no sha256/u);

      const unmatchedStatus = writeManifest(
        [
          {
            case_id: D_POSITIVE_CANDIDATE_CASE_ID,
            fixture: {
              path: candidatePath,
              sha256: candidateSha256,
              hash_status: "unmatched",
            },
          },
        ],
        "unmatched-status.json",
      );
      expect(() => loadDPositiveReferenceCandidate(unmatchedStatus)).toThrow(
        /unmatched hash status/u,
      );

      const computedDisagreement = writeManifest(
        [
          {
            case_id: D_POSITIVE_CANDIDATE_CASE_ID,
            fixture: {
              path: candidatePath,
              sha256: candidateSha256,
              computed_sha256: "0".repeat(64),
            },
          },
        ],
        "computed-disagreement.json",
      );
      expect(() => loadDPositiveReferenceCandidate(computedDisagreement)).toThrow(
        /computed SHA-256 disagrees/u,
      );

      const wrongSha = "0".repeat(64);
      const mismatchedBytes = writeManifest(
        [
          {
            case_id: D_POSITIVE_CANDIDATE_CASE_ID,
            fixture: { path: candidatePath, sha256: wrongSha },
          },
        ],
        "mismatched-bytes.json",
      );
      expect(() => loadDPositiveReferenceCandidate(mismatchedBytes)).toThrow(/SHA-256 mismatch/u);

      const validManifest = writeManifest(
        [
          {
            case_id: D_POSITIVE_CANDIDATE_CASE_ID,
            fixture: { path: candidatePath, sha256: candidateSha256 },
          },
        ],
        "valid-candidate.json",
      );
      const verified = loadDPositiveReferenceCandidate(validManifest);
      expect(verified.fixturePath).toBe(candidatePath);
      expect(verified.expectedSha256).toBe(candidateSha256);
      expect(verified.bytes).toEqual(candidateBytes);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("controlled D candidate artifact hook", () => {
  it("writes nothing when the explicit output directory is unset or blank", () => {
    const repositoryBefore = readdirSync(REPOSITORY_ROOT).sort();
    const cwdBefore = readdirSync(process.cwd()).sort();
    withArtifactOutputEnv(undefined, () => {
      expect(emitControlledCandidateArtifactsIfConfigured()).toBeNull();
    });
    withArtifactOutputEnv("   ", () => {
      expect(emitControlledCandidateArtifactsIfConfigured()).toBeNull();
    });
    expect(readdirSync(REPOSITORY_ROOT).sort()).toEqual(repositoryBefore);
    expect(readdirSync(process.cwd()).sort()).toEqual(cwdBefore);
  });

  it("writes nothing when the D reference manifest is unset or blank", () => {
    const root = mkdtempSync(join(tmpdir(), "d-controlled-no-manifest-"));
    try {
      const output = join(root, "output");
      for (const manifestValue of [undefined, "   "] as const) {
        withDReferenceManifestEnv(manifestValue, () => {
          withArtifactOutputEnv(output, () => {
            expect(emitControlledCandidateArtifactsIfConfigured()).toBeNull();
          });
        });
        expect(existsSync(output)).toBe(false);
      }
      expect(readdirSync(root)).toEqual([]);

      const existing = join(root, "existing-output");
      mkdirSync(existing);
      withDReferenceManifestEnv(undefined, () => {
        withArtifactOutputEnv(existing, () => {
          expect(emitControlledCandidateArtifactsIfConfigured()).toBeNull();
        });
      });
      expect(readdirSync(existing)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses any destination inside the checkout without writing", () => {
    const nested = join(
      REPOSITORY_ROOT,
      "packages/formats/test/.controlled-artifacts-should-not-exist",
    );
    expect(existsSync(nested)).toBe(false);
    for (const directory of [REPOSITORY_ROOT, nested]) {
      withArtifactOutputEnv(directory, () => {
        expect(() => emitControlledCandidateArtifactsIfConfigured()).toThrow(
          /outside the checkout/u,
        );
      });
      expect(existsSync(nested)).toBe(false);
    }
  });

  it("refuses symlinked output paths that resolve inside the checkout without writing", () => {
    const root = mkdtempSync(join(tmpdir(), "d-controlled-symlink-paths-"));
    const leakedDirectory = join(
      REPOSITORY_ROOT,
      "packages/formats/test/.controlled-symlink-should-not-exist",
    );
    const leakedFiles = [
      join(REPOSITORY_ROOT, CONTROLLED_ARTIFACT_MANIFEST_FILENAME),
      join(REPOSITORY_ROOT, "d-controlled-replace8-d1-empty-summary.dna"),
      join(REPOSITORY_ROOT, "d-controlled-replace8-d3-operation-info.dna"),
      join(REPOSITORY_ROOT, "d-controlled-insert10-d4-insert-at-10.dna"),
      join(REPOSITORY_ROOT, "d-controlled-insert5-d5-insert-at-5.dna"),
    ];
    for (const leaked of [leakedDirectory, ...leakedFiles]) {
      expect(existsSync(leaked)).toBe(false);
    }
    try {
      const linkedRepository = join(root, "linked-repository");
      symlinkSync(REPOSITORY_ROOT, linkedRepository, "dir");
      const destinations = [
        linkedRepository,
        join(linkedRepository, ".controlled-symlink-should-not-exist"),
      ];
      for (const directory of destinations) {
        withArtifactOutputEnv(directory, () => {
          expect(() => emitControlledCandidateArtifactsIfConfigured()).toThrow(
            /outside the checkout/u,
          );
        });
      }
      expect(existsSync(leakedDirectory)).toBe(false);
      for (const leaked of leakedFiles) {
        expect(existsSync(leaked)).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(leakedDirectory, { recursive: true, force: true });
      for (const leaked of leakedFiles) {
        rmSync(leaked, { force: true });
      }
    }
  });

  it("refuses symbolic-link artifact targets that resolve inside the checkout", () => {
    const root = mkdtempSync(join(tmpdir(), "d-controlled-symlink-file-"));
    const output = join(root, "output");
    const leaked = join(
      REPOSITORY_ROOT,
      "packages/formats/test/.controlled-symlink-file-should-not-exist",
    );
    const manifest = join(output, CONTROLLED_ARTIFACT_MANIFEST_FILENAME);
    const d3 = join(output, "d-controlled-replace8-d3-operation-info.dna");
    const d4 = join(output, "d-controlled-insert10-d4-insert-at-10.dna");
    const d5 = join(output, "d-controlled-insert5-d5-insert-at-5.dna");
    expect(existsSync(leaked)).toBe(false);
    try {
      mkdirSync(output, { recursive: true });
      symlinkSync(leaked, join(output, "d-controlled-replace8-d1-empty-summary.dna"));
      withArtifactOutputEnv(output, () => {
        expect(() => emitControlledCandidateArtifactsIfConfigured()).toThrow(
          /outside the checkout/u,
        );
      });
      expect(existsSync(leaked)).toBe(false);
      expect(existsSync(manifest)).toBe(false);
      expect(existsSync(d3)).toBe(false);
      expect(existsSync(d4)).toBe(false);
      expect(existsSync(d5)).toBe(false);
      expect(readdirSync(output)).toEqual(["d-controlled-replace8-d1-empty-summary.dna"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(leaked, { force: true });
    }
  });

  it.skipIf(D_REFERENCE_MANIFEST_PATH.length === 0)(
    "writes exact manifest-bound D1/D3/D4/D5 emitter bytes and a hash-bound manifest to an external directory",
    () => {
      const target = artifactOutputTarget();
      try {
        const manifest = withDReferenceManifestEnv(D_REFERENCE_MANIFEST_PATH, () =>
          withArtifactOutputEnv(target.directory, () => {
            const emitted = requireValue(
              emitControlledCandidateArtifactsIfConfigured(),
              "expected controlled artifact manifest",
            );
            const expectedFiles = [
              CONTROLLED_ARTIFACT_MANIFEST_FILENAME,
              "d-controlled-replace8-d1-empty-summary.dna",
              "d-controlled-replace8-d3-operation-info.dna",
              "d-controlled-insert10-d4-insert-at-10.dna",
              "d-controlled-insert5-d5-insert-at-5.dna",
            ].sort();
            expect(readdirSync(target.directory).sort()).toEqual(expectedFiles);
            const manifestFromDisk: unknown = JSON.parse(
              readFileSync(join(target.directory, CONTROLLED_ARTIFACT_MANIFEST_FILENAME), "utf8"),
            );
            expect(manifestFromDisk).toEqual(emitted);
            return emitted;
          }),
        );

        const reference = loadVerifiedDReferenceSource(D_REFERENCE_MANIFEST_PATH);
        const source = loadManifestBoundNativeHistorySource(D_REFERENCE_MANIFEST_PATH);
        const historicalCandidate =
          D_POSITIVE_MANIFEST_PATH.length === 0
            ? null
            : loadDPositiveReferenceCandidate(D_POSITIVE_MANIFEST_PATH);
        expect(manifest.schemaVersion).toBe(1);
        expect(manifest.source.bytesSha256).toBe(reference.expectedSha256);
        expect(manifest.source).toEqual({
          bytesSha256: source.binding.bytesSha256,
          documentFingerprint: source.binding.documentFingerprint,
          historyFingerprint: source.binding.historyFingerprint,
        });
        expect(manifest.candidates.map((candidate) => candidate.case)).toEqual([
          "D1",
          "D3",
          "D4",
          "D5",
        ]);

        const d4Bytes = requireOk(
          emitControlledNativeHistoryCandidate(source, D4_VARIANT),
          "emit artifact D4 controlled candidate",
        );
        const d4Source = bindCandidateSource(
          d4Bytes,
          source,
          "bind artifact D4 emitted candidate as D5 source",
        );
        expectD5ManifestBinding(manifest, d4Bytes, reference.expectedSha256);

        const expectations: readonly ControlledArtifactExpectation[] = [
          {
            variant: D1_VARIANT,
            caseId: "D1",
            summary: D1_INPUT_SUMMARY,
            profile: NATIVE_HISTORY_FIXED_REPLACE_PROFILE,
            inputSource: source,
          },
          {
            variant: D3_VARIANT,
            caseId: "D3",
            summary: D3_INPUT_SUMMARY,
            profile: NATIVE_HISTORY_FIXED_REPLACE_PROFILE,
            inputSource: source,
          },
          {
            variant: D4_VARIANT,
            caseId: "D4",
            summary: D4_INPUT_SUMMARY,
            profile: NATIVE_HISTORY_FIXED_INSERT_PROFILE,
            inputSource: source,
          },
          {
            variant: D5_VARIANT,
            caseId: "D5",
            summary: D5_INPUT_SUMMARY,
            profile: NATIVE_HISTORY_FIXED_INSERT_5_PROFILE,
            inputSource: d4Source,
          },
        ];
        for (const expectation of expectations) {
          expectControlledArtifactCandidate(
            manifest.candidates.find((candidate) => candidate.variant === expectation.variant),
            expectation,
            target.directory,
            reference.expectedSha256,
            historicalCandidate,
          );
        }
      } finally {
        target.cleanup();
      }
    },
  );
});

describe("controlled D5b reference-return artifact hook", () => {
  it("writes nothing when the D5b output directory is unset or blank", () => {
    const repositoryBefore = readdirSync(REPOSITORY_ROOT).sort();
    withD5bArtifactOutputEnv(undefined, () => {
      withD4ReferenceManifestEnv(undefined, () => {
        expect(emitControlledD5bReferenceReturnArtifactIfConfigured()).toBeNull();
      });
    });
    withD5bArtifactOutputEnv("   ", () => {
      withD4ReferenceManifestEnv(undefined, () => {
        expect(emitControlledD5bReferenceReturnArtifactIfConfigured()).toBeNull();
      });
    });
    expect(readdirSync(REPOSITORY_ROOT).sort()).toEqual(repositoryBefore);
  });

  it("writes nothing when the D4 reference manifest is unset or blank", () => {
    const root = mkdtempSync(join(tmpdir(), "d5b-controlled-no-manifest-"));
    try {
      const output = join(root, "acceptance");
      for (const manifestValue of [undefined, "   "] as const) {
        withD4ReferenceManifestEnv(manifestValue, () => {
          withD5bArtifactOutputEnv(output, () => {
            expect(emitControlledD5bReferenceReturnArtifactIfConfigured()).toBeNull();
          });
        });
        expect(existsSync(output)).toBe(false);
      }
      expect(readdirSync(root)).toEqual([]);

      const existing = join(root, "existing-acceptance");
      mkdirSync(existing);
      withD4ReferenceManifestEnv(undefined, () => {
        withD5bArtifactOutputEnv(existing, () => {
          expect(emitControlledD5bReferenceReturnArtifactIfConfigured()).toBeNull();
        });
      });
      expect(readdirSync(existing)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses D5b destinations inside the checkout or through symlinks without writing", () => {
    const nested = join(
      REPOSITORY_ROOT,
      "packages/formats/test/.d5b-controlled-artifacts-should-not-exist",
    );
    expect(existsSync(nested)).toBe(false);
    for (const directory of [REPOSITORY_ROOT, nested]) {
      withD4ReferenceManifestEnv(undefined, () => {
        withD5bArtifactOutputEnv(directory, () => {
          expect(() => emitControlledD5bReferenceReturnArtifactIfConfigured()).toThrow(
            /outside the checkout/u,
          );
        });
      });
      expect(existsSync(nested)).toBe(false);
    }

    const root = mkdtempSync(join(tmpdir(), "d5b-controlled-symlinks-"));
    const leakedArtifact = join(
      REPOSITORY_ROOT,
      "packages/formats/test/.d5b-controlled-artifact-should-not-exist.dna",
    );
    const leakedManifest = join(
      REPOSITORY_ROOT,
      "packages/formats/test/.d5b-controlled-manifest-should-not-exist.json",
    );
    expect(existsSync(leakedArtifact)).toBe(false);
    expect(existsSync(leakedManifest)).toBe(false);
    try {
      const linkedRepository = join(root, "linked-repository");
      symlinkSync(REPOSITORY_ROOT, linkedRepository, "dir");
      withD4ReferenceManifestEnv(undefined, () => {
        withD5bArtifactOutputEnv(linkedRepository, () => {
          expect(() => emitControlledD5bReferenceReturnArtifactIfConfigured()).toThrow(
            /outside the checkout/u,
          );
        });
      });

      const symlinkedArtifactsRoot = join(root, "symlinked-artifacts-root");
      mkdirSync(symlinkedArtifactsRoot);
      symlinkSync(REPOSITORY_ROOT, join(symlinkedArtifactsRoot, "artifacts"), "dir");
      withD4ReferenceManifestEnv(undefined, () => {
        withD5bArtifactOutputEnv(symlinkedArtifactsRoot, () => {
          expect(() => emitControlledD5bReferenceReturnArtifactIfConfigured()).toThrow(
            /must be a regular directory outside the checkout/u,
          );
        });
      });

      const symlinkedManifestRoot = join(root, "symlinked-manifest-root");
      mkdirSync(symlinkedManifestRoot);
      symlinkSync(
        leakedManifest,
        join(symlinkedManifestRoot, CONTROLLED_D5B_ARTIFACT_MANIFEST_FILENAME),
      );
      withD4ReferenceManifestEnv(undefined, () => {
        withD5bArtifactOutputEnv(symlinkedManifestRoot, () => {
          expect(() => emitControlledD5bReferenceReturnArtifactIfConfigured()).toThrow(
            /outside the checkout/u,
          );
        });
      });

      const symlinkedArtifactRoot = join(root, "symlinked-artifact-root");
      mkdirSync(join(symlinkedArtifactRoot, "artifacts"), { recursive: true });
      symlinkSync(
        leakedArtifact,
        join(symlinkedArtifactRoot, "artifacts", CONTROLLED_D5B_ARTIFACT_FILENAME),
      );
      withD4ReferenceManifestEnv(undefined, () => {
        withD5bArtifactOutputEnv(symlinkedArtifactRoot, () => {
          expect(() => emitControlledD5bReferenceReturnArtifactIfConfigured()).toThrow(
            /outside the checkout/u,
          );
        });
      });

      expect(existsSync(leakedArtifact)).toBe(false);
      expect(existsSync(leakedManifest)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      for (const leaked of [leakedArtifact, leakedManifest]) rmSync(leaked, { force: true });
    }
  });

  it("refuses D4 manifests missing the cold-close case or with mismatched bytes without writing", () => {
    const root = mkdtempSync(join(tmpdir(), "d5b-controlled-invalid-manifests-"));
    try {
      const fixturePath = join(root, "dummy.dna");
      const fixtureBytes = new TextEncoder().encode("not the actual returned document");
      writeFileSync(fixturePath, fixtureBytes);
      const fixtureSha256 = sha256Hex(fixtureBytes);
      const writeManifest = (entries: unknown, filename: string): string => {
        const path = join(root, filename);
        writeFileSync(path, JSON.stringify({ schema_version: 1, entries }));
        return path;
      };
      const missingColdClose = writeManifest(
        [
          {
            case_id: D4_OPEN_GENE_CASE_ID,
            fixture: { path: fixturePath, sha256: fixtureSha256 },
          },
        ],
        "missing-cold-close.json",
      );
      const output = join(root, "missing-case-output");
      withD4ReferenceManifestEnv(missingColdClose, () => {
        withD5bArtifactOutputEnv(output, () => {
          expect(() => emitControlledD5bReferenceReturnArtifactIfConfigured()).toThrow(
            new RegExp(`missing case ${D4_SNAPGENE_COLD_CLOSE_CASE_ID}`, "u"),
          );
        });
      });
      expect(existsSync(output)).toBe(false);

      const mismatch = writeManifest(
        [
          {
            case_id: D4_SNAPGENE_COLD_CLOSE_CASE_ID,
            fixture: { path: fixturePath, sha256: "0".repeat(64) },
          },
        ],
        "mismatched-bytes.json",
      );
      const mismatchOutput = join(root, "mismatch-output");
      withD4ReferenceManifestEnv(mismatch, () => {
        withD5bArtifactOutputEnv(mismatchOutput, () => {
          expect(() => emitControlledD5bReferenceReturnArtifactIfConfigured()).toThrow(
            /SHA-256 mismatch/u,
          );
        });
      });
      expect(existsSync(mismatchOutput)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(D4_REFERENCE_RUN_MANIFEST_PATH.length === 0)(
    "persists the exact D4 reference-return D5b candidate and source-bound manifest",
    () => {
      const d4Manifest = loadD4ReferenceRunManifest(D4_REFERENCE_RUN_MANIFEST_PATH);
      const target = d5bArtifactOutputTarget();
      const artifactRelativePath = `artifacts/${CONTROLLED_D5B_ARTIFACT_FILENAME}`;
      const excluded = new Set([artifactRelativePath, CONTROLLED_D5B_ARTIFACT_MANIFEST_FILENAME]);
      const existingBefore = snapshotExistingFiles(target.directory, excluded);
      try {
        const runtimeRevisions = [0, 1, 4] as const;
        const sources = runtimeRevisions.map((revision) => {
          const document = requireOk(
            parseSnapGeneDna(d4Manifest.reference.bytes, {
              documentId: "d5b-reference-returned-document",
              revision,
              name: "D5b reference-returned document",
            }),
            `parse D5b returned document at runtime revision ${String(revision)}`,
          );
          const history = requireValue(
            requireOk(
              decodeSnapgeneNativeDocumentHistory(document),
              `decode D5b returned History at runtime revision ${String(revision)}`,
            ),
            "D5b reference return must retain native History",
          );
          const runtimeSource = bindNativeExchangeSource(
            d4Manifest.reference.bytes,
            document,
            history,
          );
          expect(runtimeSource.binding.bytesSha256).toBe(d4Manifest.reference.expectedSha256);
          return runtimeSource;
        });
        const source = requireValue(sources[0], "D5b runtime revision 0 source must be present");
        const runtimeOutputs = sources.map((runtimeSource, index) =>
          requireOk(
            emitControlledNativeHistoryCandidate(runtimeSource, D5_VARIANT),
            `emit D5b from D4 return at runtime revision ${String(runtimeRevisions[index])}`,
          ),
        );
        const expectedBytes = requireValue(
          runtimeOutputs[0],
          "D5b runtime revision 0 candidate must be emitted",
        );
        for (const runtimeOutput of runtimeOutputs.slice(1)) {
          expect(runtimeOutput).toEqual(expectedBytes);
        }
        expect(expectedBytes).not.toEqual(d4Manifest.reference.bytes);
        expect(expectedBytes).not.toEqual(d4Manifest.candidate.bytes);

        const manifest = withD4ReferenceManifestEnv(D4_REFERENCE_RUN_MANIFEST_PATH, () =>
          withD5bArtifactOutputEnv(target.directory, () =>
            requireValue(
              emitControlledD5bReferenceReturnArtifactIfConfigured(),
              "expected controlled D5b reference-return artifact manifest",
            ),
          ),
        );

        const artifactPath = join(target.directory, "artifacts", CONTROLLED_D5B_ARTIFACT_FILENAME);
        const manifestPath = join(target.directory, CONTROLLED_D5B_ARTIFACT_MANIFEST_FILENAME);
        const diskBytes = new Uint8Array(readFileSync(artifactPath));
        const diskManifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
        expect(diskManifest).toEqual(manifest);
        expect(diskBytes).toEqual(expectedBytes);
        expect(manifest.schemaVersion).toBe(1);
        expect(manifest.source).toEqual({
          bytesSha256: source.binding.bytesSha256,
          documentFingerprint: source.binding.documentFingerprint,
          historyFingerprint: source.binding.historyFingerprint,
        });
        expect(manifest.source.bytesSha256).toBe(d4Manifest.reference.expectedSha256);
        expect(manifest.source.bytesSha256).toBe(sha256Hex(d4Manifest.reference.bytes));
        expect(manifest.source.bytesSha256).not.toBe(d4Manifest.candidate.expectedSha256);
        expect(manifest.candidates).toHaveLength(1);
        const candidateEntry = requireValue(
          manifest.candidates[0],
          "D5b artifact manifest must describe one candidate",
        );
        expect(candidateEntry).toEqual({
          case: "D5b",
          variant: D5_VARIANT,
          filename: artifactRelativePath,
          profile: NATIVE_HISTORY_FIXED_INSERT_5_PROFILE,
          operationSummary: D5_INPUT_SUMMARY,
          sourceSha256: d4Manifest.reference.expectedSha256,
          sha256: sha256Hex(expectedBytes),
        });
        expect(candidateEntry.sourceSha256).not.toBe(d4Manifest.candidate.expectedSha256);
        expect(candidateEntry.sha256).toBe(sha256Hex(diskBytes));
        expect(diskBytes).not.toEqual(d4Manifest.candidate.bytes);

        const readback = expectManifestCandidateReadback(
          source,
          diskBytes,
          D5_INPUT_SUMMARY,
          D5_VARIANT,
        );
        expect(readback.document.residues).toBe("ATGCGCTACGTAAGTT");
        expect(readback.document.residues).toHaveLength(16);
        expect(readback.document.primers).toEqual(source.document.primers);
        expect(readback.document.primers).toHaveLength(0);
        expect(readback.history.events).toHaveLength(4);
        expect(readback.history.events.map((event) => event.id).sort()).toEqual([
          "snapgene:native:event:0",
          "snapgene:native:event:1",
          "snapgene:native:event:2",
          "snapgene:native:event:3",
        ]);
        expect(readback.history.currentEventId).toBe("snapgene:native:event:3");
        expect(candidateTreeXml(diskBytes)).toContain(
          'operation="insert"><InputSummary manipulation="insertAt" val1="5"/>',
        );
        expect(
          readBlocks(diskBytes)
            .filter((block) => block.type === 0x0b)
            .map((block) => readBigNodeId(block.payload)),
        ).toEqual([0, 1, 2]);
        expect(snapshotExistingFiles(target.directory, excluded)).toEqual(existingBefore);
      } finally {
        target.cleanup();
      }
    },
  );
});

describe("manifest-bound D reference source emitter", () => {
  it.skipIf(D_REFERENCE_MANIFEST_PATH.length === 0)(
    "emits manifest-bound D1/D3/D4/D5 candidates and classifies changes through the refusal path",
    () => {
      const reference = loadVerifiedDReferenceSource(D_REFERENCE_MANIFEST_PATH);
      const source = loadManifestBoundNativeHistorySource(D_REFERENCE_MANIFEST_PATH);
      const originalBytes = source.bytes.slice();
      const originalHash = sha256Hex(source.bytes);
      expect(originalHash).toBe(reference.expectedSha256);
      expect(source.binding.bytesSha256).toBe(reference.expectedSha256);

      const unchanged = classifyControlledExchangeChange(source, {
        document: source.document,
        history: source.history,
      });
      expect(unchanged.kind).toBe("unchanged-preservation");
      if (unchanged.kind === "unchanged-preservation") {
        expect(unchanged.bytes).toBe(source.bytes);
        expect(unchanged.historyFingerprint).toBe(source.binding.historyFingerprint);
      }

      const d1Bytes = requireOk(
        emitControlledNativeHistoryCandidate(source, D1_VARIANT),
        "emit manifest-bound D1 candidate",
      );
      expect(d1Bytes).not.toEqual(source.bytes);
      expect(sha256Hex(d1Bytes)).not.toBe(reference.expectedSha256);
      const d3Bytes = requireOk(
        emitControlledNativeHistoryCandidate(source, D3_VARIANT),
        "emit manifest-bound D3 candidate",
      );
      expect(d3Bytes).not.toEqual(d1Bytes);
      expect(d3Bytes).not.toEqual(source.bytes);
      expect(sha256Hex(d3Bytes)).not.toBe(reference.expectedSha256);
      const d4Bytes = requireOk(
        emitControlledNativeHistoryCandidate(source, D4_VARIANT),
        "emit manifest-bound D4 candidate",
      );
      expect(d4Bytes).not.toEqual(d1Bytes);
      expect(d4Bytes).not.toEqual(d3Bytes);
      expect(d4Bytes).not.toEqual(source.bytes);
      expect(sha256Hex(d4Bytes)).not.toBe(reference.expectedSha256);
      const d4OriginalBytes = d4Bytes.slice();
      const d4Source = bindCandidateSource(
        d4Bytes,
        source,
        "bind manifest-bound D4 emitted candidate as D5 source",
      );
      expect(d4Source.binding.bytesSha256).toBe(sha256Hex(d4Bytes));
      const d5Bytes = requireOk(
        emitControlledNativeHistoryCandidate(d4Source, D5_VARIANT),
        "emit manifest-bound D5 candidate",
      );
      expect(d5Bytes).not.toEqual(d1Bytes);
      expect(d5Bytes).not.toEqual(d3Bytes);
      expect(d5Bytes).not.toEqual(d4Bytes);
      expect(d5Bytes).not.toEqual(source.bytes);
      expect(sha256Hex(d5Bytes)).not.toBe(reference.expectedSha256);
      expect(sha256Hex(d5Bytes)).not.toBe(d4Source.binding.bytesSha256);

      const expectations = [
        {
          variant: D1_VARIANT,
          caseId: "D1",
          summary: D1_INPUT_SUMMARY,
          bytes: d1Bytes,
          inputSource: source,
        },
        {
          variant: D3_VARIANT,
          caseId: "D3",
          summary: D3_INPUT_SUMMARY,
          bytes: d3Bytes,
          inputSource: source,
        },
        {
          variant: D4_VARIANT,
          caseId: "D4",
          summary: D4_INPUT_SUMMARY,
          bytes: d4Bytes,
          inputSource: source,
        },
        {
          variant: D5_VARIANT,
          caseId: "D5",
          summary: D5_INPUT_SUMMARY,
          bytes: d5Bytes,
          inputSource: d4Source,
        },
      ] as const;
      for (const expectation of expectations) {
        const candidate = expectManifestCandidateReadback(
          expectation.inputSource,
          expectation.bytes,
          expectation.summary,
          expectation.variant,
        );
        if (expectation.variant === D4_VARIANT) {
          expect(candidate.document.residues).toBe("ATGCGTACGTAAGTT");
          expect(candidate.document.residues).toHaveLength(15);
          expect(candidate.history.events).toHaveLength(3);
          expect(candidateTreeXml(expectation.bytes)).toContain(
            'operation="insert"><InputSummary manipulation="insertAt" val1="10"/>',
          );
        }
        if (expectation.variant === D5_VARIANT) {
          expect(candidate.document.residues).toBe("ATGCGCTACGTAAGTT");
          expect(candidate.document.residues).toHaveLength(16);
          expect(candidate.history.events).toHaveLength(4);
          expect(candidate.history.events.map((event) => event.id).sort()).toEqual([
            "snapgene:native:event:0",
            "snapgene:native:event:1",
            "snapgene:native:event:2",
            "snapgene:native:event:3",
          ]);
          expect(candidate.history.currentEventId).toBe("snapgene:native:event:3");
          expect(candidateTreeXml(expectation.bytes)).toContain(
            'operation="insert"><InputSummary manipulation="insertAt" val1="5"/>',
          );
        }
        const classification = classifyControlledExchangeChange(expectation.inputSource, candidate);
        expect(classification.kind, expectation.caseId).toBe("changed-existing-source-refusal");
        expect("bytes" in classification).toBe(false);
        if (classification.kind === "changed-existing-source-refusal") {
          expect(classification.changedPaths).toContain("$.candidate.document.residues");
        }
      }

      expect(d4Source.bytes).toEqual(d4OriginalBytes);
      expect(source.bytes).toEqual(originalBytes);
      expect(sha256Hex(source.bytes)).toBe(originalHash);
    },
  );

  const positiveOracleConfigured =
    D_REFERENCE_MANIFEST_PATH.length > 0 && D_POSITIVE_MANIFEST_PATH.length > 0;
  it.skipIf(!positiveOracleConfigured)(
    "matches the external historical D1 candidate file bytes exactly",
    () => {
      const reference = loadVerifiedDReferenceSource(D_REFERENCE_MANIFEST_PATH);
      const historicalCandidate = loadDPositiveReferenceCandidate(D_POSITIVE_MANIFEST_PATH);
      expect(historicalCandidate.expectedSha256).toBe(sha256Hex(historicalCandidate.bytes));
      expect(historicalCandidate.expectedSha256).not.toBe(reference.expectedSha256);

      const source = loadManifestBoundNativeHistorySource(D_REFERENCE_MANIFEST_PATH);
      const d1Bytes = requireOk(
        emitControlledNativeHistoryCandidate(source, D1_VARIANT),
        "emit manifest-bound D1 candidate",
      );
      expect(d1Bytes).toEqual(historicalCandidate.bytes);
      expect(sha256Hex(d1Bytes)).toBe(historicalCandidate.expectedSha256);

      const d3Bytes = requireOk(
        emitControlledNativeHistoryCandidate(source, D3_VARIANT),
        "emit manifest-bound D3 candidate",
      );
      expect(d3Bytes).not.toEqual(historicalCandidate.bytes);
      expect(sha256Hex(d3Bytes)).not.toBe(historicalCandidate.expectedSha256);
      expect(sha256Hex(d3Bytes)).not.toBe(reference.expectedSha256);

      const d4Bytes = requireOk(
        emitControlledNativeHistoryCandidate(source, D4_VARIANT),
        "emit manifest-bound D4 candidate",
      );
      expect(d4Bytes).not.toEqual(historicalCandidate.bytes);
      expect(sha256Hex(d4Bytes)).not.toBe(historicalCandidate.expectedSha256);
      expect(sha256Hex(d4Bytes)).not.toBe(reference.expectedSha256);

      const d4Source = bindCandidateSource(
        d4Bytes,
        source,
        "bind historical D4 candidate as D5 source",
      );
      const d5Bytes = requireOk(
        emitControlledNativeHistoryCandidate(d4Source, D5_VARIANT),
        "emit manifest-bound D5 candidate",
      );
      expect(d5Bytes).not.toEqual(historicalCandidate.bytes);
      expect(sha256Hex(d5Bytes)).not.toBe(historicalCandidate.expectedSha256);
      expect(sha256Hex(d5Bytes)).not.toBe(reference.expectedSha256);
      expect(sha256Hex(d5Bytes)).not.toBe(d4Source.binding.bytesSha256);
    },
  );
});

describe("D4 exact emitter reference readback", () => {
  it.skipIf(D4_REFERENCE_RUN_MANIFEST_PATH.length === 0)(
    "hash-verifies both external D4 artifacts and reads back Insert 10 without claiming primer preservation",
    () => {
      const manifest = loadD4ReferenceRunManifest(D4_REFERENCE_RUN_MANIFEST_PATH);
      expect(manifest.preCloseSaveSha256ObservedButOverwritten).toMatch(/^[0-9a-f]{64}$/u);
      expect(manifest.preCloseSaveSha256ObservedButOverwritten).not.toBe(
        manifest.candidate.expectedSha256,
      );
      expect(manifest.preCloseSaveSha256ObservedButOverwritten).not.toBe(
        manifest.reference.expectedSha256,
      );

      // Known D2 primer mismatch: candidate 1 primer, reference 0. This is
      // asserted as a mismatch and is not successful primer preservation.
      const candidate = expectD4ReferenceArtifact(manifest.candidate, 1);
      const reference = expectD4ReferenceArtifact(manifest.reference, 0);
      expect(candidate.document.primers).toHaveLength(1);
      expect(reference.document.primers).toHaveLength(0);
      expectRetainedD4HistoryStructure(candidate.history, reference.history);
    },
  );

  it.skipIf(D4_REFERENCE_RUN_MANIFEST_PATH.length === 0)(
    "emits D5b from the actual D4 SnapGene return consistently across runtime revisions",
    () => {
      const manifest = loadD4ReferenceRunManifest(D4_REFERENCE_RUN_MANIFEST_PATH);
      expect(manifest.reference.expectedSha256).toBe(sha256Hex(manifest.reference.bytes));
      const runtimeRevisions = [0, 1, 4] as const;
      const sources = runtimeRevisions.map((revision) => {
        const document = requireOk(
          parseSnapGeneDna(manifest.reference.bytes, {
            documentId: "d5b-reference-returned-document",
            revision,
            name: "D5b reference-returned document",
          }),
          `parse D5b returned document at runtime revision ${String(revision)}`,
        );
        const history = requireValue(
          requireOk(
            decodeSnapgeneNativeDocumentHistory(document),
            `decode D5b returned History at runtime revision ${String(revision)}`,
          ),
          "D5b reference return must retain native History",
        );
        const currentState = availableSnapshotState(history, history.currentStateId);
        expect(currentState.document).toEqual(document);
        expect(currentState.document.revision).toBe(revision);
        const source = bindNativeExchangeSource(manifest.reference.bytes, document, history);
        expect(source.bytes).toBe(manifest.reference.bytes);
        expect(source.binding.bytesSha256).toBe(manifest.reference.expectedSha256);
        return source;
      });

      const relationshipProjection = (history: HistoryGraph) => ({
        ...history,
        states: history.states.map((state) =>
          state.kind === "snapshot" && state.availability === "available"
            ? { ...state, revision: 0, document: { ...state.document, revision: 0 } }
            : state,
        ),
        events: history.events.map((event) => ({
          ...event,
          revision: 0,
          inputs: event.inputs.map((input) => ({ ...input, revision: 0 })),
        })),
      });
      const firstSource = requireValue(sources[0], "D5b first runtime source must be present");
      const baselineRevisionSource = requireValue(
        sources[1],
        "D5b revision-1 runtime source must be present",
      );
      const lastSource = requireValue(sources[2], "D5b last runtime source must be present");
      // Baseline refusal recorded at runtime revision 1: tree-height revisions
      // in decoder order are [1, 0, 0], so runtime revisions are not a
      // monotonic historical sequence. Identity and ordered links carry ancestry.
      expect(baselineRevisionSource.history.states.map((state) => state.revision)).toEqual([
        1, 0, 0,
      ]);
      expect(firstSource.history.states.map((state) => state.revision)).toEqual([0, 0, 0]);
      expect(lastSource.history.states.map((state) => state.revision)).toEqual([4, 3, 2]);
      const baselineRelationships = relationshipProjection(firstSource.history);
      for (const [index, source] of sources.entries()) {
        expect(relationshipProjection(source.history), `runtime context ${String(index)}`).toEqual(
          baselineRelationships,
        );
      }

      const candidateOutputs = sources.map((source, index) =>
        requireOk(
          emitControlledNativeHistoryCandidate(source, D5_VARIANT),
          `emit D5b from reference return at runtime revision ${String(runtimeRevisions[index])}`,
        ),
      );
      const firstCandidate = candidateOutputs[0];
      expect(firstCandidate).toBeDefined();
      for (const candidateBytes of candidateOutputs.slice(1)) {
        expect(candidateBytes).toEqual(firstCandidate);
      }
      for (const [index, source] of sources.entries()) {
        const candidate = expectManifestCandidateReadback(
          source,
          requireValue(candidateOutputs[index], "D5b candidate bytes must be emitted"),
          D5_INPUT_SUMMARY,
          D5_VARIANT,
        );
        const candidateBytes = requireValue(
          candidateOutputs[index],
          "D5b candidate bytes must be emitted",
        );
        expect(candidate.document.residues).toBe("ATGCGCTACGTAAGTT");
        expect(candidate.document.residues).toHaveLength(16);
        expect(candidate.document.features).toEqual(source.document.features);
        expect(candidate.document.metadata["properties"]).toEqual(
          source.document.metadata["properties"],
        );
        expect(candidate.document.primers).toEqual(source.document.primers);
        expect(candidate.document.primers).toHaveLength(0);
        expect(candidate.history.events).toHaveLength(4);
        expect(candidate.history.events.map((event) => event.id).sort()).toEqual([
          "snapgene:native:event:0",
          "snapgene:native:event:1",
          "snapgene:native:event:2",
          "snapgene:native:event:3",
        ]);
        expect(candidate.history.currentEventId).toBe("snapgene:native:event:3");
        const sourceStateIds = new Set(source.history.states.map((state) => state.stateId));
        expect(
          candidate.history.states
            .map((state) => state.stateId)
            .filter((stateId) => sourceStateIds.has(stateId)),
        ).toEqual(source.history.states.map((state) => state.stateId));
        expect(
          readBlocks(candidateBytes)
            .filter((block) => block.type === 0x0b)
            .map((block) => readBigNodeId(block.payload)),
        ).toEqual([0, 1, 2]);
        expect(candidateTreeXml(candidateBytes)).toContain(
          'operation="insert"><InputSummary manipulation="insertAt" val1="5"/>',
        );
      }
    },
  );
});

describe("D5a consecutive OpenGene-change reference readback", () => {
  it.skipIf(D5A_REFERENCE_RUN_MANIFEST_PATH.length === 0)(
    "hash-binds the exact D5a emitter and immediate SnapGene Save As outputs",
    () => {
      const manifest = loadD5aReferenceRunManifest(D5A_REFERENCE_RUN_MANIFEST_PATH);
      expect(sha256Hex(manifest.candidate.bytes)).toBe(manifest.candidate.expectedSha256);
      expect(sha256Hex(manifest.immediateSave.bytes)).toBe(manifest.immediateSave.expectedSha256);
      expect(manifest.candidate.expectedSha256).not.toBe(manifest.immediateSave.expectedSha256);

      const candidateDocument = requireOk(
        parseSnapGeneDna(manifest.candidate.bytes, {
          documentId: "d5a-reference-readback:emitter",
          revision: 1,
          name: "D5a exact emitter candidate",
        }),
        "parse exact D5a emitter candidate",
      );
      const immediateDocument = requireOk(
        parseSnapGeneDna(manifest.immediateSave.bytes, {
          documentId: "d5a-reference-readback:immediate-save",
          revision: 1,
          name: "D5a immediate SnapGene save",
        }),
        "parse D5a immediate SnapGene Save As",
      );
      expect(candidateDocument.residues).toBe("ATGCGCTACGTAAGTT");
      expect(immediateDocument.residues).toBe(candidateDocument.residues);
      expect(candidateDocument.primers).toHaveLength(1);
      expect(immediateDocument.primers).toHaveLength(0);

      const candidateHistory = requireValue(
        requireOk(
          decodeSnapgeneNativeDocumentHistory(candidateDocument),
          "decode exact D5a History",
        ),
        "exact D5a candidate must retain native History",
      );
      const immediateHistory = requireValue(
        requireOk(
          decodeSnapgeneNativeDocumentHistory(immediateDocument),
          "decode immediate D5a History",
        ),
        "immediate D5a Save As must retain native History",
      );
      expect(candidateHistory.events).toHaveLength(4);
      expect(immediateHistory.events).toHaveLength(4);
      const immediateById = new Map(immediateHistory.events.map((event) => [event.id, event]));
      for (const candidateEvent of candidateHistory.events) {
        const savedEvent = immediateById.get(candidateEvent.id);
        expect(savedEvent, `Save As retains event ${candidateEvent.id}`).toBeDefined();
        if (savedEvent === undefined) continue;
        expect(savedEvent.operation.label).toBe(candidateEvent.operation.label);
        expect(savedEvent.parents).toEqual(candidateEvent.parents);
        expect(savedEvent.inputs).toEqual(candidateEvent.inputs);
        expect(savedEvent.outputStateIds).toEqual(candidateEvent.outputStateIds);
        expect(savedEvent.revision).toBe(candidateEvent.revision);
      }
      for (const eventId of [
        "snapgene:native:event:0",
        "snapgene:native:event:1",
        "snapgene:native:event:2",
      ]) {
        const candidateAttributes = eventNodeAttributes(candidateHistory, eventId);
        expect(candidateAttributes).not.toHaveProperty("upstreamModification");
        expect(candidateAttributes).not.toHaveProperty("downstreamModification");
        expect(eventNodeAttributes(immediateHistory, eventId)).toEqual({
          ...candidateAttributes,
          downstreamModification: "FivePrimePhosphorylated",
          upstreamModification: "FivePrimePhosphorylated",
        });
      }
      const candidateCurrentAttributes = eventNodeAttributes(
        candidateHistory,
        "snapgene:native:event:3",
      );
      expect(candidateCurrentAttributes).not.toHaveProperty("upstreamModification");
      expect(candidateCurrentAttributes).not.toHaveProperty("downstreamModification");
      expect(candidateCurrentAttributes).not.toHaveProperty("resurrectable");
      expect(eventNodeAttributes(immediateHistory, "snapgene:native:event:3")).toEqual({
        ...candidateCurrentAttributes,
        ID: "3",
        circular: "0",
        downstreamModification: "FivePrimePhosphorylated",
        name: "d5a-open-gene-emitter.dna",
        operation: "insert",
        seqLen: "16",
        strandedness: "double",
        type: "DNA",
        upstreamModification: "FivePrimePhosphorylated",
      });
      expectRetainedParentChildLinks(immediateHistory);
      expect(candidateTreeXml(manifest.candidate.bytes)).toContain(
        'operation="insert"><InputSummary manipulation="insertAt" val1="5"/>',
      );
      expect(candidateTreeXml(manifest.immediateSave.bytes)).toContain(
        'operation="insert"><InputSummary manipulation="insertAt" val1="5"/>',
      );
    },
  );
});

describe("manifest-bound D5b generalized reference chain", () => {
  it.skipIf(D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST_PATH.length === 0)(
    "reads the exact D5b cold-close source and continues it to five and six events with the shared D5 profile",
    () => {
      const manifest = loadD5bReferenceAcceptanceRunManifest(
        D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST_PATH,
      );
      expect(manifest.caseId).toBe(D5B_REFERENCE_CASE_ID);
      expect(manifest.sourceD4Sha256).not.toBe(manifest.coldCloseSha256);
      const source = d5bReferenceSourceAtRuntimeRevision(manifest, 0);
      const originalSourceBytes = source.bytes.slice();
      const originalSourceHash = sha256Hex(source.bytes);
      expectD5bColdCloseSourceStructure(source, manifest);

      const firstBytes = requireOk(
        emitControlledNativeHistoryCandidate(source, D5_VARIANT),
        "emit first D5b generalized continuation",
      );
      expect(firstBytes).not.toEqual(source.bytes);
      expect(sha256Hex(firstBytes)).not.toBe(manifest.coldCloseSha256);
      expect(source.bytes).toEqual(originalSourceBytes);
      expect(sha256Hex(source.bytes)).toBe(originalSourceHash);
      const first = expectD5bContinuationReadback(
        source,
        firstBytes,
        "ATGCGCCTACGTAAGTT",
        5,
        [0, 1, 2, 3],
      );
      expect(first.document.primers).toHaveLength(0);
      const firstTreeXml = candidateTreeXml(firstBytes);
      expect(firstTreeXml).toContain(
        'operation="insert"><InputSummary manipulation="insertAt" val1="5"/>',
      );
      expect(
        firstTreeXml.match(/<InputSummary manipulation="insertAt" val1="5"\/>/gu)?.length,
      ).toBe(2);

      const firstRefusal = decideNativeHistoryExchange({ source, candidate: first });
      expect(firstRefusal.outcome).toBe("unsupported-change-refusal");
      if (firstRefusal.outcome === "unsupported-change-refusal") {
        expect("bytes" in firstRefusal).toBe(false);
      }
      expect(source.bytes).toEqual(originalSourceBytes);

      const firstSource = bindCandidateSource(firstBytes, source, "bind D5b first continuation");
      expect(firstSource.binding.bytesSha256).toBe(sha256Hex(firstBytes));
      const firstSourceBytes = firstSource.bytes.slice();
      const firstSourceHash = sha256Hex(firstSource.bytes);
      const secondBytes = requireOk(
        emitControlledNativeHistoryCandidate(firstSource, D5_VARIANT),
        "emit second D5b generalized continuation",
      );
      expect(secondBytes).not.toEqual(firstBytes);
      expect(secondBytes).not.toEqual(source.bytes);
      expect(firstSource.bytes).toEqual(firstSourceBytes);
      expect(sha256Hex(firstSource.bytes)).toBe(firstSourceHash);
      expect(source.bytes).toEqual(originalSourceBytes);
      expect(sha256Hex(source.bytes)).toBe(originalSourceHash);
      const second = expectD5bContinuationReadback(
        firstSource,
        secondBytes,
        "ATGCGCCCTACGTAAGTT",
        6,
        [0, 1, 2, 3, 4],
      );
      expect(second.document.primers).toHaveLength(0);
      const secondTreeXml = candidateTreeXml(secondBytes);
      expect(secondTreeXml).toContain(
        'operation="insert"><InputSummary manipulation="insertAt" val1="5"/>',
      );
      expect(
        secondTreeXml.match(/<InputSummary manipulation="insertAt" val1="5"\/>/gu)?.length,
      ).toBe(3);

      const sourceEventIds = new Set(source.history.events.map((event) => event.id));
      expect(
        second.history.events
          .map((event) => event.id)
          .filter((eventId) => sourceEventIds.has(eventId)),
      ).toEqual(source.history.events.map((event) => event.id));
      const finalEventsById = new Map(second.history.events.map((event) => [event.id, event]));
      for (const sourceEvent of source.history.events) {
        const retainedEvent = requireValue(
          finalEventsById.get(sourceEvent.id),
          `final D5b History must retain ${sourceEvent.id}`,
        );
        expect(retainedEvent.operation.label).toBe(sourceEvent.operation.label);
        expect(retainedEvent.parents).toEqual(sourceEvent.parents);
        expect(retainedEvent.inputs.map((input) => input.stateId)).toEqual(
          sourceEvent.inputs.map((input) => input.stateId),
        );
        expect(retainedEvent.outputStateIds).toEqual(sourceEvent.outputStateIds);
        expect(retainedEvent.revision).toBe(sourceEvent.revision);
        expect(retainedEvent.children).toEqual(
          sourceEvent.id === source.history.currentEventId
            ? ["snapgene:native:event:4"]
            : sourceEvent.children,
        );
      }
      expect(eventNodeAttributes(second.history, source.history.currentEventId)).toEqual({
        ...eventNodeAttributes(source.history, source.history.currentEventId),
        resurrectable: "1",
      });
      expect(eventNodeAttributes(second.history, firstSource.history.currentEventId)).toEqual({
        ...eventNodeAttributes(firstSource.history, firstSource.history.currentEventId),
        resurrectable: "1",
      });
      expectRetainedParentChildLinks(second.history);

      const sourceStateIds = new Set(source.history.states.map((state) => state.stateId));
      expect(
        second.history.states
          .map((state) => state.stateId)
          .filter((stateId) => sourceStateIds.has(stateId)),
      ).toEqual(source.history.states.map((state) => state.stateId));
      for (const sourceState of source.history.states) {
        const retainedState = availableSnapshotState(second.history, sourceState.stateId);
        const expectedState = availableSnapshotState(source.history, sourceState.stateId);
        expect(retainedState.document.residues).toBe(expectedState.document.residues);
        expect(retainedState.document.name).toBe(expectedState.document.name);
        expect(retainedState.document.features).toEqual(expectedState.document.features);
        expect(retainedState.document.primers).toEqual(expectedState.document.primers);
        expect(retainedState.document.metadata["properties"]).toEqual(
          expectedState.document.metadata["properties"],
        );
      }

      const sourceBlocks = readBlocks(source.bytes);
      const finalBlocks = readBlocks(secondBytes);
      expect(finalBlocks).toHaveLength(sourceBlocks.length + 2);
      sourceBlocks.forEach((sourceBlock, index) => {
        const finalBlock = finalBlocks[index];
        expect(finalBlock?.type, `preserved packet ${String(index)} type`).toBe(sourceBlock.type);
        if (sourceBlock.type === 0x00 || sourceBlock.type === 0x07) return;
        expect(finalBlock?.payload, `preserved packet ${String(index)} payload`).toEqual(
          sourceBlock.payload,
        );
      });
      expect(source.bytes).toEqual(originalSourceBytes);
      expect(sha256Hex(source.bytes)).toBe(originalSourceHash);
    },
  );

  it.skipIf(D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST_PATH.length === 0)(
    "emits identical D5b continuation bytes at runtime revisions 0, 1 and 4",
    () => {
      const manifest = loadD5bReferenceAcceptanceRunManifest(
        D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST_PATH,
      );
      const runtimeRevisions = [0, 1, 4] as const;
      const expectedRevisionSequences = [
        [0, 0, 0, 0],
        [1, 0, 0, 0],
        [4, 3, 2, 1],
      ] as const;
      const sources = runtimeRevisions.map((revision) =>
        d5bReferenceSourceAtRuntimeRevision(manifest, revision),
      );
      sources.forEach((source, index) => {
        expect(source.document.revision).toBe(runtimeRevisions[index]);
        expect(source.history.states.map((state) => state.revision)).toEqual(
          expectedRevisionSequences[index],
        );
        expect(source.history.events.map((event) => event.revision)).toEqual(
          expectedRevisionSequences[index],
        );
      });

      const sourceByteCopies = sources.map((source) => source.bytes.slice());
      const firstOutputs = sources.map((source, index) =>
        requireOk(
          emitControlledNativeHistoryCandidate(source, D5_VARIANT),
          `emit D5b continuation at runtime revision ${String(runtimeRevisions[index])}`,
        ),
      );
      const firstOutput = requireValue(firstOutputs[0], "runtime revision 0 first output");
      for (const output of firstOutputs.slice(1)) expect(output).toEqual(firstOutput);
      for (const source of sources) expect(firstOutput).not.toEqual(source.bytes);

      const boundFirsts = sources.map((source, index) =>
        bindCandidateSource(
          requireValue(firstOutputs[index], "first runtime output must be present"),
          source,
          `bind D5b continuation at runtime revision ${String(runtimeRevisions[index])}`,
        ),
      );
      boundFirsts.forEach((source, index) => {
        const runtimeRevision = runtimeRevisions[index];
        expect(runtimeRevision).toBeDefined();
        if (runtimeRevision !== undefined) {
          expect(source.document.revision).toBe(runtimeRevision + 1);
        }
      });
      const secondOutputs = boundFirsts.map((source, index) =>
        requireOk(
          emitControlledNativeHistoryCandidate(source, D5_VARIANT),
          `emit second D5b continuation at runtime revision ${String(runtimeRevisions[index])}`,
        ),
      );
      const secondOutput = requireValue(secondOutputs[0], "runtime revision 0 second output");
      for (const output of secondOutputs.slice(1)) expect(output).toEqual(secondOutput);
      expect(secondOutput).not.toEqual(firstOutput);
      expect(secondOutput).not.toEqual(manifest.coldCloseBytes);

      sources.forEach((source, index) => {
        expect(source.bytes).toEqual(sourceByteCopies[index]);
        expect(sha256Hex(source.bytes)).toBe(manifest.coldCloseSha256);
      });
    },
  );
});

describe("controlled generalized History XML-depth source bound", () => {
  it("emits at the derived XML-depth boundary and refuses the next continuation without fabricating History", () => {
    const maxSourceEvents = FORMAT_LIMITS.maxXmlDepth - 2;
    expect(maxSourceEvents).toBeGreaterThan(3);
    const initialSource = buildControlledNativeHistorySource();
    const initialBytes = initialSource.bytes.slice();
    const initialHash = sha256Hex(initialSource.bytes);
    let source = initialSource;
    while (source.history.events.length < maxSourceEvents) {
      const nextEventCount = source.history.events.length + 1;
      const nextBytes = requireOk(
        emitControlledNativeHistoryCandidate(source, D5_VARIANT),
        `emit generalized chain to ${String(nextEventCount)} events`,
      );
      source = bindCandidateSource(
        nextBytes,
        source,
        `bind generalized chain at ${String(nextEventCount)} events`,
      );
    }
    expect(source.history.events).toHaveLength(maxSourceEvents);
    const boundaryBytes = requireOk(
      emitControlledNativeHistoryCandidate(source, D5_VARIANT),
      "emit at derived XML-depth boundary",
    );
    expect(source.history.events).toHaveLength(maxSourceEvents);
    expect(sha256Hex(boundaryBytes)).not.toBe(sha256Hex(source.bytes));

    const parsedBoundaryTree = parseXml(
      candidateTreeXml(boundaryBytes),
      "$.candidate.history.tree",
    );
    expect(parsedBoundaryTree.diagnostics).toEqual([]);
    const boundaryRoot = parsedBoundaryTree.root;
    expect(boundaryRoot, "boundary tree XML must have a root").not.toBeNull();
    if (boundaryRoot !== null) {
      expect(boundaryRoot.name).toBe("HistoryTree");
      expect(xmlElementDepth(boundaryRoot)).toBe(FORMAT_LIMITS.maxXmlDepth);
    }

    const boundarySource = bindCandidateSource(boundaryBytes, source, "bind boundary candidate");
    expect(boundarySource.history.events).toHaveLength(maxSourceEvents + 1);
    const boundarySnapshot = boundarySource.bytes.slice();
    const boundaryHash = sha256Hex(boundarySource.bytes);
    expectEmitterRefusal(boundarySource, D5_VARIANT, "derived XML-depth source over-bound", {
      code: "codec.history.native-positive-unsupported",
      path: "$.source.history",
    });
    expect(boundarySource.bytes).toEqual(boundarySnapshot);
    expect(sha256Hex(boundarySource.bytes)).toBe(boundaryHash);
    expect(initialSource.bytes).toEqual(initialBytes);
    expect(sha256Hex(initialSource.bytes)).toBe(initialHash);
  }, 30_000);

  it("refuses retained tree nesting beyond the XML-depth budget even below the event-count bound", () => {
    const base = buildControlledNativeHistorySource();
    const baseBytes = base.bytes.slice();
    // Use a known tree element so retained depth measurement stays independent
    // of the opaque-record refusal, which now rejects unknown elements.
    const nest = (levels: number): string =>
      "<Parameter>".repeat(levels) + "</Parameter>".repeat(levels);
    const sourceAtRetainedDepth = (levels: number): NativeExchangeSource => {
      const bytes = mutateTreeXml(base.bytes, (xml) => {
        const mutated = xml.replace(
          "</Node></HistoryTree>",
          `${nest(levels)}</Node></HistoryTree>`,
        );
        if (mutated === xml) throw new Error("controlled source tree root was not found");
        return mutated;
      });
      return reauthorSource(bytes, base, `retained nesting ${String(levels)}`);
    };
    const treeDepth = (bytes: Uint8Array): number => {
      const parsed = parseXml(candidateTreeXml(bytes), "$.candidate.history.tree");
      expect(parsed.diagnostics).toEqual([]);
      const root = requireValue(parsed.root, "tree XML must have a root");
      return xmlElementDepth(root);
    };

    // A retained root-node depth of maxXmlDepth - 2 leaves exactly the two
    // wrapper levels the next emission adds (HistoryTree and the new Node).
    const boundarySource = sourceAtRetainedDepth(FORMAT_LIMITS.maxXmlDepth - 3);
    expect(boundarySource.history.events.length).toBeLessThan(FORMAT_LIMITS.maxXmlDepth - 2);
    expect(treeDepth(boundarySource.bytes)).toBe(FORMAT_LIMITS.maxXmlDepth - 1);
    const boundaryBytes = requireOk(
      emitControlledNativeHistoryCandidate(boundarySource, D5_VARIANT),
      "emit with retained nesting at exact XML-depth budget",
    );
    expect(treeDepth(boundaryBytes)).toBe(FORMAT_LIMITS.maxXmlDepth);

    const overBoundSource = sourceAtRetainedDepth(FORMAT_LIMITS.maxXmlDepth - 2);
    expect(treeDepth(overBoundSource.bytes)).toBe(FORMAT_LIMITS.maxXmlDepth);
    const overBoundSnapshot = overBoundSource.bytes.slice();
    const overBoundHash = sha256Hex(overBoundSource.bytes);
    expectEmitterRefusal(
      overBoundSource,
      D5_VARIANT,
      "retained tree nesting beyond the XML-depth budget",
      {
        code: "codec.history.native-positive-unsupported",
        path: "$.source.history.tree",
      },
    );
    expect(overBoundSource.bytes).toEqual(overBoundSnapshot);
    expect(sha256Hex(overBoundSource.bytes)).toBe(overBoundHash);
    expect(base.bytes).toEqual(baseBytes);
  });
});

describe("manifest-bound source name normalization", () => {
  it("retains a prior current snapshot's recorded node name when the parse display name differs", () => {
    const source = buildControlledNativeHistorySource();
    const parsed = requireOk(
      parseSnapGeneDna(source.bytes, {
        documentId: source.document.documentId,
        revision: source.document.revision,
        name: "Parse-overridden candidate name",
      }),
      "parse source with an overridden display name",
    );
    const history = requireValue(
      requireOk(
        decodeSnapgeneNativeDocumentHistory(parsed),
        "decode source history with an overridden display name",
      ),
      "decoded overridden source history",
    );
    const overridden = bindNativeExchangeSource(source.bytes, parsed, history);
    const emitted = requireOk(
      emitControlledNativeHistoryCandidate(overridden, D1_VARIANT),
      "emit candidate from source with overridden display name",
    );
    expect(emitted).not.toEqual(source.bytes);
    const readback = requireOk(
      parseSnapGeneDna(emitted, {
        documentId: parsed.documentId,
        revision: parsed.revision + 1,
        name: parsed.name,
      }),
      "read back candidate with overridden display name",
    );
    expect(readback.name).toBe("Parse-overridden candidate name");
    const readbackHistory = requireValue(
      requireOk(
        decodeSnapgeneNativeDocumentHistory(readback),
        "decode candidate history with overridden display name",
      ),
      "decoded candidate history",
    );
    const previousCurrent = readbackHistory.states.find(
      (state) => state.stateId === source.history.currentStateId,
    );
    if (previousCurrent?.kind !== "snapshot" || previousCurrent.availability !== "available") {
      throw new Error("expected retained prior current snapshot");
    }
    expect(previousCurrent.document.name).toBe("Positive current");
  });
});

describe("controlled D candidate production boundary", () => {
  it("keeps test-only legacy candidate plumbing out of production formats source", () => {
    const sourceDirectory = fileURLToPath(new URL("../src", import.meta.url));
    const files = readdirSync(sourceDirectory, { recursive: true })
      .map((entry) => String(entry))
      .filter((entry) => entry.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const contents = readFileSync(join(sourceDirectory, file), "utf8");
      expect(contents).not.toContain("history-snapgene-positive-emitter");
      expect(contents).not.toContain("history-snapgene-controlled-source");
      expect(contents).not.toContain("emitControlledNativeHistoryCandidate");
      expect(contents).not.toContain("emitControlledCandidateArtifactsIfConfigured");
      expect(contents).not.toContain("emitControlledD5bReferenceReturnArtifactIfConfigured");
      expect(contents).not.toContain("CONTROLLED_HISTORY_CANDIDATE_PROFILES");
      expect(contents).not.toContain("snapgene-native-history-synthetic-replace-8-v1");
      expect(contents).not.toContain("snapgene-native-history-synthetic-insert-at-10-v1");
      expect(contents).not.toContain("snapgene-native-history-synthetic-insert-at-5-v1");
    }
    const entry = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    expect(entry).not.toContain("history-snapgene-positive-emitter");
    expect(entry).not.toContain("history-snapgene-controlled-source");
    expect(entry).not.toContain("emitControlledNativeHistoryCandidate");
    expect(entry).not.toContain("emitControlledD5bReferenceReturnArtifactIfConfigured");
    const packageJson = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { readonly exports?: Readonly<Record<string, unknown>> };
    expect(Object.keys(packageJson.exports ?? {})).toEqual(["."]);
  });

  it("references the production candidate builder only through the disabled dispatch boundary", () => {
    expect(nativeHistoryWriter.dispatch).toMatchObject({
      enabled: false,
      emitsNativeBytes: false,
      reasonCode: "native.writer.dispatch-disabled",
    });
    const writerSource = readFileSync(
      new URL("../src/history-snapgene-writer.ts", import.meta.url),
      "utf8",
    );
    expect(writerSource).toContain("buildNativeHistoryCandidate");
    const dispatchSource = readFileSync(
      new URL("../src/history-snapgene-dispatch.ts", import.meta.url),
      "utf8",
    );
    expect(dispatchSource).toContain("enabled: false");
    expect(dispatchSource).toContain("emitsNativeBytes: false");
    expect(dispatchSource).not.toContain("buildNativeHistoryCandidate");
    const preservationSource = readFileSync(
      new URL("../src/history-native-preservation.ts", import.meta.url),
      "utf8",
    );
    expect(preservationSource).toContain("nativeHistoryWriter");
    const snapgeneSource = readFileSync(new URL("../src/snapgene.ts", import.meta.url), "utf8");
    expect(snapgeneSource).toContain("NATIVE_HISTORY_WRITER_DISPATCH");
    expect(snapgeneSource).toContain("codec.dna.history-write-unsupported");
    expect(snapgeneSource).not.toContain("history-snapgene-writer");
    const entry = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    expect(entry).not.toContain("history-snapgene-writer");
    expect(entry).not.toContain("history-snapgene-candidate");
    expect(entry).not.toContain("nativeHistoryWriter");
  });

  it("is not called by the exchange decision gate", () => {
    const exchangeSource = readFileSync(
      new URL("./history-snapgene-exchange.ts", import.meta.url),
      "utf8",
    );
    expect(exchangeSource).not.toContain("history-snapgene-positive-emitter");
    expect(exchangeSource).not.toContain("history-snapgene-controlled-source");
    expect(exchangeSource).not.toContain("emitControlledNativeHistoryCandidate");
    expect(exchangeSource).not.toContain("emitControlledCandidateArtifactsIfConfigured");
    expect(exchangeSource).not.toContain("emitControlledD5bReferenceReturnArtifactIfConfigured");
  });
});
