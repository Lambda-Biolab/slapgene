/**
 * Native SnapGene `.dna` History reader (read-only, provisional).
 *
 * Native files keep History as an XZ-compressed `<HistoryTree>` `0x07` packet
 * plus one `0x0B` snapshot packet per historical node. The tree packet holds
 * node identity, nested input occurrences and recorded operation labels; each
 * `0x0B` packet holds a 2-bit packed sequence and an XZ-compressed stream of
 * ordinary `.dna` annotation packets for that state. This module decodes both
 * together and returns only a validated Core History v2 graph. Raw packets
 * remain untouched in the enclosing document's existing metadata.
 *
 * The encoding is state as observed on an authorized 8.2.2 `gibsonAssembly`
 * document; it is not a claim about all SnapGene variants. Absent History is a
 * successful `null`. A readable tree with a missing or malformed non-root
 * snapshot yields an unavailable v2 state plus a warning. Unsupported variants,
 * semantically invalid trees and malformed or oversized packets fail with
 * distinct diagnostics.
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
} from "@slapgene/core";
import { decompressToBuffer, initWasmSync } from "lzma-wasm";

import { base64ToBytes, bytesToBase64 } from "./base64.js";
import { diagnostic, fail, succeed, warning, type CodecResult } from "./diagnostics.js";
import { FORMAT_LIMITS } from "./limits.js";
import { parseSnapGeneDna } from "./snapgene.js";
import { parseXml, serializeElement, type XmlElement } from "./xml.js";

const TREE_PACKET = 0x07;
const NODE_PACKET = 0x0b;
const NESTED_DNA_BLOCK = 0x00;
const NODE_COMPACT_SNAPSHOT = 1;
const NODE_MODIFIER = 29;
const NODE_COMPRESSED_METADATA = 0x1e;
const NODE_OPAQUE_SPAN = 31;
const INNER_HEADER_SECTION_COUNT = 1;
const INNER_HEADER_KIND = 1;
const COMPACT_SNAPSHOT_HEADER_BYTES = 18;
const MAX_NODES = 10_000;
const MAX_PACKET_BYTES = FORMAT_LIMITS.maxRawBlockBytes;
const MAX_TREE_BYTES = FORMAT_LIMITS.maxXmlBytes;
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const MAX_INFLATED_BYTES = 16 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 1024;
const MIN_INFLATED_ALLOWANCE = 64 * 1024;
const MAX_DICTIONARY_BYTES = 8 * 1024 * 1024;
const XZ_MAGIC = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00] as const;
const PACKED_BASE_BY_CODE = ["G", "A", "T", "C"] as const;
const NATIVE_FORMAT = "snapgene-native-history";
const BRANCH_ID = "snapgene:native:history:branch";
const COOKIE_HEADER_DEFAULTS = Object.freeze({
  fileType: 1,
  exportVersion: 15,
  importVersion: 19,
});
const MAX_COOKIE_HEADER_VALUE = 0xffff;

const CODE = Object.freeze({
  malformed: "codec.history.native-malformed",
  invalid: "codec.history.native-invalid",
  unsupported: "codec.history.native-unsupported",
  tooLarge: "codec.history.native-too-large",
  tooManyNodes: "codec.history.native-too-many-nodes",
  snapshotUnavailable: "codec.history.native-snapshot-unavailable",
});

const UNREPRESENTED_TREE_SECTIONS = new Set(["Features", "Primers", "HistoryColors"]);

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

interface RetainedHistoryPackets {
  readonly trees: readonly Uint8Array[];
  readonly nodes: readonly Uint8Array[];
}

interface NativePreservedTreeElement {
  readonly kind: "unknown" | "section";
  readonly name: string;
  readonly section: string | null;
  readonly order: number;
  readonly attributes: Readonly<Record<string, string>>;
  readonly xml: string;
}

interface NativeNode {
  readonly id: number;
  readonly path: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly name: string | null;
  readonly operation: string | null;
  readonly seqLen: number;
  readonly strandedness: "double" | "single" | null;
  readonly circular: boolean | null;
  readonly inputs: readonly number[];
  readonly inputSummaries: readonly JsonObject[];
  readonly parameters: readonly JsonObject[];
  readonly oligos: readonly JsonObject[];
  readonly preservedTreeElements: readonly NativePreservedTreeElement[];
}

interface NativeTree {
  readonly rootId: number;
  readonly nodes: ReadonlyMap<number, NativeNode>;
  readonly order: readonly number[];
}

interface TreeParseState {
  readonly nodes: Map<number, NativeNode>;
  readonly signatures: Map<number, string>;
  readonly visiting: Set<number>;
  readonly order: number[];
  readonly unrepresentedSections: Set<string>;
  occurrences: number;
}

interface NativeReadBudget {
  inflatedRemaining: number;
  spanRemaining: number;
}

type NativeSpanContext = "node" | "compressed-metadata";

interface NativeSpan {
  readonly type: number;
  readonly payload: Uint8Array;
  readonly order: number;
  readonly offset: number;
  readonly context: NativeSpanContext;
  readonly parentOrder: number | null;
}

interface NativeSnapshotBlock {
  readonly type: number;
  readonly payload: Uint8Array;
}

interface NativeModifierEvidence {
  readonly attributes: Readonly<Record<string, string>>;
  readonly xml: string;
}

interface NativeLowercaseRange {
  readonly start: number;
  readonly end: number;
}

interface NativeCompactSnapshot {
  readonly residues: string;
  readonly lowercaseRanges: readonly NativeLowercaseRange[];
}

interface NativeNodeRecord {
  readonly nodeId: number;
  readonly leadingType: number;
  readonly spans: readonly NativeSpan[];
  readonly metadataBlocks: readonly NativeSnapshotBlock[];
  readonly opaqueSpans: readonly NativeSpan[];
  readonly modifier: NativeModifierEvidence | null;
  readonly compact: NativeCompactSnapshot | null;
  readonly nestedDna: NativeSnapshotBlock | null;
}

type HeaderFieldName = keyof typeof COOKIE_HEADER_DEFAULTS;
type HeaderFieldProvenance = "enclosing-document" | "synthetic-default";
type SnapshotMethylationProvenance = "inherited-current-document" | "nested-historical";

interface HeaderField {
  readonly value: number;
  readonly provenance: HeaderFieldProvenance;
}

interface HeaderFields {
  readonly fileType: HeaderField;
  readonly exportVersion: HeaderField;
  readonly importVersion: HeaderField;
}

interface HistoryHeaderEvidence {
  readonly fields: HeaderFields;
  readonly hasSyntheticFields: boolean;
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

function readLittleUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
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

function tlvBytes(type: number, payload: Uint8Array): Uint8Array {
  const output = new Uint8Array(5 + payload.length);
  output[0] = type;
  new DataView(output.buffer).setUint32(1, payload.length, false);
  output.set(payload, 5);
  return output;
}

function attributesJson(attributes: Readonly<Record<string, string>>): JsonObject {
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(attributes)) {
    record[key] = value;
  }
  return record;
}

function nonEmptyOrNull(value: string | undefined): string | null {
  return value !== undefined && value.length > 0 ? value : null;
}

function parseNonNegativeInteger(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/u.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function retainedPayload(record: Record<string, unknown>): CodecResult<Uint8Array> {
  const encoded = record["payloadBase64"];
  if (typeof encoded !== "string") {
    return fail([
      diagnostic(
        CODE.malformed,
        "$.metadata.snapgene.blockOrder",
        "Retained history packet has no payloadBase64 string",
      ),
    ]);
  }
  let payload: Uint8Array;
  try {
    payload = base64ToBytes(encoded);
  } catch {
    return fail([
      diagnostic(
        CODE.malformed,
        "$.metadata.snapgene.blockOrder",
        "Retained history packet payloadBase64 is not valid base64",
      ),
    ]);
  }
  if (payload.length > MAX_PACKET_BYTES) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        "$.metadata.snapgene.blockOrder",
        `Retained history packet is ${String(payload.length)} bytes; the limit is ${String(MAX_PACKET_BYTES)}`,
      ),
    ]);
  }
  return succeed(payload);
}

function readRetainedHistoryPackets(
  document: MoleculeDocument,
): CodecResult<RetainedHistoryPackets> {
  const root = asRecord(document.metadata["snapgene"]);
  const order = root === null ? null : root["blockOrder"];
  if (!Array.isArray(order)) {
    return succeed({ trees: [], nodes: [] });
  }
  const trees: Uint8Array[] = [];
  const nodes: Uint8Array[] = [];
  for (const entry of order) {
    const record = asRecord(entry);
    if (record === null) continue;
    const type = record["type"];
    if (type !== TREE_PACKET && type !== NODE_PACKET) continue;
    const payload = retainedPayload(record);
    if (!payload.ok) return payload;
    if (type === TREE_PACKET) {
      trees.push(payload.value);
    } else {
      nodes.push(payload.value);
    }
  }
  return succeed({ trees, nodes });
}

function readXzVarint(
  bytes: Uint8Array,
  offset: number,
  end: number,
): { readonly value: number; readonly next: number } | null {
  let value = 0;
  let shift = 0;
  let index = offset;
  while (index < end) {
    const byte = bytes[index] ?? 0;
    index += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if (!Number.isSafeInteger(value)) return null;
    if ((byte & 0x80) === 0) return { value, next: index };
    shift += 7;
    if (shift > 49) return null;
  }
  return null;
}

function lzma2DictionarySize(property: number): number | null {
  if (property > 40) return null;
  if (property === 40) return 0xffff_ffff;
  return (2 | (property & 1)) * 2 ** (Math.floor(property / 2) + 11);
}

function hasXzMagic(bytes: Uint8Array): boolean {
  if (bytes.length < XZ_MAGIC.length) return false;
  return XZ_MAGIC.every((byte, index) => bytes[index] === byte);
}

function xzFailure(issues: Diagnostic[], code: string, path: string, message: string): null {
  issues.push(diagnostic(code, path, message));
  return null;
}

function xzFooterIndex(
  stream: Uint8Array,
  path: string,
  issues: Diagnostic[],
): { readonly footerStart: number; readonly indexStart: number } | null {
  const footerStart = stream.length - 12;
  if (stream[footerStart + 10] !== 0x59 || stream[footerStart + 11] !== 0x5a) {
    return xzFailure(issues, CODE.malformed, path, "XZ footer magic bytes are invalid");
  }
  const backwardSize = readLittleUint32(stream, footerStart + 4);
  if (backwardSize < 1 || backwardSize > 1024) {
    return xzFailure(issues, CODE.malformed, path, "XZ index size is out of range");
  }
  const indexStart = footerStart - 4 - backwardSize * 4;
  if (indexStart < 12 || indexStart + backwardSize * 4 !== footerStart - 4) {
    return xzFailure(issues, CODE.malformed, path, "XZ index is truncated or misaligned");
  }
  if (stream[indexStart] !== 0) {
    return xzFailure(issues, CODE.malformed, path, "XZ index indicator is missing");
  }
  return { footerStart, indexStart };
}

function xzDeclaredSize(
  stream: Uint8Array,
  footer: { readonly footerStart: number; readonly indexStart: number },
  path: string,
  issues: Diagnostic[],
): number | null {
  const count = readXzVarint(stream, footer.indexStart + 1, footer.footerStart - 4);
  if (count === null) {
    return xzFailure(issues, CODE.malformed, path, "XZ index record count is malformed");
  }
  if (count.value !== 1) {
    return xzFailure(
      issues,
      CODE.unsupported,
      path,
      `XZ stream has ${String(count.value)} blocks; native history reader accepts one`,
    );
  }
  const unpadded = readXzVarint(stream, count.next, footer.footerStart - 4);
  if (unpadded === null) {
    return xzFailure(issues, CODE.malformed, path, "XZ index unpadded size is malformed");
  }
  const uncompressed = readXzVarint(stream, unpadded.next, footer.footerStart - 4);
  if (uncompressed === null) {
    return xzFailure(issues, CODE.malformed, path, "XZ index uncompressed size is malformed");
  }
  return uncompressed.value;
}

interface XzHeaderBounds {
  readonly offset: number;
  readonly headerEnd: number;
}

function xzBlockHeaderEnd(
  stream: Uint8Array,
  indexStart: number,
  path: string,
  issues: Diagnostic[],
): number | null {
  const headerSizeByte = stream[12] ?? 0;
  if (headerSizeByte === 0) {
    return xzFailure(issues, CODE.malformed, path, "XZ block header is missing");
  }
  const headerSize = (headerSizeByte + 1) * 4;
  const headerEnd = 12 + headerSize;
  if (headerSize < 8 || headerEnd > indexStart) {
    return xzFailure(issues, CODE.malformed, path, "XZ block header is truncated");
  }
  return headerEnd;
}

function xzBlockOptionalSizes(
  stream: Uint8Array,
  offset: number,
  headerEnd: number,
  flags: number,
  uncompressed: number,
  path: string,
  issues: Diagnostic[],
): number | null {
  let current = offset;
  if ((flags & 0x40) !== 0) {
    const compressedSize = readXzVarint(stream, current, headerEnd - 4);
    if (compressedSize === null) {
      return xzFailure(issues, CODE.malformed, path, "XZ compressed size is malformed");
    }
    current = compressedSize.next;
  }
  if ((flags & 0x80) !== 0) {
    const declared = readXzVarint(stream, current, headerEnd - 4);
    if (declared === null) {
      return xzFailure(issues, CODE.malformed, path, "XZ uncompressed size is malformed");
    }
    if (declared.value !== uncompressed) {
      return xzFailure(
        issues,
        CODE.malformed,
        path,
        "XZ block header and index disagree on uncompressed size",
      );
    }
    current = declared.next;
  }
  return current;
}

function xzHeaderBounds(
  stream: Uint8Array,
  indexStart: number,
  uncompressed: number,
  path: string,
  issues: Diagnostic[],
): XzHeaderBounds | null {
  const headerEnd = xzBlockHeaderEnd(stream, indexStart, path, issues);
  if (headerEnd === null) return null;
  const flags = stream[13] ?? 0;
  if ((flags & 0x3c) !== 0) {
    return xzFailure(issues, CODE.malformed, path, "XZ block flags use reserved bits");
  }
  if ((flags & 0x03) !== 0) {
    return xzFailure(
      issues,
      CODE.unsupported,
      path,
      "XZ block has multiple filters; native history expects one LZMA2 filter",
    );
  }
  const offset = xzBlockOptionalSizes(stream, 14, headerEnd, flags, uncompressed, path, issues);
  if (offset === null) return null;
  return { offset, headerEnd };
}

function xzFilterDictionary(
  stream: Uint8Array,
  header: XzHeaderBounds,
  path: string,
  issues: Diagnostic[],
): number | null {
  const filter = readXzVarint(stream, header.offset, header.headerEnd - 4);
  if (filter === null || filter.value !== 0x21) {
    return xzFailure(issues, CODE.unsupported, path, "XZ block is not a single LZMA2 filter");
  }
  const propertiesSize = readXzVarint(stream, filter.next, header.headerEnd - 4);
  if (propertiesSize === null || propertiesSize.value !== 1) {
    return xzFailure(issues, CODE.malformed, path, "XZ LZMA2 properties are malformed");
  }
  if (propertiesSize.next >= header.headerEnd - 4) {
    return xzFailure(issues, CODE.malformed, path, "XZ LZMA2 properties are truncated");
  }
  const property = stream[propertiesSize.next] ?? 0;
  const dictionaryBytes = lzma2DictionarySize(property);
  if (dictionaryBytes === null) {
    return xzFailure(issues, CODE.malformed, path, "XZ LZMA2 dictionary property is invalid");
  }
  if (dictionaryBytes > MAX_DICTIONARY_BYTES) {
    return xzFailure(
      issues,
      CODE.tooLarge,
      path,
      `XZ LZMA2 dictionary is ${String(dictionaryBytes)} bytes; the limit is ${String(MAX_DICTIONARY_BYTES)}`,
    );
  }
  return dictionaryBytes;
}

function inspectXz(stream: Uint8Array, path: string, issues: Diagnostic[]): number | null {
  if (!hasXzMagic(stream)) {
    return xzFailure(
      issues,
      CODE.unsupported,
      path,
      "History payload is not an XZ stream; this encoding variant is unsupported",
    );
  }
  if (stream.length < 32) {
    return xzFailure(issues, CODE.malformed, path, "XZ stream is too short");
  }
  const footer = xzFooterIndex(stream, path, issues);
  if (footer === null) return null;
  const uncompressed = xzDeclaredSize(stream, footer, path, issues);
  if (uncompressed === null) return null;
  const header = xzHeaderBounds(stream, footer.indexStart, uncompressed, path, issues);
  if (header === null) return null;
  const dictionary = xzFilterDictionary(stream, header, path, issues);
  if (dictionary === null) return null;
  return uncompressed;
}

let xzReady = false;

function ensureXz(): void {
  if (!xzReady) {
    initWasmSync();
    xzReady = true;
  }
}

function decompressXzBytes(
  compressed: Uint8Array,
  path: string,
  issues: Diagnostic[],
  budget: NativeReadBudget,
  maxBytes: number,
): Uint8Array | null {
  const declared = inspectXz(compressed, path, issues);
  if (declared === null) return null;
  if (declared > maxBytes) {
    return xzFailure(
      issues,
      CODE.tooLarge,
      path,
      `Decompressed payload is ${String(declared)} bytes; the limit is ${String(maxBytes)}`,
    );
  }
  const ratioLimit = compressed.length * MAX_COMPRESSION_RATIO + MIN_INFLATED_ALLOWANCE;
  if (declared > ratioLimit) {
    return xzFailure(
      issues,
      CODE.tooLarge,
      path,
      `Decompressed payload declares ${String(declared)} bytes from ${String(compressed.length)} compressed bytes; the ratio limit is ${String(ratioLimit)}`,
    );
  }
  if (declared > budget.inflatedRemaining) {
    return xzFailure(
      issues,
      CODE.tooLarge,
      path,
      `Decompressed payload declares ${String(declared)} bytes but only ${String(budget.inflatedRemaining)} bytes remain in the ${String(MAX_INFLATED_BYTES)}-byte history budget`,
    );
  }
  ensureXz();
  const output = new Uint8Array(declared + 1);
  let size: number;
  try {
    size = decompressToBuffer(compressed, output);
  } catch (error) {
    const message = error instanceof Error ? error.message || error.name : String(error);
    return xzFailure(
      issues,
      CODE.malformed,
      path,
      `XZ stream could not be decompressed: ${message}`,
    );
  }
  if (size !== declared) {
    return xzFailure(
      issues,
      CODE.malformed,
      path,
      `XZ stream produced ${String(size)} bytes but declared ${String(declared)}`,
    );
  }
  budget.inflatedRemaining -= size;
  return output.subarray(0, size);
}

function hasXmlPrefix(bytes: Uint8Array): boolean {
  let index = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    index = 3;
  }
  while (index < bytes.length) {
    const byte = bytes[index];
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      index += 1;
      continue;
    }
    return byte === 0x3c;
  }
  return false;
}

function decodeUtf8(bytes: Uint8Array, path: string, issues: Diagnostic[]): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return xzFailure(issues, CODE.malformed, path, "History XML is not valid UTF-8");
  }
}

function treeRootElement(
  root: XmlElement,
  path: string,
  diagnostics: Diagnostic[],
): XmlElement | null {
  if (root.name !== "HistoryTree") {
    diagnostics.push(
      diagnostic(
        CODE.unsupported,
        path,
        `History tree root is <${root.name}>; native HistoryTree is required`,
      ),
    );
    return null;
  }
  const rootNodes = root.children.filter((child) => child.name === "Node");
  if (rootNodes.length === 0) {
    diagnostics.push(diagnostic(CODE.invalid, path, "History tree contains no root node"));
    return null;
  }
  if (rootNodes.length > 1) {
    diagnostics.push(
      diagnostic(
        CODE.unsupported,
        path,
        `History tree has ${String(rootNodes.length)} root nodes; only a single current product root is supported`,
      ),
    );
    return null;
  }
  return rootNodes[0] ?? null;
}

function treePacketXml(
  packet: Uint8Array,
  budget: NativeReadBudget,
  issues: Diagnostic[],
): string | null {
  if (hasXzMagic(packet)) {
    const bytes = decompressXzBytes(packet, "$.history.tree", issues, budget, MAX_TREE_BYTES);
    if (bytes === null) return null;
    return decodeUtf8(bytes, "$.history.tree", issues);
  }
  if (!hasXmlPrefix(packet)) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        "$.history.tree",
        "History tree payload is neither an XZ stream nor XML text; this encoding variant is unsupported",
      ),
    );
    return null;
  }
  if (packet.length > MAX_TREE_BYTES) {
    issues.push(
      diagnostic(
        CODE.tooLarge,
        "$.history.tree",
        `History tree XML is ${String(packet.length)} bytes; the limit is ${String(MAX_TREE_BYTES)}`,
      ),
    );
    return null;
  }
  return decodeUtf8(packet, "$.history.tree", issues);
}

function parseTreePacket(
  packet: Uint8Array,
  budget: NativeReadBudget,
  diagnostics: Diagnostic[],
): CodecResult<NativeTree> {
  const issues: Diagnostic[] = [];
  const xml = treePacketXml(packet, budget, issues);
  if (xml === null) return fail(issues);
  const parsed = parseXml(xml, "$.history.tree");
  if (parsed.root === null) {
    const first = parsed.diagnostics[0];
    return fail([
      diagnostic(
        CODE.malformed,
        "$.history.tree",
        `History tree XML could not be parsed: ${first?.message ?? "unknown XML error"}`,
      ),
    ]);
  }
  const rootElement = treeRootElement(parsed.root, "$.history.tree", diagnostics);
  if (rootElement === null) return fail([]);
  const state: TreeParseState = {
    nodes: new Map(),
    signatures: new Map(),
    visiting: new Set(),
    order: [],
    unrepresentedSections: new Set(),
    occurrences: 0,
  };
  const treeDiagnostics: Diagnostic[] = [];
  const root = parseNativeNode(rootElement, "$.history.tree.root", state, treeDiagnostics);
  if (root === null) return fail(treeDiagnostics);
  if (state.unrepresentedSections.size > 0) {
    const sections = [...state.unrepresentedSections].sort().join(", ");
    treeDiagnostics.push(
      warning(
        "codec.history.native-tree-section-unrepresented",
        "$.history.tree",
        `History tree sections ${sections} are not represented in the History v2 graph; each occurrence is preserved verbatim in event legacy blocks and raw packets remain in document metadata`,
      ),
    );
  }
  diagnostics.push(...treeDiagnostics);
  return succeed({ rootId: root.id, nodes: state.nodes, order: state.order });
}

function nodeIdOf(element: XmlElement, path: string, diagnostics: Diagnostic[]): number | null {
  const raw = element.attributes["ID"];
  if (raw === undefined) {
    diagnostics.push(diagnostic(CODE.invalid, `${path}.ID`, "History tree node is missing its ID"));
    return null;
  }
  const id = parseNonNegativeInteger(raw);
  if (id === null) {
    diagnostics.push(
      diagnostic(
        CODE.invalid,
        `${path}.ID`,
        `History tree node ID ${JSON.stringify(raw)} is not a non-negative integer`,
      ),
    );
    return null;
  }
  return id;
}

interface NodeShape {
  readonly seqLen: number;
  readonly strandedness: "double" | "single" | null;
  readonly circular: boolean | null;
}

function parseNodeSeqLen(
  element: XmlElement,
  path: string,
  diagnostics: Diagnostic[],
): number | null {
  const rawSeqLen = element.attributes["seqLen"];
  const seqLen = parseNonNegativeInteger(rawSeqLen);
  if (seqLen === null) {
    diagnostics.push(
      diagnostic(
        CODE.invalid,
        `${path}.seqLen`,
        `History node seqLen ${JSON.stringify(rawSeqLen ?? "")} is not a non-negative integer`,
      ),
    );
    return null;
  }
  if (seqLen > FORMAT_LIMITS.maxResidues) {
    diagnostics.push(
      diagnostic(
        CODE.tooLarge,
        `${path}.seqLen`,
        `History node declares ${String(seqLen)} residues; the limit is ${String(FORMAT_LIMITS.maxResidues)}`,
      ),
    );
    return null;
  }
  return seqLen;
}

function parseNodeStranding(
  element: XmlElement,
  path: string,
  diagnostics: Diagnostic[],
): CodecResult<"double" | "single" | null> {
  const raw = element.attributes["strandedness"];
  if (raw === undefined) return succeed(null);
  if (raw === "double" || raw === "single") return succeed(raw);
  diagnostics.push(
    diagnostic(
      CODE.invalid,
      `${path}.strandedness`,
      `History node strandedness ${JSON.stringify(raw)} is invalid`,
    ),
  );
  return fail([]);
}

function parseNodeCircular(
  element: XmlElement,
  path: string,
  diagnostics: Diagnostic[],
): CodecResult<boolean | null> {
  const raw = element.attributes["circular"];
  if (raw === undefined) return succeed(null);
  if (raw === "0" || raw === "1") return succeed(raw === "1");
  diagnostics.push(
    diagnostic(
      CODE.invalid,
      `${path}.circular`,
      `History node circular flag ${JSON.stringify(raw)} is invalid`,
    ),
  );
  return fail([]);
}

function parseNodeShape(
  element: XmlElement,
  path: string,
  diagnostics: Diagnostic[],
): NodeShape | null {
  const type = element.attributes["type"];
  if (type !== undefined && type !== "DNA") {
    diagnostics.push(
      diagnostic(
        CODE.unsupported,
        `${path}.type`,
        `History node type ${JSON.stringify(type)} is not DNA`,
      ),
    );
    return null;
  }
  const seqLen = parseNodeSeqLen(element, path, diagnostics);
  if (seqLen === null) return null;
  const strandedness = parseNodeStranding(element, path, diagnostics);
  if (!strandedness.ok) return null;
  const circular = parseNodeCircular(element, path, diagnostics);
  if (!circular.ok) return null;
  return {
    seqLen,
    strandedness: strandedness.value,
    circular: circular.value,
  };
}

interface CollectedNodeChildren {
  readonly inputs: readonly number[];
  readonly inputSummaries: readonly JsonObject[];
  readonly parameters: readonly JsonObject[];
  readonly oligos: readonly JsonObject[];
  readonly preservedTreeElements: readonly NativePreservedTreeElement[];
}

function collectNodeChildren(
  element: XmlElement,
  path: string,
  state: TreeParseState,
  diagnostics: Diagnostic[],
): CollectedNodeChildren | null {
  const inputs: number[] = [];
  const inputSummaries: JsonObject[] = [];
  const parameters: JsonObject[] = [];
  const oligos: JsonObject[] = [];
  const preservedTreeElements: NativePreservedTreeElement[] = [];
  for (const [order, child] of element.children.entries()) {
    if (child.name === "Node") {
      const parsed = parseNativeNode(
        child,
        `${path}.inputs[${String(inputs.length)}]`,
        state,
        diagnostics,
      );
      if (parsed === null) return null;
      inputs.push(parsed.id);
      continue;
    }
    if (child.name === "InputSummary") {
      inputSummaries.push(attributesJson(child.attributes));
      continue;
    }
    if (child.name === "Parameter") {
      parameters.push(attributesJson(child.attributes));
      continue;
    }
    if (child.name === "Oligo") {
      oligos.push(attributesJson(child.attributes));
      continue;
    }
    if (UNREPRESENTED_TREE_SECTIONS.has(child.name)) {
      state.unrepresentedSections.add(child.name);
      preservedTreeElements.push({
        kind: "section",
        name: child.name,
        section: child.name,
        order,
        attributes: child.attributes,
        xml: serializeElement(child),
      });
      continue;
    }
    preservedTreeElements.push({
      kind: "unknown",
      name: child.name,
      section: null,
      order,
      attributes: child.attributes,
      xml: serializeElement(child),
    });
  }
  return { inputs, inputSummaries, parameters, oligos, preservedTreeElements };
}

function unknownAttributeWarning(
  element: XmlElement,
  path: string,
  diagnostics: Diagnostic[],
): void {
  const unknown = Object.keys(element.attributes).filter((key) => !KNOWN_NODE_ATTRIBUTES.has(key));
  if (unknown.length > 0) {
    diagnostics.push(
      warning(
        "codec.history.native-unknown-attribute",
        `${path}.attributes`,
        `Unknown history node attributes are preserved: ${unknown.join(", ")}`,
      ),
    );
  }
}

function parseNativeNode(
  element: XmlElement,
  occurrencePath: string,
  state: TreeParseState,
  diagnostics: Diagnostic[],
): NativeNode | null {
  state.occurrences += 1;
  if (state.occurrences > MAX_NODES) {
    diagnostics.push(
      diagnostic(
        CODE.tooManyNodes,
        occurrencePath,
        `History tree has more than ${String(MAX_NODES)} node occurrences`,
      ),
    );
    return null;
  }
  const id = nodeIdOf(element, occurrencePath, diagnostics);
  if (id === null) return null;
  const path = `$.history.tree.nodes[${String(id)}]`;
  if (state.visiting.has(id)) {
    diagnostics.push(
      diagnostic(CODE.invalid, path, `History tree node ${String(id)} contains itself`),
    );
    return null;
  }
  const existing = state.nodes.get(id);
  if (existing !== undefined) {
    if (state.signatures.get(id) !== serializeElement(element)) {
      diagnostics.push(
        diagnostic(
          CODE.invalid,
          path,
          `History tree node ID ${String(id)} is reused with different content`,
        ),
      );
      return null;
    }
    return existing;
  }
  const shape = parseNodeShape(element, path, diagnostics);
  if (shape === null) return null;
  state.visiting.add(id);
  state.order.push(id);
  const children = collectNodeChildren(element, path, state, diagnostics);
  state.visiting.delete(id);
  if (children === null) return null;
  unknownAttributeWarning(element, path, diagnostics);
  const node: NativeNode = {
    id,
    path,
    attributes: element.attributes,
    name: nonEmptyOrNull(element.attributes["name"]),
    operation: nonEmptyOrNull(element.attributes["operation"]),
    seqLen: shape.seqLen,
    strandedness: shape.strandedness,
    circular: shape.circular,
    inputs: children.inputs,
    inputSummaries: children.inputSummaries,
    parameters: children.parameters,
    oligos: children.oligos,
    preservedTreeElements: children.preservedTreeElements,
  };
  state.nodes.set(id, node);
  state.signatures.set(id, serializeElement(element));
  return node;
}

function mapNodePackets(
  packets: readonly Uint8Array[],
  tree: NativeTree,
  diagnostics: Diagnostic[],
): CodecResult<ReadonlyMap<number, Uint8Array>> {
  if (packets.length > MAX_NODES) {
    return fail([
      diagnostic(
        CODE.tooManyNodes,
        "$.metadata.snapgene.blockOrder",
        `Document retains ${String(packets.length)} 0x0B packets; the limit is ${String(MAX_NODES)}`,
      ),
    ]);
  }
  const map = new Map<number, Uint8Array>();
  for (const packet of packets) {
    if (packet.length < 4) {
      return fail([
        diagnostic(
          CODE.malformed,
          "$.metadata.snapgene.blockOrder",
          "0x0B history packet is shorter than its node ID",
        ),
      ]);
    }
    const id = readBigUint32(packet, 0);
    if (map.has(id)) {
      return fail([
        diagnostic(
          CODE.invalid,
          "$.metadata.snapgene.blockOrder",
          `Duplicate 0x0B history packet for node ${String(id)}`,
        ),
      ]);
    }
    map.set(id, packet);
  }
  for (const id of map.keys()) {
    if (!tree.nodes.has(id)) {
      diagnostics.push(
        warning(
          "codec.history.native-orphan-node-packet",
          "$.metadata.snapgene.blockOrder",
          `0x0B history packet for node ${String(id)} is not referenced by the history tree and remains raw metadata`,
        ),
      );
    }
  }
  return succeed(map);
}

function computeNodeHeights(tree: NativeTree): CodecResult<ReadonlyMap<number, number>> {
  const heights = new Map<number, number>();
  const visiting = new Set<number>();
  const issues: Diagnostic[] = [];
  const heightOf = (id: number): number => {
    const cached = heights.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) {
      issues.push(
        diagnostic(
          CODE.invalid,
          `$.history.tree.nodes[${String(id)}]`,
          `History tree input graph contains a cycle through node ${String(id)}`,
        ),
      );
      return 0;
    }
    const node = tree.nodes.get(id);
    if (node === undefined) return 0;
    visiting.add(id);
    let height = 0;
    for (const input of node.inputs) {
      height = Math.max(height, heightOf(input) + 1);
    }
    visiting.delete(id);
    heights.set(id, height);
    return height;
  };
  heightOf(tree.rootId);
  if (issues.length > 0) return fail(issues);
  return succeed(heights);
}

function stateIdFor(nodeId: number): string {
  return `snapgene:native:state:${String(nodeId)}`;
}

function sourceIdFor(nodeId: number): string {
  return `snapgene:native:source:${String(nodeId)}`;
}

function eventIdFor(nodeId: number): string {
  return `snapgene:native:event:${String(nodeId)}`;
}

function operationIdFor(nodeId: number): string {
  return `snapgene:native:operation:${String(nodeId)}`;
}

function occurrenceIdFor(parentId: number, index: number, childId: number): string {
  return `snapgene:native:occurrence:${String(parentId)}:${String(index)}:${String(childId)}`;
}

function nodeRevisions(
  tree: NativeTree,
  heights: ReadonlyMap<number, number>,
  baseRevision: number,
): ReadonlyMap<number, number> {
  const maxHeight = heights.get(tree.rootId) ?? 0;
  const revisions = new Map<number, number>();
  for (const id of tree.order) {
    const height = heights.get(id) ?? 0;
    revisions.set(id, Math.max(0, baseRevision - (maxHeight - height)));
  }
  return revisions;
}

function validateRootNode(node: NativeNode, base: MoleculeDocument): Diagnostic | null {
  if (node.seqLen !== base.residues.length) {
    return diagnostic(
      CODE.invalid,
      node.path,
      `History tree root declares ${String(node.seqLen)} residues but the document has ${String(base.residues.length)}`,
    );
  }
  if (node.circular !== null && base.topology !== (node.circular ? "circular" : "linear")) {
    return diagnostic(
      CODE.invalid,
      `${node.path}.circular`,
      `History tree root topology does not match the document topology ${JSON.stringify(base.topology)}`,
    );
  }
  if (node.strandedness !== null && node.strandedness !== base.strandedness) {
    return diagnostic(
      CODE.invalid,
      `${node.path}.strandedness`,
      `History tree root strandedness does not match the document strandedness ${JSON.stringify(base.strandedness)}`,
    );
  }
  return null;
}

function availableState(
  documentId: string,
  revision: number,
  nodeId: number,
  document: MoleculeDocument,
): HistoryState {
  return {
    kind: "snapshot",
    availability: "available",
    stateId: stateIdFor(nodeId),
    sourceId: sourceIdFor(nodeId),
    documentId,
    revision,
    document,
  };
}

function unavailableState(
  documentId: string,
  revision: number,
  nodeId: number,
  reason: string,
): HistoryState {
  return {
    kind: "snapshot",
    availability: "unavailable",
    stateId: stateIdFor(nodeId),
    sourceId: sourceIdFor(nodeId),
    documentId,
    revision,
    reason,
  };
}

function readHeaderField(
  record: Record<string, unknown> | null,
  key: HeaderFieldName,
): HeaderField {
  const value = record?.[key];
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_COOKIE_HEADER_VALUE
  ) {
    return { value, provenance: "enclosing-document" };
  }
  return { value: COOKIE_HEADER_DEFAULTS[key], provenance: "synthetic-default" };
}

function snapgeneHeaderFields(base: MoleculeDocument): HeaderFields {
  const root = asRecord(base.metadata["snapgene"]);
  return {
    fileType: readHeaderField(root, "fileType"),
    exportVersion: readHeaderField(root, "exportVersion"),
    importVersion: readHeaderField(root, "importVersion"),
  };
}

function cookieBytes(header: HeaderFields): Uint8Array {
  const payload = new Uint8Array(14);
  payload.set(new TextEncoder().encode("SnapGene").subarray(0, 8), 0);
  const view = new DataView(payload.buffer);
  view.setUint16(8, header.fileType.value, false);
  view.setUint16(10, header.exportVersion.value, false);
  view.setUint16(12, header.importVersion.value, false);
  return tlvBytes(0x09, payload);
}

function dnaBytes(flags: number, residues: string): Uint8Array {
  const body = new Uint8Array(1 + residues.length);
  body[0] = flags;
  body.set(new TextEncoder().encode(residues), 1);
  return tlvBytes(0x00, body);
}

function decodePackedResidues(packet: Uint8Array, offset: number, seqLen: number): string {
  const residues: string[] = [];
  const fullBytes = Math.floor(seqLen / 4);
  let index = offset;
  for (let byteIndex = 0; byteIndex < fullBytes; byteIndex += 1) {
    const byte = packet[index] ?? 0;
    index += 1;
    for (const shift of [6, 4, 2, 0]) {
      const code = (byte >> shift) & 3;
      residues.push(PACKED_BASE_BY_CODE[code] ?? "G");
    }
  }
  const tailLength = seqLen % 4;
  if (tailLength > 0) {
    const byte = packet[index] ?? 0;
    for (let slot = 0; slot < tailLength; slot += 1) {
      const shift = (tailLength - 1 - slot) * 2;
      const code = (byte >> shift) & 3;
      residues.push(PACKED_BASE_BY_CODE[code] ?? "G");
    }
  }
  return residues.join("");
}

function parseSpanStream(
  bytes: Uint8Array,
  start: number,
  end: number,
  path: string,
  context: NativeSpanContext,
  parentOrder: number | null,
  budget: NativeReadBudget,
): CodecResult<readonly NativeSpan[]> {
  const spans: NativeSpan[] = [];
  let offset = start;
  while (offset < end) {
    if (end - offset < 5) {
      return fail([
        diagnostic(
          CODE.malformed,
          path,
          context === "node"
            ? `Node span header at byte ${String(offset)} is truncated`
            : `Snapshot block header at byte ${String(offset)} is truncated`,
        ),
      ]);
    }
    const type = bytes[offset] as number;
    const length = readBigUint32(bytes, offset + 1);
    const payloadStart = offset + 5;
    const payloadEnd = payloadStart + length;
    if (payloadEnd > end) {
      return fail([
        diagnostic(
          CODE.malformed,
          path,
          context === "node"
            ? `Node span 0x${type.toString(16)} declares ${String(length)} bytes past the packet boundary`
            : `Snapshot block 0x${type.toString(16)} declares ${String(length)} bytes past the stream end`,
        ),
      ]);
    }
    if (budget.spanRemaining <= 0) {
      return fail([
        diagnostic(
          CODE.tooManyNodes,
          path,
          `History node span stream exceeds ${String(FORMAT_LIMITS.maxBlocks)} blocks`,
        ),
      ]);
    }
    budget.spanRemaining -= 1;
    spans.push({
      type,
      payload: bytes.subarray(payloadStart, payloadEnd),
      order: spans.length,
      offset,
      context,
      parentOrder,
    });
    offset = payloadEnd;
  }
  return succeed(spans);
}

function metadataBlockIssue(type: number, path: string): Diagnostic | null {
  if (
    type === 0x07 ||
    type === 0x09 ||
    type === 0x0b ||
    type === NODE_MODIFIER ||
    type === NODE_COMPRESSED_METADATA
  ) {
    return diagnostic(
      CODE.unsupported,
      path,
      `Snapshot stream contains unsupported block type 0x${type.toString(16)}`,
    );
  }
  return null;
}

function parseLowercaseRanges(
  payload: Uint8Array,
  offset: number,
  seqLen: number,
  node: NativeNode,
): CodecResult<readonly NativeLowercaseRange[]> {
  const tailLength = payload.length - offset;
  if (tailLength % 8 !== 0) {
    return fail([
      diagnostic(
        CODE.malformed,
        node.path,
        `Node sequence span trailing lowercase range tail is ${String(tailLength)} bytes; expected whole 8-byte pairs`,
      ),
    ]);
  }
  const ranges: NativeLowercaseRange[] = [];
  for (let index = offset; index < payload.length; index += 8) {
    const start = readBigUint32(payload, index);
    const end = readBigUint32(payload, index + 4);
    if (start > end) {
      return fail([
        diagnostic(
          CODE.invalid,
          node.path,
          `Node sequence lowercase range [${String(start)}, ${String(end)}] is reversed`,
        ),
      ]);
    }
    if (end >= seqLen) {
      return fail([
        diagnostic(
          CODE.invalid,
          node.path,
          `Node sequence lowercase range [${String(start)}, ${String(end)}] is outside 0..${String(seqLen - 1)}`,
        ),
      ]);
    }
    ranges.push({ start, end });
  }
  return succeed(ranges);
}

function compactHeaderIssue(
  payload: Uint8Array,
  seqLen: number,
  lowercaseRangeCount: number,
  node: NativeNode,
): Diagnostic | null {
  if (
    readBigUint32(payload, 5) !== INNER_HEADER_SECTION_COUNT ||
    payload[13] !== INNER_HEADER_KIND
  ) {
    return diagnostic(
      CODE.unsupported,
      node.path,
      "Native history snapshot header version is unsupported",
    );
  }
  const declaredLowercaseCount = readBigUint32(payload, 9);
  if (declaredLowercaseCount !== 0 && declaredLowercaseCount !== lowercaseRangeCount) {
    return diagnostic(
      CODE.malformed,
      node.path,
      `Node sequence span declares ${String(declaredLowercaseCount)} lowercase ranges but carries ${String(lowercaseRangeCount)}`,
    );
  }
  if (readBigUint32(payload, 14) !== seqLen) {
    return diagnostic(
      CODE.invalid,
      node.path,
      "Native history snapshot header length disagrees with the node sequence length",
    );
  }
  return null;
}

function parseCompactSnapshotSpan(
  payload: Uint8Array,
  node: NativeNode,
): CodecResult<NativeCompactSnapshot> {
  if (payload.length < COMPACT_SNAPSHOT_HEADER_BYTES) {
    return fail([
      diagnostic(
        CODE.malformed,
        node.path,
        "Native history compact snapshot span is shorter than its 18-byte header",
      ),
    ]);
  }
  const seqLen = readBigUint32(payload, 0);
  if (seqLen > FORMAT_LIMITS.maxResidues) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        `${node.path}.sequence`,
        `Node declares ${String(seqLen)} residues; the limit is ${String(FORMAT_LIMITS.maxResidues)}`,
      ),
    ]);
  }
  if (seqLen !== node.seqLen) {
    return fail([
      diagnostic(
        CODE.invalid,
        node.path,
        `Node packet sequence length ${String(seqLen)} does not match tree seqLen ${String(node.seqLen)}`,
      ),
    ]);
  }
  const packedLen = Math.ceil(seqLen / 4);
  const expectedLength = COMPACT_SNAPSHOT_HEADER_BYTES + packedLen;
  if (payload.length < expectedLength) {
    return fail([
      diagnostic(
        CODE.malformed,
        node.path,
        `Node sequence span length ${String(payload.length)} does not match expected ${String(expectedLength)}`,
      ),
    ]);
  }
  const lowercaseRanges = parseLowercaseRanges(payload, expectedLength, seqLen, node);
  if (!lowercaseRanges.ok) return lowercaseRanges;
  const headerIssue = compactHeaderIssue(payload, seqLen, lowercaseRanges.value.length, node);
  if (headerIssue !== null) return fail([headerIssue]);
  return succeed({
    residues: decodePackedResidues(payload, COMPACT_SNAPSHOT_HEADER_BYTES, seqLen),
    lowercaseRanges: lowercaseRanges.value,
  });
}

function parseModifierSpan(
  payload: Uint8Array,
  node: NativeNode,
  budget: NativeReadBudget,
): CodecResult<NativeModifierEvidence> {
  const issues: Diagnostic[] = [];
  const modifierPath = `${node.path}.modifier`;
  const xmlBytes = decompressXzBytes(payload, modifierPath, issues, budget, MAX_SNAPSHOT_BYTES);
  if (xmlBytes === null) return fail(issues);
  const xml = decodeUtf8(xmlBytes, modifierPath, issues);
  if (xml === null) return fail(issues);
  const parsed = parseXml(xml, modifierPath);
  if (parsed.root === null) {
    const first = parsed.diagnostics[0];
    return fail([
      diagnostic(
        CODE.malformed,
        modifierPath,
        `History modifier XML could not be parsed: ${first?.message ?? "unknown XML error"}`,
      ),
    ]);
  }
  if (parsed.root.name !== "Manipulation") {
    return fail([
      diagnostic(
        CODE.unsupported,
        modifierPath,
        `History modifier root is <${parsed.root.name}>; Manipulation is required`,
      ),
    ]);
  }
  return succeed({ attributes: parsed.root.attributes, xml });
}

interface CollectedNodeMetadata {
  readonly spans: readonly NativeSpan[];
  readonly blocks: readonly NativeSnapshotBlock[];
  readonly opaqueSpans: readonly NativeSpan[];
}

interface MetadataAccumulator {
  readonly spans: NativeSpan[];
  readonly blocks: NativeSnapshotBlock[];
  readonly opaqueSpans: NativeSpan[];
}

function appendCompressedMetadata(
  span: NativeSpan,
  snapshotPath: string,
  budget: NativeReadBudget,
  accumulator: MetadataAccumulator,
): CodecResult<null> {
  const issues: Diagnostic[] = [];
  const bytes = decompressXzBytes(span.payload, snapshotPath, issues, budget, MAX_SNAPSHOT_BYTES);
  if (bytes === null) return fail(issues);
  const nested = parseSpanStream(
    bytes,
    0,
    bytes.length,
    snapshotPath,
    "compressed-metadata",
    span.order,
    budget,
  );
  if (!nested.ok) return nested;
  for (const child of nested.value) {
    accumulator.spans.push(child);
    if (child.type === NODE_OPAQUE_SPAN) {
      accumulator.opaqueSpans.push(child);
      continue;
    }
    const issue = metadataBlockIssue(child.type, snapshotPath);
    if (issue !== null) return fail([issue]);
    accumulator.blocks.push({ type: child.type, payload: child.payload });
  }
  return succeed(null);
}

function collectNodeMetadata(
  trailingSpans: readonly NativeSpan[],
  node: NativeNode,
  budget: NativeReadBudget,
): CodecResult<CollectedNodeMetadata> {
  const accumulator: MetadataAccumulator = { spans: [], blocks: [], opaqueSpans: [] };
  const snapshotPath = `${node.path}.snapshot`;
  for (const span of trailingSpans) {
    accumulator.spans.push(span);
    if (span.type === NODE_OPAQUE_SPAN) {
      accumulator.opaqueSpans.push(span);
      continue;
    }
    if (span.type === NODE_COMPRESSED_METADATA) {
      const appended = appendCompressedMetadata(span, snapshotPath, budget, accumulator);
      if (!appended.ok) return appended;
      continue;
    }
    const issue = metadataBlockIssue(span.type, node.path);
    if (issue !== null) return fail([issue]);
    accumulator.blocks.push({ type: span.type, payload: span.payload });
  }
  return succeed(accumulator);
}

function nodePacketId(packet: Uint8Array, node: NativeNode): CodecResult<number> {
  if (packet.length < 4) {
    return fail([
      diagnostic(
        CODE.malformed,
        node.path,
        "Native history node packet is shorter than its node ID",
      ),
    ]);
  }
  const nodeId = readBigUint32(packet, 0);
  if (nodeId !== node.id) {
    return fail([
      diagnostic(
        CODE.invalid,
        node.path,
        `Node packet ID ${String(nodeId)} does not match tree node ${String(node.id)}`,
      ),
    ]);
  }
  return succeed(nodeId);
}

interface LeadingNodeSpan {
  readonly compact: NativeCompactSnapshot | null;
  readonly modifier: NativeModifierEvidence | null;
}

function decodeLeadingNodeSpan(
  span: NativeSpan,
  node: NativeNode,
  budget: NativeReadBudget,
): CodecResult<LeadingNodeSpan> {
  if (span.type === NODE_COMPACT_SNAPSHOT) {
    const compact = parseCompactSnapshotSpan(span.payload, node);
    if (!compact.ok) return compact;
    return succeed({ compact: compact.value, modifier: null });
  }
  if (span.type === NODE_MODIFIER) {
    const modifier = parseModifierSpan(span.payload, node, budget);
    if (!modifier.ok) return modifier;
    return succeed({ compact: null, modifier: modifier.value });
  }
  return fail([
    diagnostic(
      CODE.unsupported,
      node.path,
      `Native history node leading record type ${String(span.type)} is unsupported`,
    ),
  ]);
}

function validateNestedDna(
  blocks: readonly NativeSnapshotBlock[],
  compact: NativeCompactSnapshot | null,
  node: NativeNode,
): CodecResult<NativeSnapshotBlock | null> {
  const dnaBlocks = blocks.filter((block) => block.type === NESTED_DNA_BLOCK);
  if (dnaBlocks.length === 0) return succeed(null);
  const path = `${node.path}.snapshot`;
  if (compact === null) {
    return fail([
      diagnostic(
        CODE.unsupported,
        path,
        "Nested 0x00 DNA packet requires a leading compact snapshot",
      ),
    ]);
  }
  if (dnaBlocks.length > 1) {
    return fail([
      diagnostic(
        CODE.invalid,
        path,
        `Nested snapshot metadata contains ${String(dnaBlocks.length)} 0x00 DNA packets; at most one is supported`,
      ),
    ]);
  }
  const block = dnaBlocks[0];
  if (block === undefined) return succeed(null);
  const payload = block.payload;
  if (payload.length < 1) {
    return fail([diagnostic(CODE.malformed, path, "Nested 0x00 DNA packet has no flags byte")]);
  }
  if (payload.length - 1 > FORMAT_LIMITS.maxResidues) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        path,
        `Nested 0x00 DNA packet declares ${String(payload.length - 1)} residues; the limit is ${String(FORMAT_LIMITS.maxResidues)}`,
      ),
    ]);
  }
  const residuesBytes = payload.subarray(1);
  if (residuesBytes.some((byte) => byte > 0x7f)) {
    return fail([
      diagnostic(
        CODE.malformed,
        path,
        "Nested 0x00 DNA packet contains a byte outside 7-bit ASCII",
      ),
    ]);
  }
  const residues = new TextDecoder("ascii").decode(residuesBytes).toUpperCase();
  if (residues !== compact.residues) {
    return fail([
      diagnostic(
        CODE.invalid,
        path,
        "Nested 0x00 DNA packet residues disagree with the compact snapshot sequence",
      ),
    ]);
  }
  return succeed(block);
}

function parseNativeNodeRecord(
  packet: Uint8Array,
  node: NativeNode,
  budget: NativeReadBudget,
): CodecResult<NativeNodeRecord> {
  const nodeId = nodePacketId(packet, node);
  if (!nodeId.ok) return nodeId;
  const topLevel = parseSpanStream(packet, 4, packet.length, node.path, "node", null, budget);
  if (!topLevel.ok) return topLevel;
  const leading = topLevel.value[0];
  if (leading === undefined) {
    return fail([
      diagnostic(CODE.malformed, node.path, "Native history node packet has no content span"),
    ]);
  }
  const decoded = decodeLeadingNodeSpan(leading, node, budget);
  if (!decoded.ok) return decoded;
  const collected = collectNodeMetadata(topLevel.value.slice(1), node, budget);
  if (!collected.ok) return collected;
  const nestedDna = validateNestedDna(collected.value.blocks, decoded.value.compact, node);
  if (!nestedDna.ok) return nestedDna;
  return succeed({
    nodeId: nodeId.value,
    leadingType: leading.type,
    spans: [leading, ...collected.value.spans],
    metadataBlocks: collected.value.blocks,
    opaqueSpans: collected.value.opaqueSpans,
    modifier: decoded.value.modifier,
    compact: decoded.value.compact,
    nestedDna: nestedDna.value,
  });
}

function snapshotWarnings(
  node: NativeNode,
  document: MoleculeDocument,
  parserDiagnostics: readonly Diagnostic[],
): Diagnostic[] {
  const warnings: Diagnostic[] = [
    ...rebaseDiagnostics(
      parserDiagnostics.filter((entry) => entry.severity === "warning"),
      `${node.path}.snapshot`,
    ),
  ];
  if (node.name === null) {
    warnings.push(
      warning(
        "codec.history.native-node-name-defaulted",
        `${node.path}.name`,
        "History node has no name; a descriptive fallback is used for display only",
      ),
    );
  }
  if (node.circular !== null && document.topology !== (node.circular ? "circular" : "linear")) {
    warnings.push(
      warning(
        "codec.history.native-snapshot-mismatch",
        `${node.path}.circular`,
        "History tree topology differs from the node snapshot flags; the snapshot flags are used",
      ),
    );
  }
  if (node.strandedness !== null && document.strandedness !== node.strandedness) {
    warnings.push(
      warning(
        "codec.history.native-snapshot-mismatch",
        `${node.path}.strandedness`,
        "History tree strandedness differs from the node snapshot flags; the snapshot flags are used",
      ),
    );
  }
  return warnings;
}

function fallbackSnapshotFlags(node: NativeNode, base: MoleculeDocument): number {
  const circular = node.circular ?? base.topology === "circular";
  const strandedness = node.strandedness ?? base.strandedness;
  let flags = 0;
  if (circular) flags |= 0x01;
  if (strandedness === "double") flags |= 0x02;
  if (base.methylation.dam) flags |= 0x04;
  if (base.methylation.dcm) flags |= 0x08;
  if (base.methylation.ecoki) flags |= 0x10;
  return flags;
}

function snapshotProvenance(
  header: HeaderFields,
  methylation: SnapshotMethylationProvenance,
): JsonObject {
  return {
    cookie: {
      fileType: header.fileType.provenance,
      exportVersion: header.exportVersion.provenance,
      importVersion: header.importVersion.provenance,
    },
    methylation,
  };
}

function withSnapshotProvenance(
  document: MoleculeDocument,
  provenance: JsonObject,
): MoleculeDocument {
  const snapgene = asRecord(document.metadata["snapgene"]);
  const existing: JsonObject = snapgene === null ? {} : (snapgene as JsonObject);
  return {
    ...document,
    metadata: {
      ...document.metadata,
      snapgene: {
        ...existing,
        snapshotProvenance: provenance,
      },
    },
  };
}

function buildSnapshotDocument(
  blocks: readonly NativeSnapshotBlock[],
  residues: string,
  nestedDna: NativeSnapshotBlock | null,
  node: NativeNode,
  revision: number,
  base: MoleculeDocument,
): CodecResult<MoleculeDocument> {
  const name = node.name ?? "SnapGene history node";
  const header = snapgeneHeaderFields(base);
  const methylation: SnapshotMethylationProvenance =
    nestedDna === null ? "inherited-current-document" : "nested-historical";
  const dnaPacket =
    nestedDna === null
      ? dnaBytes(fallbackSnapshotFlags(node, base), residues)
      : tlvBytes(NESTED_DNA_BLOCK, nestedDna.payload);
  const synthetic = concatBytes([
    cookieBytes(header),
    dnaPacket,
    ...blocks
      .filter((block) => block.type !== NESTED_DNA_BLOCK)
      .map((block) => tlvBytes(block.type, block.payload)),
  ]);
  const parsed = parseSnapGeneDna(synthetic, {
    documentId: base.documentId,
    revision,
    name,
  });
  if (!parsed.ok) {
    const first =
      parsed.diagnostics.find((entry) => entry.severity === "error") ?? parsed.diagnostics[0];
    return fail([
      diagnostic(
        CODE.invalid,
        `${node.path}.snapshot`,
        `History node snapshot could not be validated: ${first?.message ?? "document parse failed"}`,
      ),
    ]);
  }
  const recovered = withSnapshotProvenance(parsed.value, snapshotProvenance(header, methylation));
  return succeed(recovered, snapshotWarnings(node, recovered, parsed.diagnostics));
}

function missingSnapshotState(
  node: NativeNode,
  documentId: string,
  revision: number,
  diagnostics: Diagnostic[],
): CodecResult<HistoryState> {
  const reason = `No 0x0B snapshot packet was retained for history node ${String(node.id)}`;
  if (node.inputs.length === 0) {
    return fail([diagnostic(CODE.snapshotUnavailable, node.path, reason)]);
  }
  diagnostics.push(
    warning(CODE.snapshotUnavailable, node.path, `${reason}; state recorded as unavailable`),
  );
  return succeed(unavailableState(documentId, revision, node.id, reason));
}

/**
 * Missing or corrupt intermediate snapshots degrade to unavailable states, but
 * unsupported variants and over-limit packets must fail the whole History
 * decode so a partial graph cannot hide an unsupported encoding.
 */
function isDegradableSnapshotFailure(snapshotDiagnostics: readonly Diagnostic[]): boolean {
  return (
    snapshotDiagnostics.length > 0 &&
    snapshotDiagnostics.every(
      (entry) => entry.code === CODE.malformed || entry.code === CODE.invalid,
    )
  );
}

function degradableSnapshotState(
  node: NativeNode,
  snapshotDiagnostics: readonly Diagnostic[],
  documentId: string,
  revision: number,
  diagnostics: Diagnostic[],
): CodecResult<HistoryState> {
  if (!isDegradableSnapshotFailure(snapshotDiagnostics)) return fail(snapshotDiagnostics);
  const first = snapshotDiagnostics[0];
  const reason = `History node ${String(node.id)} snapshot could not be decoded: ${first?.message ?? "unknown failure"}`;
  diagnostics.push(
    warning(CODE.snapshotUnavailable, node.path, `${reason}; state recorded as unavailable`),
  );
  return succeed(unavailableState(documentId, revision, node.id, reason));
}

function corruptSnapshotState(
  node: NativeNode,
  snapshotDiagnostics: readonly Diagnostic[],
  documentId: string,
  revision: number,
  diagnostics: Diagnostic[],
): CodecResult<HistoryState> {
  if (node.inputs.length === 0) return fail(snapshotDiagnostics);
  return degradableSnapshotState(node, snapshotDiagnostics, documentId, revision, diagnostics);
}

function modifierOnlyState(
  node: NativeNode,
  documentId: string,
  revision: number,
  diagnostics: Diagnostic[],
): CodecResult<HistoryState> {
  const reason = `History node ${String(node.id)} record leading type 29 is a validated modifier without a complete document snapshot`;
  diagnostics.push(
    warning(CODE.snapshotUnavailable, node.path, `${reason}; state recorded as unavailable`),
  );
  return succeed(unavailableState(documentId, revision, node.id, reason));
}

function stateForNode(
  node: NativeNode,
  tree: NativeTree,
  packetMap: ReadonlyMap<number, Uint8Array>,
  base: MoleculeDocument,
  revision: number,
  budget: NativeReadBudget,
  diagnostics: Diagnostic[],
  records: Map<number, NativeNodeRecord>,
): CodecResult<HistoryState> {
  if (node.id === tree.rootId) {
    return succeed(availableState(base.documentId, revision, node.id, base));
  }
  const packet = packetMap.get(node.id);
  if (packet === undefined) {
    return missingSnapshotState(node, base.documentId, revision, diagnostics);
  }
  const parsed = parseNativeNodeRecord(packet, node, budget);
  if (!parsed.ok) {
    return corruptSnapshotState(node, parsed.diagnostics, base.documentId, revision, diagnostics);
  }
  const record = parsed.value;
  records.set(node.id, record);
  if (record.compact !== null && record.compact.lowercaseRanges.length > 0) {
    diagnostics.push(
      warning(
        "codec.history.native-lowercase-ranges",
        `${node.path}.lowercaseRanges`,
        `Node snapshot declares ${String(record.compact.lowercaseRanges.length)} lowercase range pair(s); ranges are retained in snapgene metadata and Core residues remain uppercase`,
      ),
    );
  }
  if (record.leadingType === NODE_MODIFIER) {
    return modifierOnlyState(node, base.documentId, revision, diagnostics);
  }
  if (record.compact === null) {
    return corruptSnapshotState(
      node,
      [diagnostic(CODE.invalid, node.path, "History node record has no compact snapshot")],
      base.documentId,
      revision,
      diagnostics,
    );
  }
  const snapshot = buildSnapshotDocument(
    record.metadataBlocks,
    record.compact.residues,
    record.nestedDna,
    node,
    revision,
    base,
  );
  if (!snapshot.ok) {
    // A non-current no-input source/leaf node with a bounded valid record and
    // tree keeps its verified event when only the inner snapshot contents fail
    // validation, recording the state as unavailable instead of dropping the
    // tree. Record/tree framing, unsupported, XZ/XML and limit failures are
    // refused earlier, and the current node returns before this branch.
    return degradableSnapshotState(
      node,
      snapshot.diagnostics,
      base.documentId,
      revision,
      diagnostics,
    );
  }
  diagnostics.push(...snapshot.diagnostics);
  return succeed(availableState(base.documentId, revision, node.id, snapshot.value));
}

function buildGraphStates(
  tree: NativeTree,
  packetMap: ReadonlyMap<number, Uint8Array>,
  base: MoleculeDocument,
  revisions: ReadonlyMap<number, number>,
  budget: NativeReadBudget,
  diagnostics: Diagnostic[],
  records: Map<number, NativeNodeRecord>,
  unavailableReasons: Map<number, string | null>,
): CodecResult<readonly HistoryState[]> {
  const states: HistoryState[] = [];
  for (const id of tree.order) {
    const node = tree.nodes.get(id);
    if (node === undefined) continue;
    const revision = revisions.get(id) ?? base.revision;
    const state = stateForNode(node, tree, packetMap, base, revision, budget, diagnostics, records);
    if (!state.ok) return state;
    if (state.value.kind === "snapshot" && state.value.availability === "unavailable") {
      unavailableReasons.set(id, state.value.reason);
    }
    states.push(state.value);
  }
  return succeed(states);
}

function uniqueNumbers(values: readonly number[]): readonly number[] {
  const seen = new Set<number>();
  const unique: number[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    unique.push(value);
  }
  return unique;
}

function childrenByNode(tree: NativeTree): ReadonlyMap<number, readonly number[]> {
  const children = new Map<number, number[]>();
  for (const id of tree.order) {
    const node = tree.nodes.get(id);
    if (node === undefined) continue;
    for (const inputId of uniqueNumbers(node.inputs)) {
      const list = children.get(inputId) ?? [];
      list.push(node.id);
      children.set(inputId, list);
    }
  }
  return children;
}

function operationLabel(node: NativeNode): string {
  if (node.operation !== null && node.operation !== "invalid") return node.operation;
  if (node.name !== null) return node.name;
  return "SnapGene history node";
}

function operationExecution(
  node: NativeNode,
  record: NativeNodeRecord | undefined,
  stateUnavailable: boolean,
  unavailableReason: string | null | undefined,
): HistoryEvent["operation"]["execution"] {
  if (node.inputs.length === 0 && record?.leadingType !== NODE_MODIFIER && !stateUnavailable) {
    return { kind: "root" };
  }
  if (node.inputs.length === 0 && stateUnavailable) {
    return {
      kind: "unavailable",
      reason: unavailableReason ?? `History node ${String(node.id)} contents are unavailable`,
    };
  }
  const recorded = node.operation ?? "unrecorded";
  return {
    kind: "unavailable",
    reason: `Recorded SnapGene operation ${JSON.stringify(recorded)} is preserved as non-executable metadata`,
  };
}

function historyHeaderEvidence(base: MoleculeDocument): HistoryHeaderEvidence {
  const fields = snapgeneHeaderFields(base);
  return {
    fields,
    hasSyntheticFields:
      fields.fileType.provenance === "synthetic-default" ||
      fields.exportVersion.provenance === "synthetic-default" ||
      fields.importVersion.provenance === "synthetic-default",
  };
}

function spanSummary(span: NativeSpan): JsonObject {
  return {
    order: span.order,
    offset: span.offset,
    context: span.context,
    parentOrder: span.parentOrder,
    type: span.type,
    length: span.payload.length,
  };
}

function eventParameters(
  node: NativeNode,
  record: NativeNodeRecord | undefined,
  header: HistoryHeaderEvidence,
): JsonObject {
  const recordEvidence: JsonObject =
    record === undefined
      ? {}
      : {
          spans: record.spans.map(spanSummary),
          ...(record.compact === null
            ? {}
            : {
                lowercaseRanges: record.compact.lowercaseRanges.map((range) => ({
                  start: range.start,
                  end: range.end,
                })),
              }),
          ...(record.modifier === null
            ? {}
            : {
                modifier: {
                  attributes: attributesJson(record.modifier.attributes),
                  xml: record.modifier.xml,
                },
              }),
        };
  const headerProvenance: JsonObject = {
    fileType: header.fields.fileType.provenance,
    exportVersion: header.fields.exportVersion.provenance,
    importVersion: header.fields.importVersion.provenance,
  };
  const snapgene: JsonObject = {
    format: NATIVE_FORMAT,
    nodeId: node.id,
    header: {
      fileType: header.fields.fileType.value,
      exportVersion: header.fields.exportVersion.value,
      importVersion: header.fields.importVersion.value,
    },
    ...(header.hasSyntheticFields ? { headerProvenance } : {}),
    attributes: attributesJson(node.attributes),
    inputSummaries: [...node.inputSummaries],
    parameters: [...node.parameters],
    oligos: [...node.oligos],
    ...(node.operation === null ? {} : { operation: node.operation }),
    ...recordEvidence,
  };
  return { snapgene };
}

function preservedTreeElementBlock(
  node: NativeNode,
  element: NativePreservedTreeElement,
  diagnostics: Diagnostic[],
): HistoryEvent["legacyBlocks"][number] {
  const entry =
    element.kind === "section"
      ? warning(
          "codec.history.native-tree-section-preserved",
          `${node.path}.children[${String(element.order)}]`,
          `History tree section <${element.name}> is not represented in the History v2 graph and is preserved verbatim as an opaque legacy block without interpreting its contents`,
        )
      : warning(
          "codec.history.native-unknown-tree-element",
          `${node.path}.children[${String(element.order)}]`,
          `Unknown history tree element <${element.name}> is preserved verbatim`,
        );
  diagnostics.push(entry);
  if (element.kind === "section") {
    return {
      blockType: "snapgene-native-history-tree-section",
      payload: {
        nodeId: node.id,
        order: element.order,
        section: element.section,
        element: element.name,
        name: element.name,
        attributes: attributesJson(element.attributes),
        xml: element.xml,
      },
      diagnostic: entry,
    };
  }
  return {
    blockType: "snapgene-native-history-tree-element",
    payload: {
      nodeId: node.id,
      order: element.order,
      name: element.name,
      xml: element.xml,
    },
    diagnostic: entry,
  };
}

function eventLegacyBlocks(
  node: NativeNode,
  record: NativeNodeRecord | undefined,
  diagnostics: Diagnostic[],
): readonly HistoryEvent["legacyBlocks"][number][] {
  const blocks: HistoryEvent["legacyBlocks"][number][] = node.preservedTreeElements.map((element) =>
    preservedTreeElementBlock(node, element, diagnostics),
  );
  if (record !== undefined) {
    for (const span of record.opaqueSpans) {
      const entry = warning(
        "codec.history.native-opaque-span",
        `${node.path}.spans`,
        `Opaque history node span type ${String(span.type)} at order ${String(span.order)} in ${span.context} context is preserved verbatim and is not inferred safe to regenerate`,
      );
      diagnostics.push(entry);
      blocks.push({
        blockType: "snapgene-native-history-node-span",
        payload: {
          nodeId: node.id,
          type: span.type,
          order: span.order,
          offset: span.offset,
          context: span.context,
          parentOrder: span.parentOrder,
          length: span.payload.length,
          payloadBase64: bytesToBase64(span.payload),
        },
        diagnostic: entry,
      });
    }
  }
  return blocks;
}

function eventInputs(
  node: NativeNode,
  revisions: ReadonlyMap<number, number>,
  diagnostics: Diagnostic[],
): readonly HistoryEvent["inputs"][number][] {
  const paired = node.inputs.length === node.inputSummaries.length;
  if (!paired && node.inputSummaries.length > 0) {
    diagnostics.push(
      warning(
        "codec.history.native-input-summary-mismatch",
        node.path,
        `History node has ${String(node.inputs.length)} input nodes and ${String(node.inputSummaries.length)} InputSummary elements; summaries are preserved as operation parameters and contributions are unrecorded`,
      ),
    );
  }
  return node.inputs.map((childId, index) => {
    const summary = paired ? node.inputSummaries[index] : undefined;
    return {
      occurrenceId: occurrenceIdFor(node.id, index, childId),
      stateId: stateIdFor(childId),
      sourceId: sourceIdFor(childId),
      revision: revisions.get(childId) ?? 0,
      role: null,
      contribution: summary === undefined ? null : { kind: "unknown" as const, raw: summary },
    };
  });
}

function eventParents(node: NativeNode): readonly string[] {
  return uniqueNumbers(node.inputs).map((childId) => eventIdFor(childId));
}

function buildGraphEvents(
  tree: NativeTree,
  revisions: ReadonlyMap<number, number>,
  diagnostics: Diagnostic[],
  records: ReadonlyMap<number, NativeNodeRecord>,
  header: HistoryHeaderEvidence,
  unavailableReasons: ReadonlyMap<number, string | null>,
): readonly HistoryEvent[] {
  const children = childrenByNode(tree);
  const events: HistoryEvent[] = [];
  for (const id of tree.order) {
    const node = tree.nodes.get(id);
    if (node === undefined) continue;
    const record = records.get(id);
    events.push({
      id: eventIdFor(id),
      branchId: BRANCH_ID,
      parents: eventParents(node),
      children: (children.get(id) ?? []).map((childId) => eventIdFor(childId)),
      operation: {
        operationId: operationIdFor(id),
        label: operationLabel(node),
        parameters: eventParameters(node, record, header),
        execution: operationExecution(
          node,
          record,
          unavailableReasons.has(id),
          unavailableReasons.get(id),
        ),
      },
      author: null,
      timestamp: null,
      revision: revisions.get(id) ?? 0,
      inputs: eventInputs(node, revisions, diagnostics),
      outputStateIds: [stateIdFor(id)],
      legacyBlocks: eventLegacyBlocks(node, record, diagnostics),
    });
  }
  return events;
}

interface PreparedNativeHistory {
  readonly tree: NativeTree;
  readonly packetMap: ReadonlyMap<number, Uint8Array>;
  readonly revisions: ReadonlyMap<number, number>;
}

function prepareNativeHistory(
  document: MoleculeDocument,
  treePacket: Uint8Array,
  nodePackets: readonly Uint8Array[],
  diagnostics: Diagnostic[],
  budget: NativeReadBudget,
  requireMatchingDocument: boolean,
): CodecResult<PreparedNativeHistory> {
  const treeResult = parseTreePacket(treePacket, budget, diagnostics);
  if (!treeResult.ok) return fail(treeResult.diagnostics);
  const tree = treeResult.value;
  const mapResult = mapNodePackets(nodePackets, tree, diagnostics);
  if (!mapResult.ok) return fail(mapResult.diagnostics);
  const rootNode = tree.nodes.get(tree.rootId);
  if (rootNode === undefined) {
    return fail([diagnostic(CODE.invalid, "$.history.tree", "History tree root node is missing")]);
  }
  if (requireMatchingDocument) {
    const rootIssue = validateRootNode(rootNode, document);
    if (rootIssue !== null) return fail([rootIssue]);
  }
  if (mapResult.value.has(tree.rootId)) {
    diagnostics.push(
      warning(
        "codec.history.native-current-packet-ignored",
        "$.metadata.snapgene.blockOrder",
        "The current root node also has a 0x0B packet; the active document remains the current snapshot and the packet stays in raw metadata",
      ),
    );
  }
  const heights = computeNodeHeights(tree);
  if (!heights.ok) return fail(heights.diagnostics);
  const revisions = nodeRevisions(tree, heights.value, document.revision);
  if (tree.nodes.size > 1) {
    diagnostics.push(
      warning(
        "codec.history.native-revision-derived",
        "$.history.tree",
        "Native history records no document revision; ancestor state revisions were derived from tree depth",
      ),
    );
  }
  return succeed({ tree, packetMap: mapResult.value, revisions });
}

function buildHistoryGraph(
  document: MoleculeDocument,
  prepared: PreparedNativeHistory,
  options: { readonly branchName?: string },
  diagnostics: Diagnostic[],
  budget: NativeReadBudget,
): CodecResult<HistoryGraph> {
  const { tree, packetMap, revisions } = prepared;
  const records = new Map<number, NativeNodeRecord>();
  const unavailableReasons = new Map<number, string | null>();
  const states = buildGraphStates(
    tree,
    packetMap,
    document,
    revisions,
    budget,
    diagnostics,
    records,
    unavailableReasons,
  );
  if (!states.ok) return states;
  const events = buildGraphEvents(
    tree,
    revisions,
    diagnostics,
    records,
    historyHeaderEvidence(document),
    unavailableReasons,
  );
  const graph: HistoryGraph = {
    schemaVersion: 2,
    documentId: document.documentId,
    states: states.value,
    events,
    branches: [
      {
        id: BRANCH_ID,
        name: options.branchName ?? "SnapGene history",
        headEventId: eventIdFor(tree.rootId),
        createdAt: null,
      },
    ],
    currentBranchId: BRANCH_ID,
    currentEventId: eventIdFor(tree.rootId),
    currentStateId: stateIdFor(tree.rootId),
  };
  const validated = parseHistoryGraph(graph);
  if (!validated.ok) {
    return fail([
      diagnostic(CODE.invalid, "$.history", "Decoded native history failed History v2 validation"),
      ...rebaseDiagnostics(validated.diagnostics, "$.history"),
    ]);
  }
  return succeed(validated.value);
}

/**
 * Decode native SnapGene History retained by the `.dna` reader into a
 * validated Core History v2 graph. Returns `null` when no History packets are
 * retained. Options only name the single decoded branch; identity is never
 * inferred from names or residues.
 */
export function decodeSnapgeneNativeDocumentHistory(
  document: MoleculeDocument,
  options: {
    readonly branchName?: string;
    /**
     * Internal provenance comparison only: decode the retained tree even when
     * its root attributes no longer match an edited active document. The
     * returned graph is compared by identity, not used to assert a snapshot
     * matches the current molecule.
     */
    readonly skipRootDocumentValidation?: boolean;
  } = {},
): CodecResult<HistoryGraph | null> {
  const retained = readRetainedHistoryPackets(document);
  if (!retained.ok) return retained;
  const { trees, nodes: nodePackets } = retained.value;
  if (trees.length === 0 && nodePackets.length === 0) {
    return succeed(null);
  }
  if (trees.length === 0) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.metadata.snapgene.blockOrder",
        "0x0B history packets are present without a 0x07 history tree; the single-packet OpenGene XZ/XML dialect is not native SnapGene History",
      ),
    ]);
  }
  if (trees.length > 1) {
    return fail([
      diagnostic(
        CODE.unsupported,
        "$.metadata.snapgene.blockOrder",
        `Document retains ${String(trees.length)} 0x07 history tree packets; only one native tree is supported`,
      ),
    ]);
  }
  const treePacket = trees[0];
  if (treePacket === undefined) return succeed(null);
  const diagnostics: Diagnostic[] = [];
  const budget: NativeReadBudget = {
    inflatedRemaining: MAX_INFLATED_BYTES,
    spanRemaining: FORMAT_LIMITS.maxBlocks,
  };
  const prepared = prepareNativeHistory(
    document,
    treePacket,
    nodePackets,
    diagnostics,
    budget,
    options.skipRootDocumentValidation !== true,
  );
  if (!prepared.ok) return fail([...diagnostics, ...prepared.diagnostics]);
  const built = buildHistoryGraph(document, prepared.value, options, diagnostics, budget);
  if (!built.ok) return fail([...diagnostics, ...built.diagnostics]);
  return succeed(built.value, diagnostics);
}
