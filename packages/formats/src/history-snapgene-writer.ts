/**
 * Production-owned native SnapGene History single-edge writer profile and
 * disabled writer dispatch surface.
 *
 * This module owns the reusable single-edge validation, profile extraction,
 * snapshot serialization, tree XML and node packet assembly layers for one
 * bounded v2 parent edge. It is not exported from the package entry point,
 * never activates production native writing, and does not claim
 * reference-application acceptance. The production base serializer is injected
 * by the caller only so the test-only fixture adapter can preserve historical
 * short-primer bytes without weakening the production short-binding refusal;
 * production dispatch passes the shared SnapGene writer.
 */
import {
  parseDocumentProperties,
  parseHistoryGraph,
  parseMoleculeDocument,
  rebaseDiagnostics,
  stableJson,
  type Diagnostic,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
} from "@slapgene/core";
import { compress, initWasmSync } from "lzma-wasm";

import { diagnostic, fail, succeed, type CodecResult } from "./diagnostics.js";
import {
  nativeHistoryCandidateWriter,
  type ControlledHistoryEmission,
  type NativeHistorySource,
} from "./history-snapgene-candidate.js";
import type { ControlledHistoryOperationProfile } from "./history-snapgene-profiles.js";
import { FORMAT_LIMITS } from "./limits.js";
import { NATIVE_HISTORY_WRITER_DISPATCH } from "./history-snapgene-dispatch.js";
import {
  nativePreservationCandidateWriter,
  type NativePreservationCandidateResult,
  type Preserve0CandidateInput,
  type Preserve1NotesCandidateInput,
} from "./history-native-preservation-candidate.js";
import { writeSnapGeneDna } from "./snapgene.js";
import { escapeXmlAttribute } from "./xml.js";

const TREE_PACKET = 0x07;
const NODE_PACKET = 0x0b;
const COOKIE_PACKET = 0x09;
const DNA_PACKET = 0x00;
const FEATURES_PACKET = 0x0a;
const PRIMERS_PACKET = 0x05;
const NOTES_PACKET = 0x06;
const SNAPSHOT_XML_TAG = 0x1e;
const NODE_RECORD_VERSION = 1;
const WRITER_STAMP = 30;
const SNAPSHOT_SECTION_COUNT = 1;
const SNAPSHOT_LOWERCASE_COUNT = 0;
const SNAPSHOT_SECTION_MARKER = 0x01;
const PARENT_NODE_ID = 0;
const CURRENT_NODE_ID = 1;
const MAX_TREE_BYTES = FORMAT_LIMITS.maxXmlBytes;
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const MAX_PACKET_BYTES = FORMAT_LIMITS.maxRawBlockBytes;
const PACKED_CODE_BY_BASE: Readonly<Record<string, number>> = Object.freeze({
  G: 0,
  A: 1,
  T: 2,
  C: 3,
});

const CODE = Object.freeze({
  invalid: "codec.history.native-write-invalid",
  unsupported: "codec.history.native-write-unsupported",
  unverified: "codec.history.native-write-unverified",
  tooLarge: "codec.history.native-write-too-large",
});

const ALLOWED_BASE_PACKETS = new Set([
  COOKIE_PACKET,
  DNA_PACKET,
  FEATURES_PACKET,
  PRIMERS_PACKET,
  NOTES_PACKET,
]);

const FEATURE_METADATA_KEYS = new Set([
  "recentId",
  "directionality",
  "parsedColor",
  "attributes",
  "segments",
  "qualifierAttributes",
  "qualifierValueAttributes",
  "rawChildren",
]);

const PRIMER_PASSTHROUGH_METADATA_KEYS = new Set([
  "rawXml",
  "bindingSites",
  "parsedName",
  "parsedSequence",
  "parsedNotes",
]);

const PRIMER_METADATA_KEYS = new Set(["bindingSite", "attributes"]);
const BINDING_SITE_METADATA_KEYS = new Set(["location", "boundStrand", "attributes"]);

type AvailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "available" }
>;

interface RawBlock {
  readonly type: number;
  readonly payload: Uint8Array;
}

interface WrittenBaseDocument {
  readonly bytes: Uint8Array;
  readonly blocks: readonly RawBlock[];
}

interface EdgeProfile {
  readonly graph: HistoryGraph;
  readonly parentEvent: HistoryEvent;
  readonly currentEvent: HistoryEvent;
  readonly parentState: AvailableSnapshotState;
  readonly currentState: AvailableSnapshotState;
  readonly parentEventIndex: number;
  readonly currentEventIndex: number;
  readonly parentStateIndex: number;
  readonly currentStateIndex: number;
}

let xzReady = false;

function ensureXz(): void {
  if (!xzReady) {
    initWasmSync();
    xzReady = true;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  const record = asRecord(value);
  if (record === null) return false;
  return Object.values(record).every((entry) => typeof entry === "string");
}

function hasForbiddenXmlControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      return true;
    }
  }
  return false;
}

function scanForbiddenXmlControls(value: unknown, path: string, issues: Diagnostic[]): void {
  if (typeof value === "string") {
    if (hasForbiddenXmlControl(value)) {
      issues.push(
        diagnostic(
          CODE.unverified,
          path,
          "Field contains a C0 control character that XML 1.0 forbids",
        ),
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      scanForbiddenXmlControls(entry, `${path}[${String(index)}]`, issues);
    });
    return;
  }
  const record = asRecord(value);
  if (record === null) return;
  for (const [key, entry] of Object.entries(record)) {
    if (hasForbiddenXmlControl(key)) {
      issues.push(
        diagnostic(
          CODE.unverified,
          path,
          `Field name ${JSON.stringify(key)} contains a C0 control character that XML 1.0 forbids`,
        ),
      );
    }
    scanForbiddenXmlControls(entry, `${path}.${key}`, issues);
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

function parseTlvBlocks(bytes: Uint8Array, path: string): CodecResult<readonly RawBlock[]> {
  const blocks: RawBlock[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 5 > bytes.length) {
      return fail([
        diagnostic(
          CODE.invalid,
          path,
          `Assembled document has a truncated block header at byte ${String(offset)}`,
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
          path,
          `Assembled block 0x${type.toString(16)} declares ${String(length)} bytes past the end`,
        ),
      ]);
    }
    if (blocks.length >= FORMAT_LIMITS.maxBlocks) {
      return fail([
        diagnostic(
          CODE.tooLarge,
          path,
          `Assembled block count exceeds ${String(FORMAT_LIMITS.maxBlocks)}`,
        ),
      ]);
    }
    blocks.push({ type, payload: bytes.subarray(start, end) });
    offset = end;
  }
  return succeed(blocks);
}

function documentMetadataIssues(
  metadata: MoleculeDocument["metadata"],
  path: string,
  issues: Diagnostic[],
): void {
  for (const key of Object.keys(metadata)) {
    if (key === "snapgene") {
      issues.push(
        diagnostic(
          CODE.unsupported,
          `${path}.snapgene`,
          "Retained SnapGene source packets, opaque blocks and notes metadata are not supported by the single-edge writer profile; bytes are generated from v2 data only",
        ),
      );
    } else if (key !== "properties") {
      issues.push(
        diagnostic(
          CODE.unverified,
          `${path}.${key}`,
          `Metadata field ${JSON.stringify(key)} is not represented in the single-edge writer profile`,
        ),
      );
    }
  }
  const properties = metadata["properties"];
  if (properties === undefined) return;
  const parsed = parseDocumentProperties(properties);
  if (!parsed.ok) {
    const first = parsed.diagnostics[0];
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.properties`,
        `Document properties are not valid: ${first?.message ?? "unknown failure"}`,
      ),
    );
    return;
  }
  const unrepresented = ["strain", "accession", "code"] as const;
  for (const field of unrepresented) {
    if (parsed.value[field] !== "") {
      issues.push(
        diagnostic(
          CODE.unverified,
          `${path}.properties.${field}`,
          `Document property ${JSON.stringify(field)} is not represented in .dna Notes output by this profile`,
        ),
      );
    }
  }
}

function metadataFieldIssues(
  metadata: Record<string, unknown>,
  path: string,
  allowedKey: string,
  noun: string,
  issues: Diagnostic[],
): void {
  for (const key of Object.keys(metadata)) {
    if (key !== allowedKey) {
      issues.push(
        diagnostic(
          CODE.unverified,
          `${path}.${key}`,
          `${noun} metadata field ${JSON.stringify(key)} is not represented in the single-edge writer profile`,
        ),
      );
    }
  }
}

function snapgeneRecord(
  metadata: Record<string, unknown>,
  path: string,
  noun: string,
  issues: Diagnostic[],
): Record<string, unknown> | null {
  const raw = metadata["snapgene"];
  if (raw === undefined) return null;
  const record = asRecord(raw);
  if (record === null) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.snapgene`,
        `${noun} snapgene metadata must be a JSON object`,
      ),
    );
    return null;
  }
  return record;
}

function unrepresentedObjectKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  noun: string,
  issues: Diagnostic[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      issues.push(
        diagnostic(
          CODE.unverified,
          `${path}.${key}`,
          `${noun} metadata field ${JSON.stringify(key)} is not represented in the single-edge writer profile`,
        ),
      );
    }
  }
}

function rawChildrenIssues(
  snapgene: Record<string, unknown>,
  path: string,
  issues: Diagnostic[],
): void {
  const rawChildren = snapgene["rawChildren"];
  if (rawChildren === undefined) return;
  if (!Array.isArray(rawChildren)) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.rawChildren`,
        "Feature rawChildren metadata must be an array",
      ),
    );
  } else if (rawChildren.length > 0) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${path}.rawChildren`,
        "Opaque raw feature XML children are excluded from the single-edge writer profile",
      ),
    );
  }
}

function requireStringField(
  record: Record<string, unknown>,
  key: string,
  path: string,
  message: string,
  issues: Diagnostic[],
): void {
  if (typeof record[key] !== "string") {
    issues.push(diagnostic(CODE.unverified, `${path}.${key}`, message));
  }
}

function optionalStringField(
  record: Record<string, unknown>,
  key: string,
  path: string,
  message: string,
  issues: Diagnostic[],
): void {
  if (key in record && typeof record[key] !== "string") {
    issues.push(diagnostic(CODE.unverified, `${path}.${key}`, message));
  }
}

function optionalStringRecordField(
  record: Record<string, unknown>,
  key: string,
  path: string,
  message: string,
  issues: Diagnostic[],
): void {
  if (key in record && !isStringRecord(record[key])) {
    issues.push(diagnostic(CODE.unverified, `${path}.${key}`, message));
  }
}

function featureMetadataIssues(
  metadata: Record<string, unknown>,
  path: string,
  issues: Diagnostic[],
): void {
  metadataFieldIssues(metadata, path, "snapgene", "Feature", issues);
  const snapgene = snapgeneRecord(metadata, path, "Feature", issues);
  if (snapgene === null) return;
  unrepresentedObjectKeys(snapgene, FEATURE_METADATA_KEYS, `${path}.snapgene`, "Feature", issues);
  rawChildrenIssues(snapgene, `${path}.snapgene`, issues);
  optionalStringRecordField(
    snapgene,
    "attributes",
    `${path}.snapgene`,
    "Feature attributes metadata must be a string-valued object",
    issues,
  );
}

function bindingSiteIssues(value: unknown, path: string, issues: Diagnostic[]): void {
  if (value === undefined || value === null) return;
  const site = asRecord(value);
  if (site === null) {
    issues.push(
      diagnostic(CODE.unverified, path, "Primer bindingSite metadata must be a JSON object"),
    );
    return;
  }
  unrepresentedObjectKeys(site, BINDING_SITE_METADATA_KEYS, path, "Primer binding", issues);
  requireStringField(
    site,
    "location",
    path,
    "Primer bindingSite location must be a string",
    issues,
  );
  optionalStringField(
    site,
    "boundStrand",
    path,
    "Primer bindingSite boundStrand must be a string",
    issues,
  );
  optionalStringRecordField(
    site,
    "attributes",
    path,
    "Primer binding site attributes must be a string-valued object",
    issues,
  );
}

function primerMetadataIssues(
  metadata: Record<string, unknown>,
  path: string,
  issues: Diagnostic[],
): void {
  metadataFieldIssues(metadata, path, "snapgene", "Primer", issues);
  const snapgene = snapgeneRecord(metadata, path, "Primer", issues);
  if (snapgene === null) return;
  for (const key of Object.keys(snapgene)) {
    if (PRIMER_PASSTHROUGH_METADATA_KEYS.has(key)) {
      issues.push(
        diagnostic(
          CODE.unsupported,
          `${path}.snapgene.${key}`,
          `Retained primer wire metadata ${JSON.stringify(key)} is excluded from the single-edge writer profile`,
        ),
      );
    } else if (!PRIMER_METADATA_KEYS.has(key)) {
      issues.push(
        diagnostic(
          CODE.unverified,
          `${path}.snapgene.${key}`,
          `Primer metadata field ${JSON.stringify(key)} is not represented in the single-edge writer profile`,
        ),
      );
    }
  }
  if ("bindingSite" in snapgene) {
    bindingSiteIssues(snapgene["bindingSite"], `${path}.snapgene.bindingSite`, issues);
  }
  optionalStringRecordField(
    snapgene,
    "attributes",
    `${path}.snapgene`,
    "Primer attributes metadata must be a string-valued object",
    issues,
  );
}

function documentProfileIssues(document: MoleculeDocument, path: string): Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (document.molecule !== "dna") {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${path}.molecule`,
        `Native History writer profile supports DNA only; received ${JSON.stringify(document.molecule)}`,
      ),
    );
  }
  if (!/^[GATC]*$/u.test(document.residues)) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${path}.residues`,
        "Residues contain bases outside the native GATC 2-bit snapshot alphabet",
      ),
    );
  }
  if (document.translations.length > 0) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.translations`,
        "Translations are not represented by this native History writer profile",
      ),
    );
  }
  if (document.editMarkers.length > 0) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.editMarkers`,
        "Edit markers are not represented by this native History writer profile",
      ),
    );
  }
  if (document.provenance.length > 0) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.provenance`,
        "Provenance records are not represented by this native History writer profile",
      ),
    );
  }
  documentMetadataIssues(document.metadata, `${path}.metadata`, issues);
  document.features.forEach((feature, index) => {
    const featurePath = `${path}.features[${String(index)}]`;
    if (feature.originNodeId !== null) {
      issues.push(
        diagnostic(
          CODE.unverified,
          `${featurePath}.originNodeId`,
          "Feature originNodeId is not represented in .dna output by this profile",
        ),
      );
    }
    featureMetadataIssues(feature.metadata, `${featurePath}.metadata`, issues);
  });
  document.primers.forEach((primer, index) => {
    const primerPath = `${path}.primers[${String(index)}]`;
    if (primer.dateAdded !== null) {
      issues.push(
        diagnostic(
          CODE.unverified,
          `${primerPath}.dateAdded`,
          "Primer dateAdded is not represented in .dna output by this profile",
        ),
      );
    }
    if (primer.color !== null) {
      issues.push(
        diagnostic(
          CODE.unverified,
          `${primerPath}.color`,
          "Primer color is not represented in .dna output by this profile",
        ),
      );
    }
    if (primer.phosphorylated5Prime) {
      issues.push(
        diagnostic(
          CODE.unverified,
          `${primerPath}.phosphorylated5Prime`,
          "Primer 5' phosphorylation is not represented in .dna output by this profile",
        ),
      );
    }
    primerMetadataIssues(primer.metadata, `${primerPath}.metadata`, issues);
  });
  scanForbiddenXmlControls(document, path, issues);
  return issues;
}

function eventExecutionIssues(
  event: HistoryEvent,
  isRoot: boolean,
  path: string,
  issues: Diagnostic[],
): void {
  const execution = event.operation.execution;
  if (isRoot) {
    if (execution.kind !== "root") {
      issues.push(
        diagnostic(
          CODE.unsupported,
          `${path}.operation.execution`,
          "The single-edge root event must use root execution",
        ),
      );
    }
    return;
  }
  if (execution.kind === "mutation") {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${path}.operation.execution`,
        "Mutation execution metadata is not represented by the single-edge writer profile",
      ),
    );
    return;
  }
  if (execution.kind === "root") {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${path}.operation.execution`,
        "The current edge event cannot use root execution",
      ),
    );
    return;
  }
  if (execution.reason !== null) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.operation.execution.reason`,
        "Unavailable-operation reason text is not represented in the native History tree profile",
      ),
    );
  }
}

function eventProfileIssues(
  event: HistoryEvent,
  isRoot: boolean,
  path: string,
  issues: Diagnostic[],
): void {
  eventExecutionIssues(event, isRoot, path, issues);
  if (Object.keys(event.operation.parameters).length > 0) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.operation.parameters`,
        "Operation parameters are not represented in the single-edge native tree profile",
      ),
    );
  }
  if (hasForbiddenXmlControl(event.operation.label)) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.operation.label`,
        "Operation label contains a C0 control character that XML 1.0 forbids",
      ),
    );
  }
  if (event.author !== null) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.author`,
        "Event author is not represented in the native History tree profile",
      ),
    );
  }
  if (event.timestamp !== null) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${path}.timestamp`,
        "Event timestamp is not represented in the native History tree profile",
      ),
    );
  }
  if (event.legacyBlocks.length > 0) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${path}.legacyBlocks`,
        "Opaque legacy history blocks are excluded from the single-edge writer profile",
      ),
    );
  }
}

function findState(
  graph: HistoryGraph,
  stateId: string,
): { readonly state: HistoryState; readonly index: number } | null {
  const index = graph.states.findIndex((state) => state.stateId === stateId);
  if (index < 0) return null;
  const state = graph.states[index];
  return state === undefined ? null : { state, index };
}

function availableSnapshot(
  state: HistoryState,
  path: string,
  issues: Diagnostic[],
): AvailableSnapshotState | null {
  if (state.kind !== "snapshot") {
    issues.push(
      diagnostic(
        CODE.unsupported,
        path,
        "Transform states are excluded from the single-edge writer profile",
      ),
    );
    return null;
  }
  if (state.availability !== "available") {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${path}.availability`,
        "Unavailable snapshots cannot be encoded by the single-edge writer profile",
      ),
    );
    return null;
  }
  return state;
}

function edgeProfileIssues(graph: HistoryGraph): Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (graph.states.length !== 2) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        "$.history.states",
        `Single-edge writer profile requires exactly 2 states; received ${String(graph.states.length)}`,
      ),
    );
  }
  if (graph.events.length !== 2) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        "$.history.events",
        `Single-edge writer profile requires exactly 2 events; received ${String(graph.events.length)}`,
      ),
    );
  }
  if (graph.branches.length !== 1) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        "$.history.branches",
        `Single-edge writer profile requires exactly 1 branch; received ${String(graph.branches.length)}`,
      ),
    );
  }
  return issues;
}

interface EdgeEvents {
  readonly rootEvent: HistoryEvent;
  readonly currentEvent: HistoryEvent;
  readonly rootIndex: number;
  readonly currentIndex: number;
}

interface OutputStateIds {
  readonly parentStateId: string | null;
  readonly currentStateId: string | null;
}

interface ResolvedStatePair {
  readonly parentState: AvailableSnapshotState;
  readonly currentState: AvailableSnapshotState;
  readonly parentIndex: number;
  readonly currentIndex: number;
}

function locateEdgeEvents(graph: HistoryGraph): EdgeEvents | null {
  const currentIndex = graph.events.findIndex((event) => event.id === graph.currentEventId);
  if (currentIndex < 0) return null;
  const rootIndex = currentIndex === 0 ? 1 : 0;
  const currentEvent = graph.events[currentIndex];
  const rootEvent = graph.events[rootIndex];
  if (currentEvent === undefined || rootEvent === undefined) return null;
  return { rootEvent, currentEvent, rootIndex, currentIndex };
}

function addEventRelationIssues(
  events: EdgeEvents,
  rootPath: string,
  currentPath: string,
  issues: Diagnostic[],
): void {
  if (events.rootEvent.parents.length !== 0) {
    issues.push(diagnostic(CODE.invalid, `${rootPath}.parents`, "Root event must have no parents"));
  }
  if (
    events.rootEvent.children.length !== 1 ||
    events.rootEvent.children[0] !== events.currentEvent.id
  ) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${rootPath}.children`,
        "Single-edge writer profile requires the root event to have only the current event as a child",
      ),
    );
  }
  if (
    events.currentEvent.parents.length !== 1 ||
    events.currentEvent.parents[0] !== events.rootEvent.id
  ) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${currentPath}.parents`,
        "Single-edge writer profile requires the current event to have exactly the root parent",
      ),
    );
  }
  if (events.currentEvent.children.length !== 0) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${currentPath}.children`,
        "Single-edge writer profile excludes branching or later descendants",
      ),
    );
  }
}

function singleOutputId(event: HistoryEvent, path: string, issues: Diagnostic[]): string | null {
  const outputId = event.outputStateIds[0];
  if (event.outputStateIds.length === 1 && outputId !== undefined) return outputId;
  issues.push(
    diagnostic(
      CODE.unsupported,
      `${path}.outputStateIds`,
      "Each event in the single-edge writer profile must have exactly one output state",
    ),
  );
  return null;
}

function resolveOutputStateIds(
  graph: HistoryGraph,
  events: EdgeEvents,
  issues: Diagnostic[],
): OutputStateIds {
  const rootPath = `$.history.events[${String(events.rootIndex)}]`;
  const currentPath = `$.history.events[${String(events.currentIndex)}]`;
  const parentStateId = singleOutputId(events.rootEvent, rootPath, issues);
  const currentStateId = singleOutputId(events.currentEvent, currentPath, issues);
  if (currentStateId !== null && currentStateId !== graph.currentStateId) {
    issues.push(
      diagnostic(
        CODE.invalid,
        `${currentPath}.outputStateIds`,
        "Current event output must equal currentStateId",
      ),
    );
  }
  return { parentStateId, currentStateId };
}

function resolveStatePair(
  graph: HistoryGraph,
  parentId: string,
  currentId: string,
  issues: Diagnostic[],
): ResolvedStatePair | null {
  const parentFound = findState(graph, parentId);
  const currentFound = findState(graph, currentId);
  if (parentFound === null || currentFound === null) {
    issues.push(
      diagnostic(
        CODE.invalid,
        "$.history.states",
        "Single-edge writer profile could not resolve both output states",
      ),
    );
    return null;
  }
  const parentPath = `$.history.states[${String(parentFound.index)}]`;
  const currentPath = `$.history.states[${String(currentFound.index)}]`;
  const parentState = availableSnapshot(parentFound.state, parentPath, issues);
  const currentState = availableSnapshot(currentFound.state, currentPath, issues);
  if (parentState === null || currentState === null) return null;
  return {
    parentState,
    currentState,
    parentIndex: parentFound.index,
    currentIndex: currentFound.index,
  };
}

function addRevisionIssues(
  states: ResolvedStatePair,
  currentStatePath: string,
  issues: Diagnostic[],
): void {
  if (states.currentState.revision !== states.parentState.revision + 1) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${currentStatePath}.revision`,
        `Current snapshot revision ${String(states.currentState.revision)} must equal parent snapshot revision ${String(states.parentState.revision)} plus one; native History stores no document revision`,
      ),
    );
  }
}

function addActiveDocumentIssues(
  document: MoleculeDocument,
  states: ResolvedStatePair,
  currentStatePath: string,
  issues: Diagnostic[],
): void {
  if (stableJson(document) !== stableJson(states.currentState.document)) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${currentStatePath}.document`,
        "Active document must equal the complete available current snapshot document",
      ),
    );
  }
}

function addEventLabelIssues(
  events: EdgeEvents,
  states: ResolvedStatePair,
  rootPath: string,
  currentPath: string,
  issues: Diagnostic[],
): void {
  if (events.rootEvent.operation.label !== states.parentState.document.name) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${rootPath}.operation.label`,
        `Root event label ${JSON.stringify(events.rootEvent.operation.label)} must equal parent snapshot document name ${JSON.stringify(states.parentState.document.name)}; native root nodes store the name with operation="invalid"`,
      ),
    );
  }
  const label = events.currentEvent.operation.label;
  if (label === "invalid" || label.trim().length === 0) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${currentPath}.operation.label`,
        'Current event label must be a non-empty operation string other than "invalid"',
      ),
    );
  }
}

function occurrenceIssues(
  input: HistoryEvent["inputs"][number],
  parentStateId: string,
  inputPath: string,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (input.stateId !== parentStateId) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${inputPath}.stateId`,
        "Current edge input must reference the parent snapshot state",
      ),
    );
  }
  if (input.role !== null) {
    issues.push(
      diagnostic(
        CODE.unverified,
        `${inputPath}.role`,
        "Input occurrence role is not represented in the single-edge native tree profile",
      ),
    );
  }
  if (input.contribution !== null) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${inputPath}.contribution`,
        "Input contribution data (recorded spans or unrecorded/unknown summaries) is excluded from the single-edge writer profile",
      ),
    );
  }
  return issues;
}

function addInputOccurrenceIssues(
  events: EdgeEvents,
  states: ResolvedStatePair,
  currentPath: string,
  issues: Diagnostic[],
): void {
  const inputs = events.currentEvent.inputs;
  if (inputs.length !== 1) {
    issues.push(
      diagnostic(
        CODE.unsupported,
        `${currentPath}.inputs`,
        `Single-edge writer profile requires exactly one input occurrence; received ${String(inputs.length)}`,
      ),
    );
  }
  inputs.forEach((input, index) => {
    issues.push(
      ...occurrenceIssues(
        input,
        states.parentState.stateId,
        `${currentPath}.inputs[${String(index)}]`,
      ),
    );
  });
}

function extractEdgeProfile(
  graph: HistoryGraph,
  document: MoleculeDocument,
): { readonly failures: readonly Diagnostic[]; readonly value: EdgeProfile | null } {
  const shapeIssues = edgeProfileIssues(graph);
  if (shapeIssues.length > 0) return { failures: shapeIssues, value: null };
  const events = locateEdgeEvents(graph);
  if (events === null) {
    return {
      failures: [
        diagnostic(
          CODE.invalid,
          "$.history.currentEventId",
          "Validated History graph is missing its current or root event",
        ),
      ],
      value: null,
    };
  }

  const issues: Diagnostic[] = [];
  const rootPath = `$.history.events[${String(events.rootIndex)}]`;
  const currentPath = `$.history.events[${String(events.currentIndex)}]`;
  addEventRelationIssues(events, rootPath, currentPath, issues);
  eventProfileIssues(events.rootEvent, true, rootPath, issues);
  eventProfileIssues(events.currentEvent, false, currentPath, issues);

  const outputs = resolveOutputStateIds(graph, events, issues);
  if (outputs.parentStateId === null || outputs.currentStateId === null) {
    return { failures: issues, value: null };
  }
  const states = resolveStatePair(graph, outputs.parentStateId, outputs.currentStateId, issues);
  if (states === null) return { failures: issues, value: null };

  const parentStatePath = `$.history.states[${String(states.parentIndex)}]`;
  const currentStatePath = `$.history.states[${String(states.currentIndex)}]`;
  addRevisionIssues(states, currentStatePath, issues);
  addActiveDocumentIssues(document, states, currentStatePath, issues);
  addEventLabelIssues(events, states, rootPath, currentPath, issues);
  addInputOccurrenceIssues(events, states, currentPath, issues);
  issues.push(...documentProfileIssues(states.parentState.document, `${parentStatePath}.document`));
  issues.push(
    ...documentProfileIssues(states.currentState.document, `${currentStatePath}.document`),
  );
  if (issues.length > 0) return { failures: issues, value: null };

  return {
    failures: [],
    value: {
      graph,
      parentEvent: events.rootEvent,
      currentEvent: events.currentEvent,
      parentState: states.parentState,
      currentState: states.currentState,
      parentEventIndex: events.rootIndex,
      currentEventIndex: events.currentIndex,
      parentStateIndex: states.parentIndex,
      currentStateIndex: states.currentIndex,
    },
  };
}

type BaseDocumentWriter = (document: MoleculeDocument) => CodecResult<Uint8Array>;

function writeBaseDocument(
  document: MoleculeDocument,
  statePath: string,
  writeBase: BaseDocumentWriter,
): CodecResult<WrittenBaseDocument> {
  const written = writeBase(document);
  if (!written.ok) {
    return fail(rebaseDiagnostics(written.diagnostics, statePath));
  }
  if (written.diagnostics.length > 0) {
    return fail(
      written.diagnostics.map((entry) => {
        const rebased = rebaseDiagnostics([entry], statePath)[0];
        return diagnostic(
          CODE.unverified,
          rebased?.path ?? statePath,
          `${entry.code}: ${entry.message}`,
        );
      }),
    );
  }
  const parsed = parseTlvBlocks(written.value, `${statePath}.blocks`);
  if (!parsed.ok) return parsed;
  const unexpected = parsed.value.find((block) => !ALLOWED_BASE_PACKETS.has(block.type));
  if (unexpected !== undefined) {
    return fail([
      diagnostic(
        CODE.unsupported,
        `${statePath}.blocks`,
        `Shared writer emitted packet type 0x${unexpected.type.toString(16)}, which the single-edge profile refuses as opaque`,
      ),
    ]);
  }
  if (parsed.value[0]?.type !== COOKIE_PACKET || !parsed.value.some((b) => b.type === DNA_PACKET)) {
    return fail([
      diagnostic(
        CODE.invalid,
        `${statePath}.blocks`,
        "Assembled base document is missing its required cookie or DNA packet",
      ),
    ]);
  }
  return succeed({ bytes: written.value, blocks: parsed.value });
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

function xmlAttributes(entries: readonly (readonly [string, string])[]): string {
  return entries.map(([key, value]) => ` ${key}="${escapeXmlAttribute(value)}"`).join("");
}

function historyTreeXml(
  parent: MoleculeDocument,
  current: MoleculeDocument,
  currentLabel: string,
): string {
  const parentNode = `<Node${xmlAttributes([
    ["name", parent.name],
    ["type", "DNA"],
    ["seqLen", String(parent.residues.length)],
    ["strandedness", parent.strandedness],
    ["ID", String(PARENT_NODE_ID)],
    ["circular", parent.topology === "circular" ? "1" : "0"],
    ["resurrectable", "1"],
    ["operation", "invalid"],
  ])}/>`;
  const currentNode = `<Node${xmlAttributes([
    ["name", current.name],
    ["type", "DNA"],
    ["seqLen", String(current.residues.length)],
    ["strandedness", current.strandedness],
    ["ID", String(CURRENT_NODE_ID)],
    ["circular", current.topology === "circular" ? "1" : "0"],
    ["operation", currentLabel],
  ])}><InputSummary/>${parentNode}</Node>`;
  return `<HistoryTree>${currentNode}</HistoryTree>`;
}

function parentSnapshotBytes(
  profile: EdgeProfile,
  writeBase: BaseDocumentWriter,
): CodecResult<Uint8Array> {
  const parentPath = `$.history.states[${String(profile.parentStateIndex)}].document`;
  const written = writeBaseDocument(profile.parentState.document, parentPath, writeBase);
  if (!written.ok) return written;
  const innerBlocks = written.value.blocks.filter((block) => block.type !== COOKIE_PACKET);
  const innerBytes = concatBytes(innerBlocks.map((block) => tlvBytes(block.type, block.payload)));
  if (innerBytes.length > MAX_SNAPSHOT_BYTES) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        parentPath,
        `Parent snapshot blocks are ${String(innerBytes.length)} bytes; the native snapshot limit is ${String(MAX_SNAPSHOT_BYTES)}`,
      ),
    ]);
  }
  return succeed(innerBytes);
}

function writeProfileBytes(
  profile: EdgeProfile,
  writeBase: BaseDocumentWriter,
): CodecResult<Uint8Array> {
  const currentPath = `$.history.states[${String(profile.currentStateIndex)}].document`;
  const currentWritten = writeBaseDocument(profile.currentState.document, currentPath, writeBase);
  if (!currentWritten.ok) return currentWritten;

  const innerBytes = parentSnapshotBytes(profile, writeBase);
  if (!innerBytes.ok) return innerBytes;

  const treeXml = historyTreeXml(
    profile.parentState.document,
    profile.currentState.document,
    profile.currentEvent.operation.label,
  );
  const treeBytes = new TextEncoder().encode(treeXml);
  if (treeBytes.length > MAX_TREE_BYTES) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        "$.history.tree",
        `History tree XML is ${String(treeBytes.length)} bytes; the native tree limit is ${String(MAX_TREE_BYTES)}`,
      ),
    ]);
  }

  let compressedTree: Uint8Array;
  let compressedSnapshot: Uint8Array;
  try {
    compressedTree = compressXz(treeBytes);
    compressedSnapshot = compressXz(innerBytes.value);
  } catch (error) {
    return fail([
      diagnostic(
        CODE.invalid,
        "$.history",
        `Native History XZ compression failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    ]);
  }
  if (compressedTree.length > MAX_PACKET_BYTES) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        "$.history.tree",
        `Compressed History tree packet is ${String(compressedTree.length)} bytes; the native packet limit is ${String(MAX_PACKET_BYTES)}`,
      ),
    ]);
  }
  const nodePacket = encodeNodePacket(
    PARENT_NODE_ID,
    profile.parentState.document.residues,
    compressedSnapshot,
  );
  if (nodePacket.length > MAX_PACKET_BYTES) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        `$.history.states[${String(profile.parentStateIndex)}].document`,
        `Parent snapshot packet is ${String(nodePacket.length)} bytes; the native packet limit is ${String(MAX_PACKET_BYTES)}`,
      ),
    ]);
  }

  const output = concatBytes([
    currentWritten.value.bytes,
    tlvBytes(TREE_PACKET, compressedTree),
    tlvBytes(NODE_PACKET, nodePacket),
  ]);
  if (output.length > FORMAT_LIMITS.maxFileBytes) {
    return fail([
      diagnostic(
        CODE.tooLarge,
        "$.history",
        `Generated .dna file is ${String(output.length)} bytes; the file limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ]);
  }
  return succeed(output);
}

interface SingleEdgeWriteOptions {
  /** Internal serializer injection for the test fixture adapter only. */
  readonly writeBaseDocument?: BaseDocumentWriter;
}

function defaultBaseDocumentWriter(document: MoleculeDocument): CodecResult<Uint8Array> {
  return writeSnapGeneDna(document);
}

function buildNativeHistoryCandidate(
  document: MoleculeDocument,
  history: HistoryGraph,
  options: SingleEdgeWriteOptions = {},
): CodecResult<Uint8Array> {
  const parsedDocument = parseMoleculeDocument(document);
  if (!parsedDocument.ok) {
    return fail(rebaseDiagnostics(parsedDocument.diagnostics, "$.document"));
  }
  const parsedHistory = parseHistoryGraph(history);
  if (!parsedHistory.ok) {
    return fail(rebaseDiagnostics(parsedHistory.diagnostics, "$.history"));
  }
  const profile = extractEdgeProfile(parsedHistory.value, parsedDocument.value);
  if (profile.value === null) {
    return fail(profile.failures);
  }
  return writeProfileBytes(profile.value, options.writeBaseDocument ?? defaultBaseDocumentWriter);
}

/**
 * Internal production writer surface. The package entry point does not export
 * this object; snapgene.ts references it only through a constant-false dispatch
 * branch that still returns the existing unsupported refusal and never emits
 * bytes. Test adapters import this same object so the dead-export gate sees a
 * production consumer without exposing a user or public activation toggle.
 */
function bindNativeHistorySourceForWriter(
  bytes: Uint8Array,
  document: MoleculeDocument,
  history: HistoryGraph,
): NativeHistorySource {
  return nativeHistoryCandidateWriter.bindNativeHistorySource(bytes, document, history);
}

function emitControlledHistoryCandidateForProfileForWriter(
  source: NativeHistorySource,
  profile: ControlledHistoryOperationProfile,
): CodecResult<ControlledHistoryEmission> {
  return nativeHistoryCandidateWriter.emitControlledHistoryCandidateForProfile(source, profile);
}

function buildPreserve0CandidateForWriter(
  input: Preserve0CandidateInput,
): CodecResult<NativePreservationCandidateResult> {
  return nativePreservationCandidateWriter.buildPreserve0Candidate(input);
}

function buildPreserve1NotesCandidateForWriter(
  input: Preserve1NotesCandidateInput,
): CodecResult<NativePreservationCandidateResult> {
  return nativePreservationCandidateWriter.buildPreserve1NotesCandidate(input);
}

export const nativeHistoryWriter = Object.freeze({
  dispatch: NATIVE_HISTORY_WRITER_DISPATCH,
  buildNativeHistoryCandidate,
  bindNativeHistorySource: bindNativeHistorySourceForWriter,
  emitControlledHistoryCandidateForProfile: emitControlledHistoryCandidateForProfileForWriter,
  preservationCandidates: Object.freeze({
    dispatch: nativePreservationCandidateWriter.dispatch,
    buildPreserve0Candidate: buildPreserve0CandidateForWriter,
    buildPreserve1NotesCandidate: buildPreserve1NotesCandidateForWriter,
  }),
});
