import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { compress, initWasmSync } from "lzma-wasm";
import { beforeAll, describe, expect, it } from "vitest";

import {
  EMPTY_DOCUMENT_PROPERTIES,
  appendSnapshotEvent,
  createRootHistory,
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  stableJson,
  type Feature,
  type HistoryGraph,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";

import {
  NATIVE_DISPOSITION_EVIDENCE,
  NATIVE_PRESERVATION_METADATA_FIELD,
  NATIVE_PRESERVATION_WRITER_DISPATCH,
  NATIVE_REASON_CODES,
  attachNativePreservationContext,
  assessNativePreservation,
  createDocumentRepository,
  createNativePreservationContext,
  createProjectFile,
  decodeRecoveryJournal,
  encodeRecoveryJournal,
  FORMAT_IDS,
  nativePreservationMetadata,
  parseSnapGeneDna,
  planNativeSerialization,
  readPersistedNativePreservationContext,
  readProjectFile,
  snapgeneBytesContainPreservationHistory,
  verifyNativePreservationContext,
  writeProjectFile,
  type NativePreservationAssessment,
  type NativePreservationContext,
} from "../src/index.js";
import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { buildDnaFile, cookieBlock, dnaBlock, tlv } from "./helpers/fixtures.js";
import { fixedClock, MemoryStore, NOW, savePointFor } from "./helpers/project.js";

const preservationFixture = new URL("./fixtures/annotated_preservation.dna", import.meta.url);
const legacyHistoryFixture = new URL("./fixtures/history_annotated.dna", import.meta.url);
const noHistoryFixture = new URL(
  "../../../tests/ove/fixtures/annotated_circular.dna",
  import.meta.url,
);

const DOCUMENT_ID = "native-preservation-document";
const NATIVE_PARENT_RESIDUES = "GATCCGTA";
const NATIVE_CURRENT_RESIDUES = "GATCTAGCGATCTGAC";
const NATIVE_EXTENDED_RESIDUES = "GATCTAGCGATCTGACA";

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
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

function assessmentFor(
  context: NativePreservationContext,
  sourceBytes: Uint8Array,
  imported: { readonly document: MoleculeDocument; readonly history: HistoryGraph | null },
  current = imported,
): NativePreservationAssessment {
  return assessNativePreservation(context, { sourceBytes, imported, current });
}

function capability(
  assessment: NativePreservationAssessment,
  operation: NativePreservationAssessment["capabilities"][number]["operation"],
): NativePreservationAssessment["capabilities"][number] {
  const decision = assessment.capabilities.find((entry) => entry.operation === operation);
  if (decision === undefined) {
    throw new Error(`missing capability ${operation}`);
  }
  return decision;
}

function level(assessment: NativePreservationAssessment, name: string) {
  const value = assessment.levels.find((entry) => entry.level === name);
  if (value === undefined) {
    throw new Error(`missing level ${name}`);
  }
  return value;
}

function makeFeature(name: string, range: readonly [number, number]): Feature {
  return {
    id: "feature:preservation",
    name,
    type: "misc_feature",
    strand: "forward",
    location: { kind: "single", segments: [{ start: range[0], end: range[1] }] },
    color: "#334455",
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function makePrimer(name: string, sequence: string): Primer {
  return {
    id: "primer:preservation",
    name,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

function nativeDocument(
  name: string,
  residues: string,
  revision: number,
  featureName: string,
  primerName: string,
  primerSequence: string,
  description: string,
): MoleculeDocument {
  const draft = moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name,
    molecule: "dna",
    topology: "linear",
    residues,
    features: [makeFeature(featureName, [0, 4])],
    primers: [makePrimer(primerName, primerSequence)],
    metadata: {
      properties: {
        ...EMPTY_DOCUMENT_PROPERTIES,
        description,
      },
    },
  });
  return { ...draft, revision };
}

function nativeHistoryFor(parent: MoleculeDocument, current: MoleculeDocument): HistoryGraph {
  let counter = 0;
  const clock = {
    nextId: (prefix: string): string => {
      counter += 1;
      return `${prefix}:preservation:${String(counter)}`;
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
    label: "newFileFromSelection",
    parameters: {},
    clock,
  });
}

async function nativeSource(): Promise<{
  readonly bytes: Uint8Array;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
}> {
  const parent = nativeDocument(
    "Parent source.dna",
    NATIVE_PARENT_RESIDUES,
    0,
    "Parent feature",
    "Parent primer",
    "GATCCG",
    "Parent synthetic notes",
  );
  const current = nativeDocument(
    "Current product.dna",
    NATIVE_CURRENT_RESIDUES,
    1,
    "Current feature",
    "Current primer",
    "TAGCG",
    "Current synthetic notes",
  );
  const history = nativeHistoryFor(parent, current);
  const { writeSnapgeneNativeHistoryDna } = await import("./history-snapgene-writer.js");
  const bytes = requireOk(writeSnapgeneNativeHistoryDna(current, history), "write native source");
  const parsed = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: DOCUMENT_ID,
      revision: current.revision,
      name: current.name,
    }),
    "parse native source",
  );
  const decoded = requireOk(
    decodeSnapgeneNativeDocumentHistory(parsed),
    "decode native source history",
  );
  if (decoded === null) throw new Error("native source has no History");
  return { bytes, document: parsed, history: decoded };
}

function nativeContext(
  source: {
    readonly bytes: Uint8Array;
    readonly document: MoleculeDocument;
    readonly history: HistoryGraph;
  },
  diagnostics: readonly {
    readonly code: string;
    readonly path: string;
    readonly message: string;
    readonly severity: "error" | "warning";
  }[] = [],
): NativePreservationContext {
  return requireOk(
    createNativePreservationContext({
      bytes: source.bytes,
      document: source.document,
      history: source.history,
      decodeDiagnostics: diagnostics,
      diagnostics,
    }),
    "create native context",
  );
}

function parseFixture(bytes: Uint8Array): MoleculeDocument {
  return requireOk(
    parseSnapGeneDna(bytes, { documentId: DOCUMENT_ID, revision: 0, name: "Fixture" }),
    "parse fixture",
  );
}

// Minimal manual native History builder for malformed/unknown/unavailable cases.
const PACKED_BASE_CODES: Readonly<Record<string, number>> = Object.freeze({
  G: 0,
  A: 1,
  T: 2,
  C: 3,
});

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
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

function packResidues(residues: string): Uint8Array {
  const bytes = new Uint8Array(Math.ceil(residues.length / 4));
  for (let index = 0; index < bytes.length; index += 1) {
    const chunk = Math.min(4, residues.length - index * 4);
    let byte = 0;
    for (let slot = 0; slot < chunk; slot += 1) {
      const base = residues.charAt(index * 4 + slot);
      byte |= (PACKED_BASE_CODES[base] ?? 0) << ((chunk - 1 - slot) * 2);
    }
    bytes[index] = byte;
  }
  return bytes;
}

function encodeXz(bytes: Uint8Array): Uint8Array {
  initWasmSync();
  return compress(bytes, { format: "xz", level: 6 });
}

function nativeFeatureBlock(name: string): Uint8Array {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Features nextValidID="2" xmlns="http://www.snapgene.com/snapgene_data"><Feature recentID="1" name="${name}" type="misc_feature" directionality="1"><Segment range="1-3" color="#112233" type="standard"/></Feature></Features>`;
  return tlv(0x0a, xml);
}

function encodeNodePacket(
  nodeId: number,
  residues: string,
  innerBlocks: readonly Uint8Array[] = [],
): Uint8Array {
  const compressed = encodeXz(concatBytes(innerBlocks));
  const packed = packResidues(residues);
  const region = concatBytes([
    uint32(1),
    uint32(0),
    Uint8Array.of(1),
    uint32(residues.length),
    packed,
    Uint8Array.of(0x1e),
    uint32(compressed.length),
  ]);
  const header = concatBytes([
    uint32(nodeId),
    Uint8Array.of(1),
    uint32(region.length),
    uint32(residues.length),
    Uint8Array.of(0x02),
  ]);
  return concatBytes([header, region, compressed]);
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function nodeXml(
  attributes: Readonly<Record<string, string>>,
  children: readonly string[] = [],
): string {
  const attrs = Object.entries(attributes)
    .map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`)
    .join("");
  return children.length === 0 ? `<Node${attrs}/>` : `<Node${attrs}>${children.join("")}</Node>`;
}

function nativeFile(
  currentResidues: string,
  treeXml: string,
  packets: readonly Uint8Array[],
): Uint8Array {
  return buildDnaFile([
    cookieBlock(),
    dnaBlock(0x02, currentResidues),
    nativeFeatureBlock("Current feature"),
    tlv(0x07, encodeXz(new TextEncoder().encode(treeXml))),
    ...packets.map((packet) => tlv(0x0b, packet)),
  ]);
}

function packetWithRole(
  context: NativePreservationContext,
  role: NativePreservationContext["packetInventory"][number]["role"],
): NativePreservationContext["packetInventory"][number] {
  const packet = context.packetInventory.find((entry) => entry.role === role);
  if (packet === undefined) throw new Error(`missing packet role ${role}`);
  return packet;
}

function expectPlanFailure(
  input: Parameters<typeof planNativeSerialization>[0],
  code: string,
): void {
  const plan = planNativeSerialization(input);
  expect(plan.ok).toBe(false);
  if (!plan.ok) {
    expect(plan.diagnostics[0]?.code).toBe(code);
  }
}

function expectPlanRecordDisposition(
  input: Parameters<typeof planNativeSerialization>[0],
  recordId: string,
  disposition: string,
): void {
  const plan = requireOk(planNativeSerialization(input), "plan with disposition");
  expect(plan.records.find((record) => record.recordId === recordId)?.disposition).toBe(
    disposition,
  );
}

function expectMissingSourceDowngrade(
  context: NativePreservationContext,
  document: MoleculeDocument,
  history: HistoryGraph | null,
): void {
  const assessment = assessmentFor(context, null as unknown as Uint8Array, {
    document,
    history,
  });
  expect(assessment.contextFreshness.status).toBe("source-missing");
  expect(assessment.levels.every((entry) => entry.eligible === false)).toBe(true);
}

function expectFreshContext(
  context: NativePreservationContext,
  bytes: Uint8Array,
  document: MoleculeDocument,
  history: HistoryGraph | null,
): void {
  const assessment = assessmentFor(context, bytes, { document, history });
  expect(assessment.contextFreshness.fresh).toBe(true);
}

describe("native history preservation", () => {
  beforeAll(() => {
    initWasmSync();
  });

  it("creates an immutable source-bound context with packet inventory and native associations", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.packetInventory)).toBe(true);
    expect(Object.isFrozen(context.packetInventory[0])).toBe(true);

    expect(context.source.sourceId).toBe(`snapgene-source:${sha256Hex(source.bytes)}`);
    expect(context.source.contentDigest).toEqual({
      algorithm: "sha256",
      value: sha256Hex(source.bytes),
    });
    expect(context.source.byteLength).toBe(source.bytes.length);
    expect(context.source.locator).toEqual({
      kind: "content-digest",
      value: sha256Hex(source.bytes),
    });
    expect(context.source.encoding.packetCount).toBe(context.packetInventory.length);
    expect(context.packetOrder).toEqual(context.packetInventory.map((packet) => packet.recordId));

    const roles = context.packetInventory.map((packet) => packet.role);
    expect(roles).toContain("cookie");
    expect(roles).toContain("dna");
    expect(roles).toContain("features");
    expect(roles).toContain("primers");
    expect(roles).toContain("notes");
    expect(roles).toContain("history-tree");
    expect(roles).toContain("history-node");
    const tree = context.packetInventory.find((packet) => packet.role === "history-tree");
    const node = context.packetInventory.find((packet) => packet.role === "history-node");
    expect(tree?.encoding.compression).toBe("xz");
    expect(node?.encoding.nestedSpanTypes).toContain(1);
    expect(node?.encoding.nestedCompression).toBe("xz");
    expect(node?.payloadRef.kind).toBe("retained-metadata-block");
    expect(node?.nativeNodeId).not.toBeNull();
    expect(JSON.stringify(context)).not.toContain("payloadBase64");

    expect(context.nativeHistory.status).toBe("valid");
    expect(context.nativeHistory.treePacketRecordIds).toHaveLength(1);
    expect(context.nativeHistory.nodePacketRecordIds).toHaveLength(1);
    expect(context.nativeHistory.associations.length).toBeGreaterThan(0);
    expect(context.nativeHistory.nodes.some((entry) => entry.eventId !== null)).toBe(true);
    const eventProvenance = context.provenance.find(
      (entry) => entry.subjectKind === "history-event",
    );
    expect(eventProvenance?.identityBasis).toBe("native-node-id");
    expect(eventProvenance?.nativeId).toMatch(/^native-node:\d+$/u);
    expect(context.provenance.some((entry) => entry.provenance === "recorded")).toBe(true);
    expect(context.warnings).toEqual([]);

    const attached = requireOk(
      attachNativePreservationContext(source.document, context, source.history),
      "attach context",
    );
    const persisted = readPersistedNativePreservationContext(attached.document);
    expect(persisted.ok).toBe(true);
    const mismatch = createNativePreservationContext({
      bytes: source.bytes,
      document: {
        ...source.document,
        residues: "TATCTAGCGATCTGAC",
      },
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.diagnostics[0]?.code).toBe("native-preservation.source-document-mismatch");
    }
  });

  it("maps native history identities by node IDs rather than captions, residues or height", () => {
    const build = (name: string, residues: string, sourceResidues: string) => {
      const tree = `<HistoryTree>${nodeXml(
        {
          name,
          type: "DNA",
          seqLen: String(residues.length),
          strandedness: "double",
          ID: "1",
          circular: "0",
          operation: "gibsonAssembly",
        },
        [
          nodeXml({
            name: `${name} source`,
            type: "DNA",
            seqLen: String(sourceResidues.length),
            strandedness: "double",
            ID: "0",
            circular: "0",
            operation: "amplifyFragment",
          }),
        ],
      )}</HistoryTree>`;
      const bytes = nativeFile(residues, tree, [
        encodeNodePacket(0, sourceResidues, [nativeFeatureBlock(`${name} feature`)]),
      ]);
      const parsed = parseSnapGeneDna(bytes, {
        documentId: DOCUMENT_ID,
        revision: 0,
        name,
      });
      if (!parsed.ok) throw new Error("caption-stability source did not parse");
      return requireOk(
        createNativePreservationContext({ bytes, document: parsed.value }),
        "caption-stability context",
      );
    };
    const left = build("Alpha caption", "ATGCGTACGTAG", "ATGCGTAC");
    const right = build("Beta caption", "TGCATGCATGCA", "GGGGCCCC");
    const mappings = (context: NativePreservationContext) =>
      context.provenance
        .filter((entry) => entry.subjectKind.startsWith("history-"))
        .map((entry) => ({
          subjectKind: entry.subjectKind,
          nativeId: entry.nativeId,
          applicationId: entry.applicationId,
          identityBasis: entry.identityBasis,
        }));
    expect(mappings(left)).toEqual(mappings(right));
    expect(mappings(left).some((entry) => entry.applicationId === "snapgene:native:event:0")).toBe(
      true,
    );
    expect(left.packetOrder).toEqual(right.packetOrder);

    const deepTree = `<HistoryTree>${nodeXml(
      {
        name: "Deep product",
        type: "DNA",
        seqLen: "13",
        strandedness: "double",
        ID: "2",
        circular: "0",
        operation: "gibsonAssembly",
      },
      [
        nodeXml(
          {
            name: "Middle",
            type: "DNA",
            seqLen: "10",
            strandedness: "double",
            ID: "1",
            circular: "0",
            operation: "amplifyFragment",
          },
          [
            nodeXml({
              name: "Leaf",
              type: "DNA",
              seqLen: "8",
              strandedness: "double",
              ID: "0",
              circular: "0",
              operation: "amplifyFragment",
            }),
          ],
        ),
      ],
    )}</HistoryTree>`;
    const deepBytes = nativeFile("ATGCGTACGTAGC", deepTree, [
      encodeNodePacket(0, "ATGCGTAC", [nativeFeatureBlock("Leaf feature")]),
    ]);
    const deepParsed = parseSnapGeneDna(deepBytes, {
      documentId: DOCUMENT_ID,
      revision: 0,
      name: "Deep product",
    });
    if (!deepParsed.ok) throw new Error("height-stability source did not parse");
    const deepContext = requireOk(
      createNativePreservationContext({ bytes: deepBytes, document: deepParsed.value }),
      "height-stability context",
    );
    const nodeZeroMappings = (context: NativePreservationContext) =>
      context.provenance
        .filter((entry) => entry.nativeId === "native-node:0")
        .map((entry) => ({
          subjectKind: entry.subjectKind,
          nativeId: entry.nativeId,
          applicationId: entry.applicationId,
          identityBasis: entry.identityBasis,
        }));
    expect(nodeZeroMappings(left)).toEqual(nodeZeroMappings(deepContext));
  });

  it("inventories repeated packet types, unknown metadata and warnings without copying bytes", () => {
    const bytes = new Uint8Array(readFileSync(preservationFixture));
    const parsedResult = parseSnapGeneDna(bytes, {
      documentId: DOCUMENT_ID,
      revision: 0,
      name: "Preservation fixture",
    });
    expect(parsedResult.ok).toBe(true);
    if (!parsedResult.ok) return;
    expect(snapgeneBytesContainPreservationHistory(bytes)).toBe(true);
    const context = requireOk(
      createNativePreservationContext({
        bytes,
        document: parsedResult.value,
        diagnostics: parsedResult.diagnostics,
      }),
      "create preservation context",
    );
    const repeated = context.packetInventory.filter((packet) => packet.role === "history-node");
    expect(repeated.map((packet) => packet.occurrence)).toEqual([0, 1]);
    expect(new Set(repeated.map((packet) => packet.recordId)).size).toBe(2);
    expect(context.packetOrder).toEqual(context.packetInventory.map((packet) => packet.recordId));
    expect(context.nativeHistory.status).toBe("legacy-opaque");
    expect(context.nativeHistory.nodePacketRecordIds).toHaveLength(2);

    const unknownKinds = new Set(context.unknownMetadata.records.map((record) => record.kind));
    expect(unknownKinds.has("unknown-packet")).toBe(true);
    expect(unknownKinds.has("feature-unknown-attribute")).toBe(true);
    expect(unknownKinds.has("feature-raw-child")).toBe(true);
    expect(unknownKinds.has("unmapped-primer")).toBe(true);
    expect(context.warnings.map((entry) => entry.code)).toEqual(
      expect.arrayContaining([
        "codec.dna.feature-attribute-unknown",
        "codec.dna.primer-sequence-unprovable",
      ]),
    );
    expect(JSON.stringify(context)).not.toContain("payloadBase64");
    expect(JSON.stringify(context)).not.toContain(Buffer.from("unknown-packet").toString("base64"));
  });

  it("assesses unchanged native preservation and gates unsupported capabilities", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    const assessment = assessmentFor(context, source.bytes, {
      document: source.document,
      history: source.history,
    });
    expect(assessment.contextFreshness.status).toBe("fresh");
    expect(assessment.contextFreshness.fresh).toBe(true);
    expect(level(assessment, "PRESERVE-0")).toMatchObject({
      status: "SUPPORTED",
      eligible: true,
    });
    expect(level(assessment, "PRESERVE-0").providedEvidence).toEqual(
      expect.arrayContaining([`source-sha256:${sha256Hex(source.bytes)}`]),
    );
    expect(level(assessment, "PRESERVE-1")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(assessment, "PRESERVE-2").eligible).toBe(false);

    expect(capability(assessment, "Read").status).toBe("SUPPORTED");
    expect(capability(assessment, "Display").status).toBe("SUPPORTED");
    expect(capability(assessment, "Recover").status).toBe("SUPPORTED");
    expect(capability(assessment, "Execute")).toMatchObject({ status: "REFUSED" });
    expect(capability(assessment, "Execute").reasonCodes).toContain(
      NATIVE_REASON_CODES.writerDisabled,
    );
    expect(capability(assessment, "Preserve unchanged")).toMatchObject({
      status: "SUPPORTED",
    });
    expect(capability(assessment, "Preserve unchanged").reasonCodes).toEqual(
      expect.arrayContaining([
        NATIVE_REASON_CODES.unchanged,
        NATIVE_REASON_CODES.unknownMetadataPreserved,
      ]),
    );
    expect(capability(assessment, "Create native History")).toMatchObject({
      status: "REFUSED",
    });
    expect(capability(assessment, "Create native History").reasonCodes).toContain(
      NATIVE_REASON_CODES.writerDisabled,
    );
    expect(capability(assessment, "Extend imported History")).toMatchObject({
      status: "REFUSED",
    });
    expect(capability(assessment, "Exchange safely")).toMatchObject({ status: "REFUSED" });
    expect(capability(assessment, "Exchange safely").reasonCodes).toEqual(
      expect.arrayContaining([
        NATIVE_REASON_CODES.writerDisabled,
        NATIVE_REASON_CODES.exchangeUnverified,
      ]),
    );
    expect(NATIVE_PRESERVATION_WRITER_DISPATCH.enabled).toBe(false);
    expect(NATIVE_PRESERVATION_WRITER_DISPATCH.emitsNativeBytes).toBe(false);
  });

  it("plans unchanged records as COPY_UNCHANGED without emitting native bytes", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    const plan = requireOk(
      planNativeSerialization({
        context,
        sourceBytes: source.bytes,
        imported: { document: source.document, history: source.history },
        current: { document: source.document, history: source.history },
      }),
      "plan unchanged",
    );
    expect(plan.status).toBe("planned");
    expect(plan.emitsNativeBytes).toBe(false);
    expect(plan.writerDispatch).toBe("disabled");
    expect(plan.diagnostics).toEqual([]);
    expect(plan.records.every((record) => record.disposition === "COPY_UNCHANGED")).toBe(true);
    for (const record of plan.records) {
      expect(record.requiredEvidence).toEqual([...NATIVE_DISPOSITION_EVIDENCE.COPY_UNCHANGED]);
    }
    expect(plan.records.map((record) => record.recordId)).toEqual(
      expect.arrayContaining([
        ...context.packetOrder,
        "document:primary",
        ...source.history.events.map((event) => `history-event:${event.id}`),
        ...source.history.states.map((state) => `history-state:${state.stateId}`),
      ]),
    );
    expect(plan.dependencyOrder).toHaveLength(plan.records.length);
  });

  it("refuses PRESERVE-1 for changed documents without native History while planning regeneration", () => {
    const bytes = new Uint8Array(readFileSync(noHistoryFixture));
    const document = parseFixture(bytes);
    const context = requireOk(
      createNativePreservationContext({ bytes, document }),
      "create no-history context",
    );
    expect(context.nativeHistory.status).toBe("absent");
    const changed: MoleculeDocument = {
      ...document,
      name: "Changed name",
      metadata: {
        ...document.metadata,
        properties: {
          ...(document.metadata["properties"] as Record<string, unknown>),
          description: "Changed description",
        },
      },
    };
    const assessment = assessmentFor(
      context,
      bytes,
      { document, history: null },
      {
        document: changed,
        history: null,
      },
    );
    expect(level(assessment, "PRESERVE-0")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(assessment, "PRESERVE-0").reasonCodes).toContain(
      NATIVE_REASON_CODES.changedDocument,
    );
    expect(level(assessment, "PRESERVE-1")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(assessment, "PRESERVE-1").reasonCodes).toContain(
      NATIVE_REASON_CODES.absentHistory,
    );
    expect(level(assessment, "PRESERVE-2")).toMatchObject({ eligible: false });
    expect(level(assessment, "PRESERVE-2").reasonCodes).toContain(
      NATIVE_REASON_CODES.absentHistory,
    );
    expect(capability(assessment, "Preserve unchanged").status).toBe("UNSUPPORTED");
    expect(capability(assessment, "Preserve unchanged").reasonCodes).toContain(
      NATIVE_REASON_CODES.changedDocument,
    );

    const plan = requireOk(
      planNativeSerialization({
        context,
        sourceBytes: bytes,
        imported: { document, history: null },
        current: { document: changed, history: null },
      }),
      "plan changed document",
    );
    expect(plan.status).toBe("planned");
    const primary = plan.records.find((record) => record.recordId === "document:primary");
    expect(primary?.disposition).toBe("REGENERATE");
    const cookie = context.packetInventory.find((packet) => packet.role === "cookie");
    const dna = context.packetInventory.find((packet) => packet.role === "dna");
    const notes = context.packetInventory.find((packet) => packet.role === "notes");
    expect(plan.records.find((record) => record.recordId === cookie?.recordId)?.disposition).toBe(
      "REGENERATE",
    );
    expect(plan.records.find((record) => record.recordId === dna?.recordId)?.disposition).toBe(
      "COPY_UNCHANGED",
    );
    if (notes !== undefined) {
      expect(plan.records.find((record) => record.recordId === notes.recordId)?.disposition).toBe(
        "REGENERATE",
      );
    }
  });

  it("refuses PRESERVE-1 for non-Description changes on fresh valid native History", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    const branchName = source.history.branches[0]?.name;
    const renamed: MoleculeDocument = {
      ...source.document,
      name: "Renamed with retained native History",
    };
    const currentHistory = requireOk(
      decodeSnapgeneNativeDocumentHistory(renamed, branchName === undefined ? {} : { branchName }),
      "decode renamed native history",
    );
    expect(currentHistory).not.toBeNull();
    if (currentHistory === null) return;
    const assessment = assessmentFor(
      context,
      source.bytes,
      { document: source.document, history: source.history },
      { document: renamed, history: currentHistory },
    );
    expect(level(assessment, "PRESERVE-1")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(assessment, "PRESERVE-1").reasonCodes).toContain(
      NATIVE_REASON_CODES.historyNeutralUnsupported,
    );
  });

  it("keeps stale current History snapshots refused for PRESERVE-1 Description changes", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    const properties = source.document.metadata["properties"] as Record<string, unknown>;
    const changedDescription: MoleculeDocument = {
      ...source.document,
      metadata: {
        ...source.document.metadata,
        properties: {
          ...properties,
          description: "Updated description with stale History snapshot",
        },
      },
    };
    const assessment = assessmentFor(
      context,
      source.bytes,
      { document: source.document, history: source.history },
      { document: changedDescription, history: source.history },
    );
    expect(level(assessment, "PRESERVE-1")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(assessment, "PRESERVE-1").reasonCodes).toContain(
      NATIVE_REASON_CODES.currentStateMismatch,
    );
  });

  it("refuses history-neutral preservation when opaque History dependencies cannot be validated", () => {
    const bytes = new Uint8Array(readFileSync(legacyHistoryFixture));
    const document = parseFixture(bytes);
    const context = requireOk(
      createNativePreservationContext({ bytes, document }),
      "create legacy context",
    );
    expect(context.nativeHistory.status).toBe("legacy-opaque");
    const changed: MoleculeDocument = { ...document, name: "Changed opaque history" };
    const assessment = assessmentFor(
      context,
      bytes,
      { document, history: null },
      {
        document: changed,
        history: null,
      },
    );
    expect(level(assessment, "PRESERVE-1")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(assessment, "PRESERVE-1").reasonCodes).toContain(
      NATIVE_REASON_CODES.historyDependencyUnknown,
    );
    expect(level(assessment, "PRESERVE-0")).toMatchObject({ eligible: false });
    expect(level(assessment, "PRESERVE-0").reasonCodes).toContain(
      NATIVE_REASON_CODES.changedDocument,
    );
  });

  it("supports a bounded History extension only when prior records remain intact", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    const nextDocument: MoleculeDocument = {
      ...source.document,
      revision: source.document.revision + 1,
      residues: NATIVE_EXTENDED_RESIDUES,
      name: "Extended product.dna",
    };
    let counter = 100;
    const clock = {
      now: () => NOW,
      nextId: (prefix: string): string => {
        counter += 1;
        return `${prefix}:extension:${String(counter)}`;
      },
    };
    const insertSummary = {
      manipulation: "insertAt",
      val1: String(source.document.residues.length),
    };
    const extendedHistory = appendSnapshotEvent(source.history, {
      inputDocument: source.document,
      outputDocument: nextDocument,
      label: "insert",
      parameters: insertSummary,
      contribution: { kind: "unknown", raw: insertSummary },
      clock,
    });
    const assessment = assessmentFor(
      context,
      source.bytes,
      { document: source.document, history: source.history },
      { document: nextDocument, history: extendedHistory },
    );
    expect(level(assessment, "PRESERVE-2")).toMatchObject({
      status: "SUPPORTED",
      eligible: true,
    });
    expect(level(assessment, "PRESERVE-2").reasonCodes).toContain(
      NATIVE_REASON_CODES.historyExtension,
    );
    expect(level(assessment, "PRESERVE-2").providedEvidence).toContain(
      "profiles:snapgene-native-history-insert-literal-base-linear-v1",
    );
    expect(level(assessment, "PRESERVE-1")).toMatchObject({ eligible: false });
    expect(capability(assessment, "Execute")).toMatchObject({ status: "REFUSED" });
    expect(capability(assessment, "Execute").reasonCodes).toContain(
      NATIVE_REASON_CODES.writerDisabled,
    );
    expect(capability(assessment, "Extend imported History")).toMatchObject({
      status: "REFUSED",
    });
    expect(capability(assessment, "Extend imported History").reasonCodes).toContain(
      NATIVE_REASON_CODES.writerDisabled,
    );
    expect(capability(assessment, "Preserve unchanged").reasonCodes).toEqual(
      expect.arrayContaining([
        NATIVE_REASON_CODES.changedDocument,
        NATIVE_REASON_CODES.changedHistory,
      ]),
    );

    const plan = requireOk(
      planNativeSerialization({
        context,
        sourceBytes: source.bytes,
        imported: { document: source.document, history: source.history },
        current: { document: nextDocument, history: extendedHistory },
      }),
      "plan extension",
    );
    expect(plan.status).toBe("planned");
    const treeRecord = context.packetInventory.find((packet) => packet.role === "history-tree");
    const nodeRecord = context.packetInventory.find((packet) => packet.role === "history-node");
    expect(
      plan.records.find((record) => record.recordId === treeRecord?.recordId)?.disposition,
    ).toBe("REGENERATE");
    expect(
      plan.records.find((record) => record.recordId === nodeRecord?.recordId)?.disposition,
    ).toBe("COPY_UNCHANGED");
    const newEventId = extendedHistory.currentEventId;
    const newStateId = extendedHistory.currentStateId;
    expect(
      plan.records.find((record) => record.recordId === `history-event:${newEventId}`)?.disposition,
    ).toBe("ADD");
    expect(
      plan.records.find((record) => record.recordId === `history-state:${newStateId}`)?.disposition,
    ).toBe("ADD");
    const order = plan.dependencyOrder;
    expect(order.indexOf(`history-event:${newEventId}`)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(`history-state:${newStateId}`)).toBeGreaterThan(
      order.indexOf(`history-event:${newEventId}`),
    );
    const newEventRecord = plan.records.find(
      (record) => record.recordId === `history-event:${newEventId}`,
    );
    expect(newEventRecord?.dependencyIds).toEqual(
      expect.arrayContaining([
        `history-event:${source.history.currentEventId}`,
        `history-state:${source.history.currentStateId}`,
      ]),
    );
    const newStateRecord = plan.records.find(
      (record) => record.recordId === `history-state:${newStateId}`,
    );
    expect(newStateRecord?.dependencyIds).toEqual([`history-event:${newEventId}`]);

    const rewrittenHistory: HistoryGraph = {
      ...extendedHistory,
      events: extendedHistory.events.map((event) =>
        event.id === source.history.events[0]?.id
          ? { ...event, operation: { ...event.operation, label: "Rewritten" } }
          : event,
      ),
    };
    expect(parseHistoryGraph(rewrittenHistory).ok).toBe(true);
    const rewrittenAssessment = assessmentFor(
      context,
      source.bytes,
      { document: source.document, history: source.history },
      { document: nextDocument, history: rewrittenHistory },
    );
    expect(level(rewrittenAssessment, "PRESERVE-2")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(rewrittenAssessment, "PRESERVE-2").reasonCodes).toContain(
      NATIVE_REASON_CODES.priorRecordRewritten,
    );
    expect(capability(rewrittenAssessment, "Extend imported History").status).toBe("UNSUPPORTED");
    const refusedPlan = requireOk(
      planNativeSerialization({
        context,
        sourceBytes: source.bytes,
        imported: { document: source.document, history: source.history },
        current: { document: nextDocument, history: rewrittenHistory },
      }),
      "plan rewritten history",
    );
    expect(refusedPlan.status).toBe("refused");
    expect(refusedPlan.records.some((record) => record.disposition === "REFUSE")).toBe(true);
    expect(refusedPlan.diagnostics.map((entry) => entry.code)).toContain(
      NATIVE_REASON_CODES.planUnsupportedChange,
    );
  });

  it("requires a supported operation profile before PRESERVE-2 or extension planning", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    let counter = 200;
    const clock = {
      now: () => NOW,
      nextId: (prefix: string): string => {
        counter += 1;
        return `${prefix}:profile-control:${String(counter)}`;
      },
    };
    const extendWith = (
      residues: string,
      label: string,
      summary: Readonly<Record<string, string>>,
    ): { readonly document: MoleculeDocument; readonly history: HistoryGraph } => {
      const document: MoleculeDocument = {
        ...source.document,
        revision: source.document.revision + 1,
        residues,
      };
      return {
        document,
        history: appendSnapshotEvent(source.history, {
          inputDocument: source.document,
          outputDocument: document,
          label,
          parameters: summary,
          contribution: { kind: "unknown", raw: summary },
          clock,
        }),
      };
    };

    const unsupported = extendWith(NATIVE_EXTENDED_RESIDUES, "mutate", {
      manipulation: "insertAt",
      val1: String(source.document.residues.length),
    });
    const unsupportedAssessment = assessmentFor(
      context,
      source.bytes,
      { document: source.document, history: source.history },
      unsupported,
    );
    expect(level(unsupportedAssessment, "PRESERVE-2")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(unsupportedAssessment, "PRESERVE-2").reasonCodes).toContain(
      NATIVE_REASON_CODES.unsupportedProfile,
    );
    expect(capability(unsupportedAssessment, "Extend imported History")).toMatchObject({
      status: "UNSUPPORTED",
    });

    const malformed = extendWith(NATIVE_EXTENDED_RESIDUES, "insert", {
      manipulation: "insertAt",
      val1: "not-a-position",
    });
    const malformedAssessment = assessmentFor(
      context,
      source.bytes,
      { document: source.document, history: source.history },
      malformed,
    );
    expect(level(malformedAssessment, "PRESERVE-2")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(malformedAssessment, "PRESERVE-2").reasonCodes).toContain(
      NATIVE_REASON_CODES.malformedProfile,
    );

    const paddedSummary = {
      manipulation: "insertAt",
      val1: `0${String(source.document.residues.length)}`,
    };
    const padded = extendWith(NATIVE_EXTENDED_RESIDUES, "insert", paddedSummary);
    const paddedAssessment = assessmentFor(
      context,
      source.bytes,
      { document: source.document, history: source.history },
      padded,
    );
    expect(level(paddedAssessment, "PRESERVE-2")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(paddedAssessment, "PRESERVE-2").reasonCodes).toContain(
      NATIVE_REASON_CODES.malformedProfile,
    );

    const modifierSummary = {
      manipulation: "insertAt",
      val1: String(source.document.residues.length),
    };
    const modifierDocument: MoleculeDocument = {
      ...source.document,
      revision: source.document.revision + 1,
      residues: NATIVE_EXTENDED_RESIDUES,
    };
    const modifierEvent = {
      document: modifierDocument,
      history: appendSnapshotEvent(source.history, {
        inputDocument: source.document,
        outputDocument: modifierDocument,
        label: "insert",
        parameters: {
          ...modifierSummary,
          snapgene: {
            modifier: {
              attributes: { action: "insertBases" },
              xml: "<Manipulation/>",
            },
          },
        },
        contribution: { kind: "unknown", raw: modifierSummary },
        clock,
      }),
    };
    const modifierAssessment = assessmentFor(
      context,
      source.bytes,
      { document: source.document, history: source.history },
      modifierEvent,
    );
    expect(level(modifierAssessment, "PRESERVE-2")).toMatchObject({
      status: "UNSUPPORTED",
      eligible: false,
    });
    expect(level(modifierAssessment, "PRESERVE-2").reasonCodes).toContain(
      NATIVE_REASON_CODES.unsupportedProfile,
    );

    const refusedPlan = requireOk(
      planNativeSerialization({
        context,
        sourceBytes: source.bytes,
        imported: { document: source.document, history: source.history },
        current: unsupported,
      }),
      "plan unsupported profile extension",
    );
    expect(refusedPlan.status).toBe("refused");
    expect(
      refusedPlan.records.find(
        (record) => record.recordId === `history-event:${unsupported.history.currentEventId}`,
      )?.disposition,
    ).toBe("REFUSE");
    expect(refusedPlan.diagnostics.map((entry) => entry.code)).toContain(
      NATIVE_REASON_CODES.planUnsupportedChange,
    );

    const replacedResidues = `C${source.document.residues.slice(1)}`;
    const replaced = extendWith(replacedResidues, "replace", {});
    const replacedAssessment = assessmentFor(
      context,
      source.bytes,
      { document: source.document, history: source.history },
      replaced,
    );
    expect(level(replacedAssessment, "PRESERVE-2")).toMatchObject({
      status: "SUPPORTED",
      eligible: true,
    });
    expect(level(replacedAssessment, "PRESERVE-2").providedEvidence).toContain(
      "profiles:snapgene-native-history-replace-complement-empty-summary-linear-v1",
    );
    const planned = requireOk(
      planNativeSerialization({
        context,
        sourceBytes: source.bytes,
        imported: { document: source.document, history: source.history },
        current: replaced,
      }),
      "plan replace continuation",
    );
    expect(planned.status).toBe("planned");
  });

  it("validates supplied History against the History decoded from source bytes", async () => {
    const source = await nativeSource();
    const mismatched: HistoryGraph = {
      ...source.history,
      events: source.history.events.map((event) => ({
        ...event,
        operation: { ...event.operation, label: "Different" },
      })),
    };
    const mismatchedContext = createNativePreservationContext({
      bytes: source.bytes,
      document: source.document,
      history: mismatched,
    });
    expect(mismatchedContext.ok).toBe(false);
    if (!mismatchedContext.ok) {
      expect(mismatchedContext.diagnostics[0]?.code).toBe(
        "native-preservation.source-history-mismatch",
      );
      expect(mismatchedContext.diagnostics[0]?.path).toBe("$.history");
    }

    const hiddenHistory = createNativePreservationContext({
      bytes: source.bytes,
      document: source.document,
      history: null,
    });
    expect(hiddenHistory.ok).toBe(false);
    if (!hiddenHistory.ok) {
      expect(hiddenHistory.diagnostics[0]?.code).toBe(
        "native-preservation.source-history-mismatch",
      );
    }

    const malformedHistory = createNativePreservationContext({
      bytes: source.bytes,
      document: source.document,
      history: { schemaVersion: 1 } as unknown as HistoryGraph,
    });
    expect(malformedHistory.ok).toBe(false);

    const matching = createNativePreservationContext({
      bytes: source.bytes,
      document: source.document,
      history: source.history,
    });
    expect(matching.ok).toBe(true);
  });

  it("downgrades eligibility on missing or stale source and rejects stale context", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    const missing = verifyNativePreservationContext(context, {
      sourceBytes: null,
      imported: { document: source.document, history: source.history },
    });
    expect(missing).toMatchObject({ status: "source-missing", fresh: false });
    expect(missing.reasonCodes).toContain(NATIVE_REASON_CODES.sourceMissing);

    const missingAssessment = assessmentFor(context, null as unknown as Uint8Array, {
      document: source.document,
      history: source.history,
    });
    expect(missingAssessment.levels.every((entry) => entry.eligible === false)).toBe(true);
    expect(missingAssessment.levels.every((entry) => entry.status === "UNSUPPORTED")).toBe(true);
    expect(missingAssessment.levels[0]?.reasonCodes).toContain(NATIVE_REASON_CODES.sourceMissing);
    expect(capability(missingAssessment, "Preserve unchanged")).toMatchObject({
      status: "REFUSED",
    });
    const missingPlan = planNativeSerialization({
      context,
      sourceBytes: null,
      imported: { document: source.document, history: source.history },
      current: { document: source.document, history: source.history },
    });
    expect(missingPlan.ok).toBe(false);
    if (!missingPlan.ok) {
      expect(missingPlan.diagnostics[0]?.code).toBe(NATIVE_REASON_CODES.planMissingSource);
    }

    const mutated = new Uint8Array(source.bytes);
    mutated[mutated.length - 1] = (mutated[mutated.length - 1] ?? 0) ^ 0xff;
    const stale = verifyNativePreservationContext(context, {
      sourceBytes: mutated,
      imported: { document: source.document, history: source.history },
    });
    expect(stale).toMatchObject({ status: "stale", fresh: false });
    expect(stale.reasonCodes).toContain(NATIVE_REASON_CODES.sourceStale);
    const staleAssessment = assessmentFor(context, mutated, {
      document: source.document,
      history: source.history,
    });
    expect(capability(staleAssessment, "Preserve unchanged")).toMatchObject({ status: "REFUSED" });
    expect(level(staleAssessment, "PRESERVE-0")).toMatchObject({ eligible: false });
    const stalePlan = planNativeSerialization({
      context,
      sourceBytes: mutated,
      imported: { document: source.document, history: source.history },
      current: { document: source.document, history: source.history },
    });
    expect(stalePlan.ok).toBe(false);
    if (!stalePlan.ok) {
      expect(stalePlan.diagnostics[0]?.code).toBe(NATIVE_REASON_CODES.planStaleContext);
    }

    const mutatedMetadataDocument: MoleculeDocument = {
      ...source.document,
      metadata: {
        ...source.document.metadata,
        snapgene: {
          ...(source.document.metadata["snapgene"] as Record<string, unknown>),
          blockOrder: [
            {
              role: "raw",
              type: 0x03,
              payloadBase64: "AAAA",
            },
          ],
        },
      },
    };
    const retainedMismatch = verifyNativePreservationContext(context, {
      sourceBytes: source.bytes,
      imported: { document: source.document, history: source.history },
      current: { document: mutatedMetadataDocument, history: source.history },
    });
    expect(retainedMismatch.fresh).toBe(false);
    expect(retainedMismatch.reasonCodes).toContain(NATIVE_REASON_CODES.retainedMetadataMismatch);
  });

  it("distinguishes unknown operations from malformed History and preserves unknown elements", () => {
    const treeXml = `<HistoryTree>${nodeXml(
      {
        name: "Product",
        type: "DNA",
        seqLen: "12",
        strandedness: "double",
        ID: "1",
        circular: "0",
        operation: "gibsonAssembly",
      },
      [
        "<Mystery>keep</Mystery>",
        nodeXml({
          customFlag: "yes",
          type: "DNA",
          seqLen: "8",
          strandedness: "double",
          ID: "0",
          circular: "0",
        }),
      ],
    )}</HistoryTree>`;
    const bytes = nativeFile("ATGCGTACGTAG", treeXml, [
      encodeNodePacket(0, "ATGCGTAC", [nativeFeatureBlock("Source feature")]),
    ]);
    const document = parseSnapGeneDna(bytes, {
      documentId: DOCUMENT_ID,
      revision: 0,
      name: "Unknown metadata",
    });
    expect(document.ok).toBe(true);
    if (!document.ok) return;
    const context = requireOk(
      createNativePreservationContext({ bytes, document: document.value }),
      "create unknown-op context",
    );
    const decodedHistory = requireOk(
      decodeSnapgeneNativeDocumentHistory(document.value),
      "decode unknown-op history",
    );
    expect(context.nativeHistory.status).toBe("valid");
    const unknownKinds = new Set(context.unknownMetadata.records.map((record) => record.kind));
    expect(unknownKinds.has("history-tree-element")).toBe(true);
    expect(unknownKinds.has("history-node-attribute")).toBe(true);
    expect(
      context.provenance.some((entry) => entry.provenance === "application-generated-default"),
    ).toBe(true);
    const assessment = assessmentFor(context, bytes, {
      document: document.value,
      history: decodedHistory,
    });
    expect(capability(assessment, "Display").status).toBe("PARTIAL");
    expect(capability(assessment, "Display").reasonCodes).toContain(
      NATIVE_REASON_CODES.unknownOperation,
    );
    expect(capability(assessment, "Recover").status).toBe("SUPPORTED");
    expect(capability(assessment, "Preserve unchanged").status).toBe("SUPPORTED");

    const malformedTree = `<HistoryTree>${nodeXml(
      { name: "Product", type: "DNA", seqLen: "12", ID: "1" },
      ["<BrokenNode"],
    )}</HistoryTree>`;
    const malformedBytes = nativeFile("ATGCGTACGTAG", malformedTree, []);
    const malformedDocument = parseSnapGeneDna(malformedBytes, {
      documentId: DOCUMENT_ID,
      revision: 0,
      name: "Malformed history",
    });
    expect(malformedDocument.ok).toBe(true);
    if (!malformedDocument.ok) return;
    const malformedContext = requireOk(
      createNativePreservationContext({
        bytes: malformedBytes,
        document: malformedDocument.value,
      }),
      "create malformed context",
    );
    expect(malformedContext.nativeHistory.status).toBe("malformed");
    const malformedAssessment = assessmentFor(malformedContext, malformedBytes, {
      document: malformedDocument.value,
      history: null,
    });
    expect(capability(malformedAssessment, "Read").status).toBe("PARTIAL");
    expect(capability(malformedAssessment, "Display")).toMatchObject({
      status: "UNSUPPORTED",
    });
    expect(capability(malformedAssessment, "Display").reasonCodes).toContain(
      NATIVE_REASON_CODES.malformedHistory,
    );
    expect(capability(malformedAssessment, "Recover").status).toBe("UNSUPPORTED");
    expect(capability(malformedAssessment, "Preserve unchanged").status).toBe("SUPPORTED");
  });

  it("classifies resource-limited native History as unsupported", () => {
    const bytes = nativeFile(NATIVE_CURRENT_RESIDUES, "<HistoryTree/>", []);
    const document = parseFixture(bytes);
    for (const code of ["codec.history.native-too-large", "codec.history.native-too-many-nodes"]) {
      const context = requireOk(
        createNativePreservationContext({
          bytes,
          document,
          history: null,
          decodeDiagnostics: [
            { code, path: "$.history.tree", message: "resource limit", severity: "error" },
          ],
        }),
        "create resource-limited context",
      );
      expect(context.nativeHistory.status).toBe("unsupported");
      const assessment = assessmentFor(context, bytes, { document, history: null });
      expect(capability(assessment, "Display").reasonCodes).toContain(
        NATIVE_REASON_CODES.unsupportedHistory,
      );
    }
  });

  it("represents unavailable snapshots and rejects duplicate native identities", () => {
    const leaf = nodeXml({
      name: "Leaf.dna",
      type: "DNA",
      seqLen: "8",
      strandedness: "double",
      ID: "0",
      circular: "0",
      operation: "invalid",
    });
    const middle = nodeXml(
      {
        name: "Middle.dna",
        type: "DNA",
        seqLen: "10",
        strandedness: "double",
        ID: "1",
        circular: "0",
        operation: "amplifyFragment",
      },
      [leaf],
    );
    const treeXml = `<HistoryTree>${nodeXml(
      {
        name: "Product.dna",
        type: "DNA",
        seqLen: "12",
        strandedness: "double",
        ID: "2",
        circular: "0",
        operation: "gibsonAssembly",
      },
      [middle],
    )}</HistoryTree>`;
    const bytes = nativeFile("ATGCGTACGTAG", treeXml, [
      encodeNodePacket(0, "ATGCGTAC", [nativeFeatureBlock("Leaf feature")]),
    ]);
    const parsed = parseSnapGeneDna(bytes, {
      documentId: DOCUMENT_ID,
      revision: 0,
      name: "Unavailable snapshot",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const context = requireOk(
      createNativePreservationContext({ bytes, document: parsed.value }),
      "create unavailable context",
    );
    const decodedHistory = requireOk(
      decodeSnapgeneNativeDocumentHistory(parsed.value),
      "decode unavailable history",
    );
    expect(context.nativeHistory.status).toBe("valid");
    expect(
      context.nativeHistory.nodes.find((node) => node.nativeNodeId === "1")?.snapshotAvailability,
    ).toBe("unavailable");
    const assessment = assessmentFor(context, bytes, {
      document: parsed.value,
      history: decodedHistory,
    });
    expect(capability(assessment, "Recover").status).toBe("PARTIAL");
    expect(capability(assessment, "Recover").reasonCodes).toContain(
      NATIVE_REASON_CODES.unavailableSnapshot,
    );
    expect(capability(assessment, "Recover").affectedStateIds).toEqual(
      expect.arrayContaining(["snapgene:native:state:1"]),
    );
    expect(level(assessment, "PRESERVE-0").eligible).toBe(true);
    const snapshot = context.nativeHistory.nodes;
    expect(snapshot.length).toBe(3);

    const duplicateTree = `<HistoryTree>${nodeXml({
      name: "Product",
      type: "DNA",
      seqLen: "12",
      strandedness: "double",
      ID: "0",
      circular: "0",
      operation: "gibsonAssembly",
    })}</HistoryTree>`;
    const duplicateBytes = nativeFile("ATGCGTACGTAG", duplicateTree, [
      encodeNodePacket(0, "ATGCGTAC", [nativeFeatureBlock("One")]),
      encodeNodePacket(0, "ATGCGTAC", [nativeFeatureBlock("Two")]),
    ]);
    const duplicateParsed = parseSnapGeneDna(duplicateBytes, {
      documentId: DOCUMENT_ID,
      revision: 0,
      name: "Duplicate identity",
    });
    expect(duplicateParsed.ok).toBe(true);
    if (!duplicateParsed.ok) return;
    const duplicateContext = requireOk(
      createNativePreservationContext({ bytes: duplicateBytes, document: duplicateParsed.value }),
      "create duplicate context",
    );
    expect(duplicateContext.nativeHistory.duplicateNodePacketIds).toEqual(["0"]);
    expect(duplicateContext.nativeHistory.status).toBe("malformed");
    const duplicateAssessment = assessmentFor(duplicateContext, duplicateBytes, {
      document: duplicateParsed.value,
      history: null,
    });
    expect(
      duplicateAssessment.capabilities.some((entry) =>
        entry.reasonCodes.includes(NATIVE_REASON_CODES.duplicateNativeId),
      ),
    ).toBe(true);
    const duplicatePlan = planNativeSerialization({
      context: duplicateContext,
      sourceBytes: duplicateBytes,
      imported: { document: duplicateParsed.value, history: null },
      current: { document: duplicateParsed.value, history: null },
    });
    expect(duplicatePlan.ok).toBe(false);
    if (!duplicatePlan.ok) {
      expect(
        duplicatePlan.diagnostics.some(
          (entry) => entry.code === NATIVE_REASON_CODES.planDuplicateIdentity,
        ),
      ).toBe(true);
    }
  });

  it("rejects duplicate, conflicting, dangling, blanket and unsupported plan dispositions", async () => {
    const bytes = new Uint8Array(readFileSync(noHistoryFixture));
    const document = parseFixture(bytes);
    const context = requireOk(
      createNativePreservationContext({ bytes, document }),
      "create plan context",
    );
    const changed: MoleculeDocument = { ...document, name: "Changed for plan" };
    const dna = packetWithRole(context, "dna");
    const changedInput = {
      context,
      sourceBytes: bytes,
      imported: { document, history: null },
      current: { document: changed, history: null },
    };
    expectPlanFailure(
      {
        ...changedInput,
        proposedDispositions: [
          { recordId: dna.recordId, disposition: "COPY_UNCHANGED" },
          { recordId: dna.recordId, disposition: "REGENERATE" },
        ],
      },
      NATIVE_REASON_CODES.planDuplicateIdentity,
    );
    expectPlanFailure(
      {
        ...changedInput,
        proposedDispositions: [{ recordId: "document:primary", disposition: "COPY_UNCHANGED" }],
      },
      NATIVE_REASON_CODES.planConflictingDisposition,
    );
    expectPlanFailure(
      {
        ...changedInput,
        proposedDispositions: context.packetOrder.map((recordId) => ({
          recordId,
          disposition: "COPY_UNCHANGED" as const,
        })),
      },
      NATIVE_REASON_CODES.planBlanketOpaqueCopy,
    );
    expectPlanFailure(
      {
        context,
        sourceBytes: bytes,
        imported: { document, history: null },
        current: { document, history: null },
        proposedDispositions: [{ recordId: "missing-record", disposition: "REFUSE" }],
      },
      NATIVE_REASON_CODES.planUnknownRecord,
    );

    const preservationBytes = new Uint8Array(readFileSync(preservationFixture));
    const preservationDocument = parseFixture(preservationBytes);
    const preservationContext = requireOk(
      createNativePreservationContext({
        bytes: preservationBytes,
        document: preservationDocument,
      }),
      "create preservation plan context",
    );
    const unknownPacket = packetWithRole(preservationContext, "unknown");
    const unchangedInput = {
      context: preservationContext,
      sourceBytes: preservationBytes,
      imported: { document: preservationDocument, history: null },
      current: { document: preservationDocument, history: null },
    };
    expectPlanFailure(
      {
        ...unchangedInput,
        proposedDispositions: [
          { recordId: unknownPacket.recordId, disposition: "REMOVE_INTENTIONALLY" },
        ],
      },
      NATIVE_REASON_CODES.planRemovalEvidence,
    );
    expectPlanRecordDisposition(
      {
        ...unchangedInput,
        proposedDispositions: [
          {
            recordId: unknownPacket.recordId,
            disposition: "REMOVE_INTENTIONALLY",
            rationale: "Unknown packet intentionally removed",
            evidence: ["explicit-removal-rationale"],
          },
        ],
      },
      unknownPacket.recordId,
      "REMOVE_INTENTIONALLY",
    );

    const native = await nativeSource();
    const nativeContextValue = nativeContext(native);
    const treePacket = packetWithRole(nativeContextValue, "history-tree");
    expectPlanFailure(
      {
        context: nativeContextValue,
        sourceBytes: native.bytes,
        imported: { document: native.document, history: native.history },
        current: { document: native.document, history: native.history },
        proposedDispositions: [
          {
            recordId: treePacket.recordId,
            disposition: "REMOVE_INTENTIONALLY",
            rationale: "Remove tree without removing node packets",
            evidence: ["explicit-removal-rationale"],
          },
        ],
      },
      NATIVE_REASON_CODES.planDanglingDependency,
    );
  });

  it("attaches context through project persistence and recovery with source downgrade", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    const attached = requireOk(
      attachNativePreservationContext(source.document, context, source.history),
      "attach context",
    );
    const attachedHistory = attached.history;
    expect(attachedHistory).not.toBeNull();
    if (attachedHistory === null) return;
    expect(attached.document.metadata[NATIVE_PRESERVATION_METADATA_FIELD]).toEqual(context);
    const attachedState = attachedHistory.states.find(
      (state) => state.stateId === attachedHistory.currentStateId,
    );
    expect(attachedState).toMatchObject({
      kind: "snapshot",
      availability: "available",
      document: attached.document,
    });
    const persistedContext = requireOk(
      readPersistedNativePreservationContext(attached.document),
      "read attached context",
    );
    expect(persistedContext?.source.sourceId).toBe(context.source.sourceId);
    expectFreshContext(
      persistedContext as NativePreservationContext,
      source.bytes,
      attached.document,
      attachedHistory,
    );

    const file = requireOk(
      createProjectFile(
        {
          projectId: "preservation-project",
          documents: [
            {
              document: attached.document,
              history: attachedHistory,
              savePoint: savePointFor(attached.document, NOW, attachedHistory),
            },
          ],
        },
        fixedClock(),
      ),
      "create project",
    );
    const written = requireOk(writeProjectFile(file, fixedClock()), "write project");
    const read = requireOk(readProjectFile(written), "read project");
    const record = read.documents[0];
    if (record === undefined) throw new Error("missing project record");
    const recordDocument = record.document as MoleculeDocument;
    const readContext = requireOk(
      readPersistedNativePreservationContext(recordDocument),
      "read project context",
    );
    expect(readContext).not.toBeNull();
    if (readContext !== null) {
      expectMissingSourceDowngrade(readContext, recordDocument, record.history);
      expectFreshContext(readContext, source.bytes, recordDocument, record.history);
    }

    const journalPayload = {
      documentId: attached.document.documentId,
      baseRevision: 0,
      revision: attached.document.revision,
      formatId: "snapgene-dna",
      createdAt: NOW,
      document: attached.document,
      history: attachedHistory,
      targetBinding: {
        canonicalPath: "/tmp/preservation-source.dna",
        fileId: "1:2",
        byteLength: source.bytes.length,
        sha256: sha256Hex(source.bytes),
      },
    };
    const journal = requireOk(encodeRecoveryJournal(journalPayload), "encode journal");
    const decodedJournal = requireOk(decodeRecoveryJournal(journal), "decode journal");
    const journalContext = requireOk(
      readPersistedNativePreservationContext(decodedJournal.payload.document),
      "read journal context",
    );
    expect(journalContext?.source.contentDigest.value).toBe(context.source.contentDigest.value);
    if (journalContext !== null) {
      expectMissingSourceDowngrade(
        journalContext,
        decodedJournal.payload.document,
        decodedJournal.payload.history,
      );
    }
  });

  it("survives repository Save As and fresh reopen through project metadata", async () => {
    const originalBytes = new Uint8Array(readFileSync(legacyHistoryFixture));
    const sourceStore = new MemoryStore();
    sourceStore.bytes = new Uint8Array(originalBytes);
    const sourceRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: sourceStore,
      now: () => NOW,
      documentId: DOCUMENT_ID,
    });
    const loaded = await sourceRepository.load(DOCUMENT_ID);
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    const context = requireOk(
      readPersistedNativePreservationContext(loaded.document),
      "read loaded opaque context",
    );
    expect(context).not.toBeNull();
    if (context === null) return;
    expect(context.nativeHistory.status).toBe("legacy-opaque");

    const projectStore = new MemoryStore();
    const projectRepository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store: projectStore,
      now: () => NOW,
      projectId: "preservation-save-as",
    });
    const saved = await projectRepository.save({
      schemaVersion: 1,
      baseRevision: loaded.document.revision,
      document: loaded.document,
      history: loaded.history,
    });
    expect(saved.status).toBe("saved");
    if (projectStore.bytes === null) throw new Error("project bytes not written");

    const freshStore = new MemoryStore();
    freshStore.bytes = new Uint8Array(projectStore.bytes);
    const freshRepository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store: freshStore,
      now: () => NOW,
    });
    const reopened = await freshRepository.load(DOCUMENT_ID);
    expect(reopened.status).toBe("loaded");
    if (reopened.status !== "loaded") return;
    const reopenedContext = requireOk(
      readPersistedNativePreservationContext(reopened.document),
      "read reopened context",
    );
    expect(reopenedContext).not.toBeNull();
    if (reopenedContext === null) return;
    const missing = assessmentFor(reopenedContext, null as unknown as Uint8Array, {
      document: reopened.document,
      history: reopened.history,
    });
    expect(missing.contextFreshness.status).toBe("source-missing");
    expect(missing.levels.every((entry) => entry.eligible === false)).toBe(true);
    const fresh = assessmentFor(reopenedContext, originalBytes, {
      document: reopened.document,
      history: reopened.history,
    });
    expect(fresh.contextFreshness.fresh).toBe(true);

    const malicious = {
      ...reopened.document,
      metadata: JSON.parse(
        JSON.stringify({
          ...reopened.document.metadata,
          [NATIVE_PRESERVATION_METADATA_FIELD]: {
            ...reopenedContext,
            source: {
              ...reopenedContext.source,
              arbitraryPath: "/tmp/forbidden",
            },
          },
        }),
      ),
    } as MoleculeDocument;
    const rejected = readPersistedNativePreservationContext(malicious);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.diagnostics[0]?.code).toBe("native-preservation.metadata-invalid");
    }
    const rejectedAttach = attachNativePreservationContext(
      reopened.document,
      {
        ...context,
        source: {
          ...context.source,
          arbitraryPath: "/tmp/forbidden",
        },
      } as unknown as NativePreservationContext,
      null,
    );
    expect(rejectedAttach.ok).toBe(false);
    if (!rejectedAttach.ok) {
      expect(rejectedAttach.diagnostics[0]?.code).toBe(
        "native-preservation.invalid-source-reference",
      );
    }
    expect(stableJson({ unknown: true })).toContain("unknown");
  });
  it("does not report a stale source for imported-mismatch or retained-metadata mismatch", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    const importedChanged: MoleculeDocument = { ...source.document, name: "Changed imported name" };
    const importedAssessment = assessmentFor(context, source.bytes, {
      document: importedChanged,
      history: source.history,
    });
    expect(importedAssessment.contextFreshness).toMatchObject({
      status: "imported-mismatch",
      fresh: false,
      reasonCodes: [NATIVE_REASON_CODES.importedMismatch],
    });
    expect(level(importedAssessment, "PRESERVE-0").reasonCodes).toContain(
      NATIVE_REASON_CODES.importedMismatch,
    );
    expect(level(importedAssessment, "PRESERVE-0").reasonCodes).not.toContain(
      NATIVE_REASON_CODES.sourceStale,
    );
    expect(capability(importedAssessment, "Preserve unchanged").reasonCodes).not.toContain(
      NATIVE_REASON_CODES.sourceStale,
    );
    expect(capability(importedAssessment, "Exchange safely").reasonCodes).not.toContain(
      NATIVE_REASON_CODES.sourceStale,
    );

    const retainedChanged: MoleculeDocument = {
      ...source.document,
      metadata: {
        ...source.document.metadata,
        snapgene: {
          ...(source.document.metadata["snapgene"] as Record<string, unknown>),
          blockOrder: [],
        },
      },
    };
    const retainedAssessment = assessmentFor(
      context,
      source.bytes,
      { document: source.document, history: source.history },
      { document: retainedChanged, history: source.history },
    );
    expect(retainedAssessment.contextFreshness.status).toBe("retained-metadata-mismatch");
    expect(level(retainedAssessment, "PRESERVE-0").reasonCodes).toContain(
      NATIVE_REASON_CODES.retainedMetadataMismatch,
    );
    expect(level(retainedAssessment, "PRESERVE-0").reasonCodes).not.toContain(
      NATIVE_REASON_CODES.sourceStale,
    );
    expect(capability(retainedAssessment, "Preserve unchanged").reasonCodes).not.toContain(
      NATIVE_REASON_CODES.sourceStale,
    );
  });

  it("rejects malformed, extended or cross-document persisted contexts", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    const attached = requireOk(
      attachNativePreservationContext(source.document, context, source.history),
      "attach context for validation",
    );
    const stored = attached.document.metadata[NATIVE_PRESERVATION_METADATA_FIELD] as Record<
      string,
      unknown
    >;
    const withContext = (value: unknown): MoleculeDocument => ({
      ...attached.document,
      metadata: JSON.parse(
        JSON.stringify({
          ...attached.document.metadata,
          [NATIVE_PRESERVATION_METADATA_FIELD]: value,
        }),
      ),
    });
    const storedSource = stored["source"] as Record<string, unknown>;
    const storedEncoding = storedSource["encoding"] as Record<string, unknown>;
    const storedImported = stored["imported"] as Record<string, unknown>;

    const extended = readPersistedNativePreservationContext(
      withContext({ ...stored, arbitrarySourcePath: "/tmp/forbidden" }),
    );
    expect(extended.ok).toBe(false);
    if (!extended.ok) {
      expect(extended.diagnostics[0]?.code).toBe("native-preservation.metadata-invalid");
    }

    const nestedSource = readPersistedNativePreservationContext(
      withContext({
        ...stored,
        source: {
          ...storedSource,
          encoding: { ...storedEncoding, arbitrarySourcePath: "/tmp/forbidden" },
        },
      }),
    );
    expect(nestedSource.ok).toBe(false);

    const malformedNested = readPersistedNativePreservationContext(
      withContext({ ...stored, nativeHistory: {}, packetOrder: [] }),
    );
    expect(malformedNested.ok).toBe(false);
    if (!malformedNested.ok) {
      expect(malformedNested.diagnostics[0]?.code).toBe("native-preservation.metadata-invalid");
    }

    const crossDocument = readPersistedNativePreservationContext(
      withContext({
        ...stored,
        imported: { ...storedImported, documentId: "different-document" },
      }),
    );
    expect(crossDocument.ok).toBe(false);

    const tamperedOrder = readPersistedNativePreservationContext(
      withContext({ ...stored, packetOrder: [] }),
    );
    expect(tamperedOrder.ok).toBe(false);

    const malformedAttach = attachNativePreservationContext(
      attached.document,
      { ...context, imported: undefined } as unknown as NativePreservationContext,
      null,
    );
    expect(malformedAttach.ok).toBe(false);

    expect(nativePreservationMetadata(context)[NATIVE_PRESERVATION_METADATA_FIELD]).toEqual(
      context,
    );
    expect(() =>
      nativePreservationMetadata({
        ...context,
        source: { ...context.source, arbitrarySourcePath: "/tmp/forbidden" },
      } as unknown as NativePreservationContext),
    ).toThrow(RangeError);
  });

  it("closes disposition dependencies for history tree, node and state removals", async () => {
    const source = await nativeSource();
    const context = nativeContext(source);
    const baseInput = {
      context,
      sourceBytes: source.bytes,
      imported: { document: source.document, history: source.history },
      current: { document: source.document, history: source.history },
    };
    const removal = (recordId: string) => ({
      recordId,
      disposition: "REMOVE_INTENTIONALLY" as const,
      rationale: "Remove dependency boundary",
      evidence: ["explicit-removal-rationale"],
    });
    const nodePacket = packetWithRole(context, "history-node");
    expectPlanFailure(
      { ...baseInput, proposedDispositions: [removal(nodePacket.recordId)] },
      NATIVE_REASON_CODES.planDanglingDependency,
    );
    expectPlanFailure(
      {
        ...baseInput,
        proposedDispositions: [removal(`history-state:${source.history.currentStateId}`)],
      },
      NATIVE_REASON_CODES.planDanglingDependency,
    );
    expectPlanFailure(
      {
        ...baseInput,
        proposedDispositions: [
          removal(`history-event:${source.history.currentEventId}`),
          removal(`history-state:${source.history.currentStateId}`),
        ],
      },
      NATIVE_REASON_CODES.planDanglingDependency,
    );

    const rootOnlyBytes = nativeFile(
      NATIVE_CURRENT_RESIDUES,
      `<HistoryTree>${nodeXml({
        name: "Current product.dna",
        type: "DNA",
        seqLen: String(NATIVE_CURRENT_RESIDUES.length),
        strandedness: "double",
        ID: "4",
        circular: "0",
        operation: "gibsonAssembly",
      })}</HistoryTree>`,
      [],
    );
    const rootOnlyDocument = parseFixture(rootOnlyBytes);
    const rootOnlyHistory = requireOk(
      decodeSnapgeneNativeDocumentHistory(rootOnlyDocument),
      "decode root-only history",
    );
    const rootOnlyContext = requireOk(
      createNativePreservationContext({
        bytes: rootOnlyBytes,
        document: rootOnlyDocument,
        history: rootOnlyHistory,
      }),
      "create root-only context",
    );
    expectPlanFailure(
      {
        context: rootOnlyContext,
        sourceBytes: rootOnlyBytes,
        imported: { document: rootOnlyDocument, history: rootOnlyHistory },
        current: { document: rootOnlyDocument, history: rootOnlyHistory },
        proposedDispositions: [removal(packetWithRole(rootOnlyContext, "history-tree").recordId)],
      },
      NATIVE_REASON_CODES.planDanglingDependency,
    );

    const changedDocument: MoleculeDocument = {
      ...source.document,
      revision: source.document.revision + 1,
      name: "Changed document with retained History",
    };
    const refused = requireOk(
      planNativeSerialization({
        context,
        sourceBytes: source.bytes,
        imported: { document: source.document, history: source.history },
        current: { document: changedDocument, history: source.history },
      }),
      "plan changed document with retained History",
    );
    expect(refused.status).toBe("refused");
    expect(
      refused.records
        .filter((record) => record.recordId.startsWith("history-"))
        .every((record) => record.disposition === "REFUSE"),
    ).toBe(true);
  });

  it("keeps derived evidence when a proposal matches a derived disposition", () => {
    const bytes = new Uint8Array(readFileSync(noHistoryFixture));
    const document = parseFixture(bytes);
    const context = requireOk(
      createNativePreservationContext({ bytes, document }),
      "create evidence context",
    );
    const changed: MoleculeDocument = { ...document, name: "Changed for evidence" };
    const dna = packetWithRole(context, "dna");
    const plan = requireOk(
      planNativeSerialization({
        context,
        sourceBytes: bytes,
        imported: { document, history: null },
        current: { document: changed, history: null },
        proposedDispositions: [
          { recordId: dna.recordId, disposition: "COPY_UNCHANGED", evidence: ["fabricated"] },
        ],
      }),
      "plan with repeated disposition evidence",
    );
    const record = plan.records.find((entry) => entry.recordId === dna.recordId);
    expect(record?.evidence).toContain(`source-record-sha256:${dna.payloadRef.sha256}`);
    expect(record?.evidence).not.toContain("fabricated");
  });

  it("keeps native History context across repository load and fresh project Save As reopen", async () => {
    const source = await nativeSource();
    const store = new MemoryStore();
    store.bytes = new Uint8Array(source.bytes);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: DOCUMENT_ID,
      displayName: source.document.name,
    });
    const loaded = await repository.load(DOCUMENT_ID);
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    const loadedContext = requireOk(
      readPersistedNativePreservationContext(loaded.document),
      "read loaded native context",
    );
    expect(loadedContext).not.toBeNull();
    expect(loadedContext?.nativeHistory.status).toBe("valid");
    const loadedHistory = loaded.history;
    expect(loadedHistory).not.toBeNull();
    if (loadedHistory === null || loadedContext === null) return;
    const loadedState = loadedHistory.states.find(
      (state) => state.stateId === loadedHistory.currentStateId,
    );
    expect(
      loadedState?.kind === "snapshot" && loadedState.availability === "available"
        ? loadedState.document.metadata[NATIVE_PRESERVATION_METADATA_FIELD]
        : null,
    ).toBeDefined();

    const file = requireOk(
      createProjectFile(
        {
          projectId: "native-history-save-as",
          documents: [
            {
              document: loaded.document,
              history: loadedHistory,
              savePoint: savePointFor(loaded.document, NOW, loadedHistory),
            },
          ],
        },
        fixedClock(),
      ),
      "create native project",
    );
    const written = requireOk(writeProjectFile(file, fixedClock()), "write native project");
    const read = requireOk(readProjectFile(written), "read native project");
    const record = read.documents[0];
    if (record === undefined) throw new Error("missing native project record");
    const reopenedDocument = record.document as MoleculeDocument;
    const reopenedContext = requireOk(
      readPersistedNativePreservationContext(reopenedDocument),
      "read reopened native context",
    );
    expect(reopenedContext).not.toBeNull();
    if (reopenedContext !== null) {
      expectMissingSourceDowngrade(reopenedContext, reopenedDocument, record.history);
      expectFreshContext(reopenedContext, source.bytes, reopenedDocument, record.history);
    }
  });
});
