/**
 * Native SnapGene `0x0B` history decoder.
 *
 * OpenGene's legacy `.dna` writer stores the history tree as one `0x0B` packet
 * whose payload is a sequence of node records (`docs/dna-format.md` §7.1):
 *
 * ```
 * nodeId            uint32 big-endian
 * subrecord 0x1D    uint8 tag + uint32 length + XZ(<Manipulation> XML)
 * subrecord 0x1E    uint8 tag + uint32 length + XZ(<Node> XML snapshot)
 * ```
 *
 * This module decompresses each subrecord with the bundled `lzma-wasm` XZ
 * decoder and maps the node tree to the frozen core `HistoryGraph` contract.
 * Mapping rules:
 * - Node identity, parent links, label, author, timestamp and recorded
 *   metadata are carried through; nothing is invented. A node without a
 *   recorded timestamp is rejected instead of being stamped with `now`.
 * - A node snapshot records residues only. An ancestor snapshot is therefore
 *   residue-only with empty annotation arrays, and that omission is reported
 *   once; the current (sequence-matching) node reuses the enclosing document's
 *   annotations, which the file does record.
 * - Unknown attributes/elements are preserved on the event as legacy blocks
 *   with a diagnostic, never dropped.
 * - The exact `0x0B` packet payload is returned so a save can prove an
 *   unchanged history before re-emitting the original bytes.
 */
import {
  parseHistoryGraph,
  rebaseDiagnostics,
  type Diagnostic,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type JsonObject,
  type MoleculeDocument,
  type Timestamp,
} from "@slapgene/core";
import { decompressToBuffer, initWasmSync } from "lzma-wasm";

import { base64ToBytes } from "./base64.js";
import { canonicalJson } from "./canonical-json.js";
import { diagnostic, fail, succeed, warning, type CodecResult } from "./diagnostics.js";
import { normalizeLegacyTimestamp } from "./timestamps.js";
import { FORMAT_LIMITS } from "./limits.js";
import { parseXml, serializeElement, type XmlElement } from "./xml.js";

/** TLV packet type for a history node record. */
export const HISTORY_PACKET = 0x0b;

const MANIPULATION_TAG = 0x1d;
const SNAPSHOT_TAG = 0x1e;

export const HISTORY_LIMITS = Object.freeze({
  /** Core allows at most 10,000 events; reject before allocating more. */
  maxNodes: 10_000,
  /**
   * Decompressed XML budget per node subrecord. A node snapshot holds one
   * molecule state (at most the core 1,000,000-residue limit) plus metadata, so
   * 2 MiB is above the representable payload and below the generic 8 MiB XML
   * packet budget to keep the XML parser's amplification bounded.
   */
  maxSnapshotBytes: 2 * 1024 * 1024,
  /** The whole packet is already bounded by the raw-block budget. */
  maxPacketBytes: FORMAT_LIMITS.maxRawBlockBytes,
  /** Total decompressed XML accepted across the whole packet. */
  maxInflatedBytes: 16 * 1024 * 1024,
  /** Maximum declared inflation per subrecord, with a small-stream allowance. */
  maxCompressionRatio: 1024,
  minInflatedAllowance: 64 * 1024,
  /** Largest LZMA2 dictionary accepted before the decoder allocates it. */
  maxDictionaryBytes: 8 * 1024 * 1024,
});

export interface SnapgeneHistoryManipulation {
  readonly action: string | null;
  readonly timestamp: string | null;
}

export interface SnapgeneHistoryOmittedXml {
  readonly blockType: string;
  readonly xml: string;
}

export interface SnapgeneHistoryNode {
  readonly nodeId: number;
  readonly parentNodeId: number | null;
  readonly label: string;
  readonly author: string;
  readonly uuid: string | null;
  /** Raw timestamp text exactly as recorded in the node XML. */
  readonly timestamp: string;
  readonly residues: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly cloningParams: JsonObject | null;
  readonly manipulation: SnapgeneHistoryManipulation | null;
  readonly unknownAttributes: Readonly<Record<string, string>>;
  readonly omittedXml: readonly SnapgeneHistoryOmittedXml[];
}

export interface SnapgeneHistory {
  readonly graph: HistoryGraph;
  readonly nodes: readonly SnapgeneHistoryNode[];
  /** Exact bytes of the `0x0B` packet payload, never reconstructed here. */
  readonly rawPayload: Uint8Array;
}

export interface SnapgeneHistoryDecodeOptions {
  /** Enclosing document; supplies identity, topology and the current state. */
  readonly document: MoleculeDocument;
  readonly branchName?: string;
  /**
   * Reject a history whose snapshots do not contain the enclosing sequence.
   * The write path disables this because an edited document may legitimately
   * diverge from the retained packet; import keeps the strict check.
   */
  readonly requireMatchingSnapshot?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

let xzReady = false;

function ensureXz(): void {
  if (!xzReady) {
    initWasmSync();
    xzReady = true;
  }
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function readUint32Le(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

interface XzVarint {
  readonly value: number;
  readonly next: number;
}

/** Read one XZ multibyte integer, bounded to the given end offset. */
function readXzVarint(bytes: Uint8Array, offset: number, end: number): XzVarint | null {
  let value = 0;
  let shift = 0;
  let index = offset;
  while (index < end) {
    const byte = bytes[index] as number;
    index += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if (!Number.isSafeInteger(value)) {
      return null;
    }
    if ((byte & 0x80) === 0) {
      return { value, next: index };
    }
    shift += 7;
    if (shift > 49) {
      return null;
    }
  }
  return null;
}

/** LZMA2 dictionary size from the one-byte filter property. */
function lzma2DictionarySize(property: number): number | null {
  if (property > 40) {
    return null;
  }
  if (property === 40) {
    return 0xffff_ffff;
  }
  const base = 2 | (property & 1);
  return base * 2 ** (Math.floor(property / 2) + 11);
}

interface XzInspection {
  /** Uncompressed size declared by the stream index, before allocation. */
  readonly uncompressedBytes: number;
}

/** Push an XZ refusal diagnostic; the `false` result lets checks short-circuit. */
function xzFailure(issues: Diagnostic[], path: string, code: string, message: string): false {
  issues.push(diagnostic(code, path, message));
  return false;
}

function checkXzMagic(compressed: Uint8Array, path: string, issues: Diagnostic[]): boolean {
  if (compressed.length < 32) {
    return xzFailure(issues, path, "codec.history.xz-invalid", "XZ stream is too short");
  }
  const magic = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];
  for (const [index, expected] of magic.entries()) {
    if (compressed[index] !== expected) {
      return xzFailure(
        issues,
        path,
        "codec.history.xz-invalid",
        "XZ stream magic bytes are invalid",
      );
    }
  }
  return true;
}

interface XzFooter {
  readonly footerStart: number;
  readonly indexStart: number;
}

function checkXzFooter(
  compressed: Uint8Array,
  path: string,
  issues: Diagnostic[],
): XzFooter | null {
  const footerStart = compressed.length - 12;
  if (compressed[footerStart + 10] !== 0x59 || compressed[footerStart + 11] !== 0x5a) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ footer magic bytes are invalid");
    return null;
  }
  const backwardSize = readUint32Le(compressed, footerStart + 4);
  if (backwardSize < 1 || backwardSize > 1024) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ index size is out of range");
    return null;
  }
  const indexStart = footerStart - 4 - backwardSize * 4;
  if (indexStart < 12 || indexStart + backwardSize * 4 !== footerStart - 4) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ index is truncated or misaligned");
    return null;
  }
  if (compressed[indexStart] !== 0) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ index indicator is missing");
    return null;
  }
  return { footerStart, indexStart };
}

/** The single index record's declared uncompressed size. */
function readXzIndex(
  compressed: Uint8Array,
  indexStart: number,
  footerStart: number,
  path: string,
  issues: Diagnostic[],
): number | null {
  const count = readXzVarint(compressed, indexStart + 1, footerStart - 4);
  if (count === null) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ index record count is malformed");
    return null;
  }
  if (count.value !== 1) {
    xzFailure(
      issues,
      path,
      "codec.history.xz-blocks-unsupported",
      `XZ stream has ${String(count.value)} blocks; the legacy history encoding has exactly one`,
    );
    return null;
  }
  const unpadded = readXzVarint(compressed, count.next, footerStart - 4);
  if (unpadded === null) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ index unpadded size is malformed");
    return null;
  }
  const uncompressed = readXzVarint(compressed, unpadded.next, footerStart - 4);
  if (uncompressed === null) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ index uncompressed size is malformed");
    return null;
  }
  return uncompressed.value;
}

interface XzBlockHeader {
  readonly headerEnd: number;
  readonly flags: number;
}

function readXzBlockHeader(
  compressed: Uint8Array,
  indexStart: number,
  path: string,
  issues: Diagnostic[],
): XzBlockHeader | null {
  const headerSizeByte = compressed[12] as number;
  if (headerSizeByte === 0) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ block header is missing");
    return null;
  }
  const headerSize = (headerSizeByte + 1) * 4;
  const headerEnd = 12 + headerSize;
  if (headerSize < 8 || headerEnd > indexStart) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ block header is truncated");
    return null;
  }
  const flags = compressed[13] as number;
  if ((flags & 0x3c) !== 0) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ block flags use reserved bits");
    return null;
  }
  if ((flags & 0x03) !== 0) {
    xzFailure(
      issues,
      path,
      "codec.history.xz-blocks-unsupported",
      "XZ block has multiple filters; the legacy history encoding uses one LZMA2 filter",
    );
    return null;
  }
  return { headerEnd, flags };
}

/** Skip the optional size fields; returns the filter record's offset. */
function xzFilterOffset(
  compressed: Uint8Array,
  header: XzBlockHeader,
  uncompressedSize: number,
  path: string,
  issues: Diagnostic[],
): number | null {
  let offset = 14;
  if ((header.flags & 0x40) !== 0) {
    const compressedSize = readXzVarint(compressed, offset, header.headerEnd - 4);
    if (compressedSize === null) {
      xzFailure(issues, path, "codec.history.xz-invalid", "XZ block compressed size is malformed");
      return null;
    }
    offset = compressedSize.next;
  }
  if ((header.flags & 0x80) !== 0) {
    const declared = readXzVarint(compressed, offset, header.headerEnd - 4);
    if (declared === null) {
      xzFailure(
        issues,
        path,
        "codec.history.xz-invalid",
        "XZ block uncompressed size is malformed",
      );
      return null;
    }
    if (declared.value !== uncompressedSize) {
      xzFailure(
        issues,
        path,
        "codec.history.xz-invalid",
        "XZ block header and index disagree on the uncompressed size",
      );
      return null;
    }
    offset = declared.next;
  }
  return offset;
}

/** Validate the single LZMA2 filter and return its declared dictionary size. */
function xzDictionaryBytes(
  compressed: Uint8Array,
  offset: number,
  headerEnd: number,
  path: string,
  issues: Diagnostic[],
): number | null {
  const filter = readXzVarint(compressed, offset, headerEnd - 4);
  if (filter === null || filter.value !== 0x21) {
    xzFailure(
      issues,
      path,
      "codec.history.xz-blocks-unsupported",
      "XZ block is not a single LZMA2 filter",
    );
    return null;
  }
  const propertiesSize = readXzVarint(compressed, filter.next, headerEnd - 4);
  if (propertiesSize === null || propertiesSize.value !== 1) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ LZMA2 properties are malformed");
    return null;
  }
  if (propertiesSize.next >= headerEnd - 4) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ LZMA2 properties are truncated");
    return null;
  }
  const dictionaryBytes = lzma2DictionarySize(compressed[propertiesSize.next] as number);
  if (dictionaryBytes === null) {
    xzFailure(issues, path, "codec.history.xz-invalid", "XZ LZMA2 dictionary property is invalid");
    return null;
  }
  return dictionaryBytes;
}

/**
 * Inspect the XZ stream before the decoder sees it.
 *
 * `lzma-wasm` 1.0.7 honours the output buffer but allocates the dictionary
 * declared in the block header, and its `memLimit` argument is not enforced for
 * `decompressToBuffer`. A 76-byte stream declaring a 1 GiB dictionary therefore
 * allocates about 1 GiB before any output is produced. The legacy writer emits
 * a single-block, single-LZMA2-filter stream, so this preflight requires that
 * shape, caps the dictionary, and returns the index's declared output size so
 * the caller can allocate and enforce the decompressed budget up front.
 */
function inspectXzStream(
  compressed: Uint8Array,
  path: string,
  issues: Diagnostic[],
): XzInspection | null {
  if (!checkXzMagic(compressed, path, issues)) {
    return null;
  }
  const footer = checkXzFooter(compressed, path, issues);
  if (footer === null) {
    return null;
  }
  const uncompressedBytes = readXzIndex(
    compressed,
    footer.indexStart,
    footer.footerStart,
    path,
    issues,
  );
  if (uncompressedBytes === null) {
    return null;
  }
  const header = readXzBlockHeader(compressed, footer.indexStart, path, issues);
  if (header === null) {
    return null;
  }
  const filterOffset = xzFilterOffset(compressed, header, uncompressedBytes, path, issues);
  if (filterOffset === null) {
    return null;
  }
  const dictionaryBytes = xzDictionaryBytes(
    compressed,
    filterOffset,
    header.headerEnd,
    path,
    issues,
  );
  if (dictionaryBytes === null) {
    return null;
  }
  if (dictionaryBytes > HISTORY_LIMITS.maxDictionaryBytes) {
    xzFailure(
      issues,
      path,
      "codec.history.xz-dictionary-too-large",
      `XZ LZMA2 dictionary is ${String(dictionaryBytes)} bytes; the limit is ${String(HISTORY_LIMITS.maxDictionaryBytes)}`,
    );
    return null;
  }
  return { uncompressedBytes };
}

interface InflateBudget {
  remaining: number;
}

function decompressSubrecord(
  compressed: Uint8Array,
  path: string,
  issues: Diagnostic[],
  budget: InflateBudget,
): string | null {
  const inspection = inspectXzStream(compressed, path, issues);
  if (inspection === null) {
    return null;
  }
  const sizeLimit = inspection.uncompressedBytes;
  if (sizeLimit > HISTORY_LIMITS.maxSnapshotBytes) {
    issues.push(
      diagnostic(
        "codec.history.snapshot-too-large",
        path,
        `Decompressed history XML is ${String(sizeLimit)} bytes; the limit is ${String(HISTORY_LIMITS.maxSnapshotBytes)}`,
      ),
    );
    return null;
  }
  const ratioLimit =
    compressed.length * HISTORY_LIMITS.maxCompressionRatio + HISTORY_LIMITS.minInflatedAllowance;
  if (sizeLimit > ratioLimit) {
    issues.push(
      diagnostic(
        "codec.history.snapshot-ratio-exceeded",
        path,
        `History XML declares ${String(sizeLimit)} bytes from ${String(compressed.length)} compressed bytes; the inflation-ratio limit is ${String(ratioLimit)} bytes`,
      ),
    );
    return null;
  }
  if (sizeLimit > budget.remaining) {
    issues.push(
      diagnostic(
        "codec.history.inflated-budget-exceeded",
        path,
        `History XML declares ${String(sizeLimit)} bytes but only ${String(budget.remaining)} bytes remain in the ${String(HISTORY_LIMITS.maxInflatedBytes)}-byte packet budget`,
      ),
    );
    return null;
  }
  ensureXz();
  // The index declares the exact size; one extra byte detects a stream that
  // inflates past its own declaration instead of silently truncating it.
  const output = new Uint8Array(sizeLimit + 1);
  let size: number;
  try {
    size = decompressToBuffer(compressed, output);
  } catch (error) {
    issues.push(
      diagnostic(
        "codec.history.xz-invalid",
        path,
        `XZ stream could not be decompressed: ${error instanceof Error ? error.message || error.name : String(error)}`,
      ),
    );
    return null;
  }
  if (size !== sizeLimit) {
    issues.push(
      diagnostic(
        "codec.history.xz-size-mismatch",
        path,
        `XZ stream produced ${String(size)} bytes but its index declared ${String(sizeLimit)}`,
      ),
    );
    return null;
  }
  budget.remaining -= size;
  const xml = decodeUtf8(output.subarray(0, size));
  if (xml === null) {
    issues.push(diagnostic("codec.history.xml-not-utf8", path, "History XML is not valid UTF-8"));
    return null;
  }
  return xml;
}

interface ParsedNodeRecord {
  readonly nodeId: number;
  readonly snapshotXml: string;
  readonly manipulationXml: string;
}

/** Payload-level refusals before node records are read. */
function nodePayloadFailure(payload: Uint8Array, issues: Diagnostic[]): boolean {
  if (payload.length === 0) {
    issues.push(diagnostic("codec.history.empty", "$.payload", "History packet is empty"));
    return true;
  }
  if (payload.length > HISTORY_LIMITS.maxPacketBytes) {
    issues.push(
      diagnostic(
        "codec.history.packet-too-large",
        "$.payload",
        `History packet is ${String(payload.length)} bytes; the limit is ${String(HISTORY_LIMITS.maxPacketBytes)}`,
      ),
    );
    return true;
  }
  return false;
}

interface NodeSubrecords {
  readonly manipulation: Uint8Array;
  readonly snapshot: Uint8Array;
  readonly next: number;
}

/** Read the required manipulation and snapshot subrecords for one node. */
function readNodeSubrecords(
  payload: Uint8Array,
  start: number,
  nodeId: number,
  recordPath: string,
  issues: Diagnostic[],
): NodeSubrecords | null {
  let offset = start;
  const subrecords = new Map<number, Uint8Array>();
  for (const expectedTag of [MANIPULATION_TAG, SNAPSHOT_TAG]) {
    if (offset + 5 > payload.length) {
      issues.push(
        diagnostic(
          "codec.history.truncated-node",
          recordPath,
          `Subrecord header for node ${String(nodeId)} is truncated`,
        ),
      );
      return null;
    }
    const tag = payload[offset] as number;
    const length = readUint32(payload, offset + 1);
    offset += 5;
    if (offset + length > payload.length) {
      issues.push(
        diagnostic(
          "codec.history.truncated-node",
          recordPath,
          `Subrecord 0x${tag.toString(16)} for node ${String(nodeId)} declares ${String(length)} bytes past the packet end`,
        ),
      );
      return null;
    }
    if (tag !== expectedTag) {
      issues.push(
        diagnostic(
          "codec.history.subrecord-unsupported",
          recordPath,
          `Node ${String(nodeId)} has subrecord 0x${tag.toString(16)} where 0x${expectedTag.toString(16)} was expected`,
        ),
      );
      return null;
    }
    subrecords.set(tag, payload.subarray(offset, offset + length));
    offset += length;
  }
  const manipulation = subrecords.get(MANIPULATION_TAG);
  const snapshot = subrecords.get(SNAPSHOT_TAG);
  if (manipulation === undefined || snapshot === undefined) {
    // Unreachable: both tags are required above.
    issues.push(
      diagnostic("codec.history.truncated-node", recordPath, "Node subrecords are incomplete"),
    );
    return null;
  }
  return { manipulation, snapshot, next: offset };
}

interface NodeXml {
  readonly manipulationXml: string;
  readonly snapshotXml: string;
}

function decompressNode(
  subrecords: NodeSubrecords,
  recordPath: string,
  issues: Diagnostic[],
  budget: InflateBudget,
): NodeXml | null {
  const manipulationXml = decompressSubrecord(
    subrecords.manipulation,
    `${recordPath}.manipulation`,
    issues,
    budget,
  );
  const snapshotXml = decompressSubrecord(
    subrecords.snapshot,
    `${recordPath}.snapshot`,
    issues,
    budget,
  );
  if (manipulationXml === null || snapshotXml === null) {
    return null;
  }
  return { manipulationXml, snapshotXml };
}

function splitNodeRecords(payload: Uint8Array, issues: Diagnostic[]): ParsedNodeRecord[] | null {
  if (nodePayloadFailure(payload, issues)) {
    return null;
  }
  const records: ParsedNodeRecord[] = [];
  const budget: InflateBudget = { remaining: HISTORY_LIMITS.maxInflatedBytes };
  let offset = 0;
  while (offset < payload.length) {
    const recordPath = `$.payload[node ${String(records.length)}]`;
    if (offset + 4 > payload.length) {
      issues.push(
        diagnostic(
          "codec.history.truncated-node",
          recordPath,
          `Node header at byte ${String(offset)} is truncated`,
        ),
      );
      return null;
    }
    const nodeId = readUint32(payload, offset);
    offset += 4;
    const subrecords = readNodeSubrecords(payload, offset, nodeId, recordPath, issues);
    if (subrecords === null) {
      return null;
    }
    offset = subrecords.next;
    const xml = decompressNode(subrecords, recordPath, issues, budget);
    if (xml === null) {
      return null;
    }
    records.push({
      nodeId,
      snapshotXml: xml.snapshotXml,
      manipulationXml: xml.manipulationXml,
    });
    if (records.length > HISTORY_LIMITS.maxNodes) {
      issues.push(
        diagnostic(
          "codec.history.too-many-nodes",
          "$.payload",
          `History has more than ${String(HISTORY_LIMITS.maxNodes)} nodes`,
        ),
      );
      return null;
    }
  }
  return records;
}

function parseJsonOrString(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

interface ParsedManipulation {
  readonly manipulation: SnapgeneHistoryManipulation;
  readonly omitted: readonly SnapgeneHistoryOmittedXml[];
  readonly diagnostics: readonly Diagnostic[];
}

interface ManipulationState {
  action: string | null;
  actionSeen: boolean;
  timestamp: string | null;
  timestampSeen: boolean;
  readonly omitted: SnapgeneHistoryOmittedXml[];
  readonly diagnostics: Diagnostic[];
}

function preserveManipulationElement(
  state: ManipulationState,
  element: XmlElement,
  path: string,
  message: string,
): void {
  state.omitted.push({
    blockType: "snapgene-history-manipulation-xml",
    xml: serializeElement(element),
  });
  state.diagnostics.push(warning("codec.history.unknown-manipulation-element", path, message));
}

function handleManipulationChild(state: ManipulationState, child: XmlElement, path: string): void {
  if (child.name === "Action") {
    if (!state.actionSeen) {
      state.action = child.attributes["type"] ?? null;
      state.actionSeen = true;
      const extra = Object.keys(child.attributes).filter((key) => key !== "type");
      if (extra.length > 0) {
        preserveManipulationElement(
          state,
          child,
          path,
          `Action attributes are preserved verbatim: ${extra.join(", ")}`,
        );
      }
      return;
    }
    preserveManipulationElement(
      state,
      child,
      path,
      "Additional <Action> element is preserved verbatim",
    );
    return;
  }
  if (child.name === "Timestamp") {
    if (!state.timestampSeen) {
      state.timestamp = child.text;
      state.timestampSeen = true;
      if (Object.keys(child.attributes).length > 0) {
        preserveManipulationElement(
          state,
          child,
          path,
          "Timestamp attributes are preserved verbatim",
        );
      }
      return;
    }
    preserveManipulationElement(
      state,
      child,
      path,
      "Additional <Timestamp> element is preserved verbatim",
    );
    return;
  }
  preserveManipulationElement(
    state,
    child,
    path,
    `Unknown manipulation element <${child.name}> is preserved verbatim`,
  );
}

function parseManipulation(xml: string, path: string): ParsedManipulation {
  const parsed = parseXml(xml, path);
  const root = parsed.root;
  if (root === null) {
    return {
      manipulation: { action: null, timestamp: null },
      omitted: [],
      diagnostics: parsed.diagnostics,
    };
  }
  if (root.name !== "Manipulation") {
    return {
      manipulation: { action: null, timestamp: null },
      omitted: [],
      diagnostics: [
        diagnostic(
          "codec.history.manipulation-root-invalid",
          path,
          `Expected a Manipulation root, found ${root.name}`,
        ),
      ],
    };
  }
  const state: ManipulationState = {
    action: null,
    actionSeen: false,
    timestamp: null,
    timestampSeen: false,
    omitted: [],
    diagnostics: [],
  };
  for (const child of root.children) {
    handleManipulationChild(state, child, path);
  }
  return {
    manipulation: { action: state.action, timestamp: state.timestamp },
    omitted: state.omitted,
    diagnostics: state.diagnostics,
  };
}

interface ParsedNode {
  readonly nodeId: number;
  readonly parentNodeId: number | null;
  readonly label: string;
  readonly author: string;
  readonly uuid: string | null;
  readonly timestamp: Timestamp;
  readonly rawTimestamp: string;
  readonly residues: string;
  readonly metadata: Record<string, string>;
  readonly cloningParams: JsonObject | null;
  readonly manipulation: SnapgeneHistoryManipulation;
  readonly unknownAttributes: Record<string, string>;
  readonly omitted: readonly SnapgeneHistoryOmittedXml[];
  readonly diagnostics: readonly Diagnostic[];
}

const NODE_KNOWN_ATTRIBUTES = new Set([
  "label",
  "nodeId",
  "uuid",
  "author",
  "parentId",
  "timestamp",
]);

function readNonNegativeInteger(value: string | undefined): number | null | undefined {
  if (value === undefined) {
    return null;
  }
  if (!/^\d+$/u.test(value)) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

type NormalizedTimestamp = NonNullable<ReturnType<typeof normalizeLegacyTimestamp>>;

function nodeRoot(xml: string, path: string, issues: Diagnostic[]): XmlElement | null {
  const parsed = parseXml(xml, path);
  if (parsed.root === null) {
    issues.push(...parsed.diagnostics);
    return null;
  }
  if (parsed.root.name !== "Node") {
    issues.push(
      diagnostic(
        "codec.history.node-root-invalid",
        path,
        `Expected a Node root, found ${parsed.root.name}`,
      ),
    );
    return null;
  }
  return parsed.root;
}

function nodeIdentity(
  element: XmlElement,
  headerNodeId: number,
  path: string,
  issues: Diagnostic[],
): { readonly nodeId: number; readonly parentNodeId: number | null } | null {
  const rawNodeId = readNonNegativeInteger(element.attributes["nodeId"]);
  if (rawNodeId === undefined || rawNodeId === null) {
    issues.push(
      diagnostic(
        "codec.history.node-id-invalid",
        `${path}.nodeId`,
        "History nodeId attribute must be a non-negative integer",
      ),
    );
    return null;
  }
  if (rawNodeId !== headerNodeId) {
    issues.push(
      diagnostic(
        "codec.history.node-id-mismatch",
        `${path}.nodeId`,
        `Node XML id ${String(rawNodeId)} does not match its record header ${String(headerNodeId)}`,
      ),
    );
    return null;
  }
  const parentNodeId = readNonNegativeInteger(element.attributes["parentId"]);
  if (parentNodeId === undefined) {
    issues.push(
      diagnostic(
        "codec.history.parent-id-invalid",
        `${path}.parentId`,
        "History parentId attribute must be a non-negative integer",
      ),
    );
    return null;
  }
  return { nodeId: rawNodeId, parentNodeId };
}

function nodeTimestamp(
  element: XmlElement,
  path: string,
  issues: Diagnostic[],
): { readonly rawTimestamp: string; readonly normalized: NormalizedTimestamp } | null {
  const rawTimestamp = element.attributes["timestamp"];
  if (rawTimestamp === undefined || rawTimestamp.length === 0) {
    issues.push(
      diagnostic(
        "codec.history.timestamp-missing",
        `${path}.timestamp`,
        "History node has no timestamp; a timestamp is never fabricated",
      ),
    );
    return null;
  }
  const normalized = normalizeLegacyTimestamp(rawTimestamp);
  if (normalized === null) {
    issues.push(
      diagnostic(
        "codec.history.timestamp-invalid",
        `${path}.timestamp`,
        `History timestamp ${JSON.stringify(rawTimestamp)} is not ISO-8601`,
      ),
    );
    return null;
  }
  return { rawTimestamp, normalized };
}

function timestampPrecisionWarning(
  normalized: NormalizedTimestamp,
  rawTimestamp: string,
  path: string,
  diagnostics: Diagnostic[],
): void {
  if (!normalized.truncated) {
    return;
  }
  diagnostics.push(
    warning(
      "codec.history.timestamp-precision",
      `${path}.timestamp`,
      `Timestamp ${JSON.stringify(rawTimestamp)} was truncated to core millisecond precision`,
    ),
  );
}

function readUnknownNodeAttributes(
  element: XmlElement,
  path: string,
  diagnostics: Diagnostic[],
): Record<string, string> {
  const unknownAttributes: Record<string, string> = {};
  for (const [key, value] of Object.entries(element.attributes)) {
    if (!NODE_KNOWN_ATTRIBUTES.has(key)) {
      unknownAttributes[key] = value;
    }
  }
  if (Object.keys(unknownAttributes).length > 0) {
    diagnostics.push(
      warning(
        "codec.history.unknown-node-attribute",
        path,
        `Unknown node attributes are preserved: ${Object.keys(unknownAttributes).join(", ")}`,
      ),
    );
  }
  return unknownAttributes;
}

interface NodeChildrenState {
  readonly omitted: SnapgeneHistoryOmittedXml[];
  readonly metadata: Record<string, string>;
  cloningParams: JsonObject | null;
  residues: string | null;
  readonly seen: Set<string>;
}

function preserveNodeElement(
  state: NodeChildrenState,
  element: XmlElement,
  code: string,
  path: string,
  diagnostics: Diagnostic[],
  message: string,
): void {
  state.omitted.push({
    blockType: "snapgene-history-node-xml",
    xml: serializeElement(element),
  });
  diagnostics.push(warning(code, path, message));
}

function readMetadataChildren(
  child: XmlElement,
  state: NodeChildrenState,
  path: string,
  diagnostics: Diagnostic[],
): void {
  for (const item of child.children) {
    if (item.name !== "Item") {
      preserveNodeElement(
        state,
        item,
        "codec.history.unknown-metadata-element",
        path,
        diagnostics,
        `Unknown metadata element <${item.name}> is preserved verbatim`,
      );
      continue;
    }
    const key = item.attributes["key"];
    if (key === undefined) {
      preserveNodeElement(
        state,
        item,
        "codec.history.metadata-item-unnamed",
        path,
        diagnostics,
        "Metadata item without a key is preserved verbatim",
      );
      continue;
    }
    if (Object.hasOwn(state.metadata, key)) {
      preserveNodeElement(
        state,
        item,
        "codec.history.metadata-item-duplicate",
        path,
        diagnostics,
        `Duplicate metadata key ${JSON.stringify(key)} is preserved verbatim; the first value is used`,
      );
      continue;
    }
    state.metadata[key] = item.text;
  }
}

function readCloningChildren(
  child: XmlElement,
  state: NodeChildrenState,
  path: string,
  diagnostics: Diagnostic[],
): void {
  const params: Record<string, unknown> = {};
  for (const param of child.children) {
    if (param.name !== "Param") {
      preserveNodeElement(
        state,
        param,
        "codec.history.unknown-cloning-param",
        path,
        diagnostics,
        `Unknown cloning parameter element <${param.name}> is preserved verbatim`,
      );
      continue;
    }
    const key = param.attributes["key"];
    if (key === undefined) {
      preserveNodeElement(
        state,
        param,
        "codec.history.cloning-param-unnamed",
        path,
        diagnostics,
        "Cloning parameter without a key is preserved verbatim",
      );
      continue;
    }
    if (Object.hasOwn(params, key)) {
      preserveNodeElement(
        state,
        param,
        "codec.history.cloning-param-duplicate",
        path,
        diagnostics,
        `Duplicate cloning parameter key ${JSON.stringify(key)} is preserved verbatim; the first value is used`,
      );
      continue;
    }
    params[key] = parseJsonOrString(param.text);
  }
  state.cloningParams = params as JsonObject;
}

function readNodeChildren(
  element: XmlElement,
  path: string,
  diagnostics: Diagnostic[],
): NodeChildrenState {
  const state: NodeChildrenState = {
    omitted: [],
    metadata: {},
    cloningParams: null,
    residues: null,
    seen: new Set<string>(),
  };
  for (const child of element.children) {
    if (child.name === "residues" && state.residues === null) {
      state.residues = child.text;
      continue;
    }
    if (child.name === "Metadata" && !state.seen.has("Metadata")) {
      state.seen.add("Metadata");
      readMetadataChildren(child, state, path, diagnostics);
      continue;
    }
    if (child.name === "CloningParams" && !state.seen.has("CloningParams")) {
      state.seen.add("CloningParams");
      readCloningChildren(child, state, path, diagnostics);
      continue;
    }
    preserveNodeElement(
      state,
      child,
      "codec.history.unknown-node-element",
      path,
      diagnostics,
      `Unknown node element <${child.name}> is preserved verbatim`,
    );
  }
  return state;
}

function parseNodeXml(
  xml: string,
  headerNodeId: number,
  path: string,
  issues: Diagnostic[],
): ParsedNode | null {
  const element = nodeRoot(xml, path, issues);
  if (element === null) {
    return null;
  }
  const identity = nodeIdentity(element, headerNodeId, path, issues);
  if (identity === null) {
    return null;
  }
  const timestamp = nodeTimestamp(element, path, issues);
  if (timestamp === null) {
    return null;
  }
  const diagnostics: Diagnostic[] = [];
  timestampPrecisionWarning(timestamp.normalized, timestamp.rawTimestamp, path, diagnostics);
  const unknownAttributes = readUnknownNodeAttributes(element, path, diagnostics);
  const children = readNodeChildren(element, path, diagnostics);
  if (children.residues === null) {
    issues.push(
      diagnostic(
        "codec.history.residues-missing",
        `${path}.residues`,
        "History node snapshot has no residues element",
      ),
    );
    return null;
  }
  const uuid = element.attributes["uuid"];
  return {
    nodeId: identity.nodeId,
    parentNodeId: identity.parentNodeId,
    label: element.attributes["label"] ?? "",
    author: element.attributes["author"] ?? "",
    uuid: uuid !== undefined && uuid.length > 0 ? uuid : null,
    timestamp: timestamp.normalized.value,
    rawTimestamp: timestamp.rawTimestamp,
    residues: children.residues,
    metadata: children.metadata,
    cloningParams: children.cloningParams,
    manipulation: { action: null, timestamp: null },
    unknownAttributes,
    omitted: children.omitted,
    diagnostics,
  };
}

function readNodeRecords(payload: Uint8Array, issues: Diagnostic[]): ParsedNode[] | null {
  const records = splitNodeRecords(payload, issues);
  if (records === null) {
    return null;
  }
  const nodes: ParsedNode[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const [index, record] of records.entries()) {
    const path = `$.nodes[${String(index)}]`;
    const manipulation = parseManipulation(record.manipulationXml, `${path}.manipulation`);
    diagnostics.push(...manipulation.diagnostics);
    const node = parseNodeXml(record.snapshotXml, record.nodeId, `${path}.snapshot`, issues);
    if (node === null) {
      return null;
    }
    diagnostics.push(...node.diagnostics);
    nodes.push({
      ...node,
      manipulation: manipulation.manipulation,
      omitted: [...node.omitted, ...manipulation.omitted],
    });
  }
  issues.push(...diagnostics);
  return nodes;
}

const SNAPGENE_HISTORY_BRANCH_ID = "snapgene:history:branch";
const SNAPGENE_HISTORY_SOURCE_ID = "snapgene:history:source";

function historyStateId(nodeId: number): string {
  return `snapgene:history:state:${String(nodeId)}`;
}

function historyOperationId(nodeId: number): string {
  return `snapgene:history:operation:${String(nodeId)}`;
}

function historyOccurrenceId(nodeId: number): string {
  return `snapgene:history:occurrence:${String(nodeId)}`;
}

function historySideBranchId(nodeId: number): string {
  return `snapgene:history:branch:${String(nodeId)}`;
}

function snapshotState(nodeId: number, document: MoleculeDocument): HistoryState {
  return {
    kind: "snapshot",
    availability: "available",
    stateId: historyStateId(nodeId),
    sourceId: SNAPGENE_HISTORY_SOURCE_ID,
    documentId: document.documentId,
    revision: document.revision,
    document,
  };
}

function ancestorSnapshot(
  base: MoleculeDocument,
  node: ParsedNode,
  revision: number,
): MoleculeDocument {
  return {
    ...base,
    revision,
    residues: node.residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    provenance: [],
    metadata: { snapgeneHistory: { nodeId: node.nodeId } },
  };
}

function eventIdFor(node: ParsedNode): { readonly id: string; readonly derived: boolean } {
  const uuid = node.uuid;
  if (uuid !== null && uuid.length <= 256 && !/\s/u.test(uuid)) {
    return { id: uuid, derived: false };
  }
  return { id: `snapgene:history:${String(node.nodeId)}`, derived: true };
}

/**
 * Deterministic identity of everything the `0x0B` encoding actually stores.
 * Snapshot revisions and annotation state are excluded because they are
 * anchored to the enclosing document, not to the packet.
 */
export function historyWriteFingerprint(graph: HistoryGraph): string {
  const statesById = new Map(graph.states.map((state) => [state.stateId, state]));
  const stateFingerprint = (stateId: string): unknown => {
    const state = statesById.get(stateId);
    if (state === undefined) {
      return null;
    }
    if (state.kind === "snapshot") {
      return state.availability === "available"
        ? {
            kind: state.kind,
            availability: state.availability,
            stateId: state.stateId,
            sourceId: state.sourceId,
            documentId: state.document.documentId,
            residues: state.document.residues,
          }
        : {
            kind: state.kind,
            availability: state.availability,
            stateId: state.stateId,
            sourceId: state.sourceId,
            documentId: state.documentId,
            revision: state.revision,
            reason: state.reason,
          };
    }
    return {
      kind: state.kind,
      stateId: state.stateId,
      sourceId: state.sourceId,
      documentId: state.documentId,
      baseStateId: state.baseStateId,
      baseRevision: state.baseRevision,
      revision: state.revision,
      operation: state.operation,
    };
  };
  return canonicalJson({
    documentId: graph.documentId,
    events: graph.events.map((event) => ({
      id: event.id,
      branchId: event.branchId,
      parents: event.parents,
      children: event.children,
      operation: {
        operationId: event.operation.operationId,
        label: event.operation.label,
        parameters: event.operation.parameters,
        execution: event.operation.execution,
      },
      author: event.author,
      timestamp: event.timestamp,
      inputs: event.inputs.map((occurrence) => ({
        occurrenceId: occurrence.occurrenceId,
        state: stateFingerprint(occurrence.stateId),
        sourceId: occurrence.sourceId,
        role: occurrence.role,
        contribution: occurrence.contribution,
      })),
      outputs: event.outputStateIds.map(stateFingerprint),
      legacyBlocks: event.legacyBlocks,
    })),
    branches: graph.branches.map((branch) => ({
      id: branch.id,
      name: branch.name,
      headEventId: branch.headEventId,
      createdAt: branch.createdAt,
    })),
    currentBranchId: graph.currentBranchId,
    currentEventId: graph.currentEventId,
    currentStateId: graph.currentStateId,
  });
}

function duplicateNodeIds(nodes: readonly ParsedNode[]): Diagnostic[] {
  const nodeIds = new Set<number>();
  const issues: Diagnostic[] = [];
  for (const [index, node] of nodes.entries()) {
    if (nodeIds.has(node.nodeId)) {
      issues.push(
        diagnostic(
          "codec.history.duplicate-node-id",
          `$.nodes[${String(index)}].nodeId`,
          `Duplicate history nodeId ${String(node.nodeId)}`,
        ),
      );
    }
    nodeIds.add(node.nodeId);
  }
  return issues;
}

function rootIssue(roots: readonly ParsedNode[]): Diagnostic | null {
  if (roots.length === 1) {
    return null;
  }
  return diagnostic(
    "codec.history.root-count",
    "$.nodes",
    `History must have exactly one root node; found ${String(roots.length)}`,
  );
}

function unknownParentIssue(
  nodes: readonly ParsedNode[],
  byId: ReadonlyMap<number, ParsedNode>,
): Diagnostic | null {
  for (const node of nodes) {
    if (node.parentNodeId !== null && !byId.has(node.parentNodeId)) {
      return diagnostic(
        "codec.history.unknown-parent",
        `$.nodes[${String(node.nodeId)}].parentId`,
        `History node ${String(node.nodeId)} references unknown parent ${String(node.parentNodeId)}`,
      );
    }
  }
  return null;
}

function computeDepths(
  nodes: readonly ParsedNode[],
  byId: ReadonlyMap<number, ParsedNode>,
  issues: Diagnostic[],
): Map<number, number> {
  const depthById = new Map<number, number>();
  const visiting = new Set<number>();
  const depthOf = (node: ParsedNode): number => {
    const cached = depthById.get(node.nodeId);
    if (cached !== undefined) {
      return cached;
    }
    if (visiting.has(node.nodeId)) {
      issues.push(
        diagnostic(
          "codec.history.cycle",
          `$.nodes[${String(node.nodeId)}].parentId`,
          `History node parent links form a cycle through node ${String(node.nodeId)}`,
        ),
      );
      return 0;
    }
    visiting.add(node.nodeId);
    const parent = node.parentNodeId === null ? undefined : byId.get(node.parentNodeId);
    const depth = parent === undefined ? 0 : depthOf(parent) + 1;
    visiting.delete(node.nodeId);
    depthById.set(node.nodeId, depth);
    return depth;
  };
  return new Map(nodes.map((node) => [node.nodeId, depthOf(node)]));
}

interface NodeTree {
  readonly roots: readonly ParsedNode[];
  readonly depths: Map<number, number>;
}

/** Root/parent/cycle checks over the sorted node list. */
function prepareNodeTree(
  nodes: readonly ParsedNode[],
  byId: ReadonlyMap<number, ParsedNode>,
  issues: Diagnostic[],
): CodecResult<NodeTree> {
  const roots = nodes.filter((node) => node.parentNodeId === null);
  const rootFailure = rootIssue(roots);
  if (rootFailure !== null) {
    return fail([rootFailure]);
  }
  const parentFailure = unknownParentIssue(nodes, byId);
  if (parentFailure !== null) {
    return fail([parentFailure]);
  }
  const depths = computeDepths(nodes, byId, issues);
  if (issues.some((entry) => entry.severity === "error")) {
    return fail([]);
  }
  return succeed({ roots, depths });
}

function snapshotMismatch(nodes: readonly ParsedNode[], base: MoleculeDocument): Diagnostic {
  const sameLength = nodes.some((node) => node.residues.length === base.residues.length);
  return diagnostic(
    sameLength ? "codec.history.snapshot-mismatch" : "codec.history.snapshot-length-mismatch",
    "$.nodes",
    sameLength
      ? `No history node snapshot matches the .dna sequence (${String(base.residues.length)} residues); refusing to attach inconsistent history`
      : `No history node snapshot has the .dna sequence length ${String(base.residues.length)}; refusing to attach inconsistent history`,
  );
}

function selectCurrentNode(
  candidates: readonly ParsedNode[],
  depths: ReadonlyMap<number, number>,
): ParsedNode {
  return candidates.reduce((best, node) => {
    const depth = depths.get(node.nodeId) ?? 0;
    const bestDepth = depths.get(best.nodeId) ?? 0;
    return depth > bestDepth || (depth === bestDepth && node.nodeId > best.nodeId) ? node : best;
  });
}

interface CurrentSelection {
  readonly current: ParsedNode;
  readonly matching: readonly ParsedNode[];
}

function currentSelection(
  nodes: readonly ParsedNode[],
  base: MoleculeDocument,
  depths: ReadonlyMap<number, number>,
  requireMatching: boolean,
  issues: Diagnostic[],
): CurrentSelection | null {
  const matching = nodes.filter((node) => node.residues === base.residues);
  if (matching.length === 0 && requireMatching) {
    issues.push(snapshotMismatch(nodes, base));
    return null;
  }
  const current = selectCurrentNode(matching.length > 0 ? matching : nodes, depths);
  if (matching.length > 1) {
    issues.push(
      warning(
        "codec.history.current-node-ambiguous",
        "$.nodes",
        `${String(matching.length)} history node snapshots match the .dna sequence; node ${String(current.nodeId)} was selected as the deepest/highest-id candidate because the packet records no current-node marker`,
      ),
    );
  }
  return { current, matching };
}

interface EventIdMaps {
  readonly eventIds: Map<number, string>;
  readonly derivedIds: Map<number, boolean>;
}

function eventIdMaps(nodes: readonly ParsedNode[]): CodecResult<EventIdMaps> {
  const eventIds = new Map<number, string>();
  const derivedIds = new Map<number, boolean>();
  const usedEventIds = new Set<string>();
  for (const node of nodes) {
    const id = eventIdFor(node);
    if (usedEventIds.has(id.id)) {
      return fail([
        diagnostic(
          "codec.history.duplicate-node-uuid",
          `$.nodes[${String(node.nodeId)}].uuid`,
          `History node uuid ${JSON.stringify(id.id)} is duplicated`,
        ),
      ]);
    }
    usedEventIds.add(id.id);
    eventIds.set(node.nodeId, id.id);
    derivedIds.set(node.nodeId, id.derived);
  }
  return succeed({ eventIds, derivedIds });
}

/**
 * Deterministic path ordinal for the legacy dialect, which records no
 * revision field: map tree depth onto the enclosing document's revision.
 * This is an internal v2 state revision, not vendor metadata.
 */
function revisionAtDepth(
  base: MoleculeDocument,
  maxDepth: number,
  depths: ReadonlyMap<number, number>,
  node: ParsedNode,
): number {
  const depth = depths.get(node.nodeId) ?? 0;
  return Math.max(0, base.revision - (maxDepth - depth));
}

/** The current node reuses the enclosing document when its sequence matches. */
function currentDocumentFor(
  selection: CurrentSelection,
  base: MoleculeDocument,
  currentRevision: number,
): MoleculeDocument | null {
  return selection.matching.length > 0 ? { ...base, revision: currentRevision } : null;
}

interface EventContext {
  readonly childrenByNodeId: ReadonlyMap<number, readonly ParsedNode[]>;
  readonly branchIdByNodeId: ReadonlyMap<number, string>;
  readonly eventIds: ReadonlyMap<number, string>;
  readonly derivedIds: ReadonlyMap<number, boolean>;
  readonly byId: ReadonlyMap<number, ParsedNode>;
  readonly depths: ReadonlyMap<number, number>;
  readonly maxDepth: number;
  readonly base: MoleculeDocument;
  readonly current: ParsedNode;
  readonly currentDocument: MoleculeDocument | null;
  readonly issues: Diagnostic[];
}

function descendantsByParent(nodes: readonly ParsedNode[]): Map<number, ParsedNode[]> {
  const byParent = new Map<number, ParsedNode[]>();
  for (const node of nodes) {
    if (node.parentNodeId === null) continue;
    const children = byParent.get(node.parentNodeId) ?? [];
    children.push(node);
    byParent.set(node.parentNodeId, children);
  }
  return byParent;
}

type DecodedBranch = HistoryGraph["branches"][number];

interface BranchPlan {
  readonly branches: readonly DecodedBranch[];
  readonly branchIdByNodeId: ReadonlyMap<number, string>;
}

/**
 * The legacy packet models a tree, while v2 retains alternative branches only
 * when each non-current leaf is a legitimate branch head. Every non-current
 * leaf therefore gets its own branch and the path to the shared ancestor keeps
 * the branch identity of the current state. The dialect records no
 * branch-creation timestamp, so synthesized branches leave it null.
 */
function buildBranchPlan(
  nodes: readonly ParsedNode[],
  byId: ReadonlyMap<number, ParsedNode>,
  childrenByNodeId: ReadonlyMap<number, readonly ParsedNode[]>,
  current: ParsedNode,
  eventIds: ReadonlyMap<number, string>,
  options: SnapgeneHistoryDecodeOptions,
): BranchPlan {
  const branchIdByNodeId = new Map<number, string>();
  const branches: DecodedBranch[] = [];
  const assignPath = (node: ParsedNode, branchId: string): void => {
    let cursor: ParsedNode | undefined = node;
    while (cursor !== undefined && !branchIdByNodeId.has(cursor.nodeId)) {
      branchIdByNodeId.set(cursor.nodeId, branchId);
      cursor = cursor.parentNodeId === null ? undefined : byId.get(cursor.parentNodeId);
    }
  };
  const currentBranch: DecodedBranch = {
    id: SNAPGENE_HISTORY_BRANCH_ID,
    name: options.branchName ?? "SnapGene history",
    headEventId: eventIds.get(current.nodeId) as string,
    createdAt: null,
  };
  branches.push(currentBranch);
  assignPath(current, currentBranch.id);
  for (const node of nodes) {
    const children = childrenByNodeId.get(node.nodeId) ?? [];
    if (children.length > 0 || node.nodeId === current.nodeId) continue;
    const branchId = historySideBranchId(node.nodeId);
    branches.push({
      id: branchId,
      name: `SnapGene history branch ${String(node.nodeId)}`,
      headEventId: eventIds.get(node.nodeId) as string,
      createdAt: null,
    });
    assignPath(node, branchId);
  }
  return { branches, branchIdByNodeId };
}

function snapshotFor(context: EventContext, node: ParsedNode): MoleculeDocument {
  if (node.nodeId === context.current.nodeId && context.currentDocument !== null) {
    return context.currentDocument;
  }
  return ancestorSnapshot(
    context.base,
    node,
    revisionAtDepth(context.base, context.maxDepth, context.depths, node),
  );
}

function nodeParameters(node: ParsedNode): Record<string, unknown> {
  return {
    snapgene: {
      nodeId: node.nodeId,
      parentNodeId: node.parentNodeId,
      uuid: node.uuid,
      rawTimestamp: node.rawTimestamp,
      manipulation: node.manipulation,
      metadata: node.metadata,
      cloningParams: node.cloningParams,
      ...(Object.keys(node.unknownAttributes).length > 0
        ? { attributes: node.unknownAttributes }
        : {}),
    },
  };
}

function buildEventOperation(node: ParsedNode, label: string): HistoryEvent["operation"] {
  return {
    operationId: historyOperationId(node.nodeId),
    label,
    parameters: nodeParameters(node) as JsonObject,
    execution:
      node.parentNodeId === null ? { kind: "root" } : { kind: "unavailable", reason: null },
  };
}

function buildEventInputs(
  context: EventContext,
  node: ParsedNode,
  parent: ParsedNode | undefined,
): HistoryEvent["inputs"] {
  if (parent === undefined) {
    return [];
  }
  return [
    {
      occurrenceId: historyOccurrenceId(node.nodeId),
      stateId: historyStateId(parent.nodeId),
      sourceId: SNAPGENE_HISTORY_SOURCE_ID,
      revision: revisionAtDepth(context.base, context.maxDepth, context.depths, parent),
      role: null,
      contribution: null,
    },
  ];
}

function buildEvent(context: EventContext, node: ParsedNode): HistoryEvent {
  const id = context.eventIds.get(node.nodeId) as string;
  if (context.derivedIds.get(node.nodeId) === true) {
    context.issues.push(
      warning(
        "codec.history.node-id-derived",
        `$.nodes[${String(node.nodeId)}].uuid`,
        `History node has no usable uuid; event id ${JSON.stringify(id)} was derived from its node id`,
      ),
    );
  }
  if (node.label.length === 0) {
    context.issues.push(
      warning(
        "codec.history.node-label-defaulted",
        `$.nodes[${String(node.nodeId)}].label`,
        "History node has no label; a descriptive fallback is used for display only",
      ),
    );
  }
  const parentEventId =
    node.parentNodeId === null ? null : (context.eventIds.get(node.parentNodeId) ?? null);
  const children = (context.childrenByNodeId.get(node.nodeId) ?? []).map(
    (candidate) => context.eventIds.get(candidate.nodeId) as string,
  );
  const parent = node.parentNodeId === null ? undefined : context.byId.get(node.parentNodeId);
  const label = node.label.length > 0 ? node.label : "SnapGene history node";
  return {
    id,
    branchId: context.branchIdByNodeId.get(node.nodeId) as string,
    parents: parentEventId === null ? [] : [parentEventId],
    children,
    operation: buildEventOperation(node, label),
    author: node.author,
    timestamp: node.timestamp,
    revision: revisionAtDepth(context.base, context.maxDepth, context.depths, node),
    inputs: buildEventInputs(context, node, parent),
    outputStateIds: [historyStateId(node.nodeId)],
    legacyBlocks: node.omitted.map((entry) => ({
      blockType: entry.blockType,
      payload: { nodeId: node.nodeId, xml: entry.xml },
      diagnostic: warning(
        "codec.history.preserved-element",
        `$.nodes[${String(node.nodeId)}]`,
        "History XML the core graph cannot represent is preserved verbatim",
      ),
    })),
  } satisfies HistoryEvent;
}

function finalizeHistoryGraph(
  base: MoleculeDocument,
  issues: Diagnostic[],
  states: readonly HistoryState[],
  events: readonly HistoryEvent[],
  branches: readonly DecodedBranch[],
  currentEventId: string,
  currentStateId: string,
): CodecResult<HistoryGraph> {
  issues.push(
    warning(
      "codec.history.node-annotations-omitted",
      "$.events",
      "SnapGene history node snapshots record residues only; topology, strandedness, methylation and display name for historical nodes are not recorded and are inherited from the enclosing document, while provenance and annotation arrays are empty in ancestor snapshots",
    ),
  );
  const graph: HistoryGraph = {
    schemaVersion: 2,
    documentId: base.documentId,
    states,
    events,
    branches,
    currentBranchId: SNAPGENE_HISTORY_BRANCH_ID,
    currentEventId,
    currentStateId,
  };
  const validated = parseHistoryGraph(graph);
  if (!validated.ok) {
    return fail([...issues, ...rebaseDiagnostics(validated.diagnostics, "$.history")]);
  }
  return succeed(validated.value);
}

/**
 * Decode one `0x0B` packet payload into a validated core `HistoryGraph`.
 * The original bytes are returned untouched for byte-exact re-emission.
 */
export function decodeSnapgeneHistory(
  payload: Uint8Array,
  options: SnapgeneHistoryDecodeOptions,
): CodecResult<SnapgeneHistory> {
  const base = options.document;
  const issues: Diagnostic[] = [];
  const nodes = readNodeRecords(payload, issues);
  if (nodes === null) {
    return fail(issues);
  }
  issues.push(...duplicateNodeIds(nodes));
  if (issues.some((entry) => entry.severity === "error")) {
    return fail(issues);
  }

  nodes.sort((left, right) => left.nodeId - right.nodeId);
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const tree = prepareNodeTree(nodes, byId, issues);
  if (!tree.ok) {
    return fail([...issues, ...tree.diagnostics]);
  }
  const maxDepth = Math.max(...tree.value.depths.values());
  const selection = currentSelection(
    nodes,
    base,
    tree.value.depths,
    options.requireMatchingSnapshot !== false,
    issues,
  );
  if (selection === null) {
    return fail(issues);
  }
  const ids = eventIdMaps(nodes);
  if (!ids.ok) {
    return fail([...issues, ...ids.diagnostics]);
  }
  const current = selection.current;
  const currentRevision = revisionAtDepth(base, maxDepth, tree.value.depths, current);
  const rootNode = tree.value.roots[0];
  if (rootNode === undefined) {
    // Unreachable after the root count check.
    return fail(issues);
  }
  const childrenByNodeId = descendantsByParent(nodes);
  const branchPlan = buildBranchPlan(
    nodes,
    byId,
    childrenByNodeId,
    current,
    ids.value.eventIds,
    options,
  );
  const context: EventContext = {
    childrenByNodeId,
    branchIdByNodeId: branchPlan.branchIdByNodeId,
    eventIds: ids.value.eventIds,
    derivedIds: ids.value.derivedIds,
    byId,
    depths: tree.value.depths,
    maxDepth,
    base,
    current,
    currentDocument: currentDocumentFor(selection, base, currentRevision),
    issues,
  };
  const states = nodes.map((node) => snapshotState(node.nodeId, snapshotFor(context, node)));
  const events = nodes.map((node) => buildEvent(context, node));
  const graph = finalizeHistoryGraph(
    base,
    issues,
    states,
    events,
    branchPlan.branches,
    ids.value.eventIds.get(current.nodeId) as string,
    historyStateId(current.nodeId),
  );
  if (!graph.ok) {
    return graph;
  }
  return succeed(
    {
      graph: graph.value,
      nodes: nodes.map((node) => ({
        nodeId: node.nodeId,
        parentNodeId: node.parentNodeId,
        label: node.label,
        author: node.author,
        uuid: node.uuid,
        timestamp: node.rawTimestamp,
        residues: node.residues,
        metadata: node.metadata,
        cloningParams: node.cloningParams,
        manipulation: node.manipulation,
        unknownAttributes: node.unknownAttributes,
        omittedXml: node.omitted,
      })),
      rawPayload: payload,
    },
    issues,
  );
}

/** Raw `0x0B` packet payloads retained by the `.dna` reader, in block order. */
export function snapgeneHistoryPayloads(document: MoleculeDocument): readonly Uint8Array[] {
  const root = asRecord(document.metadata["snapgene"]);
  if (root === null) {
    return [];
  }
  const order = root["blockOrder"];
  if (!Array.isArray(order)) {
    return [];
  }
  const payloads: Uint8Array[] = [];
  for (const entry of order) {
    const record = asRecord(entry);
    if (
      record === null ||
      record["role"] !== "raw" ||
      record["type"] !== HISTORY_PACKET ||
      typeof record["payloadBase64"] !== "string"
    ) {
      continue;
    }
    try {
      payloads.push(base64ToBytes(record["payloadBase64"]));
    } catch {
      // A malformed retained payload cannot be decoded; the caller falls back
      // to opaque passthrough unless it explicitly supplies a History graph.
      return [];
    }
  }
  return payloads;
}

/** Decode the history retained in a parsed `.dna` document. */
export function decodeSnapgeneDocumentHistory(
  document: MoleculeDocument,
  options: Omit<SnapgeneHistoryDecodeOptions, "document"> = {},
): CodecResult<SnapgeneHistory | null> {
  const payloads = snapgeneHistoryPayloads(document);
  if (payloads.length === 0) {
    return succeed(null, []);
  }
  if (payloads.length > 1) {
    return fail([
      diagnostic(
        "codec.history.multiple-packets",
        "$.metadata.snapgene.blockOrder",
        `Document has ${String(payloads.length)} 0x0B history packets; only the single-packet OpenGene XZ/XML encoding is supported`,
      ),
    ]);
  }
  const payload = payloads[0];
  if (payload === undefined) {
    return succeed(null, []);
  }
  return decodeSnapgeneHistory(payload, {
    document,
    ...(options.branchName === undefined ? {} : { branchName: options.branchName }),
    ...(options.requireMatchingSnapshot === undefined
      ? {}
      : { requireMatchingSnapshot: options.requireMatchingSnapshot }),
  });
}
