import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  appendSnapshotEvent,
  computeDirtyState,
  PRESERVATION_FEATURES,
  type Diagnostic,
  type HistoryGraph,
  type MoleculeDocument,
  type SaveRequest,
} from "@slapgene/core";
import { unzipSync } from "fflate";
import { compress, initWasmSync } from "lzma-wasm";
import { describe, expect, it } from "vitest";

import {
  createDocumentRepository,
  createProjectFile,
  EMBL_CAPABILITIES,
  FASTA_CAPABILITIES,
  FASTQ_CAPABILITIES,
  FORMAT_IDS,
  GENBANK_CAPABILITIES,
  historyFingerprint,
  PROJECT_CAPABILITIES,
  readProjectFile,
  REPOSITORY_FORMAT_IDS,
  SNAPGENE_CAPABILITIES,
  writeProjectFile,
} from "../src/index.js";
import { buildDnaFile, cookieBlock, dnaBlock, featuresXml, tlv } from "./helpers/fixtures.js";
import {
  dnaDocument,
  fixedClock,
  genbankDocument,
  historyClock,
  MemoryStore,
  NOW,
  rootHistory,
  twoEventHistory,
  unknownEntry,
} from "./helpers/project.js";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function treeOnlyDnaBytes(): Uint8Array {
  return buildDnaFile([
    cookieBlock(),
    dnaBlock(0x02, "ACGTACGTACGT"),
    tlv(0x07, new TextEncoder().encode("<HistoryTree/>")),
  ]);
}

const NATIVE_SOURCE_RESIDUES = "GATTACAGATTACA";
const NATIVE_CURRENT_RESIDUES = "ATGCGTACGTAGTT";

const PACKED_BASE_CODES: Readonly<Record<string, number>> = Object.freeze({
  G: 0,
  A: 1,
  T: 2,
  C: 3,
});

let xzReady = false;

function encodeXz(data: string | Uint8Array): Uint8Array {
  if (!xzReady) {
    initWasmSync();
    xzReady = true;
  }
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return compress(bytes, { format: "xz", level: 6 });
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

function uint32(value: number): Uint8Array {
  const output = new Uint8Array(4);
  new DataView(output.buffer).setUint32(0, value, false);
  return output;
}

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

function nativeFeatureBlock(name: string): Uint8Array {
  return tlv(
    0x0a,
    featuresXml(
      `<Feature recentID="1" name="${name}" type="misc_feature" directionality="1"><Segment range="1-3" color="#112233" type="standard"/></Feature>`,
    ),
  );
}

function encodeNativeNodePacket(
  nodeId: number,
  residues: string,
  flags: number,
  innerBlocks: readonly Uint8Array[],
  version = 1,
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
    Uint8Array.of(version),
    uint32(region.length),
    uint32(residues.length),
    Uint8Array.of(flags),
  ]);
  return concatBytes([header, region, compressed]);
}

function nativeHistoryDnaBytes(nodeVersion = 1): Uint8Array {
  const tree = `<HistoryTree><Node name="Product.dna" type="DNA" seqLen="${NATIVE_CURRENT_RESIDUES.length}" strandedness="double" ID="1" circular="0" operation="gibsonAssembly"><Node name="Source.dna" type="DNA" seqLen="${NATIVE_SOURCE_RESIDUES.length}" strandedness="double" ID="0" circular="0" operation="invalid"/></Node></HistoryTree>`;
  return buildDnaFile([
    cookieBlock(),
    dnaBlock(0x02, NATIVE_CURRENT_RESIDUES),
    nativeFeatureBlock("Current feature"),
    tlv(0x07, encodeXz(tree)),
    tlv(
      0x0b,
      encodeNativeNodePacket(
        0,
        NATIVE_SOURCE_RESIDUES,
        0x02,
        [nativeFeatureBlock("Source feature")],
        nodeVersion,
      ),
    ),
  ]);
}

const NATIVE_MIDDLE_RESIDUES = "ATGCGTACGTAG";

function partialNativeHistoryDnaBytes(): Uint8Array {
  const tree = `<HistoryTree><Node name="Product.dna" type="DNA" seqLen="${NATIVE_CURRENT_RESIDUES.length}" strandedness="double" ID="1" circular="0" operation="gibsonAssembly"><Node name="Middle.dna" type="DNA" seqLen="${NATIVE_MIDDLE_RESIDUES.length}" strandedness="double" ID="2" circular="0" operation="amplifyFragment"><Node name="Source.dna" type="DNA" seqLen="${NATIVE_SOURCE_RESIDUES.length}" strandedness="double" ID="0" circular="0" operation="invalid"/></Node></Node></HistoryTree>`;
  return buildDnaFile([
    cookieBlock(),
    dnaBlock(0x02, NATIVE_CURRENT_RESIDUES),
    nativeFeatureBlock("Current feature"),
    tlv(0x07, encodeXz(tree)),
    tlv(
      0x0b,
      encodeNativeNodePacket(0, NATIVE_SOURCE_RESIDUES, 0x02, [
        nativeFeatureBlock("Source feature"),
      ]),
    ),
  ]);
}

function expectNativeLoadedDocument(document: MoleculeDocument): void {
  expect(document).toMatchObject({
    documentId: "native-repository-doc",
    name: "Native repository.dna",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    revision: 0,
    residues: NATIVE_CURRENT_RESIDUES,
  });
  expect(document.features.map((feature) => feature.name)).toEqual(["Current feature"]);
  const snapgene = document.metadata["snapgene"] as
    | { readonly blockOrder?: readonly { readonly type: number }[] }
    | undefined;
  expect(snapgene?.blockOrder?.filter((entry) => entry.type === 0x07)).toHaveLength(1);
  expect(snapgene?.blockOrder?.filter((entry) => entry.type === 0x0b)).toHaveLength(1);
}

function expectNativeHistory(history: HistoryGraph): void {
  expect(history.schemaVersion).toBe(2);
  expect(history.documentId).toBe("native-repository-doc");
  expect(history.currentEventId).toBe("snapgene:native:event:1");
  expect(history.currentStateId).toBe("snapgene:native:state:1");

  const sourceState = history.states.find((state) => state.stateId === "snapgene:native:state:0");
  expect(sourceState?.kind).toBe("snapshot");
  if (sourceState?.kind !== "snapshot" || sourceState.availability !== "available") {
    throw new Error("Expected an available source snapshot");
  }
  expect(sourceState.revision).toBe(0);
  expect(sourceState.document.residues).toBe(NATIVE_SOURCE_RESIDUES);
  expect(sourceState.document.features.map((feature) => feature.name)).toEqual(["Source feature"]);

  const currentState = history.states.find((state) => state.stateId === history.currentStateId);
  expect(currentState).toMatchObject({
    kind: "snapshot",
    availability: "available",
    revision: 0,
  });

  const currentEvent = history.events.find((event) => event.id === history.currentEventId);
  expect(currentEvent?.operation.label).toBe("gibsonAssembly");
  expect(currentEvent?.inputs.map((input) => input.stateId)).toEqual(["snapgene:native:state:0"]);
}

function expectNativeDiagnostics(diagnostics: readonly Diagnostic[]): void {
  const codes = diagnostics.map((entry) => entry.code);
  expect(codes).not.toContain("codec.dna.history-not-imported");
  expect(codes).toContain("codec.history.native-revision-derived");
  expect(diagnostics.every((entry) => entry.severity === "warning")).toBe(true);
}

function saveRequest(
  document: MoleculeDocument,
  history: SaveRequest["history"] = null,
): SaveRequest {
  return {
    schemaVersion: 1,
    baseRevision: document.revision,
    document,
    history,
  };
}

function declared(capabilities: {
  readonly preserves: readonly string[];
  readonly omissions: readonly { readonly feature: string }[];
}): string[] {
  return [...capabilities.preserves, ...capabilities.omissions.map((omission) => omission.feature)];
}

function retitledHistory(history: HistoryGraph, label: string): HistoryGraph {
  return {
    ...history,
    events: history.events.map((event) =>
      event.id === history.currentEventId
        ? { ...event, operation: { ...event.operation, label } }
        : event,
    ),
  };
}

describe("repository capabilities", () => {
  it("declares every preservation category for all six formats", () => {
    for (const capabilities of [
      SNAPGENE_CAPABILITIES,
      GENBANK_CAPABILITIES,
      FASTA_CAPABILITIES,
      FASTQ_CAPABILITIES,
      EMBL_CAPABILITIES,
      PROJECT_CAPABILITIES,
    ]) {
      expect(new Set(declared(capabilities))).toEqual(new Set(PRESERVATION_FEATURES));
      expect(declared(capabilities)).toHaveLength(PRESERVATION_FEATURES.length);
    }
    expect(PROJECT_CAPABILITIES.preserves).toHaveLength(PRESERVATION_FEATURES.length);
    expect(REPOSITORY_FORMAT_IDS.opengeneProject).toBe(FORMAT_IDS.opengeneProject);
    expect(REPOSITORY_FORMAT_IDS.fasta).toBe(FORMAT_IDS.fasta);
    expect(REPOSITORY_FORMAT_IDS.fastq).toBe(FORMAT_IDS.fastq);
    expect(REPOSITORY_FORMAT_IDS.embl).toBe(FORMAT_IDS.embl);
  });
});

describe("SnapGene repository", () => {
  const document: MoleculeDocument = {
    ...dnaDocument("snapgene-doc"),
    name: "Untitled",
  };

  it("saves and reloads the real fixture through the .dna codec", async () => {
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const saved = await repository.save(saveRequest(document));
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") {
      return;
    }
    expect(saved.savePoint).toEqual({
      documentId: "snapgene-doc",
      revision: 0,
      historyFingerprint: null,
      savedAt: NOW,
      formatId: "snapgene-dna",
    });
    expect(store.bytes).not.toBeNull();

    const loaded = await repository.load("snapgene-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") {
      return;
    }
    expect(loaded.document).toEqual(document);
    expect(loaded.history).toBeNull();
    expect(loaded.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.dna.history-not-imported",
    );
    expect(loaded.savePoint?.revision).toBe(0);
  });

  it("loads the native History graph and molecule through the public repository", async () => {
    const bytes = nativeHistoryDnaBytes();
    const store = new MemoryStore();
    store.bytes = new Uint8Array(bytes);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "native-repository-doc",
      displayName: "Native repository.dna",
    });

    const loaded = await repository.load("native-repository-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;

    expectNativeLoadedDocument(loaded.document);
    const history = loaded.history;
    expect(history).not.toBeNull();
    if (history === null) return;
    expectNativeHistory(history);
    expectNativeDiagnostics(loaded.diagnostics);

    expect(loaded.savePoint).toEqual({
      documentId: "native-repository-doc",
      revision: 0,
      historyFingerprint: historyFingerprint(history),
      savedAt: NOW,
      formatId: FORMAT_IDS.snapgeneDna,
    });
    expect(store.bytes).toEqual(bytes);
  });

  it("rejects a type-1 snapshot body relabeled as a type-29 modifier and refuses Save As", async () => {
    const originalBytes = nativeHistoryDnaBytes(29);
    const originalHash = sha256(originalBytes);
    const store = new MemoryStore();
    store.bytes = new Uint8Array(originalBytes);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "native-repository-doc",
      displayName: "Native repository.dna",
    });

    const loaded = await repository.load("native-repository-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expectNativeLoadedDocument(loaded.document);
    expect(loaded.history).toBeNull();
    expect(loaded.diagnostics).toContainEqual({
      code: "codec.history.native-unsupported",
      path: "$.history.tree.nodes[0].modifier",
      message: expect.stringContaining("not an XZ stream"),
      severity: "error",
    });
    expect(loaded.savePoint).toEqual({
      documentId: "native-repository-doc",
      revision: 0,
      historyFingerprint: null,
      savedAt: NOW,
      formatId: FORMAT_IDS.snapgeneDna,
    });
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(originalHash);

    const targetStore = new MemoryStore();
    const saveAsRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: targetStore,
      now: () => NOW,
      documentId: "native-repository-doc",
      displayName: "Native repository.dna",
    });
    const refused = await saveAsRepository.save(saveRequest(loaded.document));
    expect(refused.status).toBe("rejected");
    if (refused.status !== "rejected") return;
    expect(refused.reason).toBe("unsupported");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-write-unsupported",
    );
    expect(targetStore.bytes).toBeNull();
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(originalHash);
  });

  it("refuses changed native History for Save and Save As while preserving bytes, dirty state and revision", async () => {
    const originalBytes = nativeHistoryDnaBytes();
    const originalHash = sha256(originalBytes);
    const store = new MemoryStore();
    store.bytes = new Uint8Array(originalBytes);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "native-repository-doc",
      displayName: "Native repository.dna",
    });
    const loaded = await repository.load("native-repository-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expectNativeLoadedDocument(loaded.document);
    expect(loaded.history).not.toBeNull();
    expect(loaded.savePoint).not.toBeNull();
    if (loaded.history === null || loaded.savePoint === null) return;
    const changedDocument: MoleculeDocument = {
      ...loaded.document,
      revision: loaded.document.revision + 1,
      name: "Changed native history.dna",
    };
    const changedHistory = appendSnapshotEvent(loaded.history, {
      inputDocument: loaded.document,
      outputDocument: changedDocument,
      label: "Changed native History",
      parameters: {},
      clock: historyClock(),
    });

    const refused = await repository.save(saveRequest(changedDocument, changedHistory));
    expect(refused.status).toBe("rejected");
    if (refused.status !== "rejected") return;
    expect(refused.reason).toBe("unsupported");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-v2-unsupported",
    );
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(originalHash);
    const reloaded = await repository.load("native-repository-doc");
    expect(reloaded).toMatchObject({
      status: "loaded",
      savePoint: loaded.savePoint,
      history: loaded.history,
    });
    expect(
      computeDirtyState(changedDocument, loaded.savePoint, historyFingerprint(changedHistory)),
    ).toMatchObject({ dirty: true, reason: "revision-changed" });

    // The refused save did not advance the repository revision or savepoint:
    // a history-less changed save reaches the codec guard instead of stale.
    const withoutHistory = await repository.save(saveRequest(changedDocument, null));
    expect(withoutHistory.status).toBe("rejected");
    if (withoutHistory.status !== "rejected") return;
    expect(withoutHistory.reason).toBe("unsupported");
    expect(withoutHistory.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-write-unsupported",
    );
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(originalHash);

    const targetStore = new MemoryStore();
    const saveAsRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: targetStore,
      now: () => NOW,
      documentId: "native-repository-doc",
      displayName: "Native repository.dna",
    });
    const refusedAs = await saveAsRepository.save(saveRequest(changedDocument, changedHistory));
    expect(refusedAs.status).toBe("rejected");
    if (refusedAs.status !== "rejected") return;
    expect(refusedAs.reason).toBe("unsupported");
    expect(refusedAs.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-v2-unsupported",
    );
    expect(targetStore.bytes).toBeNull();
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(originalHash);
  });

  it("refuses Save As over an existing native-History .dna target without changing either file", async () => {
    const sourceStore = new MemoryStore();
    sourceStore.bytes = new Uint8Array(
      readFileSync(new URL("../../../tests/ove/fixtures/annotated_circular.dna", import.meta.url)),
    );
    const sourceRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: sourceStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const loaded = await sourceRepository.load("snapgene-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    const sourceHash = sha256(sourceStore.bytes ?? new Uint8Array());

    const targetBytes = nativeHistoryDnaBytes();
    const targetHash = sha256(targetBytes);
    const targetStore = new MemoryStore();
    targetStore.bytes = new Uint8Array(targetBytes);
    const saveAsRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: targetStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const refused = await saveAsRepository.save(saveRequest(loaded.document));

    expect(refused.status).toBe("rejected");
    if (refused.status !== "rejected") return;
    expect(refused.reason).toBe("unsupported");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-target-unsupported",
    );
    expect(sha256(targetStore.bytes ?? new Uint8Array())).toBe(targetHash);
    expect(sha256(sourceStore.bytes ?? new Uint8Array())).toBe(sourceHash);
  });

  it("loads a partial native History graph with an unavailable intermediate state and refuses .dna saves", async () => {
    const originalBytes = partialNativeHistoryDnaBytes();
    const originalHash = sha256(originalBytes);
    const store = new MemoryStore();
    store.bytes = new Uint8Array(originalBytes);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "native-repository-doc",
      displayName: "Native repository.dna",
    });

    const loaded = await repository.load("native-repository-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expectNativeLoadedDocument(loaded.document);
    const history = loaded.history;
    expect(history).not.toBeNull();
    if (history === null) return;
    const middle = history.states.find((state) => state.stateId === "snapgene:native:state:2");
    expect(middle).toMatchObject({
      kind: "snapshot",
      availability: "unavailable",
    });
    if (middle?.kind !== "snapshot" || middle.availability !== "unavailable") return;
    expect(middle.reason).toContain("No 0x0B snapshot packet was retained for history node 2");
    expect(loaded.diagnostics.map((entry) => entry.code)).toContain(
      "codec.history.native-snapshot-unavailable",
    );
    expect(loaded.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.dna.history-not-imported",
    );
    expect(loaded.savePoint).toEqual({
      documentId: "native-repository-doc",
      revision: 0,
      historyFingerprint: historyFingerprint(history),
      savedAt: NOW,
      formatId: FORMAT_IDS.snapgeneDna,
    });
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(originalHash);

    const refused = await repository.save(saveRequest(loaded.document, history));
    expect(refused.status).toBe("rejected");
    if (refused.status !== "rejected") return;
    expect(refused.reason).toBe("unsupported");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-v2-unsupported",
    );
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(originalHash);
  });

  it("refuses unsupported History v2 .dna saves without changing bytes or save state", async () => {
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const initial = await repository.save(saveRequest(document));
    expect(initial.status).toBe("saved");
    if (initial.status !== "saved") return;
    const before = new Uint8Array(store.bytes ?? []);
    const changedDocument: MoleculeDocument = { ...document, revision: document.revision + 1 };
    const refusal = await repository.save(
      saveRequest(changedDocument, rootHistory(changedDocument)),
    );
    expect(refusal.status).toBe("rejected");
    if (refusal.status !== "rejected") return;
    expect(refusal.reason).toBe("unsupported");
    expect(refusal.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-v2-unsupported",
    );
    expect(store.bytes).toEqual(before);
    expect(computeDirtyState(changedDocument, initial.savePoint, null).dirty).toBe(true);

    const unchangedSavePoint = await repository.save(saveRequest(changedDocument));
    expect(unchangedSavePoint.status).toBe("saved");
    if (unchangedSavePoint.status === "saved") {
      expect(unchangedSavePoint.savePoint.revision).toBe(changedDocument.revision);
    }
  });

  it("refuses edits when an imported .dna retains opaque History but no graph is available", async () => {
    const originalBytes = new Uint8Array(
      readFileSync(new URL("./fixtures/history_annotated.dna", import.meta.url)),
    );
    const store = new MemoryStore();
    store.bytes = new Uint8Array(originalBytes);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "snapgene-doc",
    });

    const loaded = await repository.load("snapgene-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expect(loaded.history).toBeNull();
    expect(loaded.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-not-imported",
    );
    const snapgene = loaded.document.metadata["snapgene"] as
      | { readonly blockOrder?: readonly { readonly type: number }[] }
      | undefined;
    expect(snapgene?.blockOrder?.some((entry) => entry.type === 0x0b)).toBe(true);

    const firstResidue = loaded.document.residues[0];
    if (firstResidue === undefined) throw new Error("fixture has no sequence");
    const changedDocument: MoleculeDocument = {
      ...loaded.document,
      revision: loaded.document.revision + 1,
      residues: `${firstResidue === "A" ? "C" : "A"}${loaded.document.residues.slice(1)}`,
    };
    const refusal = await repository.save(saveRequest(changedDocument, loaded.history));

    expect(refusal.status).toBe("rejected");
    if (refusal.status !== "rejected") return;
    expect(refusal.reason).toBe("unsupported");
    expect(refusal.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-write-unsupported",
    );
    expect(store.bytes).toEqual(originalBytes);
    expect(computeDirtyState(changedDocument, loaded.savePoint, null).dirty).toBe(true);
  });

  it("refuses Save As over a different existing .dna target carrying opaque History without writing", async () => {
    const sourceBytes = new Uint8Array(
      readFileSync(new URL("../../../tests/ove/fixtures/annotated_circular.dna", import.meta.url)),
    );
    const targetBytes = new Uint8Array(
      readFileSync(new URL("./fixtures/history_annotated.dna", import.meta.url)),
    );
    const sourceHash = sha256(sourceBytes);
    const targetHash = sha256(targetBytes);

    const sourceStore = new MemoryStore();
    sourceStore.bytes = new Uint8Array(sourceBytes);
    const sourceRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: sourceStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const loaded = await sourceRepository.load("snapgene-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;

    const targetStore = new MemoryStore();
    targetStore.bytes = new Uint8Array(targetBytes);
    const saveAsRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: targetStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const refused = await saveAsRepository.save(saveRequest(loaded.document));

    expect(refused.status).toBe("rejected");
    if (refused.status !== "rejected") return;
    expect(refused.reason).toBe("unsupported");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-target-unsupported",
    );
    expect(sha256(targetStore.bytes ?? new Uint8Array())).toBe(targetHash);
    expect(sha256(sourceStore.bytes ?? new Uint8Array())).toBe(sourceHash);
  });

  it("warns on open for a .dna with only an 0x07 tree packet", async () => {
    const store = new MemoryStore();
    store.bytes = treeOnlyDnaBytes();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "snapgene-doc",
    });

    const loaded = await repository.load("snapgene-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expect(loaded.history).toBeNull();
    expect(loaded.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-not-imported",
    );
    const snapgene = loaded.document.metadata["snapgene"] as
      | { readonly blockOrder?: readonly { readonly type: number }[] }
      | undefined;
    expect(snapgene?.blockOrder?.some((entry) => entry.type === 0x07)).toBe(true);
    expect(snapgene?.blockOrder?.some((entry) => entry.type === 0x0b)).toBe(false);
  });

  it("refuses Save and Save As of a .dna with only an 0x07 tree packet", async () => {
    const originalBytes = treeOnlyDnaBytes();
    const originalHash = sha256(originalBytes);
    const store = new MemoryStore();
    store.bytes = new Uint8Array(originalBytes);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const loaded = await repository.load("snapgene-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;

    const firstResidue = loaded.document.residues[0];
    if (firstResidue === undefined) throw new Error("fixture has no sequence");
    const changedDocument: MoleculeDocument = {
      ...loaded.document,
      revision: loaded.document.revision + 1,
      residues: `${firstResidue === "A" ? "C" : "A"}${loaded.document.residues.slice(1)}`,
    };
    const refusal = await repository.save(saveRequest(changedDocument, loaded.history));
    expect(refusal.status).toBe("rejected");
    if (refusal.status !== "rejected") return;
    expect(refusal.reason).toBe("unsupported");
    expect(refusal.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-write-unsupported",
    );
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(originalHash);

    const targetStore = new MemoryStore();
    const saveAsRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: targetStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const refusedAs = await saveAsRepository.save(saveRequest(loaded.document));
    expect(refusedAs.status).toBe("rejected");
    if (refusedAs.status !== "rejected") return;
    expect(refusedAs.reason).toBe("unsupported");
    expect(refusedAs.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-write-unsupported",
    );
    expect(targetStore.bytes).toBeNull();
  });

  it("refuses Save As over a foreign target carrying only an 0x07 History tree packet", async () => {
    const sourceStore = new MemoryStore();
    sourceStore.bytes = new Uint8Array(
      readFileSync(new URL("../../../tests/ove/fixtures/annotated_circular.dna", import.meta.url)),
    );
    const sourceRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: sourceStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const loaded = await sourceRepository.load("snapgene-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    const sourceHash = sha256(sourceStore.bytes ?? new Uint8Array());

    const targetBytes = treeOnlyDnaBytes();
    const targetHash = sha256(targetBytes);
    const targetStore = new MemoryStore();
    targetStore.bytes = new Uint8Array(targetBytes);
    const saveAsRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: targetStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const refused = await saveAsRepository.save(saveRequest(loaded.document));

    expect(refused.status).toBe("rejected");
    if (refused.status !== "rejected") return;
    expect(refused.reason).toBe("unsupported");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-target-unsupported",
    );
    expect(sha256(targetStore.bytes ?? new Uint8Array())).toBe(targetHash);
    expect(sha256(sourceStore.bytes ?? new Uint8Array())).toBe(sourceHash);
  });

  it("refuses Save As over a foreign target whose 0x07 tree accompanies a parser-rejected packet", async () => {
    const sourceStore = new MemoryStore();
    sourceStore.bytes = new Uint8Array(
      readFileSync(new URL("../../../tests/ove/fixtures/annotated_circular.dna", import.meta.url)),
    );
    const sourceRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: sourceStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const loaded = await sourceRepository.load("snapgene-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;

    const targetBytes = buildDnaFile([
      cookieBlock(),
      tlv(0x01, new TextEncoder().encode("compressed")),
      tlv(0x07, new TextEncoder().encode("<HistoryTree/>")),
    ]);
    const targetHash = sha256(targetBytes);
    const targetStore = new MemoryStore();
    targetStore.bytes = new Uint8Array(targetBytes);
    const saveAsRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: targetStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const refused = await saveAsRepository.save(saveRequest(loaded.document));

    expect(refused.status).toBe("rejected");
    if (refused.status !== "rejected") return;
    expect(refused.reason).toBe("unsupported");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-target-unsupported",
    );
    expect(sha256(targetStore.bytes ?? new Uint8Array())).toBe(targetHash);
  });

  it("characterizes clean unchanged no-History Save and Save As with byte hashes", async () => {
    const fixtureBytes = new Uint8Array(
      readFileSync(new URL("../../../tests/ove/fixtures/annotated_circular.dna", import.meta.url)),
    );
    const fixtureHash = sha256(fixtureBytes);
    const store = new MemoryStore();
    store.bytes = new Uint8Array(fixtureBytes);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const loaded = await repository.load("snapgene-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expect(loaded.history).toBeNull();

    // A clean unchanged Save to the same target is stale and writes nothing.
    const cleanSave = await repository.save(saveRequest(loaded.document));
    expect(cleanSave.status).toBe("rejected");
    if (cleanSave.status === "rejected") expect(cleanSave.reason).toBe("stale");
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(fixtureHash);

    // Save As is a fresh repository; an unchanged no-History .dna rewrites the
    // same bytes into the new target.
    const targetStore = new MemoryStore();
    const saveAsRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: targetStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const savedAs = await saveAsRepository.save(saveRequest(loaded.document));
    expect(savedAs.status).toBe("saved");
    expect(sha256(targetStore.bytes ?? new Uint8Array())).toBe(fixtureHash);
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(fixtureHash);
  });

  it("characterizes clean unchanged opaque-History Save and Save As as fail-closed", async () => {
    const fixtureBytes = new Uint8Array(
      readFileSync(new URL("./fixtures/history_annotated.dna", import.meta.url)),
    );
    const fixtureHash = sha256(fixtureBytes);
    const store = new MemoryStore();
    store.bytes = new Uint8Array(fixtureBytes);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const loaded = await repository.load("snapgene-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expect(loaded.history).toBeNull();
    expect(loaded.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-not-imported",
    );

    const cleanSave = await repository.save(saveRequest(loaded.document));
    expect(cleanSave.status).toBe("rejected");
    if (cleanSave.status === "rejected") expect(cleanSave.reason).toBe("stale");
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(fixtureHash);

    const targetStore = new MemoryStore();
    const saveAsRepository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: targetStore,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const refusedAs = await saveAsRepository.save(saveRequest(loaded.document));
    expect(refusedAs.status).toBe("rejected");
    if (refusedAs.status !== "rejected") return;
    expect(refusedAs.reason).toBe("unsupported");
    expect(refusedAs.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-write-unsupported",
    );
    expect(targetStore.bytes).toBeNull();
    expect(sha256(store.bytes ?? new Uint8Array())).toBe(fixtureHash);
  });

  it("rejects a stale revision with the current revision", async () => {
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    expect((await repository.save(saveRequest(document))).status).toBe("saved");
    const stale = await repository.save(saveRequest(document));
    expect(stale.status).toBe("rejected");
    if (stale.status !== "rejected") {
      return;
    }
    expect(stale.reason).toBe("stale");
    expect(stale.currentRevision).toBe(0);
    expect(stale.diagnostics.some((entry) => entry.code === "repository.stale-revision")).toBe(
      true,
    );
  });

  it("propagates SnapGene writer warnings instead of swallowing them", async () => {
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store,
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const withPrimer: MoleculeDocument = {
      ...document,
      primers: [
        {
          id: "primer-unmapped",
          name: "unmapped",
          sequence: "NNNNNNNNNN",
          notes: "",
          color: null,
          phosphorylated5Prime: false,
          dateAdded: null,
          metadata: {},
        },
      ],
    };
    const saved = await repository.save(saveRequest(withPrimer));
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") {
      return;
    }
    expect(saved.diagnostics.some((entry) => entry.code === "codec.dna.primer-not-locatable")).toBe(
      true,
    );
  });

  it("rejects a document the writer cannot encode", async () => {
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.genbank,
      store,
      now: () => NOW,
      documentId: "rna-doc",
    });
    const dna = genbankDocument("rna-doc");
    const rna: MoleculeDocument = {
      ...dna,
      molecule: "rna",
      residues: dna.residues.replaceAll("T", "U"),
    };
    const saved = await repository.save(saveRequest(rna));
    expect(saved.status).toBe("rejected");
    if (saved.status !== "rejected") {
      return;
    }
    expect(saved.diagnostics.some((entry) => entry.code.includes("molecule-unsupported"))).toBe(
      true,
    );
  });

  it("surfaces a byte-store failure as a rejection", async () => {
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: {
        read: () => null,
        write: () => {
          throw new Error("disk full");
        },
      },
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const saved = await repository.save(saveRequest(document));
    expect(saved.status).toBe("rejected");
    if (saved.status !== "rejected") {
      return;
    }
    expect(saved.diagnostics.some((entry) => entry.code === "repository.write-failed")).toBe(true);
  });

  it("surfaces a typed guarded-write refusal beside the repository failure", async () => {
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: {
        read: () => null,
        write: () => {
          const error = new Error("Another write to this target is already in progress");
          (error as Error & { code?: string }).code = "write-busy";
          throw error;
        },
      },
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const saved = await repository.save(saveRequest(document));
    expect(saved.status).toBe("rejected");
    if (saved.status !== "rejected") {
      return;
    }
    expect(saved.diagnostics.some((entry) => entry.code === "repository.write-failed")).toBe(true);
    expect(
      saved.diagnostics.some(
        (entry) =>
          entry.code === "write.write-busy" && entry.message.includes("already in progress"),
      ),
    ).toBe(true);
  });

  it("surfaces a byte-store read failure as a typed rejection", async () => {
    let writes = 0;
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store: {
        read: () => {
          throw new Error("permission denied");
        },
        write: () => {
          writes += 1;
        },
      },
      now: () => NOW,
      projectId: "project-read-failure",
    });
    const saved = await repository.save(saveRequest(document));
    expect(saved.status).toBe("rejected");
    if (saved.status !== "rejected") {
      return;
    }
    expect(saved.diagnostics.some((entry) => entry.code === "repository.read-failed")).toBe(true);
    expect(writes).toBe(0);
  });

  it("surfaces a byte-store read failure as a typed load failure", async () => {
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.snapgeneDna,
      store: {
        read: () => {
          throw new Error("permission denied");
        },
        write: () => undefined,
      },
      now: () => NOW,
      documentId: "snapgene-doc",
    });
    const loaded = await repository.load("snapgene-doc");
    expect(loaded.status).toBe("failed");
    if (loaded.status !== "failed") {
      return;
    }
    expect(loaded.reason).toBe("invalid");
    expect(loaded.diagnostics.some((entry) => entry.code === "repository.read-failed")).toBe(true);
  });

  it("warns when a single-document format cannot persist History", async () => {
    const genbankDoc = genbankDocument("history-warning");
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.genbank,
      store,
      now: () => NOW,
      documentId: "history-warning",
    });
    const saved = await repository.save(saveRequest(genbankDoc, rootHistory(genbankDoc)));
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") {
      return;
    }
    expect(
      saved.diagnostics.some((entry) => entry.code === "repository.history-not-persisted"),
    ).toBe(true);
    const loaded = await repository.load("history-warning");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") {
      return;
    }
    expect(loaded.history).toBeNull();
  });
});

describe("GenBank repository", () => {
  const document = genbankDocument("genbank-doc");

  it("saves and reloads the real fixture through the GenBank codec", async () => {
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.genbank,
      store,
      now: () => NOW,
      documentId: "genbank-doc",
    });
    const saved = await repository.save(saveRequest(document));
    expect(saved.status).toBe("saved");
    const loaded = await repository.load("genbank-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") {
      return;
    }
    expect(loaded.document).toEqual(document);
    expect(loaded.savePoint?.formatId).toBe("genbank");
  });

  it("reports not-found when no bytes are stored", async () => {
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.genbank,
      store: new MemoryStore(),
      now: () => NOW,
      documentId: "genbank-doc",
    });
    const loaded = await repository.load("genbank-doc");
    expect(loaded.status).toBe("failed");
    if (loaded.status !== "failed") {
      return;
    }
    expect(loaded.reason).toBe("not-found");
  });
});

describe("project repository", () => {
  it("persists v2 history in an .sdna project container", async () => {
    const document = dnaDocument("project-v2-history");
    const history = rootHistory(document);
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "project-repo",
    });

    const saved = await repository.save(saveRequest(document, history));

    expect(saved.status).toBe("saved");
    if (saved.status === "saved") {
      expect(saved.savePoint.historyFingerprint).toBe(historyFingerprint(history));
    }
    expect(store.bytes).not.toBeNull();
    const loaded = await repository.load("project-v2-history");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expect(loaded.history).toEqual(history);
    expect(loaded.savePoint?.historyFingerprint).toBe(historyFingerprint(history));
  });

  it("derives the History fingerprint at runtime without serializing it into the manifest", async () => {
    const document = dnaDocument("project-derived-fingerprint");
    const history = rootHistory(document);
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "project-repo",
    });

    const saved = await repository.save(saveRequest(document, history));
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved" || store.bytes === null) return;
    expect(saved.savePoint.historyFingerprint).toBe(historyFingerprint(history));

    const entries = unzipSync(store.bytes);
    const manifestText = new TextDecoder().decode(entries["manifest.json"]);
    expect(manifestText).not.toContain("historyFingerprint");
    const manifest = JSON.parse(manifestText) as {
      documents: Record<string, unknown>[];
    };
    expect(manifest.documents[0]).not.toHaveProperty("historyFingerprint");
    const savePointText = new TextDecoder().decode(
      entries["savepoints/project-derived-fingerprint.json"],
    );
    expect(savePointText).not.toContain("historyFingerprint");

    const loaded = await repository.load("project-derived-fingerprint");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expect(loaded.history).toEqual(history);
    expect(loaded.savePoint?.historyFingerprint).toBe(historyFingerprint(history));
  });

  it("saves a same-revision History change while keeping unchanged and older saves stale", async () => {
    const document = dnaDocument("project-history-only");
    const first = rootHistory(document);
    const second = retitledHistory(first, "Trimmed");
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "project-repo",
    });

    const initial = await repository.save(saveRequest(document, first));
    expect(initial.status).toBe("saved");

    const unchanged = await repository.save(saveRequest(document, first));
    expect(unchanged.status).toBe("rejected");
    if (unchanged.status === "rejected") {
      expect(unchanged.reason).toBe("stale");
    }

    const changed = await repository.save(saveRequest(document, second));
    expect(changed.status).toBe("saved");
    if (changed.status !== "saved") return;
    expect(changed.savePoint.historyFingerprint).toBe(historyFingerprint(second));
    expect(computeDirtyState(document, changed.savePoint, historyFingerprint(second)).dirty).toBe(
      false,
    );
    expect(computeDirtyState(document, changed.savePoint, historyFingerprint(first))).toMatchObject(
      {
        dirty: true,
        reason: "history-changed",
      },
    );

    const loaded = await repository.load("project-history-only");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") return;
    expect(loaded.history).toEqual(second);
    expect(loaded.savePoint?.historyFingerprint).toBe(historyFingerprint(second));

    const { current, history: biological } = twoEventHistory(document);
    expect((await repository.save(saveRequest(current, biological))).status).toBe("saved");

    const olderChanged = await repository.save(
      saveRequest(document, retitledHistory(second, "Older trim")),
    );
    expect(olderChanged.status).toBe("rejected");
    if (olderChanged.status === "rejected") {
      expect(olderChanged.reason).toBe("stale");
      expect(olderChanged.currentRevision).toBe(1);
    }
  });

  it("refuses a v1 History graph before writing an .sdna project", async () => {
    const document = dnaDocument("project-v1-history");
    const legacy = {
      ...rootHistory(document),
      schemaVersion: 1,
    } as unknown as NonNullable<SaveRequest["history"]>;
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "project-repo",
    });

    const saved = await repository.save(saveRequest(document, legacy));

    expect(saved.status).toBe("rejected");
    expect(store.bytes).toBeNull();
  });

  it("adds, updates and reloads documents without dropping siblings", async () => {
    const first = dnaDocument("project-a");
    const second = genbankDocument("project-b");
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "project-repo",
    });
    expect((await repository.save(saveRequest(first))).status).toBe("saved");
    expect((await repository.save(saveRequest(second))).status).toBe("saved");

    const loadedSecond = await repository.load("project-b");
    expect(loadedSecond.status).toBe("loaded");
    if (loadedSecond.status !== "loaded") {
      return;
    }
    expect(loadedSecond.document).toEqual(second);

    const { history, current } = twoEventHistory(first);
    const updated = await repository.save(saveRequest(current, history));
    expect(updated.status).toBe("saved");
    if (updated.status !== "saved") {
      return;
    }
    expect(updated.savePoint.formatId).toBe("opengene-project");

    const loadedFirst = await repository.load("project-a");
    expect(loadedFirst.status).toBe("loaded");
    if (loadedFirst.status !== "loaded") {
      return;
    }
    expect(loadedFirst.document).toEqual(current);
    expect(loadedFirst.history).toEqual(history);
    expect(loadedFirst.savePoint?.revision).toBe(1);

    const stillPresentsSecond = await repository.load("project-b");
    expect(stillPresentsSecond.status).toBe("loaded");
    if (stillPresentsSecond.status !== "loaded") {
      return;
    }
    expect(stillPresentsSecond.document).toEqual(second);
  });

  it("rejects a stale project save and keeps the stored revision", async () => {
    const document = dnaDocument("project-stale");
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "project-repo",
    });
    expect((await repository.save(saveRequest(document))).status).toBe("saved");
    const stale = await repository.save(saveRequest(document));
    expect(stale.status).toBe("rejected");
    if (stale.status !== "rejected") {
      return;
    }
    expect(stale.reason).toBe("stale");
    expect(stale.currentRevision).toBe(0);
  });

  it("adopts the stored project ID when none is configured", async () => {
    const document = dnaDocument("project-adopt");
    const created = createProjectFile(
      { projectId: "stored-project", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const written = writeProjectFile(created.value, fixedClock());
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const store = new MemoryStore();
    store.bytes = written.value;
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
    });
    const updated: MoleculeDocument = { ...document, revision: 1 };
    const saved = await repository.save(saveRequest(updated));
    expect(saved.status).toBe("saved");
    if (!store.bytes) {
      throw new Error("Project bytes were not written");
    }
    const read = readProjectFile(store.bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) {
      return;
    }
    expect(read.value.manifest.projectId).toBe("stored-project");
  });

  it("rejects a configured project ID that conflicts with the stored container", async () => {
    const document = dnaDocument("project-conflict");
    const created = createProjectFile(
      { projectId: "stored-project", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const written = writeProjectFile(created.value, fixedClock());
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const store = new MemoryStore();
    store.bytes = written.value;
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "different-project",
    });
    const updated: MoleculeDocument = { ...document, revision: 1 };
    const saved = await repository.save(saveRequest(updated));
    expect(saved.status).toBe("rejected");
    if (saved.status !== "rejected") {
      return;
    }
    expect(saved.diagnostics.some((entry) => entry.code === "repository.project-id-mismatch")).toBe(
      true,
    );
  });

  it("keeps same-named documents distinct by documentId", async () => {
    const first: MoleculeDocument = {
      ...dnaDocument("same-name-a"),
      name: "Shared display name",
    };
    const second: MoleculeDocument = {
      ...genbankDocument("same-name-b"),
      name: "Shared display name",
    };
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "project-same-name",
    });
    expect((await repository.save(saveRequest(first))).status).toBe("saved");
    expect((await repository.save(saveRequest(second))).status).toBe("saved");
    const loadedFirst = await repository.load("same-name-a");
    const loadedSecond = await repository.load("same-name-b");
    expect(loadedFirst.status).toBe("loaded");
    expect(loadedSecond.status).toBe("loaded");
    if (loadedFirst.status !== "loaded" || loadedSecond.status !== "loaded") {
      return;
    }
    expect(loadedFirst.document.name).toBe("Shared display name");
    expect(loadedSecond.document.name).toBe("Shared display name");
    expect(loadedFirst.document.documentId).toBe("same-name-a");
    expect(loadedSecond.document.documentId).toBe("same-name-b");
    expect(loadedFirst.document).not.toEqual(loadedSecond.document);
  });

  it("preserves unknown entries across a repository save", async () => {
    const document = dnaDocument("project-unknown");
    const created = createProjectFile(
      {
        projectId: "project-repo",
        documents: [{ document }],
        unknownEntries: [unknownEntry("future/opaque.bin", new Uint8Array([4, 5, 6]))],
      },
      fixedClock(),
    );
    if (!created.ok) {
      throw new Error("Fixture project failed to build");
    }
    const written = writeProjectFile(created.value, fixedClock());
    if (!written.ok) {
      throw new Error("Fixture project failed to write");
    }
    const store = new MemoryStore();
    store.bytes = written.value;
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "project-repo",
    });
    const updated: MoleculeDocument = { ...document, revision: 1 };
    const saved = await repository.save(saveRequest(updated));
    expect(saved.status).toBe("saved");
    if (!store.bytes) {
      throw new Error("Project bytes were not written");
    }
    const read = readProjectFile(store.bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) {
      return;
    }
    expect(read.value.unknownEntries).toHaveLength(1);
    expect(read.value.unknownEntries[0]?.path).toBe("future/opaque.bin");
    expect([...(read.value.unknownEntries[0]?.bytes ?? [])]).toEqual([4, 5, 6]);
    expect(read.value.documents[0]?.document.revision).toBe(1);
  });

  it("refuses to overwrite an invalid existing container", async () => {
    const store = new MemoryStore();
    store.bytes = new Uint8Array([1, 2, 3, 4]);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "project-repo",
    });
    const saved = await repository.save(saveRequest(dnaDocument("project-broken")));
    expect(saved.status).toBe("rejected");
    if (saved.status !== "rejected") {
      return;
    }
    expect(saved.diagnostics.some((entry) => entry.code === "repository.project-unreadable")).toBe(
      true,
    );
    expect([...(store.bytes ?? [])]).toEqual([1, 2, 3, 4]);
  });

  it("reports a missing document in an existing project", async () => {
    const document = dnaDocument("project-present");
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.opengeneProject,
      store,
      now: () => NOW,
      projectId: "project-repo",
    });
    expect((await repository.save(saveRequest(document))).status).toBe("saved");
    const missing = await repository.load("project-absent");
    expect(missing.status).toBe("failed");
    if (missing.status !== "failed") {
      return;
    }
    expect(missing.reason).toBe("not-found");
  });
});
