import type { MoleculeDocument, Timestamp } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { DOCUMENT_FORMAT_IDS, type DocumentOpenResponse } from "../../src/shared/ipc";
import {
  COLLECTION_FILE_VERSION,
  LIBRARY_LIMITS,
  createDocumentLibrary,
  parseCollectionFile,
  parseRecentFile,
  serializeCollectionFile,
  type CollectionRecord,
  type LibraryFilePort,
  type RecentRecord,
} from "../../src/main/document-library";
import type { DocumentSessionInfo } from "../../src/main/document-service";

const NOW = "2026-01-02T03:04:05.000Z" as Timestamp;

class FakeFiles implements LibraryFilePort {
  collection: string | null = null;
  recent: string | null = null;
  failCollectionWrites = false;
  failRecentWrites = false;
  collectionWrites = 0;
  recentWrites = 0;

  readCollection(): string | null {
    return this.collection;
  }
  writeCollection(text: string): void {
    if (this.failCollectionWrites) throw new Error("ENOSPC");
    this.collectionWrites += 1;
    this.collection = text;
  }
  readRecent(): string | null {
    return this.recent;
  }
  writeRecent(text: string): void {
    if (this.failRecentWrites) throw new Error("ENOSPC");
    this.recentWrites += 1;
    this.recent = text;
  }
}

class FakeDocuments {
  readonly info = new Map<string, DocumentSessionInfo>();
  readonly responses = new Map<string, DocumentOpenResponse>();
  readonly opened: string[] = [];

  infoFor(documentId: string): DocumentSessionInfo | null {
    return this.info.get(documentId) ?? null;
  }

  async openPath(path: string): Promise<DocumentOpenResponse> {
    this.opened.push(path);
    return (
      this.responses.get(path) ?? {
        ok: false,
        code: "file-unreadable",
        message: "missing",
        diagnostics: [],
      }
    );
  }
}

class FakeIds {
  private counter = 0;
  collectionId(): string {
    return `collection-${String(++this.counter)}`;
  }
  recentId(): string {
    return `recent-${String(++this.counter)}`;
  }
}

function document(documentId: string, name: string): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId,
    revision: 0,
    name,
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: "ACGT",
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

function openSuccess(documentId: string, name: string): DocumentOpenResponse {
  return {
    ok: true,
    documentId,
    formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    document: document(documentId, name),
    history: null,
    savedRevision: 0,
    savedHistoryFingerprint: null,
    recovered: false,
    diagnostics: [],
  };
}

interface Harness {
  readonly files: FakeFiles;
  readonly documents: FakeDocuments;
  readonly library: ReturnType<typeof createDocumentLibrary>;
  readonly clock: { tick: () => Timestamp };
}

function harness(): Harness {
  const files = new FakeFiles();
  const documents = new FakeDocuments();
  let ticks = 0;
  const ids = new FakeIds();
  const clock = {
    tick: (): Timestamp => `2026-01-02T03:04:${String(5 + ticks++).padStart(2, "0")}.000Z`,
  };
  return {
    files,
    documents,
    clock,
    library: createDocumentLibrary({
      files,
      documents: {
        info: (documentId) => documents.infoFor(documentId),
        openPath: (path) => documents.openPath(path),
      },
      ids,
      clock: { now: () => clock.tick() },
    }),
  };
}

describe("collection file validation", () => {
  it("drops corrupt, wrong-version and malformed entries instead of trusting them", () => {
    expect(parseCollectionFile(null)).toEqual([]);
    expect(parseCollectionFile("not json")).toEqual([]);
    expect(
      parseCollectionFile(
        JSON.stringify({
          schemaVersion: 99,
          entries: [
            {
              collectionId: "id",
              name: "x",
              formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
              path: "/x.dna",
              addedAt: NOW,
            },
          ],
        }),
      ),
    ).toEqual([]);

    const text = JSON.stringify({
      schemaVersion: COLLECTION_FILE_VERSION,
      entries: [
        {
          collectionId: "bad id with spaces",
          name: "x",
          formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
          path: "/x.dna",
          addedAt: NOW,
        },
        {
          collectionId: "id-1",
          name: "x",
          formatId: "not-a-format",
          path: "/x.dna",
          addedAt: NOW,
        },
        {
          collectionId: "id-2",
          name: "x",
          formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
          path: "/x\u0000.dna",
          addedAt: NOW,
        },
        {
          collectionId: "id-3",
          name: "keep",
          formatId: DOCUMENT_FORMAT_IDS.genbank,
          path: "/keep.gb",
          addedAt: NOW,
        },
      ],
    });
    expect(parseCollectionFile(text)).toHaveLength(1);
    expect(parseCollectionFile(text)[0]?.collectionId).toBe("id-3");
  });

  it("ignores unexpected fields in a persisted entry instead of trusting them", () => {
    const text = JSON.stringify({
      schemaVersion: COLLECTION_FILE_VERSION,
      entries: [
        {
          collectionId: "id-1",
          name: "pUC19",
          formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
          path: "/virtual/pUC19.dna",
          addedAt: NOW,
          documentId: "smuggled-document",
          secret: "hunter2",
        },
      ],
      extra: true,
    });
    const parsed = parseCollectionFile(text);
    expect(parsed).toEqual([
      {
        collectionId: "id-1",
        name: "pUC19",
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
        path: "/virtual/pUC19.dna",
        addedAt: NOW,
      },
    ]);
    expect(parsed[0]).not.toHaveProperty("secret");
  });

  it("serializes only the collection fields and round-trips them", () => {
    const entry: CollectionRecord = {
      collectionId: "id",
      name: "pUC19",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      path: "/virtual/pUC19.dna",
      addedAt: NOW,
    };
    const text = serializeCollectionFile([entry]);
    expect(parseCollectionFile(text)).toEqual([entry]);
    expect(text).not.toContain("secret");
  });
});

describe("collection service", () => {
  it("adds the active document, persists it across a new library instance, and omits paths", () => {
    const test = harness();
    test.documents.info.set("token", {
      path: "/virtual/pUC19.dna",
      name: "pUC19",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });

    expect(test.library.addCurrent({ documentId: "token" })).toEqual({ ok: true });
    const listed = test.library.listCollection();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]).toMatchObject({
      name: "pUC19",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(JSON.stringify(listed)).not.toContain("/virtual");

    const restarted = createDocumentLibrary({
      files: test.files,
      documents: {
        info: () => null,
        openPath: async () => ({
          ok: false,
          code: "file-unreadable",
          message: "missing",
          diagnostics: [],
        }),
      },
      ids: new FakeIds(),
      clock: { now: () => NOW },
    });
    const afterRestart = restarted.listCollection();
    expect(afterRestart.ok).toBe(true);
    if (!afterRestart.ok) return;
    expect(afterRestart.entries).toHaveLength(1);
    expect(afterRestart.entries[0]?.collectionId).toBe(listed.entries[0]?.collectionId);
  });

  it("updates a duplicate path instead of adding a second entry", () => {
    const test = harness();
    test.documents.info.set("token", {
      path: "/virtual/pUC19.dna",
      name: "old name",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(test.library.addCurrent({ documentId: "token" })).toEqual({ ok: true });
    test.documents.info.set("token", {
      path: "/virtual/pUC19.dna",
      name: "new name",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(test.library.addCurrent({ documentId: "token" })).toEqual({ ok: true });
    const listed = test.library.listCollection();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]?.name).toBe("new name");
  });

  it("reports unknown documents, unknown entries and write failures", () => {
    const test = harness();
    expect(test.library.addCurrent({ documentId: "missing" })).toMatchObject({
      ok: false,
      code: "unknown-document",
    });
    expect(test.library.removeFromCollection({ collectionId: "missing" })).toMatchObject({
      ok: false,
      code: "unknown-collection",
    });

    test.documents.info.set("token", {
      path: "/virtual/pUC19.dna",
      name: "pUC19",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    test.files.failCollectionWrites = true;
    expect(test.library.addCurrent({ documentId: "token" })).toMatchObject({
      ok: false,
      code: "library-failed",
    });
  });

  it("opens a collection entry through the same document opener and refreshes its name", async () => {
    const test = harness();
    test.documents.info.set("token", {
      path: "/virtual/pUC19.dna",
      name: "pUC19",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(test.library.addCurrent({ documentId: "token" })).toEqual({ ok: true });
    const listed = test.library.listCollection();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const collectionId = listed.entries[0]?.collectionId;
    if (collectionId === undefined) throw new Error("entry missing");

    test.documents.responses.set("/virtual/pUC19.dna", openSuccess("doc-1", "pUC19 reopened"));
    const opened = await test.library.openCollectionEntry({ collectionId });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.document.name).toBe("pUC19 reopened");
    expect(test.documents.opened).toEqual(["/virtual/pUC19.dna"]);

    const after = test.library.listCollection();
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.entries[0]?.name).toBe("pUC19 reopened");
  });

  it("reports a missing file without dropping the collection entry", async () => {
    const test = harness();
    test.documents.info.set("token", {
      path: "/virtual/gone.dna",
      name: "gone",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(test.library.addCurrent({ documentId: "token" })).toEqual({ ok: true });
    const listed = test.library.listCollection();
    if (!listed.ok) throw new Error("list failed");
    const collectionId = listed.entries[0]?.collectionId;
    if (collectionId === undefined) throw new Error("entry missing");

    const opened = await test.library.openCollectionEntry({ collectionId });
    expect(opened).toMatchObject({ ok: false, code: "file-unreadable" });

    const after = test.library.listCollection();
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.entries).toHaveLength(1);
  });

  it("does not let a removed entry id open a different document", async () => {
    const test = harness();
    test.documents.info.set("token-a", {
      path: "/virtual/a.dna",
      name: "a",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(test.library.addCurrent({ documentId: "token-a" })).toEqual({ ok: true });
    const first = test.library.listCollection();
    if (!first.ok) throw new Error("list failed");
    const removedId = first.entries[0]?.collectionId;
    if (removedId === undefined) throw new Error("entry missing");
    expect(test.library.removeFromCollection({ collectionId: removedId })).toEqual({
      ok: true,
    });

    test.documents.info.set("token-b", {
      path: "/virtual/b.dna",
      name: "b",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(test.library.addCurrent({ documentId: "token-b" })).toEqual({ ok: true });

    const opened = await test.library.openCollectionEntry({ collectionId: removedId });
    expect(opened).toMatchObject({ ok: false, code: "unknown-collection" });
    expect(test.documents.opened).toEqual([]);
  });

  it("stops at the collection entry limit", () => {
    const test = harness();
    for (let index = 0; index < LIBRARY_LIMITS.maxCollectionEntries; index += 1) {
      test.documents.info.set(`token-${String(index)}`, {
        path: `/virtual/file-${String(index)}.dna`,
        name: `file-${String(index)}`,
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      });
      expect(test.library.addCurrent({ documentId: `token-${String(index)}` })).toEqual({
        ok: true,
      });
    }
    test.documents.info.set("overflow", {
      path: "/virtual/overflow.dna",
      name: "overflow",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(test.library.addCurrent({ documentId: "overflow" })).toMatchObject({
      ok: false,
      code: "library-failed",
    });

    const listed = test.library.listCollection();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries).toHaveLength(LIBRARY_LIMITS.maxCollectionEntries);
  });

  it("removes a collection entry", () => {
    const test = harness();
    test.documents.info.set("token", {
      path: "/virtual/pUC19.dna",
      name: "pUC19",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(test.library.addCurrent({ documentId: "token" })).toEqual({ ok: true });
    const listed = test.library.listCollection();
    if (!listed.ok) throw new Error("list failed");
    const collectionId = listed.entries[0]?.collectionId;
    if (collectionId === undefined) throw new Error("entry missing");
    expect(test.library.removeFromCollection({ collectionId })).toEqual({ ok: true });
    const after = test.library.listCollection();
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.entries).toEqual([]);
  });
});

describe("recent file service", () => {
  it("records a separate, deduplicated, bounded list and omits paths", () => {
    const test = harness();
    for (let index = 0; index < LIBRARY_LIMITS.maxRecentEntries + 5; index += 1) {
      test.library.recordRecent({
        path: `/virtual/file-${String(index)}.dna`,
        name: `file-${String(index)}`,
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      });
    }
    const listed = test.library.listRecent();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries).toHaveLength(LIBRARY_LIMITS.maxRecentEntries);
    expect(JSON.stringify(listed)).not.toContain("/virtual");
    expect(test.files.collection).toBeNull();

    test.library.recordRecent({
      path: "/virtual/file-10.dna",
      name: "file-10 updated",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    const after = test.library.listRecent();
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.entries).toHaveLength(LIBRARY_LIMITS.maxRecentEntries);
    expect(after.entries[0]?.name).toBe("file-10 updated");
    expect(after.entries.filter((entry) => entry.name.startsWith("file-10"))).toHaveLength(1);
  });

  it("opens a recent file through the document opener and reports unknown ids", async () => {
    const test = harness();
    test.library.recordRecent({
      path: "/virtual/pUC19.dna",
      name: "pUC19",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    const listed = test.library.listRecent();
    if (!listed.ok) throw new Error("list failed");
    const recentId = listed.entries[0]?.recentId;
    if (recentId === undefined) throw new Error("entry missing");

    test.documents.responses.set("/virtual/pUC19.dna", openSuccess("doc-1", "pUC19"));
    const opened = await test.library.openRecentFile({ recentId });
    expect(opened.ok).toBe(true);
    expect(test.documents.opened).toEqual(["/virtual/pUC19.dna"]);

    expect(await test.library.openRecentFile({ recentId: "missing" })).toMatchObject({
      ok: false,
      code: "unknown-recent",
    });
  });

  it("ignores a failed advisory recent write", () => {
    const test = harness();
    test.files.failRecentWrites = true;
    expect(() =>
      test.library.recordRecent({
        path: "/virtual/pUC19.dna",
        name: "pUC19",
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      }),
    ).not.toThrow();
    expect(test.files.recentWrites).toBe(0);
    expect(test.library.listRecent()).toEqual({ ok: true, entries: [] });
  });

  it("does not fail opening a recent file when the recent write fails", async () => {
    const test = harness();
    test.library.recordRecent({
      path: "/virtual/pUC19.dna",
      name: "pUC19",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    const listed = test.library.listRecent();
    if (!listed.ok) throw new Error("list failed");
    const recentId = listed.entries[0]?.recentId;
    if (recentId === undefined) throw new Error("entry missing");

    test.documents.responses.set("/virtual/pUC19.dna", openSuccess("doc-1", "pUC19"));
    test.files.failRecentWrites = true;
    const opened = await test.library.openRecentFile({ recentId });
    expect(opened).toMatchObject({ ok: true, documentId: "doc-1" });
    expect(test.documents.opened).toEqual(["/virtual/pUC19.dna"]);
    expect(test.files.recentWrites).toBe(1);
  });

  it("parses its own file format, drops malformed entries and ignores extra fields", () => {
    const entry: RecentRecord = {
      recentId: "recent-1",
      name: "pUC19",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      path: "/virtual/pUC19.dna",
      openedAt: NOW,
    };
    const text = `${JSON.stringify({
      schemaVersion: 1,
      entries: [
        { ...entry, pathOverride: "/etc/passwd", secret: "hunter2" },
        { recentId: "bad id", name: "x", formatId: "x", path: "/x", openedAt: NOW },
      ],
    })}\n`;
    const parsed = parseRecentFile(text);
    expect(parsed).toEqual([entry]);
    expect(parsed[0]).not.toHaveProperty("pathOverride");
  });
});
