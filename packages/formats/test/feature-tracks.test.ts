import { describe, expect, it } from "vitest";

import { parseMoleculeDocument, type Feature, type MoleculeDocument } from "@slapgene/core";

import { parseBed, parseGff3 } from "../src/index.js";

function targetDocument(
  documentId: string,
  name: string,
  length: number,
  options: {
    readonly topology?: "linear" | "circular";
    readonly metadata?: Record<string, unknown>;
  } = {},
): MoleculeDocument {
  const validated = parseMoleculeDocument({
    schemaVersion: 1,
    documentId,
    revision: 0,
    name,
    molecule: "dna",
    topology: options.topology ?? "linear",
    strandedness: "double",
    residues: "A".repeat(length),
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: options.metadata ?? {},
    provenance: [],
  });
  if (!validated.ok) {
    throw new Error(`target did not validate: ${validated.diagnostics[0]?.message ?? "unknown"}`);
  }
  return validated.value;
}

/** The round-trip proof: the imported features satisfy the document contract. */
function composed(target: MoleculeDocument, features: readonly Feature[]): MoleculeDocument {
  const validated = parseMoleculeDocument({
    ...target,
    features: [...target.features, ...features],
  });
  if (!validated.ok) {
    throw new Error(
      `composed document did not validate: ${validated.diagnostics[0]?.message ?? "unknown"}`,
    );
  }
  return validated.value;
}

function spans(features: readonly Feature[]): unknown {
  return features.map((feature) => ({
    name: feature.name,
    type: feature.type,
    strand: feature.strand,
    location: feature.location,
  }));
}

/** First element, with a clear failure when the collection is unexpectedly empty. */
function firstOrThrow<T>(items: readonly T[], message: string): T {
  const item = items[0];
  if (item === undefined) {
    throw new Error(message);
  }
  return item;
}

describe("GFF3 track reader", () => {
  const annotated = [
    "##gff-version 3",
    "# synthetic annotation, no real sequence content",
    "chr1\tSlapGene\tgene\t100\t200\t.\t+\t.\tID=gene1;Name=alpha;note=a%20b",
    "chr1\tSlapGene\tCDS\t300\t350\t.\t-\t0\tID=cds1;Parent=gene1",
    "##FASTA",
    ">chr1",
    "AAAA",
    "",
  ].join("\n");

  it("maps 1-based inclusive records to half-open segments and ignores ##FASTA", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseGff3(annotated, [chr1]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.diagnostics).toEqual([]);
    expect(result.value).toHaveLength(1);
    const group = firstOrThrow(result.value, "expected one feature track group");
    const firstFeature = firstOrThrow(group.features, "expected the first feature");
    expect(group.documentId).toBe("doc-a");
    expect(group.sequenceId).toBe("chr1");
    expect(group.features.map((feature) => feature.id)).toEqual([
      "gff3:feature:3",
      "gff3:feature:4",
    ]);
    expect(spans(group.features)).toEqual([
      {
        name: "alpha",
        type: "gene",
        strand: "forward",
        location: { kind: "single", segments: [{ start: 99, end: 200 }] },
      },
      {
        name: "cds1",
        type: "CDS",
        strand: "reverse",
        location: { kind: "single", segments: [{ start: 299, end: 350 }] },
      },
    ]);
    expect(firstFeature.qualifiers).toEqual([
      { key: "ID", value: "gene1" },
      { key: "Name", value: "alpha" },
      { key: "note", value: "a b" },
    ]);
    expect(firstFeature.metadata).toEqual({
      featureTracks: { format: "gff3", line: 3, source: "SlapGene" },
    });
    expect(firstFeature.color).toBeNull();
    expect(firstFeature.originNodeId).toBeNull();
  });

  it("round-trips the mapped features into a core document", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseGff3(annotated, [chr1]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const document = composed(chr1, result.value[0]?.features ?? []);
    expect(document.features.map((feature) => feature.name)).toEqual(["alpha", "cds1"]);
    expect(document.features).toEqual(result.value[0]?.features);
    expect(document.documentId).toBe("doc-a");
    expect(document.residues).toBe("A".repeat(400));
  });

  it("maps coordinate 1 and the last base of the target exactly", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const text = [
      "##gff-version 3",
      "chr1\tSlapGene\tgene\t1\t1\t.\t+\t.\tID=first",
      "chr1\tSlapGene\tgene\t400\t400\t.\t-\t.\tID=last",
    ].join("\n");
    const result = parseGff3(text, [chr1]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.diagnostics).toEqual([]);
    expect(spans(result.value[0]?.features ?? [])).toEqual([
      {
        name: "first",
        type: "gene",
        strand: "forward",
        location: { kind: "single", segments: [{ start: 0, end: 1 }] },
      },
      {
        name: "last",
        type: "gene",
        strand: "reverse",
        location: { kind: "single", segments: [{ start: 399, end: 400 }] },
      },
    ]);
  });

  it("places an unstranded record on the forward strand", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseGff3(
      ["##gff-version 3", "chr1\tsrc\tgene\t2\t3\t.\t.\t.\tID=dot"].join("\n"),
      [chr1],
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.diagnostics).toEqual([]);
    expect(result.value[0]?.features[0]?.strand).toBe("forward");
  });

  it("refuses over-limit type, name and attribute values and reports an annotation-only file", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const cases: ReadonlyArray<readonly [string, string]> = [
      [`chr1\tsrc\t${"T".repeat(1025)}\t1\t10\t.\t+\t.\tID=one`, "codec.gff3.type-invalid"],
      [
        `chr1\tsrc\tgene\t1\t10\t.\t+\t.\tID=one;Name=${"N".repeat(1025)}`,
        "codec.gff3.name-invalid",
      ],
      [`chr1\tsrc\tgene\t1\t10\t.\t+\t.\t${"K".repeat(257)}=value`, "codec.gff3.attribute-invalid"],
    ];
    for (const [line, expected] of cases) {
      const result = parseGff3(line, [chr1]);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostics[0]?.code).toBe(expected);
        expect(result.diagnostics[0]?.message).toContain("Line 1");
      }
    }
    const noRecords = parseGff3("##gff-version 3\n# only comments\n", [chr1]);
    expect(noRecords.ok).toBe(false);
    if (!noRecords.ok) {
      expect(noRecords.diagnostics[0]?.code).toBe("codec.gff3.no-records");
    }
  });

  it("refuses a record with no feature type and a non-integer range", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const missingType = parseGff3("chr1\tsrc\t.\t1\t10\t.\t+\t.\tID=one", [chr1]);
    expect(missingType.ok).toBe(false);
    if (!missingType.ok) {
      expect(missingType.diagnostics[0]?.code).toBe("codec.gff3.type-missing");
      expect(missingType.diagnostics[0]?.message).toContain("Line 1");
    }
    const nonInteger = parseGff3("chr1\tsrc\tgene\t1.5\t10\t.\t+\t.\tID=one", [chr1]);
    expect(nonInteger.ok).toBe(false);
    if (!nonInteger.ok) {
      expect(nonInteger.diagnostics[0]?.code).toBe("codec.gff3.range-invalid");
      expect(nonInteger.diagnostics[0]?.message).toContain("Line 1");
    }
  });

  it("accepts UTF-8 bytes with a byte-order mark", () => {
    const bytes = new TextEncoder().encode(`\uFEFF${annotated}`);
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseGff3(bytes, [chr1]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value[0]?.features).toHaveLength(2);
  });

  it("groups records per target and resolves stored format ids", () => {
    const first = targetDocument("doc-a", "chr1", 400);
    const second = targetDocument("doc-b", "second", 300, {
      metadata: { genbank: { accession: "ACC001", version: "ACC001.1" } },
    });
    const text = [
      "##gff-version 3",
      "ACC001\tSlapGene\tmisc_feature\t10\t20\t.\t+\t.\tID=one",
      "chr1\tSlapGene\tmisc_feature\t30\t40\t.\t+\t.\tID=two",
      "ACC001.1\tSlapGene\tmisc_feature\t50\t60\t.\t+\t.\tID=three",
    ].join("\n");
    const result = parseGff3(text, [first, second]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(
      result.value.map((group) => ({
        documentId: group.documentId,
        sequenceId: group.sequenceId,
        ids: group.features.map((feature) => feature.name),
      })),
    ).toEqual([
      { documentId: "doc-b", sequenceId: "ACC001", ids: ["one", "three"] },
      { documentId: "doc-a", sequenceId: "chr1", ids: ["two"] },
    ]);
    expect(result.value[0]?.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 9, end: 20 }],
    });
  });

  it("warns when the version directive is absent", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseGff3("chr1\tsrc\tgene\t1\t10\t.\t+\t.\tID=one", [chr1]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.diagnostics).toEqual([
      {
        code: "codec.gff3.version-missing",
        path: "$",
        message:
          "The file has no ##gff-version 3 directive; the 9-column records were read as GFF3",
        severity: "warning",
      },
    ]);
  });

  it("refuses a record that ends outside the target document", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseGff3("chr1\tsrc\tgene\t300\t450\t.\t+\t.\tID=one", [chr1]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const refusal = result.diagnostics.find(
      (entry) => entry.code === "codec.gff3.range-out-of-range",
    );
    expect(refusal?.message).toBe(
      'Line 1 ends at 450 (0-based half-open) but target "doc-a" has 400 residues',
    );
  });

  it("refuses a malformed column count", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseGff3("chr1\tsrc\tgene\t1\t10\t.\t+\tID=one", [chr1]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics[0]?.code).toBe("codec.gff3.column-count");
    expect(result.diagnostics[0]?.message).toBe(
      "Line 1 has 8 tab-separated columns; GFF3 requires exactly 9",
    );
  });

  it("refuses an unknown sequence id by name", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseGff3("chrX\tsrc\tgene\t1\t10\t.\t+\t.\tID=one", [chr1]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const refusal = result.diagnostics.find(
      (entry) => entry.code === "codec.gff3.unknown-sequence",
    );
    expect(refusal?.message).toBe(
      'Line 1 sequence id "chrX" matches no target document; known ids are "doc-a", "chr1"',
    );
  });

  it("refuses a sequence id that matches several targets", () => {
    const first = targetDocument("doc-a", "shared", 100);
    const second = targetDocument("doc-b", "shared", 100);
    const result = parseGff3("shared\tsrc\tgene\t1\t10\t.\t+\t.\tID=one", [first, second]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const refusal = result.diagnostics.find(
      (entry) => entry.code === "codec.gff3.ambiguous-sequence",
    );
    expect(refusal?.message).toContain("matches 2 target documents");
  });

  it("refuses a zero-based or reversed start instead of treating it as a wrap", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400, { topology: "circular" });
    for (const range of [
      ["0", "10"],
      ["200", "100"],
    ] as const) {
      const result = parseGff3(`chr1\tsrc\tgene\t${range[0]}\t${range[1]}\t.\t+\t.\tID=one`, [
        chr1,
      ]);
      expect(result.ok).toBe(false);
      if (result.ok) {
        continue;
      }
      expect(result.diagnostics[0]?.code).toBe("codec.gff3.range-invalid");
    }
  });

  it("refuses GTF attributes instead of mis-reading them as GFF3", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseGff3('chr1\tsrc\tgene\t1\t10\t.\t+\t.\tgene_id "g1";', [chr1]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.gff3.gtf-unsupported");
  });

  it("refuses an empty file and a call with no targets", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const empty = parseGff3("", [chr1]);
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.diagnostics[0]).toEqual({
        code: "codec.gff3.empty-file",
        path: "$",
        message: "File is empty",
        severity: "error",
      });
    }
    const noTargets = parseGff3("chr1\tsrc\tgene\t1\t10\t.\t+\t.\tID=one", []);
    expect(noTargets.ok).toBe(false);
    if (!noTargets.ok) {
      expect(noTargets.diagnostics[0]?.code).toBe("codec.gff3.no-targets");
    }
  });
});

describe("BED track reader", () => {
  const bedText = [
    'track name="synthetic" description="authored for the formats tests"',
    "browser position chr1:1-400",
    "# synthetic comment",
    "chr1\t100\t200\tbeta\t0\t-",
    "chr1\t0\t50\tforward\t0\t+",
    "",
  ].join("\n");

  it("accepts track/browser headers and keeps 0-based half-open spans", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseBed(bedText, [chr1]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value).toHaveLength(1);
    const group = result.value[0];
    expect(group?.documentId).toBe("doc-a");
    expect(group?.sequenceId).toBe("chr1");
    expect(spans(group?.features ?? [])).toEqual([
      {
        name: "beta",
        type: "bed",
        strand: "reverse",
        location: { kind: "single", segments: [{ start: 100, end: 200 }] },
      },
      {
        name: "forward",
        type: "bed",
        strand: "forward",
        location: { kind: "single", segments: [{ start: 0, end: 50 }] },
      },
    ]);
    expect(group?.features[0]?.qualifiers).toEqual([{ key: "name", value: "beta" }]);
    expect(group?.features[0]?.metadata).toEqual({
      featureTracks: { format: "bed", line: 4 },
    });
    expect(result.diagnostics).toEqual([]);
  });

  it("round-trips the mapped features into a core document", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseBed(bedText, [chr1]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const document = composed(chr1, result.value[0]?.features ?? []);
    expect(document.features).toEqual(result.value[0]?.features);
    expect(document.features.map((feature) => feature.location)).toEqual([
      { kind: "single", segments: [{ start: 100, end: 200 }] },
      { kind: "single", segments: [{ start: 0, end: 50 }] },
    ]);
  });

  it("keeps the first base and the last base unshifted", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseBed(["chr1\t0\t1\tfirst", "chr1\t399\t400\tlast"].join("\n"), [chr1]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value[0]?.features.map((feature) => feature.location)).toEqual([
      { kind: "single", segments: [{ start: 0, end: 1 }] },
      { kind: "single", segments: [{ start: 399, end: 400 }] },
    ]);
  });

  it("names a BED3 record from its span when no name column exists", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseBed("chr1\t10\t20", [chr1]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const feature = result.value[0]?.features[0];
    expect(feature?.name).toBe("chr1:10-20");
    expect(feature?.qualifiers).toEqual([]);
    expect(feature?.strand).toBe("forward");
  });

  it("warns on an explicitly unknown strand", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseBed("chr1\t10\t20\tnamed\t0\t.", [chr1]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toEqual(["codec.bed.strand-unknown"]);
    expect(result.value[0]?.features[0]?.strand).toBe("forward");
  });

  it("refuses a record that ends outside the target document", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseBed("chr1\t390\t450", [chr1]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const refusal = result.diagnostics.find(
      (entry) => entry.code === "codec.bed.range-out-of-range",
    );
    expect(refusal?.message).toBe(
      'Line 1 ends at 450 (0-based half-open) but target "doc-a" has 400 residues',
    );
  });

  it("refuses a short column count and BED7+ block structure", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const short = parseBed("chr1\t10", [chr1]);
    expect(short.ok).toBe(false);
    if (!short.ok) {
      expect(short.diagnostics[0]?.code).toBe("codec.bed.column-count");
      expect(short.diagnostics[0]?.message).toBe(
        "Line 1 has 2 tab-separated columns; BED requires at least 3 (chrom, chromStart, chromEnd)",
      );
    }
    const blocks = parseBed("chr1\t10\t20\tx\t0\t+\t10\t20\t0\t2\t5,5\t0,5", [chr1]);
    expect(blocks.ok).toBe(false);
    if (!blocks.ok) {
      expect(blocks.diagnostics[0]?.code).toBe("codec.bed.unsupported-columns");
    }
  });

  it("refuses empty and reversed spans and non-integer coordinates", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    for (const line of ["chr1\t20\t20", "chr1\t30\t20", "chr1\t-1\t20", "chr1\t1.5\t20"]) {
      const result = parseBed(line, [chr1]);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostics[0]?.code).toBe("codec.bed.range-invalid");
      }
    }
  });

  it("refuses an over-limit name and reports an annotation-only file or no targets", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const longName = parseBed(`chr1\t10\t20\t${"N".repeat(1025)}`, [chr1]);
    expect(longName.ok).toBe(false);
    if (!longName.ok) {
      expect(longName.diagnostics[0]?.code).toBe("codec.bed.name-invalid");
      expect(longName.diagnostics[0]?.message).toContain("Line 1");
    }
    const noRecords = parseBed("# only comments\n", [chr1]);
    expect(noRecords.ok).toBe(false);
    if (!noRecords.ok) {
      expect(noRecords.diagnostics[0]?.code).toBe("codec.bed.no-records");
    }
    const noTargets = parseBed("chr1\t10\t20", []);
    expect(noTargets.ok).toBe(false);
    if (!noTargets.ok) {
      expect(noTargets.diagnostics[0]?.code).toBe("codec.bed.no-targets");
    }
  });

  it("refuses a track offset header instead of importing shifted coordinates", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const result = parseBed("track offset=1\nchr1\t10\t20", [chr1]);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const refusal = result.diagnostics.find(
      (entry) => entry.code === "codec.bed.offset-unsupported",
    );
    expect(refusal?.message).toContain("offset=");
  });

  it("refuses an unknown or ambiguous sequence id, an empty chrom and an empty file", () => {
    const chr1 = targetDocument("doc-a", "chr1", 400);
    const unknown = parseBed("chrZ\t10\t20", [chr1]);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.diagnostics[0]?.code).toBe("codec.bed.unknown-sequence");
    }
    const first = targetDocument("doc-a", "shared", 100);
    const second = targetDocument("doc-b", "shared", 100);
    const ambiguous = parseBed("shared\t10\t20", [first, second]);
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) {
      const refusal = ambiguous.diagnostics.find(
        (entry) => entry.code === "codec.bed.ambiguous-sequence",
      );
      expect(refusal?.message).toContain('Line 1 sequence id "shared"');
    }
    const missingChrom = parseBed("\t10\t20", [chr1]);
    expect(missingChrom.ok).toBe(false);
    if (!missingChrom.ok) {
      expect(missingChrom.diagnostics[0]?.code).toBe("codec.bed.sequence-missing");
      expect(missingChrom.diagnostics[0]?.message).toContain("Line 1");
    }
    const empty = parseBed(new Uint8Array(0), [chr1]);
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.diagnostics[0]?.code).toBe("codec.bed.empty-file");
    }
  });
});
