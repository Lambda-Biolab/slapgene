import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { decompress, initWasmSync } from "lzma-wasm";

import {
  EMPTY_DOCUMENT_PROPERTIES,
  appendSnapshotEvent,
  createRootHistory,
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  stableJson,
  type Feature,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { writeSnapgeneNativeHistoryDna } from "./history-snapgene-writer.js";
import { parseSnapGeneDna } from "../src/snapgene.js";

initWasmSync();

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

const DOCUMENT_ID = "hv04-writer-candidate";
const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const OUTPUT_DIRECTORY_ENV = "SLAPGENE_NATIVE_HISTORY_WRITER_OUTPUT_DIR";
const HARNESS_OPERATION_LABEL = "newFileFromSelection";
const HARNESS_MANIFEST_FILENAME = "hv04-writer-manifest.json";

interface CaseSpec {
  readonly name: string;
  readonly residues: string;
  readonly featureName: string;
  readonly featureRange: readonly [number, number];
  readonly primerName: string;
  readonly primerSequence: string;
  readonly description: string;
  readonly methylated?: boolean;
}

const CURRENT_CASE: CaseSpec = Object.freeze({
  name: "Current product.dna",
  residues: "ATGCGTACGTAGTT",
  featureName: "Current feature",
  featureRange: Object.freeze([1, 6] as const),
  primerName: "Current primer",
  primerSequence: "ATGCGTA",
  description: "Current notes only",
});

const PARENT_CASE: CaseSpec = Object.freeze({
  name: "Parent source.dna",
  residues: "GATTACAGCTAGTA",
  featureName: "Parent feature",
  featureRange: Object.freeze([0, 5] as const),
  primerName: "Parent primer",
  primerSequence: "GATTAC",
  description: "Parent notes only",
  methylated: true,
});

const ALTERNATE_PARENT_CASE: CaseSpec = Object.freeze({
  name: "Alternate parent.dna",
  residues: "CTGCAGCTAGCTAG",
  featureName: "Alternate feature",
  featureRange: Object.freeze([2, 8] as const),
  primerName: "Alternate primer",
  primerSequence: "CTGCAGCTAG",
  description: "Alternate notes only",
});

interface HarnessCandidateSpec {
  readonly filename: string;
  readonly parentCase: CaseSpec;
}

const HARNESS_CANDIDATES: readonly HarnessCandidateSpec[] = Object.freeze([
  {
    filename: "hv04-candidate-parent.dna",
    parentCase: PARENT_CASE,
  },
  {
    filename: "hv04-candidate-alternate-parent.dna",
    parentCase: ALTERNATE_PARENT_CASE,
  },
]);

function feature(spec: CaseSpec): Feature {
  const [start, end] = spec.featureRange;
  return {
    id: "feature:hv04",
    name: spec.featureName,
    type: "misc_feature",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: "#112233",
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function primer(spec: CaseSpec): Primer {
  return {
    id: "primer:hv04",
    name: spec.primerName,
    sequence: spec.primerSequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

function documentFor(spec: CaseSpec, revision: number): MoleculeDocument {
  const draft = moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name: spec.name,
    molecule: "dna",
    topology: "linear",
    residues: spec.residues,
    features: [feature(spec)],
    primers: [primer(spec)],
    metadata: {
      properties: {
        ...EMPTY_DOCUMENT_PROPERTIES,
        description: spec.description,
      },
    },
  });
  return {
    ...draft,
    revision,
    methylation: {
      dam: spec.methylated === true,
      dcm: false,
      ecoki: false,
    },
  };
}

function historyFor(
  parent: MoleculeDocument,
  current: MoleculeDocument,
  label = "newFileFromSelection",
): HistoryGraph {
  let counter = 0;
  const clock = {
    nextId: (prefix: string): string => {
      counter += 1;
      return `${prefix}:hv04:${String(counter)}`;
    },
  };
  const root = createRootHistory(parent, clock);
  const relabeled: HistoryGraph = {
    ...root,
    events: root.events.map((event) => ({
      ...event,
      operation: { ...event.operation, label: parent.name },
    })),
  };
  return appendSnapshotEvent(relabeled, {
    inputDocument: parent,
    outputDocument: current,
    label,
    parameters: {},
    clock,
  });
}

function forkedHistoryFor(
  parent: MoleculeDocument,
  side: MoleculeDocument,
  current: MoleculeDocument,
): HistoryGraph {
  const rootState: HistoryState = {
    kind: "snapshot",
    availability: "available",
    stateId: "state:hv04:root",
    sourceId: "source:hv04:root",
    documentId: parent.documentId,
    revision: 0,
    document: parent,
  };
  const sideState: HistoryState = {
    kind: "snapshot",
    availability: "available",
    stateId: "state:hv04:side",
    sourceId: "source:hv04:root",
    documentId: side.documentId,
    revision: 1,
    document: side,
  };
  const currentState: HistoryState = {
    kind: "snapshot",
    availability: "available",
    stateId: "state:hv04:current",
    sourceId: "source:hv04:root",
    documentId: current.documentId,
    revision: 1,
    document: current,
  };
  const input = (occurrenceId: string): HistoryEvent["inputs"][number] => ({
    occurrenceId,
    stateId: rootState.stateId,
    sourceId: rootState.sourceId,
    revision: rootState.revision,
    role: null,
    contribution: null,
  });
  const rootEvent: HistoryEvent = {
    id: "event:hv04:root",
    branchId: "branch:hv04:main",
    parents: [],
    children: ["event:hv04:side", "event:hv04:current"],
    operation: {
      operationId: "operation:hv04:root",
      label: parent.name,
      parameters: {},
      execution: { kind: "root" },
    },
    author: null,
    timestamp: null,
    revision: 0,
    inputs: [],
    outputStateIds: [rootState.stateId],
    legacyBlocks: [],
  };
  const sideEvent: HistoryEvent = {
    id: "event:hv04:side",
    branchId: "branch:hv04:side",
    parents: [rootEvent.id],
    children: [],
    operation: {
      operationId: "operation:hv04:side",
      label: "Side edit",
      parameters: {},
      execution: { kind: "unavailable", reason: null },
    },
    author: null,
    timestamp: null,
    revision: 1,
    inputs: [input("occurrence:hv04:side")],
    outputStateIds: [sideState.stateId],
    legacyBlocks: [],
  };
  const currentEvent: HistoryEvent = {
    id: "event:hv04:current",
    branchId: "branch:hv04:main",
    parents: [rootEvent.id],
    children: [],
    operation: {
      operationId: "operation:hv04:current",
      label: "Current edit",
      parameters: {},
      execution: { kind: "unavailable", reason: null },
    },
    author: null,
    timestamp: null,
    revision: 1,
    inputs: [input("occurrence:hv04:current")],
    outputStateIds: [currentState.stateId],
    legacyBlocks: [],
  };
  return {
    schemaVersion: 2,
    documentId: parent.documentId,
    states: [rootState, sideState, currentState],
    events: [rootEvent, sideEvent, currentEvent],
    branches: [
      { id: "branch:hv04:main", name: "main", headEventId: currentEvent.id, createdAt: null },
      { id: "branch:hv04:side", name: "side", headEventId: sideEvent.id, createdAt: null },
    ],
    currentBranchId: "branch:hv04:main",
    currentEventId: currentEvent.id,
    currentStateId: currentState.stateId,
  };
}

interface HarnessManifestCandidate {
  readonly filename: string;
  readonly sha256: string;
  readonly currentResidues: string;
  readonly expectedParentResidues: string;
  readonly operationLabel: string;
  readonly classification: "generated-from-v2-only";
}

interface HarnessManifest {
  readonly schemaVersion: 1;
  readonly classification: "generated-from-v2-only";
  readonly currentResidues: string;
  readonly operationLabel: string;
  readonly candidates: readonly HarnessManifestCandidate[];
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isInsideRepository(directory: string): boolean {
  const path = relative(REPOSITORY_ROOT, directory);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function withOutputEnv<T>(value: string | undefined, action: () => T): T {
  const previous = process.env[OUTPUT_DIRECTORY_ENV];
  if (value === undefined) {
    delete process.env[OUTPUT_DIRECTORY_ENV];
  } else {
    process.env[OUTPUT_DIRECTORY_ENV] = value;
  }
  try {
    return action();
  } finally {
    if (previous === undefined) {
      delete process.env[OUTPUT_DIRECTORY_ENV];
    } else {
      process.env[OUTPUT_DIRECTORY_ENV] = previous;
    }
  }
}

function emitPrivateWriterHarness(): HarnessManifest | null {
  const configured = process.env[OUTPUT_DIRECTORY_ENV]?.trim() ?? "";
  if (configured.length === 0) return null;
  const outputDirectory = resolve(configured);
  if (isInsideRepository(outputDirectory)) {
    throw new Error(
      `${OUTPUT_DIRECTORY_ENV} must be an explicit external directory outside the checkout`,
    );
  }
  const generated = HARNESS_CANDIDATES.map((candidate) => {
    const parent = documentFor(candidate.parentCase, 0);
    const current = documentFor(CURRENT_CASE, 1);
    const history = historyFor(parent, current, HARNESS_OPERATION_LABEL);
    const bytes = requireOk(
      writeSnapgeneNativeHistoryDna(current, history),
      `emit ${candidate.filename}`,
    );
    return { candidate, bytes };
  });
  const manifest: HarnessManifest = {
    schemaVersion: 1,
    classification: "generated-from-v2-only",
    currentResidues: CURRENT_CASE.residues,
    operationLabel: HARNESS_OPERATION_LABEL,
    candidates: generated.map(({ candidate, bytes }) => ({
      filename: candidate.filename,
      sha256: sha256Hex(bytes),
      currentResidues: CURRENT_CASE.residues,
      expectedParentResidues: candidate.parentCase.residues,
      operationLabel: HARNESS_OPERATION_LABEL,
      classification: "generated-from-v2-only",
    })),
  };
  mkdirSync(outputDirectory, { recursive: true });
  for (const { candidate, bytes } of generated) {
    writeFileSync(join(outputDirectory, candidate.filename), bytes);
  }
  writeFileSync(
    join(outputDirectory, HARNESS_MANIFEST_FILENAME),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  return manifest;
}

interface RawBlock {
  readonly type: number;
  readonly payload: Uint8Array;
}

function readBlocks(bytes: Uint8Array): RawBlock[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blocks: RawBlock[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 5 > bytes.length) {
      throw new Error(`truncated TLV header at ${String(offset)}`);
    }
    const type = bytes[offset] as number;
    const length = view.getUint32(offset + 1, false);
    const start = offset + 5;
    const end = start + length;
    if (end > bytes.length) {
      throw new Error(`TLV block 0x${type.toString(16)} overruns file`);
    }
    blocks.push({ type, payload: bytes.subarray(start, end) });
    offset = end;
  }
  return blocks;
}

function decodeXml(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function expectedFlags(document: MoleculeDocument): number {
  let flags = 0;
  if (document.topology === "circular") flags |= 0x01;
  if (document.strandedness === "double") flags |= 0x02;
  if (document.methylation.dam) flags |= 0x04;
  if (document.methylation.dcm) flags |= 0x08;
  if (document.methylation.ecoki) flags |= 0x10;
  return flags;
}

function expectedTreeXml(parent: MoleculeDocument, current: MoleculeDocument): string {
  const parentCircular = parent.topology === "circular" ? "1" : "0";
  const currentCircular = current.topology === "circular" ? "1" : "0";
  return (
    `<HistoryTree>` +
    `<Node name="${current.name}" type="DNA" seqLen="${String(current.residues.length)}" ` +
    `strandedness="${current.strandedness}" ID="1" circular="${currentCircular}" operation="newFileFromSelection">` +
    `<InputSummary/>` +
    `<Node name="${parent.name}" type="DNA" seqLen="${String(parent.residues.length)}" ` +
    `strandedness="${parent.strandedness}" ID="0" circular="${parentCircular}" resurrectable="1" operation="invalid"/>` +
    `</Node>` +
    `</HistoryTree>`
  );
}

const SPEC_BASE_BY_CODE = ["G", "A", "T", "C"] as const;

function decodeSpecFullByte(byte: number): string {
  return [6, 4, 2, 0].map((shift) => SPEC_BASE_BY_CODE[(byte >>> shift) & 0x03] ?? "").join("");
}

/**
 * Independent spec decoder arranged by full four-base bytes plus a
 * low-order right-aligned tail, rather than mirroring the writer's encoder.
 */
function decodeSpecPlainDna(packed: Uint8Array, sequenceLength: number): string {
  if (packed.length !== Math.ceil(sequenceLength / 4)) {
    throw new Error("packed DNA length disagrees with the declared sequence length");
  }
  const fullByteCount = Math.floor(sequenceLength / 4);
  const fullPart = Array.from(packed.subarray(0, fullByteCount), decodeSpecFullByte).join("");
  const tailLength = sequenceLength % 4;
  const tailByte = packed[fullByteCount] ?? 0;
  const tailPart = Array.from({ length: tailLength }, (_, index) => {
    const shift = (tailLength - 1 - index) * 2;
    return SPEC_BASE_BY_CODE[(tailByte >>> shift) & 0x03] ?? "";
  }).join("");
  return `${fullPart}${tailPart}`;
}

interface ParentSnapshotInspection {
  readonly innerBlocks: readonly RawBlock[];
  readonly treeXml: string;
  readonly packed: Uint8Array;
  readonly writerStamp: number;
}

function inspectParentSnapshot(
  bytes: Uint8Array,
  parent: MoleculeDocument,
  current: MoleculeDocument,
): ParentSnapshotInspection {
  const blocks = readBlocks(bytes);
  const treeBlocks = blocks.filter((block) => block.type === 0x07);
  const nodeBlocks = blocks.filter((block) => block.type === 0x0b);
  expect(treeBlocks).toHaveLength(1);
  expect(nodeBlocks).toHaveLength(1);
  const treeBlock = treeBlocks[0];
  const nodeBlock = nodeBlocks[0];
  if (treeBlock === undefined || nodeBlock === undefined) {
    throw new Error("missing History packet");
  }
  const treeXml = decodeXml(decompress(treeBlock.payload));
  expect(treeXml).toBe(expectedTreeXml(parent, current));

  const packet = nodeBlock.payload;
  expect(packet.length).toBeGreaterThan(32);
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const parentId = view.getUint32(0, false);
  expect(parentId).toBe(0);
  expect(packet[4]).toBe(1);
  const regionLen = view.getUint32(5, false);
  const seqLen = view.getUint32(9, false);
  expect(seqLen).toBe(parent.residues.length);
  const writerStamp = packet[13] ?? 0;
  expect(writerStamp).toBe(30);
  const packedLen = Math.ceil(seqLen / 4);
  expect(regionLen).toBe(18 + packedLen);
  expect(view.getUint32(14, false)).toBe(1);
  expect(view.getUint32(18, false)).toBe(0);
  expect(packet[22]).toBe(1);
  expect(view.getUint32(23, false)).toBe(seqLen);
  const packed = packet.subarray(27, 27 + packedLen);
  expect(decodeSpecPlainDna(packed, seqLen)).toBe(parent.residues);
  expect(parent.residues).not.toBe(current.residues);
  const trailer = 27 + packedLen;
  expect(packet[trailer]).toBe(0x1e);
  const compressedLen = view.getUint32(trailer + 1, false);
  const xzStart = 32 + packedLen;
  expect(xzStart + compressedLen).toBe(packet.length);
  const innerBlocks = readBlocks(decompress(packet.subarray(xzStart)));
  const nestedDna = innerBlocks.find((block) => block.type === 0x00);
  expect(nestedDna).toBeDefined();
  if (nestedDna !== undefined) {
    expect(nestedDna.payload[0]).toBe(expectedFlags(parent));
    expect(decodeXml(nestedDna.payload.subarray(1))).toBe(parent.residues);
  }
  return { innerBlocks, treeXml, packed, writerStamp };
}

function availableStateDocument(graph: HistoryGraph, stateId: string): MoleculeDocument {
  const state = graph.states.find((candidate) => candidate.stateId === stateId);
  if (state?.kind !== "snapshot" || state.availability !== "available") {
    throw new Error(`expected available History state ${stateId}`);
  }
  return state.document;
}

function expectReadbackDocument(actual: MoleculeDocument, spec: CaseSpec): void {
  const expected = documentFor(spec, 0);
  expect(actual.documentId).toBe(expected.documentId);
  expect(actual.name).toBe(expected.name);
  expect(actual.residues).toBe(spec.residues);
  expect(actual.topology).toBe(expected.topology);
  expect(actual.strandedness).toBe(expected.strandedness);
  expect(actual.methylation).toEqual(expected.methylation);
  expect(actual.features.map((entry) => entry.name)).toEqual([spec.featureName]);
  expect(actual.features[0]).toMatchObject({
    type: "misc_feature",
    strand: "forward",
    location: {
      kind: "single",
      segments: [{ start: spec.featureRange[0], end: spec.featureRange[1] }],
    },
  });
  expect(actual.primers.map((entry) => entry.name)).toEqual([spec.primerName]);
  expect(actual.primers[0]).toMatchObject({ sequence: spec.primerSequence });
  expect(actual.metadata["properties"]).toMatchObject({ description: spec.description });
}

function expectFileOnlyHistoryReadback(document: MoleculeDocument, parentCase: CaseSpec): void {
  const decoded = requireOk(
    decodeSnapgeneNativeDocumentHistory(document),
    `decode History for ${parentCase.name}`,
  );
  expect(decoded).not.toBeNull();
  if (decoded === null) return;
  expect(decoded.events).toHaveLength(2);
  expect(decoded.states).toHaveLength(2);
  expect(decoded.currentEventId).toBe("snapgene:native:event:1");
  expect(decoded.currentStateId).toBe("snapgene:native:state:1");
  const rootEvent = decoded.events.find((event) => event.id === "snapgene:native:event:0");
  const currentEvent = decoded.events.find((event) => event.id === "snapgene:native:event:1");
  expect(rootEvent?.operation.label).toBe(parentCase.name);
  expect(currentEvent?.operation.label).toBe(HARNESS_OPERATION_LABEL);
  expect(currentEvent?.parents).toEqual(["snapgene:native:event:0"]);
  expect(rootEvent?.children).toEqual(["snapgene:native:event:1"]);
  const parentDocument = availableStateDocument(decoded, "snapgene:native:state:0");
  const currentDocument = availableStateDocument(decoded, "snapgene:native:state:1");
  expectReadbackDocument(parentDocument, parentCase);
  expectReadbackDocument(currentDocument, CURRENT_CASE);
  expect(parentDocument.residues).not.toBe(currentDocument.residues);
}

function expectXmlBlocks(
  blocks: readonly RawBlock[],
  expected: { readonly feature: string; readonly primer: string; readonly notes: string },
  forbidden: { readonly feature: string; readonly primer: string; readonly notes: string },
): void {
  const features = blocks.find((block) => block.type === 0x0a);
  const primers = blocks.find((block) => block.type === 0x05);
  const notes = blocks.find((block) => block.type === 0x06);
  expect(features).toBeDefined();
  expect(primers).toBeDefined();
  expect(notes).toBeDefined();
  if (features === undefined || primers === undefined || notes === undefined) return;
  const featureXml = decodeXml(features.payload);
  const primerXml = decodeXml(primers.payload);
  const notesXml = decodeXml(notes.payload);
  expect(featureXml).toContain(`name="${expected.feature}"`);
  expect(featureXml).not.toContain(forbidden.feature);
  expect(primerXml).toContain(`name="${expected.primer}"`);
  expect(primerXml).not.toContain(forbidden.primer);
  expect(notesXml).toContain(expected.notes);
  expect(notesXml).not.toContain(forbidden.notes);
}

function expectWriterFailure(
  document: MoleculeDocument,
  history: HistoryGraph,
  expected: { readonly code: string; readonly path: string; readonly message?: string },
): void {
  const result = writeSnapgeneNativeHistoryDna(document, history);
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error("writer unexpectedly returned bytes");
  }
  expect(result.diagnostics).toContainEqual(expect.objectContaining(expected));
}

function harnessOutputTarget(): { readonly directory: string; readonly cleanup: () => void } {
  const configured = process.env[OUTPUT_DIRECTORY_ENV]?.trim() ?? "";
  if (configured.length > 0) {
    return { directory: configured, cleanup: () => undefined };
  }
  const root = mkdtempSync(join(tmpdir(), "hv04-writer-harness-"));
  return {
    directory: join(root, "output"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function verifyHarnessOutput(outputDirectory: string, manifest: HarnessManifest): void {
  const expectedFiles = [
    ...HARNESS_CANDIDATES.map((candidate) => candidate.filename),
    HARNESS_MANIFEST_FILENAME,
  ].sort();
  expect(readdirSync(outputDirectory).sort()).toEqual(expectedFiles);
  const manifestFromDisk: unknown = JSON.parse(
    readFileSync(join(outputDirectory, HARNESS_MANIFEST_FILENAME), "utf8"),
  );
  expect(manifestFromDisk).toEqual(manifest);
  expect(manifest).toMatchObject({
    schemaVersion: 1,
    classification: "generated-from-v2-only",
    currentResidues: CURRENT_CASE.residues,
    operationLabel: HARNESS_OPERATION_LABEL,
  });
  expect(manifest.candidates).toHaveLength(HARNESS_CANDIDATES.length);
  expect(new Set(manifest.candidates.map((candidate) => candidate.currentResidues))).toEqual(
    new Set([CURRENT_CASE.residues]),
  );
  expect(new Set(manifest.candidates.map((candidate) => candidate.expectedParentResidues))).toEqual(
    new Set(HARNESS_CANDIDATES.map((candidate) => candidate.parentCase.residues)),
  );

  HARNESS_CANDIDATES.forEach((spec, index) => {
    const candidate = requireValue(
      manifest.candidates[index],
      `manifest missing candidate ${String(index)}`,
    );
    expect(candidate).toMatchObject({
      filename: spec.filename,
      currentResidues: CURRENT_CASE.residues,
      expectedParentResidues: spec.parentCase.residues,
      operationLabel: HARNESS_OPERATION_LABEL,
      classification: "generated-from-v2-only",
    });
    const fileBytes = new Uint8Array(readFileSync(join(outputDirectory, candidate.filename)));
    expect(sha256Hex(fileBytes)).toBe(candidate.sha256);
    const parsed = requireOk(
      parseSnapGeneDna(fileBytes, {
        documentId: DOCUMENT_ID,
        revision: 1,
        name: CURRENT_CASE.name,
      }),
      `parse ${candidate.filename}`,
    );
    const parentDocument = documentFor(spec.parentCase, 0);
    const currentDocument = documentFor(CURRENT_CASE, 1);
    expect(parsed.residues).toBe(CURRENT_CASE.residues);
    expect(parsed.name).toBe(CURRENT_CASE.name);
    expect(parsed.features.map((entry) => entry.name)).toEqual([CURRENT_CASE.featureName]);
    expect(parsed.primers.map((entry) => entry.name)).toEqual([CURRENT_CASE.primerName]);
    expect(parsed.metadata["properties"]).toMatchObject({
      description: CURRENT_CASE.description,
    });
    expectFileOnlyHistoryReadback(parsed, spec.parentCase);
    expectXmlBlocks(
      readBlocks(fileBytes),
      {
        feature: CURRENT_CASE.featureName,
        primer: CURRENT_CASE.primerName,
        notes: CURRENT_CASE.description,
      },
      {
        feature: spec.parentCase.featureName,
        primer: spec.parentCase.primerName,
        notes: spec.parentCase.description,
      },
    );
    const inspection = inspectParentSnapshot(fileBytes, parentDocument, currentDocument);
    expect(inspection.treeXml).toContain(`name="${spec.parentCase.name}"`);
    expect(inspection.packed.length).toBe(Math.ceil(spec.parentCase.residues.length / 4));
    expect(decodeSpecPlainDna(inspection.packed, spec.parentCase.residues.length)).toBe(
      spec.parentCase.residues,
    );
    expectXmlBlocks(
      inspection.innerBlocks,
      {
        feature: spec.parentCase.featureName,
        primer: spec.parentCase.primerName,
        notes: spec.parentCase.description,
      },
      {
        feature: CURRENT_CASE.featureName,
        primer: CURRENT_CASE.primerName,
        notes: CURRENT_CASE.description,
      },
    );
  });
}

describe("native History writer single-edge profile", () => {
  const parent = documentFor(PARENT_CASE, 0);
  const current = documentFor(CURRENT_CASE, 1);
  const history = historyFor(parent, current);

  it("emits independently inspectable native bytes for the bounded parent edge", () => {
    const result = writeSnapgeneNativeHistoryDna(current, history);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const bytes = result.value;

    const blocks = readBlocks(bytes);
    expect(blocks.map((block) => block.type)).toEqual([0x09, 0x00, 0x0a, 0x05, 0x06, 0x07, 0x0b]);
    const cookie = blocks[0];
    const dna = blocks[1];
    if (cookie === undefined || dna === undefined) return;
    expect(decodeXml(cookie.payload.subarray(0, 8))).toBe("SnapGene");
    const cookieView = new DataView(
      cookie.payload.buffer,
      cookie.payload.byteOffset,
      cookie.payload.byteLength,
    );
    expect(cookieView.getUint16(8, false)).toBe(1);
    expect(cookieView.getUint16(10, false)).toBe(15);
    expect(cookieView.getUint16(12, false)).toBe(19);
    expect(dna.payload[0]).toBe(expectedFlags(current));
    expect(decodeXml(dna.payload.subarray(1))).toBe(current.residues);

    expectXmlBlocks(
      blocks,
      {
        feature: CURRENT_CASE.featureName,
        primer: CURRENT_CASE.primerName,
        notes: CURRENT_CASE.description,
      },
      {
        feature: PARENT_CASE.featureName,
        primer: PARENT_CASE.primerName,
        notes: PARENT_CASE.description,
      },
    );

    const { innerBlocks, treeXml, packed, writerStamp } = inspectParentSnapshot(
      bytes,
      parent,
      current,
    );
    expect(writerStamp).toBe(30);
    expect(writerStamp).not.toBe(expectedFlags(parent));
    expect(treeXml).toContain("<InputSummary/>");
    expect(treeXml).toContain(`resurrectable="1" operation="invalid"`);
    expect(packed.at(-1)).toBe(0x09);
    expect(innerBlocks.map((block) => block.type)).toEqual([0x00, 0x0a, 0x05, 0x06]);
    expectXmlBlocks(
      innerBlocks,
      {
        feature: PARENT_CASE.featureName,
        primer: PARENT_CASE.primerName,
        notes: PARENT_CASE.description,
      },
      {
        feature: CURRENT_CASE.featureName,
        primer: CURRENT_CASE.primerName,
        notes: CURRENT_CASE.description,
      },
    );
  });

  it("packs non-multiple-of-four snapshot tails into low-order bits", () => {
    const tailCases = [
      { residues: "GATTACAGCTAGT", trailingByte: 0x02 },
      { residues: "GATTACAGCTAGTA", trailingByte: 0x09 },
      { residues: "GATTACAGCTAGTAT", trailingByte: 0x26 },
    ] as const;
    for (const tailCase of tailCases) {
      const tailParent = documentFor({ ...PARENT_CASE, residues: tailCase.residues }, 0);
      const tailHistory = historyFor(tailParent, current);
      const bytes = requireOk(
        writeSnapgeneNativeHistoryDna(current, tailHistory),
        `tail ${String(tailCase.residues.length)}`,
      );
      const inspection = inspectParentSnapshot(bytes, tailParent, current);
      expect(inspection.writerStamp).toBe(30);
      expect(inspection.packed.at(-1)).toBe(tailCase.trailingByte);
      expect(decodeSpecPlainDna(inspection.packed, tailCase.residues.length)).toBe(
        tailCase.residues,
      );
    }
  });

  it("keeps writer_stamp distinct while parent properties stay in tree and nested packets", () => {
    const configuredParent: MoleculeDocument = {
      ...parent,
      topology: "circular",
      strandedness: "single",
      methylation: { dam: true, dcm: true, ecoki: true },
    };
    const configuredHistory = historyFor(configuredParent, current);
    const bytes = requireOk(
      writeSnapgeneNativeHistoryDna(current, configuredHistory),
      "configured parent properties",
    );
    const blocks = readBlocks(bytes);
    const outerDna = blocks.find((block) => block.type === 0x00);
    expect(outerDna?.payload[0]).toBe(expectedFlags(current));
    expect(expectedFlags(configuredParent)).toBe(0x1d);
    const inspection = inspectParentSnapshot(bytes, configuredParent, current);
    expect(inspection.writerStamp).toBe(30);
    expect(inspection.writerStamp).not.toBe(expectedFlags(configuredParent));
    expect(inspection.treeXml).toContain(`strandedness="single"`);
    expect(inspection.treeXml).toContain(`circular="1"`);
    const nestedDna = inspection.innerBlocks.find((block) => block.type === 0x00);
    expect(nestedDna?.payload[0]).toBe(expectedFlags(configuredParent));
  });

  it("generates from current contents with two different parents without crosstalk", () => {
    const alternateParent = documentFor(ALTERNATE_PARENT_CASE, 0);
    const alternateHistory = historyFor(alternateParent, current);
    const first = writeSnapgeneNativeHistoryDna(current, history);
    const repeat = writeSnapgeneNativeHistoryDna(current, history);
    const alternate = writeSnapgeneNativeHistoryDna(current, alternateHistory);
    expect(first.ok).toBe(true);
    expect(repeat.ok).toBe(true);
    expect(alternate.ok).toBe(true);
    if (!first.ok || !repeat.ok || !alternate.ok) return;
    expect(repeat.value).toEqual(first.value);
    expect(alternate.value).not.toEqual(first.value);

    const firstBlocks = readBlocks(first.value);
    const alternateBlocks = readBlocks(alternate.value);
    for (const type of [0x09, 0x00, 0x0a, 0x05, 0x06]) {
      const firstPayload = firstBlocks.find((block) => block.type === type)?.payload;
      const alternatePayload = alternateBlocks.find((block) => block.type === type)?.payload;
      expect(firstPayload).toBeDefined();
      expect(alternatePayload).toEqual(firstPayload);
    }

    const firstSnapshot = inspectParentSnapshot(first.value, parent, current);
    const alternateSnapshot = inspectParentSnapshot(alternate.value, alternateParent, current);
    expect(firstSnapshot.treeXml).toContain(`name="${PARENT_CASE.name}"`);
    expect(alternateSnapshot.treeXml).toContain(`name="${ALTERNATE_PARENT_CASE.name}"`);
    expectXmlBlocks(
      firstSnapshot.innerBlocks,
      {
        feature: PARENT_CASE.featureName,
        primer: PARENT_CASE.primerName,
        notes: PARENT_CASE.description,
      },
      {
        feature: ALTERNATE_PARENT_CASE.featureName,
        primer: ALTERNATE_PARENT_CASE.primerName,
        notes: ALTERNATE_PARENT_CASE.description,
      },
    );
    expectXmlBlocks(
      alternateSnapshot.innerBlocks,
      {
        feature: ALTERNATE_PARENT_CASE.featureName,
        primer: ALTERNATE_PARENT_CASE.primerName,
        notes: ALTERNATE_PARENT_CASE.description,
      },
      {
        feature: PARENT_CASE.featureName,
        primer: PARENT_CASE.primerName,
        notes: PARENT_CASE.description,
      },
    );
  });

  it("reads the outer current document while snapshot bytes use the corrected profile", () => {
    const written = requireOk(writeSnapgeneNativeHistoryDna(current, history), "writer");
    const parsed = requireOk(
      parseSnapGeneDna(written, {
        documentId: DOCUMENT_ID,
        revision: current.revision,
        name: current.name,
      }),
      "parse current candidate",
    );
    expect(parsed.name).toBe(current.name);
    expect(parsed.residues).toBe(current.residues);
    expect(parsed.topology).toBe(current.topology);
    expect(parsed.strandedness).toBe(current.strandedness);
    expect(parsed.methylation).toEqual(current.methylation);
    expect(parsed.features.map((entry) => entry.name)).toEqual([CURRENT_CASE.featureName]);
    expect(parsed.primers.map((entry) => entry.name)).toEqual([CURRENT_CASE.primerName]);
    expect(parsed.metadata["properties"]).toMatchObject({
      description: CURRENT_CASE.description,
    });
    const inspection = inspectParentSnapshot(written, parent, current);
    expect(inspection.treeXml).toContain("<InputSummary/>");
    expect(inspection.treeXml).toContain(`resurrectable="1" operation="invalid"`);
    expect(inspection.writerStamp).toBe(30);
    expect(decodeSpecPlainDna(inspection.packed, parent.residues.length)).toBe(parent.residues);
  });
});

describe("native History writer profile refusals", () => {
  const parent = documentFor(PARENT_CASE, 0);
  const current = documentFor(CURRENT_CASE, 1);

  it("refuses a document that is not the current snapshot", () => {
    const history = historyFor(parent, current);
    const changed: MoleculeDocument = {
      ...current,
      residues: "ATGCGTACGTAGTC",
    };
    expectWriterFailure(changed, history, {
      code: "codec.history.native-write-unverified",
      path: "$.history.states[1].document",
    });
  });

  it("refuses a root label that native root nodes cannot carry separately", () => {
    const history = historyFor(parent, current);
    const relabeled: HistoryGraph = {
      ...history,
      events: history.events.map((event, index) =>
        index === 0 ? { ...event, operation: { ...event.operation, label: "Initial" } } : event,
      ),
    };
    expectWriterFailure(current, relabeled, {
      code: "codec.history.native-write-unverified",
      path: "$.history.events[0].operation.label",
    });
  });

  it("refuses a snapshot revision gap that native depth would rewrite", () => {
    const history = historyFor(parent, current);
    const bumpedDocument: MoleculeDocument = { ...current, revision: 2 };
    const bumped: HistoryGraph = {
      ...history,
      states: history.states.map((state, index) =>
        index === 1 && state.kind === "snapshot" && state.availability === "available"
          ? { ...state, revision: 2, document: { ...state.document, revision: 2 } }
          : state,
      ),
      events: history.events.map((event, index) =>
        index === 1 ? { ...event, revision: 2 } : event,
      ),
    };
    expectWriterFailure(bumpedDocument, bumped, {
      code: "codec.history.native-write-unverified",
      path: "$.history.states[1].revision",
    });
  });

  it("refuses branching and extra states outside the single-edge profile", () => {
    const history = historyFor(parent, current);
    const nextDocument: MoleculeDocument = {
      ...current,
      revision: 2,
      residues: "ATGCGTACGTAGTC",
    };
    const extended = appendSnapshotEvent(history, {
      inputDocument: current,
      outputDocument: nextDocument,
      label: "Second edit",
      parameters: {},
      clock: { nextId: (prefix: string): string => `${prefix}:hv04:extra` },
    });
    expectWriterFailure(nextDocument, extended, {
      code: "codec.history.native-write-unsupported",
      path: "$.history.states",
    });
  });

  it("refuses a valid forked History graph at the single-branch profile guard", () => {
    const side = documentFor(ALTERNATE_PARENT_CASE, 1);
    const forked = forkedHistoryFor(parent, side, current);
    expect(parseHistoryGraph(forked).ok).toBe(true);
    expect(forked.events[0]?.children).toEqual(["event:hv04:side", "event:hv04:current"]);
    expect(forked.events[1]?.parents).toEqual(["event:hv04:root"]);
    expect(forked.events[2]?.parents).toEqual(["event:hv04:root"]);
    const before = stableJson(forked);
    expectWriterFailure(current, forked, {
      code: "codec.history.native-write-unsupported",
      path: "$.history.branches",
      message: "Single-edge writer profile requires exactly 1 branch; received 2",
    });
    expect(stableJson(forked)).toBe(before);
  });

  it("refuses retained source packet metadata instead of passing it through", () => {
    const retainedParent: MoleculeDocument = {
      ...parent,
      metadata: {
        ...parent.metadata,
        snapgene: {
          format: "snapgene-dna",
          blockOrder: [
            {
              role: "raw",
              type: 0x07,
              payloadBase64: "AA==",
            },
          ],
        },
      },
    };
    const history = historyFor(retainedParent, current);
    expectWriterFailure(current, history, {
      code: "codec.history.native-write-unsupported",
      path: "$.history.states[0].document.metadata.snapgene",
    });
  });

  it("refuses opaque feature child XML records", () => {
    const opaqueFeature: Feature = {
      ...feature(CURRENT_CASE),
      metadata: {
        snapgene: {
          rawChildren: ["<Unknown/>"],
        },
      },
    };
    const opaqueCurrent: MoleculeDocument = {
      ...current,
      features: [opaqueFeature],
    };
    const history = historyFor(parent, opaqueCurrent);
    expectWriterFailure(opaqueCurrent, history, {
      code: "codec.history.native-write-unsupported",
      path: "$.history.states[1].document.features[0].metadata.snapgene.rawChildren",
    });
  });

  it("refuses event legacy blocks, unrecorded contributions and parameters", () => {
    const history = historyFor(parent, current);
    const withLegacy: HistoryGraph = {
      ...history,
      events: history.events.map((event, index) =>
        index === 1
          ? {
              ...event,
              legacyBlocks: [
                {
                  blockType: "opaque",
                  payload: {},
                  diagnostic: {
                    code: "test.opaque",
                    path: "$",
                    message: "opaque",
                    severity: "warning" as const,
                  },
                },
              ],
            }
          : event,
      ),
    };
    expectWriterFailure(current, withLegacy, {
      code: "codec.history.native-write-unsupported",
      path: "$.history.events[1].legacyBlocks",
    });

    const withContribution: HistoryGraph = {
      ...history,
      events: history.events.map((event, index) =>
        index === 1
          ? {
              ...event,
              inputs: event.inputs.map((input) => ({
                ...input,
                contribution: { kind: "unknown" as const, raw: { manipulation: "test" } },
              })),
            }
          : event,
      ),
    };
    expectWriterFailure(current, withContribution, {
      code: "codec.history.native-write-unsupported",
      path: "$.history.events[1].inputs[0].contribution",
    });

    const withParameters: HistoryGraph = {
      ...history,
      events: history.events.map((event, index) =>
        index === 1
          ? { ...event, operation: { ...event.operation, parameters: { test: 1 } } }
          : event,
      ),
    };
    expectWriterFailure(current, withParameters, {
      code: "codec.history.native-write-unverified",
      path: "$.history.events[1].operation.parameters",
    });
  });

  it("refuses unrepresentable primer state fields and ambiguous residues", () => {
    const phosphorylatedPrimer: Primer = {
      ...primer(CURRENT_CASE),
      phosphorylated5Prime: true,
    };
    const phosphorylated: MoleculeDocument = {
      ...current,
      primers: [phosphorylatedPrimer],
    };
    expectWriterFailure(phosphorylated, historyFor(parent, phosphorylated), {
      code: "codec.history.native-write-unverified",
      path: "$.history.states[1].document.primers[0].phosphorylated5Prime",
    });

    const ambiguous: MoleculeDocument = { ...current, residues: "ATGCGTACGTAGTN" };
    expectWriterFailure(ambiguous, historyFor(parent, ambiguous), {
      code: "codec.history.native-write-unsupported",
      path: "$.history.states[1].document.residues",
    });
  });

  it("rejects schema v1 History through existing v2 validation", () => {
    const history = historyFor(parent, current);
    const legacy = { ...history, schemaVersion: 1 } as unknown as HistoryGraph;
    expectWriterFailure(current, legacy, {
      code: "schema.unsupported-version",
      path: "$.history.schemaVersion",
    });
  });
});

describe("opt-in private reference candidate harness", () => {
  it("creates no output or directories when the output directory is unset", () => {
    const before = readdirSync(process.cwd()).sort();
    withOutputEnv(undefined, () => {
      expect(emitPrivateWriterHarness()).toBeNull();
    });
    withOutputEnv("   ", () => {
      expect(emitPrivateWriterHarness()).toBeNull();
    });
    expect(readdirSync(process.cwd()).sort()).toEqual(before);
  });

  it("refuses an output directory inside the checkout without writing", () => {
    const before = readdirSync(REPOSITORY_ROOT).sort();
    withOutputEnv(REPOSITORY_ROOT, () => {
      expect(() => emitPrivateWriterHarness()).toThrow(/outside the checkout/u);
    });
    expect(readdirSync(REPOSITORY_ROOT).sort()).toEqual(before);
  });

  it("emits exactly two candidates and a manifest into an explicit external directory", () => {
    const target = harnessOutputTarget();
    try {
      const manifest = withOutputEnv(target.directory, () => {
        const emitted = requireValue(emitPrivateWriterHarness(), "expected harness manifest");
        verifyHarnessOutput(target.directory, emitted);
        return emitted;
      });
      expect(manifest.candidates.map((candidate) => candidate.filename)).toEqual(
        HARNESS_CANDIDATES.map((candidate) => candidate.filename),
      );
    } finally {
      target.cleanup();
    }
  });
});

describe("test-only writer export boundary", () => {
  it("is not re-exported by the formats package entry point", () => {
    const entry = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    expect(entry).not.toContain("history-snapgene-writer");
    expect(entry).not.toContain("writeSnapgeneNativeHistoryDna");
  });
});
