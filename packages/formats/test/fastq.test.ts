import { describe, expect, it } from "vitest";

import type { MoleculeDocument, SaveRequest } from "@slapgene/core";

import {
  createDocumentRepository,
  FORMAT_IDS,
  FORMAT_LIMITS,
  parseFastq,
  parseFastqDocuments,
  writeFastq,
  writeFastqDocuments,
} from "../src/index.js";
import { MemoryStore, NOW } from "./helpers/project.js";
import { loadFixture, sha256 } from "./helpers/sequence-fixtures.js";

const OPTIONS = { documentId: "fastq-doc", revision: 0 } as const;

function saveRequest(document: MoleculeDocument): SaveRequest {
  return {
    schemaVersion: 1,
    baseRevision: document.revision,
    document,
    history: null,
  };
}

function meta(document: MoleculeDocument): Record<string, unknown> {
  return document.metadata["fastq"] as Record<string, unknown>;
}

describe("FASTQ provenance and multi-record reading", () => {
  it("records the fixture hash and length that the bytes still match", async () => {
    const fixture = await loadFixture("multi_record.fastq");
    expect(sha256(fixture.bytes)).toBe(fixture.provenance.sha256);
    expect(fixture.bytes.length).toBe(fixture.provenance.byteLength);
    expect(fixture.provenance.phredOffset).toBe(33);
    expect(fixture.provenance.authored).toBe(true);
  });

  it("maps every record with its quality string and plus line", async () => {
    const fixture = await loadFixture("multi_record.fastq");
    const result = parseFastqDocuments(fixture.text, OPTIONS);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value).toHaveLength(2);
    const [first, second] = result.value;
    expect(first?.documentId).toBe("fastq-doc:1");
    expect(first?.residues).toHaveLength(60);
    expect(meta(first as MoleculeDocument)).toMatchObject({
      id: "fastq_record_1",
      description: "dna first read",
      plus: "",
      phredOffset: 33,
    });
    expect(String(meta(first as MoleculeDocument)["quality"])).toHaveLength(60);
    expect(String(meta(first as MoleculeDocument)["quality"]).startsWith("!")).toBe(true);
    expect(String(meta(first as MoleculeDocument)["quality"]).endsWith("~")).toBe(true);
    expect(meta(second as MoleculeDocument)).toMatchObject({
      id: "fastq_record_2",
      plus: "fastq_record_2 second read",
    });
  });

  it("rejects a multi-record file through the single-document entry point", async () => {
    const fixture = await loadFixture("multi_record.fastq");
    const result = parseFastq(fixture.text, OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.fastq.multiple-records");
  });
});

describe("FASTQ semantic round-trip", () => {
  it("write -> read is semantically equal, including quality and plus text", async () => {
    const fixture = await loadFixture("multi_record.fastq");
    const parsed = parseFastqDocuments(fixture.text, OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const written = writeFastqDocuments(parsed.value);
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const reread = parseFastqDocuments(written.value, OPTIONS);
    expect(reread.ok).toBe(true);
    if (!reread.ok) {
      return;
    }
    expect(reread.value).toEqual(parsed.value);
  });

  it("writes the same bytes on repeated calls", async () => {
    const fixture = await loadFixture("multi_record.fastq");
    const parsed = parseFastqDocuments(fixture.text, OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const first = writeFastqDocuments(parsed.value);
    const second = writeFastqDocuments(parsed.value);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.value).toBe(second.value);
    }
    const single = writeFastq(parsed.value[0] as MoleculeDocument);
    expect(single.ok).toBe(true);
    if (single.ok) {
      expect(single.value.split("\n")).toEqual([
        "@fastq_record_1 dna first read",
        parsed.value[0]?.residues,
        "+",
        meta(parsed.value[0] as MoleculeDocument)["quality"],
        "",
      ]);
    }
  });
});

describe("FASTQ Phred handling", () => {
  it("accepts an explicit Phred+64 offset and preserves it", () => {
    const result = parseFastq("@old illumina read\nACGT\n+\nhhhh\n", {
      ...OPTIONS,
      phredOffset: 64,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(meta(result.value)).toMatchObject({ phredOffset: 64, quality: "hhhh" });
  });

  it("rejects an unsupported offset", () => {
    const result = parseFastq("@read\nACGT\n+\nIIII\n", {
      ...OPTIONS,
      phredOffset: 40 as unknown as 33,
    });
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.fastq.phred-offset-invalid",
    );
  });

  it("rejects a quality character below the declared offset", () => {
    const result = parseFastq("@read\nACGT\n+\nII I\n", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.fastq.quality-out-of-range",
    );
  });
});

describe("FASTQ malformed input", () => {
  it("rejects a record truncated before the plus line", () => {
    const result = parseFastq("@read\nACGT\n", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.fastq.truncated");
  });

  it("rejects a record truncated inside the quality block", () => {
    const result = parseFastq("@read\nACGT\n+\nIII\n", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("codec.fastq.truncated");
  });

  it("rejects a quality block longer than the residues", () => {
    const result = parseFastq("@read\nACGT\n+\nIIIII\n", OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.fastq.quality-length-mismatch",
    );
  });

  it("rejects a sequence above the residue limit", () => {
    const residues = "A".repeat(FORMAT_LIMITS.maxResidues + 1);
    const result = parseFastq(`@huge\n${residues}\n+\n${"I".repeat(residues.length)}\n`, OPTIONS);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.fastq.residues-too-long",
    );
  });

  it("refuses to fabricate quality when writing a document without it", () => {
    const parsed = parseFastq("@single single record\nACGT\n+\nIIII\n", OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const withoutQuality: MoleculeDocument = {
      ...parsed.value,
      metadata: {},
    };
    const written = writeFastq(withoutQuality);
    expect(written.ok).toBe(false);
    if (!written.ok) {
      expect(written.diagnostics.map((entry) => entry.code)).toContain(
        "codec.fastq.quality-missing",
      );
    }
  });
});

describe("FASTQ repository", () => {
  it("saves and reloads a record through the byte store", async () => {
    const parsed = parseFastq("@repo_record read\nACGTACGT\n+\nIIIIIIII\n", OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.fastq,
      store,
      now: () => NOW,
      documentId: "fastq-doc",
    });
    expect((await repository.save(saveRequest(parsed.value))).status).toBe("saved");
    const loaded = await repository.load("fastq-doc");
    expect(loaded.status).toBe("loaded");
    if (loaded.status !== "loaded") {
      return;
    }
    expect(loaded.document).toEqual(parsed.value);
  });

  it("fails a multi-record load with the named diagnostic", async () => {
    const fixture = await loadFixture("multi_record.fastq");
    const store = new MemoryStore();
    store.bytes = fixture.bytes;
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.fastq,
      store,
      now: () => NOW,
      documentId: "fastq-doc",
    });
    const loaded = await repository.load("fastq-doc");
    expect(loaded.status).toBe("failed");
    if (loaded.status === "failed") {
      expect(loaded.diagnostics.map((entry) => entry.code)).toContain(
        "codec.fastq.multiple-records",
      );
    }
  });

  it("refuses a save whose edit changed the residue count", async () => {
    const parsed = parseFastq("@repo_record read\nACGTACGT\n+\nIIIIIIII\n", OPTIONS);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: FORMAT_IDS.fastq,
      store,
      now: () => NOW,
      documentId: "fastq-doc",
    });
    const edited: MoleculeDocument = {
      ...parsed.value,
      residues: parsed.value.residues.slice(0, 6),
      revision: 1,
    };
    const saved = await repository.save(saveRequest(edited));
    expect(saved.status).toBe("rejected");
    if (saved.status === "rejected") {
      expect(saved.reason).toBe("invalid");
      expect(saved.diagnostics.map((entry) => entry.code)).toContain(
        "codec.fastq.quality-length-mismatch",
      );
    }
  });
});
