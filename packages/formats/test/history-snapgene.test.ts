import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

import { compress, decompressToBuffer, initWasmSync } from "lzma-wasm";
import { beforeAll, describe, expect, it } from "vitest";

import {
  parseHistoryGraph,
  type Feature,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
} from "@slapgene/core";

import {
  crc32,
  decodeSnapgeneDocumentHistory,
  decodeSnapgeneHistory,
  HISTORY_PACKET,
  parseSnapGeneDna,
  snapgeneHistoryPayloads,
  writeSnapGeneDna,
} from "../src/index.js";
import { readTlvBlocks, sameBytes } from "./helpers/fixtures.js";

const fixture = new URL("./fixtures/history_annotated.dna", import.meta.url);
const provenance = new URL("./fixtures/history_annotated.provenance.json", import.meta.url);

interface RawSubrecord {
  readonly tag: number;
  readonly data: Uint8Array;
}

interface RawNodeRecord {
  readonly nodeId: number;
  readonly subrecords: readonly RawSubrecord[];
}

function uint8Array(count: number): Uint8Array {
  return new Uint8Array(count);
}

function uint32(value: number): Uint8Array {
  const out = uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const out = uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function readUint32(data: Uint8Array, offset: number): number {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(offset, false);
}

/** Split the fixture packet into its node records, mirroring the decoder. */
function splitRecords(payload: Uint8Array): RawNodeRecord[] {
  const records: RawNodeRecord[] = [];
  let offset = 0;
  while (offset < payload.length) {
    const nodeId = readUint32(payload, offset);
    offset += 4;
    const subrecords: RawSubrecord[] = [];
    for (let index = 0; index < 2; index += 1) {
      const tag = payload[offset] as number;
      const length = readUint32(payload, offset + 1);
      offset += 5;
      subrecords.push({ tag, data: payload.subarray(offset, offset + length) });
      offset += length;
    }
    records.push({ nodeId, subrecords });
  }
  return records;
}

function subrecord(tag: number, data: Uint8Array): Uint8Array {
  return concat([new Uint8Array([tag]), uint32(data.length), data]);
}

function buildPayload(records: readonly RawNodeRecord[]): Uint8Array {
  return concat(
    records.flatMap((record) => [
      uint32(record.nodeId),
      ...record.subrecords.map((entry) => subrecord(entry.tag, entry.data)),
    ]),
  );
}

function snapshotXml(record: RawNodeRecord): string {
  const sub = record.subrecords.find((entry) => entry.tag === 0x1e);
  if (sub === undefined) {
    throw new Error("record has no snapshot subrecord");
  }
  const out = uint8Array(9 * 1024 * 1024);
  const size = decompressToBuffer(sub.data, out);
  return new TextDecoder().decode(out.subarray(0, size));
}

function encodeXz(xml: string): Uint8Array {
  return compress(new TextEncoder().encode(xml), { format: "xz", level: 6 });
}

function withSnapshot(record: RawNodeRecord, xml: string): RawNodeRecord {
  return {
    nodeId: record.nodeId,
    subrecords: record.subrecords.map((entry) =>
      entry.tag === 0x1e ? { tag: entry.tag, data: encodeXz(xml) } : entry,
    ),
  };
}

/**
 * Patch the LZMA2 dictionary property of a one-block XZ stream and recompute
 * the block-header CRC. The compressed payload is unchanged; decompression only
 * needs a dictionary at least as large as the encoder used.
 */
function withDictionaryCode(stream: Uint8Array, code: number): Uint8Array {
  const out = new Uint8Array(stream);
  expect(out[12]).toBe(2);
  expect(out[13]).toBe(0);
  expect(out[14]).toBe(0x21);
  expect(out[15]).toBe(1);
  out[16] = code;
  const crcOffset = 12 + ((out[12] as number) + 1) * 4 - 4;
  const checksum = crc32(out.subarray(12, crcOffset));
  new DataView(out.buffer).setUint32(crcOffset, checksum, true);
  return out;
}

function withManipulation(record: RawNodeRecord, xml: string): RawNodeRecord {
  return {
    nodeId: record.nodeId,
    subrecords: record.subrecords.map((entry) =>
      entry.tag === 0x1d ? { tag: entry.tag, data: encodeXz(xml) } : entry,
    ),
  };
}

async function loadedFixture(): Promise<{
  readonly original: Uint8Array;
  readonly document: MoleculeDocument;
  readonly payload: Uint8Array;
  readonly records: RawNodeRecord[];
}> {
  const original = new Uint8Array(await readFile(fixture));
  const parsed = parseSnapGeneDna(original, {
    documentId: "history-doc",
    revision: 7,
    name: "HistoryFixture",
  });
  if (!parsed.ok) {
    throw new Error("history fixture did not parse");
  }
  const payload = snapgeneHistoryPayloads(parsed.value)[0];
  if (payload === undefined) {
    throw new Error("history fixture has no 0x0B packet");
  }
  return {
    original,
    document: parsed.value,
    payload,
    records: splitRecords(payload),
  };
}

function decode(document: MoleculeDocument) {
  return decodeSnapgeneDocumentHistory(document, { requireMatchingSnapshot: true });
}

function eventById(graph: HistoryGraph, id: string): HistoryEvent {
  const event = graph.events.find((candidate) => candidate.id === id);
  if (event === undefined) {
    throw new Error(`missing event ${id}`);
  }
  return event;
}

function stateById(graph: HistoryGraph, id: string): HistoryState {
  const state = graph.states.find((candidate) => candidate.stateId === id);
  if (state === undefined) {
    throw new Error(`missing state ${id}`);
  }
  return state;
}

function outputState(graph: HistoryGraph, event: HistoryEvent): HistoryState {
  const id = event.outputStateIds[0];
  if (id === undefined) {
    throw new Error(`event ${event.id} has no output state`);
  }
  return stateById(graph, id);
}

function outputResidues(graph: HistoryGraph, event: HistoryEvent): string | undefined {
  const state = outputState(graph, event);
  return state.kind === "snapshot" && state.availability === "available"
    ? state.document.residues
    : undefined;
}

function codes(diagnostics: readonly { readonly code: string }[]): string[] {
  return diagnostics.map((entry) => entry.code);
}

type AvailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "available" }
>;

function availableSnapshotState(state: HistoryState): AvailableSnapshotState {
  expect(state.kind).toBe("snapshot");
  if (state.kind !== "snapshot") {
    throw new Error(`expected an available snapshot, found ${state.kind}`);
  }
  expect(state.availability).toBe("available");
  if (state.availability !== "available") {
    throw new Error("expected an available snapshot, found an unavailable snapshot");
  }
  return state;
}

/** Element at `index`, with a clear failure when the collection is short. */
function atOrThrow<T>(items: readonly T[], index: number, message: string): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(message);
  }
  return item;
}

beforeAll(() => {
  initWasmSync();
});

describe("SnapGene 0x0B history decoder", () => {
  it("decodes the writer-generated fixture into the legacy node tree", async () => {
    const { document } = await loadedFixture();
    const decoded = decode(document);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok || decoded.value === null) {
      throw new Error("expected decoded SnapGene history graph");
    }
    const { graph, nodes } = decoded.value;
    expect(graph.schemaVersion).toBe(2);
    expect(graph.documentId).toBe("history-doc");
    expect(graph.states).toHaveLength(4);
    expect(graph.events).toHaveLength(4);
    expect(graph.branches).toHaveLength(2);
    expect(graph.currentEventId).toBe("history-node-3");
    expect(graph.currentBranchId).toBe("snapgene:history:branch");
    expect(graph.currentStateId).toBe("snapgene:history:state:2");
    const branchRecord = atOrThrow(graph.branches, 0, "expected the current history branch");
    expect(branchRecord.id).toBe("snapgene:history:branch");
    expect(branchRecord.headEventId).toBe("history-node-3");
    expect(branchRecord.createdAt).toBeNull();
    const sideBranch = atOrThrow(graph.branches, 1, "expected the alternate history branch");
    expect(sideBranch.headEventId).toBe("history-node-4");
    expect(sideBranch.createdAt).toBeNull();

    expect(nodes.map((node) => node.nodeId)).toEqual([0, 1, 2, 3]);
    expect(nodes.map((node) => node.uuid)).toEqual([
      "history-node-1",
      "history-node-2",
      "history-node-3",
      "history-node-4",
    ]);

    const root = eventById(graph, "history-node-1");
    expect(root.branchId).toBe("snapgene:history:branch");
    expect(root.parents).toEqual([]);
    expect(root.children).toEqual(["history-node-2"]);
    expect(root.operation.label).toBe("Initial construct");
    expect(root.operation.execution).toEqual({ kind: "root" });
    expect(root.author).toBe("Ada Lovelace");
    // The node timestamp stays on the event and does not imply branch creation.
    expect(root.timestamp).toBe("2026-01-02T03:04:05.123Z");
    expect(root.revision).toBe(5);
    expect(outputResidues(graph, root)).toBe("ATGCGT");
    expect(root.operation.parameters).toMatchObject({
      snapgene: {
        nodeId: 0,
        parentNodeId: null,
        uuid: "history-node-1",
        rawTimestamp: "2026-01-02T03:04:05.123Z",
        manipulation: {
          action: "Initial construct",
          timestamp: "2026-01-02T03:04:05.123Z",
        },
        metadata: { created: "2026-01-02T03:04:05.123Z" },
        cloningParams: null,
      },
    });

    const insert = eventById(graph, "history-node-2");
    expect(insert.parents).toEqual(["history-node-1"]);
    expect(insert.children).toEqual(["history-node-3", "history-node-4"]);
    expect(insert.revision).toBe(6);
    expect(insert.operation.execution).toEqual({ kind: "unavailable", reason: null });
    expect(outputResidues(graph, insert)).toBe("ATGCGTAC");
    expect(insert.inputs).toHaveLength(1);
    const insertInput = atOrThrow(insert.inputs, 0, "expected one input occurrence");
    expect(insertInput.stateId).toBe("snapgene:history:state:0");
    expect(insertInput.sourceId).toBe("snapgene:history:source");
    expect(insertInput.revision).toBe(5);
    const insertInputState = availableSnapshotState(stateById(graph, insertInput.stateId));
    expect(insertInputState.document.residues).toBe("ATGCGT");
    expect(insertInputState.document.revision).toBe(5);

    const adapters = eventById(graph, "history-node-3");
    expect(adapters.branchId).toBe("snapgene:history:branch");
    expect(adapters.parents).toEqual(["history-node-2"]);
    expect(adapters.children).toEqual([]);
    expect(adapters.author).toBe("Grace Hopper");
    expect(adapters.revision).toBe(7);
    expect(outputResidues(graph, adapters)).toBe("ATGCGTACGTTAGC");
    expect(adapters.operation.parameters).toMatchObject({
      snapgene: {
        cloningParams: {
          strategy: "gibson",
          label: "Gibson Assembly",
          fragment_names: ["backbone", "insert"],
          overlap: 20,
          enzyme: "",
          product_topology: "linear",
        },
      },
    });
    expect(adapters.legacyBlocks).toEqual([]);

    const branch = eventById(graph, "history-node-4");
    expect(branch.branchId).toBe(sideBranch.id);
    expect(branch.parents).toEqual(["history-node-2"]);
    expect(outputResidues(graph, branch)).toBe("ATGCGTGG");
    expect(branch.revision).toBe(7);

    // The current snapshot is the enclosing document, the only node whose
    // annotations the file records.
    const current = availableSnapshotState(outputState(graph, adapters));
    expect(current.document).toEqual(document);
    const ancestor = availableSnapshotState(outputState(graph, root));
    expect(ancestor.document.features).toEqual([]);
    expect(ancestor.document.metadata).toEqual({
      snapgeneHistory: { nodeId: 0 },
    });

    expect(codes(decoded.diagnostics)).toContain("codec.history.node-annotations-omitted");
  });

  it("matches the provenance fixture hash and length", async () => {
    const { original } = await loadedFixture();
    const record = JSON.parse(await readFile(provenance, "utf8")) as {
      sha256: string;
      byteLength: number;
    };
    expect(createHash("sha256").update(original).digest("hex")).toBe(record.sha256);
    expect(original.length).toBe(record.byteLength);
  });

  it("reports an ambiguous current node instead of silently choosing a branch", async () => {
    const { document, records } = await loadedFixture();
    const currentRecord = records[2];
    if (currentRecord === undefined) {
      throw new Error("fixture has no current node record");
    }
    const duplicate: RawNodeRecord = {
      ...currentRecord,
      nodeId: 4,
    };
    const duplicated = {
      ...duplicate,
      subrecords: duplicate.subrecords.map((entry) =>
        entry.tag === 0x1e
          ? {
              tag: entry.tag,
              data: encodeXz(
                snapshotXml(duplicate)
                  .replace('nodeId="2"', 'nodeId="4"')
                  .replace('uuid="history-node-3"', 'uuid="history-node-5"')
                  .replace('label="Add adapters"', 'label="Duplicate adapters"'),
              ),
            }
          : entry,
      ),
    };
    const result = decodeSnapgeneHistory(buildPayload([...records, duplicated]), { document });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value === null) {
      throw new Error("expected decoded SnapGene history result");
    }
    expect(result.value.graph.currentEventId).toBe("history-node-5");
    expect(codes(result.diagnostics)).toContain("codec.history.current-node-ambiguous");
  });

  it("rejects an empty, truncated or corrupt packet", async () => {
    const { document, payload } = await loadedFixture();
    const empty = decodeSnapgeneHistory(new Uint8Array(), { document });
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(codes(empty.diagnostics)).toContain("codec.history.empty");
    }

    const truncated = decodeSnapgeneHistory(payload.subarray(0, 10), { document });
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) {
      expect(codes(truncated.diagnostics)).toContain("codec.history.truncated-node");
    }

    const corrupt = new Uint8Array(payload);
    // First node's snapshot stream starts after nodeId and the 0x1D header.
    corrupt[16] = (corrupt[16] ?? 0) ^ 0xff;
    const corruptResult = decodeSnapgeneHistory(corrupt, { document });
    expect(corruptResult.ok).toBe(false);
    if (!corruptResult.ok) {
      expect(corruptResult.diagnostics[0]?.code).toMatch(/^codec\.history\./u);
    }

    const unknownTag = buildPayload([
      {
        nodeId: 0,
        subrecords: [
          { tag: 0x1f, data: new Uint8Array() },
          { tag: 0x1e, data: new Uint8Array() },
        ],
      },
    ]);
    const unknown = decodeSnapgeneHistory(unknownTag, { document });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(codes(unknown.diagnostics)).toContain("codec.history.subrecord-unsupported");
    }
  });

  it("rejects oversized dictionaries, ratio bombs and the packet inflation budget", async () => {
    const { document, records } = await loadedFixture();
    const first = records[0];
    if (first === undefined) {
      throw new Error("fixture has no node records");
    }
    const snapshot = first.subrecords.find((entry) => entry.tag === 0x1e);
    if (snapshot === undefined) {
      throw new Error("fixture has no snapshot subrecord");
    }

    // A 64 MiB LZMA2 dictionary must be refused before the WASM decoder
    // allocates it; lzma-wasm respects the output buffer but not the
    // dictionary declared in the block header.
    const dictionaryResult = decodeSnapgeneHistory(
      buildPayload([
        {
          nodeId: first.nodeId,
          subrecords: first.subrecords.map((entry) =>
            entry.tag === 0x1e
              ? { tag: entry.tag, data: withDictionaryCode(entry.data, 0x20) }
              : entry,
          ),
        },
        ...records.slice(1),
      ]),
      { document },
    );
    expect(dictionaryResult.ok).toBe(false);
    if (!dictionaryResult.ok) {
      expect(codes(dictionaryResult.diagnostics)).toContain(
        "codec.history.xz-dictionary-too-large",
      );
    }

    // 1 MiB of XML from a sub-kilobyte stream exceeds the ratio guard before
    // a 1 MiB buffer is allocated or parsed.
    const ratioXml = snapshotXml(first).replace("</Node>", `${" ".repeat(1024 * 1024)}</Node>`);
    const ratioResult = decodeSnapgeneHistory(
      buildPayload([withSnapshot(first, ratioXml), ...records.slice(1)]),
      { document },
    );
    expect(ratioResult.ok).toBe(false);
    if (!ratioResult.ok) {
      expect(codes(ratioResult.diagnostics)).toContain("codec.history.snapshot-ratio-exceeded");
    }

    // Many individually legal streams must still respect the whole-packet
    // inflated budget (16 MiB): 130 snapshots of 128 KiB are 17 MiB.
    const manipulation = first.subrecords.find((entry) => entry.tag === 0x1d);
    if (manipulation === undefined) {
      throw new Error("fixture has no manipulation subrecord");
    }
    const budgetRecords: RawNodeRecord[] = [];
    for (let index = 0; index < 130; index += 1) {
      const parent = index === 0 ? "" : ` parentId="${String(index - 1)}"`;
      const xml = `<Node label="n${String(index)}" nodeId="${String(index)}" uuid="u-${String(index)}" author="a" timestamp="2026-01-02T03:04:05.123Z"${parent}><residues>${document.residues}</residues>${" ".repeat(128 * 1024)}</Node>`;
      budgetRecords.push({
        nodeId: index,
        subrecords: [
          { tag: 0x1d, data: manipulation.data },
          { tag: 0x1e, data: encodeXz(xml) },
        ],
      });
    }
    const budgetResult = decodeSnapgeneHistory(buildPayload(budgetRecords), {
      document,
    });
    expect(budgetResult.ok).toBe(false);
    if (!budgetResult.ok) {
      expect(codes(budgetResult.diagnostics)).toContain("codec.history.inflated-budget-exceeded");
    }
  });

  it("rejects duplicate node ids and duplicate uuids", async () => {
    const { document, records } = await loadedFixture();
    const first = records[0];
    const second = records[1];
    if (first === undefined || second === undefined) {
      throw new Error("fixture has too few node records");
    }
    const duplicated = buildPayload([...records, first]);
    const duplicate = decodeSnapgeneHistory(duplicated, { document });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(codes(duplicate.diagnostics)).toContain("codec.history.duplicate-node-id");
    }

    const duplicatedUuid = buildPayload([
      first,
      withSnapshot(second, snapshotXml(second).replace("history-node-2", "history-node-1")),
      ...records.slice(2),
    ]);
    const uuidResult = decodeSnapgeneHistory(duplicatedUuid, { document });
    expect(uuidResult.ok).toBe(false);
    if (!uuidResult.ok) {
      expect(codes(uuidResult.diagnostics)).toContain("codec.history.duplicate-node-uuid");
    }
  });

  it("rejects unsupported XML shapes and missing timestamps", async () => {
    const { document, records } = await loadedFixture();
    const first = records[0];
    if (first === undefined) {
      throw new Error("fixture has no node records");
    }
    const wrongRoot = buildPayload([
      withSnapshot(
        first,
        snapshotXml(first).replace("<Node ", "<Record ").replace("</Node>", "</Record>"),
      ),
      ...records.slice(1),
    ]);
    const rootResult = decodeSnapgeneHistory(wrongRoot, { document });
    expect(rootResult.ok).toBe(false);
    if (!rootResult.ok) {
      expect(codes(rootResult.diagnostics)).toContain("codec.history.node-root-invalid");
    }

    const noTimestamp = buildPayload([
      withSnapshot(first, snapshotXml(first).replace(/\s+timestamp="[^"]*"/u, "")),
      ...records.slice(1),
    ]);
    const timestampResult = decodeSnapgeneHistory(noTimestamp, { document });
    expect(timestampResult.ok).toBe(false);
    if (!timestampResult.ok) {
      expect(codes(timestampResult.diagnostics)).toContain("codec.history.timestamp-missing");
    }
  });

  it("rejects a snapshot that does not match the enclosing sequence", async () => {
    const { document, payload } = await loadedFixture();
    const longer = { ...document, residues: `${document.residues}A` };
    const lengthResult = decodeSnapgeneHistory(payload, { document: longer });
    expect(lengthResult.ok).toBe(false);
    if (!lengthResult.ok) {
      expect(codes(lengthResult.diagnostics)).toContain("codec.history.snapshot-length-mismatch");
    }

    const different = {
      ...document,
      residues: "G".repeat(document.residues.length),
    };
    const contentResult = decodeSnapgeneHistory(payload, { document: different });
    expect(contentResult.ok).toBe(false);
    if (!contentResult.ok) {
      expect(codes(contentResult.diagnostics)).toContain("codec.history.snapshot-mismatch");
    }
  });

  it("preserves unknown node XML as a legacy block", async () => {
    const { document, records } = await loadedFixture();
    const first = records[0];
    if (first === undefined) {
      throw new Error("fixture has no node records");
    }
    const withUnknown = buildPayload([
      withSnapshot(first, snapshotXml(first).replace("</Node>", '<Extra key="x"/></Node>')),
      ...records.slice(1),
    ]);
    const result = decodeSnapgeneHistory(withUnknown, { document });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const root = eventById(result.value.graph, "history-node-1");
    expect(root.legacyBlocks).toHaveLength(1);
    expect(root.legacyBlocks[0]?.blockType).toBe("snapgene-history-node-xml");
    expect(codes(result.diagnostics)).toContain("codec.history.unknown-node-element");
  });

  it("preserves additional manipulation elements and unnamed cloning parameters", async () => {
    const { document, records } = await loadedFixture();
    const first = records[0];
    if (first === undefined) {
      throw new Error("fixture has no node records");
    }
    const manipulation =
      '<Manipulation><Action type="First" note="kept"/><Timestamp>2026-01-02T03:04:05.123Z</Timestamp><Action type="Second"/><Timestamp>2026-01-02T03:05:06.250Z</Timestamp></Manipulation>';
    const snapshot = snapshotXml(first).replace(
      "</Node>",
      '<CloningParams><Param>orphan</Param><Param key="strategy">gibson</Param></CloningParams></Node>',
    );
    const result = decodeSnapgeneHistory(
      buildPayload([
        withSnapshot(withManipulation(first, manipulation), snapshot),
        ...records.slice(1),
      ]),
      { document },
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value === null) {
      throw new Error("expected decoded SnapGene history result");
    }
    const root = eventById(result.value.graph, "history-node-1");
    expect(root.operation.parameters).toMatchObject({
      snapgene: {
        manipulation: {
          action: "First",
          timestamp: "2026-01-02T03:04:05.123Z",
        },
        cloningParams: { strategy: "gibson" },
      },
    });
    expect(root.legacyBlocks).toHaveLength(4);
    expect(codes(result.diagnostics)).toContain("codec.history.unknown-manipulation-element");
    expect(codes(result.diagnostics)).toContain("codec.history.cloning-param-unnamed");
  });
});

describe("SnapGene .dna history write behaviour", () => {
  it("re-emits the original packet byte-for-byte when the graph is unchanged", async () => {
    const { original, document, payload } = await loadedFixture();
    const decoded = decode(document);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok || decoded.value === null) {
      throw new Error("expected decoded SnapGene history graph");
    }
    expect(sameBytes(decoded.value.rawPayload, payload)).toBe(true);
    const written = writeSnapGeneDna(document, { history: decoded.value.graph });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenHistory = readTlvBlocks(written.value).filter(
      (block) => block.type === HISTORY_PACKET,
    );
    expect(writtenHistory).toHaveLength(1);
    expect(sameBytes(writtenHistory[0]?.payload ?? new Uint8Array(), payload)).toBe(true);
    expect(sameBytes(written.value, original)).toBe(true);
  });

  it("fails with a named diagnostic when the History graph changed", async () => {
    const { document } = await loadedFixture();
    const decoded = decode(document);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok || decoded.value === null) {
      throw new Error("expected decoded SnapGene history graph");
    }
    const changed: HistoryGraph = {
      ...decoded.value.graph,
      events: decoded.value.graph.events.map((event) =>
        event.id === "history-node-2"
          ? { ...event, operation: { ...event.operation, label: "Renamed edit" } }
          : event,
      ),
    };
    const written = writeSnapGeneDna(document, { history: changed });
    expect(written.ok).toBe(false);
    if (!written.ok) {
      expect(codes(written.diagnostics)).toContain("codec.dna.history-write-unsupported");
    }
  });

  it("refuses identity-only History graph changes instead of dropping them", async () => {
    const { document } = await loadedFixture();
    const decoded = decode(document);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok || decoded.value === null) {
      throw new Error("expected decoded SnapGene history graph");
    }
    const base = decoded.value.graph;
    const editEvent = eventById(base, "history-node-2");
    const rootStateId = eventById(base, "history-node-1").outputStateIds[0];
    if (rootStateId === undefined) {
      throw new Error("root event has no output state");
    }
    const renamedRootStateId = "review:state:root";
    const mutations: readonly (readonly [string, HistoryGraph])[] = [
      [
        "operation id",
        {
          ...base,
          events: base.events.map((event) =>
            event.id === editEvent.id
              ? { ...event, operation: { ...event.operation, operationId: "review:operation" } }
              : event,
          ),
        },
      ],
      [
        "input occurrence id",
        {
          ...base,
          events: base.events.map((event) =>
            event.id === editEvent.id
              ? {
                  ...event,
                  inputs: event.inputs.map((input) => ({
                    ...input,
                    occurrenceId: "review:occurrence",
                  })),
                }
              : event,
          ),
        },
      ],
      [
        "source id",
        {
          ...base,
          states: base.states.map((state) => ({ ...state, sourceId: "review:source" })),
          events: base.events.map((event) => ({
            ...event,
            inputs: event.inputs.map((input) => ({ ...input, sourceId: "review:source" })),
          })),
        },
      ],
      [
        "non-current state id",
        {
          ...base,
          states: base.states.map((state) =>
            state.stateId === rootStateId ? { ...state, stateId: renamedRootStateId } : state,
          ),
          events: base.events.map((event) => ({
            ...event,
            outputStateIds: event.outputStateIds.map((id) =>
              id === rootStateId ? renamedRootStateId : id,
            ),
            inputs: event.inputs.map((input) =>
              input.stateId === rootStateId ? { ...input, stateId: renamedRootStateId } : input,
            ),
          })),
        },
      ],
    ];
    for (const [surface, changed] of mutations) {
      expect(parseHistoryGraph(changed).ok, surface).toBe(true);
      const written = writeSnapGeneDna(document, { history: changed });
      expect(written.ok, surface).toBe(false);
      if (!written.ok) {
        expect(codes(written.diagnostics), surface).toContain(
          "codec.dna.history-write-unsupported",
        );
        expect(written.diagnostics[0]?.message, surface).toContain("changed since import");
      }
    }
  });

  it("fails rather than dropping or inventing a history packet", async () => {
    const { document } = await loadedFixture();
    const decoded = decode(document);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok || decoded.value === null) {
      throw new Error("expected decoded SnapGene history graph");
    }
    const removed = writeSnapGeneDna(document, { history: null });
    expect(removed.ok).toBe(false);
    if (!removed.ok) {
      expect(removed.diagnostics[0]?.code).toBe("codec.dna.history-write-unsupported");
    }

    const edited: MoleculeDocument = {
      ...document,
      residues: "GGGGGGGGGGGGGG",
    };
    const stale = writeSnapGeneDna(edited, { history: decoded.value.graph });
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.diagnostics[0]?.code).toBe("codec.dna.history-write-unsupported");
    }

    const snapgene = document.metadata["snapgene"] as {
      readonly blockOrder: readonly { readonly type: number }[];
      readonly [key: string]: unknown;
    };
    const order = snapgene.blockOrder.filter((entry) => entry.type !== HISTORY_PACKET);
    const stripped: MoleculeDocument = {
      ...document,
      metadata: {
        snapgene: { ...snapgene, blockOrder: order },
      },
    };
    const added = writeSnapGeneDna(stripped, { history: decoded.value.graph });
    expect(added.ok).toBe(false);
    if (!added.ok) {
      expect(added.diagnostics[0]?.code).toBe("codec.dna.history-write-unsupported");
    }
  });

  it("refuses annotations on a non-current snapshot instead of dropping them", async () => {
    const { document } = await loadedFixture();
    const decoded = decode(document);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok || decoded.value === null) {
      throw new Error("expected decoded SnapGene history graph");
    }
    const feature: Feature = {
      id: "review-feature",
      name: "review",
      type: "misc_feature",
      strand: "forward",
      location: { kind: "single", segments: [{ start: 0, end: 2 }] },
      color: null,
      qualifiers: [],
      originNodeId: null,
      metadata: {},
    };
    const rootStateId = eventById(decoded.value.graph, "history-node-1").outputStateIds[0];
    const changed: HistoryGraph = {
      ...decoded.value.graph,
      states: decoded.value.graph.states.map((state) =>
        state.stateId === rootStateId &&
        state.kind === "snapshot" &&
        state.availability === "available"
          ? {
              ...state,
              document: { ...state.document, features: [feature] },
            }
          : state,
      ),
    };
    const written = writeSnapGeneDna(document, { history: changed });
    expect(written.ok).toBe(false);
    if (!written.ok) {
      expect(written.diagnostics[0]?.code).toBe("codec.dna.history-write-unsupported");
      expect(written.diagnostics[0]?.message).toContain("non-current snapshot");
    }
  });

  it("keeps opaque passthrough when no History is supplied", async () => {
    const { original, document, payload } = await loadedFixture();
    const written = writeSnapGeneDna(document);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenHistory = readTlvBlocks(written.value).filter(
      (block) => block.type === HISTORY_PACKET,
    );
    expect(sameBytes(writtenHistory[0]?.payload ?? new Uint8Array(), payload)).toBe(true);
    expect(sameBytes(written.value, original)).toBe(true);
  });
});
