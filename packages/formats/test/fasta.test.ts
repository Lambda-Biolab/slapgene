import { describe, expect, it } from "vitest";

import type { MoleculeDocument, SaveRequest } from "@slapgene/core";

import {
  createDocumentRepository,
  FORMAT_IDS,
  parseFasta,
  parseFastaDocuments,
  writeFasta,
  writeFastaDocuments,
  FORMAT_LIMITS,
} from "../src/index.js";
import { MemoryStore, NOW } from "./helpers/project.js";
import { loadFixture, sha256 } from "./helpers/sequence-fixtures.js";

const OPTIONS = { documentId: "fasta-doc", revision: 0 } as const;

function saveRequest(document: MoleculeDocument): SaveRequest {
  return {
    schemaVersion: 1,
    baseRevision: document.revision,
    document,
    history: null,
  };
}

describe("FASTA provenance and multi-record reading", () => {
  it("records the fixture hash and length that the bytes still match", async () => {
    const fixture = await loadFixture("multi_record.fasta");
    expect(sha256(fixture.bytes)).toBe(fixture.provenance.sha256);
    expect(fixture.bytes.length).toBe(fixture.provenance.byteLength);
    expect(fixture.provenance.generator).toContain("make-sequence-format-fixtures");
    expect(fixture.provenance.authored).toBe(true);
  });

  it("maps every record to its own document instead of truncating", async () => {
    const fixture = await loadFixture("multi_record.fasta");
    const result = parseFastaDocuments(fixture.text, OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value).toHaveLength(3);
    expect(result.value.map((document) => document.documentId)).toEqual([
      "fasta-doc:1",
      "fasta-doc:2",
      "fasta-doc:3",
    ]);
    expect(result.value.map((document) => document.name)).toEqual([
      "fasta_record_1",
      "fasta_record_2",
      "fasta_record_3",
    ]);
    expect(result.value.map((document) => document.residues.length)).toEqual([120, 90, 15]);
    expect(result.value[2]?.residues).toBe("ACGTRYSWKMBDHVN");
    for (const document of result.value) {
      expect(document.molecule).toBe("dna");
      expect(document.topology).toBe("linear");
      expect(document.features).toEqual([]);
    }
    expect(result.value[0]?.metadata["fasta"]).toMatchObject({ moleculeInferred: true });
    expect(result.value[1]?.metadata["fasta"]).toMatchObject({ moleculeInferred: true });
    expect(result.value[2]?.metadata["fasta"]).toMatchObject({ moleculeInferred: false });
  });

  it("rejects a multi-record file through the single-document entry point", async () => {
    const fixture = await loadFixture("multi_record.fasta");
    const result = parseFasta(fixture.text, OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.fasta.multiple-records");
  });
});

describe("FASTA semantic round-trip", () => {
  it("write -> read is semantically equal for every record", async () => {
    const fixture = await loadFixture("multi_record.fasta");
    const parsed = parseFastaDocuments(fixture.text, OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const written = writeFastaDocuments(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const reread = parseFastaDocuments(written.value, OPTIONS);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value).toEqual(parsed.value);
  });

  it("writes the same bytes on repeated calls", async () => {
    const fixture = await loadFixture("multi_record.fasta");
    const parsed = parseFastaDocuments(fixture.text, OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const first = writeFastaDocuments(parsed.value);
    const second = writeFastaDocuments(parsed.value);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.value).toBe(second.value);
    }
    const single = writeFasta(parsed.value[0] as MoleculeDocument);
    expect(single.ok).toBe(true);
    if (!single.ok) {
      return;
    }
    expect(single.value.startsWith(">fasta_record_1 dna primary record\n")).toBe(true);
    expect(single.value.split("\n").filter((line) => line.length > 0)).toHaveLength(3);
  });

  it("normalizes lowercase residues with a warning", () => {
    const result = parseFasta(">lower case record\nacgtacgt\n", OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.residues).toBe("ACGTACGT");
    expect(result.diagnostics.some((entry) => entry.code === "codec.fasta.normalized-case")).toBe(
      true,
    );
  });

  it("reports annotations the format cannot represent", async () => {
    const fixture = await loadFixture("multi_record.fasta");
    const parsed = parseFastaDocuments(fixture.text, OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const document = parsed.value[0] as MoleculeDocument;
    const withFeature: MoleculeDocument = {
      ...document,
      features: [
        {
          id: "feature-1",
          name: "test feature",
          type: "CDS",
          strand: "forward",
          location: { kind: "single", segments: [{ start: 0, end: 3 }] },
          color: null,
          qualifiers: [],
          originNodeId: null,
          metadata: {},
        },
      ],
      metadata: { ...document.metadata, genbank: { accession: "X1" } },
    };
    const written = writeFasta(withFeature);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    expect(written.diagnostics.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(["codec.fasta.features-omitted", "codec.fasta.metadata-omitted"]),
    );
  });
});

describe("FASTA molecule context", () => {
  it("infers the molecule when the header states it", () => {
    const result = parseFasta(">protein sample protein\nMKVLAAG\n", OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.molecule).toBe("protein");
    expect(result.value.strandedness).toBe("single");
  });

  it("writes a non-DNA document with a molecule token that reads back", () => {
    const protein: MoleculeDocument = {
      schemaVersion: 1,
      documentId: "protein-doc",
      revision: 0,
      name: "Protein X",
      molecule: "protein",
      topology: "linear",
      strandedness: "single",
      residues: "MKVLAAG",
      features: [],
      primers: [],
      translations: [],
      editMarkers: [],
      methylation: { dam: false, dcm: false, ecoki: false },
      metadata: {},
      provenance: [],
    };
    const written = writeFasta(protein);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const reread = parseFasta(written.value, OPTIONS);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.molecule).toBe("protein");
    expect(reread.value.residues).toBe("MKVLAAG");
  });

  it("round-trips an RNA document written without stored header metadata", () => {
    const rna: MoleculeDocument = {
      schemaVersion: 1,
      documentId: "rna-doc",
      revision: 0,
      name: "rna test",
      molecule: "rna",
      topology: "linear",
      strandedness: "single",
      residues: "ACGUACGU",
      features: [],
      primers: [],
      translations: [],
      editMarkers: [],
      methylation: { dam: false, dcm: false, ecoki: false },
      metadata: {},
      provenance: [],
    };
    const written = writeFasta(rna);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const reread = parseFasta(written.value, OPTIONS);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value.molecule).toBe("rna");
    expect(reread.value.residues).toBe("ACGUACGU");
  });

  it("refuses protein residues in an explicit DNA context", () => {
    const result = parseFasta(">protein sample protein\nMKVLAAG\n", {
      ...OPTIONS,
      molecule: "dna",
    });
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.fasta.protein-in-dna");
  });

  it("rejects residues outside the DNA alphabet", () => {
    const result = parseFasta(">invalid\nACGT-\n", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.fasta.invalid-residues");
  });

  it("rejects a multi-record file that resolves to different molecules", () => {
    const result = parseFastaDocuments(">r1 dna record\nACGT\n>r2 protein record\nMKV\n", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.fasta.molecule-mixed");
  });
});

describe("FASTA rejection bounds", () => {
  it("rejects an empty file", () => {
    const result = parseFasta("", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.fasta.empty-file");
  });

  it("rejects a sequence above the residue limit", () => {
    const result = parseFasta(
      `>oversized\n${"A".repeat(FORMAT_LIMITS.maxResidues + 1)}\n`,
      OPTIONS,
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.fasta.residues-too-long",
    );
  });

  it("names a comment-only file as having no records", () => {
    const result = parseFasta("; only a comment\n", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.fasta.no-records");
    expect(result.diagnostics.some((entry) => entry.severity === "error")).toBe(true);
  });
});

describe("FASTA repository", () => {
  it("saves and reloads one record through the byte store", async () => {
    const parsed = parseFasta(">fasta_repo dna record\nACGTACGT\n", OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.fasta,
      store,
      now: () => NOW,
      documentId: "fasta-doc",
    });
    const saved = await repository.save(saveRequest(parsed.value));
    expect(saved.status).toBe("saved");
    const loaded = await repository.load("fasta-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") {
      return;
    }
    expect(loaded.document).toEqual(parsed.value);
    expect(loaded.history).toBeNull();
  });

  it("fails a multi-record load with the named diagnostic instead of truncating", async () => {
    const fixture = await loadFixture("multi_record.fasta");
    const store = new MemoryStore();
    store.bytes = fixture.bytes;
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.fasta,
      store,
      now: () => NOW,
      documentId: "fasta-doc",
    });
    const loaded = await repository.load("fasta-doc");
    expect(loaded.status).toBe("failed");
    if (loaded.status !== "failed") {
      return;
    }
    expect(loaded.diagnostics.map((entry) => entry.code)).toContain("codec.fasta.multiple-records");
  });

  it("surfaces the named rejection for a comment-only load", async () => {
    const store = new MemoryStore();
    store.bytes = new TextEncoder().encode("; only a comment\n");
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.fasta,
      store,
      now: () => NOW,
      documentId: "fasta-doc",
    });
    const loaded = await repository.load("fasta-doc");
    expect(loaded.status).toBe("failed");
    if (loaded.status !== "failed") {
      return;
    }
    expect(loaded.diagnostics.map((entry) => entry.code)).toContain("codec.fasta.no-records");
  });
});
