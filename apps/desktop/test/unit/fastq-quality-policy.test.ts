import { SCHEMA_VERSION, editReplace, type Timestamp } from "@slapgene/core";
import { createDocumentRepository, parseFastq, type RepositoryByteStore } from "@slapgene/formats";
import { describe, expect, it } from "vitest";

const NOW = "2026-01-02T03:04:05.000Z" as Timestamp;

class MemoryStore implements RepositoryByteStore {
  bytes: Uint8Array | null = null;
  writes = 0;

  read(): Uint8Array | null {
    return this.bytes === null ? null : new Uint8Array(this.bytes);
  }

  write(bytes: Uint8Array): void {
    this.writes += 1;
    this.bytes = new Uint8Array(bytes);
  }
}

function fastqDocument(): ReturnType<typeof parseFastq> {
  const parsed = parseFastq("@read1 sample\nACGTACGT\n+\nIIIIIIII\n", {
    documentId: "fastq-doc",
    revision: 0,
  });
  if (!parsed.ok) throw new Error(parsed.diagnostics[0]?.message ?? "fixture failed");
  return parsed;
}

describe("FASTQ quality-length policy at the repository boundary", () => {
  it("writes an unchanged document and re-parses the same quality block", async () => {
    const parsed = fastqDocument();
    if (!parsed.ok) throw new Error("fixture failed");
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: "fastq",
      store,
      now: () => NOW,
      documentId: parsed.value.documentId,
    });

    const saved = await repository.save({
      schemaVersion: SCHEMA_VERSION,
      baseRevision: 0,
      document: parsed.value,
      history: null,
    });
    expect(saved.status).toBe("saved");
    expect(store.writes).toBe(1);

    const text = new TextDecoder().decode(store.bytes ?? new Uint8Array());
    expect(text).toBe("@read1 sample\nACGTACGT\n+\nIIIIIIII\n");
    const reread = parseFastq(text, { documentId: "reread", revision: 0 });
    expect(reread.ok).toBe(true);
    if (!reread.ok) return;
    expect(reread.value.residues).toBe(parsed.value.residues);
    expect(reread.value.metadata["fastq"]).toEqual(parsed.value.metadata["fastq"]);
  });

  it("refuses an edited residue count with the named quality-length diagnostic", async () => {
    const parsed = fastqDocument();
    if (!parsed.ok) throw new Error("fixture failed");
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: "fastq",
      store,
      now: () => NOW,
      documentId: parsed.value.documentId,
    });

    const edited = {
      ...parsed.value,
      revision: 1,
      residues: parsed.value.residues.slice(0, 6),
    };
    const saved = await repository.save({
      schemaVersion: SCHEMA_VERSION,
      baseRevision: 1,
      document: edited,
      history: null,
    });

    expect(saved.status).toBe("rejected");
    if (saved.status !== "rejected") return;
    expect(saved.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "codec.fastq.quality-length-mismatch",
          severity: "error",
        }),
      ]),
    );
    // No bytes were written, so the aligned original remains on disk.
    expect(store.writes).toBe(0);
    expect(store.bytes).toBeNull();
  });

  it("keeps each quality value on its residue through an equal-length replacement", async () => {
    // Every position carries a different quality character, so a re-sliced or
    // shifted block cannot accidentally compare equal.
    const parsed = parseFastq("@read1 sample\nACGTACGT\n+\nABCDEFGH\n", {
      documentId: "fastq-doc",
      revision: 0,
    });
    if (!parsed.ok) throw new Error(parsed.diagnostics[0]?.message ?? "fixture failed");
    const store = new MemoryStore();
    const repository = createDocumentRepository({
      formatId: "fastq",
      store,
      now: () => NOW,
      documentId: parsed.value.documentId,
    });

    const edit = editReplace(parsed.value, { kind: "range", start: 2, end: 5 }, "TGC");
    expect(edit.residues).toBe("ACTGCCGT");
    const saved = await repository.save({
      schemaVersion: SCHEMA_VERSION,
      baseRevision: 1,
      document: { ...parsed.value, revision: 1, residues: edit.residues },
      history: null,
    });
    expect(saved.status).toBe("saved");

    const text = new TextDecoder().decode(store.bytes ?? new Uint8Array());
    expect(text).toBe("@read1 sample\nACTGCCGT\n+\nABCDEFGH\n");

    const reread = parseFastq(text, { documentId: "reread", revision: 0 });
    expect(reread.ok).toBe(true);
    if (!reread.ok) return;
    const quality = reread.value.metadata["fastq"] as { quality?: unknown };
    expect(quality.quality).toBe("ABCDEFGH");
    // The replacement is equal in length, so the quality block is not rewritten:
    // the edited range keeps C/D/E and its neighbours keep B/F by position.
    expect(String(quality.quality).charAt(1)).toBe("B");
    expect(String(quality.quality).slice(2, 5)).toBe("CDE");
    expect(String(quality.quality).charAt(5)).toBe("F");
    expect(String(quality.quality)).toHaveLength(reread.value.residues.length);
  });
});
