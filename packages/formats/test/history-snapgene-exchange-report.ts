/**
 * Test-only evidence model for native SnapGene History exchange scenarios.
 *
 * This module is intentionally not exported from the `@slapgene/formats`
 * package entry point. It records immutable observations of `.dna` bytes,
 * separates current-document changes from historical graph/snapshot changes,
 * tracks declared normalizations and information loss, and keeps evidence
 * levels and reference-application claims explicit. It does not write files,
 * render UI or provide a production save path.
 */
import { createHash } from "node:crypto";

import {
  stableJson,
  type Diagnostic,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
} from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { historyFingerprint } from "../src/project.js";
import { parseSnapGeneDna } from "../src/snapgene.js";

export const EXCHANGE_STAGES = ["X0", "X1", "X2", "X3", "X4", "X5", "X6", "X7", "X8"] as const;
export type ExchangeStageId = (typeof EXCHANGE_STAGES)[number];

export type ExchangeStatus = "PASS" | "FAIL" | "BLOCKED" | "NOT_RUN";
export type ExchangeEvidenceLevel = "A" | "B" | "C" | "D";
export type ReferenceRegistration = "none" | "patched-unregistered" | "official" | "unknown";

export interface ReferenceAppIdentity {
  readonly application: string;
  readonly version: string | null;
  readonly build: string | null;
  readonly registration: ReferenceRegistration;
  readonly label: string;
}

export const NO_REFERENCE_APPLICATION: ReferenceAppIdentity = Object.freeze({
  application: "none",
  version: null,
  build: null,
  registration: "none",
  label: "none",
});

export function patchedSnapGeneReference(
  version = "8.2.2",
  build: string | null = null,
): ReferenceAppIdentity {
  const buildLabel = build === null ? "" : `, build ${build}`;
  return {
    application: "SnapGene",
    version,
    build,
    registration: "patched-unregistered",
    label: `SnapGene ${version} (patched/unregistered${buildLabel})`,
  };
}

export function officialSnapGeneReference(version: string, build: string): ReferenceAppIdentity {
  return {
    application: "SnapGene",
    version,
    build,
    registration: "official",
    label: `SnapGene ${version} (official build ${build})`,
  };
}

export interface ExchangeEnvironment {
  readonly platform: string;
  readonly arch: string;
  readonly runtime: string;
}

export interface ExchangeEvidenceContext {
  readonly evidenceLevel: ExchangeEvidenceLevel;
  readonly description: string;
  readonly environment: ExchangeEnvironment;
  readonly referenceApplication: ReferenceAppIdentity;
}

export function defaultExchangeEnvironment(): ExchangeEnvironment {
  return {
    platform: process.platform,
    arch: process.arch,
    runtime: `node ${process.version}`,
  };
}

export function patchedLevelBContext(
  referenceApplication: ReferenceAppIdentity = patchedSnapGeneReference(),
  description = "Level B local patched/unregistered reference observation; official builds unverified",
): ExchangeEvidenceContext {
  return {
    evidenceLevel: "B",
    description,
    environment: defaultExchangeEnvironment(),
    referenceApplication,
  };
}

export function officialLevelCContext(
  referenceApplication: ReferenceAppIdentity = officialSnapGeneReference("8.2.2", "official-build"),
  description = "Level C official reference observation",
): ExchangeEvidenceContext {
  return {
    evidenceLevel: "C",
    description,
    environment: defaultExchangeEnvironment(),
    referenceApplication,
  };
}

export function isOfficialReferenceVerified(context: ExchangeEvidenceContext): boolean {
  const app = context.referenceApplication;
  return (
    (context.evidenceLevel === "C" || context.evidenceLevel === "D") &&
    app.registration === "official" &&
    app.version !== null &&
    app.version.length > 0 &&
    app.build !== null &&
    app.build.length > 0
  );
}

export interface ExchangeDigest {
  readonly sha256: string;
  readonly byteLength: number;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function digestBytes(bytes: Uint8Array): ExchangeDigest {
  return { sha256: sha256Hex(bytes), byteLength: bytes.byteLength };
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function documentFingerprint(document: MoleculeDocument): string {
  return sha256Text(stableJson(document));
}

export function graphFingerprint(history: HistoryGraph): string | null {
  try {
    return historyFingerprint(history);
  } catch {
    return null;
  }
}

export interface ExchangeLineageEntry {
  readonly role: string;
  readonly stage: ExchangeStageId | "origin" | "external";
  readonly digest: ExchangeDigest;
  readonly documentFingerprint: string | null;
  readonly historyFingerprint: string | null;
  readonly revision: number | null;
}

export function lineageEntry(
  role: string,
  stage: ExchangeStageId | "origin" | "external",
  observation: ExchangeArtifactObservation,
): ExchangeLineageEntry {
  return {
    role,
    stage,
    digest: observation.digest,
    documentFingerprint: observation.documentFingerprint,
    historyFingerprint: observation.historyFingerprint,
    revision: observation.runtimeRevision,
  };
}

export interface ExchangeGraphCounts {
  readonly events: number;
  readonly states: number;
  readonly branches: number;
  readonly parentLinks: number;
  readonly childLinks: number;
  readonly inputOccurrences: number;
  readonly outputStateLinks: number;
  readonly snapshotsAvailable: number;
  readonly snapshotsUnavailable: number;
  readonly transforms: number;
}

export interface RuntimeTreeSummary {
  readonly documentId: string;
  readonly revision: number | null;
  readonly rootEventIds: readonly string[];
  readonly currentBranchId: string;
  readonly currentEventId: string;
  readonly currentStateId: string;
  readonly branchIds: readonly string[];
  readonly eventIds: readonly string[];
  readonly stateIds: readonly string[];
  readonly eventRevisions: readonly { readonly eventId: string; readonly revision: number }[];
  readonly stateRevisions: readonly { readonly stateId: string; readonly revision: number }[];
  readonly digest: string;
}

export interface SnapshotDocumentSummary {
  readonly stateId: string;
  readonly revision: number;
  readonly documentFingerprint: string;
  readonly residuesLength: number;
  readonly features: number;
  readonly primers: number;
}

export interface UnavailableSnapshotSummary {
  readonly stateId: string;
  readonly revision: number;
  readonly reason: string | null;
}

export interface SnapshotAvailabilitySummary {
  readonly total: number;
  readonly availableCount: number;
  readonly unavailableCount: number;
  readonly currentStateId: string | null;
  readonly currentAvailable: boolean;
  readonly available: readonly SnapshotDocumentSummary[];
  readonly unavailable: readonly UnavailableSnapshotSummary[];
}

export interface NativeRecordEntry {
  readonly index: number;
  readonly offset: number;
  readonly type: number;
  readonly typeHex: string;
  readonly role: string;
  readonly byteLength: number;
  readonly payloadSha256: string;
  readonly historyNodeId: number | null;
}

export interface NativeRecordInventory {
  readonly totalBytes: number;
  readonly recordCount: number;
  readonly records: readonly NativeRecordEntry[];
  readonly typeCounts: Readonly<Record<string, number>>;
  readonly digest: string;
}

const NATIVE_RECORD_ROLES: Readonly<Record<number, string>> = Object.freeze({
  0x00: "dna",
  0x01: "compressed-dna",
  0x03: "enzyme-recognition-set",
  0x05: "primers",
  0x06: "notes",
  0x07: "history-tree",
  0x08: "additional-sequence-properties",
  0x09: "cookie",
  0x0a: "features",
  0x0b: "history-node",
  0x0d: "active-enzyme-set",
  0x0e: "custom-enzyme-sets",
  0x11: "aligned-sequences",
  0x1c: "enzyme-visibilities",
  0x23: "unknown-retained-metadata",
});

export function typeHex(type: number): string {
  return `0x${type.toString(16).padStart(2, "0")}`;
}

interface ParsedNativeBlock {
  readonly type: number;
  readonly offset: number;
  readonly payload: Uint8Array;
}

function parseNativeBlocks(bytes: Uint8Array): readonly ParsedNativeBlock[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blocks: ParsedNativeBlock[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 5 > bytes.length) return null;
    const type = bytes[offset] ?? 0;
    const length = view.getUint32(offset + 1, false);
    const start = offset + 5;
    const end = start + length;
    if (end > bytes.length) return null;
    blocks.push({ type, offset, payload: bytes.subarray(start, end) });
    offset = end;
  }
  return blocks;
}

function historyNodeId(payload: Uint8Array): number | null {
  if (payload.byteLength < 4) return null;
  return new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, false);
}

export function readNativeRecordInventory(bytes: Uint8Array): NativeRecordInventory | null {
  const blocks = parseNativeBlocks(bytes);
  if (blocks === null) return null;
  const records: NativeRecordEntry[] = blocks.map((block, index) => {
    const hex = typeHex(block.type);
    return {
      index,
      offset: block.offset,
      type: block.type,
      typeHex: hex,
      role: NATIVE_RECORD_ROLES[block.type] ?? "unknown",
      byteLength: block.payload.byteLength,
      payloadSha256: sha256Hex(block.payload),
      historyNodeId: block.type === 0x0b ? historyNodeId(block.payload) : null,
    };
  });
  const typeCounts: Record<string, number> = {};
  for (const record of records) {
    typeCounts[record.typeHex] = (typeCounts[record.typeHex] ?? 0) + 1;
  }
  const digest = sha256Text(
    stableJson(
      records.map((record) => ({
        index: record.index,
        type: record.typeHex,
        role: record.role,
        byteLength: record.byteLength,
        payloadSha256: record.payloadSha256,
      })),
    ),
  );
  return {
    totalBytes: bytes.byteLength,
    recordCount: records.length,
    records,
    typeCounts,
    digest,
  };
}

export function graphCounts(history: HistoryGraph): ExchangeGraphCounts {
  let parentLinks = 0;
  let childLinks = 0;
  let inputOccurrences = 0;
  let outputStateLinks = 0;
  for (const event of history.events) {
    parentLinks += event.parents.length;
    childLinks += event.children.length;
    inputOccurrences += event.inputs.length;
    outputStateLinks += event.outputStateIds.length;
  }
  let snapshotsAvailable = 0;
  let snapshotsUnavailable = 0;
  let transforms = 0;
  for (const state of history.states) {
    if (state.kind === "transform") transforms += 1;
    else if (state.availability === "available") snapshotsAvailable += 1;
    else snapshotsUnavailable += 1;
  }
  return {
    events: history.events.length,
    states: history.states.length,
    branches: history.branches.length,
    parentLinks,
    childLinks,
    inputOccurrences,
    outputStateLinks,
    snapshotsAvailable,
    snapshotsUnavailable,
    transforms,
  };
}

export function runtimeTreeSummary(
  history: HistoryGraph,
  revision: number | null,
): RuntimeTreeSummary {
  return {
    documentId: history.documentId,
    revision,
    rootEventIds: history.events
      .filter((event) => event.parents.length === 0)
      .map((event) => event.id),
    currentBranchId: history.currentBranchId,
    currentEventId: history.currentEventId,
    currentStateId: history.currentStateId,
    branchIds: history.branches.map((branch) => branch.id),
    eventIds: history.events.map((event) => event.id),
    stateIds: history.states.map((state) => state.stateId),
    eventRevisions: history.events.map((event) => ({
      eventId: event.id,
      revision: event.revision,
    })),
    stateRevisions: history.states.map((state) => ({
      stateId: state.stateId,
      revision: state.revision,
    })),
    digest: sha256Text(stableJson(history)),
  };
}

export function snapshotAvailabilitySummary(history: HistoryGraph): SnapshotAvailabilitySummary {
  const available: SnapshotDocumentSummary[] = [];
  const unavailable: UnavailableSnapshotSummary[] = [];
  for (const state of history.states) {
    if (state.kind !== "snapshot") continue;
    if (state.availability === "available") {
      available.push({
        stateId: state.stateId,
        revision: state.revision,
        documentFingerprint: documentFingerprint(state.document),
        residuesLength: state.document.residues.length,
        features: state.document.features.length,
        primers: state.document.primers.length,
      });
    } else {
      unavailable.push({
        stateId: state.stateId,
        revision: state.revision,
        reason: state.reason,
      });
    }
  }
  const current = history.states.find((state) => state.stateId === history.currentStateId);
  return {
    total: available.length + unavailable.length,
    availableCount: available.length,
    unavailableCount: unavailable.length,
    currentStateId: history.currentStateId,
    currentAvailable: current?.kind === "snapshot" && current.availability === "available",
    available,
    unavailable,
  };
}

export interface ExchangeArtifactObservation {
  readonly role: string;
  readonly bytes: Uint8Array;
  readonly digest: ExchangeDigest;
  readonly ok: boolean;
  readonly failure: string | null;
  readonly document: MoleculeDocument | null;
  readonly history: HistoryGraph | null;
  readonly diagnostics: readonly Diagnostic[];
  readonly warnings: readonly Diagnostic[];
  readonly inventory: NativeRecordInventory | null;
  readonly runtimeRevision: number | null;
  readonly runtimeTree: RuntimeTreeSummary | null;
  readonly counts: ExchangeGraphCounts | null;
  readonly snapshotAvailability: SnapshotAvailabilitySummary | null;
  readonly documentFingerprint: string | null;
  readonly historyFingerprint: string | null;
}

export interface InspectArtifactOptions {
  readonly role?: string;
  readonly documentId: string;
  readonly revision: number;
  readonly name?: string;
  readonly branchName?: string;
  readonly requireHistory?: boolean;
}

function diagnosticSummary(diagnostics: readonly Diagnostic[]): string {
  return diagnostics.map((entry) => `${entry.code} at ${entry.path}: ${entry.message}`).join("; ");
}

function parseOptions(options: InspectArtifactOptions): Parameters<typeof parseSnapGeneDna>[1] {
  return {
    documentId: options.documentId,
    revision: options.revision,
    ...(options.name === undefined ? {} : { name: options.name }),
  };
}

function buildObservation(
  bytes: Uint8Array,
  role: string,
  document: MoleculeDocument,
  history: HistoryGraph | null,
  diagnostics: readonly Diagnostic[],
  ok: boolean,
  failure: string | null,
  inventory: NativeRecordInventory | null,
): ExchangeArtifactObservation {
  const warnings = diagnostics.filter((entry) => entry.severity === "warning");
  const revision = document.revision;
  return {
    role,
    bytes,
    digest: digestBytes(bytes),
    ok,
    failure,
    document,
    history,
    diagnostics,
    warnings,
    inventory,
    runtimeRevision: revision,
    runtimeTree: history === null ? null : runtimeTreeSummary(history, revision),
    counts: history === null ? null : graphCounts(history),
    snapshotAvailability: history === null ? null : snapshotAvailabilitySummary(history),
    documentFingerprint: documentFingerprint(document),
    historyFingerprint: history === null ? null : graphFingerprint(history),
  };
}

export function inspectExchangeArtifact(
  bytes: Uint8Array,
  options: InspectArtifactOptions,
): ExchangeArtifactObservation {
  const role = options.role ?? "artifact";
  const inventory = readNativeRecordInventory(bytes);
  const parsed = parseSnapGeneDna(bytes, parseOptions(options));
  if (!parsed.ok) {
    const failure = `parse failed: ${diagnosticSummary(parsed.diagnostics)}`;
    return {
      role,
      bytes,
      digest: digestBytes(bytes),
      ok: false,
      failure,
      document: null,
      history: null,
      diagnostics: parsed.diagnostics,
      warnings: parsed.diagnostics.filter((entry) => entry.severity === "warning"),
      inventory,
      runtimeRevision: null,
      runtimeTree: null,
      counts: null,
      snapshotAvailability: null,
      documentFingerprint: null,
      historyFingerprint: null,
    };
  }
  const decoded = decodeSnapgeneNativeDocumentHistory(
    parsed.value,
    options.branchName === undefined ? {} : { branchName: options.branchName },
  );
  const diagnostics = [...parsed.diagnostics, ...decoded.diagnostics];
  if (!decoded.ok) {
    return buildObservation(
      bytes,
      role,
      parsed.value,
      null,
      diagnostics,
      false,
      `History decode failed: ${diagnosticSummary(decoded.diagnostics)}`,
      inventory,
    );
  }
  const history = decoded.value;
  if (options.requireHistory === true && history === null) {
    return buildObservation(
      bytes,
      role,
      parsed.value,
      null,
      diagnostics,
      false,
      "expected native History but document retains none",
      inventory,
    );
  }
  return buildObservation(bytes, role, parsed.value, history, diagnostics, true, null, inventory);
}

export type ExchangeDifferenceDomain = "current" | "historical" | "native";
export type ExchangeRawDifferenceKind = "added" | "removed" | "changed";
export type ExchangeDifferenceClassification = "UNEXPECTED" | "NORMALIZED" | "INTENDED" | "LOSS";
export type ExchangeDifferenceKind =
  | "reference-generated-attribute"
  | "reference-renamed-field"
  | "reference-reordered-metadata"
  | "reference-version-update"
  | "reference-normalized-identifier"
  | "known-equivalent-representation"
  | "intended-extension"
  | "intended-current-change";

export interface ExchangeDifferenceAllowance {
  readonly kind: ExchangeDifferenceKind;
  readonly paths: readonly string[];
  readonly description: string;
  readonly evidence: string;
}

export interface ExchangeDifference {
  readonly domain: ExchangeDifferenceDomain;
  readonly path: string;
  readonly kind: ExchangeRawDifferenceKind;
  readonly baseline: string | null;
  readonly candidate: string | null;
  readonly classification: ExchangeDifferenceClassification;
  readonly reason: string;
}

export interface ExchangeAcceptedDifference {
  readonly path: string;
  readonly kind: ExchangeDifferenceKind;
  readonly description: string;
  readonly evidence: string;
  readonly baseline: string | null;
  readonly candidate: string | null;
}

export interface ExchangeInformationLoss {
  readonly path: string;
  readonly description: string;
  readonly origin: "new" | "prior";
  readonly detail: string;
}

export interface ExchangeComparisonSummary {
  readonly status: ExchangeComparisonStatus;
  readonly differenceCount: number;
  readonly unresolvedCount: number;
  readonly normalizedCount: number;
  readonly intendedCount: number;
  readonly lossCount: number;
}

export type ExchangeComparisonStatus =
  | "EXACT"
  | "NORMALIZED"
  | "INTENDED"
  | "DIFFERENT"
  | "NOT_AVAILABLE";

export interface ExchangeExpectedWarning {
  readonly code?: string;
  readonly path?: string;
  readonly message?: string;
  readonly reason: string;
}

export interface ExchangeWarningRecord {
  readonly artifact: string;
  readonly diagnostic: Diagnostic;
}

export interface ExchangeWarningsSummary {
  readonly expected: readonly ExchangeWarningRecord[];
  readonly unexpected: readonly ExchangeWarningRecord[];
}

export interface ExchangeCheck {
  readonly id: string;
  readonly status: ExchangeStatus;
  readonly detail: string;
}

export interface ReopenResult {
  readonly performed: boolean;
  readonly status: ExchangeStatus;
  readonly digestMatched: boolean | null;
  readonly documentMatched: boolean | null;
  readonly historyMatched: boolean | null;
  readonly diagnostics: readonly Diagnostic[];
  readonly reasons: readonly string[];
}

export function notRunReopenResult(): ReopenResult {
  return {
    performed: false,
    status: "NOT_RUN",
    digestMatched: null,
    documentMatched: null,
    historyMatched: null,
    diagnostics: [],
    reasons: ["reopen verification was not supplied for this stage"],
  };
}

export interface ExchangeRawDifference {
  readonly domain: ExchangeDifferenceDomain;
  readonly path: string;
  readonly kind: ExchangeRawDifferenceKind;
  readonly baseline: string | null;
  readonly candidate: string | null;
  readonly loss?: string;
  readonly preclassified?: ExchangeDifferenceClassification;
  readonly differenceKind?: ExchangeDifferenceKind;
  readonly description?: string;
  readonly evidence?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function summarizeValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const text = typeof value === "string" ? value : stableJson(value);
  return text.length <= 240 ? text : `${text.slice(0, 237)}...`;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === undefined || right === undefined) return false;
  return stableJson(left) === stableJson(right);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function arrayIdentityKey(left: readonly unknown[], right: readonly unknown[]): string | null {
  const arrays = [left, right].filter((entry) => entry.length > 0);
  if (arrays.length === 0) return null;
  for (const key of ["id", "occurrenceId"]) {
    const allHaveKey = arrays.every((array) =>
      array.every((item) => isRecord(item) && typeof item[key] === "string"),
    );
    if (!allHaveKey) continue;
    const allUnique = arrays.every((array) => {
      const ids = new Set(array.map((item) => (item as Record<string, unknown>)[key] as string));
      return ids.size === array.length;
    });
    if (allUnique) return key;
  }
  return null;
}

function diffObjectKeys(
  prefix: string,
  left: Record<string, unknown>,
  right: Record<string, unknown>,
  domain: ExchangeDifferenceDomain,
  out: ExchangeRawDifference[],
): void {
  const keys = Array.from(new Set([...Object.keys(left), ...Object.keys(right)])).sort();
  for (const key of keys) {
    const path = `${prefix}.${key}`;
    if (!hasOwn(left, key)) {
      out.push({
        domain,
        path,
        kind: "added",
        baseline: null,
        candidate: summarizeValue(right[key]),
      });
    } else if (!hasOwn(right, key)) {
      out.push({
        domain,
        path,
        kind: "removed",
        baseline: summarizeValue(left[key]),
        candidate: null,
      });
    } else {
      diffValues(path, left[key], right[key], domain, out);
    }
  }
}

function diffIdArray(
  prefix: string,
  left: readonly unknown[],
  right: readonly unknown[],
  key: string,
  domain: ExchangeDifferenceDomain,
  out: ExchangeRawDifference[],
): void {
  const leftById = new Map(
    left.map((item) => [(item as Record<string, unknown>)[key] as string, item]),
  );
  const rightById = new Map(
    right.map((item) => [(item as Record<string, unknown>)[key] as string, item]),
  );
  const ids = Array.from(new Set([...leftById.keys(), ...rightById.keys()])).sort();
  for (const id of ids) {
    const path = `${prefix}[${key}:${id}]`;
    const leftItem = leftById.get(id);
    const rightItem = rightById.get(id);
    if (leftItem === undefined) {
      out.push({
        domain,
        path,
        kind: "added",
        baseline: null,
        candidate: summarizeValue(rightItem),
      });
    } else if (rightItem === undefined) {
      out.push({
        domain,
        path,
        kind: "removed",
        baseline: summarizeValue(leftItem),
        candidate: null,
      });
    } else {
      diffValues(path, leftItem, rightItem, domain, out);
    }
  }
}

function diffIndexArray(
  prefix: string,
  left: readonly unknown[],
  right: readonly unknown[],
  domain: ExchangeDifferenceDomain,
  out: ExchangeRawDifference[],
): void {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const path = `${prefix}[${String(index)}]`;
    if (index >= left.length) {
      out.push({
        domain,
        path,
        kind: "added",
        baseline: null,
        candidate: summarizeValue(right[index]),
      });
    } else if (index >= right.length) {
      out.push({
        domain,
        path,
        kind: "removed",
        baseline: summarizeValue(left[index]),
        candidate: null,
      });
    } else {
      diffValues(path, left[index], right[index], domain, out);
    }
  }
}

function diffValues(
  prefix: string,
  left: unknown,
  right: unknown,
  domain: ExchangeDifferenceDomain,
  out: ExchangeRawDifference[],
): void {
  if (valuesEqual(left, right)) return;
  if (Array.isArray(left) && Array.isArray(right)) {
    const key = arrayIdentityKey(left, right);
    if (key === null) diffIndexArray(prefix, left, right, domain, out);
    else diffIdArray(prefix, left, right, key, domain, out);
    return;
  }
  if (isRecord(left) && isRecord(right)) {
    diffObjectKeys(prefix, left, right, domain, out);
    return;
  }
  out.push({
    domain,
    path: prefix,
    kind: "changed",
    baseline: summarizeValue(left),
    candidate: summarizeValue(right),
  });
}

function withoutKey(record: object, key: string): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [entryKey, value] of Object.entries(record as Record<string, unknown>)) {
    if (entryKey !== key) output[entryKey] = value;
  }
  return output;
}

function documentForDiff(document: MoleculeDocument): Record<string, unknown> {
  return withoutKey(document, "revision");
}

const SNAPSHOT_REPRESENTATION_METADATA = ["blockOrder", "snapshotProvenance"] as const;

function snapshotMetadataForDiff(metadata: unknown): unknown {
  if (!isRecord(metadata)) return metadata;
  const snapgene = metadata["snapgene"];
  if (!isRecord(snapgene)) return metadata;
  const strippedSnapgene: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(snapgene)) {
    if (!(SNAPSHOT_REPRESENTATION_METADATA as readonly string[]).includes(key)) {
      strippedSnapgene[key] = value;
    }
  }
  return { ...metadata, snapgene: strippedSnapgene };
}

function snapshotDocumentForDiff(document: MoleculeDocument): Record<string, unknown> {
  const record = withoutKey(document, "revision");
  record["metadata"] = snapshotMetadataForDiff(record["metadata"]);
  return record;
}

function snapshotRepresentationDifference(
  prefix: string,
  baseline: MoleculeDocument,
  candidate: MoleculeDocument,
  key: (typeof SNAPSHOT_REPRESENTATION_METADATA)[number],
): ExchangeRawDifference | null {
  const baselineSnapgene = isRecord(baseline.metadata) ? baseline.metadata["snapgene"] : undefined;
  const candidateSnapgene = isRecord(candidate.metadata)
    ? candidate.metadata["snapgene"]
    : undefined;
  const baselineValue = isRecord(baselineSnapgene) ? baselineSnapgene[key] : undefined;
  const candidateValue = isRecord(candidateSnapgene) ? candidateSnapgene[key] : undefined;
  if (valuesEqual(baselineValue, candidateValue)) return null;
  return {
    domain: "historical",
    path: `${prefix}.metadata.snapgene.${key}`,
    kind: "changed",
    baseline: summarizeValue(baselineValue),
    candidate: summarizeValue(candidateValue),
    preclassified: "NORMALIZED",
    differenceKind: "known-equivalent-representation",
    description: `Historical snapshot metadata.snapgene.${key} is reader-derived representation`,
    evidence: "snapshot representation normalization",
  };
}

export function diffSnapshotDocuments(
  prefix: string,
  baseline: MoleculeDocument,
  candidate: MoleculeDocument,
  out: ExchangeRawDifference[],
): void {
  diffValues(
    prefix,
    snapshotDocumentForDiff(baseline),
    snapshotDocumentForDiff(candidate),
    "historical",
    out,
  );
  for (const key of SNAPSHOT_REPRESENTATION_METADATA) {
    const difference = snapshotRepresentationDifference(prefix, baseline, candidate, key);
    if (difference !== null) out.push(difference);
  }
}

export function diffDocuments(
  prefix: string,
  baseline: MoleculeDocument,
  candidate: MoleculeDocument,
  domain: ExchangeDifferenceDomain,
  out: ExchangeRawDifference[],
): void {
  diffValues(prefix, documentForDiff(baseline), documentForDiff(candidate), domain, out);
}

function stateScalars(state: HistoryState): Record<string, unknown> {
  const base: Record<string, unknown> = {
    kind: state.kind,
    stateId: state.stateId,
    sourceId: state.sourceId,
    documentId: state.documentId,
  };
  if (state.kind === "snapshot") {
    base.availability = state.availability;
    if (state.availability === "unavailable") base.reason = state.reason;
    return base;
  }
  return {
    ...base,
    baseStateId: state.baseStateId,
    baseRevision: state.baseRevision,
    operation: state.operation,
  };
}

function diffState(
  prefix: string,
  baseline: HistoryState,
  candidate: HistoryState,
  out: ExchangeRawDifference[],
): void {
  diffValues(prefix, stateScalars(baseline), stateScalars(candidate), "historical", out);
  if (
    baseline.kind === "snapshot" &&
    baseline.availability === "available" &&
    candidate.kind === "snapshot" &&
    candidate.availability === "available"
  ) {
    diffSnapshotDocuments(`${prefix}.document`, baseline.document, candidate.document, out);
  }
}

function normalizeEvent(event: HistoryEvent): Record<string, unknown> {
  const normalized = withoutKey(event, "revision");
  normalized["inputs"] = event.inputs.map((input) => withoutKey(input, "revision"));
  return normalized;
}

function diffEvent(
  prefix: string,
  baseline: HistoryEvent,
  candidate: HistoryEvent,
  out: ExchangeRawDifference[],
): void {
  diffValues(prefix, normalizeEvent(baseline), normalizeEvent(candidate), "historical", out);
}

function diffByIdMap<T extends { readonly id?: string; readonly stateId?: string }>(
  prefix: string,
  keyName: string,
  baselineItems: readonly T[],
  candidateItems: readonly T[],
  getKey: (item: T) => string,
  diffItem: (prefix: string, baseline: T, candidate: T, out: ExchangeRawDifference[]) => void,
  out: ExchangeRawDifference[],
): void {
  const left = new Map(baselineItems.map((item) => [getKey(item), item]));
  const right = new Map(candidateItems.map((item) => [getKey(item), item]));
  const keys = Array.from(new Set([...left.keys(), ...right.keys()])).sort();
  for (const key of keys) {
    const path = `${prefix}[${keyName}:${key}]`;
    const leftItem = left.get(key);
    const rightItem = right.get(key);
    if (leftItem === undefined) {
      out.push({
        domain: "historical",
        path,
        kind: "added",
        baseline: null,
        candidate: summarizeValue(rightItem),
      });
    } else if (rightItem === undefined) {
      out.push({
        domain: "historical",
        path,
        kind: "removed",
        baseline: summarizeValue(leftItem),
        candidate: null,
      });
    } else {
      diffItem(path, leftItem, rightItem, out);
    }
  }
}

export function diffHistories(
  prefix: string,
  baseline: HistoryGraph,
  candidate: HistoryGraph,
  out: ExchangeRawDifference[],
): void {
  diffValues(
    prefix,
    {
      currentBranchId: baseline.currentBranchId,
      currentEventId: baseline.currentEventId,
      currentStateId: baseline.currentStateId,
    },
    {
      currentBranchId: candidate.currentBranchId,
      currentEventId: candidate.currentEventId,
      currentStateId: candidate.currentStateId,
    },
    "historical",
    out,
  );
  diffByIdMap(
    `${prefix}.events`,
    "id",
    baseline.events,
    candidate.events,
    (event) => event.id,
    diffEvent,
    out,
  );
  diffByIdMap(
    `${prefix}.states`,
    "id",
    baseline.states,
    candidate.states,
    (state) => state.stateId,
    diffState,
    out,
  );
  diffByIdMap(
    `${prefix}.branches`,
    "id",
    baseline.branches,
    candidate.branches,
    (branch) => branch.id,
    (path, left, right, differences) => diffValues(path, left, right, "historical", differences),
    out,
  );
}

function groupRecordsByType(
  inventory: NativeRecordInventory,
): ReadonlyMap<number, readonly NativeRecordEntry[]> {
  const groups = new Map<number, NativeRecordEntry[]>();
  for (const record of inventory.records) {
    const list = groups.get(record.type);
    if (list === undefined) groups.set(record.type, [record]);
    else list.push(record);
  }
  return groups;
}

export interface NativeInventoryPolicy {
  readonly mode: "exact" | "extension" | "semantic";
  readonly mutableTypes?: readonly number[];
  readonly allowedAddedTypes?: readonly number[];
  readonly allowedRemovedTypes?: readonly number[];
}

const EXTENSION_MUTABLE_TYPES = [0x00, 0x07] as const;
const EXTENSION_ADDED_TYPES = [0x0b] as const;

function exactNativeDiffs(
  baseline: NativeRecordInventory,
  candidate: NativeRecordInventory,
  out: ExchangeRawDifference[],
): void {
  const length = Math.max(baseline.records.length, candidate.records.length);
  for (let index = 0; index < length; index += 1) {
    const left = baseline.records[index];
    const right = candidate.records[index];
    const path = `native.records[index:${String(index)}]`;
    if (left === undefined) {
      out.push({
        domain: "native",
        path,
        kind: "added",
        baseline: null,
        candidate: summarizeValue(right),
      });
      continue;
    }
    if (right === undefined) {
      out.push({
        domain: "native",
        path,
        kind: "removed",
        baseline: summarizeValue(left),
        candidate: null,
      });
      continue;
    }
    if (left.type !== right.type) {
      out.push({
        domain: "native",
        path,
        kind: "changed",
        baseline: left.typeHex,
        candidate: right.typeHex,
      });
      continue;
    }
    if (left.payloadSha256 !== right.payloadSha256) {
      out.push({
        domain: "native",
        path: `${path}.payload`,
        kind: "changed",
        baseline: left.payloadSha256,
        candidate: right.payloadSha256,
      });
    }
  }
}

function nativeTypeAllowed(
  allowed: readonly number[] | undefined,
  type: number,
  semanticAll: boolean,
): boolean {
  if (semanticAll) return true;
  return (allowed ?? []).includes(type);
}

function nativeAddedDiff(
  mode: "extension" | "semantic",
  type: number,
  occurrence: number,
  out: ExchangeRawDifference[],
): void {
  const hex = typeHex(type);
  const path = `native.records[type:${hex}][${String(occurrence)}]`;
  if (mode === "extension") {
    out.push({
      domain: "native",
      path,
      kind: "added",
      baseline: null,
      candidate: summarizeValue(occurrence),
      preclassified: "INTENDED",
      differenceKind: "intended-extension",
      description: "Supported extension added a history-node native record",
      evidence: "extension native-record policy",
    });
    return;
  }
  out.push({
    domain: "native",
    path,
    kind: "added",
    baseline: null,
    candidate: summarizeValue(occurrence),
    preclassified: "NORMALIZED",
    differenceKind: "known-equivalent-representation",
    description: `Semantic representation added native record type ${hex}`,
    evidence: "semantic native-inventory policy",
  });
}

function nativePayloadDiff(
  mode: "extension" | "semantic",
  path: string,
  left: NativeRecordEntry,
  right: NativeRecordEntry,
  out: ExchangeRawDifference[],
): void {
  if (mode === "extension") {
    out.push({
      domain: "native",
      path,
      kind: "changed",
      baseline: left.payloadSha256,
      candidate: right.payloadSha256,
      preclassified: "INTENDED",
      differenceKind: "intended-extension",
      description: "Supported extension regenerated a mutable native record",
      evidence: "extension native-record policy",
    });
    return;
  }
  out.push({
    domain: "native",
    path,
    kind: "changed",
    baseline: left.payloadSha256,
    candidate: right.payloadSha256,
    preclassified: "NORMALIZED",
    differenceKind: "known-equivalent-representation",
    description: `Native record type ${left.typeHex} was rewritten by a semantic transition`,
    evidence: "semantic native-inventory policy",
  });
}

function pushNativeAddedDiffs(
  mode: "extension" | "semantic",
  type: number,
  rightItems: readonly NativeRecordEntry[],
  allowedAdded: readonly number[] | undefined,
  paired: number,
  out: ExchangeRawDifference[],
): void {
  const hex = typeHex(type);
  const semanticAll = mode === "semantic";
  for (let occurrence = paired; occurrence < rightItems.length; occurrence += 1) {
    if (nativeTypeAllowed(allowedAdded, type, semanticAll)) {
      nativeAddedDiff(mode, type, occurrence, out);
      continue;
    }
    out.push({
      domain: "native",
      path: `native.records[type:${hex}][${String(occurrence)}]`,
      kind: "added",
      baseline: null,
      candidate: summarizeValue(rightItems[occurrence]),
      preclassified: "UNEXPECTED",
    });
  }
}

function pushNativeRemovedDiffs(
  type: number,
  leftItems: readonly NativeRecordEntry[],
  allowedRemoved: readonly number[],
  paired: number,
  out: ExchangeRawDifference[],
): void {
  if (allowedRemoved.includes(type)) return;
  const hex = typeHex(type);
  for (let occurrence = paired; occurrence < leftItems.length; occurrence += 1) {
    out.push({
      domain: "native",
      path: `native.records[type:${hex}][${String(occurrence)}]`,
      kind: "removed",
      baseline: summarizeValue(leftItems[occurrence]),
      candidate: null,
      loss: `Native record type ${hex} occurrence ${String(occurrence)} was removed`,
    });
  }
}

function pushNativePayloadDiffs(
  mode: "extension" | "semantic",
  type: number,
  leftItems: readonly NativeRecordEntry[],
  rightItems: readonly NativeRecordEntry[],
  mutableTypes: readonly number[],
  paired: number,
  out: ExchangeRawDifference[],
): void {
  const hex = typeHex(type);
  for (let occurrence = 0; occurrence < paired; occurrence += 1) {
    const left = leftItems[occurrence];
    const right = rightItems[occurrence];
    if (left === undefined || right === undefined) continue;
    if (left.payloadSha256 === right.payloadSha256) continue;
    const path = `native.records[type:${hex}][${String(occurrence)}].payload`;
    if (mutableTypes.includes(type)) {
      nativePayloadDiff(mode, path, left, right, out);
      continue;
    }
    out.push({
      domain: "native",
      path,
      kind: "changed",
      baseline: left.payloadSha256,
      candidate: right.payloadSha256,
      preclassified: "UNEXPECTED",
    });
  }
}

function groupedNativeDiffsForType(
  mode: "extension" | "semantic",
  type: number,
  leftItems: readonly NativeRecordEntry[],
  rightItems: readonly NativeRecordEntry[],
  policy: NativeInventoryPolicy,
  out: ExchangeRawDifference[],
): void {
  const mutableTypes = policy.mutableTypes ?? (mode === "extension" ? EXTENSION_MUTABLE_TYPES : []);
  const allowedAdded =
    policy.allowedAddedTypes ?? (mode === "extension" ? EXTENSION_ADDED_TYPES : undefined);
  const allowedRemoved = policy.allowedRemovedTypes ?? [];
  const paired = Math.min(leftItems.length, rightItems.length);
  pushNativeAddedDiffs(mode, type, rightItems, allowedAdded, paired, out);
  pushNativeRemovedDiffs(type, leftItems, allowedRemoved, paired, out);
  pushNativePayloadDiffs(mode, type, leftItems, rightItems, mutableTypes, paired, out);
}

function groupedNativeDiffs(
  baseline: NativeRecordInventory,
  candidate: NativeRecordInventory,
  policy: NativeInventoryPolicy,
  out: ExchangeRawDifference[],
): void {
  const mode = policy.mode === "extension" ? "extension" : "semantic";
  const leftGroups = groupRecordsByType(baseline);
  const rightGroups = groupRecordsByType(candidate);
  const types = Array.from(new Set([...leftGroups.keys(), ...rightGroups.keys()])).sort(
    (a, b) => a - b,
  );
  for (const type of types) {
    groupedNativeDiffsForType(
      mode,
      type,
      leftGroups.get(type) ?? [],
      rightGroups.get(type) ?? [],
      policy,
      out,
    );
  }
}

export function diffNativeInventories(
  baseline: NativeRecordInventory,
  candidate: NativeRecordInventory,
  policy: NativeInventoryPolicy,
  out: ExchangeRawDifference[],
): void {
  if (policy.mode === "exact") {
    exactNativeDiffs(baseline, candidate, out);
    return;
  }
  groupedNativeDiffs(baseline, candidate, policy, out);
}

function isNormalizationKind(kind: ExchangeDifferenceKind): boolean {
  return kind !== "intended-extension" && kind !== "intended-current-change";
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function pathMatchesPattern(pattern: string, path: string): boolean {
  if (pattern === path) return true;
  if (!pattern.includes("*")) return false;
  return new RegExp(`^${pattern.split("*").map(escapeRegex).join(".*")}$`, "u").test(path);
}

function matchingAllowance(
  path: string,
  allowances: readonly ExchangeDifferenceAllowance[],
): ExchangeDifferenceAllowance | null {
  return (
    allowances.find((allowance) =>
      allowance.paths.some((pattern) => pathMatchesPattern(pattern, path)),
    ) ?? null
  );
}

function isAvailabilityLoss(raw: ExchangeRawDifference): boolean {
  return (
    raw.domain === "historical" &&
    raw.path.endsWith(".availability") &&
    raw.kind === "changed" &&
    raw.baseline === "available"
  );
}

function lossDescription(raw: ExchangeRawDifference): string {
  if (raw.loss !== undefined) return raw.loss;
  if (isAvailabilityLoss(raw)) return "Historical snapshot availability was lost";
  return `Required record was removed at ${raw.path}`;
}

export class ComparisonAccumulator {
  readonly differences: ExchangeDifference[] = [];
  readonly discrepancies: ExchangeDifference[] = [];
  readonly normalizations: ExchangeAcceptedDifference[] = [];
  readonly acceptedChanges: ExchangeAcceptedDifference[] = [];
  readonly informationLoss: ExchangeInformationLoss[] = [];

  private pushAccepted(
    raw: ExchangeRawDifference,
    acceptance: ExchangeAcceptedDifference,
    classification: "NORMALIZED" | "INTENDED",
  ): ExchangeDifference {
    const difference: ExchangeDifference = {
      domain: raw.domain,
      path: raw.path,
      kind: raw.kind,
      baseline: raw.baseline,
      candidate: raw.candidate,
      classification,
      reason: acceptance.description,
    };
    this.differences.push(difference);
    if (classification === "NORMALIZED") this.normalizations.push(acceptance);
    else this.acceptedChanges.push(acceptance);
    return difference;
  }

  private rejectRaw(raw: ExchangeRawDifference): ExchangeDifference {
    const difference: ExchangeDifference = {
      domain: raw.domain,
      path: raw.path,
      kind: raw.kind,
      baseline: raw.baseline,
      candidate: raw.candidate,
      classification: "UNEXPECTED",
      reason: raw.description ?? "Unexpected difference without an explicit allowance",
    };
    this.differences.push(difference);
    this.discrepancies.push(difference);
    return difference;
  }

  private acceptWithAllowance(
    raw: ExchangeRawDifference,
    allowance: ExchangeDifferenceAllowance,
  ): ExchangeDifference {
    const classification = isNormalizationKind(allowance.kind) ? "NORMALIZED" : "INTENDED";
    return this.pushAccepted(
      raw,
      {
        path: raw.path,
        kind: allowance.kind,
        description: allowance.description,
        evidence: allowance.evidence,
        baseline: raw.baseline,
        candidate: raw.candidate,
      },
      classification,
    );
  }

  private acceptPreclassified(raw: ExchangeRawDifference): ExchangeDifference {
    const classification = raw.preclassified === "NORMALIZED" ? "NORMALIZED" : "INTENDED";
    return this.pushAccepted(
      raw,
      {
        path: raw.path,
        kind: raw.differenceKind ?? "known-equivalent-representation",
        description: raw.description ?? "Accepted representation difference",
        evidence: raw.evidence ?? "native inventory policy",
        baseline: raw.baseline,
        candidate: raw.candidate,
      },
      classification,
    );
  }

  private pushLoss(raw: ExchangeRawDifference): ExchangeDifference {
    const description = lossDescription(raw);
    const difference: ExchangeDifference = {
      domain: raw.domain,
      path: raw.path,
      kind: raw.kind,
      baseline: raw.baseline,
      candidate: raw.candidate,
      classification: "LOSS",
      reason: description,
    };
    this.differences.push(difference);
    this.informationLoss.push({
      path: raw.path,
      description,
      origin: "new",
      detail: `baseline=${raw.baseline ?? "absent"}; candidate=${raw.candidate ?? "absent"}`,
    });
    return difference;
  }

  addRaw(
    raw: ExchangeRawDifference,
    allowances: readonly ExchangeDifferenceAllowance[],
  ): ExchangeDifference {
    if (raw.kind === "removed" || isAvailabilityLoss(raw)) return this.pushLoss(raw);
    const allowance = matchingAllowance(raw.path, allowances);
    if (allowance !== null) return this.acceptWithAllowance(raw, allowance);
    if (raw.preclassified === "NORMALIZED" || raw.preclassified === "INTENDED") {
      return this.acceptPreclassified(raw);
    }
    return this.rejectRaw(raw);
  }

  addAll(
    raw: readonly ExchangeRawDifference[],
    allowances: readonly ExchangeDifferenceAllowance[],
  ): void {
    for (const entry of raw) this.addRaw(entry, allowances);
  }

  addPriorLoss(raw: ExchangeRawDifference): void {
    const description = lossDescription(raw);
    const difference: ExchangeDifference = {
      domain: raw.domain,
      path: raw.path,
      kind: raw.kind,
      baseline: raw.baseline,
      candidate: raw.candidate,
      classification: "LOSS",
      reason: `Prior loss carried from an earlier stage: ${description}`,
    };
    this.differences.push(difference);
    this.informationLoss.push({
      path: raw.path,
      description,
      origin: "prior",
      detail: `baseline=${raw.baseline ?? "absent"}; candidate=${raw.candidate ?? "absent"}`,
    });
  }

  addInformationLoss(entry: ExchangeInformationLoss): void {
    this.informationLoss.push(entry);
  }

  summary(domain: ExchangeDifferenceDomain | "current-or-native"): ExchangeComparisonSummary {
    const matches = (entry: ExchangeDifference): boolean =>
      domain === "current-or-native"
        ? entry.domain === "current" || entry.domain === "native"
        : entry.domain === domain;
    const entries = this.differences.filter(matches);
    const unresolvedCount = entries.filter((entry) => entry.classification === "UNEXPECTED").length;
    const normalizedCount = entries.filter((entry) => entry.classification === "NORMALIZED").length;
    const intendedCount = entries.filter((entry) => entry.classification === "INTENDED").length;
    const lossCount = entries.filter((entry) => entry.classification === "LOSS").length;
    let status: ExchangeComparisonStatus = "EXACT";
    if (unresolvedCount > 0 || lossCount > 0) status = "DIFFERENT";
    else if (normalizedCount > 0) status = "NORMALIZED";
    else if (intendedCount > 0) status = "INTENDED";
    return {
      status,
      differenceCount: entries.length,
      unresolvedCount,
      normalizedCount,
      intendedCount,
      lossCount,
    };
  }
}

export function isWarningExpected(
  diagnostic: Diagnostic,
  expected: readonly ExchangeExpectedWarning[],
): boolean {
  return expected.some((spec) => {
    const hasMatcher =
      spec.code !== undefined || spec.path !== undefined || spec.message !== undefined;
    if (!hasMatcher) return false;
    if (spec.code !== undefined && diagnostic.code !== spec.code) return false;
    if (spec.path !== undefined && diagnostic.path !== spec.path) return false;
    if (spec.message !== undefined && diagnostic.message !== spec.message) return false;
    return true;
  });
}

export function collectWarnings(
  artifact: string,
  warnings: readonly Diagnostic[],
  expected: readonly ExchangeExpectedWarning[],
  summary: { expected: ExchangeWarningRecord[]; unexpected: ExchangeWarningRecord[] },
): void {
  for (const diagnostic of warnings) {
    const record = { artifact, diagnostic };
    if (isWarningExpected(diagnostic, expected)) summary.expected.push(record);
    else summary.unexpected.push(record);
  }
}

function stripDocumentRevision(document: MoleculeDocument): Record<string, unknown> {
  return withoutKey(document, "revision");
}

export function documentContentEqual(left: MoleculeDocument, right: MoleculeDocument): boolean {
  return stableJson(stripDocumentRevision(left)) === stableJson(stripDocumentRevision(right));
}

export function historyContentEqual(left: HistoryGraph, right: HistoryGraph): boolean {
  const raw: ExchangeRawDifference[] = [];
  diffHistories("content", left, right, raw);
  return raw.length === 0;
}

type HistoryEventMap = ReadonlyMap<string, HistoryEvent>;
type HistoryStateMap = ReadonlyMap<string, HistoryState>;
type HistoryBranchMap = ReadonlyMap<string, HistoryGraph["branches"][number]>;

function parentLinkIssue(
  event: HistoryEvent,
  parentId: string,
  events: HistoryEventMap,
): string | null {
  const parent = events.get(parentId);
  if (parent === undefined) return `event ${event.id} references missing parent ${parentId}`;
  if (!parent.children.includes(event.id))
    return `parent ${parentId} does not list child ${event.id}`;
  return null;
}

function childLinkIssue(
  event: HistoryEvent,
  childId: string,
  events: HistoryEventMap,
): string | null {
  const child = events.get(childId);
  if (child === undefined) return `event ${event.id} references missing child ${childId}`;
  if (!child.parents.includes(event.id)) return `child ${childId} does not list parent ${event.id}`;
  return null;
}

function eventReferenceIssues(
  event: HistoryEvent,
  states: HistoryStateMap,
  branches: HistoryBranchMap,
): readonly string[] {
  const issues: string[] = [];
  for (const input of event.inputs) {
    if (!states.has(input.stateId))
      issues.push(`event ${event.id} input references missing state ${input.stateId}`);
  }
  for (const stateId of event.outputStateIds) {
    if (!states.has(stateId))
      issues.push(`event ${event.id} output references missing state ${stateId}`);
  }
  if (!branches.has(event.branchId))
    issues.push(`event ${event.id} references missing branch ${event.branchId}`);
  return issues;
}

function eventLinkIssues(
  event: HistoryEvent,
  events: HistoryEventMap,
  states: HistoryStateMap,
  branches: HistoryBranchMap,
): readonly string[] {
  const issues: string[] = [];
  for (const parentId of event.parents) {
    const issue = parentLinkIssue(event, parentId, events);
    if (issue !== null) issues.push(issue);
  }
  for (const childId of event.children) {
    const issue = childLinkIssue(event, childId, events);
    if (issue !== null) issues.push(issue);
  }
  issues.push(...eventReferenceIssues(event, states, branches));
  return issues;
}

function topLevelLinkIssues(
  history: HistoryGraph,
  events: HistoryEventMap,
  states: HistoryStateMap,
  branches: HistoryBranchMap,
): readonly string[] {
  const issues: string[] = [];
  if (!events.has(history.currentEventId))
    issues.push(`current event ${history.currentEventId} is missing`);
  if (!states.has(history.currentStateId))
    issues.push(`current state ${history.currentStateId} is missing`);
  if (!branches.has(history.currentBranchId))
    issues.push(`current branch ${history.currentBranchId} is missing`);
  for (const branch of history.branches) {
    if (!events.has(branch.headEventId))
      issues.push(`branch ${branch.id} head event ${branch.headEventId} is missing`);
  }
  const currentEvent = events.get(history.currentEventId);
  if (currentEvent !== undefined && !currentEvent.outputStateIds.includes(history.currentStateId)) {
    issues.push("current event does not output the current state");
  }
  return issues;
}

function stateDocumentIdIssues(history: HistoryGraph): readonly string[] {
  const issues: string[] = [];
  for (const state of history.states) {
    if (state.documentId !== history.documentId) {
      issues.push(`state ${state.stateId} documentId disagrees with History documentId`);
    }
    const documentId =
      state.kind === "snapshot" && state.availability === "available"
        ? state.document.documentId
        : history.documentId;
    if (documentId !== history.documentId) {
      issues.push(`state ${state.stateId} snapshot documentId disagrees with History documentId`);
    }
  }
  return issues;
}

export function historyLinkIssues(history: HistoryGraph): readonly string[] {
  const events = new Map(history.events.map((event) => [event.id, event]));
  const states = new Map(history.states.map((state) => [state.stateId, state]));
  const branches = new Map(history.branches.map((branch) => [branch.id, branch]));
  const issues = [...topLevelLinkIssues(history, events, states, branches)];
  for (const event of history.events) {
    issues.push(...eventLinkIssues(event, events, states, branches));
  }
  issues.push(...stateDocumentIdIssues(history));
  return issues;
}

export function currentSnapshotAssociationIssue(
  observation: ExchangeArtifactObservation,
): string | null {
  if (observation.document === null || observation.history === null) return null;
  const state = observation.history.states.find(
    (entry) => entry.stateId === observation.history?.currentStateId,
  );
  if (state === undefined) return "current History state is missing";
  if (state.kind !== "snapshot" || state.availability !== "available") {
    return "current History state is not an available snapshot";
  }
  if (stableJson(state.document) !== stableJson(observation.document)) {
    return "current History snapshot document does not equal the active document";
  }
  return null;
}

function originLossRaws(
  origin: ExchangeArtifactObservation,
  target: ExchangeArtifactObservation,
): ExchangeRawDifference[] {
  const raw: ExchangeRawDifference[] = [];
  if (origin.document !== null && target.document !== null) {
    diffDocuments("current.document", origin.document, target.document, "current", raw);
  }
  if (origin.history !== null && target.history !== null) {
    diffHistories("history", origin.history, target.history, raw);
  } else if (origin.history !== null && target.history === null) {
    raw.push({
      domain: "historical",
      path: "history",
      kind: "removed",
      baseline: origin.historyFingerprint,
      candidate: null,
      loss: "Native History graph was removed",
    });
  }
  if (origin.inventory !== null && target.inventory !== null) {
    diffNativeInventories(origin.inventory, target.inventory, { mode: "exact" }, raw);
  }
  return raw
    .filter((entry) => entry.kind === "removed" || isAvailabilityLoss(entry))
    .map((entry) => ({ ...entry }));
}

export function lostPathKey(entry: { readonly domain: string; readonly path: string }): string {
  return `${entry.domain}|${entry.path}`;
}

export function recordCumulativeLosses(
  origin: ExchangeArtifactObservation,
  source: ExchangeArtifactObservation,
  output: ExchangeArtifactObservation,
  accumulator: ComparisonAccumulator,
): void {
  const directKeys = new Set(accumulator.informationLoss.map((entry) => entry.path));
  const prior = new Set(
    originLossRaws(origin, source).map((entry) => `${entry.domain}|${entry.path}`),
  );
  const cumulative = originLossRaws(origin, output);
  for (const raw of cumulative) {
    const key = `${raw.domain}|${raw.path}`;
    if (directKeys.has(raw.path)) continue;
    if (prior.has(key)) {
      accumulator.addPriorLoss(raw);
      directKeys.add(raw.path);
    } else {
      accumulator.addRaw(raw, []);
    }
  }
}

export function unverifiedFieldsForContext(
  context: ExchangeEvidenceContext,
  extra: readonly string[],
): readonly string[] {
  const fields = new Set(extra);
  if (!isOfficialReferenceVerified(context)) fields.add("official-reference-build");
  fields.add("family-wide-acceptance");
  fields.add("production-acceptance");
  return Array.from(fields).sort();
}
