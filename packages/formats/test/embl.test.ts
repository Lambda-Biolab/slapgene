import { describe, expect, it } from "vitest";

import type { MoleculeDocument, SaveRequest } from "@slapgene/core";

import {
  createDocumentRepository,
  FORMAT_IDS,
  FORMAT_LIMITS,
  parseEmbl,
  parseEmblDocuments,
  writeEmbl,
  writeEmblDocuments,
} from "../src/index.js";
import { MemoryStore, NOW } from "./helpers/project.js";
import { loadFixture, sha256 } from "./helpers/sequence-fixtures.js";

const OPTIONS = { documentId: "embl-doc", revision: 0 } as const;

function saveRequest(document: MoleculeDocument): SaveRequest {
  return {
    schemaVersion: 1,
    baseRevision: document.revision,
    document,
    history: null,
  };
}

function meta(document: MoleculeDocument): Record<string, unknown> {
  return document.metadata["embl"] as Record<string, unknown>;
}

async function parsedFixture(): Promise<MoleculeDocument> {
  const fixture = await loadFixture("joined_features.embl");
  const parsed = parseEmbl(fixture.text, OPTIONS);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) {
    throw new Error("fixture did not parse");
  }
  return parsed.value;
}

describe("EMBL provenance and header parsing", () => {
  it("records the fixture hash and length that the bytes still match", async () => {
    const fixture = await loadFixture("joined_features.embl");
    expect(sha256(fixture.bytes)).toBe(fixture.provenance.sha256);
    expect(fixture.bytes.length).toBe(fixture.provenance.byteLength);
    expect(fixture.provenance.topology).toBe("circular");
    expect(fixture.provenance.authored).toBe(true);
  });

  it("parses ID/AC/SV/DE/OS, unknown header lines and the circular topology", async () => {
    const document = await parsedFixture();
    expect(document.documentId).toBe("embl-doc");
    expect(document.name).toBe("EMBLTEST");
    expect(document.molecule).toBe("dna");
    expect(document.topology).toBe("circular");
    expect(document.strandedness).toBe("double");
    expect(document.residues).toHaveLength(240);
    expect(meta(document)).toEqual({
      id: "EMBLTEST",
      accession: "X00001",
      version: "X00001.2",
      definition: "R6c-1 EMBL join and qualifier fixture",
      organism: "synthetic construct",
      division: "SYN",
      extraLines: ["KW   join; complement.", "CC   Authored for the OpenGene formats tests."],
    });
  });

  it("recognizes mRNA as RNA instead of silently reading it as DNA", () => {
    const rnaText = [
      "ID   MRNATEST; SV 1; linear; mRNA; STD; PLN; 8 BP.",
      "SQ   Sequence 8 BP;",
      "    1 acguacgu 8",
      "//",
      "",
    ].join("\n");
    const rna = parseEmbl(rnaText, OPTIONS);
    expect(rna.ok).toBe(true);
    if (rna.ok) {
      expect(rna.value.molecule).toBe("rna");
    }
    const dnaEncoded = parseEmbl(rnaText.replace("acguacgu", "acgtacgt"), OPTIONS);
    expect(dnaEncoded.ok).toBe(false);
    if (!dnaEncoded.ok) {
      expect(dnaEncoded.diagnostics.map((entry) => entry.code)).toContain(
        "codec.embl.invalid-residues",
      );
    }
  });
});

describe("EMBL feature locations and qualifier order", () => {
  it("converts joins, complements and both wrap orientations to half-open spans", async () => {
    const document = await parsedFixture();
    expect(document.features).toHaveLength(6);
    expect(
      document.features.map((feature) => ({
        id: feature.id,
        type: feature.type,
        name: feature.name,
        strand: feature.strand,
        location: feature.location,
        qualifiers: feature.qualifiers.map((qualifier) => [qualifier.key, qualifier.value]),
      })),
    ).toEqual([
      {
        id: "embl:feature:1",
        type: "source",
        name: "source",
        strand: "forward",
        location: { kind: "single", segments: [{ start: 0, end: 240 }] },
        qualifiers: [
          ["organism", "synthetic construct"],
          ["mol_type", "genomic DNA"],
        ],
      },
      {
        id: "embl:feature:2",
        type: "CDS",
        name: "alpha",
        strand: "forward",
        location: {
          kind: "joined",
          segments: [
            { start: 0, end: 30 },
            { start: 60, end: 90 },
          ],
        },
        qualifiers: [
          ["note", "alpha"],
          ["gene", "g1"],
          ["note", "beta"],
        ],
      },
      {
        id: "embl:feature:3",
        type: "CDS",
        name: "reverse join",
        strand: "reverse",
        location: {
          kind: "joined",
          segments: [
            { start: 90, end: 120 },
            { start: 30, end: 60 },
          ],
        },
        qualifiers: [
          ["label", "reverse join"],
          ["product", "p1"],
        ],
      },
      {
        id: "embl:feature:4",
        type: "misc_feature",
        name: "reverse single",
        strand: "reverse",
        location: { kind: "single", segments: [{ start: 149, end: 170 }] },
        qualifiers: [["note", "reverse single"]],
      },
      {
        id: "embl:feature:5",
        type: "misc_feature",
        name: "wrap forward",
        strand: "forward",
        location: {
          kind: "circular-wrap",
          segments: [
            { start: 229, end: 240 },
            { start: 0, end: 10 },
          ],
        },
        qualifiers: [["note", "wrap forward"]],
      },
      {
        id: "embl:feature:6",
        type: "misc_feature",
        name: "wrap reverse",
        strand: "reverse",
        // Biopython's parts for `complement(join(231..240,1..5))` are
        // [(0, 5), (230, 240)]: the reverse-strand part list is written in the
        // opposite order, and the core keeps biological order. Both wrap arm
        // orders are valid, so the origin arm first is still a circular wrap.
        location: {
          kind: "circular-wrap",
          segments: [
            { start: 0, end: 5 },
            { start: 230, end: 240 },
          ],
        },
        qualifiers: [["note", "wrap reverse"]],
      },
    ]);
  });
});

describe("EMBL reverse-strand origin wrap part order", () => {
  // INSDC reads `complement(join(a,b))` as the complement of the parts joined
  // in the listed order, so the two orders of an origin-spanning reverse
  // feature are two different molecules. Biopython keeps a reverse feature's
  // parts in biological 5'->3' order, the reverse of the file list; these
  // expectations are Biopython's parts for each order.
  async function fixtureWithLowFirst(): Promise<string> {
    const fixture = await loadFixture("joined_features.embl");
    return fixture.text.replace(
      "complement(join(231..240,1..5))",
      "complement(join(1..5,231..240))",
    );
  }

  it("keeps biological order when the file lists the low part first", async () => {
    const parsed = parseEmbl(await fixtureWithLowFirst(), OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const wrap = parsed.value.features[5];
    expect(wrap?.strand).toBe("reverse");
    // Biopython's parts for `complement(join(1..5,231..240))` are
    // [(230, 240), (0, 5)], the canonical wrap shape.
    expect(wrap?.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 230, end: 240 },
        { start: 0, end: 5 },
      ],
    });
  });

  it("reverses the stored order when writing, for both part orders", async () => {
    const high = await parsedFixture();
    const highText = writeEmbl(high);
    expect(highText.ok).toBe(true);
    if (!highText.ok) {
      return;
    }
    // The high-first source stays high-first; a writer that wrote the stored
    // biological order instead would emit `complement(join(1..5,231..240))`.
    expect(highText.value).toContain("complement(join(231..240,1..5))");

    const low = parseEmbl(await fixtureWithLowFirst(), OPTIONS);
    expect(low.ok).toBe(true);
    if (!low.ok) {
      return;
    }
    const lowText = writeEmbl(low.value);
    expect(lowText.ok).toBe(true);
    if (!lowText.ok) {
      return;
    }
    expect(lowText.value).toContain("complement(join(1..5,231..240))");
  });
});

describe("EMBL semantic round-trip", () => {
  it("write -> read is semantically equal, including repeated qualifier order", async () => {
    const document = await parsedFixture();
    const written = writeEmbl(document);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const reread = parseEmbl(written.value, OPTIONS);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value).toEqual(document);
    expect(
      reread.value.features[1]?.qualifiers.map((qualifier) => [qualifier.key, qualifier.value]),
    ).toEqual([
      ["note", "alpha"],
      ["gene", "g1"],
      ["note", "beta"],
    ]);
  });

  it("writes the same bytes on repeated calls", async () => {
    const document = await parsedFixture();
    const first = writeEmbl(document);
    const second = writeEmbl(document);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.value).toBe(second.value);
    }
  });

  it("writes the ID line with the numeric sequence version", async () => {
    const document = await parsedFixture();
    const written = writeEmbl(document);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(written.value.split("\n")[0]).toBe(
      "ID   EMBLTEST; SV 2; circular; DNA; STD; SYN; 240 BP.",
    );
    expect(written.value).toContain("SV   X00001.2\n");
  });

  it("writes a document with no stored EMBL metadata without a standalone SV line", () => {
    const document: MoleculeDocument = {
      schemaVersion: 1,
      documentId: "plain",
      revision: 0,
      name: "plain record",
      molecule: "dna",
      topology: "linear",
      strandedness: "double",
      residues: "ACGTACGT",
      features: [],
      primers: [],
      translations: [],
      editMarkers: [],
      methylation: { dam: false, dcm: false, ecoki: false },
      metadata: {},
      provenance: [],
    };
    const written = writeEmbl(document);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(written.value.split("\n")[0]).toBe(
      "ID   plain_record; SV 1; linear; DNA; STD; UNC; 8 BP.",
    );
    expect(written.value.split("\n").filter((line) => line.startsWith("SV"))).toEqual([]);
    const reread = parseEmbl(written.value, OPTIONS);
    expect(reread.ok).toBe(true);
    if (reread.ok) {
      expect(reread.value.residues).toBe("ACGTACGT");
    }
  });

  it("reads wrapped qualifier values without keeping the closing quote", () => {
    const text = [
      "ID   WRAPPED; SV 1; linear; genomic DNA; STD; SYN; 40 BP.",
      "FT   CDS             1..40",
      'FT                   /note="first half',
      'FT                   second half"',
      'FT                   /translation="MK',
      'FT                   VLA"',
      'FT                   /gene="g1"',
      "SQ   Sequence 40 BP;",
      `    1 ${"a".repeat(40)} 40`,
      "//",
      "",
    ].join("\n");
    const result = parseEmbl(text, OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.features[0]?.qualifiers).toEqual([
      { key: "note", value: "first halfsecond half" },
      { key: "translation", value: "MKVLA" },
      { key: "gene", value: "g1" },
    ]);
  });

  it("treats order(...) as a joined location with a warning", () => {
    const text = [
      "ID   ORDER; SV 1; linear; DNA; STD; SYN; 40 BP.",
      "FT   misc_feature    order(1..10,20..30)",
      "SQ   Sequence 40 BP;",
      `    1 ${"a".repeat(40)} 40`,
      "//",
      "",
    ].join("\n");
    const result = parseEmbl(text, OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.features[0]?.location.kind).toBe("joined");
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.embl.order-location");
  });

  it("diagnoses a partial-position marker while using its numeric span", () => {
    const text = [
      "ID   PARTIAL; SV 1; linear; DNA; STD; SYN; 40 BP.",
      "FT   misc_feature    <1..>10",
      "SQ   Sequence 40 BP;",
      `    1 ${"a".repeat(40)} 40`,
      "//",
      "",
    ].join("\n");
    const result = parseEmbl(text, OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 0, end: 10 }],
    });
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.embl.location-partial");
  });

  it("reports feature colors and foreign metadata it cannot represent", async () => {
    const document = await parsedFixture();
    const withDetail: MoleculeDocument = {
      ...document,
      metadata: { ...document.metadata, genbank: { accession: "X1" } },
      features: document.features.map((feature, index) =>
        index === 0
          ? {
              ...feature,
              color: "#112233",
              metadata: { source: "imported" },
            }
          : feature,
      ),
    };
    const written = writeEmbl(withDetail);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(written.diagnostics.map((entry) => entry.code)).toEqual(
      expect.arrayContaining([
        "codec.embl.feature-color-omitted",
        "codec.embl.feature-metadata-omitted",
        "codec.embl.metadata-omitted",
      ]),
    );
  });
});

describe("EMBL multi-record files", () => {
  it("maps both records to documents with distinct IDs", async () => {
    const fixture = await loadFixture("multi_record.embl");
    expect(sha256(fixture.bytes)).toBe(fixture.provenance.sha256);
    const result = parseEmblDocuments(fixture.text, OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value).toHaveLength(2);
    expect(result.value.map((document) => document.documentId)).toEqual([
      "embl-doc:1",
      "embl-doc:2",
    ]);
    expect(result.value.map((document) => document.name)).toEqual(["EMBLTEST", "EMBLTEST2"]);
    expect(result.value.map((document) => document.topology)).toEqual(["circular", "linear"]);
    expect(result.value[1]?.residues).toHaveLength(40);
    expect(result.value[1]?.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 0, end: 10 }],
    });
    expect(result.value[1]?.features[0]?.strand).toBe("reverse");
  });

  it("round-trips all records semantically and deterministically", async () => {
    const fixture = await loadFixture("multi_record.embl");
    const parsed = parseEmblDocuments(fixture.text, OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const first = writeEmblDocuments(parsed.value);
    const second = writeEmblDocuments(parsed.value);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) {
      return;
    }
    expect(first.value).toBe(second.value);
    const reread = parseEmblDocuments(first.value, OPTIONS);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value).toEqual(parsed.value);
  });

  it("rejects a multi-record file through the single-document entry point", async () => {
    const fixture = await loadFixture("multi_record.embl");
    const result = parseEmbl(fixture.text, OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.embl.multiple-records");
  });
});

describe("EMBL malformed input", () => {
  it("rejects a record with no terminator", async () => {
    const fixture = await loadFixture("joined_features.embl");
    const result = parseEmbl(fixture.text.replace(/\/\/\s*$/u, ""), OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.embl.missing-terminator",
    );
  });

  it("rejects concatenated records instead of reading the first one", async () => {
    const fixture = await loadFixture("joined_features.embl");
    const result = parseEmbl(`${fixture.text}${fixture.text}`, OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.embl.multiple-records");
  });

  it("rejects a stated length that disagrees with the sequence", async () => {
    const fixture = await loadFixture("joined_features.embl");
    const result = parseEmbl(
      fixture.text.replace("SQ   Sequence 240 BP;", "SQ   Sequence 239 BP;"),
      OPTIONS,
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.embl.length-mismatch");
  });

  it("rejects a location outside the molecule", async () => {
    const fixture = await loadFixture("joined_features.embl");
    const result = parseEmbl(
      fixture.text.replace("join(1..30,61..90)", "join(1..30,61..300)"),
      OPTIONS,
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.embl.location-out-of-bounds",
    );
  });

  it("rejects residues outside the DNA alphabet", () => {
    const text = [
      "ID   BAD; SV 1; linear; DNA; STD; SYN; 4 BP.",
      "SQ   Sequence 4 BP;",
      "    1 acgz 4",
      "//",
      "",
    ].join("\n");
    const result = parseEmbl(text, OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.embl.invalid-residues");
  });

  it("rejects a NUL control byte instead of treating it as a separator", () => {
    const text = [
      "ID   NUL; SV 1; linear; DNA; STD; SYN; 8 BP.",
      "SQ   Sequence 8 BP;",
      "    1 atgc\u0000atgc 8",
      "//",
      "",
    ].join("\n");
    const result = parseEmbl(text, OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.embl.invalid-residues");
  });

  it("accepts CRLF, tabs, lowercase and trailing spaces in a valid record", () => {
    const text = [
      "ID   VALID; SV 1; linear; DNA; STD; SYN; 8 BP.",
      "DE   valid\twhitespace",
      "XX",
      "SQ   Sequence 8 BP;",
      "     atgc atgc                                                              8  ",
      "//  ",
      "",
    ].join("\r\n");
    const result = parseEmbl(text, OPTIONS);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.residues).toBe("ATGCATGC");
    }
  });

  it("rejects a sequence above the residue limit", () => {
    const length = FORMAT_LIMITS.maxResidues + 1;
    const text = [
      `ID   HUGE; SV 1; linear; DNA; STD; SYN; ${String(length)} BP.`,
      `SQ   Sequence ${String(length)} BP;`,
      `    1 ${"a".repeat(length)} ${String(length)}`,
      "//",
      "",
    ].join("\n");
    const result = parseEmbl(text, OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.embl.residues-too-long");
  });

  it("reports an absent SQ section", () => {
    const text = ["ID   NOSEQ; SV 1; linear; DNA; STD; SYN; 0 BP.", "//", ""].join("\n");
    const result = parseEmbl(text, OPTIONS);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics.map((entry) => entry.code)).toContain(
        "codec.embl.missing-sequence",
      );
    }
  });
});

describe("EMBL repository", () => {
  it("saves and reloads a feature-rich record through the byte store", async () => {
    const document = await parsedFixture();
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.embl,
      store,
      now: () => NOW,
      documentId: "embl-doc",
    });
    expect((await repository.save(saveRequest(document))).status).toBe("saved");
    const loaded = await repository.load("embl-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") {
      return;
    }
    expect(loaded.document).toEqual(document);
  });

  it("fails a concatenated-record load with the named diagnostic", async () => {
    const fixture = await loadFixture("joined_features.embl");
    const store = new MemoryStore();
    store.bytes = new TextEncoder().encode(`${fixture.text}${fixture.text}`);
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.embl,
      store,
      now: () => NOW,
      documentId: "embl-doc",
    });
    const loaded = await repository.load("embl-doc");
    expect(loaded.status).toBe("failed");
    if (loaded.status === "failed") {
      expect(loaded.diagnostics.map((entry) => entry.code)).toContain(
        "codec.embl.multiple-records",
      );
    }
  });
});
