import { compress, initWasmSync } from "lzma-wasm";
import { describe, expect, it } from "vitest";

import type { MoleculeDocument } from "@slapgene/core";

import {
  decodeSnapgeneDocumentHistory,
  decodeSnapgeneHistory,
  FORMAT_LIMITS,
  HISTORY_PACKET,
  type SnapgeneHistoryDecodeOptions,
} from "../src/index.js";
import { dnaDocument } from "./helpers/project.js";

const MANIPULATION_TAG = 0x1d;
const SNAPSHOT_TAG = 0x1e;

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function uint32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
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

function encodeXz(data: string | Uint8Array): Uint8Array {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return compress(bytes, { format: "xz", level: 6 });
}

function subrecord(tag: number, data: Uint8Array): Uint8Array {
  return concat([new Uint8Array([tag]), uint32(data.length), data]);
}

interface NodeSpec {
  readonly nodeId: number;
  readonly snapshot: string;
  readonly manipulation?: string;
}

function encodeNode(spec: NodeSpec): Uint8Array {
  return concat([
    uint32(spec.nodeId),
    subrecord(MANIPULATION_TAG, encodeXz(spec.manipulation ?? "<Manipulation/>")),
    subrecord(SNAPSHOT_TAG, encodeXz(spec.snapshot)),
  ]);
}

function packet(nodes: readonly NodeSpec[]): Uint8Array {
  return concat(nodes.map(encodeNode));
}

function packetWithRawSubrecords(
  nodeId: number,
  manipulation: Uint8Array,
  snapshot: Uint8Array,
): Uint8Array {
  return concat([
    uint32(nodeId),
    subrecord(MANIPULATION_TAG, manipulation),
    subrecord(SNAPSHOT_TAG, snapshot),
  ]);
}

function codes(diagnostics: readonly { readonly code: string }[]): string[] {
  return diagnostics.map((entry) => entry.code);
}

function atOrThrow<T>(items: readonly T[], index: number, message: string): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(message);
  }
  return item;
}

const document = dnaDocument("history-synthetic", 3);
const CURRENT_RESIDUES = document.residues;
const ANCESTOR_RESIDUES = CURRENT_RESIDUES.slice(0, 120);

function attributes(values: Readonly<Record<string, string>>): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}="${value}"`)
    .join(" ");
}

function node(attrs: Readonly<Record<string, string>>, children: string): string {
  return `<Node ${attributes(attrs)}>${children}</Node>`;
}

const ROOT_ATTRIBUTES = {
  label: "Root",
  nodeId: "0",
  uuid: "u-root",
  author: "Ada",
  timestamp: "2026-01-02T03:04:05.123Z",
} as const;

const EDIT_ATTRIBUTES = {
  label: "Edit",
  nodeId: "1",
  parentId: "0",
  uuid: "u-edit",
  author: "Grace",
  timestamp: "2026-01-03T04:05:06Z",
} as const;

function rootSnapshot(
  attrs: Readonly<Record<string, string>> = {},
  children = `<residues>${ANCESTOR_RESIDUES}</residues>`,
): string {
  return node({ ...ROOT_ATTRIBUTES, ...attrs }, children);
}

function editSnapshot(
  attrs: Readonly<Record<string, string>> = {},
  children = `<residues>${CURRENT_RESIDUES}</residues>`,
): string {
  return node({ ...EDIT_ATTRIBUTES, ...attrs }, children);
}

function decode(payload: Uint8Array): ReturnType<typeof decodeSnapgeneHistory> {
  return decodeSnapgeneHistory(payload, { document });
}

function decodeSpec(nodes: readonly NodeSpec[]) {
  return decode(packet(nodes));
}

/**
 * Rewrite one byte of the block header, keeping the stream otherwise intact.
 * The preflight inspects these bytes before the decoder is invoked, so the
 * mutation is observable only as a refusal code.
 */
function patchStream(stream: Uint8Array, offset: number, value: number): Uint8Array {
  const out = new Uint8Array(stream);
  out[offset] = value;
  return out;
}

function xzLayout(stream: Uint8Array): {
  readonly footerStart: number;
  readonly indexStart: number;
} {
  const footerStart = stream.length - 12;
  const backwardSize = readUint32Le(stream, footerStart + 4);
  return { footerStart, indexStart: footerStart - 4 - backwardSize * 4 };
}

function patchIndexByte(stream: Uint8Array, offsetFromIndex: number, value: number): Uint8Array {
  const { indexStart } = xzLayout(stream);
  return patchStream(stream, indexStart + offsetFromIndex, value);
}

function withManipulationData(data: Uint8Array) {
  const snapshot = encodeXz(editSnapshot());
  return decode(packetWithRawSubrecords(1, data, snapshot));
}

function expectXzRefusal(result: ReturnType<typeof decode>, code: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(codes(result.diagnostics)).toContain(code);
    expect(result.diagnostics.every((entry) => entry.code.startsWith("codec.history."))).toBe(true);
  }
}

// The module-level payload fixtures below compress up front, so the WASM
// decoder/encoder must be initialised before they are evaluated.
initWasmSync();

describe("SnapGene history synthetic decoding", () => {
  it("maps a synthetic node tree with metadata, cloning parameters and attributes", () => {
    const result = decodeSpec([
      {
        nodeId: 0,
        manipulation:
          '<Manipulation><Action type="Initial"/><Timestamp>2026-01-02T03:04:05.123Z</Timestamp></Manipulation>',
        snapshot: rootSnapshot(
          { extra: "kept" },
          [
            `<residues>${ANCESTOR_RESIDUES}</residues>`,
            '<Metadata><Item key="tool">legacy</Item></Metadata>',
            '<CloningParams><Param key="strategy">"gibson"</Param><Param key="overlap">20</Param></CloningParams>',
          ].join(""),
        ),
      },
      { nodeId: 1, snapshot: editSnapshot() },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const root = atOrThrow(result.value.graph.events, 0, "expected a root event");
    expect(root.id).toBe("u-root");
    expect(root.operation.label).toBe("Root");
    expect(root.operation.parameters).toMatchObject({
      snapgene: {
        nodeId: 0,
        parentNodeId: null,
        uuid: "u-root",
        manipulation: { action: "Initial", timestamp: "2026-01-02T03:04:05.123Z" },
        metadata: { tool: "legacy" },
        cloningParams: { strategy: "gibson", overlap: 20 },
        attributes: { extra: "kept" },
      },
    });
    expect(codes(result.diagnostics)).toContain("codec.history.unknown-node-attribute");
  });

  it("warns on truncated sub-millisecond timestamps but keeps the millisecond value", () => {
    const result = decodeSpec([
      {
        nodeId: 0,
        snapshot: rootSnapshot(
          { timestamp: "2026-01-02T03:04:05.123456789Z" },
          `<residues>${CURRENT_RESIDUES}</residues>`,
        ),
      },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(atOrThrow(result.value.graph.events, 0, "event").timestamp).toBe(
      "2026-01-02T03:04:05.123Z",
    );
    expect(codes(result.diagnostics)).toContain("codec.history.timestamp-precision");
  });

  it("preserves an action without a type and an unknown manipulation element", () => {
    const result = decodeSpec([
      {
        nodeId: 0,
        manipulation: "<Manipulation><Action/><Gizmo/></Manipulation>",
        snapshot: rootSnapshot({}, `<residues>${CURRENT_RESIDUES}</residues>`),
      },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const root = atOrThrow(result.value.graph.events, 0, "event");
    expect(root.operation.parameters).toMatchObject({
      snapgene: { manipulation: { action: null, timestamp: null } },
    });
    expect(root.legacyBlocks.map((block) => block.blockType)).toEqual([
      "snapgene-history-manipulation-xml",
    ]);
    expect(codes(result.diagnostics)).toContain("codec.history.unknown-manipulation-element");
  });

  it("preserves timestamp attributes on the manipulation timestamp", () => {
    const result = decodeSpec([
      {
        nodeId: 0,
        manipulation:
          '<Manipulation><Timestamp origin="import">2026-01-02T03:04:05.123Z</Timestamp></Manipulation>',
        snapshot: rootSnapshot({}, `<residues>${CURRENT_RESIDUES}</residues>`),
      },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const root = atOrThrow(result.value.graph.events, 0, "event");
    expect(root.operation.parameters).toMatchObject({
      snapgene: { manipulation: { timestamp: "2026-01-02T03:04:05.123Z" } },
    });
    expect(root.legacyBlocks).toHaveLength(1);
  });

  it("derives event ids and defaults missing labels for anonymous nodes", () => {
    const result = decodeSpec([
      {
        nodeId: 0,
        snapshot: node(
          { nodeId: "0", timestamp: "2026-01-02T03:04:05.123Z" },
          `<residues>${CURRENT_RESIDUES}</residues>`,
        ),
      },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const event = atOrThrow(result.value.graph.events, 0, "event");
    expect(event.id).toBe("snapgene:history:0");
    expect(event.operation.label).toBe("SnapGene history node");
    expect(event.author).toBe("");
    expect(result.value.graph.currentEventId).toBe("snapgene:history:0");
    expect(codes(result.diagnostics)).toEqual(
      expect.arrayContaining([
        "codec.history.node-id-derived",
        "codec.history.node-label-defaulted",
      ]),
    );
  });

  it("preserves duplicate and unnamed metadata items and cloning parameters", () => {
    const result = decodeSpec([
      {
        nodeId: 0,
        snapshot: rootSnapshot(
          {},
          [
            `<residues>${CURRENT_RESIDUES}</residues>`,
            '<Metadata><Extra/><Item>orphan</Item><Item key="tool">first</Item><Item key="tool">second</Item></Metadata>',
            '<CloningParams><Unknown/><Param>orphan</Param><Param key="p">raw</Param><Param key="p">later</Param></CloningParams>',
          ].join(""),
        ),
      },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const event = atOrThrow(result.value.graph.events, 0, "event");
    expect(event.operation.parameters).toMatchObject({
      snapgene: {
        metadata: { tool: "first" },
        cloningParams: { p: "raw" },
      },
    });
    expect(event.legacyBlocks).toHaveLength(6);
    expect(codes(result.diagnostics)).toEqual(
      expect.arrayContaining([
        "codec.history.unknown-metadata-element",
        "codec.history.metadata-item-unnamed",
        "codec.history.metadata-item-duplicate",
        "codec.history.unknown-cloning-param",
        "codec.history.cloning-param-unnamed",
        "codec.history.cloning-param-duplicate",
      ]),
    );
  });
});

describe("SnapGene history structural refusals", () => {
  it("rejects a manipulation stream that is not a Manipulation root", () => {
    const result = decodeSpec([{ nodeId: 0, manipulation: "<Other/>", snapshot: rootSnapshot() }]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(codes(result.diagnostics)).toContain("codec.history.manipulation-root-invalid");
    }
  });

  it("rejects manipulation XML that does not parse", () => {
    const result = decodeSpec([{ nodeId: 0, manipulation: "not xml", snapshot: rootSnapshot() }]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(codes(result.diagnostics)).toContain("codec.xml.invalid");
    }
  });

  it("rejects a node id that is absent, malformed or disagrees with its header", () => {
    const cases: readonly { readonly snapshot: string; readonly code: string }[] = [
      {
        snapshot: node(
          { timestamp: "2026-01-02T03:04:05.123Z" },
          `<residues>${CURRENT_RESIDUES}</residues>`,
        ),
        code: "codec.history.node-id-invalid",
      },
      {
        snapshot: rootSnapshot({ nodeId: "7" }),
        code: "codec.history.node-id-mismatch",
      },
      {
        snapshot: rootSnapshot({ parentId: "not-a-number" }),
        code: "codec.history.parent-id-invalid",
      },
      {
        snapshot: rootSnapshot({ nodeId: "1.5" }),
        code: "codec.history.node-id-invalid",
      },
    ];
    for (const testCase of cases) {
      const result = decodeSpec([{ nodeId: 0, snapshot: testCase.snapshot }]);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(codes(result.diagnostics)).toContain(testCase.code);
      }
    }
  });

  it("rejects a node whose timestamp is missing or not ISO-8601", () => {
    const missing = decodeSpec([
      {
        nodeId: 0,
        snapshot: node(
          { nodeId: "0", uuid: "u", label: "l" },
          `<residues>${CURRENT_RESIDUES}</residues>`,
        ),
      },
    ]);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(codes(missing.diagnostics)).toContain("codec.history.timestamp-missing");
    }

    const invalid = decodeSpec([{ nodeId: 0, snapshot: rootSnapshot({ timestamp: "yesterday" }) }]);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(codes(invalid.diagnostics)).toContain("codec.history.timestamp-invalid");
    }
  });

  it("rejects a node snapshot without a residues element", () => {
    const result = decodeSpec([
      {
        nodeId: 0,
        snapshot: node(ROOT_ATTRIBUTES, '<Metadata><Item key="k">v</Item></Metadata>'),
      },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(codes(result.diagnostics)).toContain("codec.history.residues-missing");
    }
  });

  it("rejects a node snapshot that is not a Node root", () => {
    const result = decodeSpec([
      {
        nodeId: 0,
        snapshot: `<Record nodeId="0" timestamp="2026-01-02T03:04:05.123Z"><residues>${CURRENT_RESIDUES}</residues></Record>`,
      },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(codes(result.diagnostics)).toContain("codec.history.node-root-invalid");
    }
  });

  it("rejects wrong root counts, unknown parents and parent cycles", () => {
    const twoRoots = decodeSpec([
      { nodeId: 0, snapshot: rootSnapshot() },
      {
        nodeId: 1,
        snapshot: node(
          {
            label: "Second root",
            nodeId: "1",
            uuid: "u-other",
            timestamp: "2026-01-02T03:04:05.123Z",
          },
          `<residues>${CURRENT_RESIDUES}</residues>`,
        ),
      },
    ]);
    expect(twoRoots.ok).toBe(false);
    if (!twoRoots.ok) {
      expect(codes(twoRoots.diagnostics)).toContain("codec.history.root-count");
    }

    const unknownParent = decodeSpec([
      { nodeId: 0, snapshot: rootSnapshot() },
      { nodeId: 1, snapshot: editSnapshot({ parentId: "9" }) },
    ]);
    expect(unknownParent.ok).toBe(false);
    if (!unknownParent.ok) {
      expect(codes(unknownParent.diagnostics)).toContain("codec.history.unknown-parent");
    }

    const cycle = decodeSpec([
      { nodeId: 0, snapshot: rootSnapshot() },
      { nodeId: 1, snapshot: editSnapshot({ nodeId: "1", parentId: "2" }) },
      {
        nodeId: 2,
        snapshot: editSnapshot({ nodeId: "2", parentId: "1", uuid: "u-2" }),
      },
    ]);
    expect(cycle.ok).toBe(false);
    if (!cycle.ok) {
      expect(codes(cycle.diagnostics)).toContain("codec.history.cycle");
    }
  });

  it("rejects truncated node headers and subrecord headers", () => {
    const shortNode = decode(new Uint8Array([0, 0]));
    expect(shortNode.ok).toBe(false);
    if (!shortNode.ok) {
      expect(codes(shortNode.diagnostics)).toContain("codec.history.truncated-node");
    }

    const shortSubrecord = decode(concat([uint32(0), new Uint8Array([MANIPULATION_TAG])]));
    expect(shortSubrecord.ok).toBe(false);
    if (!shortSubrecord.ok) {
      expect(codes(shortSubrecord.diagnostics)).toContain("codec.history.truncated-node");
    }

    const pastEnd = decode(concat([uint32(0), new Uint8Array([MANIPULATION_TAG]), uint32(9999)]));
    expect(pastEnd.ok).toBe(false);
    if (!pastEnd.ok) {
      expect(codes(pastEnd.diagnostics)).toContain("codec.history.truncated-node");
      expect(pastEnd.diagnostics[0]?.message).toContain("past the packet end");
    }
  });

  it("rejects a packet larger than the raw-block budget", () => {
    const oversized = new Uint8Array(FORMAT_LIMITS.maxRawBlockBytes + 1);
    const result = decode(oversized);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(codes(result.diagnostics)).toContain("codec.history.packet-too-large");
    }
  });
});

describe("SnapGene history XZ preflight", () => {
  it("refuses a stream that is too short or has the wrong magic", () => {
    expectXzRefusal(withManipulationData(Uint8Array.of(1, 2, 3, 4)), "codec.history.xz-invalid");
    expectXzRefusal(
      withManipulationData(new Uint8Array(40).fill(0x11)),
      "codec.history.xz-invalid",
    );
  });

  it("refuses a broken footer or index", () => {
    const valid = encodeXz("<Manipulation/>");
    const { footerStart, indexStart } = xzLayout(valid);

    const footer = new Uint8Array(valid);
    footer[footerStart + 10] = 0;
    expectXzRefusal(withManipulationData(footer), "codec.history.xz-invalid");

    const zeroIndexSize = new Uint8Array(valid);
    new DataView(zeroIndexSize.buffer).setUint32(footerStart + 4, 0, true);
    expectXzRefusal(withManipulationData(zeroIndexSize), "codec.history.xz-invalid");

    const misalignedIndex = new Uint8Array(valid);
    new DataView(misalignedIndex.buffer).setUint32(footerStart + 4, 2, true);
    expectXzRefusal(withManipulationData(misalignedIndex), "codec.history.xz-invalid");

    expectXzRefusal(
      withManipulationData(patchStream(valid, indexStart, 1)),
      "codec.history.xz-invalid",
    );
  });

  it("refuses malformed index varints", () => {
    const valid = encodeXz("<Manipulation/>");
    const { footerStart, indexStart } = xzLayout(valid);

    for (const fill of [0x80, 0xff]) {
      const patched = new Uint8Array(valid);
      patched.fill(fill, indexStart + 1, footerStart - 4);
      expectXzRefusal(withManipulationData(patched), "codec.history.xz-invalid");
    }

    const unsafe = new Uint8Array(valid);
    unsafe[indexStart + 1] = 0x80;
    unsafe[indexStart + 2] = 0x80;
    unsafe[indexStart + 3] = 0x80;
    unsafe[indexStart + 4] = 0x80;
    unsafe[indexStart + 5] = 0x80;
    unsafe[indexStart + 6] = 0x80;
    unsafe[indexStart + 7] = 0x80;
    unsafe[indexStart + 8] = 0x7f;
    expectXzRefusal(withManipulationData(unsafe), "codec.history.xz-invalid");
  });

  it("refuses an index that declares multiple blocks", () => {
    const valid = encodeXz("<Manipulation/>");
    expectXzRefusal(
      withManipulationData(patchIndexByte(valid, 1, 2)),
      "codec.history.xz-blocks-unsupported",
    );
  });

  it("refuses a missing, truncated or unsupported block header", () => {
    const valid = encodeXz("<Manipulation/>");
    expectXzRefusal(withManipulationData(patchStream(valid, 12, 0)), "codec.history.xz-invalid");
    expectXzRefusal(withManipulationData(patchStream(valid, 12, 0xff)), "codec.history.xz-invalid");
    expectXzRefusal(withManipulationData(patchStream(valid, 13, 0x04)), "codec.history.xz-invalid");
    expectXzRefusal(
      withManipulationData(patchStream(valid, 13, 0x01)),
      "codec.history.xz-blocks-unsupported",
    );
    expectXzRefusal(
      withManipulationData(patchStream(valid, 13, 0x40)),
      "codec.history.xz-blocks-unsupported",
    );
    expectXzRefusal(withManipulationData(patchStream(valid, 13, 0x80)), "codec.history.xz-invalid");
  });

  it("refuses malformed or oversized LZMA2 properties", () => {
    const valid = encodeXz("<Manipulation/>");
    expectXzRefusal(withManipulationData(patchStream(valid, 15, 2)), "codec.history.xz-invalid");

    const truncated = new Uint8Array(valid);
    truncated[15] = 0x81;
    truncated[16] = 0x80;
    truncated[17] = 0x80;
    truncated[18] = 0x80;
    truncated[19] = 0x00;
    expectXzRefusal(withManipulationData(truncated), "codec.history.xz-invalid");

    expectXzRefusal(withManipulationData(patchStream(valid, 16, 0x41)), "codec.history.xz-invalid");
    expectXzRefusal(
      withManipulationData(patchStream(valid, 16, 40)),
      "codec.history.xz-dictionary-too-large",
    );
  });

  it("refuses a stream that inflates past its declared size", () => {
    const valid = encodeXz("<Manipulation/>");
    const { indexStart } = xzLayout(valid);
    const patched = new Uint8Array(valid);
    expect(patched[indexStart + 3]).toBe(15);
    patched[indexStart + 3] = 14;
    expectXzRefusal(withManipulationData(patched), "codec.history.xz-size-mismatch");
  });

  it("refuses history XML that is not UTF-8", () => {
    const manipulation = encodeXz("<Manipulation/>");
    const snapshot = encodeXz(Uint8Array.of(0xff, 0xfe, 0xfd));
    const result = decode(packetWithRawSubrecords(0, manipulation, snapshot));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(codes(result.diagnostics)).toContain("codec.history.xml-not-utf8");
    }
  });

  it("refuses a snapshot whose declared XML exceeds the per-node limit", () => {
    const xml = `<Node label="big" nodeId="0" uuid="u" timestamp="2026-01-02T03:04:05.123Z"><residues>${CURRENT_RESIDUES}</residues>${" ".repeat(2 * 1024 * 1024)}</Node>`;
    const result = decodeSpec([{ nodeId: 0, snapshot: xml }]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(codes(result.diagnostics)).toContain("codec.history.snapshot-too-large");
    }
  });
});

describe("SnapGene document history payload selection", () => {
  function documentWithSnapgene(value: unknown): MoleculeDocument {
    return {
      ...document,
      metadata: {
        ...document.metadata,
        snapgene: value as MoleculeDocument["metadata"][string],
      },
    };
  }

  const validPayload = packet([
    { nodeId: 0, snapshot: rootSnapshot({}, `<residues>${CURRENT_RESIDUES}</residues>`) },
  ]);
  const base64 = Buffer.from(validPayload).toString("base64");

  function options(): SnapgeneHistoryDecodeOptions {
    return { document };
  }

  it("returns no history when the document carries no SnapGene block order", () => {
    for (const value of ["not an object", 42, { blockOrder: "none" }]) {
      const result = decodeSnapgeneDocumentHistory(documentWithSnapgene(value));
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toBeNull();
      }
    }
  });

  it("ignores non-history blocks and malformed base64 payloads", () => {
    const ignored = decodeSnapgeneDocumentHistory(
      documentWithSnapgene({
        blockOrder: [
          "not a record",
          { role: "raw", type: 0, payloadBase64: base64 },
          { role: "raw", type: HISTORY_PACKET },
          { role: "parsed", type: HISTORY_PACKET, payloadBase64: base64 },
        ],
      }),
    );
    expect(ignored.ok).toBe(true);
    if (ignored.ok) {
      expect(ignored.value).toBeNull();
    }

    const malformed = decodeSnapgeneDocumentHistory(
      documentWithSnapgene({
        blockOrder: [{ role: "raw", type: HISTORY_PACKET, payloadBase64: "%%%" }],
      }),
    );
    expect(malformed.ok).toBe(true);
    if (malformed.ok) {
      expect(malformed.value).toBeNull();
    }
  });

  it("refuses multiple history packets instead of guessing", () => {
    const result = decodeSnapgeneDocumentHistory(
      documentWithSnapgene({
        blockOrder: [
          { role: "raw", type: HISTORY_PACKET, payloadBase64: base64 },
          { role: "raw", type: HISTORY_PACKET, payloadBase64: base64 },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(codes(result.diagnostics)).toEqual(["codec.history.multiple-packets"]);
    }
  });

  it("decodes the single retained packet with caller options", () => {
    const result = decodeSnapgeneDocumentHistory(
      documentWithSnapgene({
        blockOrder: [{ role: "raw", type: HISTORY_PACKET, payloadBase64: base64 }],
      }),
      { branchName: "Imported history", requireMatchingSnapshot: false },
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.value === null) {
      return;
    }
    expect(result.value.graph.branches[0]?.name).toBe("Imported history");
    expect(result.value.graph.currentEventId).toBe("u-root");
    expect(result.value.nodes.map((entry) => entry.nodeId)).toEqual([0]);
  });

  it("exposes a decode helper that accepts an explicit document", () => {
    const result = decodeSnapgeneHistory(validPayload, options());
    expect(result.ok).toBe(true);
  });
});
