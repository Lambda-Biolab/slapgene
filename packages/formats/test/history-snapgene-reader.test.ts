import { compress, initWasmSync } from "lzma-wasm";
import { describe, expect, it } from "vitest";

import {
  parseHistoryGraph,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type JsonValue,
  type MoleculeDocument,
} from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { FORMAT_LIMITS } from "../src/limits.js";
import { parseSnapGeneDna } from "../src/snapgene.js";
import { buildDnaFile, cookieBlock, dnaBlock, featuresXml, tlv } from "./helpers/fixtures.js";

initWasmSync();

const DOCUMENT_ID = "native-history-doc";

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function uint32(value: number): Uint8Array {
  const output = new Uint8Array(4);
  new DataView(output.buffer).setUint32(0, value, false);
  return output;
}

function encodeXz(data: string | Uint8Array): Uint8Array {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return compress(bytes, { format: "xz", level: 6 });
}

function xzWithDictionaryProperty(stream: Uint8Array, property: number): Uint8Array {
  const copy = stream.slice();
  if (copy[12] !== 0x02 || copy[13] !== 0x00 || copy[14] !== 0x21 || copy[15] !== 0x01) {
    throw new Error("Unexpected XZ block header layout");
  }
  copy[16] = property;
  return copy;
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function attributes(values: Readonly<Record<string, string>>): string {
  return Object.entries(values)
    .map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`)
    .join("");
}

function nodeXml(
  nodeAttributes: Readonly<Record<string, string>>,
  children: readonly string[] = [],
): string {
  const open = `<Node${attributes(nodeAttributes)}>`;
  if (children.length === 0) return `${open}</Node>`;
  return `${open}${children.join("")}</Node>`;
}

function inputSummaryXml(values: Readonly<Record<string, string>>): string {
  return `<InputSummary${attributes(values)}/>`;
}

function featureBlock(name: string): Uint8Array {
  return tlv(
    0x0a,
    featuresXml(
      `<Feature recentID="1" name="${escapeAttribute(name)}" type="misc_feature" directionality="1"><Segment range="1-3" color="#112233" type="standard"/></Feature>`,
    ),
  );
}

function invalidFeatureRangeBlock(): Uint8Array {
  return tlv(
    0x0a,
    featuresXml(
      '<Feature recentID="1" name="Broken feature" type="misc_feature" directionality="1"><Segment range="5-4" color="#112233" type="standard"/></Feature>',
    ),
  );
}

const PACKED_BASE_CODES: Readonly<Record<string, number>> = Object.freeze({
  G: 0,
  A: 1,
  T: 2,
  C: 3,
});

function packResidues(residues: string): Uint8Array {
  const bytes = new Uint8Array(Math.ceil(residues.length / 4));
  for (let index = 0; index < bytes.length; index += 1) {
    const chunkLength = Math.min(4, residues.length - index * 4);
    let byte = 0;
    for (let slot = 0; slot < chunkLength; slot += 1) {
      const base = residues.charAt(index * 4 + slot);
      byte |= (PACKED_BASE_CODES[base] ?? 0) << ((chunkLength - 1 - slot) * 2);
    }
    bytes[index] = byte;
  }
  return bytes;
}

interface LowercaseRangeSpec {
  readonly start: number;
  readonly end: number;
}

interface NodeSnapshotSpec {
  readonly nodeId: number;
  readonly residues: string;
  readonly writerStamp?: number;
  readonly innerBlocks: readonly Uint8Array[];
  readonly version?: number;
  readonly compressed?: Uint8Array;
  readonly lowercaseRanges?: readonly LowercaseRangeSpec[];
}

function encodeLowercaseRanges(ranges: readonly LowercaseRangeSpec[]): Uint8Array {
  return concat(ranges.map((range) => concat([uint32(range.start), uint32(range.end)])));
}

function encodeNodePacket(spec: NodeSnapshotSpec): Uint8Array {
  const compressed = spec.compressed ?? encodeXz(concat(spec.innerBlocks));
  const packed = packResidues(spec.residues);
  const lowercaseRanges = spec.lowercaseRanges ?? [];
  const region = concat([
    uint32(1),
    uint32(lowercaseRanges.length),
    new Uint8Array([1]),
    uint32(spec.residues.length),
    packed,
    encodeLowercaseRanges(lowercaseRanges),
    new Uint8Array([0x1e]),
    uint32(compressed.length),
  ]);
  const header = concat([
    uint32(spec.nodeId),
    new Uint8Array([spec.version ?? 1]),
    uint32(region.length),
    uint32(spec.residues.length),
    new Uint8Array([spec.writerStamp ?? 30]),
  ]);
  return concat([header, region, compressed]);
}

function nativeFileWithPackets(
  currentResidues: string,
  treePacket: Uint8Array,
  nodePackets: readonly Uint8Array[],
  cookie = cookieBlock(),
): Uint8Array {
  return buildDnaFile([
    cookie,
    dnaBlock(0x02, currentResidues),
    tlv(0x07, treePacket),
    ...nodePackets.map((packet) => tlv(0x0b, packet)),
  ]);
}

function nativeFile(
  currentResidues: string,
  treeXmlText: string,
  snapshots: readonly NodeSnapshotSpec[],
): Uint8Array {
  return nativeFileWithPackets(
    currentResidues,
    encodeXz(treeXmlText),
    snapshots.map(encodeNodePacket),
  );
}

function compactSnapshotSpanValue(
  residues: string,
  writerStamp = 30,
  lowercaseRanges: readonly LowercaseRangeSpec[] = [],
): Uint8Array {
  return concat([
    uint32(residues.length),
    new Uint8Array([writerStamp]),
    uint32(1),
    uint32(lowercaseRanges.length),
    new Uint8Array([1]),
    uint32(residues.length),
    packResidues(residues),
    encodeLowercaseRanges(lowercaseRanges),
  ]);
}

function compactNodePacket(
  nodeId: number,
  residues: string,
  writerStamp = 30,
  trailingSpans: readonly Uint8Array[] = [],
  lowercaseRanges: readonly LowercaseRangeSpec[] = [],
): Uint8Array {
  return concat([
    uint32(nodeId),
    tlv(1, compactSnapshotSpanValue(residues, writerStamp, lowercaseRanges)),
    ...trailingSpans,
  ]);
}

function modifierNodePacket(
  nodeId: number,
  manipulationXml: string,
  trailingSpans: readonly Uint8Array[] = [],
): Uint8Array {
  return concat([uint32(nodeId), tlv(29, encodeXz(manipulationXml)), ...trailingSpans]);
}

function cookieBlockWithExportVersion(exportVersion: number): Uint8Array {
  const payload = new Uint8Array(14);
  payload.set(new TextEncoder().encode("SnapGene"), 0);
  const view = new DataView(payload.buffer);
  view.setUint16(8, 1, false);
  view.setUint16(10, exportVersion, false);
  view.setUint16(12, 19, false);
  return tlv(0x09, payload);
}

function parseDocument(bytes: Uint8Array, revision = 0): MoleculeDocument {
  const parsed = parseSnapGeneDna(bytes, {
    documentId: DOCUMENT_ID,
    revision,
    name: "Native history",
  });
  if (!parsed.ok) {
    throw new Error(
      parsed.diagnostics.map((entry) => `${entry.code}: ${entry.message}`).join("; "),
    );
  }
  return parsed.value;
}

function formatDiagnosticMessages(result: {
  readonly diagnostics: readonly {
    readonly code: string;
    readonly path: string;
    readonly message: string;
  }[];
}): string {
  return result.diagnostics
    .map((entry) => `${entry.code} at ${entry.path}: ${entry.message}`)
    .join(" | ");
}

function findState(graph: HistoryGraph, stateId: string): HistoryState {
  const state = graph.states.find((candidate) => candidate.stateId === stateId);
  if (state === undefined) throw new Error(`missing state ${stateId}`);
  return state;
}

function findEvent(graph: HistoryGraph, eventId: string): HistoryEvent {
  const event = graph.events.find((candidate) => candidate.id === eventId);
  if (event === undefined) throw new Error(`missing event ${eventId}`);
  return event;
}

function availableSnapshot(
  state: HistoryState,
): Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "available" }> {
  if (state.kind !== "snapshot" || state.availability !== "available") {
    throw new Error(`expected available snapshot, found ${state.kind}`);
  }
  return state;
}

function unavailableSnapshot(
  state: HistoryState,
): Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "unavailable" }> {
  if (state.kind !== "snapshot" || state.availability !== "unavailable") {
    throw new Error(`expected unavailable snapshot, found ${state.kind}`);
  }
  return state;
}

function expectSupportedStates(graph: HistoryGraph): void {
  const source = availableSnapshot(findState(graph, stateId(0)));
  expect(source.revision).toBe(0);
  expect(source.document.residues).toBe(SOURCE_RESIDUES);
  expect(source.document.topology).toBe("circular");
  expect(source.document.name).toBe("Shared Source.dna");
  expect(source.document.features.map((feature) => feature.name)).toEqual(["Source feature"]);
  expect(availableSnapshot(findState(graph, stateId(1))).revision).toBe(1);
  expect(availableSnapshot(findState(graph, stateId(2))).revision).toBe(1);
  const current = availableSnapshot(findState(graph, stateId(4)));
  expect(current.revision).toBe(2);
  expect(current.document.residues).toBe(CURRENT_RESIDUES);
}

function expectSupportedEvents(graph: HistoryGraph): void {
  const sourceEvent = findEvent(graph, eventId(0));
  expect(sourceEvent.operation.label).toBe("Shared Source.dna");
  expect(sourceEvent.operation.execution).toEqual({ kind: "root" });
  expect(sourceEvent.parents).toEqual([]);
  expect(sourceEvent.inputs).toEqual([]);
  expect(sourceEvent.author).toBeNull();
  expect(sourceEvent.timestamp).toBeNull();
  expect(sourceEvent.children).toEqual([eventId(1), eventId(2)]);

  const oneEvent = findEvent(graph, eventId(1));
  expect(oneEvent.operation.label).toBe("amplifyFragment");
  expect(oneEvent.operation.execution.kind).toBe("unavailable");
  expect(oneEvent.parents).toEqual([eventId(0)]);
  expect(oneEvent.children).toEqual([eventId(4)]);
  expect(oneEvent.operation.parameters).toMatchObject({
    snapgene: {
      oligos: [{ name: "One.FOR", sequence: "ATGC" }],
      parameters: [{ name: "polymerase", val: "test polymerase" }],
    },
  });
  expect(oneEvent.inputs).toHaveLength(1);
  expect(oneEvent.inputs[0]).toMatchObject({
    stateId: stateId(0),
    sourceId: "snapgene:native:source:0",
    revision: 0,
    role: null,
    contribution: {
      kind: "unknown",
      raw: { manipulation: "amplify", val1: "0", val2: "11" },
    },
  });

  const rootEvent = findEvent(graph, eventId(4));
  expect(rootEvent.operation.label).toBe("gibsonAssembly");
  expect(rootEvent.parents).toEqual([eventId(1), eventId(2)]);
  expect(rootEvent.children).toEqual([]);
  expect(rootEvent.inputs.map((input) => input.stateId)).toEqual([
    stateId(1),
    stateId(2),
    stateId(1),
  ]);
  expect(rootEvent.inputs.map((input) => input.occurrenceId)).toEqual([
    "snapgene:native:occurrence:4:0:1",
    "snapgene:native:occurrence:4:1:2",
    "snapgene:native:occurrence:4:2:1",
  ]);
  expect(new Set(rootEvent.inputs.map((input) => input.occurrenceId)).size).toBe(3);
  expect(rootEvent.inputs.map((input) => input.revision)).toEqual([1, 1, 1]);
  expect(rootEvent.inputs.every((input) => input.contribution?.kind === "unknown")).toBe(true);
}

function stateId(nodeId: number): string {
  return `snapgene:native:state:${String(nodeId)}`;
}

function eventId(nodeId: number): string {
  return `snapgene:native:event:${String(nodeId)}`;
}

const SOURCE_RESIDUES = "GATTACAGATTACA";
const ONE_RESIDUES = "ATGCGTACGTAG";
const TWO_RESIDUES = "TTGCAATGCC";
const CURRENT_RESIDUES = "ATGCGTACGTAGTTGCAATGCC";

function sourceNodeXml(): string {
  return nodeXml({
    name: "Shared Source.dna",
    type: "DNA",
    seqLen: String(SOURCE_RESIDUES.length),
    strandedness: "double",
    ID: "0",
    circular: "1",
    operation: "invalid",
    customMapLabel: "Source",
  });
}

function oneNodeXml(): string {
  return nodeXml(
    {
      name: "Input One.dna",
      type: "DNA",
      seqLen: String(ONE_RESIDUES.length),
      strandedness: "double",
      ID: "1",
      circular: "0",
      operation: "amplifyFragment",
    },
    [
      inputSummaryXml({ manipulation: "amplify", val1: "0", val2: "11" }),
      '<Oligo name="One.FOR" sequence="ATGC"/>',
      '<Parameter name="polymerase" val="test polymerase"/>',
      sourceNodeXml(),
    ],
  );
}

function twoNodeXml(): string {
  return nodeXml(
    {
      name: "Input Two.dna",
      type: "DNA",
      seqLen: String(TWO_RESIDUES.length),
      strandedness: "double",
      ID: "2",
      circular: "0",
      operation: "amplifyFragment",
    },
    [inputSummaryXml({ manipulation: "amplify", val1: "0", val2: "9" }), sourceNodeXml()],
  );
}

function supportedTreeXml(): string {
  return `<HistoryTree>${nodeXml(
    {
      name: "Product.dna",
      type: "DNA",
      seqLen: String(CURRENT_RESIDUES.length),
      strandedness: "double",
      ID: "4",
      circular: "0",
      operation: "gibsonAssembly",
    },
    [
      inputSummaryXml({ manipulation: "overlapAndInsert", val1: "0", val2: "2" }),
      inputSummaryXml({ manipulation: "overlapAndInsert", val1: "0", val2: "3" }),
      inputSummaryXml({ manipulation: "overlapAndInsert", val1: "0", val2: "4" }),
      oneNodeXml(),
      twoNodeXml(),
      oneNodeXml(),
    ],
  )}</HistoryTree>`;
}

function supportedSnapshots(): readonly NodeSnapshotSpec[] {
  return [
    {
      nodeId: 0,
      residues: SOURCE_RESIDUES,
      writerStamp: 30,
      innerBlocks: [featureBlock("Source feature")],
    },
    {
      nodeId: 1,
      residues: ONE_RESIDUES,
      writerStamp: 30,
      innerBlocks: [featureBlock("One feature")],
    },
    {
      nodeId: 2,
      residues: TWO_RESIDUES,
      writerStamp: 30,
      innerBlocks: [featureBlock("Two feature")],
    },
  ];
}

function simpleTreeXml(options: {
  readonly rootSeqLen?: string;
  readonly childNode?: string;
  readonly rootId?: string;
}): string {
  const child =
    options.childNode ??
    nodeXml({
      name: "Leaf.dna",
      type: "DNA",
      seqLen: String(SOURCE_RESIDUES.length),
      strandedness: "double",
      ID: "0",
      circular: "0",
      operation: "invalid",
    });
  return `<HistoryTree>${nodeXml(
    {
      name: "Product.dna",
      type: "DNA",
      seqLen: options.rootSeqLen ?? String(CURRENT_RESIDUES.length),
      strandedness: "double",
      ID: options.rootId ?? "4",
      circular: "0",
      operation: "gibsonAssembly",
    },
    [child],
  )}</HistoryTree>`;
}

function twoLevelTreeXml(): string {
  const leaf = nodeXml({
    name: "Leaf.dna",
    type: "DNA",
    seqLen: String(SOURCE_RESIDUES.length),
    strandedness: "double",
    ID: "0",
    circular: "0",
    operation: "invalid",
  });
  const middle = nodeXml(
    {
      name: "Middle.dna",
      type: "DNA",
      seqLen: String(ONE_RESIDUES.length),
      strandedness: "double",
      ID: "1",
      circular: "0",
      operation: "amplifyFragment",
    },
    [inputSummaryXml({ manipulation: "amplify", val1: "0", val2: "11" }), leaf],
  );
  return simpleTreeXml({ childNode: middle });
}

function leafSnapshot(overrides: Partial<NodeSnapshotSpec> = {}): NodeSnapshotSpec {
  return {
    nodeId: 0,
    residues: SOURCE_RESIDUES,
    writerStamp: 30,
    innerBlocks: [featureBlock("Leaf feature")],
    ...overrides,
  };
}

describe("native SnapGene History reader", () => {
  it("returns a successful null when no History packets are retained", () => {
    const plain = parseDocument(buildDnaFile([cookieBlock(), dnaBlock(0x02, "ATGCGTACGT")]));
    const result = decodeSnapgeneNativeDocumentHistory(plain);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toBeNull();
    expect(result.diagnostics).toEqual([]);
  });

  it("decodes a branching multi-input tree into a validated History v2 graph", () => {
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, supportedTreeXml(), supportedSnapshots()),
      2,
    );
    const result = decodeSnapgeneNativeDocumentHistory(base, { branchName: "Assembly branch" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(parseHistoryGraph(graph).ok).toBe(true);
    expect(graph.schemaVersion).toBe(2);
    expect(graph.documentId).toBe(DOCUMENT_ID);
    expect(graph.currentEventId).toBe(eventId(4));
    expect(graph.currentStateId).toBe(stateId(4));
    expect(graph.branches).toEqual([
      {
        id: "snapgene:native:history:branch",
        name: "Assembly branch",
        headEventId: eventId(4),
        createdAt: null,
      },
    ]);
    expect(result.diagnostics.every((entry) => entry.severity === "warning")).toBe(true);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-revision-derived",
    );
    const snapgene = base.metadata["snapgene"] as Record<string, unknown>;
    const blockOrder = snapgene["blockOrder"] as readonly { readonly type?: number }[];
    expect(blockOrder.filter((entry) => entry.type === 0x07 || entry.type === 0x0b)).toHaveLength(
      4,
    );
    expectSupportedStates(graph);
    expectSupportedEvents(graph);
  });

  it("preserves unknown tree attributes and elements in event metadata", () => {
    const leaf = nodeXml({
      name: "Leaf.dna",
      type: "DNA",
      seqLen: String(SOURCE_RESIDUES.length),
      strandedness: "double",
      ID: "0",
      circular: "0",
      operation: "invalid",
    });
    const tree = `<HistoryTree>${nodeXml(
      {
        name: "Product.dna",
        type: "DNA",
        seqLen: String(CURRENT_RESIDUES.length),
        strandedness: "double",
        ID: "4",
        circular: "0",
        operation: "gibsonAssembly",
        customAttribute: "kept",
      },
      [
        inputSummaryXml({ manipulation: "overlapAndInsert", val1: "0", val2: "2" }),
        '<Mystery flag="1">kept</Mystery>',
        leaf,
      ],
    )}</HistoryTree>`;
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, tree, [leafSnapshot()]));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const rootEvent = findEvent(graph, eventId(4));
    expect(rootEvent.operation.parameters).toMatchObject({
      snapgene: { attributes: { customAttribute: "kept" } },
    });
    expect(rootEvent.legacyBlocks).toHaveLength(1);
    expect(rootEvent.legacyBlocks[0]).toMatchObject({
      blockType: "snapgene-native-history-tree-element",
      payload: {
        nodeId: 4,
        name: "Mystery",
        xml: '<Mystery flag="1">kept</Mystery>',
      },
    });
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-unknown-attribute",
    );
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-unknown-tree-element",
    );
  });

  it("preserves Features, Primers and HistoryColors sections as ordered opaque legacy blocks", () => {
    const tree = `<HistoryTree>${nodeXml(
      {
        name: "Product.dna",
        type: "DNA",
        seqLen: String(CURRENT_RESIDUES.length),
        strandedness: "double",
        ID: "4",
        circular: "0",
        operation: "gibsonAssembly",
      },
      [
        '<Features nextValidID="3" customFlag="keep"><Feature name="first" type="misc_feature"/><Feature name="second"/></Features>',
        '<Mystery flag="1">opaque</Mystery>',
        '<Features><Feature name="third"/></Features>',
        '<Primers customAttr="kept"><Primer name="primer" custom="x"/></Primers>',
        '<HistoryColors><Color name="Custom" value="#112233"/></HistoryColors>',
      ],
    )}</HistoryTree>`;
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, tree, []));
    const rawMetadataBefore = JSON.stringify(base.metadata["snapgene"]);
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(parseHistoryGraph(graph).ok).toBe(true);
    const rootEvent = findEvent(graph, eventId(4));
    expect(rootEvent.legacyBlocks.map((block) => block.blockType)).toEqual([
      "snapgene-native-history-tree-section",
      "snapgene-native-history-tree-element",
      "snapgene-native-history-tree-section",
      "snapgene-native-history-tree-section",
      "snapgene-native-history-tree-section",
    ]);
    expect(
      rootEvent.legacyBlocks
        .filter((block) => block.blockType === "snapgene-native-history-tree-section")
        .map((block) => block.payload),
    ).toMatchObject([
      {
        nodeId: 4,
        order: 0,
        section: "Features",
        element: "Features",
        name: "Features",
        attributes: { nextValidID: "3", customFlag: "keep" },
        xml: '<Features nextValidID="3" customFlag="keep"><Feature name="first" type="misc_feature"/><Feature name="second"/></Features>',
      },
      {
        nodeId: 4,
        order: 2,
        section: "Features",
        element: "Features",
        name: "Features",
        attributes: {},
        xml: '<Features><Feature name="third"/></Features>',
      },
      {
        nodeId: 4,
        order: 3,
        section: "Primers",
        element: "Primers",
        name: "Primers",
        attributes: { customAttr: "kept" },
        xml: '<Primers customAttr="kept"><Primer name="primer" custom="x"/></Primers>',
      },
      {
        nodeId: 4,
        order: 4,
        section: "HistoryColors",
        element: "HistoryColors",
        name: "HistoryColors",
        attributes: {},
        xml: '<HistoryColors><Color name="Custom" value="#112233"/></HistoryColors>',
      },
    ]);
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-tree-section-unrepresented",
      path: "$.history.tree",
      message:
        "History tree sections Features, HistoryColors, Primers are not represented in the History v2 graph; each occurrence is preserved verbatim in event legacy blocks and raw packets remain in document metadata",
      severity: "warning",
    });
    const sectionWarnings = result.diagnostics.filter(
      (entry) => entry.code === "codec.history.native-tree-section-preserved",
    );
    expect(sectionWarnings.map((entry) => entry.path)).toEqual([
      "$.history.tree.nodes[4].children[0]",
      "$.history.tree.nodes[4].children[2]",
      "$.history.tree.nodes[4].children[3]",
      "$.history.tree.nodes[4].children[4]",
    ]);
    expect(sectionWarnings.map((entry) => entry.message)).toEqual([
      "History tree section <Features> is not represented in the History v2 graph and is preserved verbatim as an opaque legacy block without interpreting its contents",
      "History tree section <Features> is not represented in the History v2 graph and is preserved verbatim as an opaque legacy block without interpreting its contents",
      "History tree section <Primers> is not represented in the History v2 graph and is preserved verbatim as an opaque legacy block without interpreting its contents",
      "History tree section <HistoryColors> is not represented in the History v2 graph and is preserved verbatim as an opaque legacy block without interpreting its contents",
    ]);
    const currentState = availableSnapshot(findState(graph, stateId(4)));
    expect(currentState.document.features).toEqual([]);
    expect(currentState.document.primers).toEqual([]);
    expect(rootEvent.operation.execution).toEqual({ kind: "root" });
    expect(JSON.stringify(currentState.document)).not.toContain("first");
    expect(JSON.stringify(rootEvent.operation.parameters)).not.toContain("#112233");
    expect(JSON.stringify(base.metadata["snapgene"])).toBe(rawMetadataBefore);
  });

  it("keeps paired InputSummary contributions unknown and preserves sections per event", () => {
    const tree = `<HistoryTree>${nodeXml(
      {
        name: "Product.dna",
        type: "DNA",
        seqLen: String(CURRENT_RESIDUES.length),
        strandedness: "double",
        ID: "4",
        circular: "0",
        operation: "gibsonAssembly",
      },
      [
        '<Features><Feature name="not-a-real-feature"/></Features>',
        inputSummaryXml({ manipulation: "gibsonAssembly", val1: "0", val2: "2" }),
        nodeXml(
          {
            name: "Shared Source.dna",
            type: "DNA",
            seqLen: String(SOURCE_RESIDUES.length),
            strandedness: "double",
            ID: "0",
            circular: "1",
            operation: "invalid",
          },
          ['<Primers><Primer name="not-a-real-primer"/></Primers>'],
        ),
      ],
    )}</HistoryTree>`;
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, tree, [leafSnapshot()]));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(parseHistoryGraph(graph).ok).toBe(true);
    const rootEvent = findEvent(graph, eventId(4));
    expect(rootEvent.inputs).toEqual([
      expect.objectContaining({
        stateId: stateId(0),
        contribution: {
          kind: "unknown",
          raw: { manipulation: "gibsonAssembly", val1: "0", val2: "2" },
        },
      }),
    ]);
    expect(rootEvent.legacyBlocks).toHaveLength(1);
    expect(rootEvent.legacyBlocks[0]).toMatchObject({
      blockType: "snapgene-native-history-tree-section",
      payload: { nodeId: 4, order: 0, section: "Features" },
    });
    const leafEvent = findEvent(graph, eventId(0));
    expect(leafEvent.legacyBlocks).toHaveLength(1);
    expect(leafEvent.legacyBlocks[0]).toMatchObject({
      blockType: "snapgene-native-history-tree-section",
      payload: { nodeId: 0, order: 0, section: "Primers" },
    });
    expect(availableSnapshot(findState(graph, stateId(4))).document.primers).toEqual([]);
  });

  it("warns on unpaired InputSummary records without fabricating contributions", () => {
    const tree = `<HistoryTree>${nodeXml(
      {
        name: "Product.dna",
        type: "DNA",
        seqLen: String(CURRENT_RESIDUES.length),
        strandedness: "double",
        ID: "4",
        circular: "0",
        operation: "gibsonAssembly",
      },
      [
        inputSummaryXml({ manipulation: "gibsonAssembly", val1: "0", val2: "2" }),
        inputSummaryXml({ manipulation: "gibsonAssembly", val1: "0", val2: "3" }),
        nodeXml({
          name: "Shared Source.dna",
          type: "DNA",
          seqLen: String(SOURCE_RESIDUES.length),
          strandedness: "double",
          ID: "0",
          circular: "1",
          operation: "invalid",
        }),
      ],
    )}</HistoryTree>`;
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, tree, [leafSnapshot()]));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const rootEvent = findEvent(graph, eventId(4));
    expect(rootEvent.inputs[0]?.contribution).toBeNull();
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-input-summary-mismatch",
      path: "$.history.tree.nodes[4]",
      message:
        "History node has 1 input nodes and 2 InputSummary elements; summaries are preserved as operation parameters and contributions are unrecorded",
      severity: "warning",
    });
  });

  it("refuses malformed XML in an unrepresented section without emitting legacy blocks", () => {
    const tree = `<HistoryTree>${nodeXml(
      {
        name: "Product.dna",
        type: "DNA",
        seqLen: String(CURRENT_RESIDUES.length),
        strandedness: "double",
        ID: "4",
        circular: "0",
        operation: "gibsonAssembly",
      },
      ['<Features><Feature name="broken"</Features>'],
    )}</HistoryTree>`;
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, tree, []));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-malformed",
    );
    expect(
      result.diagnostics.some((entry) =>
        entry.message.startsWith("History tree XML could not be parsed"),
      ),
    ).toBe(true);
  });

  it("refuses an oversized tree containing an unrepresented section", () => {
    const section = `<Features>${"A".repeat(FORMAT_LIMITS.maxXmlBytes)}</Features>`;
    const tree = `<HistoryTree>${nodeXml(
      {
        name: "Product.dna",
        type: "DNA",
        seqLen: String(CURRENT_RESIDUES.length),
        strandedness: "double",
        ID: "4",
        circular: "0",
        operation: "gibsonAssembly",
      },
      [section],
    )}</HistoryTree>`;
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, tree, []));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-too-large",
    );
    expect(
      result.diagnostics.some((entry) =>
        entry.message.includes(`the limit is ${String(FORMAT_LIMITS.maxXmlBytes)}`),
      ),
    ).toBe(true);
  });

  it("refuses multiple root nodes and multiple tree packets instead of choosing one", () => {
    const rootAttributes = {
      type: "DNA",
      seqLen: String(CURRENT_RESIDUES.length),
      strandedness: "double",
      circular: "0",
      operation: "gibsonAssembly",
    } as const;
    const multiRootTree = `<HistoryTree>${nodeXml({ ...rootAttributes, ID: "4" })}${nodeXml({
      ...rootAttributes,
      ID: "5",
    })}</HistoryTree>`;
    const multiRootBase = parseDocument(nativeFile(CURRENT_RESIDUES, multiRootTree, []));
    const multiRootResult = decodeSnapgeneNativeDocumentHistory(multiRootBase);
    expect(multiRootResult.ok).toBe(false);
    if (multiRootResult.ok) return;
    expect(multiRootResult.diagnostics).toContainEqual({
      code: "codec.history.native-unsupported",
      path: "$.history.tree",
      message: "History tree has 2 root nodes; only a single current product root is supported",
      severity: "error",
    });
    const treePacket = encodeXz(simpleTreeXml({}));
    const twoTreeBase = parseDocument(
      buildDnaFile([
        cookieBlock(),
        dnaBlock(0x02, CURRENT_RESIDUES),
        tlv(0x07, treePacket),
        tlv(0x07, treePacket),
      ]),
    );
    const twoTreeResult = decodeSnapgeneNativeDocumentHistory(twoTreeBase);
    expect(twoTreeResult.ok).toBe(false);
    if (twoTreeResult.ok) return;
    expect(twoTreeResult.diagnostics).toContainEqual({
      code: "codec.history.native-unsupported",
      path: "$.metadata.snapgene.blockOrder",
      message: "Document retains 2 0x07 history tree packets; only one native tree is supported",
      severity: "error",
    });
  });

  it("keeps a snapshot annotation parser warning anchored under the snapshot path", () => {
    const snapshotWithFeatureWarning = leafSnapshot({
      innerBlocks: [
        tlv(
          0x0a,
          featuresXml(
            '<Feature recentID="1" name="Leaf feature" type="misc_feature" directionality="1" custom="kept"><Segment range="1-3" color="#112233" type="standard"/></Feature>',
          ),
        ),
      ],
    });
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [snapshotWithFeatureWarning]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).not.toBeNull();
    expect(
      result.diagnostics.find((entry) =>
        entry.message.includes("Unknown Feature attributes retained: custom"),
      ),
    ).toEqual({
      code: "codec.dna.feature-attribute-unknown",
      path: "$.history.tree.nodes[0].snapshot.features.Feature[0]",
      message: "Unknown Feature attributes retained: custom",
      severity: "warning",
    });
  });

  it("records a missing non-root snapshot as an unavailable v2 state with a warning", () => {
    const leaf = nodeXml({
      name: "Leaf.dna",
      type: "DNA",
      seqLen: String(SOURCE_RESIDUES.length),
      strandedness: "double",
      ID: "0",
      circular: "0",
      operation: "invalid",
    });
    const middle = nodeXml(
      {
        name: "Middle.dna",
        type: "DNA",
        seqLen: String(ONE_RESIDUES.length),
        strandedness: "double",
        ID: "1",
        circular: "0",
        operation: "amplifyFragment",
      },
      [inputSummaryXml({ manipulation: "amplify", val1: "0", val2: "11" }), leaf],
    );
    const treeXmlText = simpleTreeXml({ childNode: middle });
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, treeXmlText, [
        {
          nodeId: 0,
          residues: SOURCE_RESIDUES,
          writerStamp: 30,
          innerBlocks: [featureBlock("Leaf feature")],
        },
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(parseHistoryGraph(graph).ok).toBe(true);
    const middleState = unavailableSnapshot(findState(graph, stateId(1)));
    expect(middleState.reason).toContain("No 0x0B snapshot packet");
    expect(
      result.diagnostics.some(
        (entry) =>
          entry.code === "codec.history.native-snapshot-unavailable" &&
          entry.severity === "warning",
      ),
    ).toBe(true);
    const middleEvent = findEvent(graph, eventId(1));
    expect(middleEvent.parents).toEqual([eventId(0)]);
    expect(middleEvent.inputs.map((input) => input.stateId)).toEqual([stateId(0)]);
    const rootEvent = findEvent(graph, eventId(4));
    expect(rootEvent.inputs.map((input) => input.stateId)).toEqual([stateId(1)]);
  });

  it("degrades a corrupt non-root snapshot to unavailable instead of dropping the tree", () => {
    const treeXmlText = simpleTreeXml({
      childNode: nodeXml(
        {
          name: "Middle.dna",
          type: "DNA",
          seqLen: String(ONE_RESIDUES.length),
          strandedness: "double",
          ID: "1",
          circular: "0",
          operation: "amplifyFragment",
        },
        [
          inputSummaryXml({ manipulation: "amplify", val1: "0", val2: "11" }),
          nodeXml({
            name: "Leaf.dna",
            type: "DNA",
            seqLen: String(SOURCE_RESIDUES.length),
            strandedness: "double",
            ID: "0",
            circular: "0",
            operation: "invalid",
          }),
        ],
      ),
    });
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, treeXmlText, [
        leafSnapshot(),
        {
          nodeId: 1,
          residues: ONE_RESIDUES,
          writerStamp: 30,
          innerBlocks: [new Uint8Array([0x0a, 0, 0, 0, 16, 1, 2])],
        },
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const middle = unavailableSnapshot(findState(graph, stateId(1)));
    expect(middle.reason).toContain("could not be decoded");
    expect(
      result.diagnostics.some(
        (entry) => entry.code === "codec.history.native-snapshot-unavailable",
      ),
    ).toBe(true);
  });

  it("exposes a non-current source with an invalid inner feature snapshot as an unavailable root event", () => {
    const brokenSource = leafSnapshot({ innerBlocks: [invalidFeatureRangeBlock()] });
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [brokenSource]));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok, formatDiagnosticMessages(result)).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(parseHistoryGraph(graph).ok).toBe(true);
    const sourceState = unavailableSnapshot(findState(graph, stateId(0)));
    expect(sourceState.reason).toContain("History node 0 snapshot could not be decoded");
    expect(sourceState.reason).toContain("History node snapshot could not be validated");
    expect(sourceState.reason).toContain("Range 5-4 wraps the origin");
    expect("document" in sourceState).toBe(false);
    expect(
      result.diagnostics.some(
        (entry) =>
          entry.code === "codec.history.native-snapshot-unavailable" &&
          entry.severity === "warning" &&
          entry.path === "$.history.tree.nodes[0]",
      ),
    ).toBe(true);
    const sourceEvent = findEvent(graph, eventId(0));
    expect(sourceEvent.parents).toEqual([]);
    expect(sourceEvent.inputs).toEqual([]);
    expect(sourceEvent.operation.label).toBe("Leaf.dna");
    expect(sourceEvent.operation.execution).toEqual({
      kind: "unavailable",
      reason: sourceState.reason,
    });
    const snapgene = sourceEvent.operation.parameters["snapgene"] as {
      readonly nodeId: number;
      readonly spans: readonly {
        readonly order: number;
        readonly context: string;
        readonly parentOrder: number | null;
        readonly type: number;
      }[];
      readonly lowercaseRanges: readonly unknown[];
    };
    expect(snapgene.nodeId).toBe(0);
    expect(snapgene.spans[0]).toMatchObject({
      order: 0,
      context: "node",
      parentOrder: null,
      type: 1,
    });
    expect(snapgene.lowercaseRanges).toEqual([]);
    const currentState = availableSnapshot(findState(graph, stateId(4)));
    expect(currentState.document.residues).toBe(CURRENT_RESIDUES);
    const rootEvent = findEvent(graph, eventId(4));
    expect(rootEvent.parents).toEqual([eventId(0)]);
    expect(rootEvent.inputs.map((input) => input.stateId)).toEqual([stateId(0)]);
    const metadata = base.metadata["snapgene"] as {
      readonly blockOrder: readonly { readonly type?: number }[];
    };
    expect(
      metadata.blockOrder.filter((entry) => entry.type === 0x07 || entry.type === 0x0b),
    ).toHaveLength(2);
  });

  it("refuses record-level XZ metadata corruption on a source snapshot instead of degrading it", () => {
    const compressed = encodeXz(concat([featureBlock("Leaf feature")])).slice();
    compressed[compressed.length - 1] = (compressed[compressed.length - 1] ?? 0) ^ 0xff;
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [
        leafSnapshot({ innerBlocks: [], compressed }),
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result).not.toHaveProperty("value");
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-malformed",
    );
    expect(
      result.diagnostics.some(
        (entry) =>
          entry.path === "$.history.tree.nodes[0].snapshot" &&
          entry.message.includes("XZ footer magic bytes are invalid"),
      ),
    ).toBe(true);
  });

  it("keeps the current root state available even when its packet has an invalid inner feature snapshot", () => {
    const tree = `<HistoryTree>${nodeXml({
      name: "Current.dna",
      type: "DNA",
      seqLen: String(CURRENT_RESIDUES.length),
      strandedness: "double",
      ID: "4",
      circular: "0",
      operation: "invalid",
    })}</HistoryTree>`;
    const corruptCurrent = encodeNodePacket({
      nodeId: 4,
      residues: CURRENT_RESIDUES,
      writerStamp: 30,
      innerBlocks: [invalidFeatureRangeBlock()],
    });
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(tree), [corruptCurrent]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok, formatDiagnosticMessages(result)).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(parseHistoryGraph(graph).ok).toBe(true);
    const current = availableSnapshot(findState(graph, stateId(4)));
    expect(current.document.residues).toBe(CURRENT_RESIDUES);
    expect(findEvent(graph, eventId(4)).operation.execution).toEqual({ kind: "root" });
    expect(
      result.diagnostics.some(
        (entry) => entry.code === "codec.history.native-current-packet-ignored",
      ),
    ).toBe(true);
    expect(
      result.diagnostics.some(
        (entry) => entry.code === "codec.history.native-snapshot-unavailable",
      ),
    ).toBe(false);
  });

  it("refuses a type-1 body relabeled as leading type 29 for a source snapshot", () => {
    const relabeled = encodeNodePacket(leafSnapshot());
    relabeled[4] = 29;
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(simpleTreeXml({})), [relabeled]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result).not.toHaveProperty("value");
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-unsupported",
      path: "$.history.tree.nodes[0].modifier",
      message: "History payload is not an XZ stream; this encoding variant is unsupported",
      severity: "error",
    });
  });

  it("refuses a type-1 body relabeled as leading type 29 on an intermediate snapshot", () => {
    const relabeled = encodeNodePacket({
      nodeId: 1,
      residues: ONE_RESIDUES,
      writerStamp: 30,
      innerBlocks: [featureBlock("One feature")],
    });
    relabeled[4] = 29;
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(twoLevelTreeXml()), [
        encodeNodePacket(leafSnapshot()),
        relabeled,
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result).not.toHaveProperty("value");
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-unsupported",
      path: "$.history.tree.nodes[1].modifier",
      message: "History payload is not an XZ stream; this encoding variant is unsupported",
      severity: "error",
    });
  });

  it.each([2, 32])(
    "refuses unknown leading node record type %i without degrading the graph",
    (version) => {
      const base = parseDocument(
        nativeFile(CURRENT_RESIDUES, twoLevelTreeXml(), [
          leafSnapshot(),
          {
            nodeId: 1,
            residues: ONE_RESIDUES,
            writerStamp: 30,
            innerBlocks: [featureBlock("One feature")],
            version,
          },
        ]),
      );
      const result = decodeSnapgeneNativeDocumentHistory(base);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result).not.toHaveProperty("value");
      expect(result.diagnostics).toContainEqual({
        code: "codec.history.native-unsupported",
        path: "$.history.tree.nodes[1]",
        message: `Native history node leading record type ${String(version)} is unsupported`,
        severity: "error",
      });
    },
  );

  it("degrades an intermediate snapshot with a corrupt compressed stream to unavailable", () => {
    const compressed = encodeXz(concat([featureBlock("One feature")])).slice();
    compressed[compressed.length - 1] = (compressed[compressed.length - 1] ?? 0) ^ 0xff;
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, twoLevelTreeXml(), [
        leafSnapshot(),
        {
          nodeId: 1,
          residues: ONE_RESIDUES,
          writerStamp: 30,
          innerBlocks: [],
          compressed,
        },
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const middle = unavailableSnapshot(findState(graph, stateId(1)));
    expect(middle.reason).toContain("XZ footer magic bytes are invalid");
    expect(
      result.diagnostics.some(
        (entry) =>
          entry.code === "codec.history.native-snapshot-unavailable" &&
          entry.severity === "warning",
      ),
    ).toBe(true);
  });

  it("degrades an intermediate snapshot rejected by the inner document parser to unavailable", () => {
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, twoLevelTreeXml(), [
        leafSnapshot(),
        {
          nodeId: 1,
          residues: ONE_RESIDUES,
          writerStamp: 30,
          innerBlocks: [tlv(0x01, new TextEncoder().encode("compressed"))],
        },
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const middle = unavailableSnapshot(findState(graph, stateId(1)));
    expect(middle.reason).toContain(
      "History node snapshot could not be validated: Compressed DNA packet 0x01 is not supported",
    );
    expect(
      result.diagnostics.some(
        (entry) =>
          entry.code === "codec.history.native-snapshot-unavailable" &&
          entry.severity === "warning",
      ),
    ).toBe(true);
  });

  it("refuses an oversized intermediate snapshot instead of degrading it", () => {
    const oversizedResidues = "A".repeat(FORMAT_LIMITS.maxResidues + 1);
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, twoLevelTreeXml(), [
        leafSnapshot(),
        {
          nodeId: 1,
          residues: oversizedResidues,
          writerStamp: 30,
          innerBlocks: [],
        },
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-too-large",
    );
    expect(
      result.diagnostics.some((entry) => entry.path === "$.history.tree.nodes[1].sequence"),
    ).toBe(true);
  });

  it("refuses an absent source snapshot without fabricating a partial graph", () => {
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), []));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result).not.toHaveProperty("value");
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-snapshot-unavailable",
      path: "$.history.tree.nodes[0]",
      message: "No 0x0B snapshot packet was retained for history node 0",
      severity: "error",
    });
  });

  it("refuses present history packets without a native tree as unsupported", () => {
    const base = parseDocument(
      buildDnaFile([
        cookieBlock(),
        dnaBlock(0x02, "ATGCGTACGT"),
        tlv(0x0b, new Uint8Array([1, 2, 3, 4])),
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-unsupported",
    );
    expect(result.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.history.native-invalid",
    );
  });

  it("refuses an unsupported node record version with a distinct diagnostic", () => {
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [leafSnapshot({ version: 2 })]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-unsupported",
    );
  });

  it("refuses semantically inconsistent current state as invalid", () => {
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, simpleTreeXml({ rootSeqLen: "99" }), [leafSnapshot()]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.history.native-invalid");
    expect(result.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.history.native-unsupported",
    );
  });

  it("refuses malformed compressed tree data with a malformed diagnostic", () => {
    const treePacket = encodeXz(simpleTreeXml({}));
    const truncated = treePacket.subarray(0, treePacket.length - 6);
    const base = parseDocument(
      buildDnaFile([
        cookieBlock(),
        dnaBlock(0x02, CURRENT_RESIDUES),
        tlv(0x07, truncated),
        tlv(0x0b, encodeNodePacket(leafSnapshot())),
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-malformed",
    );
  });

  it("refuses an XZ tree with an oversized LZMA2 dictionary property", () => {
    const packet = xzWithDictionaryProperty(encodeXz(simpleTreeXml({})), 23);
    const base = parseDocument(
      buildDnaFile([cookieBlock(), dnaBlock(0x02, CURRENT_RESIDUES), tlv(0x07, packet)]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-too-large",
    );
    expect(result.diagnostics.some((entry) => entry.message.includes("LZMA2 dictionary"))).toBe(
      true,
    );
  });

  it("refuses an XZ tree that exceeds the native compression ratio limit", () => {
    const inflatedBytes = 1024 * 1024;
    const packet = encodeXz(new Uint8Array(inflatedBytes));
    expect(inflatedBytes).toBeGreaterThan(packet.length * 1024 + 64 * 1024);
    const base = parseDocument(
      buildDnaFile([cookieBlock(), dnaBlock(0x02, CURRENT_RESIDUES), tlv(0x07, packet)]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-too-large",
    );
    expect(result.diagnostics.some((entry) => entry.message.includes("ratio limit"))).toBe(true);
  });

  it("refuses an XZ tree that declares more output than the native byte budget", () => {
    const inflatedBytes = FORMAT_LIMITS.maxXmlBytes + 1;
    const packet = encodeXz(new Uint8Array(inflatedBytes));
    const base = parseDocument(
      buildDnaFile([cookieBlock(), dnaBlock(0x02, CURRENT_RESIDUES), tlv(0x07, packet)]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-too-large",
    );
    expect(
      result.diagnostics.some((entry) =>
        entry.message.includes(
          `Decompressed payload is ${String(inflatedBytes)} bytes; the limit is ${String(FORMAT_LIMITS.maxXmlBytes)}`,
        ),
      ),
    ).toBe(true);
  });

  it("refuses a snapshot packet whose compressed length crosses the packet boundary", () => {
    const packet = encodeNodePacket(leafSnapshot());
    const truncated = packet.subarray(0, packet.length - 1);
    const base = parseDocument(
      buildDnaFile([
        cookieBlock(),
        dnaBlock(0x02, CURRENT_RESIDUES),
        tlv(0x07, encodeXz(simpleTreeXml({}))),
        tlv(0x0b, truncated),
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-malformed",
    );
    expect(result.diagnostics.some((entry) => entry.message.includes("packet boundary"))).toBe(
      true,
    );
  });

  it("refuses a snapshot inner block that declares bytes past the inflated stream end", () => {
    const blocksPastEnd = new Uint8Array([0x0a, 0, 0, 0, 16, 1, 2]);
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [
        leafSnapshot({ innerBlocks: [blocksPastEnd] }),
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-malformed",
    );
    expect(result.diagnostics.some((entry) => entry.message.includes("past the stream end"))).toBe(
      true,
    );
  });

  it("refuses oversized declared sequence lengths with a resource-limit diagnostic", () => {
    const oversized = String(FORMAT_LIMITS.maxResidues + 1);
    const tree = `<HistoryTree>${nodeXml({
      name: "TooLarge.dna",
      type: "DNA",
      seqLen: oversized,
      strandedness: "double",
      ID: "4",
      circular: "0",
      operation: "invalid",
    })}</HistoryTree>`;
    const base = parseDocument(
      buildDnaFile([cookieBlock(), dnaBlock(0x02, "ATGC"), tlv(0x07, encodeXz(tree))]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-too-large",
    );
  });

  it("decodes a plain XML tree selected by its XML prefix and records header evidence", () => {
    const xmlBytes = new TextEncoder().encode(simpleTreeXml({}));
    const packet = concat([
      new Uint8Array([0xef, 0xbb, 0xbf]),
      new Uint8Array([0x20, 0x0a]),
      xmlBytes,
    ]);
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, packet, [encodeNodePacket(leafSnapshot())]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(parseHistoryGraph(graph).ok).toBe(true);
    const rootEvent = findEvent(graph, eventId(4));
    const leafEvent = findEvent(graph, eventId(0));
    expect(rootEvent.operation.parameters).toMatchObject({
      snapgene: { header: { fileType: 1, exportVersion: 15, importVersion: 19 } },
    });
    const leafSnapgene = leafEvent.operation.parameters["snapgene"] as {
      readonly header: Record<string, number>;
      readonly spans: readonly {
        readonly order: number;
        readonly context: string;
        readonly parentOrder: number | null;
        readonly type: number;
      }[];
    };
    expect(leafSnapgene.header).toEqual({ fileType: 1, exportVersion: 15, importVersion: 19 });
    expect(leafSnapgene).not.toHaveProperty("headerProvenance");
    expect(
      leafSnapgene.spans.map(({ order, context, parentOrder, type }) => ({
        order,
        context,
        parentOrder,
        type,
      })),
    ).toEqual([
      { order: 0, context: "node", parentOrder: null, type: 1 },
      { order: 1, context: "node", parentOrder: null, type: 30 },
      { order: 0, context: "compressed-metadata", parentOrder: 1, type: 10 },
    ]);
  });

  it("marks synthetic-default cookie and header provenance when enclosing header metadata is malformed", () => {
    const packet = compactNodePacket(0, SOURCE_RESIDUES, 30, [
      featureBlock("Header default feature"),
    ]);
    const parsedBase = parseDocument(
      nativeFileWithPackets(
        CURRENT_RESIDUES,
        encodeXz(simpleTreeXml({})),
        [packet],
        cookieBlockWithExportVersion(13),
      ),
    );
    const parsedSnapgene = parsedBase.metadata["snapgene"] as Record<string, JsonValue>;
    const snapgene: Record<string, JsonValue> = {};
    for (const [key, value] of Object.entries(parsedSnapgene)) {
      if (key === "fileType") continue;
      if (key === "exportVersion") {
        snapgene[key] = "malformed";
        continue;
      }
      snapgene[key] = key === "importVersion" ? 12 : value;
    }
    const base: MoleculeDocument = {
      ...parsedBase,
      metadata: { ...parsedBase.metadata, snapgene },
    };
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok, formatDiagnosticMessages(result)).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const leafState = availableSnapshot(findState(graph, stateId(0)));
    expect(leafState.document.metadata["snapgene"]).toMatchObject({
      fileType: 1,
      exportVersion: 15,
      importVersion: 12,
      snapshotProvenance: {
        cookie: {
          fileType: "synthetic-default",
          exportVersion: "synthetic-default",
          importVersion: "enclosing-document",
        },
        methylation: "inherited-current-document",
      },
    });
    const leafEvent = findEvent(graph, eventId(0));
    const leafSnapgene = leafEvent.operation.parameters["snapgene"] as {
      readonly header: Record<string, number>;
      readonly headerProvenance?: Record<string, string>;
    };
    expect(leafSnapgene.header).toEqual({ fileType: 1, exportVersion: 15, importVersion: 12 });
    expect(leafSnapgene.headerProvenance).toEqual({
      fileType: "synthetic-default",
      exportVersion: "synthetic-default",
      importVersion: "enclosing-document",
    });
    expect(findEvent(graph, eventId(4)).operation.parameters).toMatchObject({
      snapgene: {
        header: { fileType: 1, exportVersion: 15, importVersion: 12 },
        headerProvenance: {
          fileType: "synthetic-default",
          exportVersion: "synthetic-default",
          importVersion: "enclosing-document",
        },
      },
    });
  });

  it("decodes an XZ tree with a lower header export version", () => {
    const base = parseDocument(
      nativeFileWithPackets(
        CURRENT_RESIDUES,
        encodeXz(simpleTreeXml({})),
        [encodeNodePacket(leafSnapshot())],
        cookieBlockWithExportVersion(14),
      ),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const rootEvent = findEvent(graph, eventId(4));
    expect(rootEvent.operation.parameters).toMatchObject({
      snapgene: { header: { fileType: 1, exportVersion: 14, importVersion: 19 } },
    });
  });

  it("refuses a tree payload without an XZ signature or explicit XML prefix", () => {
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, new TextEncoder().encode("not xml"), []),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-unsupported",
      path: "$.history.tree",
      message:
        "History tree payload is neither an XZ stream nor XML text; this encoding variant is unsupported",
      severity: "error",
    });
  });

  it("refuses an XML tree payload with invalid UTF-8", () => {
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, new Uint8Array([0x3c, 0xff, 0xfe]), []),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-malformed",
    );
    expect(result.diagnostics.some((entry) => entry.message.includes("not valid UTF-8"))).toBe(
      true,
    );
  });

  it("records a validated type-29 modifier as a verified event with an unavailable state", () => {
    const modifierXml =
      '<Manipulation action="insertBases"><Timestamp>2026-12-26.10:00:00</Timestamp></Manipulation>';
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(twoLevelTreeXml()), [
        encodeNodePacket(leafSnapshot()),
        modifierNodePacket(1, modifierXml),
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(parseHistoryGraph(graph).ok).toBe(true);
    const middle = unavailableSnapshot(findState(graph, stateId(1)));
    expect(middle.reason).toContain("leading type 29");
    expect(middle.reason).toContain("without a complete document snapshot");
    expect(
      result.diagnostics.some(
        (entry) =>
          entry.code === "codec.history.native-snapshot-unavailable" &&
          entry.severity === "warning" &&
          entry.path === "$.history.tree.nodes[1]",
      ),
    ).toBe(true);
    const middleEvent = findEvent(graph, eventId(1));
    expect(middleEvent.parents).toEqual([eventId(0)]);
    expect(middleEvent.children).toEqual([eventId(4)]);
    expect(middleEvent.inputs.map((input) => input.stateId)).toEqual([stateId(0)]);
    expect(middleEvent.operation.parameters).toMatchObject({
      snapgene: {
        modifier: {
          attributes: { action: "insertBases" },
          xml: modifierXml,
        },
        spans: [{ order: 0, context: "node", parentOrder: null, type: 29 }],
      },
    });
  });

  it("exposes a modifier-only source record as an unavailable root event without fabricating contents", () => {
    const modifierXml = '<Manipulation action="manualEdit"/>';
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(simpleTreeXml({})), [
        modifierNodePacket(0, modifierXml),
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(parseHistoryGraph(graph).ok).toBe(true);
    const sourceState = unavailableSnapshot(findState(graph, stateId(0)));
    expect(sourceState.reason).toContain("leading type 29");
    expect(sourceState.reason).toContain("without a complete document snapshot");
    expect("document" in sourceState).toBe(false);
    expect(
      result.diagnostics.some(
        (entry) =>
          entry.code === "codec.history.native-snapshot-unavailable" &&
          entry.severity === "warning" &&
          entry.path === "$.history.tree.nodes[0]",
      ),
    ).toBe(true);
    const sourceEvent = findEvent(graph, eventId(0));
    expect(sourceEvent.parents).toEqual([]);
    expect(sourceEvent.inputs).toEqual([]);
    expect(sourceEvent.children).toEqual([eventId(4)]);
    expect(sourceEvent.operation.label).toBe("Leaf.dna");
    expect(sourceEvent.operation.execution.kind).toBe("unavailable");
    expect(sourceEvent.operation.parameters).toMatchObject({
      snapgene: {
        nodeId: 0,
        modifier: { attributes: { action: "manualEdit" }, xml: modifierXml },
        spans: [{ order: 0, context: "node", parentOrder: null, type: 29 }],
      },
    });
    const rootEvent = findEvent(graph, eventId(4));
    expect(rootEvent.parents).toEqual([eventId(0)]);
    expect(rootEvent.inputs.map((input) => input.stateId)).toEqual([stateId(0)]);
    expect(availableSnapshot(findState(graph, stateId(4))).document.residues).toBe(
      CURRENT_RESIDUES,
    );
  });

  it("refuses a malformed modifier XML payload on a source record", () => {
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(simpleTreeXml({})), [
        modifierNodePacket(0, "<Manipulation><Unclosed"),
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result).not.toHaveProperty("value");
    expect(
      result.diagnostics.some(
        (entry) =>
          entry.code === "codec.history.native-malformed" &&
          entry.severity === "error" &&
          entry.path === "$.history.tree.nodes[0].modifier" &&
          entry.message.startsWith("History modifier XML could not be parsed"),
      ),
    ).toBe(true);
  });

  it("refuses a modifier payload whose XML root is not Manipulation", () => {
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(simpleTreeXml({})), [
        modifierNodePacket(0, "<NotManipulation/>"),
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-unsupported",
      path: "$.history.tree.nodes[0].modifier",
      message: "History modifier root is <NotManipulation>; Manipulation is required",
      severity: "error",
    });
  });

  it("decodes a compact snapshot with direct metadata spans without a type-30 wrapper", () => {
    const packet = compactNodePacket(0, SOURCE_RESIDUES, 30, [featureBlock("Direct feature")]);
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(simpleTreeXml({})), [packet]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const leaf = availableSnapshot(findState(graph, stateId(0)));
    expect(leaf.document.residues).toBe(SOURCE_RESIDUES);
    expect(leaf.document.features.map((feature) => feature.name)).toEqual(["Direct feature"]);
  });

  it("preserves base document methylation flags when a compact snapshot has no nested 0x00 DNA packet", () => {
    const packet = compactNodePacket(0, SOURCE_RESIDUES, 30, [featureBlock("Compact feature")]);
    const leaf = nodeXml({
      name: "Leaf.dna",
      type: "DNA",
      seqLen: String(SOURCE_RESIDUES.length),
      strandedness: "double",
      ID: "0",
      circular: "1",
      operation: "invalid",
    });
    const treeXml = `<HistoryTree>${nodeXml(
      {
        name: "Product.dna",
        type: "DNA",
        seqLen: String(CURRENT_RESIDUES.length),
        strandedness: "double",
        ID: "4",
        circular: "1",
        operation: "gibsonAssembly",
      },
      [leaf],
    )}</HistoryTree>`;
    const base = parseDocument(
      buildDnaFile([
        cookieBlock(),
        dnaBlock(0x1f, CURRENT_RESIDUES),
        tlv(0x07, encodeXz(treeXml)),
        tlv(0x0b, packet),
      ]),
    );
    expect(base.methylation).toEqual({ dam: true, dcm: true, ecoki: true });
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok, formatDiagnosticMessages(result)).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const leafState = availableSnapshot(findState(graph, stateId(0)));
    expect(leafState.document.residues).toBe(SOURCE_RESIDUES);
    expect(leafState.document.topology).toBe("circular");
    expect(leafState.document.strandedness).toBe("double");
    expect(leafState.document.methylation).toEqual({ dam: true, dcm: true, ecoki: true });
    expect(leafState.document.features.map((feature) => feature.name)).toEqual(["Compact feature"]);
    expect(leafState.document.metadata["snapgene"]).toMatchObject({
      fileType: 1,
      exportVersion: 15,
      importVersion: 19,
      snapshotProvenance: {
        cookie: {
          fileType: "enclosing-document",
          exportVersion: "enclosing-document",
          importVersion: "enclosing-document",
        },
        methylation: "inherited-current-document",
      },
    });
  });

  it("uses a matching nested 0x00 DNA packet's flags instead of the compact writer stamp", () => {
    const leaf = nodeXml({
      name: "Leaf.dna",
      type: "DNA",
      seqLen: String(SOURCE_RESIDUES.length),
      strandedness: "double",
      ID: "0",
      circular: "1",
      operation: "invalid",
    });
    const nestedDna = concat([new Uint8Array([0x07]), new TextEncoder().encode(SOURCE_RESIDUES)]);
    const snapshot = leafSnapshot({
      writerStamp: 30,
      innerBlocks: [tlv(0x00, nestedDna), featureBlock("Nested feature")],
    });
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, simpleTreeXml({ childNode: leaf }), [snapshot]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok, formatDiagnosticMessages(result)).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const leafState = availableSnapshot(findState(graph, stateId(0)));
    expect(leafState.document.residues).toBe(SOURCE_RESIDUES);
    expect(leafState.document.topology).toBe("circular");
    expect(leafState.document.strandedness).toBe("double");
    expect(leafState.document.methylation).toEqual({ dam: true, dcm: false, ecoki: false });
    expect(leafState.document.features.map((feature) => feature.name)).toEqual(["Nested feature"]);
    const leafEvent = findEvent(graph, eventId(0));
    const snapgene = leafEvent.operation.parameters["snapgene"] as {
      readonly spans: readonly { readonly context: string; readonly type: number }[];
    };
    expect(snapgene.spans).toContainEqual(
      expect.objectContaining({ context: "compressed-metadata", type: 0 }),
    );
    expect(leafState.document.metadata["snapgene"]).toMatchObject({
      fileType: 1,
      exportVersion: 15,
      importVersion: 19,
      snapshotProvenance: {
        cookie: {
          fileType: "enclosing-document",
          exportVersion: "enclosing-document",
          importVersion: "enclosing-document",
        },
        methylation: "nested-historical",
      },
    });
  });

  it("refuses a nested 0x00 DNA packet whose residues contradict the compact snapshot", () => {
    const nestedDna = concat([new Uint8Array([0x02]), new TextEncoder().encode("GATTACAGATTACT")]);
    const snapshot = leafSnapshot({ innerBlocks: [tlv(0x00, nestedDna)] });
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [snapshot]));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result).not.toHaveProperty("value");
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-invalid",
      path: "$.history.tree.nodes[0].snapshot",
      message: "Nested 0x00 DNA packet residues disagree with the compact snapshot sequence",
      severity: "error",
    });
  });

  it("refuses repeated nested 0x00 DNA packets as invalid", () => {
    const nestedDna = concat([new Uint8Array([0x02]), new TextEncoder().encode(SOURCE_RESIDUES)]);
    const snapshot = leafSnapshot({
      innerBlocks: [tlv(0x00, nestedDna), tlv(0x00, nestedDna)],
    });
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [snapshot]));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result).not.toHaveProperty("value");
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-invalid",
      path: "$.history.tree.nodes[0].snapshot",
      message: "Nested snapshot metadata contains 2 0x00 DNA packets; at most one is supported",
      severity: "error",
    });
  });

  it("refuses a malformed nested 0x00 DNA packet without a flags byte", () => {
    const snapshot = leafSnapshot({ innerBlocks: [tlv(0x00, new Uint8Array())] });
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [snapshot]));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result).not.toHaveProperty("value");
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-malformed",
      path: "$.history.tree.nodes[0].snapshot",
      message: "Nested 0x00 DNA packet has no flags byte",
      severity: "error",
    });
  });

  it.each([13, 14, 15])(
    "decodes a %i-residue compact snapshot with its partial 2-bit tail right-aligned",
    (length) => {
      const residues = SOURCE_RESIDUES.padEnd(length, "G").slice(0, length);
      const leaf = nodeXml({
        name: "Leaf.dna",
        type: "DNA",
        seqLen: String(residues.length),
        strandedness: "double",
        ID: "0",
        circular: "0",
        operation: "invalid",
      });
      const base = parseDocument(
        nativeFile(CURRENT_RESIDUES, simpleTreeXml({ childNode: leaf }), [
          leafSnapshot({ residues }),
        ]),
      );
      const result = decodeSnapgeneNativeDocumentHistory(base);
      expect(result.ok, formatDiagnosticMessages(result)).toBe(true);
      if (!result.ok) return;
      const graph = result.value;
      expect(graph).not.toBeNull();
      if (graph === null) return;
      expect(availableSnapshot(findState(graph, stateId(0))).document.residues).toBe(residues);
    },
  );

  it("records zero lowercase ranges for a plain compact snapshot without a warning", () => {
    const base = parseDocument(nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [leafSnapshot()]));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const leafEvent = findEvent(graph, eventId(0));
    expect(leafEvent.operation.parameters).toMatchObject({
      snapgene: { lowercaseRanges: [] },
    });
    expect(result.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.history.native-lowercase-ranges",
    );
  });

  it("records one inclusive lowercase range pair in snapgene metadata and keeps uppercase residues", () => {
    const lowercaseRanges = [{ start: 0, end: SOURCE_RESIDUES.length - 1 }];
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [leafSnapshot({ lowercaseRanges })]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok, formatDiagnosticMessages(result)).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const leaf = availableSnapshot(findState(graph, stateId(0)));
    expect(leaf.document.residues).toBe(SOURCE_RESIDUES);
    const leafEvent = findEvent(graph, eventId(0));
    expect(leafEvent.operation.parameters).toMatchObject({
      snapgene: { lowercaseRanges },
    });
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-lowercase-ranges",
      path: "$.history.tree.nodes[0].lowercaseRanges",
      message:
        "Node snapshot declares 1 lowercase range pair(s); ranges are retained in snapgene metadata and Core residues remain uppercase",
      severity: "warning",
    });
  });

  it("preserves multiple overlapping lowercase ranges in input order without merging them", () => {
    const lowercaseRanges = [
      { start: 5, end: 8 },
      { start: 0, end: 3 },
      { start: 1, end: 6 },
      { start: SOURCE_RESIDUES.length - 1, end: SOURCE_RESIDUES.length - 1 },
    ];
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [leafSnapshot({ lowercaseRanges })]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok, formatDiagnosticMessages(result)).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const leaf = availableSnapshot(findState(graph, stateId(0)));
    expect(leaf.document.residues).toBe(SOURCE_RESIDUES);
    const leafEvent = findEvent(graph, eventId(0));
    expect(leafEvent.operation.parameters).toMatchObject({
      snapgene: { lowercaseRanges },
    });
    expect(
      result.diagnostics.filter((entry) => entry.code === "codec.history.native-lowercase-ranges"),
    ).toHaveLength(1);
  });

  it("refuses a non-8-byte lowercase range tail as malformed", () => {
    const span = concat([
      compactSnapshotSpanValue(SOURCE_RESIDUES, 30),
      new Uint8Array([0, 0, 0, 1]),
    ]);
    const packet = concat([uint32(0), tlv(1, span)]);
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(simpleTreeXml({})), [packet]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-malformed",
      path: "$.history.tree.nodes[0]",
      message:
        "Node sequence span trailing lowercase range tail is 4 bytes; expected whole 8-byte pairs",
      severity: "error",
    });
  });

  it("refuses an out-of-range lowercase range as invalid", () => {
    const lowercaseRanges = [{ start: 0, end: SOURCE_RESIDUES.length }];
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [leafSnapshot({ lowercaseRanges })]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-invalid",
      path: "$.history.tree.nodes[0]",
      message: `Node sequence lowercase range [0, ${String(SOURCE_RESIDUES.length)}] is outside 0..${String(SOURCE_RESIDUES.length - 1)}`,
      severity: "error",
    });
  });

  it("refuses a reversed lowercase range as invalid", () => {
    const lowercaseRanges = [{ start: 5, end: 4 }];
    const base = parseDocument(
      nativeFile(CURRENT_RESIDUES, simpleTreeXml({}), [leafSnapshot({ lowercaseRanges })]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-invalid",
      path: "$.history.tree.nodes[0]",
      message: "Node sequence lowercase range [5, 4] is reversed",
      severity: "error",
    });
  });

  it("preserves repeated opaque type 31 spans with order and enclosing context", () => {
    const opaqueOne = new TextEncoder().encode("opaque-one");
    const opaqueTwo = new TextEncoder().encode("opaque-two");
    const opaqueNested = new TextEncoder().encode("opaque-nested");
    const compressedMetadata = tlv(
      30,
      encodeXz(concat([featureBlock("Middle feature"), tlv(31, opaqueNested)])),
    );
    const middle = modifierNodePacket(1, "<Manipulation/>", [
      tlv(31, opaqueOne),
      compressedMetadata,
      tlv(31, opaqueTwo),
    ]);
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(twoLevelTreeXml()), [
        encodeNodePacket(leafSnapshot()),
        middle,
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    unavailableSnapshot(findState(graph, stateId(1)));
    const middleEvent = findEvent(graph, eventId(1));
    const opaqueBlocks = middleEvent.legacyBlocks.filter(
      (block) => block.blockType === "snapgene-native-history-node-span",
    );
    expect(opaqueBlocks.map((block) => block.payload)).toMatchObject([
      {
        nodeId: 1,
        type: 31,
        order: 1,
        context: "node",
        parentOrder: null,
        length: opaqueOne.length,
        payloadBase64: Buffer.from(opaqueOne).toString("base64"),
      },
      {
        nodeId: 1,
        type: 31,
        order: 1,
        context: "compressed-metadata",
        parentOrder: 2,
        length: opaqueNested.length,
        payloadBase64: Buffer.from(opaqueNested).toString("base64"),
      },
      {
        nodeId: 1,
        type: 31,
        order: 3,
        context: "node",
        parentOrder: null,
        length: opaqueTwo.length,
        payloadBase64: Buffer.from(opaqueTwo).toString("base64"),
      },
    ]);
    expect(
      result.diagnostics.filter((entry) => entry.code === "codec.history.native-opaque-span"),
    ).toHaveLength(3);
  });

  it("keeps a complete compact snapshot available while preserving opaque spans", () => {
    const opaque = new TextEncoder().encode("opaque-direct");
    const packet = compactNodePacket(0, SOURCE_RESIDUES, 30, [
      featureBlock("Leaf feature"),
      tlv(31, opaque),
    ]);
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(simpleTreeXml({})), [packet]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    const leaf = availableSnapshot(findState(graph, stateId(0)));
    expect(leaf.document.features.map((feature) => feature.name)).toEqual(["Leaf feature"]);
    const leafEvent = findEvent(graph, eventId(0));
    expect(leafEvent.legacyBlocks).toHaveLength(1);
    expect(leafEvent.legacyBlocks[0]).toMatchObject({
      blockType: "snapgene-native-history-node-span",
      payload: {
        nodeId: 0,
        type: 31,
        order: 2,
        context: "node",
        parentOrder: null,
        payloadBase64: Buffer.from(opaque).toString("base64"),
      },
    });
  });

  it("refuses a truncated node span header as malformed", () => {
    const packet = concat([uint32(0), new Uint8Array([1, 0, 0])]);
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(simpleTreeXml({})), [packet]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-malformed",
    );
    expect(result.diagnostics.some((entry) => entry.message.includes("span header"))).toBe(true);
  });

  it("refuses duplicate 0x0B packets for one node ID", () => {
    const packet = encodeNodePacket(leafSnapshot());
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(simpleTreeXml({})), [packet, packet]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-invalid",
      path: "$.metadata.snapgene.blockOrder",
      message: "Duplicate 0x0B history packet for node 0",
      severity: "error",
    });
  });

  it("accepts exactly 10,000 native tree occurrences and refuses 10,001", () => {
    const leaf = nodeXml({
      name: "Repeated source.dna",
      type: "DNA",
      seqLen: String(SOURCE_RESIDUES.length),
      strandedness: "double",
      ID: "0",
      circular: "0",
      operation: "invalid",
    });
    const decodeOccurrences = (occurrences: number) => {
      const parents = Array.from({ length: 10 }, (_, parentIndex) => {
        const leafCount = occurrences === 10_000 && parentIndex === 9 ? 998 : 999;
        const children = Array.from(
          { length: leafCount },
          (_, leafIndex) =>
            `<!-- occurrence ${String(parentIndex)}-${String(leafIndex)} -->${leaf}`,
        ).join("");
        return nodeXml(
          {
            name: `Parent ${String(parentIndex)}.dna`,
            type: "DNA",
            seqLen: String(SOURCE_RESIDUES.length),
            strandedness: "double",
            ID: String(parentIndex + 1),
            circular: "0",
            operation: "amplifyFragment",
          },
          [children],
        );
      });
      const root = nodeXml(
        {
          name: "Current product.dna",
          type: "DNA",
          seqLen: String(CURRENT_RESIDUES.length),
          strandedness: "double",
          ID: "11",
          circular: "0",
          operation: "gibsonAssembly",
        },
        parents,
      );
      const tree = `<HistoryTree>${root}</HistoryTree>`;
      const snapshots = [
        leafSnapshot(),
        ...Array.from({ length: 10 }, (_, parentIndex) =>
          leafSnapshot({ nodeId: parentIndex + 1 }),
        ),
      ];
      return decodeSnapgeneNativeDocumentHistory(
        parseDocument(nativeFile(CURRENT_RESIDUES, tree, snapshots)),
      );
    };

    const atLimit = decodeOccurrences(10_000);
    expect(atLimit.ok, atLimit.ok ? undefined : JSON.stringify(atLimit.diagnostics)).toBe(true);
    if (!atLimit.ok || atLimit.value === null) return;
    expect(atLimit.value.events.reduce((total, event) => total + event.inputs.length, 0)).toBe(
      9_999,
    );

    const overLimit = decodeOccurrences(10_001);
    expect(overLimit.ok).toBe(false);
    if (overLimit.ok) return;
    expect(overLimit.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "codec.history.native-too-many-nodes",
        message: "History tree has more than 10000 node occurrences",
      }),
    );
  });

  it("refuses a tree that reuses a node ID with different content", () => {
    const leafA = nodeXml({
      name: "Leaf A.dna",
      type: "DNA",
      seqLen: String(SOURCE_RESIDUES.length),
      strandedness: "double",
      ID: "0",
      circular: "0",
      operation: "invalid",
    });
    const leafB = nodeXml({
      name: "Leaf B.dna",
      type: "DNA",
      seqLen: String(SOURCE_RESIDUES.length),
      strandedness: "double",
      ID: "0",
      circular: "0",
      operation: "invalid",
    });
    const tree = simpleTreeXml({ childNode: `${leafA}${leafB}` });
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(tree), [encodeNodePacket(leafSnapshot())]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toContainEqual({
      code: "codec.history.native-invalid",
      path: "$.history.tree.nodes[0]",
      message: "History tree node ID 0 is reused with different content",
      severity: "error",
    });
  });

  it("refuses a cyclic input link as invalid", () => {
    const selfNode = nodeXml({
      name: "Loop.dna",
      type: "DNA",
      seqLen: String(ONE_RESIDUES.length),
      strandedness: "double",
      ID: "1",
      circular: "0",
      operation: "amplifyFragment",
    });
    const child = nodeXml(
      {
        name: "Loop.dna",
        type: "DNA",
        seqLen: String(ONE_RESIDUES.length),
        strandedness: "double",
        ID: "1",
        circular: "0",
        operation: "amplifyFragment",
      },
      [selfNode],
    );
    const tree = simpleTreeXml({ childNode: child });
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(tree), [encodeNodePacket(leafSnapshot())]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.history.native-invalid");
    expect(result.diagnostics.some((entry) => entry.message.includes("contains itself"))).toBe(
      true,
    );
  });

  it("decodes a root-only tree with empty input History", () => {
    const tree = `<HistoryTree>${nodeXml({
      name: "Root only.dna",
      type: "DNA",
      seqLen: String(CURRENT_RESIDUES.length),
      strandedness: "double",
      ID: "4",
      circular: "0",
      operation: "invalid",
    })}</HistoryTree>`;
    const base = parseDocument(nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(tree), []));
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const graph = result.value;
    expect(graph).not.toBeNull();
    if (graph === null) return;
    expect(graph.states).toHaveLength(1);
    expect(graph.events).toHaveLength(1);
    const rootEvent = findEvent(graph, eventId(4));
    expect(rootEvent.parents).toEqual([]);
    expect(rootEvent.children).toEqual([]);
    expect(rootEvent.inputs).toEqual([]);
    expect(rootEvent.operation.execution).toEqual({ kind: "root" });
    expect(availableSnapshot(findState(graph, stateId(4))).document.residues).toBe(
      CURRENT_RESIDUES,
    );
  });

  it("refuses over-limit inflated type-30 metadata on an intermediate modifier", () => {
    const inflated = new Uint8Array(1024 * 1024);
    const oversizedContent = tlv(30, encodeXz(inflated));
    const base = parseDocument(
      nativeFileWithPackets(CURRENT_RESIDUES, encodeXz(twoLevelTreeXml()), [
        encodeNodePacket(leafSnapshot()),
        modifierNodePacket(1, "<Manipulation/>", [oversizedContent]),
      ]),
    );
    const result = decodeSnapgeneNativeDocumentHistory(base);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-too-large",
    );
    expect(
      result.diagnostics.some((entry) => entry.path === "$.history.tree.nodes[1].snapshot"),
    ).toBe(true);
  });
});
