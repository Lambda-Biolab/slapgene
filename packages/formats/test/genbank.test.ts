import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import type { MoleculeDocument } from "@slapgene/core";

import { parseGenbank, parseGenbankDocuments, writeGenbank } from "../src/index.js";
import { ANNOTATED_RESIDUES } from "./helpers/fixtures.js";

const stockFixture = new URL("../../../tests/ove/fixtures/annotated_linear.gb", import.meta.url);
const preservationFixture = new URL("../test/fixtures/annotated_preservation.gb", import.meta.url);

function parse(text: string, name = "annotated") {
  return parseGenbank(text, { documentId: "doc-gb", revision: 0, name });
}

/** Element at `index`, with a clear failure when the collection is short. */
function atOrThrow<T>(items: readonly T[], index: number, message: string): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(message);
  }
  return item;
}

function originLines(sequence = ANNOTATED_RESIDUES): string[] {
  const lines: string[] = [];
  const lower = sequence.toLowerCase();
  for (let offset = 0; offset < lower.length; offset += 60) {
    const chunk = lower.slice(offset, offset + 60);
    lines.push(`${String(offset + 1).padStart(9)} ${chunk.match(/.{1,10}/gu)?.join(" ") ?? ""}`);
  }
  return lines;
}

function genbankText(options: {
  readonly name?: string;
  readonly topology?: "linear" | "circular";
  readonly molecule?: string;
  readonly features?: string;
  readonly sequence?: string;
  readonly accession?: string;
}): string {
  const name = options.name ?? "synthetic";
  const topology = options.topology ?? "linear";
  const molecule = options.molecule ?? "DNA";
  const features = options.features ?? "";
  const sequence = options.sequence ?? "ATGC";
  const accession =
    options.accession === undefined
      ? []
      : [`ACCESSION   ${options.accession}`, `VERSION     ${options.accession}`];
  return [
    `LOCUS       ${name}    ${String(sequence.length)} ${molecule === "aa" ? "aa" : `bp    ${molecule}`}     ${topology}   SYN 01-JAN-1980`,
    `DEFINITION  ${name}.`,
    ...accession,
    "FEATURES             Location/Qualifiers",
    features,
    "ORIGIN",
    ...originLines(sequence),
    "//",
    "",
  ].join("\r\n");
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
    methylation: document.methylation,
    metadata: document.metadata,
  };
}

describe("GenBank reader", () => {
  it("parses the real annotated linear fixture with 0-based inclusive conversion", async () => {
    const result = parse(await readFile(stockFixture, "utf8"), "annotated_linear");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const doc = result.value;
    expect(doc.molecule).toBe("dna");
    expect(doc.topology).toBe("linear");
    expect(doc.strandedness).toBe("double");
    expect(doc.residues).toBe(ANNOTATED_RESIDUES);
    expect(
      doc.features.map((feature) => ({
        id: feature.id,
        name: feature.name,
        type: feature.type,
        strand: feature.strand,
        location: feature.location,
        qualifiers: feature.qualifiers,
      })),
    ).toEqual([
      {
        id: "genbank:feature:1",
        name: "test CDS",
        type: "CDS",
        strand: "forward",
        location: { kind: "single", segments: [{ start: 0, end: 90 }] },
        qualifiers: [{ key: "label", value: "test CDS" }],
      },
      {
        id: "genbank:feature:2",
        name: "rev promoter",
        type: "promoter",
        strand: "reverse",
        location: { kind: "single", segments: [{ start: 120, end: 180 }] },
        qualifiers: [{ key: "label", value: "rev promoter" }],
      },
      {
        id: "genbank:feature:3",
        name: "misc marker",
        type: "misc_feature",
        strand: "forward",
        location: { kind: "single", segments: [{ start: 200, end: 240 }] },
        qualifiers: [{ key: "label", value: "misc marker" }],
      },
    ]);
    expect(result.diagnostics.map((entry) => entry.code)).toEqual([
      "codec.genbank.normalized-case",
    ]);
  });

  it("recovers ordered repeated qualifiers, reverse joins, wraps and colors", async () => {
    const result = parse(await readFile(preservationFixture, "utf8"), "annotated_preservation");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const features = result.value.features;
    const reverseJoin = atOrThrow(features, 0, "expected the reverse join");
    const wrapForward = atOrThrow(features, 1, "expected the forward wrap");
    const wrapReverse = atOrThrow(features, 2, "expected the reverse wrap");
    const colored = atOrThrow(features, 3, "expected the colored feature");
    expect(reverseJoin.location).toEqual({
      kind: "joined",
      segments: [
        { start: 60, end: 70 },
        { start: 40, end: 50 },
      ],
    });
    expect(reverseJoin.strand).toBe("reverse");
    expect(reverseJoin.color).toBe("#445566");
    expect(reverseJoin.qualifiers).toEqual([
      { key: "label", value: "rev join" },
      { key: "gene", value: "g1" },
      { key: "note", value: "alpha" },
      { key: "note", value: "beta" },
      { key: "color", value: "#445566" },
    ]);
    expect(wrapForward.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 200, end: 240 },
        { start: 0, end: 10 },
      ],
    });
    expect(wrapReverse.strand).toBe("reverse");
    expect(wrapReverse.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 230, end: 240 },
        { start: 0, end: 5 },
      ],
    });
    expect(colored.qualifiers).toEqual([
      { key: "label", value: "color feature" },
      { key: "note", value: "one" },
      { key: "note", value: "two" },
      { key: "color", value: "#112233" },
    ]);
    expect(colored.color).toBe("#112233");
    expect(result.value.topology).toBe("circular");
    expect(result.diagnostics.map((entry) => entry.code)).toEqual([
      "codec.genbank.normalized-case",
    ]);
  });
});

describe("GenBank writer", () => {
  it("round-trips the stock fixture semantically", async () => {
    const first = parse(await readFile(stockFixture, "utf8"), "annotated_linear");
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    const written = writeGenbank(first.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const second = parse(written.value, "annotated_linear");
    expect(second.ok).toBe(true);
    if (!second.ok) {
      return;
    }
    expect(shape(second.value)).toEqual(shape(first.value));
    expect(second.diagnostics).toEqual([]);
  });

  it("round-trips joined, wrapped and repeated-qualifier features", async () => {
    const first = parse(await readFile(preservationFixture, "utf8"), "annotated_preservation");
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    const written = writeGenbank(first.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(written.value).toContain("complement(join(41..50,61..70))");
    expect(written.value).toContain("join(201..240,1..10)");
    expect(written.value).toContain("complement(join(1..5,231..240))");
    const second = parse(written.value, "annotated_preservation");
    expect(second.ok).toBe(true);
    if (!second.ok) {
      return;
    }
    expect(shape(second.value)).toEqual(shape(first.value));
    expect(second.diagnostics).toEqual([]);
  });

  it("is deterministic within one process", async () => {
    const parsed = parse(await readFile(preservationFixture, "utf8"), "annotated_preservation");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const left = writeGenbank(parsed.value);
    const right = writeGenbank(parsed.value);
    expect(left.ok).toBe(true);
    expect(right.ok).toBe(true);
    if (!left.ok || !right.ok) {
      return;
    }
    expect(left.value).toBe(right.value);
  });

  it("pads ACCESSION and VERSION to the 12-column keyword field", () => {
    // A flat-file keyword owns columns 1-12, so the value starts at column 13.
    // The pinned writer emits two spaces instead; readers that parse by column,
    // Biopython among them, then drop the accession.
    const parsed = parse(
      genbankText({ name: "accessioned", sequence: "ATGC", accession: "AAA111.1" }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const written = writeGenbank(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const lines = written.value.split(/\r\n|\n/u);
    expect(lines).toContain("ACCESSION   AAA111.1");
    expect(lines).toContain("VERSION     AAA111.1");
  });

  it("diagnoses the additive /label when the source had no label", () => {
    const source = genbankText({
      sequence: ANNOTATED_RESIDUES,
      features: [
        "     CDS             1..10",
        '                     /gene="g1"',
        '                     /note="kept"',
      ].join("\r\n"),
    });
    const parsed = parse(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.value.features[0]?.qualifiers).toEqual([
      { key: "gene", value: "g1" },
      { key: "note", value: "kept" },
    ]);
    const written = writeGenbank(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(written.diagnostics.map((entry) => entry.code)).toContain("codec.genbank.label-added");
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.features[0]?.qualifiers).toEqual([
      { key: "label", value: "g1" },
      { key: "gene", value: "g1" },
      { key: "note", value: "kept" },
    ]);
  });
});

describe("GenBank diagnostics", () => {
  it("rejects an empty file", () => {
    const result = parse("");
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("codec.genbank.empty-file");
  });

  it("rejects text that is not a GenBank record", () => {
    const result = parse("hello world");
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("codec.genbank.parse-failed");
  });

  it("rejects an out-of-range feature location", () => {
    const result = parse(
      genbankText({
        features: ["     CDS             1..500", '                     /label="bad"'].join("\r\n"),
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.genbank.location-out-of-bounds",
    );
  });

  it("rejects RNA records", () => {
    const result = parse(genbankText({ molecule: "RNA" }));
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("codec.genbank.molecule-unsupported");
  });

  it("rejects protein records", () => {
    const result = parse(genbankText({ molecule: "aa" }));
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("codec.genbank.molecule-unsupported");
  });

  it("rejects multi-record files", () => {
    const record = genbankText({ name: "r1", sequence: ANNOTATED_RESIDUES });
    const result = parse(record + record, "multi");
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe("codec.genbank.multiple-records");
  });

  it("rejects a record with no ORIGIN sequence", () => {
    const result = parse("LOCUS       broken\n");
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.genbank.sequence-missing",
    );
  });

  it("rejects a LOCUS length that disagrees with the sequence", () => {
    const result = parse(
      [
        "LOCUS       lie 1000 bp    DNA     linear   SYN 01-JAN-1980",
        "DEFINITION  length lie.",
        "ORIGIN",
        "        1 atgc",
        "//",
        "",
      ].join("\n"),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.genbank.length-mismatch",
    );
  });

  it("rejects a NUL byte instead of silently shortening the sequence", () => {
    const source = genbankText({ sequence: "ATGCATGC" }).replace("atgcatgc", "atgc\u0000atgc");
    const result = parse(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.genbank.invalid-residues",
    );
  });

  it("accepts CRLF, tabs and trailing spaces around a matching LOCUS length", () => {
    const source = [
      "LOCUS       valid 8 bp    DNA     linear   SYN 01-JAN-1980",
      "DEFINITION  valid whitespace.",
      "FEATURES             Location/Qualifiers",
      "ORIGIN      ",
      "\t1\tatgc\t",
      "        5 atgc       8  ",
      "//",
      "",
    ].join("\r\n");
    const result = parse(source);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.residues).toBe("ATGCATGC");
    }
  });

  it("warns about partial or order location markers", () => {
    const result = parse(
      genbankText({
        sequence: ANNOTATED_RESIDUES,
        features: ["     CDS             <1..10", '                     /label="partial"'].join(
          "\r\n",
        ),
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.genbank.location-syntax-unsupported",
    );
  });
});

describe("GenBank multi-record files", () => {
  function documents(text: string, documentId = "multi") {
    return parseGenbankDocuments(text, { documentId, revision: 3 });
  }

  function accession(document: MoleculeDocument): unknown {
    return (document.metadata["genbank"] as Record<string, unknown> | undefined)?.["accession"];
  }

  it("returns one document per LOCUS record in file order, with a wrapped origin feature", () => {
    const first = genbankText({ name: "record_one", sequence: "ATGCATGC", accession: "AAA111.1" });
    const second = genbankText({
      name: "record_two",
      accession: "BBB222.2",
      topology: "circular",
      sequence: ANNOTATED_RESIDUES,
      features: [
        "     misc_feature    join(231..240,1..10)",
        '                     /label="wrap"',
      ].join("\r\n"),
    });
    const result = documents(first + second);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(
      result.value.map((document) => ({
        documentId: document.documentId,
        revision: document.revision,
        name: document.name,
        accession: accession(document),
        length: document.residues.length,
        topology: document.topology,
        featureCount: document.features.length,
      })),
    ).toEqual([
      {
        documentId: "multi:1",
        revision: 3,
        name: "record_one",
        accession: "AAA111.1",
        length: 8,
        topology: "linear",
        featureCount: 0,
      },
      {
        documentId: "multi:2",
        revision: 3,
        name: "record_two",
        accession: "BBB222.2",
        length: ANNOTATED_RESIDUES.length,
        topology: "circular",
        featureCount: 1,
      },
    ]);
    const wrap = result.value[1]?.features[0];
    expect(wrap?.name).toBe("wrap");
    expect(wrap?.strand).toBe("forward");
    expect(wrap?.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 230, end: 240 },
        { start: 0, end: 10 },
      ],
    });
    expect(
      result.diagnostics.filter((entry) => entry.code === "codec.genbank.normalized-case"),
    ).toHaveLength(2);
  });

  it("keeps the single-record entry point and the multi-record reader on one implementation", async () => {
    const source = genbankText({ name: "only", sequence: ANNOTATED_RESIDUES });
    const single = parseGenbank(source, { documentId: "solo", revision: 0, name: "solo" });
    const many = parseGenbankDocuments(source, {
      documentId: "solo",
      revision: 0,
      name: "solo",
    });
    expect(single.ok).toBe(true);
    expect(many.ok).toBe(true);
    if (!single.ok || !many.ok) {
      return;
    }
    expect(single.value).toEqual(many.value[0]);
    expect(many.value[0]?.documentId).toBe("solo");

    for (const fixture of [stockFixture, preservationFixture]) {
      const text = await readFile(fixture, "utf8");
      const fixtureSingle = parseGenbank(text, { documentId: "fixture", revision: 0 });
      const fixtureMany = parseGenbankDocuments(text, { documentId: "fixture", revision: 0 });
      expect(fixtureSingle.ok).toBe(true);
      expect(fixtureMany.ok).toBe(true);
      if (!fixtureSingle.ok || !fixtureMany.ok) {
        continue;
      }
      expect(fixtureSingle.value).toEqual(fixtureMany.value[0]);
      expect(fixtureSingle.diagnostics).toEqual(fixtureMany.diagnostics);
    }
  });

  it("splits records whose LOCUS line is indented and checks their declared lengths", () => {
    const indented = (text: string): string => text.replace(/^LOCUS/gmu, "  LOCUS");
    const first = indented(genbankText({ name: "first", sequence: "ATGC", accession: "IND0001" }));
    const second = indented(
      genbankText({ name: "second", sequence: "ATGCAT", accession: "IND0002" }),
    );
    const result = documents(first + second);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.map((document) => document.name)).toEqual(["first", "second"]);
    expect(result.value.map((document) => document.residues)).toEqual(["ATGC", "ATGCAT"]);

    const lie = [
      "  LOCUS       lie 1000 bp    DNA     linear   SYN 01-JAN-1980",
      "DEFINITION  lie.",
      "ORIGIN",
      "        1 atgc",
      "//",
      "",
    ].join("\n");
    const mismatch = documents(lie);
    expect(mismatch.ok).toBe(false);
    if (mismatch.ok) {
      return;
    }
    expect(mismatch.diagnostics.map((entry) => entry.code)).toContain(
      "codec.genbank.length-mismatch",
    );
  });

  it("keeps the single-record path for a record separated by literal escaped newlines", () => {
    const source = genbankText({ name: "escaped", sequence: "ATGCATGC" }).replace(
      /\r\n/gu,
      "\\n\r",
    );
    const result = parseGenbank(source, { documentId: "escaped", revision: 0 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.residues).toBe("ATGCATGC");
      expect(result.value.name).toBe("escaped");
    }
  });

  it("refuses duplicate accessions by name", () => {
    const record = genbankText({ name: "twin", sequence: "ATGC", accession: "SAME001" });
    const result = documents(record + record);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const duplicate = result.diagnostics.find(
      (entry) => entry.code === "codec.genbank.duplicate-accession",
    );
    expect(duplicate?.message).toContain('"SAME001"');
    expect(duplicate?.message).toContain("records 1 and 2");
  });

  it("refuses a record whose LOCUS length contradicts its residues", () => {
    const good = genbankText({ name: "good", sequence: "ATGC", accession: "GOOD001" });
    const lie = [
      "LOCUS       lie 1000 bp    DNA     linear   SYN 01-JAN-1980",
      "ACCESSION   LIE001",
      "ORIGIN",
      "        1 atgc",
      "//",
      "",
    ].join("\n");
    const result = documents(good + lie);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const mismatch = result.diagnostics.find(
      (entry) => entry.code === "codec.genbank.length-mismatch",
    );
    expect(mismatch?.message).toBe("LOCUS declares 1000 bp but the sequence has 4 residues");
  });

  it("refuses a record with no ORIGIN by name", () => {
    const good = genbankText({ name: "good", sequence: "ATGC", accession: "GOOD001" });
    const noOrigin = [
      "LOCUS       broken 4 bp    DNA     linear   SYN 01-JAN-1980",
      "ACCESSION   BROKEN01",
      "//",
      "",
    ].join("\n");
    const result = documents(good + noOrigin);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.genbank.sequence-missing",
    );
  });

  it("refuses an empty file", () => {
    const result = documents("");
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics).toEqual([
      { code: "codec.genbank.empty-file", path: "$", message: "File is empty", severity: "error" },
    ]);
  });

  it("ignores trailing content after the last record", () => {
    const source = genbankText({ name: "last", sequence: "ATGC", accession: "LAST0001" });
    const result = documents(`${source}trailing text\n`);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value).toHaveLength(1);
    expect(result.value[0]?.name).toBe("last");
    const single = parseGenbank(`${source}trailing text\n`, {
      documentId: "last",
      revision: 0,
    });
    expect(single.ok).toBe(true);
    if (single.ok) {
      expect(single.value.residues).toBe("ATGC");
    }
  });

  it("still refuses multi-record input through the single-document entry point", () => {
    const first = genbankText({ name: "r1", sequence: "ATGC", accession: "ONE0001" });
    const second = genbankText({ name: "r2", sequence: "ATGC", accession: "TWO0001" });
    const result = parseGenbank(first + second, { documentId: "multi", revision: 0 });
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics[0]?.code).toBe("codec.genbank.multiple-records");
  });
});

describe("GenBank real-file feature preservation", () => {
  it("keeps primer_bind features from a six-space-indented real file", async () => {
    const realFixture = new URL("../../../tests/ove/fixtures/testing_primers.gb", import.meta.url);
    const parsed = parse(await readFile(realFixture, "utf8"), "testing_primers");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.value.features.map((feature) => feature.type)).toEqual([
      "misc_feature",
      "primer_bind",
      "misc_feature",
      "primer_bind",
    ]);
    expect(parsed.value.features.map((feature) => feature.qualifiers)).toEqual([
      [{ key: "label", value: "feature1" }],
      [{ key: "label", value: "primer1" }],
      [{ key: "label", value: "feature2" }],
      [{ key: "label", value: "primer2" }],
    ]);
    expect(parsed.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.genbank.qualifier-alignment",
    );
    const written = writeGenbank(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const reread = parse(written.value, "testing_primers");
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.features).toEqual(parsed.value.features);
    expect(reread.value.residues).toBe(parsed.value.residues);
  });
});

describe("GenBank feature preservation regressions", () => {
  it("keeps primer_bind and primer annotations as features", () => {
    const source = genbankText({
      sequence: "ATGCATTGAGGACCTAACCATATCTAA",
      features: [
        "     misc_feature    2..4",
        '                     /label="feature1"',
        "     primer_bind     6..10",
        '                     /label="primer1"',
        "     primer          12..16",
        '                     /label="primer2"',
      ].join("\r\n"),
    });
    const parsed = parse(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.value.features.map((feature) => feature.type)).toEqual([
      "misc_feature",
      "primer_bind",
      "primer_bind",
    ]);
    expect(parsed.value.features.map((feature) => feature.name)).toEqual([
      "feature1",
      "primer1",
      "primer2",
    ]);
    const written = writeGenbank(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(shape(reread.value)).toEqual(shape(parsed.value));
  });

  it("fails instead of dropping a feature whose location cannot be represented", () => {
    const result = parse(
      genbankText({
        topology: "circular",
        sequence: ANNOTATED_RESIDUES,
        features: ["     misc_feature    240..239", '                     /label="zero"'].join(
          "\r\n",
        ),
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.genbank.location-out-of-bounds",
    );
  });

  it("recovers qualifiers from six-space-indented feature blocks", () => {
    const source = [
      "LOCUS       indented                27 bp    DNA     linear    25-JUL-2019",
      "      FEATURES             Location/Qualifiers",
      "           misc_feature    2..4",
      '                           /label="feature1"',
      "           primer_bind     6..10",
      '                           /label="primer1"',
      "      ORIGIN",
      "              1 ATGCATTGAG GACCTAACCA TATCTAA",
      "//",
      "",
    ].join("\r\n");
    const parsed = parse(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.value.features.map((feature) => feature.qualifiers)).toEqual([
      [{ key: "label", value: "feature1" }],
      [{ key: "label", value: "primer1" }],
    ]);
    expect(parsed.diagnostics.map((entry) => entry.code)).not.toContain(
      "codec.genbank.qualifier-alignment",
    );
  });

  it("round-trips long qualifier values that the writer wraps mid-word", () => {
    // 51 characters is the pinned writer's first chunk for /note; the space at
    // that boundary lands at the start of the continuation line.
    const longValue = `${"A".repeat(51)} ${"B".repeat(40)}`;
    const source = genbankText({
      sequence: ANNOTATED_RESIDUES,
      features: [
        "     misc_feature    1..10",
        '                     /label="long note"',
        `                     /note="${longValue}"`,
      ].join("\r\n"),
    });
    const parsed = parse(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.value.features[0]?.qualifiers).toEqual([
      { key: "label", value: "long note" },
      { key: "note", value: longValue },
    ]);
    const written = writeGenbank(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(shape(reread.value)).toEqual(shape(parsed.value));
  });

  it("retains and re-emits record comments", () => {
    const source = genbankText({
      sequence: ANNOTATED_RESIDUES,
      features: ["     misc_feature    1..10", '                     /label="commented"'].join(
        "\r\n",
      ),
    }).replace(
      "FEATURES             Location/Qualifiers",
      "COMMENT             keep this comment\r\nFEATURES             Location/Qualifiers",
    );
    const parsed = parse(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.value.metadata["genbank"]).toMatchObject({ comments: ["keep this comment"] });
    const written = writeGenbank(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(written.value).toContain("COMMENT             keep this comment");
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(shape(reread.value)).toEqual(shape(parsed.value));
  });

  it("uses the raw /label value as the feature name", () => {
    const source = genbankText({
      sequence: ANNOTATED_RESIDUES,
      features: ["     misc_feature    1..10", "                     /label=pBAD\\promoter"].join(
        "\r\n",
      ),
    });
    const parsed = parse(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.value.features[0]?.name).toBe("pBAD\\promoter");
    expect(parsed.value.features[0]?.qualifiers).toEqual([
      { key: "label", value: "pBAD\\promoter" },
    ]);
    const written = writeGenbank(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const reread = parse(written.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(shape(reread.value)).toEqual(shape(parsed.value));
  });
});
