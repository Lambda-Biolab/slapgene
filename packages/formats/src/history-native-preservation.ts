/**
 * Native SnapGene preservation context, semantic provenance, capability model
 * and explicit serialization planning.
 *
 * This module is production-owned but deliberately does not encode or emit
 * native `.dna` bytes and does not register production writer dispatch. It
 * records what a source container contains, separates recorded semantics from
 * derived or application-default values, assesses preservation eligibility
 * without claiming unsupported levels, and produces an explicit disposition
 * plan whose records are validated for conflicts and dependency closure.
 *
 * Context values are immutable and JSON-serializable. Source references are
 * bounded to a content digest, byte length, packet order and retained metadata
 * block indices; no path, URL or arbitrary external source locator is stored.
 */
import { createHash } from "node:crypto";

import {
  checkJsonResourceBounds,
  documentPropertiesFromMetadata,
  formatPath,
  parseHistoryGraph,
  parseMoleculeDocument,
  stableJson,
  type Diagnostic,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type JsonObject,
  type MoleculeDocument,
} from "@slapgene/core";
import * as z from "zod";

import { base64ToBytes } from "./base64.js";
import {
  diagnostic,
  fail,
  succeed,
  warning,
  type CodecFailure,
  type CodecResult,
} from "./diagnostics.js";
import { nativeHistoryProfiles } from "./history-snapgene-profiles.js";
import { decodeSnapgeneNativeDocumentHistory } from "./history-snapgene-reader.js";
import { nativeHistoryWriter } from "./history-snapgene-writer.js";
import { FORMAT_LIMITS } from "./limits.js";
import { parseSnapGeneDna, snapgeneBytesContainHistoryPackets } from "./snapgene.js";

export const NATIVE_PRESERVATION_SCHEMA_VERSION = 1 as const;
export const NATIVE_PRESERVATION_METADATA_FIELD = "historyNativePreservation" as const;
export const NATIVE_PRESERVATION_FORMAT_ID = "snapgene-dna" as const;

export const NATIVE_PRESERVATION_WRITER_DISPATCH = nativeHistoryWriter.dispatch;

export const NATIVE_PRESERVATION_LEVELS = Object.freeze([
  "PRESERVE-0",
  "PRESERVE-1",
  "PRESERVE-2",
] as const);

export const NATIVE_SEMANTIC_PROVENANCES = Object.freeze([
  "recorded",
  "inherited",
  "derived",
  "application-generated-default",
  "unavailable",
  "unknown",
] as const);

export const NATIVE_CAPABILITY_OPERATIONS = Object.freeze([
  "Read",
  "Display",
  "Recover",
  "Execute",
  "Preserve unchanged",
  "Create native History",
  "Extend imported History",
  "Exchange safely",
] as const);

export const NATIVE_ASSESSMENT_STATUSES = Object.freeze([
  "SUPPORTED",
  "PARTIAL",
  "UNSUPPORTED",
  "REFUSED",
] as const);

export const NATIVE_SERIALIZATION_DISPOSITIONS = Object.freeze([
  "COPY_UNCHANGED",
  "REGENERATE",
  "ADD",
  "REMOVE_INTENTIONALLY",
  "REFUSE",
] as const);

export const NATIVE_REASON_CODES = Object.freeze({
  sourceMissing: "native.source.missing",
  sourceStale: "native.source.stale",
  importedMismatch: "native.source.imported-mismatch",
  retainedMetadataMismatch: "native.source.retained-metadata-mismatch",
  absentHistory: "native.history.absent",
  legacyHistory: "native.history.legacy-opaque",
  malformedHistory: "native.history.malformed",
  unsupportedHistory: "native.history.unsupported",
  unknownOperation: "native.history.unknown-operation",
  unavailableSnapshot: "native.history.unavailable-snapshot",
  duplicateNativeId: "native.history.duplicate-native-id",
  unknownMetadataPreserved: "native.metadata.unknown-preserved",
  unchanged: "native.plan.unchanged",
  changedDocument: "native.change.document",
  changedHistory: "native.change.history",
  historyNeutral: "native.level.history-neutral",
  historyExtension: "native.level.history-extension",
  historyNeutralUnsupported: "native.level.history-neutral-unsupported",
  historyDependencyChanged: "native.level.history-dependency-changed",
  historyDependencyUnknown: "native.level.history-dependency-unknown",
  currentStateMismatch: "native.history.current-state-mismatch",
  extensionUnsupported: "native.level.extension-unsupported",
  malformedProfile: "native.history.malformed-profile",
  unsupportedProfile: "native.history.unsupported-profile",
  priorRecordRemoved: "native.level.prior-record-removed",
  priorRecordRewritten: "native.level.prior-record-rewritten",
  priorRecordDependencyChanged: "native.level.prior-record-dependency-changed",
  branchChanged: "native.level.branch-changed",
  unavailablePriorSnapshot: "native.level.unavailable-prior-snapshot",
  noRecoverableAncestor: "native.history.no-recoverable-ancestor",
  writerDisabled: "native.writer.dispatch-disabled",
  exchangeUnverified: "native.exchange.unverified",
  noExtension: "native.history.no-extension",
  planStaleContext: "native.plan.stale-context",
  planMissingSource: "native.plan.missing-source",
  planDuplicateIdentity: "native.plan.duplicate-identity",
  planConflictingDisposition: "native.plan.conflicting-disposition",
  planDanglingDependency: "native.plan.dangling-dependency",
  planBlanketOpaqueCopy: "native.plan.blanket-opaque-copy",
  planUnsupportedChange: "native.plan.unsupported-change",
  planMissingEvidence: "native.plan.missing-evidence",
  planUnknownRecord: "native.plan.unknown-record",
  planInvalidDisposition: "native.plan.invalid-disposition",
  planRemovalEvidence: "native.plan.removal-evidence-required",
  planRemovalIntentional: "native.plan.removal-intentional",
  planRecordRefused: "native.plan.record-refused",
});

export const NATIVE_DISPOSITION_EVIDENCE = Object.freeze({
  COPY_UNCHANGED: Object.freeze([
    "source-record-digest",
    "record-unchanged",
    "dependency-closure",
  ] as const),
  REGENERATE: Object.freeze(["current-record-material", "regeneration-rule"] as const),
  ADD: Object.freeze(["new-record-identity", "parent-dependency"] as const),
  REMOVE_INTENTIONALLY: Object.freeze([
    "explicit-removal-rationale",
    "dependency-closure",
  ] as const),
  REFUSE: Object.freeze(["refusal-reason", "preserved-source"] as const),
});

export type NativePreservationLevel = (typeof NATIVE_PRESERVATION_LEVELS)[number];
export type NativeSemanticProvenance = (typeof NATIVE_SEMANTIC_PROVENANCES)[number];
export type NativeCapabilityOperation = (typeof NATIVE_CAPABILITY_OPERATIONS)[number];
export type NativeAssessmentStatus = (typeof NATIVE_ASSESSMENT_STATUSES)[number];
export type NativeDisposition = (typeof NATIVE_SERIALIZATION_DISPOSITIONS)[number];
export type NativeHistoryStatus =
  | "absent"
  | "valid"
  | "legacy-opaque"
  | "unsupported"
  | "malformed";
export type NativeIdentityBasis =
  | "native-node-id"
  | "native-packet-order"
  | "native-recent-id"
  | "native-history-relation"
  | "application-id"
  | "unavailable";

export interface NativeContentDigest {
  readonly algorithm: "sha256";
  readonly value: string;
}

export interface NativeSourceIdentity {
  readonly formatId: typeof NATIVE_PRESERVATION_FORMAT_ID;
  readonly sourceId: string;
  readonly contentDigest: NativeContentDigest;
  readonly byteLength: number;
  readonly locator: { readonly kind: "content-digest"; readonly value: string };
  readonly encoding: {
    readonly container: "tlv";
    readonly byteOrder: "big-endian";
    readonly headerLength: 5;
    readonly packetCount: number;
    readonly packetOrderDigest: string;
  };
}

export interface NativePacketLocation {
  readonly offset: number;
  readonly headerLength: number;
  readonly payloadOffset: number;
  readonly payloadLength: number;
  readonly endOffset: number;
}

export interface NativePayloadReference {
  readonly kind: "retained-metadata-block" | "source-slice";
  readonly blockIndex: number | null;
  readonly sourceOffset: number;
  readonly byteLength: number;
  readonly sha256: string;
}

export interface NativePacketEncoding {
  readonly payloadKind: "empty" | "xml" | "ascii" | "binary" | "xz";
  readonly compression: "none" | "xz" | "unknown";
  readonly nestedSpanTypes: readonly number[];
  readonly nestedCompression: "not-applicable" | "none" | "xz" | "unknown";
}

export interface NativePacketRecord {
  readonly recordId: string;
  readonly type: number;
  readonly typeHex: string;
  readonly role:
    | "cookie"
    | "dna"
    | "features"
    | "primers"
    | "notes"
    | "metadata"
    | "history-tree"
    | "history-node"
    | "unknown";
  readonly label: string;
  readonly occurrence: number;
  readonly ordinal: number;
  readonly location: NativePacketLocation;
  readonly payloadRef: NativePayloadReference;
  readonly encoding: NativePacketEncoding;
  readonly retainedBlockIndex: number | null;
  readonly nativeNodeId: string | null;
}

export interface NativeNodePacketBinding {
  readonly recordId: string;
  readonly nodeId: string | null;
  readonly duplicate: boolean;
}

export interface NativeHistoryNodeInventory {
  readonly nativeNodeId: string;
  readonly eventId: string | null;
  readonly stateId: string | null;
  readonly parentNodeIds: readonly string[];
  readonly childNodeIds: readonly string[];
  readonly operationRecorded: boolean;
  readonly seqLen: number | null;
  readonly topology: "linear" | "circular" | null;
  readonly strandedness: "single" | "double" | null;
  readonly snapshotPacketRecordId: string | null;
  readonly snapshotAvailability: "available" | "unavailable" | "missing" | "unknown";
}

export interface NativeHistoryAssociation {
  readonly nativeNodeId: string;
  readonly eventId: string | null;
  readonly stateId: string | null;
  readonly treePacketRecordId: string;
  readonly snapshotPacketRecordId: string | null;
  readonly availability: "available" | "unavailable" | "missing" | "unknown";
}

export interface NativeHistoryInventory {
  readonly presence: "absent" | "present";
  readonly status: NativeHistoryStatus;
  readonly treePacketRecordIds: readonly string[];
  readonly nodePacketRecordIds: readonly string[];
  readonly nodePacketBindings: readonly NativeNodePacketBinding[];
  readonly duplicateNodePacketIds: readonly string[];
  readonly currentNodeId: string | null;
  readonly rootNodeId: string | null;
  readonly nodes: readonly NativeHistoryNodeInventory[];
  readonly associations: readonly NativeHistoryAssociation[];
  readonly diagnostics: readonly Diagnostic[];
}

export interface NativeUnknownMetadataRecord {
  readonly recordId: string;
  readonly kind:
    | "unknown-packet"
    | "foreign-document-metadata"
    | "feature-unknown-attribute"
    | "feature-raw-child"
    | "primer-unknown-attribute"
    | "primer-raw-xml"
    | "unmapped-feature"
    | "unmapped-primer"
    | "notes-extra"
    | "history-tree-element"
    | "history-node-attribute"
    | "history-node-span"
    | "history-unrepresented-section";
  readonly ownerRecordId: string | null;
  readonly sourcePath: string;
  readonly count: number;
  readonly byteLength: number | null;
  readonly sha256: string | null;
  readonly detail: string;
}

export interface NativeUnknownMetadataInventory {
  readonly records: readonly NativeUnknownMetadataRecord[];
}

export interface NativeIdentityMappingEntry {
  readonly provenanceId: string;
  readonly subjectKind:
    | "container"
    | "packet"
    | "document"
    | "feature"
    | "primer"
    | "history-node"
    | "history-event"
    | "history-state"
    | "history-operation"
    | "history-field"
    | "unknown-metadata";
  readonly recordId: string | null;
  readonly nativeId: string | null;
  readonly applicationId: string | null;
  readonly provenance: NativeSemanticProvenance;
  readonly identityBasis: NativeIdentityBasis;
  readonly detail: string;
}

export interface NativePreservationLevelAssessment {
  readonly level: NativePreservationLevel;
  readonly status: NativeAssessmentStatus;
  readonly eligible: boolean;
  readonly reasonCodes: readonly string[];
  readonly requiredEvidence: readonly string[];
  readonly providedEvidence: readonly string[];
  readonly affectedRecordIds: readonly string[];
  readonly affectedEventIds: readonly string[];
  readonly affectedStateIds: readonly string[];
}

export interface NativePreservationEligibility {
  readonly levels: readonly NativePreservationLevelAssessment[];
}

export interface NativePreservationContext {
  readonly schemaVersion: typeof NATIVE_PRESERVATION_SCHEMA_VERSION;
  readonly formatId: typeof NATIVE_PRESERVATION_FORMAT_ID;
  readonly source: NativeSourceIdentity;
  readonly imported: {
    readonly documentId: string;
    readonly revision: number;
    readonly documentFingerprint: string;
    readonly historyFingerprint: string | null;
  };
  readonly packetInventory: readonly NativePacketRecord[];
  readonly packetOrder: readonly string[];
  readonly nativeHistory: NativeHistoryInventory;
  readonly unknownMetadata: NativeUnknownMetadataInventory;
  readonly provenance: readonly NativeIdentityMappingEntry[];
  readonly warnings: readonly Diagnostic[];
  readonly eligibility: NativePreservationEligibility;
}

export interface NativeDocumentHistoryPair {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
}

export interface NativePreservationObservation {
  readonly sourceBytes?: Uint8Array | null;
  readonly imported: NativeDocumentHistoryPair;
  readonly current?: NativeDocumentHistoryPair;
}

export interface NativeContextFreshness {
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

export interface NativeCapabilityFinding {
  readonly code: string;
  readonly message: string;
  readonly affectedRecordIds: readonly string[];
  readonly affectedEventIds: readonly string[];
  readonly affectedStateIds: readonly string[];
}

export interface NativeCapabilityDecision {
  readonly operation: NativeCapabilityOperation;
  readonly status: NativeAssessmentStatus;
  readonly reasonCodes: readonly string[];
  readonly findings: readonly NativeCapabilityFinding[];
  readonly affectedRecordIds: readonly string[];
  readonly affectedEventIds: readonly string[];
  readonly affectedStateIds: readonly string[];
}

export interface NativePreservationAssessment {
  readonly schemaVersion: typeof NATIVE_PRESERVATION_SCHEMA_VERSION;
  readonly sourceId: string;
  readonly contextFreshness: NativeContextFreshness;
  readonly levels: readonly NativePreservationLevelAssessment[];
  readonly capabilities: readonly NativeCapabilityDecision[];
}

export interface NativePreservationRecordProposal {
  readonly recordId: string;
  readonly disposition: NativeDisposition;
  readonly rationale?: string;
  readonly evidence?: readonly string[];
}

export interface NativeSerializationPlanInput {
  readonly context: NativePreservationContext;
  readonly sourceBytes?: Uint8Array | null;
  readonly imported: NativeDocumentHistoryPair;
  readonly current: NativeDocumentHistoryPair;
  readonly proposedDispositions?: readonly NativePreservationRecordProposal[];
  readonly targetFormatId?: string;
}

export interface NativePlannedRecord {
  readonly recordId: string;
  readonly recordKind: "packet" | "document" | "history-event" | "history-state";
  readonly disposition: NativeDisposition;
  readonly reasonCode: string;
  readonly requiredEvidence: readonly string[];
  readonly evidence: readonly string[];
  readonly dependencyIds: readonly string[];
}

export interface NativeSerializationPlan {
  readonly schemaVersion: typeof NATIVE_PRESERVATION_SCHEMA_VERSION;
  readonly sourceId: string;
  readonly targetFormatId: typeof NATIVE_PRESERVATION_FORMAT_ID;
  readonly status: "planned" | "refused";
  readonly imported: {
    readonly documentFingerprint: string;
    readonly historyFingerprint: string | null;
  };
  readonly current: {
    readonly documentFingerprint: string;
    readonly historyFingerprint: string | null;
  };
  readonly levels: readonly NativePreservationLevelAssessment[];
  readonly records: readonly NativePlannedRecord[];
  readonly dependencyOrder: readonly string[];
  readonly diagnostics: readonly Diagnostic[];
  readonly emitsNativeBytes: false;
  readonly writerDispatch: "disabled";
}

export interface CreateNativePreservationContextInput {
  readonly bytes: Uint8Array;
  readonly document: MoleculeDocument;
  readonly history?: HistoryGraph | null;
  readonly decodeDiagnostics?: readonly Diagnostic[];
  readonly diagnostics?: readonly Diagnostic[];
}

interface ParsedPacket {
  readonly type: number;
  readonly payload: Uint8Array;
  readonly offset: number;
  readonly headerLength: number;
  readonly payloadOffset: number;
}

type CoreContext = Omit<NativePreservationContext, "eligibility">;

const KNOWN_NODE_ATTRIBUTES = new Set([
  "ID",
  "name",
  "type",
  "seqLen",
  "strandedness",
  "circular",
  "operation",
  "upstreamModification",
  "downstreamModification",
  "resurrectable",
  "useCustomMapLabel",
  "customMapLabel",
]);

const KNOWN_PACKET_ROLES: Readonly<Record<number, NativePacketRecord["role"]>> = Object.freeze({
  0x09: "cookie",
  0x00: "dna",
  0x0a: "features",
  0x05: "primers",
  0x06: "notes",
  0x03: "metadata",
  0x08: "metadata",
  0x0d: "metadata",
  0x0e: "metadata",
  0x11: "metadata",
  0x1c: "metadata",
  0x07: "history-tree",
  0x0b: "history-node",
});

const PACKET_LABELS: Readonly<Record<number, string>> = Object.freeze({
  0x00: "dna",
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
  0x10: "aligned-sequences-container",
  0x11: "aligned-sequences",
  0x13: "uracil-positions",
  0x1c: "enzyme-visibilities",
});

function sha256String(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sha256Bytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableHash(value: unknown): string {
  return sha256String(stableJson(value));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readBigUint32(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function hasXzMagic(bytes: Uint8Array): boolean {
  const magic = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];
  return bytes.length >= magic.length && magic.every((byte, index) => bytes[index] === byte);
}

function looksLikeXml(bytes: Uint8Array): boolean {
  let index = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    index = 3;
  }
  while (index < bytes.length) {
    const byte = bytes[index] ?? 0;
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      index += 1;
      continue;
    }
    return byte === 0x3c;
  }
  return false;
}

function isAsciiPayload(bytes: Uint8Array): boolean {
  return bytes.length > 0 && bytes.every((byte) => byte <= 0x7f);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    for (const entry of value as readonly unknown[]) {
      deepFreeze(entry);
    }
    return Object.freeze(value);
  }
  for (const entry of Object.values(value as Record<string, unknown>)) {
    deepFreeze(entry);
  }
  return Object.freeze(value);
}

function withoutPreservationContext(document: MoleculeDocument): MoleculeDocument {
  if (!(NATIVE_PRESERVATION_METADATA_FIELD in document.metadata)) {
    return document;
  }
  const metadata: Record<string, unknown> = { ...document.metadata };
  delete metadata[NATIVE_PRESERVATION_METADATA_FIELD];
  return { ...document, metadata: metadata as JsonObject };
}

function nativeDocumentFingerprint(document: MoleculeDocument): string {
  return stableHash(withoutPreservationContext(document));
}

function normalizedStateForHash(state: HistoryState): unknown {
  return state.kind === "snapshot" && state.availability === "available"
    ? { ...state, document: withoutPreservationContext(state.document) }
    : state;
}

function normalizedHistoryForHash(history: HistoryGraph): unknown {
  return {
    ...history,
    states: history.states.map(normalizedStateForHash),
  };
}

function nativeHistoryFingerprint(history: HistoryGraph | null): string | null {
  return history === null ? null : stableHash(normalizedHistoryForHash(history));
}

function semanticDocumentEqual(left: MoleculeDocument, right: MoleculeDocument): boolean {
  return (
    stableJson(withoutPreservationContext(left)) === stableJson(withoutPreservationContext(right))
  );
}

function semanticHistoryEqual(left: HistoryGraph | null, right: HistoryGraph | null): boolean {
  if (left === null || right === null) return left === right;
  return nativeHistoryFingerprint(left) === nativeHistoryFingerprint(right);
}

function parseContainerPackets(bytes: Uint8Array): CodecResult<readonly ParsedPacket[]> {
  if (bytes.length === 0) {
    return fail([diagnostic("native-preservation.empty-source", "$", "Source bytes are empty")]);
  }
  if (bytes.length > FORMAT_LIMITS.maxFileBytes) {
    return fail([
      diagnostic(
        "native-preservation.source-too-large",
        "$",
        `Source is ${String(bytes.length)} bytes; the limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ]);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const packets: ParsedPacket[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 5 > bytes.length) {
      return fail([
        diagnostic(
          "native-preservation.malformed-container",
          `$.packets[${String(packets.length)}]`,
          `Truncated packet header at byte ${String(offset)}`,
        ),
      ]);
    }
    const type = bytes[offset] as number;
    const length = view.getUint32(offset + 1, false);
    const payloadOffset = offset + 5;
    const endOffset = payloadOffset + length;
    if (endOffset > bytes.length) {
      return fail([
        diagnostic(
          "native-preservation.malformed-container",
          `$.packets[${String(packets.length)}]`,
          `Packet 0x${type.toString(16)} declares ${String(length)} bytes past the end of the source`,
        ),
      ]);
    }
    if (packets.length >= FORMAT_LIMITS.maxBlocks) {
      return fail([
        diagnostic(
          "native-preservation.too-many-packets",
          "$.packets",
          `Packet count exceeds the ${String(FORMAT_LIMITS.maxBlocks)} block limit`,
        ),
      ]);
    }
    packets.push({
      type,
      payload: bytes.subarray(payloadOffset, endOffset),
      offset,
      headerLength: 5,
      payloadOffset,
    });
    offset = endOffset;
  }
  if (packets[0]?.type !== 0x09) {
    return fail([
      diagnostic(
        "native-preservation.missing-cookie",
        "$.packets[0]",
        "A SnapGene .dna container must start with a 0x09 cookie packet",
      ),
    ]);
  }
  return succeed(packets);
}

function roleFor(type: number): NativePacketRecord["role"] {
  return KNOWN_PACKET_ROLES[type] ?? "unknown";
}

function labelFor(type: number): string {
  return PACKET_LABELS[type] ?? `unknown-${type.toString(16).padStart(2, "0")}`;
}

function packetRecordId(type: number, occurrence: number): string {
  return `snapgene:packet:${type.toString(16).padStart(2, "0")}:${String(occurrence)}`;
}

interface NodeSpanFacts {
  readonly types: readonly number[];
  readonly compression: "not-applicable" | "none" | "xz" | "unknown";
}

function readNodeSpan(
  payload: Uint8Array,
  offset: number,
): { readonly type: number; readonly end: number } | null {
  if (payload.length - offset < 5) return null;
  const type = payload[offset] as number;
  const end = offset + 5 + readBigUint32(payload, offset + 1);
  return end > payload.length ? null : { type, end };
}

function parseNodeSpanFacts(payload: Uint8Array): NodeSpanFacts {
  if (payload.length < 4) {
    return { types: [], compression: "not-applicable" };
  }
  const types: number[] = [];
  let hasXz = false;
  let offset = 4;
  while (offset < payload.length) {
    if (types.length >= FORMAT_LIMITS.maxBlocks) return { types, compression: "unknown" };
    const span = readNodeSpan(payload, offset);
    if (span === null) return { types, compression: "unknown" };
    types.push(span.type);
    const spanPayload = payload.subarray(offset + 5, span.end);
    if ((span.type === 29 || span.type === 30) && hasXzMagic(spanPayload)) {
      hasXz = true;
    }
    offset = span.end;
  }
  if (types.length === 0) return { types, compression: "none" };
  return { types, compression: hasXz ? "xz" : "none" };
}

function payloadKindFor(payload: Uint8Array): NativePacketEncoding["payloadKind"] {
  if (payload.length === 0) return "empty";
  if (hasXzMagic(payload)) return "xz";
  if (looksLikeXml(payload)) return "xml";
  return isAsciiPayload(payload) ? "ascii" : "binary";
}

function encodingFor(type: number, payload: Uint8Array): NativePacketEncoding {
  const payloadKind = payloadKindFor(payload);
  const nodeFacts = type === 0x0b ? parseNodeSpanFacts(payload) : null;
  return {
    payloadKind,
    compression: payloadKind === "xz" ? "xz" : "none",
    nestedSpanTypes: nodeFacts?.types ?? [],
    nestedCompression: nodeFacts?.compression ?? "not-applicable",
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

function matchesRetainedBlock(entry: Record<string, unknown>, packet: ParsedPacket): boolean {
  if (entry["type"] !== packet.type || typeof entry["payloadBase64"] !== "string") {
    return false;
  }
  try {
    const bytes = base64ToBytes(entry["payloadBase64"]);
    return (
      bytes.length === packet.payload.length && sha256Bytes(bytes) === sha256Bytes(packet.payload)
    );
  } catch {
    return false;
  }
}

interface BuiltPacketInventory {
  readonly packets: readonly NativePacketRecord[];
  readonly order: readonly string[];
}

function buildPacketInventory(
  parsed: readonly ParsedPacket[],
  document: MoleculeDocument,
): BuiltPacketInventory {
  const retained = retainedBlockEntries(document);
  let retainedIndex = 0;
  const occurrences = new Map<number, number>();
  const packets: NativePacketRecord[] = [];
  for (const [ordinal, packet] of parsed.entries()) {
    const occurrence = occurrences.get(packet.type) ?? 0;
    occurrences.set(packet.type, occurrence + 1);
    let blockIndex: number | null = null;
    if (packet.type !== 0x09) {
      const candidate = retained[retainedIndex];
      if (candidate !== undefined && matchesRetainedBlock(candidate, packet)) {
        blockIndex = retainedIndex;
      }
      retainedIndex += 1;
    }
    const recordId = packetRecordId(packet.type, occurrence);
    const nodeId =
      packet.type === 0x0b && packet.payload.length >= 4
        ? String(readBigUint32(packet.payload, 0))
        : null;
    packets.push({
      recordId,
      type: packet.type,
      typeHex: `0x${packet.type.toString(16).padStart(2, "0")}`,
      role: roleFor(packet.type),
      label: labelFor(packet.type),
      occurrence,
      ordinal,
      location: {
        offset: packet.offset,
        headerLength: packet.headerLength,
        payloadOffset: packet.payloadOffset,
        payloadLength: packet.payload.length,
        endOffset: packet.payloadOffset + packet.payload.length,
      },
      payloadRef: {
        kind: blockIndex === null ? "source-slice" : "retained-metadata-block",
        blockIndex,
        sourceOffset: packet.payloadOffset,
        byteLength: packet.payload.length,
        sha256: sha256Bytes(packet.payload),
      },
      encoding: encodingFor(packet.type, packet.payload),
      retainedBlockIndex: blockIndex,
      nativeNodeId: nodeId,
    });
  }
  return { packets, order: packets.map((packet) => packet.recordId) };
}

function nodeBindingsFor(packets: readonly NativePacketRecord[]): {
  readonly bindings: readonly NativeNodePacketBinding[];
  readonly duplicates: readonly string[];
} {
  const byNodeId = new Map<string, string[]>();
  for (const packet of packets) {
    if (packet.role !== "history-node" || packet.nativeNodeId === null) continue;
    const list = byNodeId.get(packet.nativeNodeId) ?? [];
    list.push(packet.recordId);
    byNodeId.set(packet.nativeNodeId, list);
  }
  const duplicates = [...byNodeId.entries()]
    .filter(([, records]) => records.length > 1)
    .map(([nodeId]) => nodeId)
    .sort();
  const duplicateSet = new Set(duplicates);
  const bindings = packets
    .filter((packet) => packet.role === "history-node")
    .map((packet) => ({
      recordId: packet.recordId,
      nodeId: packet.nativeNodeId,
      duplicate: packet.nativeNodeId !== null && duplicateSet.has(packet.nativeNodeId),
    }));
  return { bindings, duplicates };
}

function directNativeNodeId(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  if (typeof value === "string" && /^\d+$/u.test(value)) return value;
  return null;
}

function eventNativeNodeId(event: HistoryEvent): string | null {
  const parameters = asRecord(event.operation.parameters);
  const snapgene = asRecord(parameters?.["snapgene"]);
  const direct = directNativeNodeId(snapgene?.["nodeId"]);
  if (direct !== null) return direct;
  const attributes = asRecord(snapgene?.["attributes"]);
  const attributeId = directNativeNodeId(attributes?.["ID"]);
  if (attributeId !== null) return attributeId;
  const match = /^snapgene:native:event:(\d+)$/u.exec(event.id);
  return match?.[1] ?? null;
}

function eventAttributes(event: HistoryEvent): Record<string, unknown> {
  const parameters = asRecord(event.operation.parameters);
  const snapgene = asRecord(parameters?.["snapgene"]);
  return asRecord(snapgene?.["attributes"]) ?? {};
}

function parseIntegerAttribute(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d+$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function topologyFromAttribute(value: unknown): "linear" | "circular" | null {
  if (value === "1") return "circular";
  if (value === "0") return "linear";
  return null;
}

function strandednessFromAttribute(value: unknown): "single" | "double" | null {
  if (value === "single" || value === "double") return value;
  return null;
}

function operationRecordedFrom(attributes: Record<string, unknown>): boolean {
  const operation = attributes["operation"];
  if (typeof operation === "string" && operation.length > 0 && operation !== "invalid") {
    return true;
  }
  const name = attributes["name"];
  return typeof name === "string" && name.length > 0;
}

interface HistoryInventoryResult {
  readonly inventory: NativeHistoryInventory;
  readonly eventsByNativeId: ReadonlyMap<string, HistoryEvent>;
  readonly statesById: ReadonlyMap<string, HistoryState>;
}

function stateAvailability(
  state: HistoryState | undefined,
): NativeHistoryNodeInventory["snapshotAvailability"] {
  if (state === undefined) return "unknown";
  if (state.kind === "snapshot") {
    return state.availability === "available" ? "available" : "unavailable";
  }
  return "unknown";
}

interface HistoryNodeMappings {
  readonly eventsByNativeId: Map<string, HistoryEvent>;
  readonly eventIdByNative: Map<string, string>;
  readonly statesById: Map<string, HistoryState>;
  readonly packetByNodeId: Map<string, string>;
}

function historyNodeMappings(context: {
  readonly history: HistoryGraph | null;
  readonly bindings: readonly NativeNodePacketBinding[];
}): HistoryNodeMappings {
  const eventsByNativeId = new Map<string, HistoryEvent>();
  const eventIdByNative = new Map<string, string>();
  const statesById = new Map<string, HistoryState>();
  const packetByNodeId = new Map<string, string>();
  for (const binding of context.bindings) {
    if (binding.nodeId !== null && !packetByNodeId.has(binding.nodeId)) {
      packetByNodeId.set(binding.nodeId, binding.recordId);
    }
  }
  if (context.history === null) {
    return { eventsByNativeId, eventIdByNative, statesById, packetByNodeId };
  }
  for (const state of context.history.states) {
    statesById.set(state.stateId, state);
  }
  for (const event of context.history.events) {
    const nativeId = eventNativeNodeId(event);
    if (nativeId !== null && !eventsByNativeId.has(nativeId)) {
      eventsByNativeId.set(nativeId, event);
      eventIdByNative.set(event.id, nativeId);
    }
  }
  return { eventsByNativeId, eventIdByNative, statesById, packetByNodeId };
}

function nativeIdForEvent(
  eventId: string,
  mappings: HistoryNodeMappings,
  events: readonly HistoryEvent[],
): string {
  const direct = mappings.eventIdByNative.get(eventId);
  if (direct !== undefined) return direct;
  const event = events.find((candidate) => candidate.id === eventId);
  return event === undefined ? eventId : (eventNativeNodeId(event) ?? eventId);
}

function mapEventNativeIds(
  eventIds: readonly string[],
  mappings: HistoryNodeMappings,
  events: readonly HistoryEvent[],
): readonly string[] {
  return eventIds.map((id) => nativeIdForEvent(id, mappings, events));
}

function historyNodeEntry(
  nativeNodeId: string,
  event: HistoryEvent,
  history: HistoryGraph,
  mappings: HistoryNodeMappings,
  treePacketRecordId: string | null,
): {
  readonly node: NativeHistoryNodeInventory;
  readonly association: NativeHistoryAssociation | null;
} {
  const attributes = eventAttributes(event);
  const outputStateId = event.outputStateIds[0] ?? null;
  const state = outputStateId === null ? undefined : mappings.statesById.get(outputStateId);
  const availability = stateAvailability(state);
  const snapshotPacketRecordId = mappings.packetByNodeId.get(nativeNodeId) ?? null;
  const node: NativeHistoryNodeInventory = {
    nativeNodeId,
    eventId: event.id,
    stateId: outputStateId,
    parentNodeIds: mapEventNativeIds(event.parents, mappings, history.events),
    childNodeIds: mapEventNativeIds(event.children, mappings, history.events),
    operationRecorded: operationRecordedFrom(attributes),
    seqLen: parseIntegerAttribute(attributes["seqLen"]),
    topology: topologyFromAttribute(attributes["circular"]),
    strandedness: strandednessFromAttribute(attributes["strandedness"]),
    snapshotPacketRecordId,
    snapshotAvailability: availability,
  };
  const association =
    treePacketRecordId === null
      ? null
      : {
          nativeNodeId,
          eventId: event.id,
          stateId: outputStateId,
          treePacketRecordId,
          snapshotPacketRecordId,
          availability,
        };
  return { node, association };
}

function buildHistoryNodes(context: {
  readonly history: HistoryGraph | null;
  readonly treeIds: readonly string[];
  readonly bindings: readonly NativeNodePacketBinding[];
  readonly packets: readonly NativePacketRecord[];
}): {
  readonly nodes: readonly NativeHistoryNodeInventory[];
  readonly associations: readonly NativeHistoryAssociation[];
  readonly currentNodeId: string | null;
  readonly rootNodeId: string | null;
  readonly eventsByNativeId: ReadonlyMap<string, HistoryEvent>;
  readonly statesById: ReadonlyMap<string, HistoryState>;
} {
  const mappings = historyNodeMappings(context);
  if (context.history === null) {
    return {
      nodes: [],
      associations: [],
      currentNodeId: null,
      rootNodeId: null,
      eventsByNativeId: mappings.eventsByNativeId,
      statesById: mappings.statesById,
    };
  }
  const history = context.history;
  const treePacketRecordId = context.treeIds[0] ?? null;
  const nodes: NativeHistoryNodeInventory[] = [];
  const associations: NativeHistoryAssociation[] = [];
  const ordered = [...mappings.eventsByNativeId.entries()].sort((left, right) =>
    left[0].localeCompare(right[0], undefined, { numeric: true }),
  );
  for (const [nativeNodeId, event] of ordered) {
    const entry = historyNodeEntry(nativeNodeId, event, history, mappings, treePacketRecordId);
    nodes.push(entry.node);
    if (entry.association !== null) associations.push(entry.association);
  }
  const currentEvent = history.events.find((event) => event.id === history.currentEventId);
  const rootEvent = history.events.find((event) => event.parents.length === 0);
  return {
    nodes,
    associations,
    currentNodeId: currentEvent === undefined ? null : eventNativeNodeId(currentEvent),
    rootNodeId: rootEvent === undefined ? null : eventNativeNodeId(rootEvent),
    eventsByNativeId: mappings.eventsByNativeId,
    statesById: mappings.statesById,
  };
}

function historyStatusFrom(
  treeIds: readonly string[],
  nodeIds: readonly string[],
  history: HistoryGraph | null,
  decodeDiagnostics: readonly Diagnostic[],
): NativeHistoryStatus {
  if (treeIds.length === 0 && nodeIds.length === 0) return "absent";
  if (treeIds.length === 0 && nodeIds.length > 0) return "legacy-opaque";
  if (treeIds.length > 1) return "unsupported";
  if (history !== null) return "valid";
  const errors = decodeDiagnostics.filter((entry) => entry.severity === "error");
  const unsupported = errors.some(
    (entry) =>
      entry.code.includes("unsupported") ||
      entry.code.includes("multiple-packets") ||
      entry.code.includes("native-unsupported") ||
      entry.code.includes("too-large") ||
      entry.code.includes("too-many-nodes"),
  );
  if (unsupported) return "unsupported";
  return "malformed";
}

function decodeSourceHistory(
  document: MoleculeDocument,
  supplied: HistoryGraph | null,
): CodecResult<HistoryGraph | null> {
  const branch = supplied?.branches.length === 1 ? supplied.branches[0] : undefined;
  return decodeSnapgeneNativeDocumentHistory(
    document,
    branch === undefined ? {} : { branchName: branch.name },
  );
}

function sourceHistoryMismatch(): CodecResult<never> {
  return fail([
    diagnostic(
      "native-preservation.source-history-mismatch",
      "$.history",
      "Supplied History graph does not match the History decoded from source bytes",
    ),
  ]);
}

function parseHistoryForContext(
  input: CreateNativePreservationContextInput,
  document: MoleculeDocument,
): CodecResult<{
  readonly history: HistoryGraph | null;
  readonly diagnostics: readonly Diagnostic[];
}> {
  const hasSupplied = input.history !== undefined;
  let supplied: HistoryGraph | null = null;
  if (input.history !== undefined && input.history !== null) {
    const parsed = parseHistoryGraph(input.history);
    if (!parsed.ok) return fail(parsed.diagnostics);
    supplied = parsed.value;
  }
  const decoded = decodeSourceHistory(document, supplied);
  if (!decoded.ok) {
    if (supplied !== null) return sourceHistoryMismatch();
    return succeed({
      history: null,
      diagnostics: input.decodeDiagnostics ?? decoded.diagnostics,
    });
  }
  if (hasSupplied && stableJson(decoded.value) !== stableJson(supplied)) {
    return sourceHistoryMismatch();
  }
  return succeed({
    history: decoded.value,
    diagnostics: input.decodeDiagnostics ?? decoded.diagnostics,
  });
}

function buildHistoryInventory(
  packets: readonly NativePacketRecord[],
  history: HistoryGraph | null,
  diagnostics: readonly Diagnostic[],
): HistoryInventoryResult {
  const treeIds = packets
    .filter((packet) => packet.role === "history-tree")
    .map((packet) => packet.recordId);
  const nodeIds = packets
    .filter((packet) => packet.role === "history-node")
    .map((packet) => packet.recordId);
  const { bindings, duplicates } = nodeBindingsFor(packets);
  const presence = treeIds.length === 0 && nodeIds.length === 0 ? "absent" : "present";
  const status = historyStatusFrom(treeIds, nodeIds, history, diagnostics);
  const built = buildHistoryNodes({ history, treeIds, bindings, packets });
  const inventory: NativeHistoryInventory = {
    presence,
    status,
    treePacketRecordIds: treeIds,
    nodePacketRecordIds: nodeIds,
    nodePacketBindings: bindings,
    duplicateNodePacketIds: duplicates,
    currentNodeId: built.currentNodeId,
    rootNodeId: built.rootNodeId,
    nodes: built.nodes,
    associations: built.associations,
    diagnostics: diagnostics.filter(
      (entry) => entry.severity === "error" || entry.code.startsWith("codec.history."),
    ),
  };
  return {
    inventory,
    eventsByNativeId: built.eventsByNativeId,
    statesById: built.statesById,
  };
}

function digestOrNull(value: unknown): { readonly digest: string; readonly bytes: number } {
  const text = typeof value === "string" ? value : stableJson(value);
  return { digest: sha256String(text), bytes: new TextEncoder().encode(text).length };
}

function addUnknownRecord(
  records: NativeUnknownMetadataRecord[],
  record: Omit<NativeUnknownMetadataRecord, "recordId"> & { readonly suffix: string },
): void {
  records.push({
    recordId: `native-metadata:${record.kind}:${record.suffix}`,
    kind: record.kind,
    ownerRecordId: record.ownerRecordId,
    sourcePath: record.sourcePath,
    count: record.count,
    byteLength: record.byteLength,
    sha256: record.sha256,
    detail: record.detail,
  });
}

function addPacketUnknowns(
  records: NativeUnknownMetadataRecord[],
  packets: readonly NativePacketRecord[],
): void {
  for (const packet of packets) {
    if (packet.role !== "unknown") continue;
    addUnknownRecord(records, {
      suffix: packet.recordId,
      kind: "unknown-packet",
      ownerRecordId: packet.recordId,
      sourcePath: `$.packets[${String(packet.ordinal)}]`,
      count: 1,
      byteLength: packet.payloadRef.byteLength,
      sha256: packet.payloadRef.sha256,
      detail: `Unknown packet type ${packet.typeHex} (${packet.label}) retained`,
    });
  }
}

function addStringArrayUnknowns(
  records: NativeUnknownMetadataRecord[],
  entries: readonly string[],
  kind: "unmapped-feature" | "unmapped-primer" | "notes-extra",
  sourcePath: string,
): void {
  entries.forEach((entry, index) => {
    const digest = digestOrNull(entry);
    addUnknownRecord(records, {
      suffix: `${kind}:${String(index)}`,
      kind,
      ownerRecordId: null,
      sourcePath: `${sourcePath}[${String(index)}]`,
      count: 1,
      byteLength: digest.bytes,
      sha256: digest.digest,
      detail: `${entries.length} retained entry at index ${String(index)}`,
    });
  });
}

function addFeatureUnknowns(
  records: NativeUnknownMetadataRecord[],
  document: MoleculeDocument,
): void {
  for (const feature of document.features) {
    const metadata = asRecord(feature.metadata["snapgene"]);
    const attributes = asRecord(metadata?.["attributes"]);
    const attributeKeys = Object.keys(attributes ?? {});
    if (attributeKeys.length > 0) {
      const digest = digestOrNull(attributes);
      addUnknownRecord(records, {
        suffix: `feature-attr:${feature.id}`,
        kind: "feature-unknown-attribute",
        ownerRecordId: `feature:${feature.id}`,
        sourcePath: `$.features[${JSON.stringify(feature.id)}].metadata.snapgene.attributes`,
        count: attributeKeys.length,
        byteLength: digest.bytes,
        sha256: digest.digest,
        detail: `Unknown feature attributes retained: ${attributeKeys.sort().join(", ")}`,
      });
    }
    const rawChildren = Array.isArray(metadata?.["rawChildren"]) ? metadata["rawChildren"] : [];
    rawChildren.forEach((child, index) => {
      if (typeof child !== "string") return;
      const digest = digestOrNull(child);
      addUnknownRecord(records, {
        suffix: `feature-raw:${feature.id}:${String(index)}`,
        kind: "feature-raw-child",
        ownerRecordId: `feature:${feature.id}`,
        sourcePath: `$.features[${JSON.stringify(feature.id)}].metadata.snapgene.rawChildren[${String(index)}]`,
        count: 1,
        byteLength: digest.bytes,
        sha256: digest.digest,
        detail: "Unknown feature child XML retained verbatim",
      });
    });
  }
}

function addPrimerUnknowns(
  records: NativeUnknownMetadataRecord[],
  document: MoleculeDocument,
): void {
  for (const primer of document.primers) {
    const metadata = asRecord(primer.metadata["snapgene"]);
    const attributes = asRecord(metadata?.["attributes"]);
    const attributeKeys = Object.keys(attributes ?? {});
    if (attributeKeys.length > 0) {
      const digest = digestOrNull(attributes);
      addUnknownRecord(records, {
        suffix: `primer-attr:${primer.id}`,
        kind: "primer-unknown-attribute",
        ownerRecordId: `primer:${primer.id}`,
        sourcePath: `$.primers[${JSON.stringify(primer.id)}].metadata.snapgene.attributes`,
        count: attributeKeys.length,
        byteLength: digest.bytes,
        sha256: digest.digest,
        detail: `Unknown primer attributes retained: ${attributeKeys.sort().join(", ")}`,
      });
    }
    const rawXml = metadata?.["rawXml"];
    if (typeof rawXml === "string") {
      const digest = digestOrNull(rawXml);
      addUnknownRecord(records, {
        suffix: `primer-raw:${primer.id}`,
        kind: "primer-raw-xml",
        ownerRecordId: `primer:${primer.id}`,
        sourcePath: `$.primers[${JSON.stringify(primer.id)}].metadata.snapgene.rawXml`,
        count: 1,
        byteLength: digest.bytes,
        sha256: digest.digest,
        detail: "Primer element XML retained verbatim",
      });
    }
  }
}

function stringArrayField(record: Record<string, unknown> | null, key: string): readonly string[] {
  const value = record?.[key];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function addForeignDocumentUnknowns(
  records: NativeUnknownMetadataRecord[],
  document: MoleculeDocument,
): void {
  for (const key of Object.keys(document.metadata).sort()) {
    if (key === "snapgene" || key === "properties" || key === NATIVE_PRESERVATION_METADATA_FIELD) {
      continue;
    }
    const digest = digestOrNull(document.metadata[key]);
    addUnknownRecord(records, {
      suffix: `document-meta:${key}`,
      kind: "foreign-document-metadata",
      ownerRecordId: "document:primary",
      sourcePath: `$.metadata[${JSON.stringify(key)}]`,
      count: 1,
      byteLength: digest.bytes,
      sha256: digest.digest,
      detail: `Foreign document metadata key ${JSON.stringify(key)} retained in project metadata`,
    });
  }
}

function addDocumentUnknowns(
  records: NativeUnknownMetadataRecord[],
  document: MoleculeDocument,
): void {
  addForeignDocumentUnknowns(records, document);
  const snapgene = asRecord(document.metadata["snapgene"]);
  const notes = asRecord(snapgene?.["notes"]);
  addStringArrayUnknowns(
    records,
    stringArrayField(notes, "extras"),
    "notes-extra",
    "$.metadata.snapgene.notes.extras",
  );
  addStringArrayUnknowns(
    records,
    stringArrayField(snapgene, "unmappedFeatures"),
    "unmapped-feature",
    "$.metadata.snapgene.unmappedFeatures",
  );
  addStringArrayUnknowns(
    records,
    stringArrayField(snapgene, "unmappedPrimers"),
    "unmapped-primer",
    "$.metadata.snapgene.unmappedPrimers",
  );
}

function unrepresentedSections(diagnostics: readonly Diagnostic[]): readonly string[] {
  const sections = new Set<string>();
  for (const entry of diagnostics) {
    if (entry.code !== "codec.history.native-tree-section-unrepresented") continue;
    const match = /sections (.+) are not represented/u.exec(entry.message);
    if (match?.[1] === undefined) continue;
    for (const section of match[1].split(",")) {
      const trimmed = section.trim();
      if (trimmed.length > 0) sections.add(trimmed);
    }
  }
  return [...sections].sort();
}

function addHistoryUnknowns(
  records: NativeUnknownMetadataRecord[],
  history: HistoryGraph | null,
  diagnostics: readonly Diagnostic[],
  treeRecordId: string | null,
): void {
  for (const section of unrepresentedSections(diagnostics)) {
    addUnknownRecord(records, {
      suffix: `tree-section:${section}`,
      kind: "history-unrepresented-section",
      ownerRecordId: treeRecordId,
      sourcePath: "$.history.tree",
      count: 1,
      byteLength: null,
      sha256: sha256String(section),
      detail: `History tree section ${section} is not represented in History v2`,
    });
  }
  if (history === null) return;
  history.events.forEach((event, eventIndex) => {
    const attributes = eventAttributes(event);
    const unknownKeys = Object.keys(attributes)
      .filter((key) => !KNOWN_NODE_ATTRIBUTES.has(key))
      .sort();
    if (unknownKeys.length > 0) {
      const digest = digestOrNull(
        Object.fromEntries(unknownKeys.map((key) => [key, attributes[key]])),
      );
      addUnknownRecord(records, {
        suffix: `node-attr:${event.id}`,
        kind: "history-node-attribute",
        ownerRecordId: treeRecordId,
        sourcePath: `$.history.events[${String(eventIndex)}].operation.parameters.snapgene.attributes`,
        count: unknownKeys.length,
        byteLength: digest.bytes,
        sha256: digest.digest,
        detail: `Unknown history node attributes retained: ${unknownKeys.join(", ")}`,
      });
    }
    event.legacyBlocks.forEach((block, blockIndex) => {
      const digest = digestOrNull(block.payload);
      const kind =
        block.blockType === "snapgene-native-history-node-span"
          ? "history-node-span"
          : "history-tree-element";
      addUnknownRecord(records, {
        suffix: `${kind}:${event.id}:${String(blockIndex)}`,
        kind,
        ownerRecordId: treeRecordId,
        sourcePath: `$.history.events[${String(eventIndex)}].legacyBlocks[${String(blockIndex)}]`,
        count: 1,
        byteLength: digest.bytes,
        sha256: digest.digest,
        detail: `History ${block.blockType} retained verbatim for node ${event.id}`,
      });
    });
  });
}

function buildUnknownMetadata(
  packets: readonly NativePacketRecord[],
  document: MoleculeDocument,
  history: HistoryGraph | null,
  diagnostics: readonly Diagnostic[],
  treeRecordId: string | null,
): NativeUnknownMetadataInventory {
  const records: NativeUnknownMetadataRecord[] = [];
  addPacketUnknowns(records, packets);
  addDocumentUnknowns(records, document);
  addFeatureUnknowns(records, document);
  addPrimerUnknowns(records, document);
  addHistoryUnknowns(records, history, diagnostics, treeRecordId);
  return { records };
}

function addProvenance(
  entries: NativeIdentityMappingEntry[],
  entry: Omit<NativeIdentityMappingEntry, "provenanceId">,
): void {
  entries.push({
    provenanceId: `native-provenance:${String(entries.length)}:${entry.subjectKind}`,
    ...entry,
  });
}

function featureProvenance(document: MoleculeDocument): NativeIdentityMappingEntry[] {
  const entries: NativeIdentityMappingEntry[] = [];
  for (const feature of document.features) {
    const snapgene = asRecord(feature.metadata["snapgene"]);
    const nativeId = snapgene?.["recentId"] ?? null;
    const recorded = typeof nativeId === "string" && nativeId.length > 0;
    addProvenance(entries, {
      subjectKind: "feature",
      recordId: `feature:${feature.id}`,
      nativeId: recorded ? `recentID:${nativeId}` : null,
      applicationId: feature.id,
      provenance: recorded ? "recorded" : "derived",
      identityBasis: recorded ? "native-recent-id" : "application-id",
      detail: recorded
        ? "feature recentID mapped to application feature ID"
        : "feature has no recentID; application feature ID is index-derived",
    });
  }
  return entries;
}

function primerProvenance(document: MoleculeDocument): NativeIdentityMappingEntry[] {
  const entries: NativeIdentityMappingEntry[] = [];
  for (const primer of document.primers) {
    const snapgene = asRecord(primer.metadata["snapgene"]);
    const nativeId = snapgene?.["recentId"];
    const recorded = typeof nativeId === "string" && nativeId.length > 0;
    addProvenance(entries, {
      subjectKind: "primer",
      recordId: `primer:${primer.id}`,
      nativeId: recorded ? `recentID:${nativeId}` : null,
      applicationId: primer.id,
      provenance: recorded ? "recorded" : "derived",
      identityBasis: recorded ? "native-recent-id" : "application-id",
      detail: recorded
        ? "primer recentID mapped to application primer ID"
        : "primer has no recentID; application primer ID is index-derived",
    });
  }
  return entries;
}

function stateProvenanceValue(state: HistoryState | undefined): NativeSemanticProvenance {
  if (state?.kind === "snapshot" && state.availability === "available") return "recorded";
  if (state?.kind === "snapshot" && state.availability === "unavailable") return "unavailable";
  return "unknown";
}

function eventProvenanceEntry(
  entries: NativeIdentityMappingEntry[],
  nativeId: string,
  event: HistoryEvent,
): void {
  addProvenance(entries, {
    subjectKind: "history-event",
    recordId: null,
    nativeId: `native-node:${nativeId}`,
    applicationId: event.id,
    provenance: "recorded",
    identityBasis: "native-node-id",
    detail: "native history node ID mapped to application event ID",
  });
  const recorded = operationRecordedFrom(eventAttributes(event));
  addProvenance(entries, {
    subjectKind: "history-operation",
    recordId: null,
    nativeId: `native-node:${nativeId}`,
    applicationId: event.id,
    provenance: recorded ? "recorded" : "application-generated-default",
    identityBasis: "native-node-id",
    detail: recorded
      ? "recorded operation or node name maps to event display label"
      : "operation and name are absent; display label is an application fallback",
  });
}

function historyProvenance(
  history: HistoryGraph | null,
  nodesById: ReadonlyMap<string, HistoryEvent>,
  statesById: ReadonlyMap<string, HistoryState>,
): NativeIdentityMappingEntry[] {
  if (history === null) return [];
  const entries: NativeIdentityMappingEntry[] = [];
  for (const [nativeId, event] of nodesById) {
    eventProvenanceEntry(entries, nativeId, event);
    const stateId = event.outputStateIds[0] ?? null;
    const state = stateId === null ? undefined : statesById.get(stateId);
    addProvenance(entries, {
      subjectKind: "history-state",
      recordId: null,
      nativeId: `native-node:${nativeId}`,
      applicationId: stateId,
      provenance: stateProvenanceValue(state),
      identityBasis: "native-node-id",
      detail: "native history node ID mapped to application state ID",
    });
    if (state?.kind === "snapshot" && state.availability === "available") {
      addSnapshotFieldProvenance(entries, state, nativeId);
    }
  }
  return entries;
}

function provenanceText(value: unknown): string {
  return typeof value === "string" && value.length > 0 ? value : "unrecorded";
}

function snapshotCookieProvenance(value: unknown): NativeSemanticProvenance {
  if (value === "synthetic-default") return "application-generated-default";
  return value === "enclosing-document" ? "inherited" : "unknown";
}

function addSnapshotCookieProvenance(
  entries: NativeIdentityMappingEntry[],
  cookie: Record<string, unknown>,
  stateId: string,
  nativeId: string,
): void {
  for (const field of ["fileType", "exportVersion", "importVersion"]) {
    const source = cookie[field];
    addProvenance(entries, {
      subjectKind: "history-field",
      recordId: null,
      nativeId: `native-node:${nativeId}`,
      applicationId: `${stateId}:cookie.${field}`,
      provenance: snapshotCookieProvenance(source),
      identityBasis: "native-node-id",
      detail: `snapshot cookie ${field} provenance is ${provenanceText(source)}`,
    });
  }
}

function addSnapshotFieldProvenance(
  entries: NativeIdentityMappingEntry[],
  state: Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "available" }>,
  nativeId: string,
): void {
  const snapgene = asRecord(state.document.metadata["snapgene"]);
  const snapshotProvenance = asRecord(snapgene?.["snapshotProvenance"]);
  if (snapshotProvenance === null) {
    addProvenance(entries, {
      subjectKind: "history-field",
      recordId: null,
      nativeId: `native-node:${nativeId}`,
      applicationId: state.stateId,
      provenance: "inherited",
      identityBasis: "native-node-id",
      detail:
        "snapshot fields inherit the enclosing document without recorded alternative provenance",
    });
    return;
  }
  const cookie = asRecord(snapshotProvenance["cookie"]);
  if (cookie !== null) {
    addSnapshotCookieProvenance(entries, cookie, state.stateId, nativeId);
  }
  const methylation = snapshotProvenance["methylation"];
  addProvenance(entries, {
    subjectKind: "history-field",
    recordId: null,
    nativeId: `native-node:${nativeId}`,
    applicationId: `${state.stateId}:methylation`,
    provenance:
      methylation === "nested-historical"
        ? "recorded"
        : methylation === "inherited-current-document"
          ? "inherited"
          : "unknown",
    identityBasis: "native-node-id",
    detail: `snapshot methylation provenance is ${provenanceText(methylation)}`,
  });
}

function buildProvenance(context: {
  readonly packets: readonly NativePacketRecord[];
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
  readonly eventsByNativeId: ReadonlyMap<string, HistoryEvent>;
  readonly statesById: ReadonlyMap<string, HistoryState>;
  readonly unknown: NativeUnknownMetadataInventory;
}): readonly NativeIdentityMappingEntry[] {
  const entries: NativeIdentityMappingEntry[] = [];
  addProvenance(entries, {
    subjectKind: "container",
    recordId: null,
    nativeId: "snapgene-container",
    applicationId: null,
    provenance: "recorded",
    identityBasis: "application-id",
    detail: "container source identity is the SHA-256 content digest of recorded bytes",
  });
  addProvenance(entries, {
    subjectKind: "document",
    recordId: "document:primary",
    nativeId: null,
    applicationId: context.document.documentId,
    provenance: "application-generated-default",
    identityBasis: "application-id",
    detail: "document identity is supplied by the application, not the native container",
  });
  for (const packet of context.packets) {
    addProvenance(entries, {
      subjectKind: "packet",
      recordId: packet.recordId,
      nativeId: `${packet.typeHex}:${String(packet.occurrence)}`,
      applicationId: null,
      provenance: "recorded",
      identityBasis: "native-packet-order",
      detail: `packet occurrence recorded at ordinal ${String(packet.ordinal)}`,
    });
  }
  entries.push(...featureProvenance(context.document));
  entries.push(...primerProvenance(context.document));
  entries.push(...historyProvenance(context.history, context.eventsByNativeId, context.statesById));
  for (const unknown of context.unknown.records) {
    addProvenance(entries, {
      subjectKind: "unknown-metadata",
      recordId: unknown.recordId,
      nativeId: null,
      applicationId: null,
      provenance: unknown.kind === "primer-raw-xml" ? "derived" : "unknown",
      identityBasis: "unavailable",
      detail: `unknown metadata kind ${unknown.kind} is retained without inferred semantics`,
    });
  }
  return entries;
}

function dedupeDiagnostics(diagnostics: readonly Diagnostic[]): readonly Diagnostic[] {
  const seen = new Set<string>();
  const output: Diagnostic[] = [];
  for (const entry of diagnostics) {
    const key = `${entry.code}\u0000${entry.path}\u0000${entry.message}\u0000${entry.severity}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(entry);
  }
  return output;
}

function contextInputDiagnostics(
  input: CreateNativePreservationContextInput,
  decodeDiagnostics: readonly Diagnostic[],
): readonly Diagnostic[] {
  return dedupeDiagnostics([...(input.diagnostics ?? []), ...decodeDiagnostics]).filter(
    (entry) => entry.severity === "warning",
  );
}

function treeRootDependencyIssues(
  core: CoreContext,
  imported: MoleculeDocument,
  current: MoleculeDocument,
): { readonly reasonCodes: readonly string[]; readonly recordIds: readonly string[] } {
  const currentNodeId = core.nativeHistory.currentNodeId;
  const rootNode = core.nativeHistory.nodes.find(
    (node) => node.nativeNodeId === (currentNodeId ?? core.nativeHistory.rootNodeId),
  );
  if (rootNode === undefined) {
    return {
      reasonCodes: [NATIVE_REASON_CODES.historyDependencyUnknown],
      recordIds: core.nativeHistory.treePacketRecordIds,
    };
  }
  const changed =
    rootNode.seqLen !== null && rootNode.seqLen !== current.residues.length
      ? true
      : rootNode.topology !== null && rootNode.topology !== current.topology
        ? true
        : rootNode.strandedness !== null && rootNode.strandedness !== current.strandedness
          ? true
          : stableJson(imported.methylation) !== stableJson(current.methylation);
  if (!changed) {
    return { reasonCodes: [], recordIds: [] };
  }
  return {
    reasonCodes: [NATIVE_REASON_CODES.historyDependencyChanged],
    recordIds: [...core.nativeHistory.treePacketRecordIds, rootNode.snapshotPacketRecordId].filter(
      (recordId): recordId is string => recordId !== null,
    ),
  };
}

function currentSnapshotMatchesDocument(
  history: HistoryGraph,
  document: MoleculeDocument,
): boolean {
  const state = history.states.find((candidate) => candidate.stateId === history.currentStateId);
  return (
    state?.kind === "snapshot" &&
    state.availability === "available" &&
    semanticDocumentEqual(state.document, document)
  );
}

function documentsEqualExceptDescription(left: MoleculeDocument, right: MoleculeDocument): boolean {
  if (semanticDocumentEqual(left, right)) return true;
  const leftProperties = documentPropertiesFromMetadata(left.metadata);
  const rightProperties = documentPropertiesFromMetadata(right.metadata);
  const rightRawProperties = asRecord(right.metadata["properties"]);
  if (leftProperties === null || rightProperties === null || rightRawProperties === null) {
    return false;
  }
  const restoredRight: MoleculeDocument = {
    ...right,
    metadata: {
      ...right.metadata,
      properties: {
        ...rightRawProperties,
        description: leftProperties.description,
      },
    },
  };
  return semanticDocumentEqual(left, restoredRight);
}

function descriptionOnlyDocumentChange(
  imported: MoleculeDocument,
  current: MoleculeDocument,
): boolean {
  const importedProperties = documentPropertiesFromMetadata(imported.metadata);
  const currentProperties = documentPropertiesFromMetadata(current.metadata);
  if (
    importedProperties === null ||
    currentProperties === null ||
    importedProperties.description === currentProperties.description
  ) {
    return false;
  }
  return documentsEqualExceptDescription(imported, current);
}

function historyNeutralForDescriptionChange(
  imported: HistoryGraph,
  current: HistoryGraph,
): boolean {
  const importedState = imported.states.find((state) => state.stateId === imported.currentStateId);
  const currentState = current.states.find((state) => state.stateId === current.currentStateId);
  if (
    importedState?.kind !== "snapshot" ||
    importedState.availability !== "available" ||
    currentState?.kind !== "snapshot" ||
    currentState.availability !== "available"
  ) {
    return false;
  }
  const importedProperties = documentPropertiesFromMetadata(importedState.document.metadata);
  const currentRawProperties = asRecord(currentState.document.metadata["properties"]);
  if (importedProperties === null || currentRawProperties === null) return false;
  const restoredCurrent: HistoryGraph = {
    ...current,
    states: current.states.map((state) =>
      state.stateId === current.currentStateId
        ? {
            ...currentState,
            document: {
              ...currentState.document,
              metadata: {
                ...currentState.document.metadata,
                properties: {
                  ...currentRawProperties,
                  description: importedProperties.description,
                },
              },
            },
          }
        : state,
    ),
  };
  return semanticHistoryEqual(imported, restoredCurrent);
}

function historyNeutralDeltaReason(imported: HistoryGraph, current: HistoryGraph): string | null {
  if (
    imported.events.some((event) => event.legacyBlocks.length > 0) ||
    current.events.some((event) => event.legacyBlocks.length > 0)
  ) {
    return NATIVE_REASON_CODES.historyDependencyUnknown;
  }
  return historyNeutralForDescriptionChange(imported, current)
    ? null
    : NATIVE_REASON_CODES.changedHistory;
}

function historyNeutralContextReason(core: CoreContext): string | null {
  if (core.nativeHistory.status === "absent") {
    return NATIVE_REASON_CODES.absentHistory;
  }
  if (core.nativeHistory.status !== "valid") {
    return NATIVE_REASON_CODES.historyDependencyUnknown;
  }
  if (core.nativeHistory.duplicateNodePacketIds.length > 0) {
    return NATIVE_REASON_CODES.duplicateNativeId;
  }
  return null;
}

function historyNeutralReasonCodes(
  core: CoreContext,
  imported: NativeDocumentHistoryPair,
  current: NativeDocumentHistoryPair,
): { readonly neutral: boolean; readonly reasonCodes: readonly string[] } {
  const contextReason = historyNeutralContextReason(core);
  if (contextReason !== null) {
    return { neutral: false, reasonCodes: [contextReason] };
  }
  const importedHistory = imported.history;
  const currentHistory = current.history;
  if (importedHistory === null || currentHistory === null) {
    return { neutral: false, reasonCodes: [NATIVE_REASON_CODES.changedHistory] };
  }
  if (
    imported.document.documentId !== current.document.documentId ||
    importedHistory.documentId !== currentHistory.documentId
  ) {
    return { neutral: false, reasonCodes: [NATIVE_REASON_CODES.currentStateMismatch] };
  }
  if (!descriptionOnlyDocumentChange(imported.document, current.document)) {
    return { neutral: false, reasonCodes: [NATIVE_REASON_CODES.historyNeutralUnsupported] };
  }
  const historyDelta = historyNeutralDeltaReason(importedHistory, currentHistory);
  if (historyDelta !== null) return { neutral: false, reasonCodes: [historyDelta] };
  if (!currentSnapshotMatchesDocument(currentHistory, current.document)) {
    return { neutral: false, reasonCodes: [NATIVE_REASON_CODES.currentStateMismatch] };
  }
  return { neutral: true, reasonCodes: [] };
}

function preserve1DependencyIssues(
  core: CoreContext,
  imported: MoleculeDocument,
  current: MoleculeDocument,
): { readonly reasonCodes: readonly string[]; readonly recordIds: readonly string[] } {
  if (core.nativeHistory.status === "valid") {
    return treeRootDependencyIssues(core, imported, current);
  }
  if (core.nativeHistory.status === "absent") {
    return { reasonCodes: [], recordIds: [] };
  }
  return {
    reasonCodes: [NATIVE_REASON_CODES.historyDependencyUnknown],
    recordIds: [
      ...core.nativeHistory.treePacketRecordIds,
      ...core.nativeHistory.nodePacketRecordIds,
    ],
  };
}

function levelAssessment(
  level: NativePreservationLevel,
  status: NativeAssessmentStatus,
  reasonCodes: readonly string[],
  requiredEvidence: readonly string[],
  providedEvidence: readonly string[],
  affected: {
    readonly recordIds?: readonly string[];
    readonly eventIds?: readonly string[];
    readonly stateIds?: readonly string[];
  } = {},
): NativePreservationLevelAssessment {
  return {
    level,
    status,
    eligible: status === "SUPPORTED",
    reasonCodes,
    requiredEvidence,
    providedEvidence,
    affectedRecordIds: affected.recordIds ?? [],
    affectedEventIds: affected.eventIds ?? [],
    affectedStateIds: affected.stateIds ?? [],
  };
}

function unavailableLevel(
  level: NativePreservationLevel,
  freshness: NativeContextFreshness,
): NativePreservationLevelAssessment {
  return levelAssessment(level, "UNSUPPORTED", [...freshness.reasonCodes], [], []);
}

function preserve0Assessment(
  core: CoreContext,
  imported: NativeDocumentHistoryPair,
  current: NativeDocumentHistoryPair,
  freshness: NativeContextFreshness,
): NativePreservationLevelAssessment {
  if (!freshness.fresh) return unavailableLevel("PRESERVE-0", freshness);
  const unchangedDocument = semanticDocumentEqual(imported.document, current.document);
  const unchangedHistory = semanticHistoryEqual(imported.history, current.history);
  if (unchangedDocument && unchangedHistory) {
    return levelAssessment(
      "PRESERVE-0",
      "SUPPORTED",
      [NATIVE_REASON_CODES.unchanged],
      ["source-sha256", "unchanged-document", "unchanged-history", "packet-order-digest"],
      [
        `source-sha256:${core.source.contentDigest.value}`,
        `document-sha256:${nativeDocumentFingerprint(current.document)}`,
        `history-sha256:${nativeHistoryFingerprint(current.history) ?? "null"}`,
        `packet-order-digest:${core.source.encoding.packetOrderDigest}`,
      ],
    );
  }
  const reasons: string[] = [];
  if (!unchangedDocument) reasons.push(NATIVE_REASON_CODES.changedDocument);
  if (!unchangedHistory) reasons.push(NATIVE_REASON_CODES.changedHistory);
  return levelAssessment("PRESERVE-0", "UNSUPPORTED", reasons, [], []);
}

function preserve1Assessment(
  core: CoreContext,
  imported: NativeDocumentHistoryPair,
  current: NativeDocumentHistoryPair,
  freshness: NativeContextFreshness,
): NativePreservationLevelAssessment {
  if (!freshness.fresh) return unavailableLevel("PRESERVE-1", freshness);
  if (semanticDocumentEqual(imported.document, current.document)) {
    return levelAssessment("PRESERVE-1", "UNSUPPORTED", [NATIVE_REASON_CODES.unchanged], [], []);
  }
  const neutral = historyNeutralReasonCodes(core, imported, current);
  if (!neutral.neutral) {
    return levelAssessment("PRESERVE-1", "UNSUPPORTED", neutral.reasonCodes, [], [], {
      recordIds: [
        ...core.nativeHistory.treePacketRecordIds,
        ...core.nativeHistory.nodePacketRecordIds,
      ],
      eventIds: current.history?.events.map((event) => event.id) ?? [],
      stateIds: current.history?.states.map((state) => state.stateId) ?? [],
    });
  }
  const dependencyIssues = preserve1DependencyIssues(core, imported.document, current.document);
  if (dependencyIssues.reasonCodes.length > 0) {
    return levelAssessment("PRESERVE-1", "UNSUPPORTED", dependencyIssues.reasonCodes, [], [], {
      recordIds: dependencyIssues.recordIds,
    });
  }
  return levelAssessment(
    "PRESERVE-1",
    "SUPPORTED",
    [NATIVE_REASON_CODES.historyNeutral],
    ["changed-document-fingerprint", "history-unchanged", "dependency-closure"],
    [
      `document-sha256:${nativeDocumentFingerprint(current.document)}`,
      `history-sha256:${nativeHistoryFingerprint(current.history) ?? "null"}`,
      "dependency-validation:passed",
    ],
  );
}

interface ExtensionAnalysis {
  readonly supported: boolean;
  readonly reasonCodes: readonly string[];
  readonly affectedEventIds: readonly string[];
  readonly affectedStateIds: readonly string[];
  readonly newEventIds: readonly string[];
  readonly newStateIds: readonly string[];
  readonly matchedProfileIds: readonly string[];
}

function sameEventRecord(left: HistoryEvent, right: HistoryEvent): boolean {
  const { children: leftChildren, ...leftBase } = left;
  const { children: rightChildren, ...rightBase } = right;
  void leftChildren;
  void rightChildren;
  return stableJson(leftBase) === stableJson(rightBase);
}

function compareRetainedEvents(
  imported: HistoryGraph,
  current: HistoryGraph,
  reasons: string[],
  affectedEvents: string[],
): void {
  const currentById = new Map(current.events.map((event) => [event.id, event]));
  for (const event of imported.events) {
    const candidate = currentById.get(event.id);
    if (candidate === undefined) {
      reasons.push(NATIVE_REASON_CODES.priorRecordRemoved);
      affectedEvents.push(event.id);
      continue;
    }
    if (!sameEventRecord(event, candidate)) {
      reasons.push(NATIVE_REASON_CODES.priorRecordRewritten);
      affectedEvents.push(event.id);
      continue;
    }
    if (event.children.some((childId) => !candidate.children.includes(childId))) {
      reasons.push(NATIVE_REASON_CODES.priorRecordDependencyChanged);
      affectedEvents.push(event.id);
    }
  }
}

function compareRetainedStates(
  imported: HistoryGraph,
  current: HistoryGraph,
  reasons: string[],
  affectedStates: string[],
): void {
  const currentById = new Map(current.states.map((state) => [state.stateId, state]));
  for (const state of imported.states) {
    const candidate = currentById.get(state.stateId);
    if (candidate === undefined) {
      reasons.push(NATIVE_REASON_CODES.priorRecordRemoved);
      affectedStates.push(state.stateId);
      continue;
    }
    if (
      stableJson(normalizedStateForHash(state)) !== stableJson(normalizedStateForHash(candidate))
    ) {
      reasons.push(NATIVE_REASON_CODES.priorRecordRewritten);
      affectedStates.push(state.stateId);
    }
  }
}

function compareRetainedBranches(
  imported: HistoryGraph,
  current: HistoryGraph,
  allowedHeads: ReadonlySet<string>,
  reasons: string[],
): void {
  const currentById = new Map(current.branches.map((branch) => [branch.id, branch]));
  for (const branch of imported.branches) {
    const candidate = currentById.get(branch.id);
    if (candidate === undefined) {
      reasons.push(NATIVE_REASON_CODES.priorRecordRemoved);
      continue;
    }
    const sameBase = candidate.name === branch.name && candidate.createdAt === branch.createdAt;
    const sameHead =
      candidate.headEventId === branch.headEventId ||
      (branch.id === imported.currentBranchId && allowedHeads.has(candidate.headEventId));
    if (!sameBase || !sameHead) reasons.push(NATIVE_REASON_CODES.branchChanged);
  }
  if (current.branches.length !== imported.branches.length) {
    reasons.push(NATIVE_REASON_CODES.branchChanged);
  }
}

function findNextExtensionEvent(
  events: readonly HistoryEvent[],
  used: ReadonlySet<string>,
  parentEventId: string,
  parentStateId: string,
): HistoryEvent | undefined {
  return events.find(
    (event) =>
      !used.has(event.id) &&
      event.parents.length === 1 &&
      event.parents[0] === parentEventId &&
      event.inputs.length === 1 &&
      event.inputs[0]?.stateId === parentStateId,
  );
}

function validateNewEventBasics(
  event: HistoryEvent,
  imported: HistoryGraph,
  reasons: string[],
  affectedEvents: string[],
): void {
  if (event.legacyBlocks.length > 0 || event.operation.execution.kind === "root") {
    reasons.push(NATIVE_REASON_CODES.extensionUnsupported);
    affectedEvents.push(event.id);
  }
  if (event.branchId !== imported.currentBranchId) {
    reasons.push(NATIVE_REASON_CODES.branchChanged);
    affectedEvents.push(event.id);
  }
}

function validateNewEventOutput(
  event: HistoryEvent,
  currentStates: ReadonlyMap<string, HistoryState>,
  reasons: string[],
  affectedEvents: string[],
  affectedStates: string[],
): string | null {
  const outputStateId = event.outputStateIds[0] ?? null;
  const outputState = outputStateId === null ? undefined : currentStates.get(outputStateId);
  const valid =
    event.outputStateIds.length === 1 &&
    outputState !== undefined &&
    outputState.kind === "snapshot" &&
    outputState.availability === "available" &&
    outputState.revision === event.revision;
  if (valid) return outputStateId;
  reasons.push(NATIVE_REASON_CODES.extensionUnsupported);
  affectedEvents.push(event.id);
  if (outputStateId !== null) affectedStates.push(outputStateId);
  return outputStateId;
}

function extensionSelectorIssue(
  imported: HistoryGraph,
  current: HistoryGraph,
  lastEvent: HistoryEvent | undefined,
): boolean {
  const currentState = current.states.find((state) => state.stateId === current.currentStateId);
  return (
    current.currentBranchId !== imported.currentBranchId ||
    lastEvent === undefined ||
    current.currentEventId !== lastEvent.id ||
    current.currentStateId !== lastEvent.outputStateIds[0] ||
    currentState?.kind !== "snapshot" ||
    currentState.availability !== "available"
  );
}

function extensionEndpointIssue(
  imported: HistoryGraph,
  current: HistoryGraph,
  lastEvent: HistoryEvent | undefined,
  affectedStates: string[],
): boolean {
  const invalid = extensionSelectorIssue(imported, current, lastEvent);
  if (invalid && current.currentStateId !== "") affectedStates.push(current.currentStateId);
  const currentBranch = current.branches.find((branch) => branch.id === current.currentBranchId);
  const branchStale =
    currentBranch !== undefined &&
    lastEvent !== undefined &&
    currentBranch.headEventId !== lastEvent.id;
  return invalid || branchStale;
}

function availableSnapshotDocument(
  states: ReadonlyMap<string, HistoryState>,
  stateId: string,
): MoleculeDocument | null {
  const state = states.get(stateId);
  return state?.kind === "snapshot" && state.availability === "available" ? state.document : null;
}

function validateNewEventProfile(
  event: HistoryEvent,
  inputStateId: string,
  outputStateId: string | null,
  currentStates: ReadonlyMap<string, HistoryState>,
  reasons: string[],
  affectedEvents: string[],
  affectedStates: string[],
  matchedProfileIds: string[],
): void {
  if (outputStateId === null) return;
  const importedDocument = availableSnapshotDocument(currentStates, inputStateId);
  const currentDocument = availableSnapshotDocument(currentStates, outputStateId);
  if (importedDocument === null || currentDocument === null) return;
  const match = nativeHistoryProfiles.matchLinearContinuationEvent({
    importedDocument,
    currentDocument,
    event,
  });
  if (match.ok) {
    matchedProfileIds.push(match.profile.profile);
    return;
  }
  reasons.push(
    match.reason === "malformed"
      ? NATIVE_REASON_CODES.malformedProfile
      : NATIVE_REASON_CODES.unsupportedProfile,
  );
  affectedEvents.push(event.id);
  affectedStates.push(outputStateId);
}

function chainNewEvents(
  imported: HistoryGraph,
  current: HistoryGraph,
  reasons: string[],
  affectedEvents: string[],
  affectedStates: string[],
  matchedProfileIds: string[],
): { readonly newEventIds: readonly string[]; readonly newStateIds: readonly string[] } {
  const importedEventIds = new Set(imported.events.map((event) => event.id));
  const importedStateIds = new Set(imported.states.map((state) => state.stateId));
  const newEvents = current.events.filter((event) => !importedEventIds.has(event.id));
  const newStates = current.states.filter((state) => !importedStateIds.has(state.stateId));
  if (newEvents.length === 0) {
    reasons.push(NATIVE_REASON_CODES.noExtension);
    return { newEventIds: [], newStateIds: [] };
  }
  if (newEvents.length !== newStates.length) {
    reasons.push(NATIVE_REASON_CODES.extensionUnsupported);
    affectedEvents.push(...newEvents.map((event) => event.id));
    affectedStates.push(...newStates.map((state) => state.stateId));
  }
  const currentStates = new Map(current.states.map((state) => [state.stateId, state]));
  const ordered: HistoryEvent[] = [];
  const used = new Set<string>();
  let parentEventId = imported.currentEventId;
  let parentStateId = imported.currentStateId;
  while (ordered.length < newEvents.length) {
    const next = findNextExtensionEvent(newEvents, used, parentEventId, parentStateId);
    if (next === undefined) break;
    validateNewEventBasics(next, imported, reasons, affectedEvents);
    const outputStateId = validateNewEventOutput(
      next,
      currentStates,
      reasons,
      affectedEvents,
      affectedStates,
    );
    validateNewEventProfile(
      next,
      parentStateId,
      outputStateId,
      currentStates,
      reasons,
      affectedEvents,
      affectedStates,
      matchedProfileIds,
    );
    ordered.push(next);
    used.add(next.id);
    parentEventId = next.id;
    parentStateId = outputStateId ?? parentStateId;
  }
  if (ordered.length !== newEvents.length) {
    reasons.push(NATIVE_REASON_CODES.extensionUnsupported);
  }
  if (extensionEndpointIssue(imported, current, ordered.at(-1), affectedStates)) {
    reasons.push(NATIVE_REASON_CODES.currentStateMismatch);
  }
  return {
    newEventIds: newEvents.map((event) => event.id),
    newStateIds: newStates.map((state) => state.stateId),
  };
}

function historyStatusReason(status: NativeHistoryStatus): string {
  if (status === "absent") return NATIVE_REASON_CODES.absentHistory;
  if (status === "legacy-opaque") return NATIVE_REASON_CODES.legacyHistory;
  if (status === "unsupported") return NATIVE_REASON_CODES.unsupportedHistory;
  return NATIVE_REASON_CODES.malformedHistory;
}

function extensionContextReasons(
  core: CoreContext,
  importedHistory: HistoryGraph,
  reasons: string[],
): void {
  if (core.nativeHistory.status !== "valid") {
    reasons.push(historyStatusReason(core.nativeHistory.status));
  }
  if (
    importedHistory.states.some(
      (state) => state.kind === "snapshot" && state.availability === "unavailable",
    )
  ) {
    reasons.push(NATIVE_REASON_CODES.unavailablePriorSnapshot);
  }
}

function analyzeExtension(
  core: CoreContext,
  imported: NativeDocumentHistoryPair,
  current: NativeDocumentHistoryPair,
): ExtensionAnalysis {
  if (imported.history === null || current.history === null) {
    return {
      supported: false,
      reasonCodes: [NATIVE_REASON_CODES.extensionUnsupported],
      affectedEventIds: [],
      affectedStateIds: [],
      newEventIds: [],
      newStateIds: [],
      matchedProfileIds: [],
    };
  }
  const importedHistory = imported.history;
  const currentHistory = current.history;
  const reasons: string[] = [];
  const affectedEvents: string[] = [];
  const affectedStates: string[] = [];
  const matchedProfileIds: string[] = [];
  if (importedHistory.documentId !== currentHistory.documentId) {
    reasons.push(NATIVE_REASON_CODES.currentStateMismatch);
  }
  const chain = chainNewEvents(
    importedHistory,
    currentHistory,
    reasons,
    affectedEvents,
    affectedStates,
    matchedProfileIds,
  );
  compareRetainedEvents(importedHistory, currentHistory, reasons, affectedEvents);
  compareRetainedStates(importedHistory, currentHistory, reasons, affectedStates);
  compareRetainedBranches(
    importedHistory,
    currentHistory,
    new Set(chain.newEventIds.slice(-1)),
    reasons,
  );
  extensionContextReasons(core, importedHistory, reasons);
  const currentState = currentHistory.states.find(
    (state) => state.stateId === currentHistory.currentStateId,
  );
  if (
    currentState?.kind !== "snapshot" ||
    currentState.availability !== "available" ||
    !semanticDocumentEqual(currentState.document, current.document)
  ) {
    reasons.push(NATIVE_REASON_CODES.currentStateMismatch);
  }
  return {
    supported: reasons.length === 0,
    reasonCodes: [...new Set(reasons)],
    affectedEventIds: [...new Set(affectedEvents)],
    affectedStateIds: [...new Set(affectedStates)],
    newEventIds: chain.newEventIds,
    newStateIds: chain.newStateIds,
    matchedProfileIds: [...new Set(matchedProfileIds)],
  };
}

function preserve2Assessment(
  core: CoreContext,
  imported: NativeDocumentHistoryPair,
  current: NativeDocumentHistoryPair,
  freshness: NativeContextFreshness,
): NativePreservationLevelAssessment {
  if (!freshness.fresh) return unavailableLevel("PRESERVE-2", freshness);
  if (core.nativeHistory.status !== "valid") {
    return levelAssessment(
      "PRESERVE-2",
      "UNSUPPORTED",
      [historyStatusReason(core.nativeHistory.status)],
      [],
      [],
      {
        recordIds: [
          ...core.nativeHistory.treePacketRecordIds,
          ...core.nativeHistory.nodePacketRecordIds,
        ],
      },
    );
  }
  const analysis = analyzeExtension(core, imported, current);
  if (!analysis.supported) {
    return levelAssessment("PRESERVE-2", "UNSUPPORTED", analysis.reasonCodes, [], [], {
      recordIds: [
        ...core.nativeHistory.treePacketRecordIds,
        ...core.nativeHistory.nodePacketRecordIds,
      ],
      eventIds: analysis.affectedEventIds,
      stateIds: analysis.affectedStateIds,
    });
  }
  return levelAssessment(
    "PRESERVE-2",
    "SUPPORTED",
    [NATIVE_REASON_CODES.historyExtension],
    [
      "retained-prior-records",
      "extension-shape",
      "current-state-match",
      "supported-operation-profile",
    ],
    [
      `retained-events:${String(imported.history?.events.length ?? 0)}`,
      `new-events:${analysis.newEventIds.join(",")}`,
      `new-states:${analysis.newStateIds.join(",")}`,
      `profiles:${analysis.matchedProfileIds.join(",")}`,
      "writer-dispatch:disabled",
    ],
  );
}

function computeLevels(
  core: CoreContext,
  observation: NativePreservationObservation,
  freshness: NativeContextFreshness,
): readonly NativePreservationLevelAssessment[] {
  const current = observation.current ?? observation.imported;
  return [
    preserve0Assessment(core, observation.imported, current, freshness),
    preserve1Assessment(core, observation.imported, current, freshness),
    preserve2Assessment(core, observation.imported, current, freshness),
  ];
}

function checkRetainedMetadata(
  core: CoreContext,
  currentDocument: MoleculeDocument,
): readonly string[] {
  const retained = retainedBlockEntries(currentDocument);
  const reasons: string[] = [];
  for (const packet of core.packetInventory) {
    if (packet.payloadRef.kind !== "retained-metadata-block") continue;
    const index = packet.payloadRef.blockIndex;
    const entry = index === null ? undefined : retained[index];
    if (
      entry === undefined ||
      entry["type"] !== packet.type ||
      typeof entry["payloadBase64"] !== "string"
    ) {
      reasons.push(NATIVE_REASON_CODES.retainedMetadataMismatch);
      continue;
    }
    try {
      const bytes = base64ToBytes(entry["payloadBase64"]);
      if (
        bytes.length !== packet.payloadRef.byteLength ||
        sha256Bytes(bytes) !== packet.payloadRef.sha256
      ) {
        reasons.push(NATIVE_REASON_CODES.retainedMetadataMismatch);
      }
    } catch {
      reasons.push(NATIVE_REASON_CODES.retainedMetadataMismatch);
    }
  }
  return [...new Set(reasons)];
}

function sourceCheck(
  sourceBytes: Uint8Array | null,
  context: CoreContext,
): { readonly observedSourceDigest: string | null; readonly reasons: readonly string[] } {
  if (sourceBytes === null) {
    return { observedSourceDigest: null, reasons: [NATIVE_REASON_CODES.sourceMissing] };
  }
  const digest = sha256Bytes(sourceBytes);
  const stale =
    digest !== context.source.contentDigest.value ||
    sourceBytes.length !== context.source.byteLength;
  return { observedSourceDigest: digest, reasons: stale ? [NATIVE_REASON_CODES.sourceStale] : [] };
}

function importedCheck(
  context: CoreContext,
  imported: NativeDocumentHistoryPair,
): readonly string[] {
  const reasons: string[] = [];
  if (nativeDocumentFingerprint(imported.document) !== context.imported.documentFingerprint) {
    reasons.push(NATIVE_REASON_CODES.importedMismatch);
  }
  if (nativeHistoryFingerprint(imported.history) !== context.imported.historyFingerprint) {
    reasons.push(NATIVE_REASON_CODES.importedMismatch);
  }
  return reasons;
}

function freshnessStatus(
  sourceBytes: Uint8Array | null,
  reasons: readonly string[],
): NativeContextFreshness["status"] {
  if (sourceBytes === null) return "source-missing";
  if (reasons.includes(NATIVE_REASON_CODES.sourceStale)) return "stale";
  if (reasons.includes(NATIVE_REASON_CODES.importedMismatch)) return "imported-mismatch";
  if (reasons.includes(NATIVE_REASON_CODES.retainedMetadataMismatch)) {
    return "retained-metadata-mismatch";
  }
  return "fresh";
}

function verifyContextCore(
  context: CoreContext,
  observation: NativePreservationObservation,
): NativeContextFreshness {
  const sourceBytes = observation.sourceBytes ?? null;
  const source = sourceCheck(sourceBytes, context);
  const reasons = [
    ...source.reasons,
    ...importedCheck(context, observation.imported),
    ...checkRetainedMetadata(context, (observation.current ?? observation.imported).document),
  ];
  const uniqueReasons = [...new Set(reasons)];
  const status = freshnessStatus(sourceBytes, uniqueReasons);
  return {
    status,
    fresh: status === "fresh",
    reasonCodes: uniqueReasons,
    observedSourceDigest: source.observedSourceDigest,
  };
}

export function verifyNativePreservationContext(
  context: NativePreservationContext,
  observation: NativePreservationObservation,
): NativeContextFreshness {
  const { eligibility: _eligibility, ...core } = context;
  void _eligibility;
  return verifyContextCore(core, observation);
}

function unknownOperationFindings(core: CoreContext): readonly NativeCapabilityFinding[] {
  const eventIds: string[] = [];
  for (const entry of core.provenance) {
    if (
      entry.subjectKind === "history-operation" &&
      entry.provenance === "application-generated-default" &&
      entry.applicationId !== null
    ) {
      eventIds.push(entry.applicationId);
    }
  }
  if (eventIds.length === 0) return [];
  return [
    {
      code: NATIVE_REASON_CODES.unknownOperation,
      message: `${String(eventIds.length)} history operation(s) have no recorded operation or name and use display-only defaults`,
      affectedRecordIds: [],
      affectedEventIds: [...new Set(eventIds)],
      affectedStateIds: [],
    },
  ];
}

function unavailableSnapshotFindings(
  core: CoreContext,
  currentHistory: HistoryGraph | null,
): readonly NativeCapabilityFinding[] {
  const states = currentHistory?.states ?? [];
  const unavailableIds = states
    .filter((state) => state.kind === "snapshot" && state.availability === "unavailable")
    .map((state) => state.stateId);
  if (unavailableIds.length === 0) return [];
  const eventIds = (currentHistory?.events ?? [])
    .filter((event) => event.outputStateIds.some((stateId) => unavailableIds.includes(stateId)))
    .map((event) => event.id);
  const recordIds = core.nativeHistory.nodes
    .filter(
      (node) => node.snapshotAvailability === "unavailable" && node.snapshotPacketRecordId !== null,
    )
    .map((node) => node.snapshotPacketRecordId as string);
  return [
    {
      code: NATIVE_REASON_CODES.unavailableSnapshot,
      message: `${String(unavailableIds.length)} history snapshot state(s) are unavailable and not recoverable`,
      affectedRecordIds: recordIds,
      affectedEventIds: eventIds,
      affectedStateIds: unavailableIds,
    },
  ];
}

function malformedFindings(core: CoreContext): readonly NativeCapabilityFinding[] {
  if (core.nativeHistory.status === "valid" || core.nativeHistory.status === "absent") {
    return [];
  }
  const code =
    core.nativeHistory.status === "legacy-opaque"
      ? NATIVE_REASON_CODES.legacyHistory
      : core.nativeHistory.status === "unsupported"
        ? NATIVE_REASON_CODES.unsupportedHistory
        : NATIVE_REASON_CODES.malformedHistory;
  return [
    {
      code,
      message: `Native history is ${core.nativeHistory.status} and has no validated History v2 graph`,
      affectedRecordIds: [
        ...core.nativeHistory.treePacketRecordIds,
        ...core.nativeHistory.nodePacketRecordIds,
      ],
      affectedEventIds: [],
      affectedStateIds: [],
    },
  ];
}

function duplicateIdentityFindings(core: CoreContext): readonly NativeCapabilityFinding[] {
  if (core.nativeHistory.duplicateNodePacketIds.length === 0) return [];
  return [
    {
      code: NATIVE_REASON_CODES.duplicateNativeId,
      message: `Duplicate native node IDs in retained 0x0B packets: ${core.nativeHistory.duplicateNodePacketIds.join(", ")}`,
      affectedRecordIds: core.nativeHistory.nodePacketBindings
        .filter((binding) => binding.duplicate)
        .map((binding) => binding.recordId),
      affectedEventIds: [],
      affectedStateIds: [],
    },
  ];
}

function capabilityDecision(
  operation: NativeCapabilityOperation,
  status: NativeAssessmentStatus,
  findings: readonly NativeCapabilityFinding[],
  extraReasons: readonly string[] = [],
): NativeCapabilityDecision {
  const allFindings = [...findings];
  const reasonCodes = [
    ...new Set([...extraReasons, ...allFindings.map((finding) => finding.code)]),
  ];
  return {
    operation,
    status,
    reasonCodes,
    findings: allFindings,
    affectedRecordIds: [...new Set(allFindings.flatMap((finding) => finding.affectedRecordIds))],
    affectedEventIds: [...new Set(allFindings.flatMap((finding) => finding.affectedEventIds))],
    affectedStateIds: [...new Set(allFindings.flatMap((finding) => finding.affectedStateIds))],
  };
}

function readAndDisplayDecisions(
  core: CoreContext,
  current: NativeDocumentHistoryPair,
  malformed: readonly NativeCapabilityFinding[],
  duplicates: readonly NativeCapabilityFinding[],
): readonly NativeCapabilityDecision[] {
  const unknownOps = unknownOperationFindings(core);
  const unavailable = unavailableSnapshotFindings(core, current.history);
  if (core.nativeHistory.status === "valid") {
    return [
      capabilityDecision("Read", duplicates.length > 0 ? "PARTIAL" : "SUPPORTED", [
        ...unknownOps,
        ...unavailable,
        ...duplicates,
      ]),
      capabilityDecision("Display", unknownOps.length > 0 ? "PARTIAL" : "SUPPORTED", [
        ...unknownOps,
        ...unavailable,
        ...duplicates,
      ]),
    ];
  }
  if (core.nativeHistory.status === "absent") {
    return [
      capabilityDecision("Read", "SUPPORTED", duplicates, [NATIVE_REASON_CODES.absentHistory]),
      capabilityDecision("Display", "UNSUPPORTED", duplicates, [NATIVE_REASON_CODES.absentHistory]),
    ];
  }
  return [
    capabilityDecision("Read", "PARTIAL", [...malformed, ...duplicates]),
    capabilityDecision("Display", "UNSUPPORTED", [...malformed, ...duplicates]),
  ];
}

function recoverDecision(
  core: CoreContext,
  current: NativeDocumentHistoryPair,
): NativeCapabilityDecision {
  if (core.nativeHistory.status === "absent") {
    return capabilityDecision("Recover", "UNSUPPORTED", [], [NATIVE_REASON_CODES.absentHistory]);
  }
  if (core.nativeHistory.status !== "valid") {
    return capabilityDecision("Recover", "UNSUPPORTED", malformedFindings(core));
  }
  const history = current.history;
  if (history === null) {
    return capabilityDecision("Recover", "UNSUPPORTED", [], [NATIVE_REASON_CODES.malformedHistory]);
  }
  const unavailable = unavailableSnapshotFindings(core, history);
  const availableAncestors = history.states.filter(
    (state) =>
      state.stateId !== history.currentStateId &&
      state.kind === "snapshot" &&
      state.availability === "available",
  );
  if (availableAncestors.length === 0) {
    return capabilityDecision("Recover", "UNSUPPORTED", unavailable, [
      NATIVE_REASON_CODES.noRecoverableAncestor,
    ]);
  }
  return capabilityDecision(
    "Recover",
    unavailable.length > 0 ? "PARTIAL" : "SUPPORTED",
    unavailable,
  );
}

function executeDecision(core: CoreContext): NativeCapabilityDecision {
  if (core.nativeHistory.status === "absent") {
    return capabilityDecision("Execute", "UNSUPPORTED", [], [NATIVE_REASON_CODES.absentHistory]);
  }
  if (core.nativeHistory.status !== "valid") {
    return capabilityDecision("Execute", "UNSUPPORTED", malformedFindings(core));
  }
  return capabilityDecision("Execute", "REFUSED", unknownOperationFindings(core), [
    NATIVE_REASON_CODES.writerDisabled,
  ]);
}

function preserveUnchangedDecision(
  core: CoreContext,
  observation: NativePreservationObservation,
  freshness: NativeContextFreshness,
  levels: readonly NativePreservationLevelAssessment[],
): NativeCapabilityDecision {
  const preserve0 = levels.find((level) => level.level === "PRESERVE-0");
  if (!freshness.fresh) {
    return capabilityDecision("Preserve unchanged", "REFUSED", [], [...freshness.reasonCodes]);
  }
  if (preserve0?.eligible === true) {
    return capabilityDecision(
      "Preserve unchanged",
      "SUPPORTED",
      [...unknownOperationFindings(core), ...malformedFindings(core)],
      [NATIVE_REASON_CODES.unchanged, NATIVE_REASON_CODES.unknownMetadataPreserved],
    );
  }
  const current = observation.current ?? observation.imported;
  const reasons: string[] = [];
  if (!semanticDocumentEqual(observation.imported.document, current.document)) {
    reasons.push(NATIVE_REASON_CODES.changedDocument);
  }
  if (!semanticHistoryEqual(observation.imported.history, current.history)) {
    reasons.push(NATIVE_REASON_CODES.changedHistory);
  }
  return capabilityDecision("Preserve unchanged", "UNSUPPORTED", [], reasons);
}

function createNativeHistoryDecision(): NativeCapabilityDecision {
  return capabilityDecision(
    "Create native History",
    "REFUSED",
    [],
    [NATIVE_REASON_CODES.writerDisabled],
  );
}

function extensionRefusalFinding(
  preserve2: NativePreservationLevelAssessment | undefined,
): NativeCapabilityFinding {
  return {
    code: preserve2?.reasonCodes[0] ?? NATIVE_REASON_CODES.extensionUnsupported,
    message: "History change does not match the supported extension profile",
    affectedRecordIds: preserve2?.affectedRecordIds ?? [],
    affectedEventIds: preserve2?.affectedEventIds ?? [],
    affectedStateIds: preserve2?.affectedStateIds ?? [],
  };
}

function unsupportedExtensionDecision(
  observation: NativePreservationObservation,
  preserve2: NativePreservationLevelAssessment | undefined,
): NativeCapabilityDecision | null {
  const current = observation.current ?? observation.imported;
  if (
    observation.imported.history === null ||
    current.history === null ||
    semanticHistoryEqual(observation.imported.history, current.history) ||
    preserve2?.eligible === true
  ) {
    return null;
  }
  return capabilityDecision("Extend imported History", "UNSUPPORTED", [
    extensionRefusalFinding(preserve2),
  ]);
}

function extendImportedHistoryDecision(
  core: CoreContext,
  observation: NativePreservationObservation,
  levels: readonly NativePreservationLevelAssessment[],
): NativeCapabilityDecision {
  if (core.nativeHistory.status !== "valid") {
    return capabilityDecision(
      "Extend imported History",
      "UNSUPPORTED",
      malformedFindings(core),
      core.nativeHistory.status === "absent" ? [NATIVE_REASON_CODES.absentHistory] : [],
    );
  }
  const preserve2 = levels.find((level) => level.level === "PRESERVE-2");
  const unsupported = unsupportedExtensionDecision(observation, preserve2);
  if (unsupported !== null) return unsupported;
  const unavailable = unavailableSnapshotFindings(core, observation.imported.history);
  if (unavailable.length > 0) {
    return capabilityDecision("Extend imported History", "UNSUPPORTED", unavailable, [
      NATIVE_REASON_CODES.unavailablePriorSnapshot,
    ]);
  }
  return capabilityDecision(
    "Extend imported History",
    "REFUSED",
    [],
    [NATIVE_REASON_CODES.writerDisabled],
  );
}

function exchangeDecision(freshness: NativeContextFreshness): NativeCapabilityDecision {
  const reasons = [
    ...freshness.reasonCodes,
    NATIVE_REASON_CODES.writerDisabled,
    NATIVE_REASON_CODES.exchangeUnverified,
  ];
  return capabilityDecision("Exchange safely", "REFUSED", [], reasons);
}

function computeCapabilities(
  core: CoreContext,
  observation: NativePreservationObservation,
  freshness: NativeContextFreshness,
  levels: readonly NativePreservationLevelAssessment[],
): readonly NativeCapabilityDecision[] {
  const current = observation.current ?? observation.imported;
  const malformed = malformedFindings(core);
  const duplicates = duplicateIdentityFindings(core);
  const readDisplay = readAndDisplayDecisions(core, current, malformed, duplicates);
  return [
    ...readDisplay,
    recoverDecision(core, current),
    executeDecision(core),
    preserveUnchangedDecision(core, observation, freshness, levels),
    createNativeHistoryDecision(),
    extendImportedHistoryDecision(core, observation, levels),
    exchangeDecision(freshness),
  ];
}

function assessCore(
  core: CoreContext,
  observation: NativePreservationObservation,
): NativePreservationAssessment {
  const freshness = verifyContextCore(core, observation);
  const levels = computeLevels(core, observation, freshness);
  const capabilities = computeCapabilities(core, observation, freshness, levels);
  return {
    schemaVersion: NATIVE_PRESERVATION_SCHEMA_VERSION,
    sourceId: core.source.sourceId,
    contextFreshness: freshness,
    levels,
    capabilities,
  };
}

export function assessNativePreservation(
  context: NativePreservationContext,
  observation: NativePreservationObservation,
): NativePreservationAssessment {
  const { eligibility: _eligibility, ...core } = context;
  void _eligibility;
  return assessCore(core, observation);
}

export function createNativePreservationContext(
  input: CreateNativePreservationContextInput,
): CodecResult<NativePreservationContext> {
  const parsedDocument = parseMoleculeDocument(input.document);
  if (!parsedDocument.ok) {
    return fail(parsedDocument.diagnostics);
  }
  const packetsResult = parseContainerPackets(input.bytes);
  if (!packetsResult.ok) return packetsResult;
  const document = parsedDocument.value;
  const sourceDocument = parseSnapGeneDna(input.bytes, {
    documentId: document.documentId,
    revision: document.revision,
    name: document.name,
  });
  if (!sourceDocument.ok) {
    return fail(sourceDocument.diagnostics);
  }
  if (nativeDocumentFingerprint(sourceDocument.value) !== nativeDocumentFingerprint(document)) {
    return fail([
      diagnostic(
        "native-preservation.source-document-mismatch",
        "$.document",
        "Supplied document does not match the parsed source container",
      ),
    ]);
  }
  const inventory = buildPacketInventory(packetsResult.value, document);
  const historyDecodedResult = parseHistoryForContext(input, document);
  if (!historyDecodedResult.ok) return historyDecodedResult;
  const historyDecoded = historyDecodedResult.value;
  const historyInventory = buildHistoryInventory(
    inventory.packets,
    historyDecoded.history,
    historyDecoded.diagnostics,
  );
  const unknownMetadata = buildUnknownMetadata(
    inventory.packets,
    document,
    historyDecoded.history,
    historyDecoded.diagnostics,
    historyInventory.inventory.treePacketRecordIds[0] ?? null,
  );
  const providerContext = buildProvenance({
    packets: inventory.packets,
    document,
    history: historyDecoded.history,
    eventsByNativeId: historyInventory.eventsByNativeId,
    statesById: historyInventory.statesById,
    unknown: unknownMetadata,
  });
  const digest = sha256Bytes(input.bytes);
  const warnings = contextInputDiagnostics(input, historyDecoded.diagnostics);
  const core: CoreContext = {
    schemaVersion: NATIVE_PRESERVATION_SCHEMA_VERSION,
    formatId: NATIVE_PRESERVATION_FORMAT_ID,
    source: {
      formatId: NATIVE_PRESERVATION_FORMAT_ID,
      sourceId: `snapgene-source:${digest}`,
      contentDigest: { algorithm: "sha256", value: digest },
      byteLength: input.bytes.length,
      locator: { kind: "content-digest", value: digest },
      encoding: {
        container: "tlv",
        byteOrder: "big-endian",
        headerLength: 5,
        packetCount: inventory.packets.length,
        packetOrderDigest: stableHash(inventory.order),
      },
    },
    imported: {
      documentId: document.documentId,
      revision: document.revision,
      documentFingerprint: nativeDocumentFingerprint(document),
      historyFingerprint: nativeHistoryFingerprint(historyDecoded.history),
    },
    packetInventory: inventory.packets,
    packetOrder: inventory.order,
    nativeHistory: historyInventory.inventory,
    unknownMetadata,
    provenance: providerContext,
    warnings,
  };
  const observation: NativePreservationObservation = {
    sourceBytes: input.bytes,
    imported: { document, history: historyDecoded.history },
    current: { document, history: historyDecoded.history },
  };
  const levels = computeLevels(core, observation, verifyContextCore(core, observation));
  const context: NativePreservationContext = {
    ...core,
    eligibility: { levels },
  };
  return succeed(deepFreeze(context));
}

const nonNegativeIntegerSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const boundedIntegerSchema = (max: number) => z.number().int().min(0).max(max);
const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const safeIdSchema = z.string().min(1).max(256);
const nativeNodeIdSchema = z.string().regex(/^\d+$/u).max(32);
const diagnosticLikeSchema = z.strictObject({
  code: z.string().min(1).max(128),
  path: z.string().min(1).max(4096),
  message: z.string().min(1).max(4096),
  severity: z.enum(["error", "warning"]),
});
const sourceIdentitySchema = z.strictObject({
  formatId: z.literal(NATIVE_PRESERVATION_FORMAT_ID),
  sourceId: safeIdSchema,
  contentDigest: z.strictObject({ algorithm: z.literal("sha256"), value: sha256HexSchema }),
  byteLength: boundedIntegerSchema(FORMAT_LIMITS.maxFileBytes),
  locator: z.strictObject({ kind: z.literal("content-digest"), value: sha256HexSchema }),
  encoding: z.strictObject({
    container: z.literal("tlv"),
    byteOrder: z.literal("big-endian"),
    headerLength: z.literal(5),
    packetCount: boundedIntegerSchema(FORMAT_LIMITS.maxBlocks),
    packetOrderDigest: sha256HexSchema,
  }),
});
const importedContextSchema = z.strictObject({
  documentId: z.string().min(1).max(256).regex(/^\S+$/u),
  revision: nonNegativeIntegerSchema,
  documentFingerprint: sha256HexSchema,
  historyFingerprint: sha256HexSchema.nullable(),
});
const packetLocationSchema = z.strictObject({
  offset: boundedIntegerSchema(FORMAT_LIMITS.maxFileBytes),
  headerLength: z.literal(5),
  payloadOffset: boundedIntegerSchema(FORMAT_LIMITS.maxFileBytes),
  payloadLength: boundedIntegerSchema(FORMAT_LIMITS.maxFileBytes),
  endOffset: boundedIntegerSchema(FORMAT_LIMITS.maxFileBytes),
});
const payloadReferenceSchema = z.strictObject({
  kind: z.enum(["retained-metadata-block", "source-slice"]),
  blockIndex: boundedIntegerSchema(FORMAT_LIMITS.maxBlocks).nullable(),
  sourceOffset: boundedIntegerSchema(FORMAT_LIMITS.maxFileBytes),
  byteLength: boundedIntegerSchema(FORMAT_LIMITS.maxFileBytes),
  sha256: sha256HexSchema,
});
const packetEncodingSchema = z.strictObject({
  payloadKind: z.enum(["empty", "xml", "ascii", "binary", "xz"]),
  compression: z.enum(["none", "xz", "unknown"]),
  nestedSpanTypes: z.array(boundedIntegerSchema(255)).max(FORMAT_LIMITS.maxBlocks),
  nestedCompression: z.enum(["not-applicable", "none", "xz", "unknown"]),
});
const packetRecordSchema = z.strictObject({
  recordId: safeIdSchema,
  type: boundedIntegerSchema(255),
  typeHex: z.string().regex(/^0x[0-9a-f]{2}$/u),
  role: z.enum([
    "cookie",
    "dna",
    "features",
    "primers",
    "notes",
    "metadata",
    "history-tree",
    "history-node",
    "unknown",
  ]),
  label: z.string().min(1).max(256),
  occurrence: boundedIntegerSchema(FORMAT_LIMITS.maxBlocks),
  ordinal: boundedIntegerSchema(FORMAT_LIMITS.maxBlocks),
  location: packetLocationSchema,
  payloadRef: payloadReferenceSchema,
  encoding: packetEncodingSchema,
  retainedBlockIndex: boundedIntegerSchema(FORMAT_LIMITS.maxBlocks).nullable(),
  nativeNodeId: nativeNodeIdSchema.nullable(),
});
const nodePacketBindingSchema = z.strictObject({
  recordId: safeIdSchema,
  nodeId: nativeNodeIdSchema.nullable(),
  duplicate: z.boolean(),
});
const historyNodeInventorySchema = z.strictObject({
  nativeNodeId: nativeNodeIdSchema,
  eventId: safeIdSchema.nullable(),
  stateId: safeIdSchema.nullable(),
  parentNodeIds: z.array(safeIdSchema).max(10_000),
  childNodeIds: z.array(safeIdSchema).max(10_000),
  operationRecorded: z.boolean(),
  seqLen: nonNegativeIntegerSchema.nullable(),
  topology: z.enum(["linear", "circular"]).nullable(),
  strandedness: z.enum(["single", "double"]).nullable(),
  snapshotPacketRecordId: safeIdSchema.nullable(),
  snapshotAvailability: z.enum(["available", "unavailable", "missing", "unknown"]),
});
const historyAssociationSchema = z.strictObject({
  nativeNodeId: nativeNodeIdSchema,
  eventId: safeIdSchema.nullable(),
  stateId: safeIdSchema.nullable(),
  treePacketRecordId: safeIdSchema,
  snapshotPacketRecordId: safeIdSchema.nullable(),
  availability: z.enum(["available", "unavailable", "missing", "unknown"]),
});
const nativeHistoryInventorySchema = z.strictObject({
  presence: z.enum(["absent", "present"]),
  status: z.enum(["absent", "valid", "legacy-opaque", "unsupported", "malformed"]),
  treePacketRecordIds: z.array(safeIdSchema).max(FORMAT_LIMITS.maxBlocks),
  nodePacketRecordIds: z.array(safeIdSchema).max(FORMAT_LIMITS.maxBlocks),
  nodePacketBindings: z.array(nodePacketBindingSchema).max(FORMAT_LIMITS.maxBlocks),
  duplicateNodePacketIds: z.array(nativeNodeIdSchema).max(FORMAT_LIMITS.maxBlocks),
  currentNodeId: nativeNodeIdSchema.nullable(),
  rootNodeId: nativeNodeIdSchema.nullable(),
  nodes: z.array(historyNodeInventorySchema).max(10_000),
  associations: z.array(historyAssociationSchema).max(10_000),
  diagnostics: z.array(diagnosticLikeSchema).max(100_000),
});
const unknownMetadataRecordSchema = z.strictObject({
  recordId: z.string().min(1).max(1024),
  kind: z.enum([
    "unknown-packet",
    "foreign-document-metadata",
    "feature-unknown-attribute",
    "feature-raw-child",
    "primer-unknown-attribute",
    "primer-raw-xml",
    "unmapped-feature",
    "unmapped-primer",
    "notes-extra",
    "history-tree-element",
    "history-node-attribute",
    "history-node-span",
    "history-unrepresented-section",
  ]),
  ownerRecordId: z.string().min(1).max(1024).nullable(),
  sourcePath: z.string().max(4096),
  count: nonNegativeIntegerSchema,
  byteLength: nonNegativeIntegerSchema.nullable(),
  sha256: sha256HexSchema.nullable(),
  detail: z.string().max(5_000_000),
});
const unknownMetadataSchema = z.strictObject({
  records: z.array(unknownMetadataRecordSchema).max(1_000_000),
});
const provenanceEntrySchema = z.strictObject({
  provenanceId: z.string().regex(/^native-provenance:\d+:[a-z-]+$/u),
  subjectKind: z.enum([
    "container",
    "packet",
    "document",
    "feature",
    "primer",
    "history-node",
    "history-event",
    "history-state",
    "history-operation",
    "history-field",
    "unknown-metadata",
  ]),
  recordId: z.string().min(1).max(1024).nullable(),
  nativeId: z.string().min(1).max(1024).nullable(),
  applicationId: z.string().min(1).max(1024).nullable(),
  provenance: z.enum([
    "recorded",
    "inherited",
    "derived",
    "application-generated-default",
    "unavailable",
    "unknown",
  ]),
  identityBasis: z.enum([
    "native-node-id",
    "native-packet-order",
    "native-recent-id",
    "native-history-relation",
    "application-id",
    "unavailable",
  ]),
  detail: z.string().max(4096),
});
const levelAssessmentSchema = z.strictObject({
  level: z.enum(["PRESERVE-0", "PRESERVE-1", "PRESERVE-2"]),
  status: z.enum(["SUPPORTED", "PARTIAL", "UNSUPPORTED", "REFUSED"]),
  eligible: z.boolean(),
  reasonCodes: z.array(z.string().min(1).max(4096)).max(10_000),
  requiredEvidence: z.array(z.string().min(1).max(5_000_000)).max(1000),
  providedEvidence: z.array(z.string().min(1).max(5_000_000)).max(1000),
  affectedRecordIds: z.array(safeIdSchema).max(FORMAT_LIMITS.maxBlocks),
  affectedEventIds: z.array(safeIdSchema).max(10_000),
  affectedStateIds: z.array(safeIdSchema).max(100_000),
});
const persistedContextSchema = z.strictObject({
  schemaVersion: z.literal(NATIVE_PRESERVATION_SCHEMA_VERSION),
  formatId: z.literal(NATIVE_PRESERVATION_FORMAT_ID),
  source: sourceIdentitySchema,
  imported: importedContextSchema,
  packetInventory: z.array(packetRecordSchema).max(FORMAT_LIMITS.maxBlocks),
  packetOrder: z.array(safeIdSchema).max(FORMAT_LIMITS.maxBlocks),
  nativeHistory: nativeHistoryInventorySchema,
  unknownMetadata: unknownMetadataSchema,
  provenance: z.array(provenanceEntrySchema).max(1_000_000),
  warnings: z.array(diagnosticLikeSchema).max(100_000),
  eligibility: z.strictObject({ levels: z.array(levelAssessmentSchema).length(3) }),
});

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sourceSemanticIssue(source: NativePreservationContext["source"]): string | null {
  if (source.sourceId !== `snapgene-source:${source.contentDigest.value}`) {
    return "sourceId must be derived from the contentDigest";
  }
  if (source.locator.value !== source.contentDigest.value) {
    return "source locator must be the bounded content digest";
  }
  return null;
}

function isSafeContextSource(source: unknown): string | null {
  const parsed = sourceIdentitySchema.safeParse(source);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const suffix =
      issue === undefined || issue.path.length === 0 ? "" : `.${issue.path.map(String).join(".")}`;
    return `source${suffix}: ${issue?.message ?? "invalid source descriptor"}`;
  }
  return sourceSemanticIssue(parsed.data);
}

function packetIdentityIssue(
  packet: NativePacketRecord,
  index: number,
  occurrences: Map<number, number>,
  recordIds: Set<string>,
): string | null {
  if (packet.ordinal !== index) {
    return `packet ${packet.recordId} ordinal does not match inventory position ${String(index)}`;
  }
  const expectedOccurrence = occurrences.get(packet.type) ?? 0;
  if (packet.occurrence !== expectedOccurrence) {
    return `packet ${packet.recordId} occurrence does not match packet type order`;
  }
  occurrences.set(packet.type, expectedOccurrence + 1);
  if (packet.role !== roleFor(packet.type)) {
    return `packet ${packet.recordId} role does not match packet type`;
  }
  if (packet.label !== labelFor(packet.type)) {
    return `packet ${packet.recordId} label does not match packet type`;
  }
  const expectedTypeHex = `0x${packet.type.toString(16).padStart(2, "0")}`;
  if (packet.typeHex !== expectedTypeHex) return `packet ${packet.recordId} typeHex is invalid`;
  if (packet.recordId !== packetRecordId(packet.type, packet.occurrence)) {
    return `packet ${packet.recordId} recordId does not match its type and occurrence`;
  }
  if (recordIds.has(packet.recordId)) return `duplicate packet record ${packet.recordId}`;
  recordIds.add(packet.recordId);
  return null;
}

function packetLocationIssue(packet: NativePacketRecord, expectedOffset: number): string | null {
  const { location } = packet;
  if (location.offset !== expectedOffset) {
    return `packet ${packet.recordId} offset does not follow the previous packet`;
  }
  if (location.payloadOffset !== location.offset + location.headerLength) {
    return `packet ${packet.recordId} payload offset does not follow its header`;
  }
  if (location.endOffset !== location.payloadOffset + location.payloadLength) {
    return `packet ${packet.recordId} end offset does not match its payload length`;
  }
  return null;
}

function packetPayloadReferenceIssue(packet: NativePacketRecord): string | null {
  const { location, payloadRef } = packet;
  if (payloadRef.sourceOffset !== location.payloadOffset) {
    return `packet ${packet.recordId} payload reference offset disagrees with its location`;
  }
  if (payloadRef.byteLength !== location.payloadLength) {
    return `packet ${packet.recordId} payload reference length disagrees with its location`;
  }
  const expectedKind = payloadRef.blockIndex === null ? "source-slice" : "retained-metadata-block";
  if (payloadRef.kind !== expectedKind) {
    return `packet ${packet.recordId} retained payload reference kind is inconsistent`;
  }
  if (packet.retainedBlockIndex !== payloadRef.blockIndex) {
    return `packet ${packet.recordId} retained block index disagrees with its payload reference`;
  }
  const expectsNodeId = packet.type === 0x0b && location.payloadLength >= 4;
  if ((packet.nativeNodeId !== null) !== expectsNodeId) {
    return `packet ${packet.recordId} native node ID presence disagrees with its payload`;
  }
  return null;
}

function packetInventoryEntriesIssue(inventory: readonly NativePacketRecord[]): {
  readonly issue: string | null;
  readonly endOffset: number;
} {
  if (inventory.length === 0) return { issue: "packet inventory is empty", endOffset: 0 };
  if (inventory[0]?.type !== 0x09) {
    return { issue: "first packet must be the 0x09 cookie", endOffset: 0 };
  }
  const occurrences = new Map<number, number>();
  const recordIds = new Set<string>();
  let expectedOffset = 0;
  for (const [index, packet] of inventory.entries()) {
    const identityIssue = packetIdentityIssue(packet, index, occurrences, recordIds);
    if (identityIssue !== null) return { issue: identityIssue, endOffset: expectedOffset };
    const locationIssue = packetLocationIssue(packet, expectedOffset);
    if (locationIssue !== null) return { issue: locationIssue, endOffset: expectedOffset };
    const payloadIssue = packetPayloadReferenceIssue(packet);
    if (payloadIssue !== null) return { issue: payloadIssue, endOffset: expectedOffset };
    expectedOffset = packet.location.endOffset;
  }
  return { issue: null, endOffset: expectedOffset };
}

function packetInventoryHeaderIssue(
  context: NativePreservationContext,
  endOffset: number,
): string | null {
  if (endOffset !== context.source.byteLength) {
    return "source byteLength does not match the packet inventory extent";
  }
  if (context.source.encoding.packetCount !== context.packetInventory.length) {
    return "source packetCount does not match the packet inventory";
  }
  if (
    !sameStringArray(
      context.packetOrder,
      context.packetInventory.map((packet) => packet.recordId),
    )
  ) {
    return "packetOrder does not match the packet inventory";
  }
  if (context.source.encoding.packetOrderDigest !== stableHash(context.packetOrder)) {
    return "packetOrderDigest does not match packetOrder";
  }
  return null;
}

function packetInventoryConsistencyIssue(context: NativePreservationContext): string | null {
  const entries = packetInventoryEntriesIssue(context.packetInventory);
  if (entries.issue !== null) return entries.issue;
  return packetInventoryHeaderIssue(context, entries.endOffset);
}

function nodePacketIdsIssue(
  context: NativePreservationContext,
  nodePackets: readonly NativePacketRecord[],
  treeIds: readonly string[],
): string | null {
  const native = context.nativeHistory;
  const nodeIds = nodePackets.map((packet) => packet.recordId);
  if (!sameStringArray(native.treePacketRecordIds, treeIds)) {
    return "nativeHistory tree packet IDs do not match the packet inventory";
  }
  if (!sameStringArray(native.nodePacketRecordIds, nodeIds)) {
    return "nativeHistory node packet IDs do not match the packet inventory";
  }
  const expectedPresence = treeIds.length === 0 && nodeIds.length === 0 ? "absent" : "present";
  if (native.presence !== expectedPresence) {
    return "nativeHistory presence does not match retained History packets";
  }
  if ((native.presence === "absent") !== (native.status === "absent")) {
    return "nativeHistory presence and status disagree";
  }
  if (native.status === "valid" && context.imported.historyFingerprint === null) {
    return "valid native history requires a history fingerprint";
  }
  return null;
}

function duplicateNodeIds(nodePackets: readonly NativePacketRecord[]): readonly string[] {
  const countByNodeId = new Map<string, number>();
  for (const packet of nodePackets) {
    if (packet.nativeNodeId === null) continue;
    countByNodeId.set(packet.nativeNodeId, (countByNodeId.get(packet.nativeNodeId) ?? 0) + 1);
  }
  return [...countByNodeId.entries()]
    .filter(([, count]) => count > 1)
    .map(([nodeId]) => nodeId)
    .sort();
}

function bindingMatches(
  actual: NativeNodePacketBinding,
  expected: NativeNodePacketBinding,
): boolean {
  return (
    actual.recordId === expected.recordId &&
    actual.nodeId === expected.nodeId &&
    actual.duplicate === expected.duplicate
  );
}

function nodePacketBindingsIssue(
  context: NativePreservationContext,
  nodePackets: readonly NativePacketRecord[],
  duplicates: readonly string[],
): string | null {
  const native = context.nativeHistory;
  if (!sameStringArray([...native.duplicateNodePacketIds].sort(), [...duplicates])) {
    return "nativeHistory duplicate node packet IDs are inconsistent with the packet inventory";
  }
  const duplicateSet = new Set(duplicates);
  const expectedBindings = nodePackets.map((packet) => ({
    recordId: packet.recordId,
    nodeId: packet.nativeNodeId,
    duplicate: packet.nativeNodeId !== null && duplicateSet.has(packet.nativeNodeId),
  }));
  if (native.nodePacketBindings.length !== expectedBindings.length) {
    return "nativeHistory node packet bindings are incomplete";
  }
  for (const [index, expected] of expectedBindings.entries()) {
    const actual = native.nodePacketBindings[index];
    if (actual === undefined || !bindingMatches(actual, expected)) {
      return "nativeHistory node packet binding does not match the packet inventory";
    }
  }
  return null;
}

function nodePacketConsistencyIssue(context: NativePreservationContext): string | null {
  const nodePackets = context.packetInventory.filter((packet) => packet.role === "history-node");
  const treeIds = context.packetInventory
    .filter((packet) => packet.role === "history-tree")
    .map((packet) => packet.recordId);
  const idsIssue = nodePacketIdsIssue(context, nodePackets, treeIds);
  if (idsIssue !== null) return idsIssue;
  return nodePacketBindingsIssue(context, nodePackets, duplicateNodeIds(nodePackets));
}

function nodeInventorySeedIssue(
  native: NativeHistoryInventory,
  nodeIds: ReadonlySet<string>,
): { readonly nodesById: Map<string, NativeHistoryNodeInventory>; readonly issue: string | null } {
  const nodesById = new Map<string, NativeHistoryNodeInventory>();
  for (const node of native.nodes) {
    if (nodesById.has(node.nativeNodeId)) {
      return { nodesById, issue: "duplicate native history node inventory entry" };
    }
    nodesById.set(node.nativeNodeId, node);
    if (node.snapshotPacketRecordId !== null && !nodeIds.has(node.snapshotPacketRecordId)) {
      return { nodesById, issue: "native history node references an unknown snapshot packet" };
    }
  }
  return { nodesById, issue: null };
}

function nodeSelectionIssue(
  native: NativeHistoryInventory,
  nodesById: ReadonlyMap<string, NativeHistoryNodeInventory>,
): string | null {
  if (nodesById.size === 0 && (native.currentNodeId !== null || native.rootNodeId !== null)) {
    return "native history selection references a missing node inventory entry";
  }
  if (native.currentNodeId !== null && !nodesById.has(native.currentNodeId)) {
    return "native history current node is missing from the node inventory";
  }
  if (native.rootNodeId !== null && !nodesById.has(native.rootNodeId)) {
    return "native history root node is missing from the node inventory";
  }
  return null;
}

function associationMatchesNode(
  node: NativeHistoryNodeInventory | undefined,
  association: NativeHistoryAssociation,
): boolean {
  if (node === undefined) return false;
  return (
    node.eventId === association.eventId &&
    node.stateId === association.stateId &&
    node.snapshotPacketRecordId === association.snapshotPacketRecordId &&
    node.snapshotAvailability === association.availability
  );
}

function associationsIssue(
  native: NativeHistoryInventory,
  treeIds: ReadonlySet<string>,
  nodeIds: ReadonlySet<string>,
  nodesById: ReadonlyMap<string, NativeHistoryNodeInventory>,
): string | null {
  const associationsById = new Set<string>();
  for (const association of native.associations) {
    if (associationsById.has(association.nativeNodeId)) {
      return "duplicate native history association";
    }
    associationsById.add(association.nativeNodeId);
    if (!treeIds.has(association.treePacketRecordId)) {
      return "native history association references an unknown tree packet";
    }
    if (
      association.snapshotPacketRecordId !== null &&
      !nodeIds.has(association.snapshotPacketRecordId)
    ) {
      return "native history association references an unknown snapshot packet";
    }
    const node = nodesById.get(association.nativeNodeId);
    if (!associationMatchesNode(node, association)) {
      return "native history association does not match its node entry";
    }
  }
  return null;
}

function nativeNodesConsistencyIssue(context: NativePreservationContext): string | null {
  const native = context.nativeHistory;
  const treeIds = new Set(native.treePacketRecordIds);
  const nodeIds = new Set(native.nodePacketRecordIds);
  const seed = nodeInventorySeedIssue(native, nodeIds);
  if (seed.issue !== null) return seed.issue;
  const selectionIssue = nodeSelectionIssue(native, seed.nodesById);
  if (selectionIssue !== null) return selectionIssue;
  return associationsIssue(native, treeIds, nodeIds, seed.nodesById);
}

function unknownMetadataConsistencyIssue(context: NativePreservationContext): string | null {
  const ids = new Set<string>();
  for (const record of context.unknownMetadata.records) {
    if (ids.has(record.recordId)) return `duplicate unknown metadata record ${record.recordId}`;
    ids.add(record.recordId);
  }
  return null;
}

function provenanceConsistencyIssue(context: NativePreservationContext): string | null {
  const ids = new Set<string>();
  for (const entry of context.provenance) {
    if (ids.has(entry.provenanceId)) return `duplicate provenance entry ${entry.provenanceId}`;
    ids.add(entry.provenanceId);
  }
  return null;
}

function eligibilityConsistencyIssue(context: NativePreservationContext): string | null {
  const levels = context.eligibility.levels;
  if (
    !sameStringArray(
      levels.map((entry) => entry.level),
      NATIVE_PRESERVATION_LEVELS,
    )
  ) {
    return "eligibility levels must report PRESERVE-0, PRESERVE-1 and PRESERVE-2 in order";
  }
  if (levels.some((entry) => entry.eligible !== (entry.status === "SUPPORTED"))) {
    return "eligibility level status and eligible flag disagree";
  }
  return null;
}

function persistedContextConsistencyIssue(context: NativePreservationContext): string | null {
  return (
    sourceSemanticIssue(context.source) ??
    packetInventoryConsistencyIssue(context) ??
    nodePacketConsistencyIssue(context) ??
    nativeNodesConsistencyIssue(context) ??
    unknownMetadataConsistencyIssue(context) ??
    provenanceConsistencyIssue(context) ??
    eligibilityConsistencyIssue(context)
  );
}

function schemaFailure(code: string, path: string, label: string, error: z.ZodError): CodecFailure {
  const issue = error.issues[0];
  const suffix =
    issue === undefined || issue.path.length === 0 ? "" : formatPath(issue.path).slice(1);
  return fail([
    diagnostic(code, `${path}${suffix}`, `${label}: ${issue?.message ?? "malformed structure"}`),
  ]);
}

function validateContextValue(
  value: unknown,
  path: string,
  code: string,
  label: string,
): CodecResult<NativePreservationContext> {
  const jsonIssues = checkJsonResourceBounds(value);
  if (jsonIssues.length > 0) {
    return fail([
      diagnostic(
        code,
        path,
        `${label}: ${jsonIssues[0]?.message ?? "value exceeds JSON resource bounds"}`,
      ),
    ]);
  }
  const parsed = persistedContextSchema.safeParse(value);
  if (!parsed.success) return schemaFailure(code, path, label, parsed.error);
  const context = parsed.data as unknown as NativePreservationContext;
  const consistencyIssue = persistedContextConsistencyIssue(context);
  if (consistencyIssue !== null) {
    return fail([diagnostic(code, path, `${label}: ${consistencyIssue}`)]);
  }
  return succeed(deepFreeze(context));
}

function attachContextToHistory(
  document: MoleculeDocument,
  parsedHistory: HistoryGraph,
): CodecResult<NativeDocumentHistoryPair> {
  const stateIndex = parsedHistory.states.findIndex(
    (state) => state.stateId === parsedHistory.currentStateId,
  );
  const currentState = stateIndex < 0 ? undefined : parsedHistory.states[stateIndex];
  if (currentState?.kind !== "snapshot" || currentState.availability !== "available") {
    return fail([
      diagnostic(
        "native-preservation.history-current-unavailable",
        "$.history.currentStateId",
        "Preservation context requires an available current snapshot to remain consistent with the document",
      ),
    ]);
  }
  const states = parsedHistory.states.map((state, index) =>
    index === stateIndex ? { ...currentState, document } : state,
  );
  const validatedHistory = parseHistoryGraph({ ...parsedHistory, states });
  if (!validatedHistory.ok) return fail(validatedHistory.diagnostics);
  return succeed({ document, history: validatedHistory.value });
}

function attachableContextFailure(record: unknown): CodecResult<NativePreservationContext> {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    return fail([
      diagnostic(
        "native-preservation.metadata-invalid",
        "$.context",
        "Preservation context must be an object",
      ),
    ]);
  }
  const safeSource = isSafeContextSource((record as { readonly source?: unknown }).source);
  if (safeSource !== null) {
    return fail([
      diagnostic(
        "native-preservation.invalid-source-reference",
        "$.source",
        `Preservation context cannot be persisted: ${safeSource}`,
      ),
    ]);
  }
  return validateContextValue(
    record,
    "$.context",
    "native-preservation.metadata-invalid",
    "Native preservation context is invalid",
  );
}

export function attachNativePreservationContext(
  document: MoleculeDocument,
  context: NativePreservationContext,
  history: HistoryGraph | null = null,
): CodecResult<NativeDocumentHistoryPair> {
  const validatedContext = attachableContextFailure(context);
  if (!validatedContext.ok) return validatedContext;
  const immutableContext = validatedContext.value;
  if (document.documentId !== immutableContext.imported.documentId) {
    return fail([
      diagnostic(
        "native-preservation.document-mismatch",
        "$.document.documentId",
        "Preservation context belongs to a different document identity",
      ),
    ]);
  }
  const metadata: Record<string, unknown> = {
    ...document.metadata,
    [NATIVE_PRESERVATION_METADATA_FIELD]: immutableContext,
  };
  const parsedDocument = parseMoleculeDocument({ ...document, metadata: metadata as JsonObject });
  if (!parsedDocument.ok) return fail(parsedDocument.diagnostics);
  if (history === null) {
    return succeed({ document: parsedDocument.value, history: null });
  }
  const parsedHistory = parseHistoryGraph(history);
  if (!parsedHistory.ok) return fail(parsedHistory.diagnostics);
  return attachContextToHistory(parsedDocument.value, parsedHistory.value);
}

export function readPersistedNativePreservationContext(
  document: MoleculeDocument,
): CodecResult<NativePreservationContext | null> {
  const stored = document.metadata[NATIVE_PRESERVATION_METADATA_FIELD];
  if (stored === undefined) return succeed(null);
  const record = asRecord(stored);
  const path = `$.metadata.${NATIVE_PRESERVATION_METADATA_FIELD}`;
  if (record === null || record["schemaVersion"] !== NATIVE_PRESERVATION_SCHEMA_VERSION) {
    return fail([
      diagnostic(
        "native-preservation.metadata-invalid",
        path,
        "Persisted native preservation context is missing or has an unsupported schemaVersion",
      ),
    ]);
  }
  const sourceIssue = isSafeContextSource(record["source"]);
  if (sourceIssue !== null) {
    return fail([
      diagnostic(
        "native-preservation.metadata-invalid",
        `${path}.source`,
        `Persisted native preservation context has an unsafe source: ${sourceIssue}`,
      ),
    ]);
  }
  const validatedContext = validateContextValue(
    record,
    path,
    "native-preservation.metadata-invalid",
    "Persisted native preservation context is invalid",
  );
  if (!validatedContext.ok) return validatedContext;
  if (validatedContext.value.imported.documentId !== document.documentId) {
    return fail([
      diagnostic(
        "native-preservation.metadata-invalid",
        `${path}.imported.documentId`,
        "Persisted native preservation context belongs to a different document identity",
      ),
    ]);
  }
  return succeed(validatedContext.value);
}

export function nativePreservationMetadata(context: NativePreservationContext): JsonObject {
  const record = context as unknown;
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    throw new RangeError("Native preservation metadata requires a valid context object");
  }
  const sourceIssue = isSafeContextSource((record as { readonly source?: unknown }).source);
  if (sourceIssue !== null) {
    throw new RangeError(`Native preservation metadata requires a safe source: ${sourceIssue}`);
  }
  const validated = validateContextValue(
    record,
    "$.context",
    "native-preservation.metadata-invalid",
    "Native preservation context is invalid",
  );
  if (!validated.ok) {
    throw new RangeError(
      `Native preservation metadata requires a valid context: ${validated.diagnostics[0]?.message ?? "invalid"}`,
    );
  }
  return {
    [NATIVE_PRESERVATION_METADATA_FIELD]: validated.value as unknown as JsonObject,
  };
}

/** True when the raw container holds a 0x07 tree or 0x0B node packet. */
export function snapgeneBytesContainPreservationHistory(bytes: Uint8Array): boolean {
  return snapgeneBytesContainHistoryPackets(bytes);
}

interface PlanUniverse {
  readonly records: Map<string, MutablePlanRecord>;
  readonly packetIds: readonly string[];
}

interface MutablePlanRecord {
  readonly recordId: string;
  readonly recordKind: NativePlannedRecord["recordKind"];
  readonly derivedDisposition: NativeDisposition;
  readonly derivedReason: string;
  disposition: NativeDisposition;
  readonly dependencyIds: string[];
  readonly referenceIds: readonly string[];
  readonly evidence: string[];
  rationale: string | null;
  proposed: NativePreservationRecordProposal | null;
}

const DOCUMENT_PACKET_ROLES = new Set<NativePacketRecord["role"]>([
  "cookie",
  "dna",
  "features",
  "primers",
  "notes",
]);

interface AssociatedNodePacket {
  readonly recordId: string;
  readonly eventId: string | null;
  readonly stateId: string | null;
}

function historyPlanRecordIds(histories: readonly (HistoryGraph | null)[]): readonly string[] {
  const ids = new Set<string>();
  for (const history of histories) {
    if (history === null) continue;
    for (const event of history.events) ids.add(`history-event:${event.id}`);
    for (const state of history.states) ids.add(`history-state:${state.stateId}`);
  }
  return [...ids];
}

function associatedNodePackets(core: CoreContext): ReadonlyMap<string, AssociatedNodePacket> {
  const associated = new Map<string, AssociatedNodePacket>();
  for (const node of core.nativeHistory.nodes) {
    if (node.nativeNodeId === core.nativeHistory.currentNodeId) continue;
    if (node.snapshotPacketRecordId === null) continue;
    associated.set(node.snapshotPacketRecordId, {
      recordId: node.snapshotPacketRecordId,
      eventId: node.eventId,
      stateId: node.stateId,
    });
  }
  return associated;
}

function addReferences(target: Set<string>, values: readonly string[]): void {
  for (const value of values) target.add(value);
}

function addNodeAssociationReferences(
  target: Set<string>,
  association: AssociatedNodePacket | undefined,
): void {
  if (association === undefined) return;
  if (association.eventId !== null) target.add(`history-event:${association.eventId}`);
  if (association.stateId !== null) target.add(`history-state:${association.stateId}`);
}

function packetReferenceIds(
  packet: NativePacketRecord,
  treeIds: readonly string[],
  historyRecordIds: readonly string[],
  associated: ReadonlyMap<string, AssociatedNodePacket>,
): readonly string[] {
  const references = new Set<string>(["document:primary"]);
  if (packet.role === "history-node") {
    addReferences(references, treeIds);
    addNodeAssociationReferences(references, associated.get(packet.recordId));
  }
  if (packet.role === "history-tree") {
    addReferences(references, historyRecordIds);
    for (const association of associated.values()) references.add(association.recordId);
  }
  return [...references];
}

function nodePacketAssociationMaps(associated: ReadonlyMap<string, AssociatedNodePacket>): {
  readonly byEventId: ReadonlyMap<string, string>;
  readonly byStateId: ReadonlyMap<string, string>;
} {
  const byEventId = new Map<string, string>();
  const byStateId = new Map<string, string>();
  for (const association of associated.values()) {
    if (association.eventId !== null) byEventId.set(association.eventId, association.recordId);
    if (association.stateId !== null) byStateId.set(association.stateId, association.recordId);
  }
  return { byEventId, byStateId };
}

function historyPacketDisposition(
  packet: NativePacketRecord,
  imported: NativeDocumentHistoryPair,
  current: NativeDocumentHistoryPair,
  preserve1: boolean,
  preserve2: boolean,
  historyChanged: boolean,
): { readonly disposition: NativeDisposition; readonly reason: string } {
  if (preserve2 && historyChanged) {
    return packet.role === "history-tree"
      ? { disposition: "REGENERATE", reason: NATIVE_REASON_CODES.historyExtension }
      : { disposition: "COPY_UNCHANGED", reason: NATIVE_REASON_CODES.historyExtension };
  }
  if (!historyChanged && preserve1) {
    return { disposition: "COPY_UNCHANGED", reason: NATIVE_REASON_CODES.historyNeutral };
  }
  if (!historyChanged && semanticDocumentEqual(imported.document, current.document)) {
    return { disposition: "COPY_UNCHANGED", reason: NATIVE_REASON_CODES.unchanged };
  }
  return { disposition: "REFUSE", reason: NATIVE_REASON_CODES.planUnsupportedChange };
}

function packetDispositionFor(
  packet: NativePacketRecord,
  imported: NativeDocumentHistoryPair,
  current: NativeDocumentHistoryPair,
  preserve1: boolean,
  preserve2: boolean,
  historyChanged: boolean,
): { readonly disposition: NativeDisposition; readonly reason: string } {
  if (packet.role === "history-tree" || packet.role === "history-node") {
    return historyPacketDisposition(
      packet,
      imported,
      current,
      preserve1,
      preserve2,
      historyChanged,
    );
  }
  return documentPacketDisposition(packet, imported.document, current.document);
}

function roleContentUnchanged(
  role: NativePacketRecord["role"],
  imported: MoleculeDocument,
  current: MoleculeDocument,
): boolean | null {
  if (role === "dna") {
    return (
      imported.residues === current.residues &&
      imported.topology === current.topology &&
      imported.strandedness === current.strandedness &&
      stableJson(imported.methylation) === stableJson(current.methylation)
    );
  }
  if (role === "features") return stableJson(imported.features) === stableJson(current.features);
  if (role === "primers") return stableJson(imported.primers) === stableJson(current.primers);
  if (role === "notes") return stableJson(imported.metadata) === stableJson(current.metadata);
  return null;
}

function documentPacketDisposition(
  packet: NativePacketRecord,
  imported: MoleculeDocument,
  current: MoleculeDocument,
): { readonly disposition: NativeDisposition; readonly reason: string } {
  if (semanticDocumentEqual(imported, current)) {
    return { disposition: "COPY_UNCHANGED", reason: NATIVE_REASON_CODES.unchanged };
  }
  if (packet.role === "cookie") {
    return { disposition: "REGENERATE", reason: NATIVE_REASON_CODES.changedDocument };
  }
  const unchanged = roleContentUnchanged(packet.role, imported, current);
  if (unchanged === true)
    return { disposition: "COPY_UNCHANGED", reason: NATIVE_REASON_CODES.unchanged };
  if (unchanged === false)
    return { disposition: "REGENERATE", reason: NATIVE_REASON_CODES.changedDocument };
  return { disposition: "COPY_UNCHANGED", reason: NATIVE_REASON_CODES.unknownMetadataPreserved };
}

function buildPlanUniverse(
  core: CoreContext,
  imported: NativeDocumentHistoryPair,
  current: NativeDocumentHistoryPair,
  levels: readonly NativePreservationLevelAssessment[],
): PlanUniverse {
  const preserve1 = levels.find((level) => level.level === "PRESERVE-1")?.eligible === true;
  const preserve2 = levels.find((level) => level.level === "PRESERVE-2")?.eligible === true;
  const historyChanged = !semanticHistoryEqual(imported.history, current.history) && !preserve1;
  const documentChanged = !semanticDocumentEqual(imported.document, current.document);
  const preserveUnchangedHistory = preserve1 || !documentChanged;
  const records = new Map<string, MutablePlanRecord>();
  const treeIds = core.nativeHistory.treePacketRecordIds;
  const historyRecordIds = historyPlanRecordIds([imported.history, current.history]);
  const associated = associatedNodePackets(core);
  const maps = nodePacketAssociationMaps(associated);
  const documentPacketIds = core.packetInventory
    .filter((packet) => DOCUMENT_PACKET_ROLES.has(packet.role))
    .map((packet) => packet.recordId);
  const packetRecords = core.packetInventory.map((packet): MutablePlanRecord => {
    const decision = packetDispositionFor(
      packet,
      imported,
      current,
      preserve1,
      preserve2,
      historyChanged,
    );
    const deps = packet.role === "history-node" && treeIds.length > 0 ? [...treeIds] : [];
    return {
      recordId: packet.recordId,
      recordKind: "packet",
      derivedDisposition: decision.disposition,
      derivedReason: decision.reason,
      disposition: decision.disposition,
      dependencyIds: deps,
      referenceIds: packetReferenceIds(packet, treeIds, historyRecordIds, associated),
      evidence: packetEvidence(packet, decision.disposition, decision.reason, core),
      rationale: null,
      proposed: null,
    };
  });
  for (const record of packetRecords) records.set(record.recordId, record);
  records.set("document:primary", {
    recordId: "document:primary",
    recordKind: "document",
    derivedDisposition: documentChanged ? "REGENERATE" : "COPY_UNCHANGED",
    derivedReason: documentChanged
      ? NATIVE_REASON_CODES.changedDocument
      : NATIVE_REASON_CODES.unchanged,
    disposition: documentChanged ? "REGENERATE" : "COPY_UNCHANGED",
    dependencyIds: [],
    referenceIds: documentPacketIds,
    evidence: documentChanged
      ? [`current-document-sha256:${nativeDocumentFingerprint(current.document)}`]
      : [`document-sha256:${nativeDocumentFingerprint(imported.document)}`],
    rationale: null,
    proposed: null,
  });
  addHistoryPlanRecords(
    records,
    imported.history,
    current.history,
    preserve2,
    historyChanged,
    preserveUnchangedHistory,
    treeIds,
    maps.byEventId,
    maps.byStateId,
  );
  return { records, packetIds: core.packetInventory.map((packet) => packet.recordId) };
}

function packetEvidence(
  packet: NativePacketRecord,
  disposition: NativeDisposition,
  reason: string,
  core: CoreContext,
): string[] {
  if (disposition === "COPY_UNCHANGED") {
    return [
      `source-record-sha256:${packet.payloadRef.sha256}`,
      `source-record-length:${String(packet.payloadRef.byteLength)}`,
      `source-sha256:${core.source.contentDigest.value}`,
    ];
  }
  if (disposition === "REGENERATE") {
    const rule =
      reason === NATIVE_REASON_CODES.historyExtension ? "history-extension" : "document-material";
    return [`current-record-kind:${packet.role}`, `regeneration-rule:${rule}`];
  }
  if (disposition === "REFUSE") {
    return [`reason:${reason}`, "source-preserved:true"];
  }
  return [];
}

function stableHistoryDependencies(history: HistoryGraph | null): Map<string, readonly string[]> {
  const deps = new Map<string, readonly string[]>();
  if (history === null) return deps;
  const producerByState = new Map<string, string>();
  for (const event of history.events) {
    for (const stateId of event.outputStateIds) {
      producerByState.set(stateId, event.id);
    }
  }
  for (const event of history.events) {
    const ids = [
      ...event.parents.map((id) => `history-event:${id}`),
      ...event.inputs.map((input) => `history-state:${input.stateId}`),
    ];
    deps.set(`history-event:${event.id}`, [...new Set(ids)]);
  }
  for (const state of history.states) {
    const producer = producerByState.get(state.stateId);
    deps.set(
      `history-state:${state.stateId}`,
      producer === undefined ? [] : [`history-event:${producer}`],
    );
  }
  return deps;
}

function historyPlanRecord(
  recordId: string,
  recordKind: "history-event" | "history-state",
  disposition: NativeDisposition,
  historyChanged: boolean,
  deps: ReadonlyMap<string, readonly string[]>,
  referenceIds: readonly string[],
  evidence: readonly string[],
  removed: boolean,
): MutablePlanRecord {
  return {
    recordId,
    recordKind,
    derivedDisposition: disposition,
    derivedReason: removed
      ? NATIVE_REASON_CODES.planUnsupportedChange
      : planEntityReason(disposition, historyChanged),
    disposition,
    dependencyIds: [...(deps.get(recordId) ?? [])],
    referenceIds: [...new Set(referenceIds)],
    evidence: [...evidence],
    rationale: null,
    proposed: null,
  };
}

function historyEventPlanRecord(
  event: HistoryEvent,
  exists: boolean,
  removed: boolean,
  preserve2: boolean,
  historyChanged: boolean,
  preserveUnchangedHistory: boolean,
  deps: ReadonlyMap<string, readonly string[]>,
  currentHistory: HistoryGraph | null,
  referenceIds: readonly string[],
): MutablePlanRecord {
  const disposition = removed
    ? "REFUSE"
    : planEntityDisposition(exists, preserve2, historyChanged, preserveUnchangedHistory);
  return historyPlanRecord(
    `history-event:${event.id}`,
    "history-event",
    disposition,
    historyChanged,
    deps,
    referenceIds,
    [
      `event-id:${event.id}`,
      `history-sha256:${nativeHistoryFingerprint(currentHistory) ?? "null"}`,
    ],
    removed,
  );
}

function historyStatePlanRecord(
  state: HistoryState,
  exists: boolean,
  removed: boolean,
  preserve2: boolean,
  historyChanged: boolean,
  preserveUnchangedHistory: boolean,
  deps: ReadonlyMap<string, readonly string[]>,
  referenceIds: readonly string[],
): MutablePlanRecord {
  const disposition = removed
    ? "REFUSE"
    : planEntityDisposition(exists, preserve2, historyChanged, preserveUnchangedHistory);
  return historyPlanRecord(
    `history-state:${state.stateId}`,
    "history-state",
    disposition,
    historyChanged,
    deps,
    referenceIds,
    [`state-id:${state.stateId}`, `state-kind:${state.kind}`],
    removed,
  );
}

function mergedHistoryDependencies(
  importedHistory: HistoryGraph | null,
  currentHistory: HistoryGraph | null,
): Map<string, readonly string[]> {
  return new Map([
    ...stableHistoryDependencies(importedHistory),
    ...stableHistoryDependencies(currentHistory),
  ]);
}

function historyEventReferenceIds(
  event: HistoryEvent,
  treeIds: readonly string[],
  nodePacketByEventId: ReadonlyMap<string, string>,
): readonly string[] {
  const references = [
    ...event.outputStateIds.map((stateId) => `history-state:${stateId}`),
    ...event.children.map((eventId) => `history-event:${eventId}`),
    ...treeIds,
  ];
  const nodePacketId = nodePacketByEventId.get(event.id);
  if (nodePacketId !== undefined) references.push(nodePacketId);
  return references;
}

function historyStateReferenceIds(
  state: HistoryState,
  treeIds: readonly string[],
  nodePacketByStateId: ReadonlyMap<string, string>,
): readonly string[] {
  const references = [...treeIds];
  const nodePacketId = nodePacketByStateId.get(state.stateId);
  if (nodePacketId !== undefined) references.push(nodePacketId);
  return references;
}

function addHistoryEventPlanRecords(
  records: Map<string, MutablePlanRecord>,
  importedEvents: ReadonlyMap<string, HistoryEvent>,
  currentEvents: ReadonlyMap<string, HistoryEvent>,
  preserve2: boolean,
  historyChanged: boolean,
  preserveUnchangedHistory: boolean,
  deps: ReadonlyMap<string, readonly string[]>,
  currentHistory: HistoryGraph | null,
  treeIds: readonly string[],
  nodePacketByEventId: ReadonlyMap<string, string>,
): void {
  for (const id of new Set([...importedEvents.keys(), ...currentEvents.keys()])) {
    const currentEvent = currentEvents.get(id);
    const importedEvent = importedEvents.get(id);
    const event = currentEvent ?? importedEvent;
    if (event === undefined) continue;
    const record = historyEventPlanRecord(
      event,
      importedEvent !== undefined,
      currentEvent === undefined,
      preserve2,
      historyChanged,
      preserveUnchangedHistory,
      deps,
      currentHistory,
      historyEventReferenceIds(event, treeIds, nodePacketByEventId),
    );
    records.set(record.recordId, record);
  }
}

function addHistoryStatePlanRecords(
  records: Map<string, MutablePlanRecord>,
  importedStates: ReadonlyMap<string, HistoryState>,
  currentStates: ReadonlyMap<string, HistoryState>,
  preserve2: boolean,
  historyChanged: boolean,
  preserveUnchangedHistory: boolean,
  deps: ReadonlyMap<string, readonly string[]>,
  treeIds: readonly string[],
  nodePacketByStateId: ReadonlyMap<string, string>,
): void {
  for (const id of new Set([...importedStates.keys(), ...currentStates.keys()])) {
    const currentState = currentStates.get(id);
    const importedState = importedStates.get(id);
    const state = currentState ?? importedState;
    if (state === undefined) continue;
    const record = historyStatePlanRecord(
      state,
      importedState !== undefined,
      currentState === undefined,
      preserve2,
      historyChanged,
      preserveUnchangedHistory,
      deps,
      historyStateReferenceIds(state, treeIds, nodePacketByStateId),
    );
    records.set(record.recordId, record);
  }
}

function addHistoryPlanRecords(
  records: Map<string, MutablePlanRecord>,
  importedHistory: HistoryGraph | null,
  currentHistory: HistoryGraph | null,
  preserve2: boolean,
  historyChanged: boolean,
  preserveUnchangedHistory: boolean,
  treeIds: readonly string[],
  nodePacketByEventId: ReadonlyMap<string, string>,
  nodePacketByStateId: ReadonlyMap<string, string>,
): void {
  const importedEvents = new Map(importedHistory?.events.map((event) => [event.id, event]) ?? []);
  const currentEvents = new Map(currentHistory?.events.map((event) => [event.id, event]) ?? []);
  const importedStates = new Map(
    importedHistory?.states.map((state) => [state.stateId, state]) ?? [],
  );
  const currentStates = new Map(
    currentHistory?.states.map((state) => [state.stateId, state]) ?? [],
  );
  const deps = mergedHistoryDependencies(importedHistory, currentHistory);
  addHistoryEventPlanRecords(
    records,
    importedEvents,
    currentEvents,
    preserve2,
    historyChanged,
    preserveUnchangedHistory,
    deps,
    currentHistory,
    treeIds,
    nodePacketByEventId,
  );
  addHistoryStatePlanRecords(
    records,
    importedStates,
    currentStates,
    preserve2,
    historyChanged,
    preserveUnchangedHistory,
    deps,
    treeIds,
    nodePacketByStateId,
  );
}

function planEntityDisposition(
  existing: boolean,
  preserve2: boolean,
  historyChanged: boolean,
  preserveUnchangedHistory: boolean,
): NativeDisposition {
  if (!historyChanged) return preserveUnchangedHistory ? "COPY_UNCHANGED" : "REFUSE";
  if (preserve2) return existing ? "COPY_UNCHANGED" : "ADD";
  return "REFUSE";
}

function planEntityReason(disposition: NativeDisposition, historyChanged: boolean): string {
  if (disposition === "ADD") return NATIVE_REASON_CODES.historyExtension;
  if (disposition === "REFUSE") return NATIVE_REASON_CODES.planUnsupportedChange;
  return historyChanged ? NATIVE_REASON_CODES.historyExtension : NATIVE_REASON_CODES.unchanged;
}

function failPlan(code: string, path: string, message: string) {
  return fail([diagnostic(code, path, message)]);
}

interface ProposalFailure {
  readonly code: string;
  readonly message: string;
}

function proposalShapeFailure(proposal: unknown): ProposalFailure | null {
  if (typeof proposal !== "object" || proposal === null || Array.isArray(proposal)) {
    return {
      code: NATIVE_REASON_CODES.planInvalidDisposition,
      message: "Disposition proposal must be an object",
    };
  }
  const recordId = (proposal as { readonly recordId?: unknown }).recordId;
  if (typeof recordId !== "string" || recordId.length === 0) {
    return {
      code: NATIVE_REASON_CODES.planUnknownRecord,
      message: "Disposition proposal must name a record",
    };
  }
  return null;
}

function removalEvidenceFailure(
  proposal: NativePreservationRecordProposal,
): ProposalFailure | null {
  if (proposal.disposition !== "REMOVE_INTENTIONALLY") return null;
  const rationaleValid =
    typeof proposal.rationale === "string" && proposal.rationale.trim().length > 0;
  const evidence = proposal.evidence;
  const evidenceValid =
    Array.isArray(evidence) &&
    evidence.length > 0 &&
    evidence.every((entry) => typeof entry === "string" && entry.trim().length > 0);
  if (rationaleValid && evidenceValid) return null;
  return {
    code: NATIVE_REASON_CODES.planRemovalEvidence,
    message: "REMOVE_INTENTIONALLY requires a non-empty rationale and evidence",
  };
}

function basicProposalFailure(
  proposal: NativePreservationRecordProposal,
  universe: PlanUniverse,
  seen: ReadonlySet<string>,
): ProposalFailure | null {
  if (seen.has(proposal.recordId)) {
    return {
      code: NATIVE_REASON_CODES.planDuplicateIdentity,
      message: `Duplicate disposition proposal for record ${proposal.recordId}`,
    };
  }
  if (!NATIVE_SERIALIZATION_DISPOSITIONS.includes(proposal.disposition)) {
    return {
      code: NATIVE_REASON_CODES.planInvalidDisposition,
      message: `Unsupported disposition ${JSON.stringify(proposal.disposition)}`,
    };
  }
  if (!universe.records.has(proposal.recordId)) {
    return {
      code: NATIVE_REASON_CODES.planUnknownRecord,
      message: `Disposition names unknown record ${proposal.recordId}`,
    };
  }
  return removalEvidenceFailure(proposal);
}

function proposalConflictFailure(
  proposal: NativePreservationRecordProposal,
  target: MutablePlanRecord,
): ProposalFailure | null {
  if (proposal.disposition === "REMOVE_INTENTIONALLY" || proposal.disposition === "REFUSE") {
    return null;
  }
  return proposal.disposition === target.derivedDisposition
    ? null
    : {
        code: NATIVE_REASON_CODES.planConflictingDisposition,
        message: `${proposal.disposition} conflicts with the derived ${target.derivedDisposition} disposition for ${proposal.recordId}`,
      };
}

function blanketOpaqueCopyProposal(
  proposals: readonly NativePreservationRecordProposal[],
  universe: PlanUniverse,
  changed: boolean,
): boolean {
  if (!changed || universe.packetIds.length === 0) return false;
  const packetIds = new Set(universe.packetIds);
  const copied = new Set(
    proposals
      .filter(
        (proposal) => proposal.disposition === "COPY_UNCHANGED" && packetIds.has(proposal.recordId),
      )
      .map((proposal) => proposal.recordId),
  );
  return copied.size === packetIds.size;
}

function validateProposalSet(
  proposals: readonly NativePreservationRecordProposal[],
  universe: PlanUniverse,
  documentOrHistoryChanged: boolean,
): CodecResult<null> {
  const seen = new Set<string>();
  for (const proposal of proposals) {
    const shape = proposalShapeFailure(proposal);
    if (shape !== null) {
      return failPlan(shape.code, "$.proposedDispositions", shape.message);
    }
    const basic = basicProposalFailure(proposal, universe, seen);
    if (basic !== null) {
      return failPlan(
        basic.code,
        `$.proposedDispositions[${JSON.stringify(proposal.recordId)}]`,
        basic.message,
      );
    }
    seen.add(proposal.recordId);
  }
  if (blanketOpaqueCopyProposal(proposals, universe, documentOrHistoryChanged)) {
    return failPlan(
      NATIVE_REASON_CODES.planBlanketOpaqueCopy,
      "$.proposedDispositions",
      "Changed document or History cannot copy every packet as blanket opaque bytes",
    );
  }
  for (const proposal of proposals) {
    const target = universe.records.get(proposal.recordId) as MutablePlanRecord;
    const conflict = proposalConflictFailure(proposal, target);
    if (conflict !== null) {
      return failPlan(
        conflict.code,
        `$.proposedDispositions[${JSON.stringify(proposal.recordId)}]`,
        conflict.message,
      );
    }
  }
  return succeed(null);
}

function applyProposals(
  proposals: readonly NativePreservationRecordProposal[],
  universe: PlanUniverse,
): void {
  for (const proposal of proposals) {
    const target = universe.records.get(proposal.recordId);
    if (target === undefined) continue;
    target.proposed = proposal;
    target.disposition = proposal.disposition;
    if (proposal.rationale !== undefined) target.rationale = proposal.rationale;
  }
}

function dependencyOrderFor(universe: PlanUniverse): CodecResult<readonly string[]> {
  const order: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (recordId: string): CodecResult<null> => {
    const current = state.get(recordId);
    if (current === "done") return succeed(null);
    if (current === "visiting") {
      return failPlan(
        NATIVE_REASON_CODES.planDanglingDependency,
        `$.records[${JSON.stringify(recordId)}].dependencies`,
        `Dependency cycle detected at ${recordId}`,
      );
    }
    const record = universe.records.get(recordId);
    if (record === undefined) {
      return failPlan(
        NATIVE_REASON_CODES.planDanglingDependency,
        `$.records[${JSON.stringify(recordId)}]`,
        `Dependency references missing record ${recordId}`,
      );
    }
    state.set(recordId, "visiting");
    for (const dependency of record.dependencyIds) {
      if (!universe.records.has(dependency)) {
        return failPlan(
          NATIVE_REASON_CODES.planDanglingDependency,
          `$.records[${JSON.stringify(recordId)}].dependencies`,
          `Record ${recordId} depends on missing record ${dependency}`,
        );
      }
      const nested = visit(dependency);
      if (!nested.ok) return nested;
    }
    state.set(recordId, "done");
    order.push(recordId);
    return succeed(null);
  };
  for (const recordId of universe.records.keys()) {
    const visited = visit(recordId);
    if (!visited.ok) return visited;
  }
  return succeed(order);
}

function dependencyRelationFailure(
  record: MutablePlanRecord,
  dependency: MutablePlanRecord,
): ProposalFailure | null {
  if (
    dependency.disposition === "REMOVE_INTENTIONALLY" &&
    record.disposition !== "REMOVE_INTENTIONALLY" &&
    record.disposition !== "REFUSE"
  ) {
    return {
      code: NATIVE_REASON_CODES.planDanglingDependency,
      message: `Record ${record.recordId} depends on intentionally removed record ${dependency.recordId}`,
    };
  }
  if (
    record.disposition === "COPY_UNCHANGED" &&
    (dependency.disposition === "REMOVE_INTENTIONALLY" || dependency.disposition === "REFUSE")
  ) {
    return {
      code: NATIVE_REASON_CODES.planConflictingDisposition,
      message: `COPY_UNCHANGED record ${record.recordId} depends on ${dependency.disposition} record ${dependency.recordId}`,
    };
  }
  return record.disposition === "ADD" && dependency.disposition === "REFUSE"
    ? {
        code: NATIVE_REASON_CODES.planDanglingDependency,
        message: `Added record ${record.recordId} depends on refused record ${dependency.recordId}`,
      }
    : null;
}

function validateDependencyDispositions(universe: PlanUniverse): CodecResult<null> {
  for (const record of universe.records.values()) {
    for (const dependencyId of record.dependencyIds) {
      const dependency = universe.records.get(dependencyId);
      if (dependency === undefined) continue;
      const failure = dependencyRelationFailure(record, dependency);
      if (failure !== null) {
        return failPlan(
          failure.code,
          `$.records[${JSON.stringify(record.recordId)}].dependencies`,
          failure.message,
        );
      }
    }
  }
  return succeed(null);
}

function referenceRelationFailure(
  record: MutablePlanRecord,
  reference: MutablePlanRecord,
): ProposalFailure | null {
  if (record.disposition === "REMOVE_INTENTIONALLY" || record.disposition === "REFUSE") {
    return null;
  }
  if (reference.disposition === "REMOVE_INTENTIONALLY") {
    return {
      code: NATIVE_REASON_CODES.planDanglingDependency,
      message: `Record ${record.recordId} references intentionally removed record ${reference.recordId}`,
    };
  }
  if (reference.disposition !== "REFUSE") return null;
  return record.disposition === "COPY_UNCHANGED"
    ? {
        code: NATIVE_REASON_CODES.planConflictingDisposition,
        message: `COPY_UNCHANGED record ${record.recordId} references refused record ${reference.recordId}`,
      }
    : {
        code: NATIVE_REASON_CODES.planDanglingDependency,
        message: `Record ${record.recordId} references refused record ${reference.recordId}`,
      };
}

function validateReferenceDispositions(universe: PlanUniverse): CodecResult<null> {
  for (const record of universe.records.values()) {
    for (const referenceId of record.referenceIds) {
      const reference = universe.records.get(referenceId);
      if (reference === undefined) {
        return failPlan(
          NATIVE_REASON_CODES.planDanglingDependency,
          `$.records[${JSON.stringify(record.recordId)}].references`,
          `Record ${record.recordId} references missing record ${referenceId}`,
        );
      }
      const failure = referenceRelationFailure(record, reference);
      if (failure !== null) {
        return failPlan(
          failure.code,
          `$.records[${JSON.stringify(record.recordId)}].references`,
          failure.message,
        );
      }
    }
  }
  return succeed(null);
}

function planDiagnosticsFor(
  universe: PlanUniverse,
  historyChanged: boolean,
  preserve2: boolean,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  if (historyChanged && !preserve2) {
    diagnostics.push(
      warning(
        NATIVE_REASON_CODES.planUnsupportedChange,
        "$.current.history",
        "History change does not match a supported extension; affected records are refused",
      ),
    );
  }
  for (const record of universe.records.values()) {
    if (record.disposition === "REFUSE") {
      diagnostics.push(
        warning(
          NATIVE_REASON_CODES.planRecordRefused,
          `$.records[${JSON.stringify(record.recordId)}]`,
          `Record ${record.recordId} is refused: ${record.rationale ?? record.derivedReason}`,
        ),
      );
    }
  }
  return diagnostics;
}

function finalizePlanRecord(
  record: MutablePlanRecord,
  sourceCore: CoreContext,
): NativePlannedRecord {
  const disposition = record.disposition;
  const required = NATIVE_DISPOSITION_EVIDENCE[disposition];
  const evidence =
    disposition === "REFUSE"
      ? [
          `reason:${record.rationale ?? record.derivedReason}`,
          `source-sha256:${sourceCore.source.contentDigest.value}`,
        ]
      : disposition === "REMOVE_INTENTIONALLY"
        ? [
            `rationale:${record.rationale ?? ""}`,
            `dependency-closure:${record.dependencyIds.length === 0 ? "empty" : record.dependencyIds.join(",")}`,
          ]
        : record.evidence;
  return {
    recordId: record.recordId,
    recordKind: record.recordKind,
    disposition,
    reasonCode:
      disposition === "REFUSE"
        ? record.derivedReason
        : disposition === "REMOVE_INTENTIONALLY"
          ? NATIVE_REASON_CODES.planRemovalIntentional
          : record.derivedReason,
    requiredEvidence: required,
    evidence,
    dependencyIds: record.dependencyIds,
  };
}

function parsePlanHistory(history: HistoryGraph | null): CodecResult<HistoryGraph | null> {
  if (history === null) return succeed(null);
  const parsed = parseHistoryGraph(history);
  return parsed.ok ? succeed(parsed.value) : fail(parsed.diagnostics);
}

function parsePlanPair(pair: NativeDocumentHistoryPair): CodecResult<NativeDocumentHistoryPair> {
  const document = parseMoleculeDocument(pair.document);
  if (!document.ok) return fail(document.diagnostics);
  const history = parsePlanHistory(pair.history);
  if (!history.ok) return history;
  return succeed({ document: document.value, history: history.value });
}

function planTargetFailure(input: NativeSerializationPlanInput): CodecResult<null> | null {
  if (
    input.targetFormatId === undefined ||
    input.targetFormatId === NATIVE_PRESERVATION_FORMAT_ID
  ) {
    return null;
  }
  return failPlan(
    NATIVE_REASON_CODES.planUnsupportedChange,
    "$.targetFormatId",
    `Serialization planning supports only ${NATIVE_PRESERVATION_FORMAT_ID}`,
  );
}

function contextRequirementFailure(
  input: NativeSerializationPlanInput,
  observation: NativePreservationObservation,
): CodecResult<null> | null {
  const freshness = verifyNativePreservationContext(input.context, observation);
  if (freshness.fresh) return null;
  const code =
    freshness.status === "source-missing"
      ? NATIVE_REASON_CODES.planMissingSource
      : NATIVE_REASON_CODES.planStaleContext;
  return failPlan(
    code,
    "$.context",
    `Preservation context is ${freshness.status}: ${freshness.reasonCodes.join(", ")}`,
  );
}

function duplicateContextFailure(input: NativeSerializationPlanInput): CodecResult<null> | null {
  const duplicates = input.context.nativeHistory.duplicateNodePacketIds;
  if (duplicates.length === 0) return null;
  return failPlan(
    NATIVE_REASON_CODES.planDuplicateIdentity,
    "$.context.nativeHistory.duplicateNodePacketIds",
    `Duplicate native node identities: ${duplicates.join(", ")}`,
  );
}

interface PreparedPlanInputs {
  readonly imported: NativeDocumentHistoryPair;
  readonly current: NativeDocumentHistoryPair;
  readonly observation: NativePreservationObservation;
}

function preparePlanInputs(
  input: NativeSerializationPlanInput,
  sourceBytes: Uint8Array,
): CodecResult<PreparedPlanInputs> {
  const targetFailure = planTargetFailure(input);
  if (targetFailure !== null) return fail(targetFailure.diagnostics);
  const imported = parsePlanPair(input.imported);
  if (!imported.ok) return imported;
  const current = parsePlanPair(input.current);
  if (!current.ok) return current;
  const observation: NativePreservationObservation = {
    sourceBytes,
    imported: imported.value,
    current: current.value,
  };
  const contextFailure = contextRequirementFailure(input, observation);
  if (contextFailure !== null) return fail(contextFailure.diagnostics);
  const duplicateFailure = duplicateContextFailure(input);
  if (duplicateFailure !== null) return fail(duplicateFailure.diagnostics);
  return succeed({ imported: imported.value, current: current.value, observation });
}

function finalizeNativePlan(
  context: NativePreservationContext,
  imported: NativeDocumentHistoryPair,
  current: NativeDocumentHistoryPair,
  levels: readonly NativePreservationLevelAssessment[],
  universe: PlanUniverse,
  order: readonly string[],
): NativeSerializationPlan {
  const { eligibility: _eligibility, ...core } = context;
  void _eligibility;
  const preserve1 = levels.find((level) => level.level === "PRESERVE-1")?.eligible === true;
  const historyChanged = !semanticHistoryEqual(imported.history, current.history) && !preserve1;
  const preserve2 = levels.find((level) => level.level === "PRESERVE-2")?.eligible === true;
  const records = order.map((recordId) =>
    finalizePlanRecord(universe.records.get(recordId) as MutablePlanRecord, core),
  );
  const refused = records.some((record) => record.disposition === "REFUSE");
  return deepFreeze({
    schemaVersion: NATIVE_PRESERVATION_SCHEMA_VERSION,
    sourceId: context.source.sourceId,
    targetFormatId: NATIVE_PRESERVATION_FORMAT_ID,
    status: refused ? "refused" : "planned",
    imported: {
      documentFingerprint: nativeDocumentFingerprint(imported.document),
      historyFingerprint: nativeHistoryFingerprint(imported.history),
    },
    current: {
      documentFingerprint: nativeDocumentFingerprint(current.document),
      historyFingerprint: nativeHistoryFingerprint(current.history),
    },
    levels,
    records,
    dependencyOrder: order,
    diagnostics: planDiagnosticsFor(universe, historyChanged, preserve2),
    emitsNativeBytes: false,
    writerDispatch: "disabled",
  });
}

export function planNativeSerialization(
  input: NativeSerializationPlanInput,
): CodecResult<NativeSerializationPlan> {
  const sourceBytes = input.sourceBytes ?? null;
  if (sourceBytes === null) {
    return failPlan(
      NATIVE_REASON_CODES.planMissingSource,
      "$.sourceBytes",
      "Serialization planning requires source bytes to verify the bound context",
    );
  }
  const prepared = preparePlanInputs(input, sourceBytes);
  if (!prepared.ok) return prepared;
  const { imported, current, observation } = prepared.value;
  const assessment = assessNativePreservation(input.context, observation);
  const levels = assessment.levels;
  const { eligibility: _eligibility, ...core } = input.context;
  void _eligibility;
  const universe = buildPlanUniverse(core, imported, current, levels);
  const changed =
    !semanticDocumentEqual(imported.document, current.document) ||
    !semanticHistoryEqual(imported.history, current.history);
  const proposals = input.proposedDispositions ?? [];
  const proposalValidation = validateProposalSet(proposals, universe, changed);
  if (!proposalValidation.ok) return proposalValidation;
  applyProposals(proposals, universe);
  const referenceValidation = validateReferenceDispositions(universe);
  if (!referenceValidation.ok) return referenceValidation;
  const order = dependencyOrderFor(universe);
  if (!order.ok) return order;
  const dependencyValidation = validateDependencyDispositions(universe);
  if (!dependencyValidation.ok) return dependencyValidation;
  return succeed(
    finalizeNativePlan(input.context, imported, current, levels, universe, order.value),
  );
}
