import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import type { Diagnostic } from "@slapgene/core";

import {
  FORMAT_LIMITS,
  MOLECULE_DOCUMENT_FORMAT_IDS,
  parseEmblDocuments,
  parseFastaDocuments,
  parseGenbankDocuments,
  parseMoleculeDocuments,
} from "../src/index.js";

const OPTIONS = { documentId: "doc", revision: 5 } as const;

const genbankSingleFixture = new URL(
  "../../../tests/ove/fixtures/annotated_linear.gb",
  import.meta.url,
);
const genbankPreservationFixture = new URL("./fixtures/annotated_preservation.gb", import.meta.url);
const fastaFixture = new URL("./fixtures/multi_record.fasta", import.meta.url);
const emblFixture = new URL("./fixtures/multi_record.embl", import.meta.url);
const dnaFixture = new URL("../../../tests/ove/fixtures/annotated_circular.dna", import.meta.url);

function codes(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((entry) => entry.code);
}

function originLines(sequence: string): string[] {
  const lines: string[] = [];
  const lower = sequence.toLowerCase();
  for (let offset = 0; offset < lower.length; offset += 60) {
    const chunk = lower.slice(offset, offset + 60);
    lines.push(`${String(offset + 1).padStart(9)} ${chunk.match(/.{1,10}/gu)?.join(" ") ?? ""}`);
  }
  return lines;
}

function genbankRecord(options: {
  readonly name: string;
  readonly sequence: string;
  readonly accession: string;
  /** LOCUS declaration; defaults to the real sequence length. */
  readonly declared?: number;
}): string {
  const declared = options.declared ?? options.sequence.length;
  return [
    `LOCUS       ${options.name}   ${String(declared)} bp    DNA     linear   SYN 01-JAN-1980`,
    `DEFINITION  ${options.name}.`,
    `ACCESSION   ${options.accession}`,
    `VERSION     ${options.accession}`,
    "FEATURES             Location/Qualifiers",
    "ORIGIN",
    ...originLines(options.sequence),
    "//",
    "",
  ].join("\n");
}

function emblRecord(options: {
  readonly id: string;
  readonly accession: string;
  readonly sequence: string;
  /** Both the ID and SQ declarations; defaults to the real sequence length. */
  readonly declared?: number;
}): string {
  const declared = options.declared ?? options.sequence.length;
  return [
    `ID   ${options.id}; SV 1; linear; genomic DNA; STD; SYN; ${String(declared)} BP.`,
    `AC   ${options.accession};`,
    `DE   ${options.id}`,
    "XX",
    `SQ   Sequence ${String(declared)} BP;`,
    `     ${options.sequence.toLowerCase()}   ${String(options.sequence.length)}`,
    "//",
    "",
  ].join("\n");
}

describe("molecule document dispatcher: one bad record no longer hides the others", () => {
  it("keeps the good GenBank records and reports the bad one by index", () => {
    const source = [
      genbankRecord({ name: "record_one", sequence: "ATGCATGC", accession: "AAA111.1" }),
      genbankRecord({
        name: "record_two",
        sequence: "ATGCTT",
        accession: "BBB222.2",
        declared: 1000,
      }),
      genbankRecord({ name: "record_three", sequence: "GGGGCCCC", accession: "CCC333.3" }),
    ].join("");

    const multi = parseGenbankDocuments(source, OPTIONS);
    expect(multi.ok).toBe(false);

    const result = parseMoleculeDocuments(source, "genbank", OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.formatId).toBe("genbank");
    expect(
      result.value.records.map((entry) => ({
        index: entry.index,
        documentId: entry.document.documentId,
        name: entry.document.name,
        residues: entry.document.residues,
      })),
    ).toEqual([
      { index: 0, documentId: "doc:1", name: "record_one", residues: "ATGCATGC" },
      { index: 2, documentId: "doc:3", name: "record_three", residues: "GGGGCCCC" },
    ]);
    expect(result.value.failures).toHaveLength(1);
    expect(result.value.failures[0]?.index).toBe(1);
    expect(result.value.failures[0]?.code).toBe("codec.genbank.length-mismatch");
    expect(result.value.failures[0]?.message).toContain("1000 bp");
    expect(codes(result.value.failures[0]?.diagnostics ?? [])).toContain(
      "codec.genbank.length-mismatch",
    );
    // The whole-file refusal stays visible on the set.
    expect(codes(result.value.diagnostics)).toContain("codec.genbank.length-mismatch");
  });

  it("keeps the good FASTA records and reports the bad one by index", () => {
    const source = [
      ">fasta_one dna first",
      "ATGCATGC",
      ">fasta_two dna second",
      "ACGT1",
      ">fasta_three dna third",
      "GGGGCCCC",
      "",
    ].join("\n");

    const multi = parseFastaDocuments(source, OPTIONS);
    expect(multi.ok).toBe(false);

    const result = parseMoleculeDocuments(source, "fasta", OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(
      result.value.records.map((entry) => ({
        index: entry.index,
        documentId: entry.document.documentId,
        name: entry.document.name,
      })),
    ).toEqual([
      { index: 0, documentId: "doc:1", name: "fasta_one" },
      { index: 2, documentId: "doc:3", name: "fasta_three" },
    ]);
    expect(result.value.failures).toHaveLength(1);
    expect(result.value.failures[0]?.index).toBe(1);
    expect(result.value.failures[0]?.code).toBe("codec.fasta.invalid-residues");
    expect(codes(result.value.diagnostics)).toContain("codec.fasta.invalid-residues");
  });

  it("keeps the good EMBL records and reports the bad one by index", () => {
    const source = [
      emblRecord({ id: "RECONE", accession: "E00001", sequence: "ATGCATGC" }),
      emblRecord({ id: "RECTWO", accession: "E00002", sequence: "ATGC", declared: 40 }),
      emblRecord({ id: "RECTHREE", accession: "E00003", sequence: "GGGGCCCC" }),
    ].join("");

    const multi = parseEmblDocuments(source, OPTIONS);
    expect(multi.ok).toBe(false);

    const result = parseMoleculeDocuments(source, "embl", OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(
      result.value.records.map((entry) => ({
        index: entry.index,
        documentId: entry.document.documentId,
        name: entry.document.name,
      })),
    ).toEqual([
      { index: 0, documentId: "doc:1", name: "RECONE" },
      { index: 2, documentId: "doc:3", name: "RECTHREE" },
    ]);
    expect(result.value.failures).toHaveLength(1);
    expect(result.value.failures[0]?.index).toBe(1);
    expect(result.value.failures[0]?.code).toBe("codec.embl.length-mismatch");
    expect(codes(result.value.diagnostics)).toContain("codec.embl.length-mismatch");
  });

  it("keeps both records when the whole file fails on a cross-record check", () => {
    const source =
      genbankRecord({ name: "twin_one", sequence: "ATGC", accession: "SAME001" }) +
      genbankRecord({ name: "twin_two", sequence: "ATGC", accession: "SAME001" });

    const result = parseMoleculeDocuments(source, "genbank", OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.records.map((entry) => entry.index)).toEqual([0, 1]);
    expect(result.value.failures).toEqual([]);
    expect(codes(result.value.diagnostics)).toContain("codec.genbank.duplicate-accession");
  });
});

describe("molecule document dispatcher: G12a equivalence for valid files", () => {
  it("returns the GenBank fixtures unchanged, one entry per record", async () => {
    for (const fixture of [genbankSingleFixture, genbankPreservationFixture]) {
      const text = await readFile(fixture, "utf8");
      const multi = parseGenbankDocuments(text, OPTIONS);
      const result = parseMoleculeDocuments(text, "genbank", OPTIONS);
      expect(multi.ok).toBe(true);
      expect(result.ok).toBe(true);
      if (!multi.ok || !result.ok) {
        continue;
      }
      expect(result.value.records.map((entry) => entry.document)).toEqual([...multi.value]);
      expect(result.value.records.map((entry) => entry.index)).toEqual(
        multi.value.map((_, index) => index),
      );
      expect(result.value.failures).toEqual([]);
      expect(result.value.diagnostics).toEqual(multi.diagnostics);
    }

    const synthetic =
      genbankRecord({ name: "multi_one", sequence: "ATGCATGC", accession: "M00001" }) +
      genbankRecord({ name: "multi_two", sequence: "GGGG", accession: "M00002" });
    const multi = parseGenbankDocuments(synthetic, OPTIONS);
    const result = parseMoleculeDocuments(synthetic, "genbank", OPTIONS);
    expect(multi.ok).toBe(true);
    expect(result.ok).toBe(true);
    if (!multi.ok || !result.ok) {
      return;
    }
    expect(result.value.records.map((entry) => entry.document)).toEqual([...multi.value]);
    expect(result.value.records.map((entry) => entry.document.documentId)).toEqual([
      "doc:1",
      "doc:2",
    ]);
    expect(result.value.failures).toEqual([]);
  });

  it("returns the FASTA multi-record fixture unchanged", async () => {
    const text = await readFile(fastaFixture, "utf8");
    const multi = parseFastaDocuments(text, OPTIONS);
    const result = parseMoleculeDocuments(text, "fasta", OPTIONS);
    expect(multi.ok).toBe(true);
    expect(result.ok).toBe(true);
    if (!multi.ok || !result.ok) {
      return;
    }
    expect(result.value.records.map((entry) => entry.document)).toEqual([...multi.value]);
    expect(result.value.records.map((entry) => entry.document.documentId)).toEqual([
      "doc:1",
      "doc:2",
      "doc:3",
    ]);
    expect(result.value.failures).toEqual([]);
    expect(result.value.diagnostics).toEqual(multi.diagnostics);
  });

  it("returns the EMBL multi-record fixture unchanged", async () => {
    const text = await readFile(emblFixture, "utf8");
    const multi = parseEmblDocuments(text, OPTIONS);
    const result = parseMoleculeDocuments(text, "embl", OPTIONS);
    expect(multi.ok).toBe(true);
    expect(result.ok).toBe(true);
    if (!multi.ok || !result.ok) {
      return;
    }
    expect(result.value.records.map((entry) => entry.document)).toEqual([...multi.value]);
    expect(result.value.records.map((entry) => entry.document.documentId)).toEqual([
      "doc:1",
      "doc:2",
    ]);
    expect(result.value.failures).toEqual([]);
    expect(result.value.diagnostics).toEqual(multi.diagnostics);
  });

  it("decodes bytes input to the same records as the string entry point", async () => {
    const text = await readFile(fastaFixture, "utf8");
    const fromText = parseMoleculeDocuments(text, "fasta", OPTIONS);
    const fromBytes = parseMoleculeDocuments(new TextEncoder().encode(text), "fasta", OPTIONS);
    expect(fromText.ok).toBe(true);
    expect(fromBytes.ok).toBe(true);
    if (!fromText.ok || !fromBytes.ok) {
      return;
    }
    expect(fromBytes.value).toEqual(fromText.value);
  });
});

describe("molecule document dispatcher: record boundary rules", () => {
  it("keeps the G12a split for indented LOCUS lines in both paths", () => {
    const indented = (text: string): string => text.replace(/^LOCUS/gmu, "  LOCUS");
    const source = [
      genbankRecord({ name: "first", sequence: "ATGC", accession: "IND0001" }),
      genbankRecord({ name: "second", sequence: "ATGCAT", accession: "IND0002" }),
    ]
      .map(indented)
      .join("");

    const multi = parseGenbankDocuments(source, OPTIONS);
    const result = parseMoleculeDocuments(source, "genbank", OPTIONS);
    expect(multi.ok).toBe(true);
    expect(result.ok).toBe(true);
    if (!multi.ok || !result.ok) {
      return;
    }
    expect(result.value.records.map((entry) => entry.document.name)).toEqual(["first", "second"]);
    expect(result.value.records.map((entry) => entry.document)).toEqual([...multi.value]);

    const broken = indented(
      genbankRecord({
        name: "broken",
        sequence: "ATGC",
        accession: "IND0003",
        declared: 1000,
      }),
    );
    const isolated = parseMoleculeDocuments(`${source}${broken}`, "genbank", OPTIONS);
    expect(isolated.ok).toBe(true);
    if (!isolated.ok) {
      return;
    }
    expect(isolated.value.records.map((entry) => entry.index)).toEqual([0, 1]);
    expect(isolated.value.failures.map((failure) => failure.index)).toEqual([2]);
    expect(isolated.value.failures[0]?.code).toBe("codec.genbank.length-mismatch");
  });

  it("keeps the G12a single-chunk split for a file separated by lone carriage returns", () => {
    const source = (
      genbankRecord({ name: "cr_one", sequence: "ATGC", accession: "CR00001" }) +
      genbankRecord({ name: "cr_two", sequence: "ATGCAT", accession: "CR00002" })
    ).replace(/\n/gu, "\r");

    const multi = parseGenbankDocuments(source, OPTIONS);
    expect(multi.ok).toBe(false);

    const result = parseMoleculeDocuments(source, "genbank", OPTIONS);
    expect(result.ok).toBe(true);
    if (multi.ok || !result.ok) {
      return;
    }
    expect(result.value.records).toEqual([]);
    expect(result.value.failures).toHaveLength(1);
    expect(result.value.failures[0]?.index).toBe(0);
    expect(result.value.failures[0]?.diagnostics).toEqual(multi.diagnostics);
    expect(result.value.diagnostics).toEqual(multi.diagnostics);
  });
});

describe("molecule document dispatcher: format selection", () => {
  it("reads the pinned .dna fixture as one record at index 0", async () => {
    const bytes = new Uint8Array(await readFile(dnaFixture));
    const result = parseMoleculeDocuments(bytes, "snapgene-dna", OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.formatId).toBe("snapgene-dna");
    expect(result.value.records).toHaveLength(1);
    expect(result.value.records[0]?.index).toBe(0);
    expect(result.value.records[0]?.document.documentId).toBe("doc");
    expect(result.value.records[0]?.document.residues.length).toBeGreaterThan(0);
    expect(result.value.failures).toEqual([]);
  });

  it("refuses a string for the binary format by name", () => {
    const result = parseMoleculeDocuments("LOCUS       fake", "snapgene-dna", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(codes(result.diagnostics)).toEqual(["codec.documents.binary-required"]);
  });

  it("refuses formats outside the four by name", () => {
    for (const formatId of ["fastq", "opengene-project", "snapgene", "bogus", ""]) {
      const result = parseMoleculeDocuments("", formatId, OPTIONS);
      expect(result.ok).toBe(false);
      if (result.ok) {
        continue;
      }
      expect(codes(result.diagnostics)).toEqual(["codec.documents.unsupported-format"]);
      expect(result.diagnostics[0]?.message).toContain(JSON.stringify(formatId));
      expect(result.diagnostics[0]?.message).toContain(MOLECULE_DOCUMENT_FORMAT_IDS.snapgeneDna);
    }
  });

  it("exposes the four format ids as a frozen map", () => {
    expect(MOLECULE_DOCUMENT_FORMAT_IDS).toEqual({
      snapgeneDna: "snapgene-dna",
      genbank: "genbank",
      fasta: "fasta",
      embl: "embl",
    });
    expect(Object.isFrozen(MOLECULE_DOCUMENT_FORMAT_IDS)).toBe(true);
  });
});

describe("molecule document dispatcher: file-level failures", () => {
  it("fails an empty file with the format's own code", () => {
    for (const formatId of ["genbank", "fasta", "embl"] as const) {
      const result = parseMoleculeDocuments("", formatId, OPTIONS);
      expect(result.ok).toBe(false);
      if (result.ok) {
        continue;
      }
      expect(codes(result.diagnostics)).toEqual([`codec.${formatId}.empty-file`]);
    }
  });

  it("fails a file over the byte limit before any per-record fallback", () => {
    const oversized = "A".repeat(FORMAT_LIMITS.maxFileBytes + 1);
    const result = parseMoleculeDocuments(oversized, "genbank", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(codes(result.diagnostics)).toEqual(["codec.genbank.too-large"]);
  });

  it("fails bytes that are not valid UTF-8", () => {
    const result = parseMoleculeDocuments(new Uint8Array([0xff, 0xfe, 0xfd]), "fasta", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(codes(result.diagnostics)).toEqual(["codec.documents.undecodable"]);
  });

  it("fails control bytes instead of letting a record repair them", () => {
    const source = `${genbankRecord({
      name: "control",
      sequence: "ATGC",
      accession: "CTL00001",
    })}\u0001trailing`;
    const result = parseMoleculeDocuments(source, "genbank", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(codes(result.diagnostics)).toContain("codec.genbank.invalid-residues");
  });

  it("fails a control byte in a FASTA header even though the record parses", () => {
    const source = ">fasta_control\u0001 dna\nACGTACGT\n";
    const result = parseMoleculeDocuments(source, "fasta", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(codes(result.diagnostics)).toEqual(["codec.fasta.invalid-residues"]);
  });

  it("fails input with no record boundary instead of reporting a phantom record", () => {
    const genbank = parseMoleculeDocuments("   \n\t\n", "genbank", OPTIONS);
    expect(genbank.ok).toBe(false);
    if (!genbank.ok) {
      expect(codes(genbank.diagnostics)).toContain("codec.genbank.no-records");
    }

    const fasta = parseMoleculeDocuments("; only a comment\n", "fasta", OPTIONS);
    expect(fasta.ok).toBe(false);
    if (!fasta.ok) {
      expect(codes(fasta.diagnostics)).toContain("codec.fasta.no-records");
    }
  });
});
