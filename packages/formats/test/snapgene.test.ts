import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  moleculeDocumentFromDraft,
  type DocumentProperties,
  type Feature,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";

import { parseSnapGeneDna, reverseComplement, writeSnapGeneDna } from "../src/index.js";
import {
  ANNOTATED_RESIDUES,
  buildDnaFile,
  cookieBlock,
  decodeText,
  dnaBlock,
  featuresXml,
  readTlvBlocks,
  sameBytes,
  tlv,
} from "./helpers/fixtures.js";

const stockFixture = new URL("../../../tests/ove/fixtures/annotated_circular.dna", import.meta.url);
const preservationFixture = new URL("../test/fixtures/annotated_preservation.dna", import.meta.url);
const projectFixture = new URL(
  "../../../tests/ove/fixtures/annotated_primers.sdna",
  import.meta.url,
);

async function bytesOf(url: URL): Promise<Uint8Array> {
  return new Uint8Array(await readFile(url));
}

function parse(bytes: Uint8Array, name = "fixture") {
  return parseSnapGeneDna(bytes, { documentId: "doc-1", revision: 0, name });
}

function snapgeneMetadata(value: unknown): Record<string, unknown> {
  return (value as Record<string, unknown>)["snapgene"] as Record<string, unknown>;
}

function featureSnapMetadata(feature: Feature): Record<string, unknown> {
  return snapgeneMetadata(feature.metadata);
}

function primerSnapMetadata(primer: Primer): Record<string, unknown> {
  return snapgeneMetadata(primer.metadata);
}

function shape(document: MoleculeDocument): unknown {
  return {
    documentId: document.documentId,
    revision: document.revision,
    name: document.name,
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
    residues: document.residues,
    features: document.features,
    primers: document.primers,
    translations: document.translations,
    editMarkers: document.editMarkers,
    methylation: document.methylation,
    metadata: document.metadata,
    provenance: document.provenance,
  };
}

describe("SnapGene .dna reader", () => {
  it("parses the real annotated circular fixture", async () => {
    const result = parse(await bytesOf(stockFixture), "annotated_circular");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const doc = result.value;
    expect(doc.documentId).toBe("doc-1");
    expect(doc.revision).toBe(0);
    expect(doc.molecule).toBe("dna");
    expect(doc.topology).toBe("circular");
    expect(doc.strandedness).toBe("double");
    expect(doc.residues).toBe(ANNOTATED_RESIDUES);
    expect(doc.methylation).toEqual({ dam: false, dcm: false, ecoki: false });
    expect(
      doc.features.map((feature) => ({
        id: feature.id,
        name: feature.name,
        type: feature.type,
        strand: feature.strand,
        location: feature.location,
        color: feature.color,
        qualifiers: feature.qualifiers,
      })),
    ).toEqual([
      {
        id: "snapgene:feature:1",
        name: "test CDS",
        type: "CDS",
        strand: "forward",
        location: { kind: "single", segments: [{ start: 0, end: 90 }] },
        color: "#ff0000",
        qualifiers: [],
      },
      {
        id: "snapgene:feature:2",
        name: "rev promoter",
        type: "promoter",
        strand: "reverse",
        location: { kind: "single", segments: [{ start: 120, end: 180 }] },
        color: "#ff0000",
        qualifiers: [],
      },
      {
        id: "snapgene:feature:3",
        name: "misc marker",
        type: "misc_feature",
        strand: "forward",
        location: { kind: "single", segments: [{ start: 200, end: 240 }] },
        color: "#ff0000",
        qualifiers: [],
      },
    ]);
    expect(doc.primers).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it("preserves qualifier order, raw packets, primers, joins and wraps", async () => {
    const result = parse(await bytesOf(preservationFixture), "annotated_preservation");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const doc = result.value;
    expect(doc.topology).toBe("circular");
    expect(doc.strandedness).toBe("double");
    expect(doc.methylation).toEqual({ dam: true, dcm: false, ecoki: false });

    const [repeat, reverseJoin, wrapForward, wrapReverse] = doc.features;
    expect(repeat?.qualifiers).toEqual([
      { key: "note", value: "alpha" },
      { key: "note", value: "beta" },
      { key: "gene", value: "g1" },
      { key: "note", value: "gamma" },
    ]);
    expect(repeat?.color).toBe("#112233");
    expect(featureSnapMetadata(repeat as Feature)).toMatchObject({
      recentId: "1",
      directionality: "1",
      attributes: { customAttr: "keep" },
      rawChildren: ["<Custom>keep me</Custom>"],
    });

    expect(reverseJoin?.strand).toBe("reverse");
    expect(reverseJoin?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 60, end: 70 },
        { start: 40, end: 50 },
      ],
    });
    expect(wrapForward?.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 200, end: 240 },
        { start: 0, end: 10 },
      ],
    });
    expect(wrapReverse?.strand).toBe("reverse");
    // Biopython's parts for the file's `231-240` then `1-5` segments are
    // [(0, 5), (230, 240)], so the reverse-strand order is the reverse of the
    // file order. Both wrap arm orders are valid, so the origin arm first is
    // still a circular wrap.
    expect(wrapReverse?.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 0, end: 5 },
        { start: 230, end: 240 },
      ],
    });

    expect(
      doc.primers.map((primer) => ({
        id: primer.id,
        name: primer.name,
        sequence: primer.sequence,
        bindingSite: primerSnapMetadata(primer)["bindingSite"],
      })),
    ).toEqual([
      {
        id: "snapgene:primer:1",
        name: "fwd primer",
        sequence: "ACAGGAAACGCTTCGCTCGC",
        bindingSite: {
          location: "10-29",
          boundStrand: "0",
          attributes: { annealedBases: "ACAGGAAACGCTTCGCTCGC" },
        },
      },
      {
        id: "snapgene:primer:2",
        name: "rev primer",
        sequence: "CCTATTTACTATGCGGGCCA",
        bindingSite: {
          location: "50-69",
          boundStrand: "1",
          attributes: { annealedBases: "CCTATTTACTATGCGGGCCA" },
        },
      },
    ]);

    const codes = result.diagnostics.map((entry) => entry.code);
    expect(codes).toContain("codec.dna.feature-attribute-unknown");
    expect(codes).toContain("codec.dna.unknown-feature-element");
    expect(codes).toContain("codec.dna.primer-sequence-unprovable");

    const metadata = snapgeneMetadata(doc.metadata);
    const order = metadata["blockOrder"] as { role: string; type: number }[];
    expect(order.map((entry) => entry.type)).toEqual([0, 10, 3, 5, 8, 6, 11, 119, 11]);
    expect(metadata["unmappedPrimers"]).toEqual(['<Primer recentID="3" name="unmapped primer"/>']);
  });
});

describe("SnapGene .dna writer", () => {
  it("round-trips the stock fixture semantically", async () => {
    const first = parse(await bytesOf(stockFixture), "annotated_circular");
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    const written = writeSnapGeneDna(first.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const second = parse(written.value, "annotated_circular");
    expect(second.ok).toBe(true);
    if (!second.ok) {
      return;
    }
    expect(shape(second.value)).toEqual(shape(first.value));
    expect(second.diagnostics).toEqual([]);
  });

  it("re-emits every opaque packet with identical bytes and order", async () => {
    const original = await bytesOf(preservationFixture);
    const first = parse(original, "annotated_preservation");
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    const written = writeSnapGeneDna(first.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const originalBlocks = readTlvBlocks(original);
    const writtenBlocks = readTlvBlocks(written.value);
    expect(writtenBlocks.map((block) => block.type)).toEqual([9, 0, 10, 3, 5, 8, 6, 11, 119, 11]);
    const opaqueTypes = new Set([3, 8, 6, 11, 119]);
    const originalOpaque = originalBlocks
      .filter((block) => opaqueTypes.has(block.type))
      .map((block) => block.payload);
    const writtenOpaque = writtenBlocks
      .filter((block) => opaqueTypes.has(block.type))
      .map((block) => block.payload);
    expect(writtenOpaque).toHaveLength(originalOpaque.length);
    writtenOpaque.forEach((payload, index) => {
      expect(sameBytes(payload, originalOpaque[index] as Uint8Array)).toBe(true);
    });
    expect(decodeText(writtenOpaque[0] as Uint8Array)).toBe("GAATTC,AAGCTT");
    expect(decodeText(writtenOpaque[2] as Uint8Array)).toContain("preserve notes");

    const featuresPayload = writtenBlocks.find((block) => block.type === 10)?.payload;
    const primersPayload = writtenBlocks.find((block) => block.type === 5)?.payload;
    expect(decodeText(featuresPayload as Uint8Array)).toContain('nextValidID="5"');
    expect(decodeText(primersPayload as Uint8Array)).toContain('nextValidID="4"');

    const second = parse(written.value, "annotated_preservation");
    expect(second.ok).toBe(true);
    if (!second.ok) {
      return;
    }
    expect(shape(second.value)).toEqual(shape(first.value));
    expect(second.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.primer-sequence-unprovable",
    );
  });

  it("is deterministic for repeated writes and parses", async () => {
    const bytes = await bytesOf(preservationFixture);
    const first = parse(bytes, "annotated_preservation");
    const second = parse(bytes, "annotated_preservation");
    expect(first).toEqual(second);
    if (!first.ok) {
      throw new Error("fixture must parse");
    }
    const left = writeSnapGeneDna(first.value);
    const right = writeSnapGeneDna(first.value);
    expect(left.ok).toBe(true);
    expect(right.ok).toBe(true);
    if (!left.ok || !right.ok) {
      return;
    }
    expect(sameBytes(left.value, right.value)).toBe(true);
  });
});

describe("SnapGene .dna notes properties", () => {
  const denseVectorFixture = new URL(
    "../../../tests/ove/fixtures/synthetic_dense_vector.dna",
    import.meta.url,
  );
  const notesVectorFixture = new URL(
    "../../../tests/ove/fixtures/synthetic_notes_vector.dna",
    import.meta.url,
  );

  function notesPayload(bytes: Uint8Array): Uint8Array {
    const payload = readTlvBlocks(bytes).find((block) => block.type === 0x06)?.payload;
    if (payload === undefined) {
      throw new Error("expected a 0x06 notes packet");
    }
    return payload;
  }

  function propertiesOf(document: MoleculeDocument): DocumentProperties {
    return (document.metadata as Record<string, unknown>)["properties"] as DocumentProperties;
  }

  function notesRecordOf(document: MoleculeDocument): Record<string, unknown> {
    return snapgeneMetadata(document.metadata)["notes"] as Record<string, unknown>;
  }

  const editedReferences = [
    {
      title: "Edited reference",
      authors: "Doe J",
      journal: "J Test 2026",
      pubmedId: "123456",
    },
  ];

  async function editedNotesVector(): Promise<MoleculeDocument> {
    const parsed = parse(await bytesOf(notesVectorFixture), "synthetic_notes_vector");
    if (!parsed.ok) {
      throw new Error("the synthetic notes fixture must parse");
    }
    return {
      ...parsed.value,
      metadata: {
        ...parsed.value.metadata,
        properties: {
          ...propertiesOf(parsed.value),
          description: "Edited description",
          host: "BL21(DE3)",
          references: editedReferences,
        },
      },
    };
  }

  it("reads the synthetic dense vector notes block into document properties", async () => {
    const result = parse(await bytesOf(denseVectorFixture), "synthetic_dense_vector");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const properties = propertiesOf(result.value);
    expect(properties.description).toBe(
      "Independently authored synthetic dense vector for OVE and desktop regression tests.",
    );
    expect(properties.comments).toBe("Authored synthetic fixture; no vendor sequence or metadata.");
    expect(properties.author).toBe("SlapGene Test Fixtures");
    expect(properties.organism).toBe("synthetic construct");
    expect(properties.host).toBe("none");
    expect(properties.created).toBe("2026.01.01");
    expect(properties.modified).toBe("2026.01.01");
    expect(properties.natural).toBe(false);
    expect(properties.sequenceClass).toBe("SYN");
    expect(properties.references).toEqual([
      {
        title: "Synthetic fixture reference",
        authors: "SlapGene Test Fixtures",
        journal: "Not applicable",
        pubmedId: "",
      },
    ]);
    const notes = notesRecordOf(result.value);
    expect(notes["fingerprint"]).toMatch(/^[0-9a-f]{16}$/u);
    expect(notes["extras"]).toContain("<ConfirmedExperimentally>0</ConfirmedExperimentally>");
    expect(notes["extras"]).toContain("<CustomMapLabel>SyntheticDenseVector</CustomMapLabel>");
  });

  it("re-emits an unchanged notes packet byte-for-byte", async () => {
    const original = await bytesOf(denseVectorFixture);
    const first = parse(original, "synthetic_dense_vector");
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    const written = writeSnapGeneDna(first.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(sameBytes(notesPayload(written.value), notesPayload(original))).toBe(true);
  });

  it("rebuilds the notes packet when properties change and keeps unknown children", async () => {
    const edited = await editedNotesVector();
    const written = writeSnapGeneDna(edited);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const payload = decodeText(notesPayload(written.value));
    expect(payload).toContain(
      "<Description>&lt;html&gt;&lt;body&gt;Edited description&lt;/body&gt;&lt;/html&gt;</Description>",
    );
    expect(payload).toContain("<TransformedInto>BL21(DE3)</TransformedInto>");
    expect(payload).toContain("<UUID>00000000-0000-4000-8000-000000000001</UUID>");
    expect(payload).toContain("<CustomMapLabel>SyntheticNotesVector</CustomMapLabel>");
    expect(payload).toContain(
      '<Reference title="&lt;html&gt;&lt;body&gt;Edited reference&lt;/body&gt;&lt;/html&gt;"',
    );

    const reread = parse(written.value, "synthetic_notes_vector");
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    const properties = propertiesOf(reread.value);
    expect(properties.description).toBe("Edited description");
    expect(properties.host).toBe("BL21(DE3)");
    expect(properties.references).toEqual(editedReferences);
    expect(notesRecordOf(reread.value)["extras"]).toContain(
      "<CustomMapLabel>SyntheticNotesVector</CustomMapLabel>",
    );
  });

  it("reports optional strain metadata as an explicit .dna omission", async () => {
    const parsed = parse(await bytesOf(notesVectorFixture), "synthetic_notes_vector");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const written = writeSnapGeneDna({
      ...parsed.value,
      metadata: {
        ...parsed.value.metadata,
        properties: { ...propertiesOf(parsed.value), strain: "BW25113" },
      },
    });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(written.diagnostics.map((entry) => entry.code)).toContain("codec.dna.strain-omitted");
  });

  it("writes the same edited document byte-for-byte twice", async () => {
    const edited = await editedNotesVector();
    const left = writeSnapGeneDna(edited);
    const right = writeSnapGeneDna(edited);
    expect(left.ok).toBe(true);
    expect(right.ok).toBe(true);
    if (!left.ok || !right.ok) {
      return;
    }
    expect(sameBytes(left.value, right.value)).toBe(true);
  });

  it("gains no notes block when properties are absent", () => {
    const parsed = parse(buildDnaFile([cookieBlock(), dnaBlock(0x02, "ATGC")]), "plain");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect((parsed.value.metadata as Record<string, unknown>)["properties"]).toBeUndefined();
    const written = writeSnapGeneDna(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(readTlvBlocks(written.value).map((block) => block.type)).toEqual([9, 0]);
  });

  it("appends a notes block after the primers for properties without one", async () => {
    const parsed = parse(await bytesOf(notesVectorFixture), "synthetic_notes_vector");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const snapgene = { ...snapgeneMetadata(parsed.value.metadata) };
    delete snapgene["notes"];
    snapgene["blockOrder"] = (snapgene["blockOrder"] as { type: number }[]).filter(
      (entry) => entry.type !== 0x06,
    );
    const written = writeSnapGeneDna({
      ...parsed.value,
      metadata: { ...parsed.value.metadata, snapgene },
    } as unknown as MoleculeDocument);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const types = readTlvBlocks(written.value).map((block) => block.type);
    expect(types.indexOf(0x06)).toBe(types.indexOf(0x05) + 1);
  });
});

describe("SnapGene .dna diagnostics", () => {
  it("rejects a truncated packet stream", async () => {
    const result = parse((await bytesOf(preservationFixture)).subarray(0, 30));
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.dna.truncated-block");
  });

  it.each([1, 2, 3, 4])(
    "rejects a trailing %i-byte partial packet header without throwing",
    (headerBytes) => {
      const trailingHeader = tlv(0x77, new Uint8Array()).subarray(0, headerBytes);
      const result = parse(buildDnaFile([cookieBlock(), dnaBlock(0x02, "ATGC"), trailingHeader]));
      expect(result.ok).toBe(false);
      expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.dna.truncated-block");
    },
  );

  it("accepts a final five-byte packet header with zero-length payload", () => {
    const result = parse(
      buildDnaFile([cookieBlock(), dnaBlock(0x02, "ATGC"), tlv(0x77, new Uint8Array())]),
    );
    expect(result.ok).toBe(true);
  });

  it("rejects wrong magic", () => {
    const result = parse(buildDnaFile([cookieBlock("NotSnap!"), dnaBlock(0x02, "ATGC")]));
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("codec.dna.bad-cookie");
  });

  it("rejects an out-of-range feature location", () => {
    const result = parse(
      buildDnaFile([
        cookieBlock(),
        dnaBlock(0x02, "ATGC"),
        tlv(
          0x0a,
          featuresXml(
            '<Feature recentID="1" name="bad" type="misc_feature" directionality="1"><Segment range="1-10" color="#ff0000" type="standard"/></Feature>',
          ),
        ),
      ]),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.range-out-of-bounds",
    );
  });

  it("rejects an empty circular molecule through the frozen core validators", () => {
    const result = parse(buildDnaFile([cookieBlock(), dnaBlock(0x03, "")]));
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain("document.empty-circular");
  });

  it("rejects non-ASCII residue bytes", () => {
    const result = parse(
      buildDnaFile([cookieBlock(), tlv(0x00, new Uint8Array([0x02, 0x41, 0xff, 0x54]))]),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.dna.residues-non-ascii");
  });

  it("rejects invalid UTF-8 feature XML", () => {
    const result = parse(
      buildDnaFile([
        cookieBlock(),
        dnaBlock(0x02, "ATGC"),
        tlv(0x0a, new Uint8Array([0xff, 0xfe])),
      ]),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.features-xml-invalid",
    );
  });

  it("rejects C0 control characters that XML 1.0 forbids", () => {
    const xml = featuresXml(
      '<Feature recentID="1" name="a\u0000b" type="misc_feature" directionality="1"><Segment range="1-3" color="#112233" type="standard"/></Feature>',
    );
    const result = parse(buildDnaFile([cookieBlock(), dnaBlock(0x02, "ATGC"), tlv(0x0a, xml)]));
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.xml.invalid");
  });

  it("accepts the XML whitespace controls tab, line feed and carriage return", () => {
    const xml = featuresXml(
      '<Feature recentID="1" name="a\tb" type="misc_feature" directionality="1"><Segment range="1-3" color="#112233" type="standard"/></Feature>',
    ).replaceAll("\n", "\r\n");
    const result = parse(buildDnaFile([cookieBlock(), dnaBlock(0x02, "ATGC"), tlv(0x0a, xml)]));
    expect(result.ok).toBe(true);
  });

  it("rejects XML that exceeds the nesting budget", () => {
    const nested = `${"<A>".repeat(70)}${"</A>".repeat(70)}`;
    const result = parse(
      buildDnaFile([cookieBlock(), dnaBlock(0x02, "ATGC"), tlv(0x0a, featuresXml(nested))]),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.xml.too-deep");
  });

  it("fails closed on compressed DNA packet 0x01", () => {
    const result = parse(
      buildDnaFile([cookieBlock(), tlv(0x01, new Uint8Array([0x78, 0x9c, 0x00]))]),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("codec.dna.compressed-dna-unsupported");
  });

  it("diagnoses directionality 0/3 instead of dropping it", () => {
    const result = parse(
      buildDnaFile([
        cookieBlock(),
        dnaBlock(0x02, "ATGC"),
        tlv(
          0x0a,
          featuresXml(
            '<Feature recentID="1" name="both" type="misc_feature" directionality="3"><Segment range="1-4" color="#ff0000" type="standard"/></Feature>',
          ),
        ),
      ]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.features[0]?.strand).toBe("forward");
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.directionality-unsupported",
    );
  });

  it("diagnoses gap segments while preserving the representable spans", () => {
    const result = parse(
      buildDnaFile([
        cookieBlock(),
        dnaBlock(0x02, "ATGC"),
        tlv(
          0x0a,
          featuresXml(
            '<Feature recentID="1" name="gapped" type="misc_feature" directionality="1"><Segment range="1-4" color="#ff0000" type="gap"/><Segment range="2-3" color="#ff0000" type="standard"/></Feature>',
          ),
        ),
      ]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 1, end: 3 }],
    });
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.dna.gap-segment");
  });

  it("rejects opaque packets above the preservation budget", () => {
    const result = parse(
      buildDnaFile([
        cookieBlock(),
        dnaBlock(0x02, "ATGC"),
        tlv(0x0b, new Uint8Array(3 * 1024 * 1024 + 1)),
      ]),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("codec.dna.raw-block-too-large");
  });

  it("rejects the SlapGene project container with an explicit codec code", async () => {
    const result = parse(await bytesOf(projectFixture));
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("codec.project.unsupported");
  });
});

function primersXml(inner: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Primers nextValidID="3" xmlns="http://www.snapgene.com/snapgene_data"><HybridizationParams minContinuousMatchLen="10" minMeltingTemperature="40"/>${inner}</Primers>`;
}

function dnaFile(featureInner = "", primerInner = "", flags = 0x02): Uint8Array {
  const blocks = [cookieBlock(), dnaBlock(flags, ANNOTATED_RESIDUES)];
  if (featureInner.length > 0) {
    blocks.push(tlv(0x0a, featuresXml(featureInner, "9")));
  }
  if (primerInner.length > 0) {
    blocks.push(tlv(0x05, primersXml(primerInner)));
  }
  return buildDnaFile(blocks);
}

describe("SnapGene real-file primer preservation", () => {
  it("reads stored primer sequences and preserves a real multi-site primer file", async () => {
    const realFixture = new URL(
      "../../../tests/ove/fixtures/synthetic_notes_vector.dna",
      import.meta.url,
    );
    const result = parse(await bytesOf(realFixture), "synthetic_notes_vector");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const primer = result.value.primers.find((entry) => entry.name === "MULTI-F");
    expect(primer?.sequence).toBe("AGGGTAATTTATCTGCAAAA");
    expect(primer?.notes).toBe("synthetic multi-site forward primer");
    expect(primerSnapMetadata(primer as Primer)["bindingSite"]).toMatchObject({
      location: "20-39",
      boundStrand: "0",
    });
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.multiple-binding-sites",
    );
    const written = writeSnapGeneDna(result.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const reread = parse(written.value, "synthetic_notes_vector");
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(shape(reread.value)).toEqual(shape(result.value));
  });
});

function primerPacket(bytes: Uint8Array): string {
  const payload = readTlvBlocks(bytes).find((block) => block.type === 0x05)?.payload;
  if (payload === undefined) {
    throw new Error("written file has no 0x05 primer packet");
  }
  return decodeText(payload);
}

describe("SnapGene primer description mapping", () => {
  const forward = ANNOTATED_RESIDUES.slice(10, 30);

  it("maps the description attribute to notes and keeps it retained", () => {
    const xml = [
      `<Primer recentID="1" name="described" sequence="${forward}" description="Human CMV promoter, forward primer">`,
      `<BindingSite location="10-29" boundStrand="0" annealedBases="${forward}" meltingTemperature="60"/>`,
      `</Primer>`,
    ].join("");
    const result = parse(dnaFile("", xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const primer = result.value.primers[0] as Primer;
    expect(primer.notes).toBe("Human CMV promoter, forward primer");
    expect(primerSnapMetadata(primer)["attributes"]).toMatchObject({
      description: "Human CMV promoter, forward primer",
    });
  });

  it("reads empty notes for a primer without a description", () => {
    const xml = [
      `<Primer recentID="1" name="plain" sequence="${forward}">`,
      `<BindingSite location="10-29" boundStrand="0"/>`,
      `</Primer>`,
    ].join("");
    const result = parse(dnaFile("", xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const primer = result.value.primers[0] as Primer;
    expect(primer.notes).toBe("");
    expect(primerSnapMetadata(primer)["attributes"]).not.toHaveProperty("description");
  });

  it("re-emits an unchanged imported described primer byte-identically", () => {
    const xml = [
      `<Primer recentID="1" name="described 3'" sequence="${forward}" description="tail &amp; clamp &lt;tag&gt;">`,
      `<BindingSite location="10-29" boundStrand="0" annealedBases="${forward}" meltingTemperature="60"><Component hybridizedRange="10-29" bases="${forward}"/></BindingSite>`,
      `<BindingSite simplified="1" location="10-29" boundStrand="0" annealedBases="${forward}" meltingTemperature="60"/>`,
      `</Primer>`,
    ].join("");
    const result = parse(dnaFile("", xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.primers[0]?.notes).toBe("tail & clamp <tag>");
    const written = writeSnapGeneDna(result.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(primerPacket(written.value)).toBe(primersXml(xml));
  });

  it("writes notes as description when an imported primer is edited", () => {
    const xml = [
      `<Primer recentID="1" name="described" sequence="${forward}" description="before">`,
      `<BindingSite location="10-29" boundStrand="0" annealedBases="${forward}" meltingTemperature="60"/>`,
      `</Primer>`,
    ].join("");
    const result = parse(dnaFile("", xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const primer = result.value.primers[0] as Primer;
    const written = writeSnapGeneDna({
      ...result.value,
      primers: [{ ...primer, notes: "after the edit" }],
    });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = primerPacket(written.value);
    expect(writtenText).toContain('description="after the edit"');
    expect(writtenText).not.toContain('description="before"');
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.primers[0]?.notes).toBe("after the edit");
  });

  it("omits the attribute when notes are cleared or absent on a new primer", () => {
    const xml = [
      `<Primer recentID="1" name="described" sequence="${forward}" description="cleared later">`,
      `<BindingSite location="10-29" boundStrand="0" annealedBases="${forward}" meltingTemperature="60"/>`,
      `</Primer>`,
    ].join("");
    const result = parse(dnaFile("", xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const primer = result.value.primers[0] as Primer;
    const cleared = writeSnapGeneDna({
      ...result.value,
      primers: [{ ...primer, notes: "" }],
    });
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) {
      return;
    }
    expect(primerPacket(cleared.value)).not.toContain("description=");
    const reread = parse(cleared.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.primers[0]?.notes).toBe("");

    const added = writeSnapGeneDna({
      ...result.value,
      primers: [
        {
          id: "primer:new",
          name: "new primer",
          sequence: forward,
          notes: "",
          color: null,
          phosphorylated5Prime: false,
          dateAdded: null,
          metadata: {},
        },
      ],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) {
      return;
    }
    expect(primerPacket(added.value)).not.toContain("description=");
  });

  it("writes the description of a new primer", () => {
    const parsed = parse(dnaFile());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const written = writeSnapGeneDna({
      ...parsed.value,
      primers: [
        {
          id: "primer:new",
          name: "new primer",
          sequence: forward,
          notes: "cloning primer",
          color: null,
          phosphorylated5Prime: false,
          dateAdded: null,
          metadata: {},
        },
      ],
    });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(primerPacket(written.value)).toContain('description="cloning primer"');
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.primers[0]?.notes).toBe("cloning primer");
  });

  it("round-trips XML-special characters exactly", () => {
    const notes = `<html><body>A "quoted" & 'single' <tag></body></html>`;
    const parsed = parse(dnaFile());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const written = writeSnapGeneDna({
      ...parsed.value,
      primers: [
        {
          id: "primer:new",
          name: "escaped",
          sequence: forward,
          notes,
          color: null,
          phosphorylated5Prime: false,
          dateAdded: null,
          metadata: {},
        },
      ],
    });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = primerPacket(written.value);
    expect(writtenText).toContain(
      `description="&lt;html&gt;&lt;body&gt;A &quot;quoted&quot; &amp; 'single' &lt;tag&gt;&lt;/body&gt;&lt;/html&gt;"`,
    );
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.primers[0]?.notes).toBe(notes);
    expect(primerSnapMetadata(reread.value.primers[0] as Primer)["attributes"]).toMatchObject({
      description: notes,
    });
  });
});

describe("SnapGene primer preservation regressions", () => {
  it("uses the stored primer sequence and preserves every binding site", () => {
    const forward = ANNOTATED_RESIDUES.slice(10, 30);
    const reverse = reverseComplement(ANNOTATED_RESIDUES.slice(50, 70));
    const tailedForward = `TTTTT${forward}`;
    const tailedReverse = `GGGG${reverse}`;
    const xml = [
      `<Primer recentID="1" name="tailed fwd" sequence="${tailedForward}" description="kept">`,
      `<BindingSite location="10-29" boundStrand="0" annealedBases="${forward}" meltingTemperature="60">`,
      `<Component hybridizedRange="10-29" bases="${forward}"/>`,
      `</BindingSite>`,
      `<BindingSite simplified="1" location="10-29" boundStrand="0" annealedBases="${forward}" meltingTemperature="60"/>`,
      `</Primer>`,
      `<Primer recentID="2" name="tailed rev" sequence="${tailedReverse}">`,
      `<BindingSite location="50-69" boundStrand="1" annealedBases="${reverse}" meltingTemperature="58"/>`,
      `</Primer>`,
    ].join("");
    const result = parse(dnaFile("", xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.primers.map((primer) => primer.sequence)).toEqual([
      tailedForward,
      tailedReverse,
    ]);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.multiple-binding-sites",
    );
    const written = writeSnapGeneDna(result.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = decodeText(
      readTlvBlocks(written.value).find((block) => block.type === 0x05)?.payload as Uint8Array,
    );
    expect(writtenText).toContain(`sequence="${tailedForward}"`);
    expect(writtenText).toContain('<Component hybridizedRange="10-29"');
    expect(writtenText.match(/<BindingSite /gu)).toHaveLength(3);
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(shape(reread.value)).toEqual(shape(result.value));
  });

  it("round-trips a 5'-tailed primer whose sequence is longer than its binding location", () => {
    const parsed = parse(dnaFile());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    // A 27-base primer whose 3' 20 bases anneal at 0-based 10-29, so the stored
    // sequence is longer than the location it binds.
    const annealed = ANNOTATED_RESIDUES.slice(10, 30);
    const sequence = `CAGTCAG${annealed}`;
    const primer: Primer = {
      id: "primer:tailed",
      name: "tailed add",
      sequence,
      notes: "kept 5' tail",
      color: null,
      phosphorylated5Prime: false,
      dateAdded: null,
      metadata: {
        snapgene: {
          bindingSite: { location: "10-29", boundStrand: "0" },
          // Unrelated retained metadata must survive the primer write.
          attributes: { custom: "kept" },
        },
      },
    };
    expect(sequence.length).toBeGreaterThan(20);

    const written = writeSnapGeneDna({ ...parsed.value, primers: [primer] });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = decodeText(
      readTlvBlocks(written.value).find((block) => block.type === 0x05)?.payload as Uint8Array,
    );
    expect(writtenText).toContain(`sequence="${sequence}"`);
    expect(writtenText).toContain('location="10-29"');
    expect(writtenText).toContain('boundStrand="0"');
    expect(writtenText).toContain('custom="kept"');

    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    const reopened = reread.value.primers[0] as Primer;
    expect(reopened.sequence).toBe(sequence);
    expect(reopened.notes).toBe("kept 5' tail");
    expect(primerSnapMetadata(reopened)["bindingSite"]).toMatchObject({
      location: "10-29",
      boundStrand: "0",
    });
    expect(primerSnapMetadata(reopened)["attributes"]).toMatchObject({ custom: "kept" });
    expect(reread.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.dna.primer-not-locatable",
    );
  });

  it("reports 5' phosphorylation as an explicit .dna omission", () => {
    const parsed = parse(dnaFile());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const primer: Primer = {
      id: "primer:phosphorylated",
      name: "phosphorylated add",
      sequence: ANNOTATED_RESIDUES.slice(10, 30),
      notes: "",
      color: null,
      phosphorylated5Prime: true,
      dateAdded: null,
      metadata: {
        snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } },
      },
    };
    const written = writeSnapGeneDna({ ...parsed.value, primers: [primer] });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(written.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.primer-phosphorylation-omitted",
    );
  });

  it("keeps a 5'-anchored primer whose stored span is its 5' prefix", () => {
    const parsed = parse(dnaFile());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    // A 5'-anchored primer anneals by its 5' prefix and overhangs at the 3'
    // end. The .dna record has no anchor field, so the stored prefix span is
    // the only binding evidence; the writer must accept it instead of dropping
    // the primer as unlocatable.
    const annealed = ANNOTATED_RESIDUES.slice(10, 30);
    const sequence = `${annealed}TTTT`;
    const primer: Primer = {
      id: "primer:five-prime",
      name: "five-prime add",
      sequence,
      notes: "",
      color: null,
      phosphorylated5Prime: false,
      dateAdded: null,
      metadata: {
        snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } },
      },
    };
    const written = writeSnapGeneDna({ ...parsed.value, primers: [primer] });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = decodeText(
      readTlvBlocks(written.value).find((block) => block.type === 0x05)?.payload as Uint8Array,
    );
    expect(writtenText).toContain(`sequence="${sequence}"`);
    expect(writtenText).toContain('location="10-29"');
    expect(written.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.dna.primer-not-locatable",
    );

    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.primers).toHaveLength(1);
    expect(reread.value.primers[0]?.sequence).toBe(sequence);
    expect(primerSnapMetadata(reread.value.primers[0] as Primer)["bindingSite"]).toMatchObject({
      location: "10-29",
      boundStrand: "0",
    });
  });

  it("keeps a primer committed under the one-mismatch policy", () => {
    const parsed = parse(dnaFile());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    // The stored span carries one strictly internal unpaired base, the frozen
    // `single-isolated` shape. The frozen science policy admits it, so the
    // format writer must preserve the record rather than treating it as stale.
    const site = ANNOTATED_RESIDUES.slice(10, 30);
    const mismatch = `${site.slice(0, 7)}${site[7] === "A" ? "G" : "A"}${site.slice(8)}`;
    const primer: Primer = {
      id: "primer:mismatch",
      name: "mismatch add",
      sequence: mismatch,
      notes: "",
      color: null,
      phosphorylated5Prime: false,
      dateAdded: null,
      metadata: {
        snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } },
      },
    };
    const written = writeSnapGeneDna({ ...parsed.value, primers: [primer] });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(written.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.dna.primer-not-locatable",
    );
    expect(written.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.dna.primer-binding-recomputed",
    );

    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.primers).toHaveLength(1);
    expect(reread.value.primers[0]?.sequence).toBe(mismatch);
    expect(primerSnapMetadata(reread.value.primers[0] as Primer)["bindingSite"]).toMatchObject({
      location: "10-29",
      boundStrand: "0",
    });
  });

  it("writes a new primer at a unique 0-based binding site and refuses ambiguity", () => {
    const parsed = parse(dnaFile());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const sequence = ANNOTATED_RESIDUES.slice(10, 30);
    const primer = {
      id: "primer:new",
      name: "new primer",
      sequence,
      notes: "",
      color: null,
      phosphorylated5Prime: false,
      dateAdded: null,
      metadata: {},
    };
    const written = writeSnapGeneDna({ ...parsed.value, primers: [primer] });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = decodeText(
      readTlvBlocks(written.value).find((block) => block.type === 0x05)?.payload as Uint8Array,
    );
    expect(writtenText).toContain(`sequence="${sequence}"`);
    expect(writtenText).toContain('location="10-29"');
    expect(writtenText).toContain('boundStrand="0"');
    expect(writtenText).toContain(`annealedBases="${sequence}"`);
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.primers[0]?.sequence).toBe(sequence);

    const ambiguousDocument = {
      ...parsed.value,
      residues: "ACGTACGTACGTACGT",
      primers: [{ ...primer, sequence: "ACGTACGT" }],
    };
    const ambiguous = writeSnapGeneDna(ambiguousDocument);
    expect(ambiguous.ok).toBe(true);
    expect(ambiguous.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.primer-not-locatable",
    );
    expect(ambiguous.diagnostics.some((entry) => entry.message.includes("multiple sites"))).toBe(
      true,
    );
  });

  it("refuses generated minimal binding sites of 11 annealed bases or fewer", () => {
    const parsed = parse(dnaFile());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    for (const length of [7, 10, 11]) {
      const sequence = ANNOTATED_RESIDUES.slice(10, 10 + length);
      const primer: Primer = {
        id: `primer:short-${String(length)}`,
        name: `short ${String(length)}`,
        sequence,
        notes: "",
        color: null,
        phosphorylated5Prime: false,
        dateAdded: null,
        metadata: {},
      };
      const refused = writeSnapGeneDna({ ...parsed.value, primers: [primer] });
      expect(refused.ok).toBe(false);
      if (refused.ok) {
        continue;
      }
      expect("value" in refused).toBe(false);
      expect(refused.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "codec.dna.primer-binding-too-short",
          path: "$.primers[0]",
          severity: "error",
        }),
      );
      const refusal = refused.diagnostics.find(
        (entry) => entry.code === "codec.dna.primer-binding-too-short",
      );
      expect(refusal?.message).toContain(primer.name);
      expect(refusal?.message).toContain(String(length));
      expect(refusal?.message).toMatch(/SnapGene.*eras/u);
    }
  });

  it("refuses generated short binding sites on metadata-free drafts", () => {
    for (const length of [7, 10, 11]) {
      const sequence = ANNOTATED_RESIDUES.slice(10, 10 + length);
      const draft = moleculeDocumentFromDraft({
        documentId: `draft-${String(length)}`,
        name: `draft ${String(length)}`,
        molecule: "dna",
        topology: "linear",
        residues: ANNOTATED_RESIDUES,
        primers: [
          {
            id: `primer:draft-short-${String(length)}`,
            name: `draft short ${String(length)}`,
            sequence,
            notes: "",
            color: null,
            phosphorylated5Prime: false,
            dateAdded: null,
            metadata: {},
          },
        ],
      });
      expect(draft.metadata).toEqual({});
      const refused = writeSnapGeneDna(draft);
      expect(refused.ok).toBe(false);
      if (refused.ok) {
        continue;
      }
      expect("value" in refused).toBe(false);
      expect(refused.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "codec.dna.primer-binding-too-short",
          path: "$.primers[0]",
          severity: "error",
        }),
      );
    }

    const accepted = writeSnapGeneDna(
      moleculeDocumentFromDraft({
        documentId: "draft-boundary-12",
        name: "draft boundary 12",
        molecule: "dna",
        topology: "linear",
        residues: ANNOTATED_RESIDUES,
        primers: [
          {
            id: "primer:draft-boundary-12",
            name: "draft boundary 12",
            sequence: ANNOTATED_RESIDUES.slice(10, 22),
            notes: "",
            color: null,
            phosphorylated5Prime: false,
            dateAdded: null,
            metadata: {},
          },
        ],
      }),
    );
    expect(accepted.ok).toBe(true);
  });

  it("accepts the 12-base generated binding-site boundary", () => {
    const parsed = parse(dnaFile());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const sequence = ANNOTATED_RESIDUES.slice(10, 22);
    const primer: Primer = {
      id: "primer:boundary-12",
      name: "boundary 12",
      sequence,
      notes: "",
      color: null,
      phosphorylated5Prime: false,
      dateAdded: null,
      metadata: {},
    };
    const written = writeSnapGeneDna({ ...parsed.value, primers: [primer] });
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = primerPacket(written.value);
    expect(writtenText).toContain('location="10-21"');
    expect(writtenText).toContain(`annealedBases="${sequence}"`);
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.primers[0]?.sequence).toBe(sequence);
  });

  it("leaves unchanged raw minimal primer XML as verbatim passthrough", () => {
    const sequence = ANNOTATED_RESIDUES.slice(10, 17);
    const xml = [
      `<Primer recentID="1" name="raw minimal" sequence="${sequence}">`,
      `<BindingSite location="10-16" boundStrand="0" annealedBases="${sequence}"/>`,
      `</Primer>`,
    ].join("");
    const parsed = parse(dnaFile("", xml));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const written = writeSnapGeneDna(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(primerPacket(written.value)).toBe(primersXml(xml));
  });

  it("refuses a changed raw minimal primer but leaves other primers and the document intact", () => {
    const rawSequence = ANNOTATED_RESIDUES.slice(10, 17);
    const shortSequence = ANNOTATED_RESIDUES.slice(20, 27);
    const rawXml = [
      `<Primer recentID="1" name="raw preserved" sequence="${rawSequence}">`,
      `<BindingSite location="10-16" boundStrand="0" annealedBases="${rawSequence}"/>`,
      `</Primer>`,
    ].join("");
    const parsed = parse(dnaFile("", rawXml));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const rawPrimer = parsed.value.primers[0] as Primer;
    const shortPrimer: Primer = {
      id: "primer:other-short",
      name: "other short",
      sequence: shortSequence,
      notes: "",
      color: null,
      phosphorylated5Prime: false,
      dateAdded: null,
      metadata: {},
    };
    const before = JSON.stringify(parsed.value);
    const refused = writeSnapGeneDna({
      ...parsed.value,
      primers: [rawPrimer, shortPrimer],
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) {
      return;
    }
    expect("value" in refused).toBe(false);
    expect(refused.diagnostics.map((entry) => entry.path)).toEqual(["$.primers[1]"]);
    expect(refused.diagnostics[0]).toMatchObject({
      code: "codec.dna.primer-binding-too-short",
      path: "$.primers[1]",
      severity: "error",
    });
    expect(JSON.stringify(parsed.value)).toBe(before);

    const edited = writeSnapGeneDna({
      ...parsed.value,
      primers: [{ ...rawPrimer, notes: "changed description" }],
    });
    expect(edited.ok).toBe(false);
    if (edited.ok) {
      return;
    }
    expect(edited.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "codec.dna.primer-binding-too-short",
        path: "$.primers[0]",
      }),
    );
  });

  it("derives a missing primer sequence from 0-based inclusive binding sites", () => {
    const forward = ANNOTATED_RESIDUES.slice(10, 30);
    const reverse = reverseComplement(ANNOTATED_RESIDUES.slice(50, 70));
    const xml = [
      `<Primer recentID="1" name="derived fwd"><BindingSite location="10-29" boundStrand="0"/></Primer>`,
      `<Primer recentID="2" name="derived rev"><BindingSite location="50-69" boundStrand="1"/></Primer>`,
    ].join("");
    const result = parse(dnaFile("", xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.primers.map((primer) => primer.sequence)).toEqual([forward, reverse]);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.primer-sequence-derived",
    );
  });
});

describe("SnapGene feature metadata regressions", () => {
  it("aligns per-segment metadata with reverse-strand joins", () => {
    const xml = [
      `<Feature recentID="1" name="rev join" type="CDS" directionality="2">`,
      `<Segment name="left" range="41-50" color="#111111" type="standard"/>`,
      `<Segment name="right" range="61-70" color="#222222" type="standard"/>`,
      `</Feature>`,
    ].join("");
    const result = parse(dnaFile(xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const feature = result.value.features[0] as Feature;
    expect(feature.color).toBe("#222222");
    expect(featureSnapMetadata(feature)["segments"]).toEqual([
      {
        color: "#222222",
        type: "standard",
        attributes: { name: "right" },
      },
      {
        color: "#111111",
        type: "standard",
        attributes: { name: "left" },
      },
    ]);
    const written = writeSnapGeneDna(result.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = decodeText(
      readTlvBlocks(written.value).find((block) => block.type === 0x0a)?.payload as Uint8Array,
    );
    expect(writtenText).toContain(
      '<Segment range="41-50" color="#111111" type="standard" name="left"/>',
    );
    expect(writtenText).toContain(
      '<Segment range="61-70" color="#222222" type="standard" name="right"/>',
    );
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(shape(reread.value)).toEqual(shape(result.value));
  });

  it("preserves both segment orders of reverse-strand origin wraps", () => {
    // The .dna segment list is the reverse of the feature's biological order,
    // for an origin wrap too. Both wrap arm orders are valid core shapes, so
    // each file order reads back as a circular wrap with the biological order.
    const orders = [
      { segments: ["231-240", "1-5"], kind: "circular-wrap" },
      { segments: ["1-5", "231-240"], kind: "circular-wrap" },
    ] as const;
    for (const order of orders) {
      const xml = [
        `<Feature recentID="1" name="wrap rev" type="misc_feature" directionality="2">`,
        ...order.segments.map(
          (range) => `<Segment range="${range}" color="#99aabb" type="standard"/>`,
        ),
        `</Feature>`,
      ].join("");
      const result = parse(dnaFile(xml, "", 0x03));
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      const wrap = result.value.features[0];
      expect(wrap?.location.kind).toBe(order.kind);
      const written = writeSnapGeneDna(result.value);
      expect(written.ok).toBe(true);
      if (!written.ok) {
        return;
      }
      const writtenText = decodeText(
        readTlvBlocks(written.value).find((block) => block.type === 0x0a)?.payload as Uint8Array,
      );
      expect(writtenText.indexOf(`range="${order.segments[0]}"`)).toBeLessThan(
        writtenText.indexOf(`range="${order.segments[1]}"`),
      );
      const reread = parse(written.value);
      expect(reread.ok).toBe(true);
      if (!reread.ok) {
        return;
      }
      expect(shape(reread.value)).toEqual(shape(result.value));
    }
  });

  it("preserves absent, non-directional and bi-directional directionality", () => {
    const xml = [
      `<Feature recentID="1" name="absent" type="misc_feature">`,
      `<Segment range="1-4" color="#ff0000" type="standard"/></Feature>`,
      `<Feature recentID="2" name="none" type="misc_feature" directionality="0">`,
      `<Segment range="5-8" color="#ff0000" type="standard"/></Feature>`,
      `<Feature recentID="3" name="both" type="misc_feature" directionality="3">`,
      `<Segment range="9-12" color="#ff0000" type="standard"/></Feature>`,
    ].join("");
    const result = parse(dnaFile(xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(
      result.value.features.map((feature) => featureSnapMetadata(feature)["directionality"]),
    ).toEqual([null, "0", "3"]);
    const written = writeSnapGeneDna(result.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = decodeText(
      readTlvBlocks(written.value).find((block) => block.type === 0x0a)?.payload as Uint8Array,
    );
    expect(writtenText).toContain('<Feature recentID="1" name="absent" type="misc_feature">');
    expect(writtenText).toContain('directionality="0"');
    expect(writtenText).toContain('directionality="3"');
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(shape(reread.value)).toEqual(shape(result.value));
  });

  it("preserves qualifier value encodings such as predef and int", () => {
    const xml = [
      `<Feature recentID="1" name="qualifiers" type="CDS" directionality="1">`,
      `<Segment range="1-10" color="#ff0000" type="standard"/>`,
      `<Q name="db_xref"><V text="254" predef="GI"/><V text="7" predef="GeneID"/></Q>`,
      `<Q name="codon_start"><V int="1"/></Q>`,
      `</Feature>`,
    ].join("");
    const result = parse(dnaFile(xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const written = writeSnapGeneDna(result.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = decodeText(
      readTlvBlocks(written.value).find((block) => block.type === 0x0a)?.payload as Uint8Array,
    );
    expect(writtenText).toContain('predef="GI"');
    expect(writtenText).toContain('predef="GeneID"');
    expect(writtenText).toContain('int="1"');
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(shape(reread.value)).toEqual(shape(result.value));
  });

  it("keeps index-derived feature IDs stable across a write", () => {
    const xml = [
      `<Feature name="no recent id" type="misc_feature" directionality="1">`,
      `<Segment range="1-10" color="#ff0000" type="standard"/>`,
      `</Feature>`,
    ].join("");
    const result = parse(dnaFile(xml));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.features[0]?.id).toBe("snapgene:feature:index:1");
    const written = writeSnapGeneDna(result.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const writtenText = decodeText(
      readTlvBlocks(written.value).find((block) => block.type === 0x0a)?.payload as Uint8Array,
    );
    expect(writtenText).not.toContain("recentID=");
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.features[0]?.id).toBe("snapgene:feature:index:1");
    expect(shape(reread.value)).toEqual(shape(result.value));
  });
});
