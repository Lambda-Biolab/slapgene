/**
 * Production-owned experimental native preservation candidate builders.
 *
 * The builders return explicit candidate bytes and structured readback evidence
 * for two narrow preservation profiles:
 *
 * - PRESERVE-0: an exact copy of unchanged source bytes, returned only after
 *   context freshness, imported/current pair equality, candidate reparse and
 *   native History readback all succeed.
 * - PRESERVE-1: a history-neutral Description/Notes metadata update only. The
 *   0x06 Notes payload is regenerated with the existing SnapGene writer from a
 *   temporary document stripped of raw History packets and source context, then
 *   replaces exactly that packet in the original source bytes. Every other
 *   record stays byte-for-byte unchanged in its original order.
 *
 * The module never activates production writer dispatch and never claims
 * independent reference-application acceptance from internal readback.
 */
import { createHash } from "node:crypto";

import {
  documentPropertiesFromMetadata,
  parseHistoryGraph,
  parseMoleculeDocument,
  stableJson,
  withoutActiveDocumentMetadata,
  withoutNativePreservationContext,
  type Diagnostic,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
} from "@slapgene/core";

import { base64ToBytes } from "./base64.js";
import { diagnostic, fail, succeed, type CodecResult } from "./diagnostics.js";
import { NATIVE_HISTORY_WRITER_DISPATCH } from "./history-snapgene-dispatch.js";
import { decodeSnapgeneNativeDocumentHistory } from "./history-snapgene-reader.js";
import { FORMAT_LIMITS } from "./limits.js";
import { parseSnapGeneDna, writeSnapGeneDna } from "./snapgene.js";
import { propertiesFingerprint } from "./snapgene-notes.js";

const COOKIE_PACKET = 0x09;
const NOTES_PACKET = 0x06;
const TREE_PACKET = 0x07;
const NODE_PACKET = 0x0b;
const TARGET_DESCRIPTION_PATH = "$.metadata.properties.description";
const PRESERVE_0_PROFILE = "snapgene-native-preservation-unchanged-v1";
const PRESERVE_1_PROFILE = "snapgene-native-preservation-description-notes-v1";
const MAX_CHANGED_PATHS = 64;

const REASON_CODES = Object.freeze({
  sourceMissing: "native.source.missing",
  sourceStale: "native.source.stale",
  importedMismatch: "native.source.imported-mismatch",
  retainedMetadataMismatch: "native.source.retained-metadata-mismatch",
});

const CANDIDATE_CODES = Object.freeze({
  contextNotFresh: "native.preservation.candidate.context-not-fresh",
  pairMismatch: "native.preservation.candidate.pair-mismatch",
  unsupportedHistory: "native.preservation.candidate.unsupported-history",
  notesCount: "native.preservation.candidate.notes-count",
  unsupportedChange: "native.preservation.candidate.unsupported-change",
  unsupportedDependency: "native.preservation.candidate.unsupported-dependency",
  writeFailed: "native.preservation.candidate.write-failed",
  writeWarning: "native.preservation.candidate.write-warning",
  notesGeneration: "native.preservation.candidate.notes-generation",
  verification: "native.preservation.candidate.verification-failed",
  malformedContainer: "native.preservation.candidate.malformed-container",
  tooLarge: "native.preservation.candidate.too-large",
});

interface NativePreservationContextInput {
  readonly source: {
    readonly contentDigest: {
      readonly algorithm: string;
      readonly value: string;
    };
    readonly byteLength: number;
    readonly encoding: {
      readonly packetCount: number;
    };
  };
  readonly imported: {
    readonly documentFingerprint: string;
    readonly historyFingerprint: string | null;
  };
  readonly packetInventory: readonly {
    readonly type: number;
    readonly payloadRef: {
      readonly kind: "retained-metadata-block" | "source-slice";
      readonly blockIndex: number | null;
      readonly byteLength: number;
      readonly sha256: string;
    };
  }[];
  readonly nativeHistory: {
    readonly status: "absent" | "valid" | "legacy-opaque" | "unsupported" | "malformed";
    readonly duplicateNodePacketIds: readonly string[];
  };
}

interface NativeDocumentHistoryPairInput {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
}

export interface Preserve0CandidateInput {
  readonly context: NativePreservationContextInput;
  readonly sourceBytes: Uint8Array | null;
  readonly imported: NativeDocumentHistoryPairInput;
  readonly current?: NativeDocumentHistoryPairInput;
}

export interface Preserve1NotesCandidateInput {
  readonly context: NativePreservationContextInput;
  readonly sourceBytes: Uint8Array | null;
  readonly imported: NativeDocumentHistoryPairInput;
  readonly current: NativeDocumentHistoryPairInput;
}

interface ParsedPacket {
  readonly type: number;
  readonly payload: Uint8Array;
  readonly offset: number;
  readonly payloadOffset: number;
  readonly headerLength: number;
  readonly endOffset: number;
}

interface PacketInventoryRecord {
  readonly ordinal: number;
  readonly type: number;
  readonly typeHex: string;
  readonly offset: number;
  readonly payloadOffset: number;
  readonly payloadLength: number;
  readonly endOffset: number;
  readonly payloadSha256: string;
}

interface ChangedPacketRecord {
  readonly ordinal: number;
  readonly typeHex: string;
  readonly sourcePayloadLength: number;
  readonly sourcePayloadSha256: string;
  readonly candidatePayloadLength: number;
  readonly candidatePayloadSha256: string;
}

interface PacketInventoryComparison {
  readonly sourceCount: number;
  readonly candidateCount: number;
  readonly orderMatches: boolean;
  readonly allPayloadsEqual: boolean;
  readonly sourceRecords: readonly PacketInventoryRecord[];
  readonly candidateRecords: readonly PacketInventoryRecord[];
  readonly changedRecords: readonly ChangedPacketRecord[];
}

interface ContextFreshness {
  readonly status:
    | "fresh"
    | "source-missing"
    | "stale"
    | "imported-mismatch"
    | "retained-metadata-mismatch";
  readonly fresh: boolean;
  readonly reasonCodes: readonly string[];
  readonly observedSourceDigest: string | null;
}

interface HistoryComparisonEvidence {
  readonly sourcePresent: boolean;
  readonly candidatePresent: boolean;
  readonly sourceEventIds: readonly string[];
  readonly candidateEventIds: readonly string[];
  readonly sourceStateIds: readonly string[];
  readonly candidateStateIds: readonly string[];
  readonly sourceCurrentEventId: string | null;
  readonly sourceCurrentStateId: string | null;
  readonly candidateCurrentEventId: string | null;
  readonly candidateCurrentStateId: string | null;
  readonly idsEqual: boolean;
  readonly eventsEqual: boolean;
  readonly branchesEqual: boolean;
  readonly relationshipsEqual: boolean;
  readonly snapshotsPreserved: boolean;
  readonly activeCurrentMetadataOnlyAllowedChange: boolean;
}

interface RecoveryComparisonEvidence {
  readonly sourceAvailableAncestorStateIds: readonly string[];
  readonly candidateAvailableAncestorStateIds: readonly string[];
  readonly sourceUnavailableStateIds: readonly string[];
  readonly candidateUnavailableStateIds: readonly string[];
  readonly availableAncestorsEqual: boolean;
  readonly unavailableStatesEqual: boolean;
  readonly recoverableSnapshotsEqual: boolean;
}

interface FieldComparisonEvidence {
  readonly importedVsCurrent: {
    readonly changedPaths: readonly string[];
    readonly targetFieldPath: string;
    readonly nonTargetFieldsEqual: boolean;
    readonly description: {
      readonly source: string;
      readonly current: string;
      readonly changed: boolean;
    };
  };
  readonly candidateVsCurrent: {
    readonly changedPaths: readonly string[];
    readonly allowedDerivedPaths: readonly string[];
    readonly semanticFieldsEqual: boolean;
    readonly snapgeneNotesRetained: boolean;
    readonly description: {
      readonly current: string;
      readonly candidate: string;
      readonly matches: boolean;
    };
  };
  readonly candidateDescriptionMatches: boolean;
}

interface NativePreservationCandidateEvidence {
  readonly schemaVersion: 1;
  readonly level: "PRESERVE-0" | "PRESERVE-1";
  readonly profile: string;
  readonly source: {
    readonly bytesSha256: string;
    readonly byteLength: number;
    readonly documentFingerprint: string;
    readonly historyFingerprint: string | null;
  };
  readonly current: {
    readonly documentFingerprint: string;
    readonly historyFingerprint: string | null;
  };
  readonly candidate: {
    readonly bytesSha256: string;
    readonly byteLength: number;
  };
  readonly byteIdentity: boolean;
  readonly digest: {
    readonly algorithm: "sha256";
    readonly source: string;
    readonly candidate: string;
    readonly equal: boolean;
  };
  readonly contextFreshness: ContextFreshness;
  readonly packetInventory: PacketInventoryComparison;
  readonly historyComparison: HistoryComparisonEvidence;
  readonly recoveryComparison: RecoveryComparisonEvidence;
  readonly fieldComparison: FieldComparisonEvidence;
  readonly notes?: {
    readonly ordinal: number;
    readonly sourcePayloadSha256: string;
    readonly candidatePayloadSha256: string;
    readonly regeneratedPayloadSha256: string;
    readonly onlyNotesRecordChanged: boolean;
  };
  readonly writeDiagnostics: readonly Diagnostic[];
  readonly internalReadback: "verified";
  readonly referenceAcceptance: {
    readonly accepted: false;
    readonly status: "internal-readback-only";
    readonly detail: string;
  };
}

export interface NativePreservationCandidateResult {
  readonly bytes: Uint8Array;
  readonly evidence: NativePreservationCandidateEvidence;
}

type AvailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "available" }
>;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256String(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableHash(value: unknown): string {
  return sha256String(stableJson(value));
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function packetTypeHex(type: number): string {
  return `0x${type.toString(16).padStart(2, "0")}`;
}

function normalizedStateForHash(state: HistoryState): unknown {
  return state.kind === "snapshot" && state.availability === "available"
    ? { ...state, document: withoutNativePreservationContext(state.document) }
    : state;
}

function normalizedHistory(history: HistoryGraph): HistoryGraph {
  return {
    ...history,
    states: history.states.map((state) =>
      state.kind === "snapshot" && state.availability === "available"
        ? { ...state, document: withoutNativePreservationContext(state.document) }
        : state,
    ),
  };
}

function normalizedHistoryJson(history: HistoryGraph | null): string {
  return history === null ? "null" : stableJson(normalizedHistory(history));
}

function nativeDocumentFingerprint(document: MoleculeDocument): string {
  return stableHash(withoutNativePreservationContext(document));
}

function nativeHistoryFingerprint(history: HistoryGraph | null): string | null {
  return history === null
    ? null
    : stableHash({
        ...history,
        states: history.states.map(normalizedStateForHash),
      });
}

function parsePair(
  pair: NativeDocumentHistoryPairInput,
): CodecResult<NativeDocumentHistoryPairInput> {
  const document = parseMoleculeDocument(pair.document);
  if (!document.ok) return fail(document.diagnostics);
  if (pair.history === null) return succeed({ document: document.value, history: null });
  const history = parseHistoryGraph(pair.history);
  if (!history.ok) return fail(history.diagnostics);
  return succeed({ document: document.value, history: history.value });
}

function parsePackets(bytes: Uint8Array): CodecResult<readonly ParsedPacket[]> {
  if (bytes.length === 0) {
    return fail([diagnostic(CANDIDATE_CODES.malformedContainer, "$.bytes", "Source is empty")]);
  }
  if (bytes.length > FORMAT_LIMITS.maxFileBytes) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.tooLarge,
        "$.bytes",
        `Source is ${String(bytes.length)} bytes; the limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ]);
  }
  const packets: ParsedPacket[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 5 > bytes.length) {
      return fail([
        diagnostic(
          CANDIDATE_CODES.malformedContainer,
          `$.packets[${String(packets.length)}]`,
          `Truncated packet header at byte ${String(offset)}`,
        ),
      ]);
    }
    const type = bytes[offset] as number;
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset + 1, 4).getUint32(0, false);
    const payloadOffset = offset + 5;
    const endOffset = payloadOffset + length;
    if (endOffset > bytes.length) {
      return fail([
        diagnostic(
          CANDIDATE_CODES.malformedContainer,
          `$.packets[${String(packets.length)}]`,
          `Packet 0x${type.toString(16)} declares ${String(length)} bytes past the end`,
        ),
      ]);
    }
    if (packets.length >= FORMAT_LIMITS.maxBlocks) {
      return fail([
        diagnostic(
          CANDIDATE_CODES.tooLarge,
          "$.packets",
          `Packet count exceeds ${String(FORMAT_LIMITS.maxBlocks)}`,
        ),
      ]);
    }
    packets.push({
      type,
      payload: bytes.subarray(payloadOffset, endOffset),
      offset,
      payloadOffset,
      headerLength: 5,
      endOffset,
    });
    offset = endOffset;
  }
  if (packets[0]?.type !== COOKIE_PACKET) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.malformedContainer,
        "$.packets[0]",
        "SnapGene container must start with a 0x09 cookie packet",
      ),
    ]);
  }
  return succeed(packets);
}

function inventoryRecord(packet: ParsedPacket, ordinal: number): PacketInventoryRecord {
  return {
    ordinal,
    type: packet.type,
    typeHex: packetTypeHex(packet.type),
    offset: packet.offset,
    payloadOffset: packet.payloadOffset,
    payloadLength: packet.payload.length,
    endOffset: packet.endOffset,
    payloadSha256: sha256Bytes(packet.payload),
  };
}

function comparePackets(
  sourcePackets: readonly ParsedPacket[],
  candidatePackets: readonly ParsedPacket[],
): PacketInventoryComparison {
  const sourceRecords = sourcePackets.map(inventoryRecord);
  const candidateRecords = candidatePackets.map(inventoryRecord);
  const orderMatches =
    sourcePackets.length === candidatePackets.length &&
    sourcePackets.every((packet, index) => candidatePackets[index]?.type === packet.type);
  const changedRecords: ChangedPacketRecord[] = [];
  for (const [ordinal, source] of sourcePackets.entries()) {
    const candidate = candidatePackets[ordinal];
    if (candidate === undefined) continue;
    if (candidate.type === source.type && bytesEqual(candidate.payload, source.payload)) continue;
    changedRecords.push({
      ordinal,
      typeHex: packetTypeHex(source.type),
      sourcePayloadLength: source.payload.length,
      sourcePayloadSha256: sha256Bytes(source.payload),
      candidatePayloadLength: candidate.payload.length,
      candidatePayloadSha256: sha256Bytes(candidate.payload),
    });
  }
  return {
    sourceCount: sourcePackets.length,
    candidateCount: candidatePackets.length,
    orderMatches,
    allPayloadsEqual: orderMatches && changedRecords.length === 0,
    sourceRecords,
    candidateRecords,
    changedRecords,
  };
}

function retainedBlockEntries(document: MoleculeDocument): readonly Record<string, unknown>[] {
  const snapgene = asRecord(document.metadata["snapgene"]);
  const order = snapgene?.["blockOrder"];
  if (!Array.isArray(order)) return [];
  return order
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null);
}

function retainedMetadataReasons(
  context: NativePreservationContextInput,
  currentDocument: MoleculeDocument,
): readonly string[] {
  const retained = retainedBlockEntries(currentDocument);
  for (const packet of context.packetInventory) {
    if (packet.payloadRef.kind !== "retained-metadata-block") continue;
    const index = packet.payloadRef.blockIndex;
    const entry = index === null ? undefined : retained[index];
    if (entry === undefined || entry["type"] !== packet.type) {
      return [REASON_CODES.retainedMetadataMismatch];
    }
    const encoded = entry["payloadBase64"];
    if (typeof encoded !== "string") return [REASON_CODES.retainedMetadataMismatch];
    try {
      const decoded = base64ToBytes(encoded);
      if (
        decoded.length !== packet.payloadRef.byteLength ||
        sha256Bytes(decoded) !== packet.payloadRef.sha256
      ) {
        return [REASON_CODES.retainedMetadataMismatch];
      }
    } catch {
      return [REASON_CODES.retainedMetadataMismatch];
    }
  }
  return [];
}

function sourceFreshnessReasons(
  sourceBytes: Uint8Array | null,
  context: NativePreservationContextInput,
): { readonly observedSourceDigest: string | null; readonly reasons: readonly string[] } {
  if (sourceBytes === null) {
    return { observedSourceDigest: null, reasons: [REASON_CODES.sourceMissing] };
  }
  const digest = sha256Bytes(sourceBytes);
  const stale =
    context.source.contentDigest.algorithm !== "sha256" ||
    digest !== context.source.contentDigest.value ||
    sourceBytes.length !== context.source.byteLength;
  return { observedSourceDigest: digest, reasons: stale ? [REASON_CODES.sourceStale] : [] };
}

function importedFreshnessReasons(
  context: NativePreservationContextInput,
  imported: NativeDocumentHistoryPairInput,
): readonly string[] {
  const reasons: string[] = [];
  if (nativeDocumentFingerprint(imported.document) !== context.imported.documentFingerprint) {
    reasons.push(REASON_CODES.importedMismatch);
  }
  if (nativeHistoryFingerprint(imported.history) !== context.imported.historyFingerprint) {
    reasons.push(REASON_CODES.importedMismatch);
  }
  return reasons;
}

function freshnessStatus(
  sourceBytes: Uint8Array | null,
  reasons: readonly string[],
): ContextFreshness["status"] {
  if (sourceBytes === null) return "source-missing";
  if (reasons.includes(REASON_CODES.sourceStale)) return "stale";
  if (reasons.includes(REASON_CODES.importedMismatch)) return "imported-mismatch";
  if (reasons.includes(REASON_CODES.retainedMetadataMismatch)) {
    return "retained-metadata-mismatch";
  }
  return "fresh";
}

function evaluateFreshness(
  context: NativePreservationContextInput,
  sourceBytes: Uint8Array | null,
  imported: NativeDocumentHistoryPairInput,
  currentDocument: MoleculeDocument,
): ContextFreshness {
  const source = sourceFreshnessReasons(sourceBytes, context);
  const reasons = [
    ...source.reasons,
    ...importedFreshnessReasons(context, imported),
    ...retainedMetadataReasons(context, currentDocument),
  ];
  const unique = [...new Set(reasons)];
  const status = freshnessStatus(sourceBytes, unique);
  return {
    status,
    fresh: status === "fresh",
    reasonCodes: unique,
    observedSourceDigest: source.observedSourceDigest,
  };
}

function contextPacketIssue(
  context: NativePreservationContextInput,
  packets: readonly ParsedPacket[],
): string | null {
  if (context.source.encoding.packetCount !== packets.length) {
    return "Preservation context packet count does not match source bytes";
  }
  if (
    context.packetInventory.length !== packets.length ||
    context.packetInventory.some((packet, index) => packet.type !== packets[index]?.type)
  ) {
    return "Preservation context packet inventory does not match source bytes";
  }
  return null;
}

function branchNameFor(history: HistoryGraph | null): string | undefined {
  return history?.branches.length === 1 ? history.branches[0]?.name : undefined;
}

function decodeDocumentHistory(
  document: MoleculeDocument,
  referenceHistory: HistoryGraph | null,
): CodecResult<HistoryGraph | null> {
  const branchName = branchNameFor(referenceHistory);
  return decodeSnapgeneNativeDocumentHistory(
    document,
    branchName === undefined ? {} : { branchName },
  );
}

function collectedChangedPaths(
  prefix: string,
  left: unknown,
  right: unknown,
  changed: string[],
): void {
  if (changed.length >= MAX_CHANGED_PATHS || left === right) return;
  const leftRecord = asRecord(left);
  const rightRecord = asRecord(right);
  if (leftRecord !== null && rightRecord !== null) {
    collectObjectChangedPaths(prefix, leftRecord, rightRecord, changed);
    return;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    collectArrayChangedPaths(prefix, left, right, changed);
    return;
  }
  changed.push(prefix);
}

function collectObjectChangedPaths(
  prefix: string,
  left: Record<string, unknown>,
  right: Record<string, unknown>,
  changed: string[],
): void {
  const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
  for (const key of keys) {
    if (changed.length >= MAX_CHANGED_PATHS) return;
    collectedChangedPaths(`${prefix}.${key}`, left[key], right[key], changed);
  }
}

function collectArrayChangedPaths(
  prefix: string,
  left: readonly unknown[],
  right: readonly unknown[],
  changed: string[],
): void {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (changed.length >= MAX_CHANGED_PATHS) return;
    collectedChangedPaths(`${prefix}[${String(index)}]`, left[index], right[index], changed);
  }
}

function changedDocumentPaths(
  source: MoleculeDocument,
  candidate: MoleculeDocument,
): readonly string[] {
  const changed: string[] = [];
  collectedChangedPaths(
    "$",
    withoutNativePreservationContext(source),
    withoutNativePreservationContext(candidate),
    changed,
  );
  return changed;
}

function changedPathsWithin(changed: readonly string[], allowed: ReadonlySet<string>): boolean {
  return changed.every((path) => allowed.has(path));
}

function notesBlockIndex(document: MoleculeDocument): number {
  const order = asRecord(document.metadata["snapgene"])?.["blockOrder"];
  if (!Array.isArray(order)) return -1;
  return order.findIndex((entry) => asRecord(entry)?.["type"] === NOTES_PACKET);
}

function notesRecordOf(document: MoleculeDocument): Record<string, unknown> | null {
  return asRecord(asRecord(document.metadata["snapgene"])?.["notes"]);
}

function isAvailableSnapshot(state: HistoryState): state is AvailableSnapshotState {
  return state.kind === "snapshot" && state.availability === "available";
}

function stateWithoutDocument(state: HistoryState): unknown {
  if (state.kind !== "snapshot" || state.availability !== "available") {
    const { stateId: _stateId, ...rest } = state;
    void _stateId;
    return rest;
  }
  const { document: _document, ...rest } = state;
  void _document;
  return rest;
}

function stateMetadataMatches(left: HistoryState, right: HistoryState): boolean {
  return stableJson(stateWithoutDocument(left)) === stableJson(stateWithoutDocument(right));
}

function stateDocument(state: HistoryState): MoleculeDocument | null {
  return isAvailableSnapshot(state) ? withoutNativePreservationContext(state.document) : null;
}

function historyIds(history: HistoryGraph | null): readonly string[] {
  return history?.events.map((event) => event.id) ?? [];
}

function stateIds(history: HistoryGraph | null): readonly string[] {
  return history?.states.map((state) => state.stateId) ?? [];
}

function availableAncestorIds(history: HistoryGraph | null): readonly string[] {
  if (history === null) return [];
  return history.states
    .filter((state) => state.stateId !== history.currentStateId && isAvailableSnapshot(state))
    .map((state) => state.stateId);
}

function unavailableIds(history: HistoryGraph | null): readonly string[] {
  if (history === null) return [];
  return history.states
    .filter((state) => state.kind === "snapshot" && state.availability === "unavailable")
    .map((state) => state.stateId);
}

function sameStringLists(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function snapshotPairCheck(
  sourceState: HistoryState,
  candidateState: HistoryState,
  isCurrent: boolean,
  allowedActivePaths: ReadonlySet<string>,
): boolean {
  if (!stateMetadataMatches(sourceState, candidateState)) return false;
  const sourceDocument = stateDocument(sourceState);
  const candidateDocument = stateDocument(candidateState);
  if (sourceDocument === null || candidateDocument === null) {
    return sourceDocument === candidateDocument;
  }
  if (!isCurrent) return stableJson(sourceDocument) === stableJson(candidateDocument);
  const changed = changedDocumentPaths(sourceDocument, candidateDocument);
  return changedPathsWithin(changed, allowedActivePaths);
}

function candidateHistorySnapshotsMatch(
  sourceHistory: HistoryGraph | null,
  candidateHistory: HistoryGraph | null,
  allowedActivePaths: ReadonlySet<string>,
): { readonly snapshots: boolean; readonly activeAllowed: boolean } {
  if (sourceHistory === null || candidateHistory === null) {
    return { snapshots: sourceHistory === candidateHistory, activeAllowed: true };
  }
  if (!sameStringLists(stateIds(sourceHistory), stateIds(candidateHistory))) {
    return { snapshots: false, activeAllowed: false };
  }
  const candidateById = new Map(candidateHistory.states.map((state) => [state.stateId, state]));
  let snapshots = true;
  for (const sourceState of sourceHistory.states) {
    const candidateState = candidateById.get(sourceState.stateId);
    const matches =
      candidateState !== undefined &&
      snapshotPairCheck(
        sourceState,
        candidateState,
        sourceState.stateId === sourceHistory.currentStateId,
        allowedActivePaths,
      );
    if (!matches) snapshots = false;
  }
  return { snapshots, activeAllowed: snapshots };
}

function recoveryComparison(
  sourceHistory: HistoryGraph | null,
  candidateHistory: HistoryGraph | null,
): RecoveryComparisonEvidence {
  const sourceAvailable = availableAncestorIds(sourceHistory);
  const candidateAvailable = availableAncestorIds(candidateHistory);
  const sourceUnavailable = unavailableIds(sourceHistory);
  const candidateUnavailable = unavailableIds(candidateHistory);
  const availableAncestorsEqual = sameStringLists(sourceAvailable, candidateAvailable);
  const unavailableStatesEqual = sameStringLists(sourceUnavailable, candidateUnavailable);
  let recoverableSnapshotsEqual = availableAncestorsEqual && unavailableStatesEqual;
  if (sourceHistory !== null && candidateHistory !== null && recoverableSnapshotsEqual) {
    for (const stateId of [...sourceAvailable, ...sourceUnavailable]) {
      const sourceState = sourceHistory.states.find((state) => state.stateId === stateId);
      const candidateState = candidateHistory.states.find((state) => state.stateId === stateId);
      if (
        sourceState === undefined ||
        candidateState === undefined ||
        !stateMetadataMatches(sourceState, candidateState) ||
        stableJson(stateDocument(sourceState)) !== stableJson(stateDocument(candidateState))
      ) {
        recoverableSnapshotsEqual = false;
        break;
      }
    }
  }
  return {
    sourceAvailableAncestorStateIds: sourceAvailable,
    candidateAvailableAncestorStateIds: candidateAvailable,
    sourceUnavailableStateIds: sourceUnavailable,
    candidateUnavailableStateIds: candidateUnavailable,
    availableAncestorsEqual,
    unavailableStatesEqual,
    recoverableSnapshotsEqual,
  };
}

function historyIdentityEqual(
  sourceHistory: HistoryGraph | null,
  candidateHistory: HistoryGraph | null,
  sourceEventIds: readonly string[],
  candidateEventIds: readonly string[],
  sourceStateIds: readonly string[],
  candidateStateIds: readonly string[],
): boolean {
  return (
    sameStringLists(sourceEventIds, candidateEventIds) &&
    sameStringLists(sourceStateIds, candidateStateIds) &&
    sourceHistory?.currentEventId === candidateHistory?.currentEventId &&
    sourceHistory?.currentStateId === candidateHistory?.currentStateId
  );
}

function historyEventsEqual(
  sourceHistory: HistoryGraph | null,
  candidateHistory: HistoryGraph | null,
): boolean {
  if (sourceHistory === null || candidateHistory === null)
    return sourceHistory === candidateHistory;
  return stableJson(sourceHistory.events) === stableJson(candidateHistory.events);
}

function historyBranchesEqual(
  sourceHistory: HistoryGraph | null,
  candidateHistory: HistoryGraph | null,
): boolean {
  if (sourceHistory === null || candidateHistory === null)
    return sourceHistory === candidateHistory;
  return (
    sourceHistory.currentBranchId === candidateHistory.currentBranchId &&
    stableJson(sourceHistory.branches) === stableJson(candidateHistory.branches)
  );
}

function historySelectionId(
  history: HistoryGraph | null,
  field: "currentEventId" | "currentStateId",
): string | null {
  return history === null ? null : history[field];
}

function historyRelationshipsEqual(
  idsEqual: boolean,
  eventsEqual: boolean,
  branchesEqual: boolean,
): boolean {
  return idsEqual && eventsEqual && branchesEqual;
}

function historyComparison(
  sourceHistory: HistoryGraph | null,
  candidateHistory: HistoryGraph | null,
  allowedActivePaths: ReadonlySet<string>,
): HistoryComparisonEvidence {
  const sourceEventIds = historyIds(sourceHistory);
  const candidateEventIds = historyIds(candidateHistory);
  const sourceStateIds = stateIds(sourceHistory);
  const candidateStateIds = stateIds(candidateHistory);
  const idsEqual = historyIdentityEqual(
    sourceHistory,
    candidateHistory,
    sourceEventIds,
    candidateEventIds,
    sourceStateIds,
    candidateStateIds,
  );
  const eventsEqual = historyEventsEqual(sourceHistory, candidateHistory);
  const branchesEqual = historyBranchesEqual(sourceHistory, candidateHistory);
  const snapshotMatch = candidateHistorySnapshotsMatch(
    sourceHistory,
    candidateHistory,
    allowedActivePaths,
  );
  return {
    sourcePresent: sourceHistory !== null,
    candidatePresent: candidateHistory !== null,
    sourceEventIds,
    candidateEventIds,
    sourceStateIds,
    candidateStateIds,
    sourceCurrentEventId: historySelectionId(sourceHistory, "currentEventId"),
    sourceCurrentStateId: historySelectionId(sourceHistory, "currentStateId"),
    candidateCurrentEventId: historySelectionId(candidateHistory, "currentEventId"),
    candidateCurrentStateId: historySelectionId(candidateHistory, "currentStateId"),
    idsEqual,
    eventsEqual,
    branchesEqual,
    relationshipsEqual: historyRelationshipsEqual(idsEqual, eventsEqual, branchesEqual),
    snapshotsPreserved: snapshotMatch.snapshots,
    activeCurrentMetadataOnlyAllowedChange: snapshotMatch.activeAllowed,
  };
}

function currentStateDocument(history: HistoryGraph | null): MoleculeDocument | null {
  if (history === null) return null;
  const state = history.states.find((candidate) => candidate.stateId === history.currentStateId);
  if (state === undefined) return null;
  return stateDocument(state);
}

function historyAvailabilityIssue(
  imported: NativeDocumentHistoryPairInput,
  current: NativeDocumentHistoryPairInput,
  context: NativePreservationContextInput,
): string | null {
  if (context.nativeHistory.status !== "valid") return "unsupported-history";
  if (context.nativeHistory.duplicateNodePacketIds.length > 0) return "duplicate-native-id";
  if (imported.history === null || current.history === null) return "missing-history";
  if (imported.document.documentId !== current.document.documentId) return "document-id-changed";
  if (imported.history.documentId !== current.history.documentId) return "document-id-changed";
  return null;
}

function historyLegacyIssue(
  imported: NativeDocumentHistoryPairInput,
  current: NativeDocumentHistoryPairInput,
): string | null {
  const hasLegacy =
    imported.history?.events.some((event) => event.legacyBlocks.length > 0) === true ||
    current.history?.events.some((event) => event.legacyBlocks.length > 0) === true;
  return hasLegacy ? "legacy-blocks" : null;
}

function sourceHistoryDecodeIssue(imported: NativeDocumentHistoryPairInput): string | null {
  if (imported.history === null) return null;
  const decoded = decodeDocumentHistory(imported.document, imported.history);
  if (!decoded.ok || decoded.value === null) return "source-history-undecodable";
  if (normalizedHistoryJson(decoded.value) !== normalizedHistoryJson(imported.history)) {
    return "source-history-mismatch";
  }
  return null;
}

function historySanityIssue(
  imported: NativeDocumentHistoryPairInput,
  current: NativeDocumentHistoryPairInput,
  context: NativePreservationContextInput,
): string | null {
  return (
    historyAvailabilityIssue(imported, current, context) ??
    historyLegacyIssue(imported, current) ??
    sourceHistoryDecodeIssue(imported)
  );
}

function validateTargetChange(
  imported: NativeDocumentHistoryPairInput,
  current: NativeDocumentHistoryPairInput,
):
  | { readonly description: FieldComparisonEvidence["importedVsCurrent"] }
  | { readonly issue: string } {
  const sourceProperties = documentPropertiesFromMetadata(imported.document.metadata);
  const currentProperties = documentPropertiesFromMetadata(current.document.metadata);
  if (sourceProperties === null || currentProperties === null) {
    return { issue: "Document properties are missing or invalid" };
  }
  const changedPaths = changedDocumentPaths(imported.document, current.document);
  const description = {
    source: sourceProperties.description,
    current: currentProperties.description,
    changed: sourceProperties.description !== currentProperties.description,
  };
  if (
    changedPaths.length !== 1 ||
    changedPaths[0] !== TARGET_DESCRIPTION_PATH ||
    !description.changed
  ) {
    return {
      issue: `PRESERVE-1 supports only ${TARGET_DESCRIPTION_PATH}; observed changes: ${changedPaths.join(", ") || "none"}`,
    };
  }
  if (imported.document.revision !== current.document.revision) {
    return { issue: "PRESERVE-1 requires an unchanged document revision" };
  }
  return {
    description: {
      changedPaths,
      targetFieldPath: TARGET_DESCRIPTION_PATH,
      nonTargetFieldsEqual: true,
      description,
    },
  };
}

function currentHistorySnapshotIssue(
  imported: NativeDocumentHistoryPairInput,
  current: NativeDocumentHistoryPairInput,
): string | null {
  const importedHistory = imported.history;
  const currentHistory = current.history;
  if (importedHistory === null || currentHistory === null) return "missing-history";
  const currentStateDoc = currentStateDocument(currentHistory);
  const expectedDocument = withoutNativePreservationContext(current.document);
  if (currentStateDoc === null || stableJson(currentStateDoc) !== stableJson(expectedDocument)) {
    return "Current History state snapshot does not equal the current document";
  }
  const changed = changedDocumentPaths(
    currentStateDocument(importedHistory) ?? imported.document,
    currentStateDoc,
  );
  return sameStringLists(changed, [TARGET_DESCRIPTION_PATH])
    ? null
    : "Current History snapshot changed fields other than Description";
}

function retainedHistoryStructureIssue(comparison: HistoryComparisonEvidence): string | null {
  return comparison.idsEqual &&
    comparison.eventsEqual &&
    comparison.branchesEqual &&
    comparison.snapshotsPreserved
    ? null
    : "Current History graph changes events, relationships or non-current snapshots";
}

function validateCurrentHistory(
  imported: NativeDocumentHistoryPairInput,
  current: NativeDocumentHistoryPairInput,
): string | null {
  const snapshotIssue = currentHistorySnapshotIssue(imported, current);
  if (snapshotIssue !== null) return snapshotIssue;
  if (imported.history === null || current.history === null) return "missing-history";
  return retainedHistoryStructureIssue(
    historyComparison(imported.history, current.history, new Set([TARGET_DESCRIPTION_PATH])),
  );
}

function sourceNotesPacket(
  packets: readonly ParsedPacket[],
): { readonly packet: ParsedPacket; readonly ordinal: number } | null {
  const matches = packets
    .map((packet, ordinal) => ({ packet, ordinal }))
    .filter((entry) => entry.packet.type === NOTES_PACKET);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

function tempDocumentIssue(document: MoleculeDocument): string | null {
  if (Object.hasOwn(document.metadata, "historyNativePreservation")) {
    return "Temporary serialization document still carries a preservation context";
  }
  const blockOrder = asRecord(document.metadata["snapgene"])?.["blockOrder"];
  if (!Array.isArray(blockOrder)) return null;
  for (const entry of blockOrder) {
    const type = asRecord(entry)?.["type"];
    if (type === TREE_PACKET || type === NODE_PACKET) {
      return "Temporary serialization document still retains raw 0x07/0x0b History packets";
    }
  }
  return null;
}

function regeneratedNotesPayload(
  currentDocument: MoleculeDocument,
): CodecResult<{ readonly payload: Uint8Array; readonly diagnostics: readonly Diagnostic[] }> {
  const temporary = withoutActiveDocumentMetadata(currentDocument);
  const tempIssue = tempDocumentIssue(temporary);
  if (tempIssue !== null) {
    return fail([
      diagnostic(CANDIDATE_CODES.unsupportedDependency, "$.current.document", tempIssue),
    ]);
  }
  const written = writeSnapGeneDna(temporary);
  if (!written.ok) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.writeFailed,
        "$.candidate.notes",
        `SnapGene Notes serialization failed: ${written.diagnostics.map((entry) => `${entry.code}: ${entry.message}`).join("; ")}`,
      ),
    ]);
  }
  if (written.diagnostics.length > 0) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.writeWarning,
        "$.candidate.notes",
        `SnapGene Notes serialization emitted ${String(written.diagnostics.length)} warning(s): ${written.diagnostics.map((entry) => `${entry.code}: ${entry.message}`).join("; ")}`,
      ),
    ]);
  }
  const parsed = parsePackets(written.value);
  if (!parsed.ok) return parsed;
  const notes = sourceNotesPacket(parsed.value);
  if (notes === null) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.notesGeneration,
        "$.candidate.notes",
        "Serialized temporary document does not contain exactly one 0x06 Notes packet",
      ),
    ]);
  }
  return succeed({ payload: notes.packet.payload, diagnostics: written.diagnostics });
}

function assembleNotesCandidate(
  sourceBytes: Uint8Array,
  sourceNotes: ParsedPacket,
  notesPayload: Uint8Array,
): CodecResult<Uint8Array> {
  const header = new Uint8Array(5);
  header[0] = NOTES_PACKET;
  new DataView(header.buffer).setUint32(1, notesPayload.length, false);
  const output = concatBytes([
    sourceBytes.subarray(0, sourceNotes.offset),
    header,
    notesPayload,
    sourceBytes.subarray(sourceNotes.endOffset),
  ]);
  if (output.length > FORMAT_LIMITS.maxFileBytes) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.tooLarge,
        "$.candidate",
        `Candidate is ${String(output.length)} bytes; the limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ]);
  }
  return succeed(output);
}

function verifyCandidateBytes(
  candidateBytes: Uint8Array,
  currentDocument: MoleculeDocument,
): CodecResult<MoleculeDocument> {
  const parsed = parseSnapGeneDna(candidateBytes, {
    documentId: currentDocument.documentId,
    revision: currentDocument.revision,
    name: currentDocument.name,
  });
  if (!parsed.ok) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.verification,
        "$.candidate.bytes",
        `Candidate is not parseable SnapGene: ${parsed.diagnostics.map((entry) => entry.message).join("; ")}`,
      ),
    ]);
  }
  return succeed(parsed.value);
}

function allowedCandidateDerivedPaths(currentDocument: MoleculeDocument): readonly string[] | null {
  const notesIndex = notesBlockIndex(currentDocument);
  if (notesIndex < 0 || notesRecordOf(currentDocument) === null) return null;
  return [
    `$.metadata.snapgene.blockOrder[${String(notesIndex)}].payloadBase64`,
    "$.metadata.snapgene.notes.fingerprint",
  ];
}

function candidateNotesRetained(
  candidateDocument: MoleculeDocument,
  currentDocument: MoleculeDocument,
): boolean {
  const candidateNotes = notesRecordOf(candidateDocument);
  const currentNotes = notesRecordOf(currentDocument);
  const candidateProperties = documentPropertiesFromMetadata(candidateDocument.metadata);
  if (candidateNotes === null || currentNotes === null || candidateProperties === null) {
    return false;
  }
  return (
    candidateNotes["fingerprint"] === propertiesFingerprint(candidateProperties) &&
    stableJson(candidateNotes["extras"]) === stableJson(currentNotes["extras"]) &&
    candidateNotes["createdUtc"] === currentNotes["createdUtc"] &&
    candidateNotes["modifiedUtc"] === currentNotes["modifiedUtc"]
  );
}

interface FieldVerification {
  readonly comparison: FieldComparisonEvidence;
  readonly issue: string | null;
}

function verifyCandidateFields(
  candidateDocument: MoleculeDocument,
  imported: NativeDocumentHistoryPairInput,
  current: NativeDocumentHistoryPairInput,
  importedVsCurrent: FieldComparisonEvidence["importedVsCurrent"],
  allowedPaths: readonly string[],
): FieldVerification {
  const currentProperties = documentPropertiesFromMetadata(current.document.metadata);
  const candidateProperties = documentPropertiesFromMetadata(candidateDocument.metadata);
  if (currentProperties === null || candidateProperties === null) {
    return {
      comparison: {
        importedVsCurrent,
        candidateVsCurrent: {
          changedPaths: [],
          allowedDerivedPaths: allowedPaths,
          semanticFieldsEqual: false,
          snapgeneNotesRetained: false,
          description: { current: "", candidate: "", matches: false },
        },
        candidateDescriptionMatches: false,
      },
      issue: "Candidate or current document properties are unavailable",
    };
  }
  const changedPaths = changedDocumentPaths(current.document, candidateDocument);
  const allowedSet = new Set(allowedPaths);
  const semanticFieldsEqual = changedPathsWithin(changedPaths, allowedSet);
  const notesRetained = candidateNotesRetained(candidateDocument, current.document);
  const descriptionMatches = candidateProperties.description === currentProperties.description;
  const comparison: FieldComparisonEvidence = {
    importedVsCurrent,
    candidateVsCurrent: {
      changedPaths,
      allowedDerivedPaths: allowedPaths,
      semanticFieldsEqual,
      snapgeneNotesRetained: notesRetained,
      description: {
        current: currentProperties.description,
        candidate: candidateProperties.description,
        matches: descriptionMatches,
      },
    },
    candidateDescriptionMatches: descriptionMatches,
  };
  let issue: string | null = null;
  if (!semanticFieldsEqual) {
    issue = `Candidate changed fields outside the notes serialization metadata: ${changedPaths.filter((path) => !allowedSet.has(path)).join(", ")}`;
  } else if (!notesRetained) {
    issue = "Candidate Notes retention metadata or fingerprint changed unexpectedly";
  } else if (!descriptionMatches) {
    issue = "Candidate Description does not equal the current Description";
  } else if (
    stableJson(imported.document) === undefined ||
    candidateDocument.metadata["properties"] === undefined
  ) {
    issue = "Candidate document properties are missing";
  }
  return { comparison, issue };
}

function candidateCurrentStateIssue(
  candidateHistory: HistoryGraph | null,
  currentDocument: MoleculeDocument,
): string | null {
  if (candidateHistory === null) return null;
  const stateDocumentValue = currentStateDocument(candidateHistory);
  if (stateDocumentValue === null) return "Candidate History has no available current snapshot";
  return stableJson(stateDocumentValue) ===
    stableJson(withoutNativePreservationContext(currentDocument))
    ? null
    : "Candidate current History snapshot does not equal the parsed current document";
}

function historyStructureIssue(comparison: HistoryComparisonEvidence): string | null {
  return comparison.idsEqual &&
    comparison.eventsEqual &&
    comparison.branchesEqual &&
    comparison.snapshotsPreserved
    ? null
    : "Candidate History IDs, relationships or snapshots changed outside the allowed profile";
}

function candidateHistoryIssue(
  candidateHistory: HistoryGraph | null,
  currentDocument: MoleculeDocument,
  expectedHistory: HistoryGraph | null,
  allowedActivePaths: ReadonlySet<string>,
  requireHistory: boolean,
): { readonly history: HistoryComparisonEvidence; readonly issue: string | null } {
  const comparison = historyComparison(expectedHistory, candidateHistory, allowedActivePaths);
  if (requireHistory && candidateHistory === null) {
    return { history: comparison, issue: "Candidate bytes do not decode a native History graph" };
  }
  const issue =
    candidateCurrentStateIssue(candidateHistory, currentDocument) ??
    historyStructureIssue(comparison);
  return { history: comparison, issue };
}

function sourceHistoryIssueForPreserve0(
  imported: NativeDocumentHistoryPairInput,
  decoded: HistoryGraph | null,
): string | null {
  if (imported.history === null) {
    return decoded === null ? null : "Candidate bytes unexpectedly retain native History";
  }
  if (decoded === null) return "Candidate bytes do not decode a native History graph";
  if (normalizedHistoryJson(imported.history) !== normalizedHistoryJson(decoded)) {
    return "Candidate History graph does not equal the source History graph";
  }
  return null;
}

function preserve0Fields(
  imported: NativeDocumentHistoryPairInput,
  current: NativeDocumentHistoryPairInput,
  candidateDocument: MoleculeDocument,
): FieldVerification {
  const sourceProperties = documentPropertiesFromMetadata(imported.document.metadata);
  const currentProperties = documentPropertiesFromMetadata(current.document.metadata);
  const sourceDescription = sourceProperties?.description ?? "";
  const currentDescription = currentProperties?.description ?? "";
  const importedVsCurrent: FieldComparisonEvidence["importedVsCurrent"] = {
    changedPaths: changedDocumentPaths(imported.document, current.document),
    targetFieldPath: TARGET_DESCRIPTION_PATH,
    nonTargetFieldsEqual: true,
    description: {
      source: sourceDescription,
      current: currentDescription,
      changed: sourceDescription !== currentDescription,
    },
  };
  return verifyCandidateFields(
    candidateDocument,
    imported,
    { document: current.document, history: current.history },
    importedVsCurrent,
    [],
  );
}

function pairEqualityIssue(
  imported: NativeDocumentHistoryPairInput,
  current: NativeDocumentHistoryPairInput,
): string | null {
  if (
    stableJson(withoutNativePreservationContext(imported.document)) !==
    stableJson(withoutNativePreservationContext(current.document))
  ) {
    return "Imported and current documents differ";
  }
  if (normalizedHistoryJson(imported.history) !== normalizedHistoryJson(current.history)) {
    return "Imported and current History graphs differ";
  }
  return null;
}

function byteSlicePreserved(
  sourceBytes: Uint8Array,
  candidateBytes: Uint8Array,
  sourceNotes: ParsedPacket,
  candidateNotes: ParsedPacket,
): boolean {
  return (
    bytesEqual(
      sourceBytes.subarray(0, sourceNotes.offset),
      candidateBytes.subarray(0, candidateNotes.offset),
    ) &&
    bytesEqual(
      sourceBytes.subarray(sourceNotes.endOffset),
      candidateBytes.subarray(candidateNotes.endOffset),
    )
  );
}

function freshnessFailure(freshness: ContextFreshness) {
  return fail([
    diagnostic(
      CANDIDATE_CODES.contextNotFresh,
      "$.context",
      `Preservation context is ${freshness.status}: ${freshness.reasonCodes.join(", ")}`,
    ),
  ]);
}

interface PreparedPreserve0Input {
  readonly imported: NativeDocumentHistoryPairInput;
  readonly current: NativeDocumentHistoryPairInput;
  readonly sourceBytes: Uint8Array;
  readonly freshness: ContextFreshness;
  readonly sourcePackets: readonly ParsedPacket[];
}

function preparePreserve0Input(
  input: Preserve0CandidateInput,
): CodecResult<PreparedPreserve0Input> {
  const parsedImported = parsePair(input.imported);
  if (!parsedImported.ok) return parsedImported;
  const parsedCurrent = parsePair(input.current ?? input.imported);
  if (!parsedCurrent.ok) return parsedCurrent;
  const imported = parsedImported.value;
  const current = parsedCurrent.value;
  const sourceBytes = input.sourceBytes ?? null;
  const freshness = evaluateFreshness(input.context, sourceBytes, imported, current.document);
  if (!freshness.fresh || sourceBytes === null) return freshnessFailure(freshness);
  const equalityIssue = pairEqualityIssue(imported, current);
  if (equalityIssue !== null) {
    return fail([diagnostic(CANDIDATE_CODES.pairMismatch, "$.current", equalityIssue)]);
  }
  const sourcePackets = parsePackets(sourceBytes);
  if (!sourcePackets.ok) return sourcePackets;
  const inventoryIssue = contextPacketIssue(input.context, sourcePackets.value);
  if (inventoryIssue !== null) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.unsupportedDependency,
        "$.context.packetInventory",
        inventoryIssue,
      ),
    ]);
  }
  return succeed({ imported, current, sourceBytes, freshness, sourcePackets: sourcePackets.value });
}

function verifyPreserve0Readback(input: {
  readonly imported: NativeDocumentHistoryPairInput;
  readonly current: NativeDocumentHistoryPairInput;
  readonly sourceBytes: Uint8Array;
  readonly sourcePackets: readonly ParsedPacket[];
}): CodecResult<{
  readonly decoded: HistoryGraph | null;
  readonly history: HistoryComparisonEvidence;
  readonly fields: FieldVerification;
  readonly packetInventory: PacketInventoryComparison;
}> {
  const candidateDocument = verifyCandidateBytes(input.sourceBytes, input.current.document);
  if (!candidateDocument.ok) return candidateDocument;
  const decoded = decodeDocumentHistory(candidateDocument.value, input.current.history);
  if (!decoded.ok) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.verification,
        "$.candidate.history",
        `Candidate native History could not be decoded: ${decoded.diagnostics.map((entry) => entry.message).join("; ")}`,
      ),
    ]);
  }
  const sourceHistoryIssue = sourceHistoryIssueForPreserve0(input.imported, decoded.value);
  if (sourceHistoryIssue !== null) {
    return fail([
      diagnostic(CANDIDATE_CODES.verification, "$.candidate.history", sourceHistoryIssue),
    ]);
  }
  const history = historyComparison(input.imported.history, decoded.value, new Set());
  const fields = preserve0Fields(input.imported, input.current, candidateDocument.value);
  const issue = fields.issue ?? historyStructureIssue(history);
  if (issue !== null) {
    return fail([diagnostic(CANDIDATE_CODES.verification, "$.candidate", issue)]);
  }
  return succeed({
    decoded: decoded.value,
    history,
    fields,
    packetInventory: comparePackets(input.sourcePackets, input.sourcePackets),
  });
}

/**
 * Build the PRESERVE-0 unchanged source-bound candidate and explicit readback
 * evidence. Returns an exact copy of the source bytes only when source
 * freshness, pair equality and full internal reparse/History readback all pass.
 */
function buildPreserve0Candidate(
  input: Preserve0CandidateInput,
): CodecResult<NativePreservationCandidateResult> {
  const prepared = preparePreserve0Input(input);
  if (!prepared.ok) return prepared;
  const { imported, current, sourceBytes, freshness, sourcePackets } = prepared.value;
  const candidateBytes = new Uint8Array(sourceBytes);
  const verified = verifyPreserve0Readback({
    imported,
    current,
    sourceBytes: candidateBytes,
    sourcePackets,
  });
  if (!verified.ok) return verified;
  const sourceDigest = sha256Bytes(sourceBytes);
  const candidateDigest = sha256Bytes(candidateBytes);
  const byteIdentity = bytesEqual(sourceBytes, candidateBytes);
  const evidence: NativePreservationCandidateEvidence = Object.freeze({
    schemaVersion: 1 as const,
    level: "PRESERVE-0" as const,
    profile: PRESERVE_0_PROFILE,
    source: {
      bytesSha256: sourceDigest,
      byteLength: sourceBytes.length,
      documentFingerprint: nativeDocumentFingerprint(imported.document),
      historyFingerprint: nativeHistoryFingerprint(imported.history),
    },
    current: {
      documentFingerprint: nativeDocumentFingerprint(current.document),
      historyFingerprint: nativeHistoryFingerprint(current.history),
    },
    candidate: { bytesSha256: candidateDigest, byteLength: candidateBytes.length },
    byteIdentity,
    digest: {
      algorithm: "sha256" as const,
      source: sourceDigest,
      candidate: candidateDigest,
      equal: sourceDigest === candidateDigest,
    },
    contextFreshness: freshness,
    packetInventory: verified.value.packetInventory,
    historyComparison: verified.value.history,
    recoveryComparison: recoveryComparison(imported.history, verified.value.decoded),
    fieldComparison: verified.value.fields.comparison,
    writeDiagnostics: [],
    internalReadback: "verified" as const,
    referenceAcceptance: {
      accepted: false as const,
      status: "internal-readback-only" as const,
      detail:
        "Internal source reparse and native History readback only; no independent reference acceptance claimed.",
    },
  });
  return succeed({ bytes: candidateBytes, evidence });
}

function historyRefusalCode(issue: string): string {
  return new Set(["unsupported-history", "duplicate-native-id", "missing-history"]).has(issue)
    ? CANDIDATE_CODES.unsupportedHistory
    : CANDIDATE_CODES.unsupportedDependency;
}

function currentHistoryRefusalCode(issue: string): string {
  return issue === "missing-history"
    ? CANDIDATE_CODES.unsupportedHistory
    : CANDIDATE_CODES.unsupportedChange;
}

interface Preserve1Preconditions {
  readonly notes: { readonly packet: ParsedPacket; readonly ordinal: number };
  readonly fields: FieldComparisonEvidence["importedVsCurrent"];
}

function preserve1Preconditions(
  input: Preserve1NotesCandidateInput,
  imported: NativeDocumentHistoryPairInput,
  current: NativeDocumentHistoryPairInput,
  freshness: ContextFreshness,
  sourcePackets: readonly ParsedPacket[],
): CodecResult<Preserve1Preconditions> {
  if (!freshness.fresh || input.sourceBytes === null) return freshnessFailure(freshness);
  const historyIssue = historySanityIssue(imported, current, input.context);
  if (historyIssue !== null) {
    return fail([
      diagnostic(
        historyRefusalCode(historyIssue),
        "$.history",
        `PRESERVE-1 refused: ${historyIssue}`,
      ),
    ]);
  }
  const notes = sourceNotesPacket(sourcePackets);
  if (notes === null) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.notesCount,
        "$.source.bytes",
        "PRESERVE-1 requires exactly one existing 0x06 Notes packet",
      ),
    ]);
  }
  const target = validateTargetChange(imported, current);
  if ("issue" in target) {
    return fail([
      diagnostic(CANDIDATE_CODES.unsupportedChange, "$.current.document", target.issue),
    ]);
  }
  const currentHistoryIssue = validateCurrentHistory(imported, current);
  if (currentHistoryIssue !== null) {
    return fail([
      diagnostic(
        currentHistoryRefusalCode(currentHistoryIssue),
        "$.current.history",
        currentHistoryIssue,
      ),
    ]);
  }
  return succeed({ notes, fields: target.description });
}

interface VerifiedPreserve1Packets {
  readonly candidatePackets: readonly ParsedPacket[];
  readonly candidateNotes: { readonly packet: ParsedPacket; readonly ordinal: number };
  readonly packetInventory: PacketInventoryComparison;
}

function notesInventoryIssue(
  packetInventory: PacketInventoryComparison,
  sourceOrdinal: number,
): string | null {
  const changed = packetInventory.changedRecords;
  const valid =
    packetInventory.orderMatches &&
    packetInventory.sourceCount === packetInventory.candidateCount &&
    changed.length === 1 &&
    changed[0]?.ordinal === sourceOrdinal &&
    changed[0]?.typeHex === packetTypeHex(NOTES_PACKET);
  return valid
    ? null
    : "Candidate must change exactly one 0x06 Notes payload while preserving every other record byte-for-byte and in order";
}

function candidateNotesPacket(
  candidatePackets: readonly ParsedPacket[],
  sourceOrdinal: number,
  expectedPayload: Uint8Array,
): CodecResult<{ readonly packet: ParsedPacket; readonly ordinal: number }> {
  const notes = sourceNotesPacket(candidatePackets);
  if (notes === null || notes.ordinal !== sourceOrdinal) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.verification,
        "$.candidate.packetInventory",
        "Candidate does not retain exactly one 0x06 Notes packet at the source ordinal",
      ),
    ]);
  }
  if (!bytesEqual(notes.packet.payload, expectedPayload)) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.verification,
        "$.candidate.notes",
        "Candidate Notes payload does not equal the regenerated payload",
      ),
    ]);
  }
  return succeed(notes);
}

function verifyPreserve1Packets(input: {
  readonly sourceBytes: Uint8Array;
  readonly sourcePackets: readonly ParsedPacket[];
  readonly sourceNotes: { readonly packet: ParsedPacket; readonly ordinal: number };
  readonly notesPayload: Uint8Array;
  readonly candidateBytes: Uint8Array;
}): CodecResult<VerifiedPreserve1Packets> {
  const candidatePackets = parsePackets(input.candidateBytes);
  if (!candidatePackets.ok) return candidatePackets;
  const candidateNotes = candidateNotesPacket(
    candidatePackets.value,
    input.sourceNotes.ordinal,
    input.notesPayload,
  );
  if (!candidateNotes.ok) return candidateNotes;
  if (
    !byteSlicePreserved(
      input.sourceBytes,
      input.candidateBytes,
      input.sourceNotes.packet,
      candidateNotes.value.packet,
    )
  ) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.verification,
        "$.candidate.bytes",
        "Candidate changed bytes outside the 0x06 Notes TLV record",
      ),
    ]);
  }
  const packetInventory = comparePackets(input.sourcePackets, candidatePackets.value);
  const inventoryIssue = notesInventoryIssue(packetInventory, input.sourceNotes.ordinal);
  if (inventoryIssue !== null) {
    return fail([
      diagnostic(CANDIDATE_CODES.verification, "$.candidate.packetInventory", inventoryIssue),
    ]);
  }
  return succeed({
    candidatePackets: candidatePackets.value,
    candidateNotes: candidateNotes.value,
    packetInventory,
  });
}

interface VerifiedPreserve1Document {
  readonly candidateDocument: MoleculeDocument;
  readonly history: HistoryComparisonEvidence;
  readonly recovery: RecoveryComparisonEvidence;
  readonly fields: FieldComparisonEvidence;
}

function verifyPreserve1Document(input: {
  readonly candidateBytes: Uint8Array;
  readonly imported: NativeDocumentHistoryPairInput;
  readonly current: NativeDocumentHistoryPairInput;
  readonly importedVsCurrent: FieldComparisonEvidence["importedVsCurrent"];
  readonly allowedPaths: readonly string[];
}): CodecResult<VerifiedPreserve1Document> {
  const candidateDocument = verifyCandidateBytes(input.candidateBytes, input.current.document);
  if (!candidateDocument.ok) return candidateDocument;
  const fieldVerification = verifyCandidateFields(
    candidateDocument.value,
    input.imported,
    input.current,
    input.importedVsCurrent,
    input.allowedPaths,
  );
  if (fieldVerification.issue !== null) {
    return fail([
      diagnostic(CANDIDATE_CODES.verification, "$.candidate.document", fieldVerification.issue),
    ]);
  }
  const decoded = decodeDocumentHistory(candidateDocument.value, input.current.history);
  if (!decoded.ok) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.verification,
        "$.candidate.history",
        `Candidate native History could not be decoded: ${decoded.diagnostics.map((entry) => entry.message).join("; ")}`,
      ),
    ]);
  }
  const historyResult = candidateHistoryIssue(
    decoded.value,
    candidateDocument.value,
    input.imported.history,
    new Set([TARGET_DESCRIPTION_PATH, ...input.allowedPaths]),
    true,
  );
  if (historyResult.issue !== null) {
    return fail([
      diagnostic(CANDIDATE_CODES.verification, "$.candidate.history", historyResult.issue),
    ]);
  }
  return succeed({
    candidateDocument: candidateDocument.value,
    history: historyResult.history,
    recovery: recoveryComparison(input.imported.history, decoded.value),
    fields: fieldVerification.comparison,
  });
}

interface VerifiedPreserve1Candidate extends VerifiedPreserve1Document, VerifiedPreserve1Packets {}

function verifyPreserve1Candidate(input: {
  readonly sourceBytes: Uint8Array;
  readonly sourcePackets: readonly ParsedPacket[];
  readonly sourceNotes: { readonly packet: ParsedPacket; readonly ordinal: number };
  readonly notesPayload: Uint8Array;
  readonly candidateBytes: Uint8Array;
  readonly imported: NativeDocumentHistoryPairInput;
  readonly current: NativeDocumentHistoryPairInput;
  readonly importedVsCurrent: FieldComparisonEvidence["importedVsCurrent"];
  readonly allowedPaths: readonly string[];
}): CodecResult<VerifiedPreserve1Candidate> {
  const packets = verifyPreserve1Packets(input);
  if (!packets.ok) return packets;
  const document = verifyPreserve1Document({
    candidateBytes: input.candidateBytes,
    imported: input.imported,
    current: input.current,
    importedVsCurrent: input.importedVsCurrent,
    allowedPaths: input.allowedPaths,
  });
  if (!document.ok) return document;
  return succeed({ ...packets.value, ...document.value });
}

interface PreparedPreserve1Input {
  readonly imported: NativeDocumentHistoryPairInput;
  readonly current: NativeDocumentHistoryPairInput;
  readonly sourceBytes: Uint8Array;
  readonly freshness: ContextFreshness;
  readonly sourcePackets: readonly ParsedPacket[];
}

function preparePreserve1Input(
  input: Preserve1NotesCandidateInput,
): CodecResult<PreparedPreserve1Input> {
  const parsedImported = parsePair(input.imported);
  if (!parsedImported.ok) return parsedImported;
  const parsedCurrent = parsePair(input.current);
  if (!parsedCurrent.ok) return parsedCurrent;
  const imported = parsedImported.value;
  const current = parsedCurrent.value;
  const sourceBytes = input.sourceBytes;
  if (sourceBytes === null) {
    return freshnessFailure(evaluateFreshness(input.context, null, imported, current.document));
  }
  const freshness = evaluateFreshness(input.context, sourceBytes, imported, current.document);
  if (!freshness.fresh) return freshnessFailure(freshness);
  const sourcePackets = parsePackets(sourceBytes);
  if (!sourcePackets.ok) return sourcePackets;
  const inventoryIssue = contextPacketIssue(input.context, sourcePackets.value);
  if (inventoryIssue !== null) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.unsupportedDependency,
        "$.context.packetInventory",
        inventoryIssue,
      ),
    ]);
  }
  return succeed({ imported, current, sourceBytes, freshness, sourcePackets: sourcePackets.value });
}

function preserve1Evidence(input: {
  readonly sourceBytes: Uint8Array;
  readonly candidateBytes: Uint8Array;
  readonly imported: NativeDocumentHistoryPairInput;
  readonly current: NativeDocumentHistoryPairInput;
  readonly freshness: ContextFreshness;
  readonly sourceNotes: { readonly packet: ParsedPacket; readonly ordinal: number };
  readonly notesPayload: Uint8Array;
  readonly verified: VerifiedPreserve1Candidate;
}): NativePreservationCandidateEvidence {
  const sourceDigest = sha256Bytes(input.sourceBytes);
  const candidateDigest = sha256Bytes(input.candidateBytes);
  return Object.freeze({
    schemaVersion: 1 as const,
    level: "PRESERVE-1" as const,
    profile: PRESERVE_1_PROFILE,
    source: {
      bytesSha256: sourceDigest,
      byteLength: input.sourceBytes.length,
      documentFingerprint: nativeDocumentFingerprint(input.imported.document),
      historyFingerprint: nativeHistoryFingerprint(input.imported.history),
    },
    current: {
      documentFingerprint: nativeDocumentFingerprint(input.current.document),
      historyFingerprint: nativeHistoryFingerprint(input.current.history),
    },
    candidate: { bytesSha256: candidateDigest, byteLength: input.candidateBytes.length },
    byteIdentity: bytesEqual(input.sourceBytes, input.candidateBytes),
    digest: {
      algorithm: "sha256" as const,
      source: sourceDigest,
      candidate: candidateDigest,
      equal: sourceDigest === candidateDigest,
    },
    contextFreshness: input.freshness,
    packetInventory: input.verified.packetInventory,
    historyComparison: input.verified.history,
    recoveryComparison: input.verified.recovery,
    fieldComparison: input.verified.fields,
    notes: {
      ordinal: input.sourceNotes.ordinal,
      sourcePayloadSha256: sha256Bytes(input.sourceNotes.packet.payload),
      candidatePayloadSha256: sha256Bytes(input.verified.candidateNotes.packet.payload),
      regeneratedPayloadSha256: sha256Bytes(input.notesPayload),
      onlyNotesRecordChanged: input.verified.packetInventory.changedRecords.length === 1,
    },
    writeDiagnostics: [],
    internalReadback: "verified" as const,
    referenceAcceptance: {
      accepted: false as const,
      status: "internal-readback-only" as const,
      detail:
        "Internal candidate reparse and native History readback only; no independent reference acceptance claimed.",
    },
  });
}

/**
 * Build the narrow PRESERVE-1 history-neutral Description/Notes metadata
 * candidate and explicit readback evidence. Refuses duplicate/missing Notes,
 * non-target document changes, unsupported History dependencies and any
 * SnapGene writer warning.
 */
function buildPreserve1NotesCandidate(
  input: Preserve1NotesCandidateInput,
): CodecResult<NativePreservationCandidateResult> {
  const prepared = preparePreserve1Input(input);
  if (!prepared.ok) return prepared;
  const { imported, current, sourceBytes, freshness, sourcePackets } = prepared.value;
  const preconditions = preserve1Preconditions(input, imported, current, freshness, sourcePackets);
  if (!preconditions.ok) return preconditions;
  const allowedPaths = allowedCandidateDerivedPaths(current.document);
  if (allowedPaths === null) {
    return fail([
      diagnostic(
        CANDIDATE_CODES.unsupportedDependency,
        "$.current.document.metadata.snapgene",
        "Current document lacks retained Notes block or Notes record metadata",
      ),
    ]);
  }
  const regenerated = regeneratedNotesPayload(current.document);
  if (!regenerated.ok) return regenerated;
  const assembled = assembleNotesCandidate(
    sourceBytes,
    preconditions.value.notes.packet,
    regenerated.value.payload,
  );
  if (!assembled.ok) return assembled;
  const verified = verifyPreserve1Candidate({
    sourceBytes,
    sourcePackets,
    sourceNotes: preconditions.value.notes,
    notesPayload: regenerated.value.payload,
    candidateBytes: assembled.value,
    imported,
    current,
    importedVsCurrent: preconditions.value.fields,
    allowedPaths,
  });
  if (!verified.ok) return verified;
  const evidence = preserve1Evidence({
    sourceBytes,
    candidateBytes: assembled.value,
    imported,
    current,
    freshness,
    sourceNotes: preconditions.value.notes,
    notesPayload: regenerated.value.payload,
    verified: verified.value,
  });
  return succeed({ bytes: assembled.value, evidence });
}

/** Production-owned experimental surface behind disabled writer dispatch. */
export const nativePreservationCandidateWriter = Object.freeze({
  dispatch: NATIVE_HISTORY_WRITER_DISPATCH,
  buildPreserve0Candidate,
  buildPreserve1NotesCandidate,
});
