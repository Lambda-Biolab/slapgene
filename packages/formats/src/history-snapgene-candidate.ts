/**
 * Production-owned controlled native SnapGene History candidate emitter.
 *
 * This module owns the reusable source identity binding, source document and
 * graph validation, ID allocation, serialization planning, snapshot
 * representation, record and container assembly, internal candidate
 * verification, and evidence reporting for bounded linear native History
 * continuation profiles. It is production-consumed through the disabled writer
 * dispatch boundary and is not exported from the package entry point. No
 * profile establishes reference-application acceptance, general mutation
 * eligibility, or an enabled production save path.
 */
import { createHash } from "node:crypto";

import {
  parseHistoryGraph,
  parseMoleculeDocument,
  stableJson,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
} from "@slapgene/core";
import { compress, decompress, initWasmSync } from "lzma-wasm";

import { diagnostic, fail, succeed, type CodecFailure, type CodecResult } from "./diagnostics.js";
import { decodeSnapgeneNativeDocumentHistory } from "./history-snapgene-reader.js";
import {
  nativeHistoryProfiles,
  type ControlledHistoryDiagnosticCode,
  type ControlledHistoryOperationProfile,
} from "./history-snapgene-profiles.js";
import { FORMAT_LIMITS } from "./limits.js";
import { historyFingerprint } from "./history-fingerprint.js";
import { parseSnapGeneDna } from "./snapgene.js";
import { escapeXmlAttribute, parseXml, type XmlElement } from "./xml.js";

type ControlledHistoryOperationLabel = ControlledHistoryOperationProfile["operation"]["label"];
type ControlledHistoryRepresentationKind =
  ControlledHistoryOperationProfile["operation"]["representation"]["kind"];
type ControlledHistorySnapshotAvailability =
  ControlledHistoryOperationProfile["snapshotAvailability"];
type ControlledHistoryReferenceAcceptance =
  ControlledHistoryOperationProfile["referenceAcceptance"];

const TREE_PACKET = 0x07;
const NODE_PACKET = 0x0b;
const COOKIE_PACKET = 0x09;
const DNA_PACKET = 0x00;
const FEATURES_PACKET = 0x0a;
const PRIMERS_PACKET = 0x05;
const NOTES_PACKET = 0x06;
// Native SnapGene base packets observed in the reference-returned cold-close
// document. They are preserved byte-for-byte as opaque base packets; unlisted
// types still fail the controlled source layout guard.
const NATIVE_OPAQUE_BASE_PACKETS = new Set([
  0x03, // enzyme recognition set
  0x08, // additional sequence properties
  0x0d, // active enzyme set
  0x0e, // custom enzyme sets
  0x11, // aligned sequences
  0x1c, // enzyme visibilities
  0x23, // unknown native metadata retained by the reference return
]);
const ALLOWED_BASE_PACKETS = new Set([
  COOKIE_PACKET,
  DNA_PACKET,
  FEATURES_PACKET,
  PRIMERS_PACKET,
  NOTES_PACKET,
  ...NATIVE_OPAQUE_BASE_PACKETS,
]);
const NODE_RECORD_VERSION = 1;
const WRITER_STAMP = 30;
const SNAPSHOT_SECTION_COUNT = 1;
const SNAPSHOT_LOWERCASE_COUNT = 0;
const SNAPSHOT_SECTION_MARKER = 0x01;
const SNAPSHOT_XML_TAG = 0x1e;
const MIN_CONTROLLED_HISTORY_EVENTS = 2;
// A source with N events nests N Node elements. The next emitted tree wraps
// that chain in one new current Node plus the HistoryTree root, so its depth is
// N + 2. Derive the event bound from the shared XML nesting limit instead of a
// fixture-specific count while the byte, block and file limits stay enforced.
// The retained root Node subtree must also fit beneath those two wrapper
// levels, so additional nested tree content cannot exceed the same limit.
const CONTROLLED_HISTORY_TREE_WRAPPER_DEPTH = 1;
const CONTROLLED_HISTORY_CANDIDATE_NODE_DEPTH = 1;
const MAX_RETAINED_HISTORY_TREE_NODE_DEPTH =
  FORMAT_LIMITS.maxXmlDepth -
  CONTROLLED_HISTORY_TREE_WRAPPER_DEPTH -
  CONTROLLED_HISTORY_CANDIDATE_NODE_DEPTH;
const MAX_CONTROLLED_HISTORY_EVENTS = MAX_RETAINED_HISTORY_TREE_NODE_DEPTH;

const MAX_TREE_BYTES = FORMAT_LIMITS.maxXmlBytes;
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const MAX_PACKET_BYTES = FORMAT_LIMITS.maxRawBlockBytes;
const PACKED_CODE_BY_BASE: Readonly<Record<string, number>> = Object.freeze({
  G: 0,
  A: 1,
  T: 2,
  C: 3,
});

const CODE: Readonly<
  Record<"invalid" | "unsupported" | "unverified" | "tooLarge", ControlledHistoryDiagnosticCode>
> = nativeHistoryProfiles.CODES;

export interface NativeHistorySource {
  readonly bytes: Uint8Array;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
  readonly binding: {
    readonly bytesSha256: string;
    readonly documentFingerprint: string;
    readonly historyFingerprint: string;
  };
}

type AvailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "available" }
>;

interface RawBlock {
  readonly type: number;
  readonly payload: Uint8Array;
}

interface SourceBlockLayout {
  readonly dnaBlock: RawBlock;
  readonly treeBlock: RawBlock;
  readonly nodeBlocks: readonly RawBlock[];
}

interface ValidatedSourceContainer {
  readonly blocks: readonly RawBlock[];
  readonly dnaBlock: RawBlock;
  readonly promotedRootNodeXml: string;
}

interface AllocatedHistoryNodeIds {
  readonly priorCurrentNodeId: number;
  readonly newCurrentNodeId: number;
}

interface EditedDocumentPlan {
  readonly document: MoleculeDocument;
}

interface PriorSnapshotRepresentation {
  readonly stream: Uint8Array;
}

interface CandidateSerializationPlan {
  readonly compressedTree: Uint8Array;
  readonly priorCurrentNodePacket: Uint8Array;
  readonly dnaPayload: Uint8Array;
}

interface PreparedSourceContext {
  readonly source: NativeHistorySource;
  readonly document: MoleculeDocument;
  readonly successorRevision: number;
  readonly graph: ControlledHistoryChain;
  readonly ids: AllocatedHistoryNodeIds;
  readonly container: ValidatedSourceContainer;
}

interface ControlledHistoryCandidateEvidence {
  readonly profile: string;
  readonly operation: ControlledHistoryOperationLabel;
  readonly representation: ControlledHistoryRepresentationKind;
  readonly operationSummary: Readonly<Record<string, string>>;
  readonly sourceBytesSha256: string;
  readonly sourceDocumentFingerprint: string;
  readonly sourceHistoryFingerprint: string;
  readonly candidateBytesSha256: string;
  readonly candidateByteLength: number;
  readonly sourceEventCount: number;
  readonly candidateEventCount: number;
  readonly snapshotAvailability: ControlledHistorySnapshotAvailability["scope"];
  readonly preservationDependencies: readonly string[];
  readonly internalVerification: "verified";
  readonly referenceAcceptance: ControlledHistoryReferenceAcceptance;
}

export interface ControlledHistoryEmission {
  readonly bytes: Uint8Array;
  readonly evidence: ControlledHistoryCandidateEvidence;
}

let xzReady = false;

function ensureXz(): void {
  if (!xzReady) {
    initWasmSync();
    xzReady = true;
  }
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

function writeUint32(value: number): Uint8Array {
  const output = new Uint8Array(4);
  new DataView(output.buffer).setUint32(0, value, false);
  return output;
}

function tlvBytes(type: number, payload: Uint8Array): Uint8Array {
  return concatBytes([new Uint8Array([type]), writeUint32(payload.length), payload]);
}

function compressXz(bytes: Uint8Array): Uint8Array {
  ensureXz();
  return compress(bytes, { format: "xz", level: 6 });
}

function decompressXz(payload: Uint8Array): Uint8Array {
  ensureXz();
  return decompress(payload);
}

function parseTlvBlocks(bytes: Uint8Array): CodecResult<readonly RawBlock[]> {
  const blocks: RawBlock[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 5 > bytes.length) {
      return fail([
        diagnostic(
          CODE.invalid,
          "$.source.bytes",
          `Source document has a truncated block header at byte ${String(offset)}`,
        ),
      ]);
    }
    const type = bytes[offset] as number;
    const length = view.getUint32(offset + 1, false);
    const start = offset + 5;
    const end = start + length;
    if (end > bytes.length) {
      return fail([
        diagnostic(
          CODE.invalid,
          "$.source.bytes",
          `Source block 0x${type.toString(16)} declares ${String(length)} bytes past the end`,
        ),
      ]);
    }
    if (blocks.length >= FORMAT_LIMITS.maxBlocks) {
      return fail([
        diagnostic(
          CODE.tooLarge,
          "$.source.bytes",
          `Source block count exceeds ${String(FORMAT_LIMITS.maxBlocks)}`,
        ),
      ]);
    }
    blocks.push({ type, payload: bytes.subarray(start, end) });
    offset = end;
  }
  return succeed(blocks);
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

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function documentFingerprintFor(document: MoleculeDocument): string {
  return createHash("sha256").update(stableJson(document)).digest("hex");
}

function validatedHistoryFingerprintFor(history: HistoryGraph): string {
  const value = historyFingerprint(history);
  if (value === null) {
    throw new RangeError("Native History candidate requires a validated History graph");
  }
  return value;
}

function bindNativeHistorySource(
  bytes: Uint8Array,
  document: MoleculeDocument,
  history: HistoryGraph,
): NativeHistorySource {
  const parsedDocument = parseMoleculeDocument(document);
  if (!parsedDocument.ok) {
    throw new RangeError("Native History source binding requires a validated document");
  }
  const parsedHistory = parseHistoryGraph(history);
  if (!parsedHistory.ok) {
    throw new RangeError("Native History source binding requires a validated History graph");
  }
  return {
    bytes,
    document: parsedDocument.value,
    history: parsedHistory.value,
    binding: {
      bytesSha256: sha256Hex(bytes),
      documentFingerprint: documentFingerprintFor(parsedDocument.value),
      historyFingerprint: validatedHistoryFingerprintFor(parsedHistory.value),
    },
  };
}

function nativeEventId(nodeId: number): string {
  return `snapgene:native:event:${String(nodeId)}`;
}

function nativeStateId(nodeId: number): string {
  return `snapgene:native:state:${String(nodeId)}`;
}

function findEvent(graph: HistoryGraph, id: string): HistoryEvent | null {
  return graph.events.find((event) => event.id === id) ?? null;
}

function findState(graph: HistoryGraph, id: string): HistoryState | null {
  return graph.states.find((state) => state.stateId === id) ?? null;
}

function requireAvailableSnapshot(state: HistoryState | null): state is AvailableSnapshotState {
  return state !== null && state.kind === "snapshot" && state.availability === "available";
}

function decodeBoundHistory(
  source: NativeHistorySource,
  document: MoleculeDocument,
): CodecResult<HistoryGraph> {
  const branch = source.history.branches.length === 1 ? source.history.branches[0] : undefined;
  const decoded = decodeSnapgeneNativeDocumentHistory(
    document,
    branch === undefined ? {} : { branchName: branch.name },
  );
  if (!decoded.ok || decoded.value === null) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history",
        "Source bytes do not retain a decodable native History graph",
      ),
    ]);
  }
  if (stableJson(decoded.value) !== stableJson(source.history)) {
    return fail([
      diagnostic(
        CODE.unverified,
        "$.source.history",
        "Source History graph is not the graph retained by source bytes",
      ),
    ]);
  }
  return succeed(decoded.value);
}

function bindingsMatch(source: NativeHistorySource, rebound: NativeHistorySource): boolean {
  return (
    rebound.binding.bytesSha256 === source.binding.bytesSha256 &&
    rebound.binding.documentFingerprint === source.binding.documentFingerprint &&
    rebound.binding.historyFingerprint === source.binding.historyFingerprint
  );
}

function validateSourceIdentity(source: NativeHistorySource): CodecResult<MoleculeDocument> {
  const reparsed = parseSnapGeneDna(source.bytes, {
    documentId: source.document.documentId,
    revision: source.document.revision,
    name: source.document.name,
  });
  if (!reparsed.ok) {
    return fail([
      diagnostic(
        CODE.unverified,
        "$.source.bytes",
        "Source bytes are not a parseable SnapGene document",
      ),
    ]);
  }
  if (stableJson(reparsed.value) !== stableJson(source.document)) {
    return fail([
      diagnostic(
        CODE.unverified,
        "$.source.document",
        "Source parsed document is not the document encoded by source bytes",
      ),
    ]);
  }
  const decoded = decodeBoundHistory(source, reparsed.value);
  if (!decoded.ok) return decoded;
  const rebound = bindNativeHistorySource(source.bytes, reparsed.value, decoded.value);
  if (!bindingsMatch(source, rebound)) {
    return fail([
      diagnostic(
        CODE.unverified,
        "$.source.binding",
        "Source binding fingerprints do not match the source bytes, document and History",
      ),
    ]);
  }
  return succeed(reparsed.value);
}

function documentProfileIssue(document: MoleculeDocument): string | null {
  if (document.molecule !== "dna") {
    return "Fixed positive emitter supports only a DNA document";
  }
  if (!/^[GATC]*$/u.test(document.residues)) {
    return "Fixed positive emitter supports only GATC residues";
  }
  return null;
}

function successorRevision(document: MoleculeDocument): CodecResult<number> {
  if (document.revision >= Number.MAX_SAFE_INTEGER) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.document.revision",
        `Candidate successor revision exceeds ${String(Number.MAX_SAFE_INTEGER)}`,
      ),
    ]);
  }
  return succeed(document.revision + 1);
}

function selectionIssue(
  history: HistoryGraph,
  currentEvent: HistoryEvent,
  currentState: AvailableSnapshotState,
): string | null {
  if (history.currentEventId !== currentEvent.id) {
    return "Source current event does not match the native current event";
  }
  if (history.currentStateId !== currentState.stateId) {
    return "Source current state does not match the native current state";
  }
  const branch = history.branches[0];
  if (history.currentBranchId !== branch?.id || branch?.headEventId !== currentEvent.id) {
    return "Source branch does not end at the single current event";
  }
  return null;
}

function legacyBlocksIssue(events: readonly HistoryEvent[]): string | null {
  return events.some((event) => event.legacyBlocks.length > 0)
    ? "Unknown or opaque legacy records are unavailable to linear profiles"
    : null;
}

function chainLinksIssue(events: readonly HistoryEvent[]): string | null {
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event === undefined) return "Source History is missing an event in the bounded chain";
    const expectedParents =
      index === 0 ? [] : [events[index - 1]?.id].filter((id): id is string => id !== undefined);
    const expectedChildren =
      index === events.length - 1
        ? []
        : [events[index + 1]?.id].filter((id): id is string => id !== undefined);
    if (stableJson(event.parents) !== stableJson(expectedParents)) {
      return "Source event must link only to its single linear predecessor";
    }
    if (stableJson(event.children) !== stableJson(expectedChildren)) {
      return "Source event must link only to its single linear successor";
    }
  }
  return null;
}

function eventInputsIssue(
  event: HistoryEvent,
  index: number,
  states: readonly AvailableSnapshotState[],
): string | null {
  if (index === 0) {
    return event.inputs.length === 0 ? null : "Source root event must have no inputs";
  }
  const parentState = states[index - 1];
  if (
    parentState === undefined ||
    event.inputs.length !== 1 ||
    event.inputs[0]?.stateId !== parentState.stateId
  ) {
    return "Source event must reference only its linear predecessor snapshot input";
  }
  return null;
}

function outputLinksIssue(
  events: readonly HistoryEvent[],
  states: readonly AvailableSnapshotState[],
): string | null {
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const state = states[index];
    if (event === undefined || state === undefined) {
      return "Source History is missing a state in the bounded chain";
    }
    if (event.outputStateIds.length !== 1 || event.outputStateIds[0] !== state.stateId) {
      return "Source event must output only its own snapshot state";
    }
    const inputIssue = eventInputsIssue(event, index, states);
    if (inputIssue !== null) return inputIssue;
  }
  return null;
}

function executionIssue(events: readonly HistoryEvent[]): string | null {
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event === undefined) return "Source History is missing an event in the bounded chain";
    const expectedKind = index === 0 ? "root" : "unavailable";
    if (event.operation.execution.kind !== expectedKind) {
      return index === 0
        ? "Source root event must use root execution"
        : "Source current event must preserve its unavailable native execution";
    }
  }
  return null;
}

function currentSnapshotIssue(
  document: MoleculeDocument,
  currentState: AvailableSnapshotState,
): string | null {
  if (currentState.document.revision !== document.revision) {
    return "Source current snapshot revision must match the active document";
  }
  if (stableJson(currentState.document) !== stableJson(document)) {
    return "Source current snapshot document must equal the active document";
  }
  return null;
}

function eventRevisionIssue(
  events: readonly HistoryEvent[],
  states: readonly AvailableSnapshotState[],
): string | null {
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const state = states[index];
    if (event === undefined || state === undefined) {
      return "Source History is missing a state in the bounded chain";
    }
    if (event.revision !== state.revision) {
      return "Source event revisions must match their output snapshot revisions";
    }
  }
  return null;
}

function revisionIssue(
  document: MoleculeDocument,
  events: readonly HistoryEvent[],
  states: readonly AvailableSnapshotState[],
): string | null {
  // Native readers derive ancestor revisions from tree height, so runtime
  // revisions can plateau or reset. Ancestry is already fixed by the validated
  // event/state/node IDs and parent/input/output links; runtime revisions only
  // need to bind the active document to its current snapshot and each event to
  // its output state.
  const currentState = states[states.length - 1];
  if (currentState === undefined) return "Source History has no current snapshot state";
  const snapshotIssue = currentSnapshotIssue(document, currentState);
  if (snapshotIssue !== null) return snapshotIssue;
  return eventRevisionIssue(events, states);
}

interface ControlledHistoryChain {
  readonly events: readonly HistoryEvent[];
  readonly states: readonly AvailableSnapshotState[];
  readonly currentEvent: HistoryEvent;
  readonly currentState: AvailableSnapshotState;
}

interface ControlledHistoryParts {
  readonly events: readonly HistoryEvent[];
  readonly states: readonly AvailableSnapshotState[];
}

function controlledHistoryParts(
  history: HistoryGraph,
  eventCount: number,
): ControlledHistoryParts | null {
  const events: HistoryEvent[] = [];
  const states: AvailableSnapshotState[] = [];
  for (let nodeId = 0; nodeId < eventCount; nodeId += 1) {
    const event = findEvent(history, nativeEventId(nodeId));
    const state = findState(history, nativeStateId(nodeId));
    if (event === null || !requireAvailableSnapshot(state)) return null;
    events.push(event);
    states.push(state);
  }
  return { events, states };
}

function historyChainIssue(
  history: HistoryGraph,
  document: MoleculeDocument,
  parts: ControlledHistoryParts,
  currentEvent: HistoryEvent,
  currentState: AvailableSnapshotState,
): string | null {
  const issues = [
    selectionIssue(history, currentEvent, currentState),
    chainLinksIssue(parts.events),
    outputLinksIssue(parts.events, parts.states),
    executionIssue(parts.events),
    revisionIssue(document, parts.events, parts.states),
  ];
  return issues.find((entry) => entry !== null) ?? null;
}

function validateControlledHistoryGraph(
  history: HistoryGraph,
  document: MoleculeDocument,
): CodecResult<ControlledHistoryChain> {
  const eventCount = history.events.length;
  if (
    history.branches.length !== 1 ||
    history.states.length !== eventCount ||
    eventCount < MIN_CONTROLLED_HISTORY_EVENTS ||
    eventCount > MAX_CONTROLLED_HISTORY_EVENTS
  ) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history",
        `Controlled positive emitter requires a bounded linear single-branch source with ${String(MIN_CONTROLLED_HISTORY_EVENTS)}-${String(MAX_CONTROLLED_HISTORY_EVENTS)} states and events`,
      ),
    ]);
  }
  const legacyIssue = legacyBlocksIssue(history.events);
  if (legacyIssue !== null) {
    return fail([diagnostic(CODE.unsupported, "$.source.history", legacyIssue)]);
  }
  const parts = controlledHistoryParts(history, eventCount);
  if (parts === null) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history",
        "Source History is not a sequential controlled root-to-current chain",
      ),
    ]);
  }
  const currentEvent = parts.events[eventCount - 1];
  const currentState = parts.states[eventCount - 1];
  if (currentEvent === undefined || currentState === undefined) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history",
        "Source History is not a sequential controlled root-to-current chain",
      ),
    ]);
  }
  const issue = historyChainIssue(history, document, parts, currentEvent, currentState);
  if (issue !== null) {
    return fail([diagnostic(CODE.unsupported, "$.source.history", issue)]);
  }
  return succeed({
    events: parts.events,
    states: parts.states,
    currentEvent,
    currentState,
  });
}

function allocateControlledHistoryNodeIds(
  history: HistoryGraph,
  chain: ControlledHistoryChain,
): CodecResult<AllocatedHistoryNodeIds> {
  const priorCurrentNodeId = chain.events.length - 1;
  const newCurrentNodeId = chain.events.length;
  if (
    findEvent(history, nativeEventId(newCurrentNodeId)) !== null ||
    findState(history, nativeStateId(newCurrentNodeId)) !== null
  ) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history",
        "Source History already contains the allocated successor identity",
      ),
    ]);
  }
  return succeed({ priorCurrentNodeId, newCurrentNodeId });
}

function blockTypeCount(blocks: readonly RawBlock[], type: number): number {
  return blocks.filter((block) => block.type === type).length;
}

function isKnownBlock(block: RawBlock): boolean {
  return (
    block.type === TREE_PACKET || block.type === NODE_PACKET || ALLOWED_BASE_PACKETS.has(block.type)
  );
}

function sourceBlockLayout(blocks: readonly RawBlock[]): SourceBlockLayout | null {
  if (blocks[0]?.type !== COOKIE_PACKET) return null;
  if (blockTypeCount(blocks, COOKIE_PACKET) !== 1) return null;
  const dnaBlocks = blocks.filter((block) => block.type === DNA_PACKET);
  const treeBlocks = blocks.filter((block) => block.type === TREE_PACKET);
  const nodeBlocks = blocks.filter((block) => block.type === NODE_PACKET);
  if (dnaBlocks.length !== 1 || treeBlocks.length !== 1 || nodeBlocks.length === 0) return null;
  if (blocks.some((block) => !isKnownBlock(block))) return null;
  const dnaBlock = dnaBlocks[0];
  const treeBlock = treeBlocks[0];
  if (dnaBlock === undefined || treeBlock === undefined) return null;
  return { dnaBlock, treeBlock, nodeBlocks };
}

function dnaBlockIssue(dnaBlock: RawBlock, document: MoleculeDocument): string | null {
  if (dnaBlock.payload.length !== document.residues.length + 1) {
    return "Source 0x00 DNA packet length disagrees with the bound document residues";
  }
  const encoded = new TextDecoder("ascii").decode(dnaBlock.payload.subarray(1));
  return encoded === document.residues
    ? null
    : "Source 0x00 DNA packet disagrees with the bound document residues";
}

function nodeBlocksIssue(
  nodeBlocks: readonly RawBlock[],
  expectedNodePacketCount: number,
): string | null {
  if (nodeBlocks.length !== expectedNodePacketCount) {
    return `Controlled source requires ${String(expectedNodePacketCount)} sequential 0x0B snapshot packets`;
  }
  for (let index = 0; index < nodeBlocks.length; index += 1) {
    const nodeBlock = nodeBlocks[index];
    if (nodeBlock === undefined) return "Controlled source is missing a 0x0B snapshot packet";
    if (nodeBlock.payload.length > MAX_PACKET_BYTES) {
      return "Source parent node packet exceeds the packet limit";
    }
    if (readBigUint32(nodeBlock.payload, 0) !== index) {
      return `Controlled source 0x0B packet must describe retained node ${String(index)}`;
    }
  }
  return null;
}

function decompressedTreeXml(treeBlock: RawBlock): CodecResult<string> {
  if (treeBlock.payload.length > MAX_PACKET_BYTES) {
    return fail([
      diagnostic(CODE.tooLarge, "$.source.bytes", "Source tree packet exceeds the packet limit"),
    ]);
  }
  let treeBytes: Uint8Array;
  try {
    treeBytes = decompressXz(treeBlock.payload);
  } catch (error) {
    return fail([
      diagnostic(
        CODE.unverified,
        "$.source.history.tree",
        `Source tree packet could not be decompressed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    ]);
  }
  if (treeBytes.length > MAX_TREE_BYTES) {
    return fail([
      diagnostic(CODE.tooLarge, "$.source.history.tree", "Source tree XML exceeds the limit"),
    ]);
  }
  try {
    return succeed(new TextDecoder("utf-8", { fatal: true }).decode(treeBytes));
  } catch {
    return fail([
      diagnostic(
        CODE.invalid,
        "$.source.history.tree",
        "Source tree packet is not valid UTF-8 XML",
      ),
    ]);
  }
}

function oldRootNodeXml(treeXml: string): CodecResult<string> {
  // SnapGene returns the tree with this declaration and a trailing newline;
  // the retained inner root node is still extracted verbatim.
  const declaration = '<?xml version="1.0" encoding="UTF-8"?>';
  const withoutDeclaration = treeXml.startsWith(declaration)
    ? treeXml.slice(declaration.length)
    : treeXml;
  const tree = withoutDeclaration.endsWith("\n")
    ? withoutDeclaration.slice(0, -1)
    : withoutDeclaration;
  const prefix = "<HistoryTree>";
  const suffix = "</HistoryTree>";
  if (!tree.startsWith(prefix) || !tree.endsWith(suffix)) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history.tree",
        "Fixed C-profile tree must be a single exact HistoryTree element",
      ),
    ]);
  }
  const inner = tree.slice(prefix.length, tree.length - suffix.length);
  if (!inner.startsWith("<Node ") || !inner.endsWith("</Node>")) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history.tree",
        "Fixed C-profile tree root node cannot be retained verbatim",
      ),
    ]);
  }
  return succeed(inner);
}

function openingTagEnd(xml: string): number {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < xml.length; index += 1) {
    const character = xml.charAt(index);
    if (quote !== null) {
      if (character === quote) quote = null;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ">") {
      return index;
    }
  }
  return -1;
}

function xmlElementDepth(element: XmlElement): number {
  let deepestChild = 0;
  for (const child of element.children) {
    const childDepth = xmlElementDepth(child);
    if (childDepth > deepestChild) deepestChild = childDepth;
  }
  return 1 + deepestChild;
}

function operationAttributeOffset(openingTag: string): number {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < openingTag.length; index += 1) {
    const character = openingTag.charAt(index);
    if (quote !== null) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (!/\s/u.test(character)) continue;
    let nameStart = index + 1;
    while (nameStart < openingTag.length && /\s/u.test(openingTag.charAt(nameStart))) {
      nameStart += 1;
    }
    if (openingTag.startsWith("operation=", nameStart)) return index;
  }
  return openingTag.length;
}

function controlledTreeNodeIssue(node: XmlElement, expectedNodeId: number): string | null {
  if (node.name !== "Node") {
    return `Controlled source tree node ${String(expectedNodeId)} must be a Node element`;
  }
  if (node.attributes["ID"] !== String(expectedNodeId)) {
    return `Controlled source tree must retain linear node ${String(expectedNodeId)}`;
  }
  const childNodes = node.children.filter((child) => child.name === "Node");
  if (expectedNodeId === 0) {
    return childNodes.length === 0
      ? null
      : "Controlled source tree must end at retained node 0 without branching";
  }
  if (childNodes.length !== 1) {
    return "Controlled source tree must be a single linear node chain";
  }
  const child = childNodes[0];
  if (child === undefined) return "Controlled source tree is missing a retained node";
  return controlledTreeNodeIssue(child, expectedNodeId - 1);
}

function promotedRootNodeXml(
  oldRootNodeXmlText: string,
  expectedCurrentNodeId: number,
  document: MoleculeDocument,
  currentEvent: HistoryEvent,
): CodecResult<string> {
  const parsed = parseXml(oldRootNodeXmlText, "$.source.history.tree.root");
  if (parsed.root === null || parsed.root.name !== "Node") {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history.tree",
        "Controlled source tree root node cannot be parsed for promotion",
      ),
    ]);
  }
  const retainedDepth = xmlElementDepth(parsed.root);
  if (retainedDepth > MAX_RETAINED_HISTORY_TREE_NODE_DEPTH) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history.tree",
        `Controlled source tree node depth ${String(retainedDepth)} leaves no XML nesting budget for the next History node`,
      ),
    ]);
  }
  if (parsed.root.attributes["resurrectable"] !== undefined) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history.tree",
        "Controlled source current root node must not already declare resurrectable",
      ),
    ]);
  }
  const treeIssue = controlledTreeNodeIssue(parsed.root, expectedCurrentNodeId);
  if (treeIssue !== null) {
    return fail([diagnostic(CODE.unsupported, "$.source.history.tree", treeIssue)]);
  }
  if (parsed.root.attributes["seqLen"] !== String(document.residues.length)) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history.tree",
        "Controlled source current root node seqLen must match the active document",
      ),
    ]);
  }
  if (parsed.root.attributes["operation"] !== currentEvent.operation.label) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history.tree",
        "Controlled source current root node operation must match the current event label",
      ),
    ]);
  }
  const tagEnd = openingTagEnd(oldRootNodeXmlText);
  if (tagEnd < 0) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.history.tree",
        "Fixed C-profile tree root node has no complete opening tag",
      ),
    ]);
  }
  const openingTag = oldRootNodeXmlText.slice(0, tagEnd);
  const offset = operationAttributeOffset(openingTag);
  const promoted =
    openingTag.slice(0, offset) +
    ' resurrectable="1"' +
    openingTag.slice(offset) +
    oldRootNodeXmlText.slice(tagEnd);
  return succeed(promoted);
}

function validatePreservedSourceContainer(
  source: NativeHistorySource,
  document: MoleculeDocument,
  chain: ControlledHistoryChain,
  ids: AllocatedHistoryNodeIds,
): CodecResult<ValidatedSourceContainer> {
  const parsedBlocks = parseTlvBlocks(source.bytes);
  if (!parsedBlocks.ok) return parsedBlocks;
  const layout = sourceBlockLayout(parsedBlocks.value);
  if (layout === null) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.bytes",
        "Fixed positive emitter requires the controlled base and single-tree/sequential-node packet layout",
      ),
    ]);
  }
  const dnaIssue = dnaBlockIssue(layout.dnaBlock, document);
  if (dnaIssue !== null) {
    return fail([diagnostic(CODE.invalid, "$.source.bytes", dnaIssue)]);
  }
  const nodeIssue = nodeBlocksIssue(layout.nodeBlocks, ids.priorCurrentNodeId);
  if (nodeIssue !== null) {
    return fail([diagnostic(CODE.unsupported, "$.source.bytes", nodeIssue)]);
  }
  const treeXml = decompressedTreeXml(layout.treeBlock);
  if (!treeXml.ok) return treeXml;
  const retainedRoot = oldRootNodeXml(treeXml.value);
  if (!retainedRoot.ok) return retainedRoot;
  const promotedRoot = promotedRootNodeXml(
    retainedRoot.value,
    ids.priorCurrentNodeId,
    document,
    chain.currentEvent,
  );
  if (!promotedRoot.ok) return promotedRoot;
  return succeed({
    blocks: parsedBlocks.value,
    dnaBlock: layout.dnaBlock,
    promotedRootNodeXml: promotedRoot.value,
  });
}

function historyNodeXml(document: MoleculeDocument, nodeId: number, operation: string): string {
  const attributes: readonly (readonly [string, string])[] = [
    ["name", document.name],
    ["type", "DNA"],
    ["seqLen", String(document.residues.length)],
    ["strandedness", document.strandedness],
    ["ID", String(nodeId)],
    ["circular", document.topology === "circular" ? "1" : "0"],
    ["operation", operation],
  ];
  return `<Node${attributes
    .map(([key, value]) => ` ${key}="${escapeXmlAttribute(value)}"`)
    .join("")}>`;
}

function encodePackedResidues(residues: string): Uint8Array {
  const packed = new Uint8Array(Math.ceil(residues.length / 4));
  const shifts = [6, 4, 2, 0] as const;
  for (let index = 0; index < packed.length; index += 1) {
    const start = index * 4;
    const chunkLength = Math.min(4, residues.length - start);
    const firstShift = shifts.length - chunkLength;
    let byte = 0;
    for (let slot = 0; slot < chunkLength; slot += 1) {
      const base = residues.charAt(start + slot);
      const shift = shifts[firstShift + slot] ?? 0;
      byte |= (PACKED_CODE_BY_BASE[base] ?? 0) << shift;
    }
    packed[index] = byte;
  }
  return packed;
}

function encodeNodePacket(nodeId: number, residues: string, compressed: Uint8Array): Uint8Array {
  const packed = encodePackedResidues(residues);
  const regionLength = 13 + packed.length + 5;
  const packet = new Uint8Array(14 + regionLength + compressed.length);
  const view = new DataView(packet.buffer);
  let offset = 0;
  view.setUint32(offset, nodeId, false);
  offset += 4;
  packet[offset] = NODE_RECORD_VERSION;
  offset += 1;
  view.setUint32(offset, regionLength, false);
  offset += 4;
  view.setUint32(offset, residues.length, false);
  offset += 4;
  packet[offset] = WRITER_STAMP;
  offset += 1;
  view.setUint32(offset, SNAPSHOT_SECTION_COUNT, false);
  offset += 4;
  view.setUint32(offset, SNAPSHOT_LOWERCASE_COUNT, false);
  offset += 4;
  packet[offset] = SNAPSHOT_SECTION_MARKER;
  offset += 1;
  view.setUint32(offset, residues.length, false);
  offset += 4;
  packet.set(packed, offset);
  offset += packed.length;
  packet[offset] = SNAPSHOT_XML_TAG;
  offset += 1;
  view.setUint32(offset, compressed.length, false);
  offset += 4;
  packet.set(compressed, offset);
  return packet;
}

function inputSummaryXml(operationSummary: Readonly<Record<string, string>>): string {
  const entries = Object.entries(operationSummary);
  if (entries.length === 0) return "<InputSummary/>";
  const attributes = entries
    .map(([key, value]) => ` ${key}="${escapeXmlAttribute(value)}"`)
    .join("");
  return `<InputSummary${attributes}/>`;
}

function planEditedDocument(
  document: MoleculeDocument,
  plannedRevision: number,
  profile: ControlledHistoryOperationProfile,
): CodecResult<EditedDocumentPlan> {
  const newResidues = nativeHistoryProfiles.applyControlledHistoryEdit(
    document.residues,
    profile.edit,
  );
  if (newResidues === null) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.source.document.residues",
        nativeHistoryProfiles.controlledHistoryEditRequirement(profile.edit),
      ),
    ]);
  }
  const changedDocument: MoleculeDocument = {
    ...document,
    revision: plannedRevision,
    residues: newResidues,
  };
  return succeed({ document: changedDocument });
}

function representPriorSnapshot(
  blocks: readonly RawBlock[],
): CodecResult<PriorSnapshotRepresentation> {
  const snapshotBlocks = blocks.filter(
    (block) =>
      block.type !== COOKIE_PACKET && block.type !== TREE_PACKET && block.type !== NODE_PACKET,
  );
  const stream = concatBytes(snapshotBlocks.map((block) => tlvBytes(block.type, block.payload)));
  if (stream.length > MAX_SNAPSHOT_BYTES) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        "$.candidate.history.parentSnapshot",
        `Prior current snapshot is ${String(stream.length)} bytes; the limit is ${String(MAX_SNAPSHOT_BYTES)}`,
      ),
    ]);
  }
  return succeed({ stream });
}

function planCandidateSerialization(
  document: MoleculeDocument,
  ids: AllocatedHistoryNodeIds,
  profile: ControlledHistoryOperationProfile,
  edited: EditedDocumentPlan,
  snapshot: PriorSnapshotRepresentation,
  container: ValidatedSourceContainer,
): CodecResult<CandidateSerializationPlan> {
  const newTreeXml = `<HistoryTree>${historyNodeXml(
    edited.document,
    ids.newCurrentNodeId,
    profile.operation.label,
  )}${inputSummaryXml(profile.operationSummary)}${container.promotedRootNodeXml}</Node></HistoryTree>`;
  const treeBytes = new TextEncoder().encode(newTreeXml);
  if (treeBytes.length > MAX_TREE_BYTES) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        "$.candidate.history.tree",
        `History tree XML is ${String(treeBytes.length)} bytes; the limit is ${String(MAX_TREE_BYTES)}`,
      ),
    ]);
  }
  let compressedTree: Uint8Array;
  let compressedSnapshot: Uint8Array;
  try {
    compressedTree = compressXz(treeBytes);
    compressedSnapshot = compressXz(snapshot.stream);
  } catch (error) {
    return fail([
      diagnostic(
        CODE.invalid,
        "$.candidate.history",
        `Native History XZ compression failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    ]);
  }
  if (compressedTree.length > MAX_PACKET_BYTES) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        "$.candidate.history.tree",
        `Compressed History tree packet is ${String(compressedTree.length)} bytes; the limit is ${String(MAX_PACKET_BYTES)}`,
      ),
    ]);
  }
  const priorCurrentNodePacket = encodeNodePacket(
    ids.priorCurrentNodeId,
    document.residues,
    compressedSnapshot,
  );
  if (priorCurrentNodePacket.length > MAX_PACKET_BYTES) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        "$.candidate.history.priorCurrentSnapshot",
        `Prior current node packet is ${String(priorCurrentNodePacket.length)} bytes; the limit is ${String(MAX_PACKET_BYTES)}`,
      ),
    ]);
  }
  const newDnaPayload = new Uint8Array(1 + edited.document.residues.length);
  newDnaPayload[0] = container.dnaBlock.payload[0] ?? 0;
  newDnaPayload.set(new TextEncoder().encode(edited.document.residues), 1);
  return succeed({ compressedTree, priorCurrentNodePacket, dnaPayload: newDnaPayload });
}

function assembleCandidateRecord(
  blocks: readonly RawBlock[],
  plan: CandidateSerializationPlan,
): CodecResult<Uint8Array> {
  const outputBlocks: Uint8Array[] = blocks.map((block) => {
    if (block.type === TREE_PACKET) return tlvBytes(TREE_PACKET, plan.compressedTree);
    if (block.type === DNA_PACKET) return tlvBytes(DNA_PACKET, plan.dnaPayload);
    return tlvBytes(block.type, block.payload);
  });
  outputBlocks.push(tlvBytes(NODE_PACKET, plan.priorCurrentNodePacket));
  const output = concatBytes(outputBlocks);
  if (output.length > FORMAT_LIMITS.maxFileBytes) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        "$.candidate",
        `Generated .dna file is ${String(output.length)} bytes; the file limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ]);
  }
  return succeed(output);
}

function prepareControlledSourceContext(
  source: NativeHistorySource,
): CodecResult<PreparedSourceContext> {
  const identity = validateSourceIdentity(source);
  if (!identity.ok) return identity;
  const document = identity.value;
  const documentIssue = documentProfileIssue(document);
  if (documentIssue !== null) {
    return fail([diagnostic(CODE.unsupported, "$.source.document", documentIssue)]);
  }
  const revision = successorRevision(document);
  if (!revision.ok) return revision;
  const graph = validateControlledHistoryGraph(source.history, document);
  if (!graph.ok) return graph;
  const ids = allocateControlledHistoryNodeIds(source.history, graph.value);
  if (!ids.ok) return ids;
  const container = validatePreservedSourceContainer(source, document, graph.value, ids.value);
  if (!container.ok) return container;
  return succeed({
    source,
    document,
    successorRevision: revision.value,
    graph: graph.value,
    ids: ids.value,
    container: container.value,
  });
}

function verificationFailure(issue: string): CodecFailure {
  return fail([
    diagnostic(
      CODE.unverified,
      "$.candidate",
      `Emitted candidate failed internal verification: ${issue}`,
    ),
  ]);
}

function eventNodeAttributes(event: HistoryEvent): Record<string, unknown> | null {
  const snapgene = event.operation.parameters["snapgene"];
  if (typeof snapgene !== "object" || snapgene === null || Array.isArray(snapgene)) return null;
  const attributes = (snapgene as Record<string, unknown>)["attributes"];
  if (typeof attributes !== "object" || attributes === null || Array.isArray(attributes)) {
    return null;
  }
  return { ...(attributes as Record<string, unknown>) };
}

function snapgeneInputSummaries(event: HistoryEvent): unknown {
  const snapgene = event.operation.parameters["snapgene"];
  if (typeof snapgene !== "object" || snapgene === null || Array.isArray(snapgene)) return null;
  return (snapgene as Record<string, unknown>)["inputSummaries"] ?? null;
}

function sameDocumentCore(actual: MoleculeDocument, expected: MoleculeDocument): boolean {
  return actual.name === expected.name && sameDocumentContent(actual, expected);
}

function sameDocumentContent(actual: MoleculeDocument, expected: MoleculeDocument): boolean {
  return (
    actual.residues === expected.residues &&
    stableJson(actual.features) === stableJson(expected.features) &&
    stableJson(actual.primers) === stableJson(expected.primers) &&
    stableJson(actual.metadata["properties"]) === stableJson(expected.metadata["properties"])
  );
}

function finalDocumentIssue(actual: MoleculeDocument, expected: MoleculeDocument): string | null {
  if (
    actual.documentId !== expected.documentId ||
    actual.revision !== expected.revision ||
    actual.molecule !== expected.molecule ||
    actual.topology !== expected.topology ||
    actual.strandedness !== expected.strandedness ||
    !sameDocumentCore(actual, expected)
  ) {
    return "candidate document does not match the planned document";
  }
  return null;
}

function expectedRetainedStateName(
  sourceState: AvailableSnapshotState,
  sourceChain: ControlledHistoryChain,
  isPriorCurrent: boolean,
): string {
  if (!isPriorCurrent) return sourceState.document.name;
  const sourceEvent = sourceChain.events.find((event) =>
    event.outputStateIds.includes(sourceState.stateId),
  );
  const nodeName =
    sourceEvent === undefined ? undefined : eventNodeAttributes(sourceEvent)?.["name"];
  return typeof nodeName === "string" && nodeName.length > 0 ? nodeName : sourceState.document.name;
}

function priorCurrentIdentityIssue(
  candidateDocument: MoleculeDocument,
  sourceDocument: MoleculeDocument,
): string | null {
  if (
    candidateDocument.documentId !== sourceDocument.documentId ||
    candidateDocument.revision !== sourceDocument.revision
  ) {
    return "prior current snapshot identity or revision changed";
  }
  return null;
}

function retainedStateIssue(
  sourceState: AvailableSnapshotState,
  candidateHistory: HistoryGraph,
  sourceChain: ControlledHistoryChain,
): string | null {
  const candidateState = findState(candidateHistory, sourceState.stateId);
  if (!requireAvailableSnapshot(candidateState)) {
    return `retained source state ${sourceState.stateId} is missing or unavailable`;
  }
  if (sourceState.stateId === nativeStateId(0)) {
    return stableJson(candidateState.document) === stableJson(sourceState.document)
      ? null
      : "retained root snapshot document changed";
  }
  const isPriorCurrent = sourceState.stateId === sourceChain.currentState.stateId;
  const expectedName = expectedRetainedStateName(sourceState, sourceChain, isPriorCurrent);
  const documentMatches =
    candidateState.document.name === expectedName &&
    sameDocumentContent(candidateState.document, sourceState.document);
  if (!documentMatches) return `retained source state ${sourceState.stateId} document changed`;
  return isPriorCurrent
    ? priorCurrentIdentityIssue(candidateState.document, sourceState.document)
    : null;
}

function retainedEventRelationshipIssue(
  sourceEvent: HistoryEvent,
  candidateEvent: HistoryEvent,
  expectedChildren: readonly string[],
): string | null {
  const parentsMatch = stableJson(candidateEvent.parents) === stableJson(sourceEvent.parents);
  const childrenMatch = stableJson(candidateEvent.children) === stableJson(expectedChildren);
  const outputsMatch =
    stableJson(candidateEvent.outputStateIds) === stableJson(sourceEvent.outputStateIds);
  const inputsMatch = stableJson(candidateEvent.inputs) === stableJson(sourceEvent.inputs);
  if (
    !parentsMatch ||
    !childrenMatch ||
    !outputsMatch ||
    !inputsMatch ||
    candidateEvent.revision !== sourceEvent.revision
  ) {
    return `retained source event ${sourceEvent.id} links or revision changed`;
  }
  return null;
}

function retainedEventAttributesIssue(
  sourceEvent: HistoryEvent,
  candidateEvent: HistoryEvent,
  isPriorCurrent: boolean,
): string | null {
  const sourceAttributes = eventNodeAttributes(sourceEvent);
  const candidateAttributes = eventNodeAttributes(candidateEvent);
  if (sourceAttributes === null || candidateAttributes === null) {
    return `retained source event ${sourceEvent.id} has no node attributes`;
  }
  const expectedAttributes = isPriorCurrent
    ? { ...sourceAttributes, resurrectable: "1" }
    : sourceAttributes;
  return stableJson(candidateAttributes) === stableJson(expectedAttributes)
    ? null
    : `retained source event ${sourceEvent.id} node attributes changed`;
}

function retainedEventIssue(
  sourceEvent: HistoryEvent,
  candidateHistory: HistoryGraph,
  sourceChain: ControlledHistoryChain,
  ids: AllocatedHistoryNodeIds,
): string | null {
  const candidateEvent = findEvent(candidateHistory, sourceEvent.id);
  if (candidateEvent === null) return `retained source event ${sourceEvent.id} is missing`;
  if (candidateEvent.operation.label !== sourceEvent.operation.label) {
    return `retained source event ${sourceEvent.id} operation label changed`;
  }
  const isPriorCurrent = sourceEvent.id === sourceChain.currentEvent.id;
  const expectedChildren = isPriorCurrent
    ? [nativeEventId(ids.newCurrentNodeId)]
    : sourceEvent.children;
  const relationshipIssue = retainedEventRelationshipIssue(
    sourceEvent,
    candidateEvent,
    expectedChildren,
  );
  if (relationshipIssue !== null) return relationshipIssue;
  return retainedEventAttributesIssue(sourceEvent, candidateEvent, isPriorCurrent);
}

function newEventInputIssue(
  newEvent: HistoryEvent,
  sourceCurrentStateId: string,
  operationSummary: Readonly<Record<string, string>>,
): string | null {
  if (newEvent.inputs.length !== 1) return "candidate new event must have one input";
  const input = newEvent.inputs[0];
  if (input?.stateId !== sourceCurrentStateId) {
    return "candidate new event input must reference the prior current state";
  }
  if (stableJson(input.contribution) !== stableJson({ kind: "unknown", raw: operationSummary })) {
    return "candidate new event input contribution changed";
  }
  if (stableJson(snapgeneInputSummaries(newEvent)) !== stableJson([operationSummary])) {
    return "candidate new event SnapGene inputSummaries changed";
  }
  return null;
}

function newEventAttributeIssue(
  newEvent: HistoryEvent,
  profile: ControlledHistoryOperationProfile,
  ids: AllocatedHistoryNodeIds,
  expectedDocument: MoleculeDocument,
): string | null {
  const attributes = eventNodeAttributes(newEvent);
  if (attributes === null) return "candidate new event has no node attributes";
  if (
    attributes["operation"] !== profile.operation.label ||
    attributes["ID"] !== String(ids.newCurrentNodeId) ||
    attributes["seqLen"] !== String(expectedDocument.residues.length) ||
    attributes["name"] !== expectedDocument.name ||
    attributes["resurrectable"] !== undefined
  ) {
    return "candidate new event node attributes changed";
  }
  return null;
}

function newEventIssue(
  input: {
    readonly profile: ControlledHistoryOperationProfile;
    readonly ids: AllocatedHistoryNodeIds;
    readonly expectedDocument: MoleculeDocument;
    readonly sourceChain: ControlledHistoryChain;
  },
  newEvent: HistoryEvent,
  newState: AvailableSnapshotState,
): string | null {
  if (
    newEvent.operation.label !== input.profile.operation.label ||
    newEvent.operation.execution.kind !== "unavailable" ||
    stableJson(newEvent.parents) !== stableJson([input.sourceChain.currentEvent.id]) ||
    newEvent.children.length !== 0 ||
    stableJson(newEvent.outputStateIds) !== stableJson([newState.stateId]) ||
    newEvent.revision !== newState.revision
  ) {
    return "candidate new event shape does not match the selected profile";
  }
  const inputIssue = newEventInputIssue(
    newEvent,
    input.sourceChain.currentState.stateId,
    input.profile.operationSummary,
  );
  if (inputIssue !== null) return inputIssue;
  return newEventAttributeIssue(newEvent, input.profile, input.ids, input.expectedDocument);
}

interface CandidateHistoryExpectation {
  readonly profile: ControlledHistoryOperationProfile;
  readonly ids: AllocatedHistoryNodeIds;
  readonly expectedDocument: MoleculeDocument;
  readonly sourceChain: ControlledHistoryChain;
  readonly sourceHistory: HistoryGraph;
}

function candidateHistoryCardinalityIssue(
  candidateHistory: HistoryGraph,
  expectedCount: number,
): string | null {
  if (
    candidateHistory.branches.length !== 1 ||
    candidateHistory.events.length !== expectedCount ||
    candidateHistory.states.length !== expectedCount
  ) {
    return "candidate History cardinality or branch count changed";
  }
  return null;
}

function candidateChainShapeIssue(
  candidateHistory: HistoryGraph,
  parts: ControlledHistoryParts,
  currentEvent: HistoryEvent,
  currentState: AvailableSnapshotState,
): string | null {
  const issues = [
    selectionIssue(candidateHistory, currentEvent, currentState),
    chainLinksIssue(parts.events),
    outputLinksIssue(parts.events, parts.states),
    executionIssue(parts.events),
    eventRevisionIssue(parts.events, parts.states),
  ];
  return issues.find((issue) => issue !== null) ?? null;
}

function retainedStatesIssue(
  sourceChain: ControlledHistoryChain,
  candidateHistory: HistoryGraph,
): string | null {
  for (const sourceState of sourceChain.states) {
    const stateIssue = retainedStateIssue(sourceState, candidateHistory, sourceChain);
    if (stateIssue !== null) return stateIssue;
  }
  return null;
}

function retainedEventsIssue(
  sourceChain: ControlledHistoryChain,
  candidateHistory: HistoryGraph,
  ids: AllocatedHistoryNodeIds,
): string | null {
  for (const sourceEvent of sourceChain.events) {
    const eventIssue = retainedEventIssue(sourceEvent, candidateHistory, sourceChain, ids);
    if (eventIssue !== null) return eventIssue;
  }
  return null;
}

interface CandidateCurrentChain {
  readonly parts: ControlledHistoryParts;
  readonly currentEvent: HistoryEvent;
  readonly currentState: AvailableSnapshotState;
}

function candidateCurrentChain(
  candidateHistory: HistoryGraph,
  expectedCount: number,
): CandidateCurrentChain | null {
  const parts = controlledHistoryParts(candidateHistory, expectedCount);
  if (parts === null) return null;
  const currentEvent = parts.events[expectedCount - 1];
  const currentState = parts.states[expectedCount - 1];
  if (currentEvent === undefined || currentState === undefined) return null;
  return { parts, currentEvent, currentState };
}

function candidateCurrentIdentityIssue(
  chain: CandidateCurrentChain,
  ids: AllocatedHistoryNodeIds,
): string | null {
  if (
    chain.currentEvent.id !== nativeEventId(ids.newCurrentNodeId) ||
    chain.currentState.stateId !== nativeStateId(ids.newCurrentNodeId)
  ) {
    return "candidate History current event/state identity changed";
  }
  return null;
}

function candidateRetainedIssue(
  input: CandidateHistoryExpectation,
  candidateHistory: HistoryGraph,
): string | null {
  const statesIssue = retainedStatesIssue(input.sourceChain, candidateHistory);
  if (statesIssue !== null) return statesIssue;
  return retainedEventsIssue(input.sourceChain, candidateHistory, input.ids);
}

function candidateHistoryIssue(
  input: CandidateHistoryExpectation,
  candidateHistory: HistoryGraph,
): string | null {
  const expectedCount = input.sourceHistory.events.length + 1;
  const cardinalityIssue = candidateHistoryCardinalityIssue(candidateHistory, expectedCount);
  if (cardinalityIssue !== null) return cardinalityIssue;
  const chain = candidateCurrentChain(candidateHistory, expectedCount);
  if (chain === null) {
    return "candidate History is not a sequential controlled root-to-current chain";
  }
  const shapeIssue = candidateChainShapeIssue(
    candidateHistory,
    chain.parts,
    chain.currentEvent,
    chain.currentState,
  );
  if (shapeIssue !== null) return shapeIssue;
  const identityIssue = candidateCurrentIdentityIssue(chain, input.ids);
  if (identityIssue !== null) return identityIssue;
  const retainedIssue = candidateRetainedIssue(input, candidateHistory);
  if (retainedIssue !== null) return retainedIssue;
  const finalStateIssue = finalDocumentIssue(chain.currentState.document, input.expectedDocument);
  if (finalStateIssue !== null) return finalStateIssue;
  return newEventIssue(input, chain.currentEvent, chain.currentState);
}

function appendedNodePacketIssue(
  sourceBlocks: readonly RawBlock[],
  blocks: readonly RawBlock[],
  priorCurrentNodeId: number,
): string | null {
  if (blocks.length !== sourceBlocks.length + 1) {
    return "candidate block count does not retain every source packet plus one node";
  }
  const last = blocks[blocks.length - 1];
  if (last === undefined || last.type !== NODE_PACKET) {
    return "candidate last packet is not the appended node packet";
  }
  if (readBigUint32(last.payload, 0) !== priorCurrentNodeId) {
    return "candidate appended node packet id is not the prior current node";
  }
  return null;
}

function preservedSourcePacketIssue(
  sourceBlocks: readonly RawBlock[],
  blocks: readonly RawBlock[],
): string | null {
  for (let index = 0; index < sourceBlocks.length; index += 1) {
    const source = sourceBlocks[index];
    const candidate = blocks[index];
    if (source === undefined || candidate === undefined) return "candidate packet index is missing";
    if (candidate.type !== source.type) return `candidate packet ${String(index)} type changed`;
    if (
      source.type !== DNA_PACKET &&
      source.type !== TREE_PACKET &&
      !bytesEqual(candidate.payload, source.payload)
    ) {
      return `candidate packet ${String(index)} payload changed`;
    }
  }
  return null;
}

function preservedPacketIssue(
  sourceBlocks: readonly RawBlock[],
  candidateBytes: Uint8Array,
  priorCurrentNodeId: number,
): string | null {
  const parsed = parseTlvBlocks(candidateBytes);
  if (!parsed.ok) return "candidate bytes are not a valid TLV block stream";
  const appendedIssue = appendedNodePacketIssue(sourceBlocks, parsed.value, priorCurrentNodeId);
  if (appendedIssue !== null) return appendedIssue;
  return preservedSourcePacketIssue(sourceBlocks, parsed.value);
}

function verifyEmittedCandidate(
  input: {
    readonly source: NativeHistorySource;
    readonly profile: ControlledHistoryOperationProfile;
    readonly ids: AllocatedHistoryNodeIds;
    readonly expectedDocument: MoleculeDocument;
    readonly sourceChain: ControlledHistoryChain;
    readonly sourceBlocks: readonly RawBlock[];
  },
  candidateBytes: Uint8Array,
): CodecResult<Uint8Array> {
  const parsed = parseSnapGeneDna(candidateBytes, {
    documentId: input.source.document.documentId,
    revision: input.expectedDocument.revision,
    name: input.expectedDocument.name,
  });
  if (!parsed.ok) return verificationFailure("candidate bytes are not parseable SnapGene");
  const activeDocumentIssue = finalDocumentIssue(parsed.value, input.expectedDocument);
  if (activeDocumentIssue !== null) return verificationFailure(activeDocumentIssue);
  const branch = input.source.history.branches[0];
  const decoded = decodeSnapgeneNativeDocumentHistory(
    parsed.value,
    branch === undefined ? {} : { branchName: branch.name },
  );
  if (!decoded.ok || decoded.value === null) {
    return verificationFailure("candidate bytes do not decode a native History graph");
  }
  const historyIssue = candidateHistoryIssue(
    {
      profile: input.profile,
      ids: input.ids,
      expectedDocument: input.expectedDocument,
      sourceChain: input.sourceChain,
      sourceHistory: input.source.history,
    },
    decoded.value,
  );
  if (historyIssue !== null) return verificationFailure(historyIssue);
  const packetIssue = preservedPacketIssue(
    input.sourceBlocks,
    candidateBytes,
    input.ids.priorCurrentNodeId,
  );
  if (packetIssue !== null) return verificationFailure(packetIssue);
  return succeed(candidateBytes);
}

function buildCandidateFromContext(
  context: PreparedSourceContext,
  profile: ControlledHistoryOperationProfile,
): CodecResult<ControlledHistoryEmission> {
  const edited = planEditedDocument(context.document, context.successorRevision, profile);
  if (!edited.ok) return edited;
  const snapshot = representPriorSnapshot(context.container.blocks);
  if (!snapshot.ok) return snapshot;
  const plan = planCandidateSerialization(
    context.document,
    context.ids,
    profile,
    edited.value,
    snapshot.value,
    context.container,
  );
  if (!plan.ok) return plan;
  const assembled = assembleCandidateRecord(context.container.blocks, plan.value);
  if (!assembled.ok) return assembled;
  const verified = verifyEmittedCandidate(
    {
      source: context.source,
      profile,
      ids: context.ids,
      expectedDocument: edited.value.document,
      sourceChain: context.graph,
      sourceBlocks: context.container.blocks,
    },
    assembled.value,
  );
  if (!verified.ok) return verified;
  const evidence: ControlledHistoryCandidateEvidence = Object.freeze({
    profile: profile.profile,
    operation: profile.operation.label,
    representation: profile.operation.representation.kind,
    operationSummary: Object.freeze({ ...profile.operationSummary }),
    sourceBytesSha256: context.source.binding.bytesSha256,
    sourceDocumentFingerprint: context.source.binding.documentFingerprint,
    sourceHistoryFingerprint: context.source.binding.historyFingerprint,
    candidateBytesSha256: sha256Hex(verified.value),
    candidateByteLength: verified.value.length,
    sourceEventCount: context.graph.events.length,
    candidateEventCount: context.graph.events.length + 1,
    snapshotAvailability: profile.snapshotAvailability.scope,
    preservationDependencies: Object.freeze(
      profile.preservationDependencies.map((dependency) => dependency.id),
    ),
    internalVerification: "verified",
    referenceAcceptance: profile.referenceAcceptance,
  });
  return succeed({ bytes: verified.value, evidence });
}

/**
 * Emit one controlled synthetic candidate for a declarative operation profile.
 * The returned evidence reports internal verification and the profile's
 * separate, unverified reference-acceptance status.
 */
function emitControlledHistoryCandidateForProfile(
  source: NativeHistorySource,
  profile: ControlledHistoryOperationProfile,
): CodecResult<ControlledHistoryEmission> {
  const profileIssue = nativeHistoryProfiles.controlledHistoryProfileIssue(profile);
  if (profileIssue !== null) {
    return fail([
      diagnostic(
        CODE.invalid,
        "$.candidate.profile",
        `Invalid controlled native History operation profile: ${profileIssue}`,
      ),
    ]);
  }
  const context = prepareControlledSourceContext(source);
  if (!context.ok) return context;
  return buildCandidateFromContext(context.value, profile);
}

export const nativeHistoryCandidateWriter = Object.freeze({
  bindNativeHistorySource,
  emitControlledHistoryCandidateForProfile,
});
