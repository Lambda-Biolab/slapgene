import type { Primer, Timestamp } from "@slapgene/core";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { createPrimerLibraryFilePort } from "../../src/main/node-ports";
import type { PrimerLibraryEntry } from "../../src/shared/ipc";
import {
  PRIMER_LIBRARY_FILE_VERSION,
  PRIMER_LIBRARY_LIMITS,
  createPrimerLibrary,
  parsePrimerCsv,
  parsePrimerLibraryFile,
  serializePrimerCsv,
  serializePrimerLibraryFile,
  validatePrimerInput,
  type PrimerLibraryDialogPort,
  type PrimerLibraryFilePort,
  type PrimerLibraryPorts,
} from "../../src/main/primer-library";
import {
  parsePrimerLibraryIdPayload,
  parsePrimerLibraryImportPayload,
  parsePrimerLibraryInput,
  parsePrimerLibraryUpdatePayload,
} from "../../src/main/primer-payload";

const NOW = "2026-01-02T03:04:05.000Z" as Timestamp;

class FakeFiles implements PrimerLibraryFilePort {
  library: string | null = null;
  readonly files = new Map<string, string>();
  failLibraryWrites = false;
  failTextWrites = false;
  failLibraryReads = false;
  libraryWrites = 0;

  readLibrary(): string | null {
    if (this.failLibraryReads) throw new Error("EACCES");
    return this.library;
  }
  writeLibrary(bytes: Uint8Array): void {
    if (this.failLibraryWrites) throw new Error("ENOSPC");
    this.libraryWrites += 1;
    this.library = new TextDecoder().decode(bytes);
  }
  sizeOf(targetPath: string): number | null {
    const text = this.files.get(targetPath);
    return text === undefined ? null : text.length;
  }
  readText(targetPath: string): string {
    const text = this.files.get(targetPath);
    if (text === undefined) throw new Error("ENOENT");
    return text;
  }
  writeText(targetPath: string, text: string): void {
    if (this.failTextWrites) throw new Error("ENOSPC");
    this.files.set(targetPath, text);
  }
}

class FakeDialogs implements PrimerLibraryDialogPort {
  nextOpen: string | null = null;
  nextSave: string | null = null;
  async pickCsvOpenPath(): Promise<string | null> {
    const chosen = this.nextOpen;
    this.nextOpen = null;
    return chosen;
  }
  async pickCsvSavePath(): Promise<string | null> {
    const chosen = this.nextSave;
    this.nextSave = null;
    return chosen;
  }
}

function entry(overrides: Partial<PrimerLibraryEntry> = {}): PrimerLibraryEntry {
  return {
    primerId: "pl-existing",
    name: "T7 forward",
    sequence: "TAATACGACTCACTATAG",
    notes: "sequencing",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function libraryFile(entries: readonly PrimerLibraryEntry[]): string {
  return serializePrimerLibraryFile(entries);
}

function primer(overrides: Partial<Primer> = {}): Primer {
  return {
    id: "doc-primer-1",
    name: "Document primer",
    sequence: "ACGTTGCA",
    notes: "from document",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: NOW,
    metadata: {},
    ...overrides,
  };
}

function setup(
  initial: string | null = null,
  documentIds: readonly string[] = ["doc-1"],
): {
  readonly files: FakeFiles;
  readonly dialogs: FakeDialogs;
  readonly service: ReturnType<typeof createPrimerLibrary>;
} {
  const files = new FakeFiles();
  files.library = initial;
  const dialogs = new FakeDialogs();
  let counter = 0;
  const documents = new Set(documentIds);
  const ports: PrimerLibraryPorts = {
    files,
    dialogs,
    documents: { info: (documentId) => (documents.has(documentId) ? { path: "/x" } : null) },
    ids: { primerId: () => `pl-${String(++counter)}` },
    clock: { now: () => NOW },
  };
  return { files, dialogs, service: createPrimerLibrary(ports) };
}

describe("primer library file validation", () => {
  it("treats a missing file as an empty library and refuses malformed input", () => {
    expect(parsePrimerLibraryFile(null)).toEqual({ ok: true, entries: [] });
    for (const text of [
      "",
      "{",
      JSON.stringify({ schemaVersion: 99, entries: [] }),
      JSON.stringify({ schemaVersion: PRIMER_LIBRARY_FILE_VERSION }),
      JSON.stringify({
        schemaVersion: PRIMER_LIBRARY_FILE_VERSION,
        entries: [{ ...entry(), sequence: "acgt" }],
      }),
      JSON.stringify({
        schemaVersion: PRIMER_LIBRARY_FILE_VERSION,
        entries: [{ ...entry(), extra: "path" }],
      }),
      JSON.stringify({
        schemaVersion: PRIMER_LIBRARY_FILE_VERSION,
        entries: [entry(), entry({ primerId: "pl-2" })],
      }),
    ]) {
      const parsed = parsePrimerLibraryFile(text);
      expect(parsed.ok, text).toBe(false);
    }
  });

  it("round-trips a valid library file byte for byte deterministically", () => {
    const entries = [entry(), entry({ primerId: "pl-2", name: "T3", sequence: "AATTCCGG" })];
    const text = libraryFile(entries);
    expect(serializePrimerLibraryFile(entries)).toBe(text);
    const parsed = parsePrimerLibraryFile(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.entries).toEqual(entries);
  });

  it("validates sequence by name instead of coercing case or ambiguity", () => {
    expect(validatePrimerInput({ name: "x", sequence: "acgt", notes: "" })).toMatchObject({
      ok: false,
      code: "invalid-primer-sequence",
    });
    expect(validatePrimerInput({ name: "x", sequence: "ACGT?", notes: "" })).toMatchObject({
      ok: false,
      code: "invalid-primer-sequence",
    });
    expect(validatePrimerInput({ name: "x", sequence: "ACGTRYSWKMBDHVN", notes: "" }).ok).toBe(
      true,
    );
  });
});

describe("primer library service", () => {
  it("adds a bounded entry through the injected write port and lists it path-free", () => {
    const { files, service } = setup();
    const response = service.add({
      name: "  T7 forward ",
      sequence: "TAATACGACTCACTATAG",
      notes: "",
    });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.entries).toEqual([entry({ primerId: "pl-1", notes: "" })]);
    expect(files.libraryWrites).toBe(1);
    expect(files.library).toBe(libraryFile([entry({ primerId: "pl-1", notes: "" })]));
    expect(JSON.stringify(service.list())).not.toContain("/");
  });

  it("refuses a corrupt library instead of loading an empty one and never overwrites it", () => {
    const corrupt = '{"schemaVersion":1,"entries":[';
    const { files, service } = setup(corrupt);
    const listed = service.list();
    expect(listed).toMatchObject({ ok: false, code: "invalid-library" });
    const added = service.add({ name: "x", sequence: "ACGT", notes: "" });
    expect(added).toMatchObject({ ok: false, code: "invalid-library" });
    expect(files.libraryWrites).toBe(0);
    expect(files.library).toBe(corrupt);
  });

  it("refuses an unreadable library instead of treating it as empty", () => {
    const { files, service } = setup(libraryFile([entry()]));
    files.failLibraryReads = true;
    expect(service.list()).toMatchObject({ ok: false, code: "invalid-library" });
    expect(service.add({ name: "x", sequence: "ACGT", notes: "" })).toMatchObject({
      ok: false,
      code: "invalid-library",
    });
    expect(files.libraryWrites).toBe(0);
  });

  it("reports an atomic write failure and leaves the stored library unchanged", () => {
    const existing = libraryFile([entry()]);
    const { files, service } = setup(existing);
    files.failLibraryWrites = true;
    const response = service.add({ name: "T3", sequence: "AATTCCGG", notes: "" });
    expect(response).toMatchObject({ ok: false, code: "library-failed" });
    expect(files.library).toBe(existing);
    expect(service.list()).toMatchObject({ ok: true, entries: [entry()] });
  });

  it("refuses duplicate names case-insensitively on add and update", () => {
    const existing = entry();
    const { service } = setup(libraryFile([existing]));
    expect(service.add({ name: "t7 FORWARD", sequence: "ACGT", notes: "" })).toMatchObject({
      ok: false,
      code: "duplicate-primer-name",
    });
    const second = entry({ primerId: "pl-2", name: "T3" });
    const files = new FakeFiles();
    files.library = libraryFile([existing, second]);
    const updateService = createPrimerLibrary({
      files,
      dialogs: new FakeDialogs(),
      documents: { info: () => ({ path: "/x" }) },
      ids: { primerId: () => "pl-3" },
      clock: { now: () => NOW },
    });
    expect(
      updateService.update({
        primerId: "pl-2",
        name: "t7 forward",
        sequence: "ACGT",
        notes: "",
      }),
    ).toMatchObject({ ok: false, code: "duplicate-primer-name" });
  });

  it("refuses invalid sequences on add and update, and unknown ids by name", () => {
    const { service } = setup(libraryFile([entry()]));
    expect(service.add({ name: "x", sequence: "acgt", notes: "" })).toMatchObject({
      ok: false,
      code: "invalid-primer-sequence",
    });
    expect(
      service.update({
        primerId: "pl-existing",
        name: "T7 forward",
        sequence: "ACG1",
        notes: "",
      }),
    ).toMatchObject({ ok: false, code: "invalid-primer-sequence" });
    expect(
      service.update({ primerId: "missing", name: "x", sequence: "ACGT", notes: "" }),
    ).toMatchObject({ ok: false, code: "unknown-primer" });
    expect(service.remove({ primerId: "missing" })).toMatchObject({
      ok: false,
      code: "unknown-primer",
    });
  });

  it("edits and deletes while preserving the original creation timestamp", () => {
    const original = entry();
    const later = "2026-02-03T04:05:06.000Z" as Timestamp;
    const { files } = setup(libraryFile([original]));
    const updateService = createPrimerLibrary({
      files,
      dialogs: new FakeDialogs(),
      documents: { info: () => ({ path: "/x" }) },
      ids: { primerId: () => "pl-2" },
      clock: { now: () => later },
    });
    const updated = updateService.update({
      primerId: "pl-existing",
      name: "T7 renamed",
      sequence: "TAATACGACTCACTATAGG",
      notes: "renamed",
    });
    expect(updated).toMatchObject({ ok: true });
    if (updated.ok) {
      expect(updated.entries[0]).toEqual({
        ...original,
        name: "T7 renamed",
        sequence: "TAATACGACTCACTATAGG",
        notes: "renamed",
        updatedAt: later,
      });
    }
    const removed = updateService.remove({ primerId: "pl-existing" });
    expect(removed).toMatchObject({ ok: true, entries: [] });
  });

  it("refuses additions past the entry bound", () => {
    const entries: PrimerLibraryEntry[] = [];
    for (let index = 0; index < PRIMER_LIBRARY_LIMITS.maxEntries; index += 1) {
      entries.push(
        entry({
          primerId: `pl-${String(index)}`,
          name: `primer ${String(index)}`,
          sequence: "ACGT",
        }),
      );
    }
    const { service } = setup(libraryFile(entries));
    expect(service.add({ name: "one more", sequence: "ACGT", notes: "" })).toMatchObject({
      ok: false,
      code: "library-full",
    });
  });

  it("refuses a write that would make the library unreadable on the next load", () => {
    const notes = "x".repeat(PRIMER_LIBRARY_LIMITS.maxNotesLength);
    const entries = Array.from({ length: 83 }, (_, index) =>
      entry({
        primerId: `pl-${String(index)}`,
        name: `primer ${String(index)}`,
        sequence: "ACGT",
        notes,
      }),
    );
    const initial = libraryFile(entries);
    // The starting file must itself be loadable; the next addition is what
    // pushes the serialized library past the reader's 8 MiB bound.
    expect(initial.length).toBeLessThanOrEqual(PRIMER_LIBRARY_LIMITS.maxFileBytes);
    const { files, service } = setup(initial);
    const response = service.add({ name: "one more", sequence: "ACGT", notes });
    expect(response).toMatchObject({ ok: false, code: "library-full" });
    expect(files.library).toBe(initial);
    expect(service.list()).toMatchObject({ ok: true, entries });
  });

  it("imports document primers, skipping names already present", () => {
    const { service } = setup(libraryFile([entry({ name: "Existing" })]));
    const response = service.importFromDocument({
      documentId: "doc-1",
      primers: [
        primer({ id: "p1", name: "Existing", sequence: "ACGT" }),
        primer({ id: "p2", name: "New primer", sequence: "AATTCCGG" }),
        primer({ id: "p3", name: "New primer", sequence: "AATTCCGG" }),
      ],
    });
    expect(response).toMatchObject({ ok: true, added: 1, skipped: 2 });
    if (response.ok) {
      expect(response.entries.map((candidate) => candidate.name)).toEqual([
        "Existing",
        "New primer",
      ]);
    }
    expect(service.importFromDocument({ documentId: "missing", primers: [] })).toMatchObject({
      ok: false,
      code: "unknown-document",
    });
  });

  it("refuses an invalid document primer by name", () => {
    const { service } = setup();
    expect(
      service.importFromDocument({
        documentId: "doc-1",
        primers: [primer({ name: "bad", sequence: "acgt" })],
      }),
    ).toMatchObject({ ok: false, code: "invalid-primer-sequence" });
  });
});

describe("primer CSV export and import", () => {
  it("writes deterministic bytes and round-trips export to import", async () => {
    const { files, dialogs, service } = setup();
    service.add({ name: "T7 forward", sequence: "TAATACGACTCACTATAG", notes: "a, b" });
    service.add({ name: "T3", sequence: "AATTCCGG", notes: 'quote " test' });
    dialogs.nextSave = "/tmp/primers.csv";
    const exported = await service.exportCsv();
    expect(exported).toMatchObject({ ok: true, fileName: "primers.csv", entryCount: 2 });
    const bytes = files.files.get("/tmp/primers.csv");
    expect(bytes).toBe(
      [
        "Name,Sequence,Notes,Added",
        `T7 forward,TAATACGACTCACTATAG,"a, b",${NOW}`,
        `T3,AATTCCGG,"quote "" test",${NOW}`,
        "",
      ].join("\n"),
    );

    const target = setup();
    target.files.files.set("/tmp/import.csv", bytes ?? "");
    target.dialogs.nextOpen = "/tmp/import.csv";
    const imported = await target.service.importCsv();
    expect(imported).toMatchObject({ ok: true, added: 2, skipped: 0 });
    if (imported.ok) {
      expect(
        imported.entries.map(({ name, sequence, notes, createdAt }) => ({
          name,
          sequence,
          notes,
          createdAt,
        })),
      ).toEqual([
        { name: "T7 forward", sequence: "TAATACGACTCACTATAG", notes: "a, b", createdAt: NOW },
        { name: "T3", sequence: "AATTCCGG", notes: 'quote " test', createdAt: NOW },
      ]);
    }
  });

  it("neutralizes spreadsheet formula prefixes on export and round-trips them exactly", async () => {
    const values = ["=cmd", "+cmd", "-cmd", "@cmd", "'=literal"];
    const { files, dialogs, service } = setup();
    for (const value of values) {
      expect(service.add({ name: value, sequence: "ACGT", notes: value })).toMatchObject({
        ok: true,
      });
    }
    dialogs.nextSave = "/tmp/formula.csv";
    expect(await service.exportCsv()).toMatchObject({ ok: true, entryCount: values.length });
    const csv = files.files.get("/tmp/formula.csv");
    expect(csv).toBe(
      [
        "Name,Sequence,Notes,Added",
        `'=cmd,ACGT,'=cmd,${NOW}`,
        `'+cmd,ACGT,'+cmd,${NOW}`,
        `'-cmd,ACGT,'-cmd,${NOW}`,
        `'@cmd,ACGT,'@cmd,${NOW}`,
        `''=literal,ACGT,''=literal,${NOW}`,
        "",
      ].join("\n"),
    );

    const target = setup();
    target.files.files.set("/tmp/formula.csv", csv ?? "");
    target.dialogs.nextOpen = "/tmp/formula.csv";
    const imported = await target.service.importCsv();
    expect(imported).toMatchObject({ ok: true, added: values.length, skipped: 0 });
    if (imported.ok) {
      expect(imported.entries.map(({ name, notes }) => ({ name, notes }))).toEqual(
        values.map((value) => ({ name: value, notes: value })),
      );
    }
  });

  it("parses CRLF rows and quoted commas", () => {
    expect(parsePrimerCsv('Name,Sequence,Notes,Added\r\nA,ACGT,"a, b",\r\n')).toEqual({
      ok: true,
      rows: [{ name: "A", sequence: "ACGT", notes: "a, b", createdAt: null }],
    });
  });

  it("refuses malformed CSV, repeated names and a failed export write", async () => {
    const { files, dialogs, service } = setup();
    files.files.set("/tmp/bad.csv", "Name,Sequence,Notes,Added\nonly,three,columns\n");
    dialogs.nextOpen = "/tmp/bad.csv";
    expect(await service.importCsv()).toMatchObject({ ok: false, code: "invalid-library" });

    files.files.set("/tmp/dup.csv", `Name,Sequence,Notes,Added\nA,ACGT,,${NOW}\na,ACGT,,${NOW}\n`);
    dialogs.nextOpen = "/tmp/dup.csv";
    expect(await service.importCsv()).toMatchObject({
      ok: false,
      code: "duplicate-primer-name",
    });

    const invalidSequence = `Name,Sequence,Notes,Added\nA,acgt,,${NOW}\n`;
    expect(parsePrimerCsv(invalidSequence).ok).toBe(true);
    files.files.set("/tmp/seq.csv", invalidSequence);
    dialogs.nextOpen = "/tmp/seq.csv";
    expect(await service.importCsv()).toMatchObject({
      ok: false,
      code: "invalid-primer-sequence",
    });

    files.failTextWrites = true;
    dialogs.nextSave = "/tmp/out.csv";
    expect(await service.exportCsv()).toMatchObject({ ok: false, code: "library-failed" });
  });

  it("returns a cancelled refusal when no CSV path is chosen", async () => {
    const { service } = setup();
    expect(await service.exportCsv()).toMatchObject({ ok: false, code: "cancelled" });
    expect(await service.importCsv()).toMatchObject({ ok: false, code: "cancelled" });
  });

  it("serializes an empty library as a header-only CSV", () => {
    expect(serializePrimerCsv([])).toBe("Name,Sequence,Notes,Added\n");
  });
});

describe("primer library file port", () => {
  it("treats invalid UTF-8 as a refusal and leaves the bytes untouched", () => {
    const root = mkdtempSync(path.join(tmpdir(), "opengene-r7b-port-"));
    try {
      const target = path.join(root, "primer-library.json");
      const prefix = Buffer.from(
        '{"schemaVersion":1,"entries":[{"primerId":"p","name":"x","sequence":"ACGT","notes":"',
      );
      const suffix = Buffer.from(
        '","createdAt":"2026-01-02T03:04:05.000Z","updatedAt":"2026-01-02T03:04:05.000Z"}]}',
      );
      const bytes = Buffer.concat([prefix, Buffer.from([0xff]), suffix]);
      writeFileSync(target, bytes);
      const service = createPrimerLibrary({
        files: createPrimerLibraryFilePort(root),
        dialogs: new FakeDialogs(),
        documents: { info: () => null },
        ids: { primerId: () => "pl-new" },
        clock: { now: () => NOW },
      });
      expect(service.list()).toMatchObject({ ok: false, code: "invalid-library" });
      expect(service.add({ name: "new", sequence: "ACGT", notes: "" })).toMatchObject({
        ok: false,
        code: "invalid-library",
      });
      expect(readFileSync(target).equals(bytes)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("primer library payload validation", () => {
  it("accepts exactly the documented fields and refuses smuggled keys", () => {
    expect(parsePrimerLibraryInput({ name: "n", sequence: "ACGT", notes: "" }).ok).toBe(true);
    expect(
      parsePrimerLibraryInput({ name: "n", sequence: "ACGT", notes: "", path: "/tmp/x" }),
    ).toMatchObject({ ok: false });
    expect(parsePrimerLibraryIdPayload({ primerId: "pl-1" }).ok).toBe(true);
    expect(parsePrimerLibraryIdPayload({ primerId: "pl 1" })).toMatchObject({ ok: false });
    expect(
      parsePrimerLibraryUpdatePayload({ primerId: "pl-1", name: "n", sequence: "ACGT", notes: "" })
        .ok,
    ).toBe(true);
  });

  it("validates document primers against the canonical contract", () => {
    expect(parsePrimerLibraryImportPayload({ documentId: "doc-1", primers: [primer()] }).ok).toBe(
      true,
    );
    expect(
      parsePrimerLibraryImportPayload({
        documentId: "doc-1",
        primers: [{ ...primer(), sequence: "acgt" }],
      }),
    ).toMatchObject({ ok: false });
  });
});
