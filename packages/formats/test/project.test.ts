import { createHash } from "node:crypto";

import { unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import {
  DocumentAuthority,
  EMPTY_DOCUMENT_PROPERTIES,
  appendSnapshotEvent,
  createRootHistory,
  gelDocumentFromDraft,
  type GelDocument,
  type GelLane,
  type HistoryGraph,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";
import {
  createProjectFile,
  historyFingerprint,
  parseGenbank,
  parseSnapGeneDna,
  projectDocumentRecord,
  PROJECT_FORMAT_ID,
  PROJECT_FORMAT_VERSION,
  PROJECT_LIMITS,
  PROJECT_SCHEMA_VERSION,
  readProjectFile,
  setProjectDocumentHybridization,
  writeGenbank,
  writeProjectFile,
  writeSnapGeneDna,
  upsertProjectDocument,
  type ProjectFile,
} from "../src/index.js";
import {
  appendCommentWithFakeEocd,
  duplicateFirstCentralEntry,
  dnaDocument,
  fixtureBytes,
  fixedClock,
  genbankDocument,
  historyClock,
  insertZip64LocatorComment,
  LATER,
  NOW,
  patchEntryCompressedSize,
  patchEntryUncompressedSize,
  replaceEntry,
  rootHistory,
  savePointFor,
  twoEventHistory,
  unknownEntry,
} from "./helpers/project.js";

function fixtureHash(name: "dna" | "genbank" | "legacyProject"): string {
  return createHash("sha256").update(fixtureBytes(name)).digest("hex");
}

/** Element at `index`, with a clear failure when the collection is short. */
function atOrThrow<T>(items: readonly T[], index: number, message: string): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(message);
  }
  return item;
}

/** A required value, with a clear failure when it is null. */
function requireNonNull<T>(value: T | null, message: string): T {
  if (value === null) {
    throw new Error(message);
  }
  return value;
}

/** Assert a discriminated result is the success arm and narrow it. */
function expectOk<T extends { readonly ok: boolean }>(value: T): Extract<T, { readonly ok: true }> {
  expect(value.ok).toBe(true);
  if (!value.ok) {
    throw new Error("expected a successful result");
  }
  return value as Extract<T, { readonly ok: true }>;
}

function roundTrip(file: ProjectFile, clock = fixedClock()): ProjectFile {
  const written = writeProjectFile(file, clock);
  expect(written.ok).toBe(true);
  if (!written.ok) {
    throw new Error(written.diagnostics.map((entry) => entry.message).join("; "));
  }
  const read = readProjectFile(written.value);
  expect(read.ok).toBe(true);
  if (!read.ok) {
    throw new Error(read.diagnostics.map((entry) => entry.message).join("; "));
  }
  return read.value;
}

describe("project container fixtures", () => {
  it("keeps the three hash-gated fixtures byte-identical", () => {
    expect(fixtureHash("dna")).toBe(
      "634fdb3512ee125895ab6f44abd9a69f6e82ded4089ceb6069c469357efab1ba",
    );
    expect(fixtureHash("genbank")).toBe(
      "5f2ebaec280136bf8b7198a72b7c6e9526a929db2c521bcedc6f452bacc25f9e",
    );
    expect(fixtureHash("legacyProject")).toBe(
      "02278b4f8760432adf750281686e28837359631fcfcb6a18f40010aab3c57108",
    );
  });

  it("round-trips the real SnapGene fixture through the container and codec", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      {
        projectId: "project-fixtures",
        documents: [
          {
            document,
            history: rootHistory(document),
            savePoint: savePointFor(document, NOW, rootHistory(document)),
          },
        ],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const read = roundTrip(created.value);
    const record = read.documents[0];
    expect(record?.document).toEqual(document);
    expect(record?.history).toEqual(rootHistory(document));
    expect(record?.savePoint).toEqual(savePointFor(document, NOW, rootHistory(document)));

    const encoded = writeSnapGeneDna(record?.document as typeof document);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) {
      return;
    }
    const reparsed = parseSnapGeneDna(encoded.value, {
      documentId: document.documentId,
      revision: document.revision,
      name: document.name,
    });
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) {
      return;
    }
    expect(reparsed.value).toEqual(document);
  });

  it("preserves optional strain and primer phosphorylation metadata in the container", () => {
    const document = dnaDocument();
    const primer: Primer = {
      id: "primer:phosphorylated",
      name: "phosphorylated forward",
      sequence: document.residues.slice(0, 20),
      notes: "",
      color: null,
      phosphorylated5Prime: true,
      dateAdded: null,
      metadata: {
        snapgene: { bindingSite: { location: "0-19", boundStrand: "0" } },
      },
    };
    const enriched: MoleculeDocument = {
      ...document,
      metadata: {
        ...document.metadata,
        properties: {
          ...EMPTY_DOCUMENT_PROPERTIES,
          strain: "BW25113",
        },
      },
      primers: [...document.primers, primer],
    };
    const created = createProjectFile(
      {
        projectId: "project-optional-metadata",
        documents: [
          {
            document: enriched,
            history: rootHistory(enriched),
            savePoint: savePointFor(enriched, NOW, rootHistory(enriched)),
          },
        ],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const read = roundTrip(created.value);
    const stored = read.documents[0]?.document as MoleculeDocument | undefined;
    expect(stored).toEqual(enriched);
    const properties = (stored?.metadata as Record<string, unknown>)["properties"] as
      | { readonly strain?: string }
      | undefined;
    expect(properties?.strain).toBe("BW25113");
    expect(stored?.primers.at(-1)?.phosphorylated5Prime).toBe(true);
  });

  it("round-trips the real GenBank fixture through the container and codec", () => {
    const document = genbankDocument();
    const created = createProjectFile(
      { projectId: "project-fixtures", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const read = roundTrip(created.value);
    const restored = read.documents[0]?.document;
    expect(restored).toEqual(document);
    const encoded = writeGenbank(restored as typeof document);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) {
      return;
    }
    const reparsed = parseGenbank(encoded.value, {
      documentId: document.documentId,
      revision: document.revision,
      name: document.name,
    });
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) {
      return;
    }
    expect(reparsed.value).toEqual(document);
  });
});

describe("project container multi-document state", () => {
  it("round-trips two documents, History, save points, legacy payloads and unknown entries", () => {
    const first = dnaDocument("doc-a");
    const second = genbankDocument("doc-b");
    const { history, current } = twoEventHistory(first);
    const legacy = {
      source: "opengene-v1",
      documentName: "doc-a",
      annotations: { note: "preserved" },
    };
    const unknown = unknownEntry("future/feature.bin", new Uint8Array([1, 2, 3, 4]));
    const created = createProjectFile(
      {
        projectId: "project-multi",
        documents: [
          {
            document: current,
            history,
            savePoint: savePointFor(current, NOW, history),
            legacy,
          },
          {
            document: second,
            savePoint: savePointFor(second),
          },
        ],
        unknownEntries: [unknown],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    expect(created.value.manifest.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(created.value.manifest.formatVersion).toBe(PROJECT_FORMAT_VERSION);
    expect(created.value.documents).toHaveLength(2);

    const read = roundTrip(created.value);
    const firstRecord = atOrThrow(read.documents, 0, "expected the first document");
    const secondRecord = atOrThrow(read.documents, 1, "expected the second document");
    const unknownRecord = atOrThrow(read.unknownEntries, 0, "expected the unknown entry");
    expect(firstRecord.document).toEqual(current);
    expect(firstRecord.history).toEqual(history);
    expect(firstRecord.savePoint).toEqual(savePointFor(current, NOW, history));
    expect(firstRecord.legacy).toEqual(legacy);
    expect(secondRecord.document).toEqual(second);
    expect(read.unknownEntries).toHaveLength(1);
    expect(unknownRecord.path).toBe("future/feature.bin");
    expect([...unknownRecord.bytes]).toEqual([1, 2, 3, 4]);
    expect(projectDocumentRecord(read, "doc-b")?.document).toEqual(second);

    const rewritten = roundTrip(read);
    expect(rewritten.unknownEntries).toHaveLength(1);
    expect(projectDocumentRecord(rewritten, "doc-a")?.history).toEqual(history);
  });

  it("writes byte-identical containers for the same file and clock", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-deterministic", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const left = writeProjectFile(created.value, fixedClock());
    const right = writeProjectFile(created.value, fixedClock());
    expect(left.ok && right.ok).toBe(true);
    if (!left.ok || !right.ok) {
      return;
    }
    expect(Buffer.from(left.value).toString("hex")).toBe(Buffer.from(right.value).toString("hex"));
    expect(Buffer.from(left.value)).toEqual(Buffer.from(right.value));

    const later = writeProjectFile(created.value, fixedClock(LATER));
    expect(later.ok).toBe(true);
    if (!later.ok) {
      return;
    }
    expect(Buffer.from(later.value).equals(Buffer.from(left.value))).toBe(false);
  });

  it("writes byte-identical containers in different local timezones", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-timezone", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const originalTimezone = process.env["TZ"];
    try {
      for (const timestamp of [
        NOW,
        "2026-03-08T09:00:00.000Z",
        "2026-11-01T05:30:00.000Z",
      ] as const) {
        process.env["TZ"] = "UTC";
        const utc = writeProjectFile(created.value, fixedClock(timestamp));
        process.env["TZ"] = "Asia/Tokyo";
        const tokyo = writeProjectFile(created.value, fixedClock(timestamp));
        process.env["TZ"] = "America/New_York";
        const newYork = writeProjectFile(created.value, fixedClock(timestamp));
        expect(utc.ok && tokyo.ok && newYork.ok).toBe(true);
        if (!utc.ok || !tokyo.ok || !newYork.ok) {
          return;
        }
        expect(Buffer.from(tokyo.value).equals(Buffer.from(utc.value))).toBe(true);
        expect(Buffer.from(newYork.value).equals(Buffer.from(utc.value))).toBe(true);
      }
    } finally {
      if (originalTimezone === undefined) {
        delete process.env["TZ"];
      } else {
        process.env["TZ"] = originalTimezone;
      }
    }
  });

  it("rejects an unsafe unknown entry path", () => {
    const document = dnaDocument();
    for (const path of [
      "../escape.bin",
      "/absolute.bin",
      "C:/absolute.bin",
      "C:relative.bin",
      "windows\\escape.bin",
      "a/../escape.bin",
      "a/./escape.bin",
    ]) {
      const created = createProjectFile(
        {
          projectId: "project-unsafe",
          documents: [{ document }],
          unknownEntries: [unknownEntry(path, new Uint8Array([1]))],
        },
        fixedClock(),
      );
      expect(created.ok, path).toBe(false);
      if (created.ok) {
        continue;
      }
      expect(
        created.diagnostics.some((entry) => entry.code === "codec.project.unsafe-entry"),
        path,
      ).toBe(true);
    }
  });
});

describe("project container negative cases", () => {
  function validContainer(): Uint8Array {
    const document = dnaDocument();
    const created = createProjectFile(
      {
        projectId: "project-negative",
        documents: [{ document, history: rootHistory(document) }],
        unknownEntries: [unknownEntry("future/data.bin", new Uint8Array([9, 8, 7]))],
      },
      fixedClock(),
    );
    if (!created.ok) {
      throw new Error("Fixture project failed to build");
    }
    const written = writeProjectFile(created.value, fixedClock());
    if (!written.ok) {
      throw new Error("Fixture project failed to write");
    }
    return written.value;
  }

  it("rejects a truncated container", () => {
    const bytes = validContainer();
    const result = readProjectFile(bytes.subarray(0, bytes.length - 10));
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.some((entry) => entry.code === "codec.project.unreadable")).toBe(
      true,
    );
  });

  it("rejects a duplicated central-directory entry", () => {
    const result = readProjectFile(duplicateFirstCentralEntry(validContainer()));
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.some((entry) => entry.code === "codec.project.duplicate-entry")).toBe(
      true,
    );
  });

  it("rejects an oversized entry before decompression", () => {
    const result = readProjectFile(
      patchEntryUncompressedSize(
        validContainer(),
        "documents/dna-doc.json",
        PROJECT_LIMITS.maxEntryBytes + 1,
      ),
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.some((entry) => entry.code === "codec.project.entry-too-large")).toBe(
      true,
    );
  });

  it("rejects a compression-ratio bomb", () => {
    const document = dnaDocument();
    const zeros = new Uint8Array(4 * 1024 * 1024);
    const created = createProjectFile(
      {
        projectId: "project-bomb",
        documents: [{ document }],
        unknownEntries: [unknownEntry("future/zeros.bin", zeros)],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const written = writeProjectFile(created.value, fixedClock());
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const result = readProjectFile(written.value);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(
      result.diagnostics.some((entry) => entry.code === "codec.project.compression-ratio"),
    ).toBe(true);
  });

  it("rejects a declared expansion with no compressed bytes", () => {
    const document = dnaDocument();
    const zeros = new Uint8Array(4 * 1024 * 1024);
    const created = createProjectFile(
      {
        projectId: "project-zero-compressed",
        documents: [{ document }],
        unknownEntries: [unknownEntry("future/zeros.bin", zeros)],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const written = writeProjectFile(created.value, fixedClock());
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const result = readProjectFile(patchEntryCompressedSize(written.value, "future/zeros.bin", 0));
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(
      result.diagnostics.some((entry) => entry.code === "codec.project.compression-ratio"),
    ).toBe(true);
  });

  it("rejects an oversized manifest declaration before decompression", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-manifest-limit", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const written = writeProjectFile(created.value, fixedClock());
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const oversizedManifest = new Uint8Array(PROJECT_LIMITS.maxManifestBytes + 1);
    const patched = replaceEntry(written.value, "manifest.json", oversizedManifest);
    const result = readProjectFile(patched);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(
      result.diagnostics.some((entry) => entry.code === "codec.project.manifest-too-large"),
    ).toBe(true);
  });

  it("rejects a ZIP64 locator hidden in a central-directory comment", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-zip64", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const written = writeProjectFile(created.value, fixedClock());
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const result = readProjectFile(insertZip64LocatorComment(written.value));
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(
      result.diagnostics.some((entry) => entry.code === "codec.project.zip64-unsupported"),
    ).toBe(true);
  });

  it("rejects an end-of-central-directory signature hidden in the comment", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-fake-eocd", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const written = writeProjectFile(created.value, fixedClock());
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const result = readProjectFile(appendCommentWithFakeEocd(written.value));
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(
      result.diagnostics.some(
        (entry) => entry.code === "codec.project.unreadable" && entry.message.includes("comment"),
      ),
    ).toBe(true);
  });

  it("rejects an unknown entry named __proto__", () => {
    const created = createProjectFile(
      {
        projectId: "project-prototype",
        documents: [{ document: dnaDocument() }],
        unknownEntries: [unknownEntry("__proto__", new Uint8Array([1]))],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(created.diagnostics.some((entry) => entry.code === "codec.project.unsafe-entry")).toBe(
      true,
    );
  });

  it("rejects a project that would write more entries than the reader accepts", () => {
    const unknownEntries = Array.from({ length: PROJECT_LIMITS.maxEntries }, (_unused, index) =>
      unknownEntry(`future/${String(index)}.bin`, new Uint8Array([1])),
    );
    const created = createProjectFile(
      {
        projectId: "project-entry-count",
        documents: [{ document: dnaDocument() }],
        unknownEntries,
      },
      fixedClock(),
    );
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(
      created.diagnostics.some((entry) => entry.code === "codec.project.too-many-entries"),
    ).toBe(true);
  });

  it("rejects a wrong manifest schema version", () => {
    const bytes = validContainer();
    const entries = readProjectFile(bytes);
    expect(entries.ok).toBe(true);
    if (!entries.ok) {
      return;
    }
    const manifest = JSON.parse(
      new TextDecoder().decode(unzipSync(bytes)["manifest.json"]),
    ) as Record<string, unknown>;
    manifest["schemaVersion"] = 2;
    const patched = replaceEntry(
      bytes,
      "manifest.json",
      new TextEncoder().encode(JSON.stringify(manifest)),
    );
    const result = readProjectFile(patched);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.some((entry) => entry.path.includes("schemaVersion"))).toBe(true);
  });

  it("refuses a project that carries a v1 History graph instead of migrating it", () => {
    const bytes = validContainer();
    const legacyHistory = { ...rootHistory(dnaDocument()), schemaVersion: 1 };
    const patched = replaceEntry(
      bytes,
      "history/dna-doc.json",
      new TextEncoder().encode(JSON.stringify(legacyHistory)),
    );
    const result = readProjectFile(patched);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.some((entry) => entry.code === "schema.unsupported-version")).toBe(
      true,
    );
  });

  it("refuses to create a project from a v1 History graph", () => {
    const document = dnaDocument();
    const legacyHistory = {
      ...rootHistory(document),
      schemaVersion: 1,
    } as unknown as HistoryGraph;
    const created = createProjectFile(
      {
        projectId: "project-v1-history",
        documents: [{ document, history: legacyHistory }],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(created.diagnostics.some((entry) => entry.code === "schema.unsupported-version")).toBe(
      true,
    );
  });

  it("rejects a manifest that points at a missing entry", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-missing", documents: [{ document }] },
      fixedClock(),
    );
    if (!created.ok) {
      throw new Error("Fixture project failed to build");
    }
    const written = writeProjectFile(created.value, fixedClock());
    if (!written.ok) {
      throw new Error("Fixture project failed to write");
    }
    const entries = unzipSync(written.value);
    delete entries["documents/dna-doc.json"];
    const zippable = Object.create(null) as Record<string, [Uint8Array, { mtime: Date }]>;
    for (const key of Object.keys(entries)) {
      zippable[key] = [entries[key] as Uint8Array, { mtime: new Date(NOW) }];
    }
    const result = readProjectFile(zipSync(zippable, { level: 6 }));
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.diagnostics.some((entry) => entry.code === "codec.project.missing-entry")).toBe(
      true,
    );
  });
});

describe("project manifest validation", () => {
  it("rejects a document whose revision disagrees with the manifest", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-revision", documents: [{ document }] },
      fixedClock(),
    );
    if (!created.ok) {
      throw new Error("Fixture project failed to build");
    }
    const mutated: ProjectFile = {
      ...created.value,
      manifest: {
        ...created.value.manifest,
        documents: created.value.manifest.documents.map((entry) => ({
          ...entry,
          revision: entry.revision + 1,
        })),
      },
    };
    const written = writeProjectFile(mutated, fixedClock());
    expect(written.ok).toBe(false);
  });

  it("rejects a save point that does not match its document", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      {
        projectId: "project-savepoint",
        documents: [
          {
            document,
            savePoint: { ...savePointFor(document), revision: 7 },
          },
        ],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(
      created.diagnostics.some(
        (entry) => entry.code === "codec.project.savepoint-revision-mismatch",
      ),
    ).toBe(true);
  });

  it("rejects a save point whose History fingerprint disagrees with History", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      {
        projectId: "project-savepoint-fingerprint",
        documents: [
          {
            document,
            history: rootHistory(document),
            savePoint: savePointFor(document),
          },
        ],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(false);
    if (created.ok) {
      return;
    }
    expect(
      created.diagnostics.some(
        (entry) => entry.code === "codec.project.savepoint-history-fingerprint-mismatch",
      ),
    ).toBe(true);
  });

  it("derives the runtime save-point History fingerprint on load without a new manifest field", () => {
    const document = dnaDocument();
    const history = rootHistory(document);
    const created = createProjectFile(
      { projectId: "project-derived", documents: [{ document, history }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.documents[0]?.savePoint?.historyFingerprint).toBe(
      historyFingerprint(history),
    );
    const written = writeProjectFile(created.value, fixedClock());
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    const entries = unzipSync(written.value);
    const manifestText = new TextDecoder().decode(entries["manifest.json"]);
    expect(manifestText).not.toContain("historyFingerprint");
    const savePointText = new TextDecoder().decode(entries["savepoints/dna-doc.json"]);
    expect(savePointText).not.toContain("historyFingerprint");
    const read = readProjectFile(written.value);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.documents[0]?.savePoint?.historyFingerprint).toBe(
      historyFingerprint(history),
    );
  });
});

const GEL_MARKER_LANE: GelLane = {
  id: "lane-marker",
  kind: "marker",
  label: "1 kb ladder",
  source: null,
  mode: "uncut",
  enzymes: [],
};

const GEL_SAMPLE_LANE: GelLane = {
  id: "lane-sample-1",
  kind: "sample",
  label: "pUC19",
  source: { name: "pUC19", residues: "GAATTCGGATCC", topology: "circular" },
  mode: "digest",
  enzymes: ["EcoRI"],
};

function gelDocument(): GelDocument {
  return gelDocumentFromDraft({
    documentId: "gel-doc",
    name: "Test gel",
    lanes: [GEL_MARKER_LANE, GEL_SAMPLE_LANE],
    markerLadderId: "1 kb ladder",
    agarosePercent: 0.8,
    buffer: "TBE",
  });
}

describe("project History physical removal", () => {
  it("physically removes trimmed History events and removed-only snapshots from the written bytes", () => {
    const marker = "REMOVED_ONLY_HISTORY_MARKER_9c4f2a";
    const base = dnaDocument("physical-removal-doc", 0);
    const removedOnlyDocument: MoleculeDocument = {
      ...base,
      revision: 1,
      name: marker,
      features: base.features.map((feature, index) =>
        index === 0 ? { ...feature, name: `${marker}-feature` } : feature,
      ),
    };
    const currentDocument: MoleculeDocument = {
      ...base,
      revision: 2,
      name: "physical-removal current",
    };
    const clock = historyClock();
    const root = createRootHistory(base, clock);
    const removedOperation = {
      kind: "set-methylation" as const,
      flags: { dam: true, dcm: false, ecoki: false },
    };
    const withRemovedEvent = appendSnapshotEvent(root, {
      inputDocument: base,
      outputDocument: removedOnlyDocument,
      label: `Removed operation ${marker}`,
      parameters: { marker },
      operation: removedOperation,
      clock,
    });
    const history = appendSnapshotEvent(withRemovedEvent, {
      inputDocument: removedOnlyDocument,
      outputDocument: currentDocument,
      label: "Current edit",
      parameters: {},
      operation: removedOperation,
      clock,
    });
    const removedEvent = atOrThrow(history.events, 1, "expected the removed event");
    const removedState = atOrThrow(withRemovedEvent.states, 1, "expected the removed state");
    const created = expectOk(
      createProjectFile(
        {
          projectId: "project-physical-removal",
          documents: [
            {
              document: currentDocument,
              history,
              savePoint: savePointFor(currentDocument, NOW, history),
            },
          ],
        },
        fixedClock(),
      ),
    );
    const preWrite = expectOk(writeProjectFile(created.value, fixedClock()));
    const preBytes = preWrite.value;
    const decodeEntries = (bytes: Uint8Array): readonly string[] =>
      Object.values(unzipSync(bytes)).map((entry) => new TextDecoder().decode(entry));
    expect(decodeEntries(preBytes).join("\n")).toContain(marker);
    expect(decodeEntries(preBytes).join("\n")).toContain(removedEvent.id);
    expect(decodeEntries(preBytes).join("\n")).toContain(removedState.stateId);

    const authority = expectOk(DocumentAuthority.create([{ document: currentDocument, history }]));
    const trimmedResult = expectOk(
      authority.value.trimHistoryByDepth(currentDocument.documentId, 0),
    );
    const trimmedHistory = requireNonNull(trimmedResult.value, "expected trimmed History");
    expect(trimmedHistory.events.map((event) => event.id)).toEqual([history.currentEventId]);
    expect(trimmedHistory.events.some((event) => event.id === removedEvent.id)).toBe(false);
    expect(trimmedHistory.states.some((state) => state.stateId === removedState.stateId)).toBe(
      false,
    );

    const preRead = expectOk(readProjectFile(preBytes));
    const upserted = expectOk(
      upsertProjectDocument(
        preRead.value,
        {
          document: currentDocument,
          history: trimmedHistory,
          savePoint: savePointFor(currentDocument, LATER, trimmedHistory),
        },
        "project-physical-removal",
        fixedClock(LATER),
      ),
    );
    const postWrite = expectOk(writeProjectFile(upserted.value, fixedClock(LATER)));
    const postBytes = postWrite.value;
    const postEntriesText = decodeEntries(postBytes).join("\n");
    expect(postEntriesText).not.toContain(marker);
    expect(postEntriesText).not.toContain(removedEvent.id);
    expect(postEntriesText).not.toContain(removedState.stateId);
    expect(new TextDecoder("latin1").decode(postBytes)).not.toContain(marker);
    expect(createHash("sha256").update(postBytes).digest("hex")).not.toBe(
      createHash("sha256").update(preBytes).digest("hex"),
    );

    const postRead = expectOk(readProjectFile(postBytes));
    const postRecord = projectDocumentRecord(postRead.value, currentDocument.documentId);
    expect(postRecord?.document).toEqual(currentDocument);
    expect(postRecord?.history).toEqual(trimmedHistory);
    expect(postRecord?.savePoint?.historyFingerprint).toBe(historyFingerprint(trimmedHistory));
    expect(JSON.stringify(postRead.value)).not.toContain(marker);
    expect(JSON.stringify(postRead.value)).not.toContain(removedEvent.id);
    expect(JSON.stringify(postRead.value)).not.toContain(removedState.stateId);
  });
});

describe("project document kinds", () => {
  it("writes a molecule manifest entry with the default kind", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-kinds", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const entry = created.value.manifest.documents[0];
    expect(entry?.kind).toBe("molecule");
    expect(entry?.documentPath).toBe("documents/dna-doc.json");
    expect(entry?.historyPath).toBeNull();

    const read = roundTrip(created.value);
    expect(read.documents[0]?.document).toEqual(document);
    expect(read.manifest.documents[0]?.kind).toBe("molecule");
  });

  it("round-trips a gel under the gels entry namespace without History or save point", () => {
    const document = gelDocument();
    const created = createProjectFile(
      { projectId: "project-gel", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const entry = atOrThrow(created.value.manifest.documents, 0, "expected the manifest entry");
    expect(entry.kind).toBe("gel");
    expect(entry.documentPath).toBe("gels/gel-doc.json");
    expect(entry.historyPath).toBeNull();
    expect(entry.savePointPath).toBeNull();
    expect(entry.legacyPath).toBeNull();

    const written = writeProjectFile(created.value, fixedClock());
    expect(written.ok).toBe(true);
    if (!written.ok) return;
    const entries = unzipSync(written.value);
    expect(Object.keys(entries).sort()).toEqual(["gels/gel-doc.json", "manifest.json"]);

    const read = roundTrip(created.value);
    const record = requireNonNull(
      projectDocumentRecord(read, "gel-doc"),
      "expected the gel document record",
    );
    expect(record.document).toEqual(document);
    expect(record.history).toBeNull();
    expect(record.savePoint).toBeNull();
    expect(record.legacy).toBeNull();
  });

  it("keeps a molecule and a gel side by side in one container", () => {
    const molecule = dnaDocument();
    const gel = gelDocument();
    const created = createProjectFile(
      {
        projectId: "project-mixed",
        documents: [
          {
            document: molecule,
            history: rootHistory(molecule),
            savePoint: savePointFor(molecule, NOW, rootHistory(molecule)),
          },
          { document: gel },
        ],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.manifest.documents.map((entry) => entry.kind)).toEqual([
      "molecule",
      "gel",
    ]);

    const read = roundTrip(created.value);
    expect(read.documents[0]?.document).toEqual(molecule);
    expect(read.documents[1]?.document).toEqual(gel);
    expect(projectDocumentRecord(read, "gel-doc")?.savePoint).toBeNull();
  });

  it("preserves a molecule's History and save point when a gel is upserted beside it", () => {
    const molecule = dnaDocument();
    const history = rootHistory(molecule);
    const savePoint = savePointFor(molecule, NOW, history);
    const created = createProjectFile(
      {
        projectId: "project-mixed-upsert",
        documents: [{ document: molecule, history, savePoint }],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const upserted = upsertProjectDocument(
      created.value,
      { document: gelDocument() },
      "project-mixed-upsert",
      fixedClock(),
    );
    expect(upserted.ok).toBe(true);
    if (!upserted.ok) return;
    const moleculeRecord = projectDocumentRecord(upserted.value, molecule.documentId);
    expect(moleculeRecord?.document).toEqual(molecule);
    expect(moleculeRecord?.history).toEqual(history);
    expect(moleculeRecord?.savePoint).toEqual(savePoint);
    expect(projectDocumentRecord(upserted.value, "gel-doc")?.history).toBeNull();
  });

  it("loads a project whose manifest predates the kind field", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-legacy-kind", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const written = writeProjectFile(created.value, fixedClock());
    expect(written.ok).toBe(true);
    if (!written.ok) return;

    const manifest = JSON.parse(
      new TextDecoder().decode(unzipSync(written.value)["manifest.json"]),
    ) as { documents: Array<Record<string, unknown>> };
    for (const entry of manifest.documents) delete entry["kind"];
    const patched = replaceEntry(
      written.value,
      "manifest.json",
      new TextEncoder().encode(JSON.stringify(manifest)),
    );

    const read = readProjectFile(patched);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const manifestEntry = atOrThrow(
      read.value.manifest.documents,
      0,
      "expected the manifest entry",
    );
    const loadedRecord = atOrThrow(read.value.documents, 0, "expected the loaded document");
    expect(manifestEntry.kind).toBe("molecule");
    expect(loadedRecord.document).toEqual(document);

    // Re-saving only adds the default field; the document payload is unchanged.
    const rewritten = writeProjectFile(read.value, fixedClock());
    expect(rewritten.ok).toBe(true);
    if (!rewritten.ok) return;
    const reread = readProjectFile(rewritten.value);
    expect(reread.ok).toBe(true);
    if (!reread.ok) return;
    const savedEntry = atOrThrow(reread.value.manifest.documents, 0, "expected the manifest entry");
    const rereadRecord = atOrThrow(reread.value.documents, 0, "expected the loaded document");
    expect(savedEntry.kind).toBe("molecule");
    expect(rereadRecord.document).toEqual(document);
  });

  it("refuses a gel that carries a save point or History", () => {
    const document = gelDocument();
    const created = createProjectFile(
      {
        projectId: "project-gel-extra",
        documents: [
          {
            document,
            savePoint: {
              documentId: document.documentId,
              revision: document.revision,
              historyFingerprint: null,
              savedAt: NOW,
              formatId: PROJECT_FORMAT_ID,
            },
          },
        ],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(false);
    if (created.ok) return;
    expect(
      created.diagnostics.some((entry) => entry.code === "codec.project.gel-extra-entry"),
    ).toBe(true);
  });

  it("refuses an upserted gel that carries a save point instead of dropping it", () => {
    const molecule = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-upsert-gel", documents: [{ document: molecule }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const document = gelDocument();
    const upserted = upsertProjectDocument(
      created.value,
      {
        document,
        savePoint: {
          documentId: document.documentId,
          revision: document.revision,
          historyFingerprint: null,
          savedAt: NOW,
          formatId: PROJECT_FORMAT_ID,
        },
      },
      "project-upsert-gel",
      fixedClock(),
    );
    expect(upserted.ok).toBe(false);
    if (upserted.ok) return;
    expect(
      upserted.diagnostics.some((entry) => entry.code === "codec.project.gel-extra-entry"),
    ).toBe(true);
  });
});

describe("project document hybridization policy", () => {
  const policy = {
    mismatchPolicy: "single-isolated" as const,
    minimumAnnealedBases: 14,
    minimumTmCelsius: null,
  };

  function assertOk<T extends { readonly ok: boolean }>(
    value: T,
  ): asserts value is Extract<T, { readonly ok: true }> {
    expect(value.ok).toBe(true);
  }

  function expectAbsent(value: unknown): void {
    expect(value === null || value === undefined).toBe(true);
  }

  it("stores and clears a policy without touching the document or its History", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-policy", documents: [{ document }] },
      fixedClock(),
    );
    assertOk(created);
    expect(created.value.manifest.documents[0]).not.toHaveProperty("hybridization");
    expectAbsent(created.value.documents[0]?.hybridization);
    const originalSavePoint = created.value.documents[0]?.savePoint ?? null;

    const stored = setProjectDocumentHybridization(created.value, document.documentId, policy);
    assertOk(stored);
    const record = atOrThrow(stored.value.documents, 0, "expected the document record");
    expect(record.hybridization).toEqual(policy);
    expect(record.document).toEqual(document);
    expect(record.history).toBeNull();
    expect(record.savePoint).toEqual(originalSavePoint);
    expect(stored.value.manifest.documents[0]?.hybridization).toEqual(policy);

    const read = roundTrip(stored.value);
    expect(projectDocumentRecord(read, document.documentId)?.hybridization).toEqual(policy);
    expect(read.documents[0]?.document.revision).toBe(document.revision);

    const cleared = setProjectDocumentHybridization(read, document.documentId, null);
    assertOk(cleared);
    expectAbsent(cleared.value.documents[0]?.hybridization);
    expect(cleared.value.manifest.documents[0]).not.toHaveProperty("hybridization");
    expect(cleared.value.documents[0]?.document).toEqual(document);
  });

  it("preserves the policy when a later document save omits it", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-policy-save", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const stored = setProjectDocumentHybridization(created.value, document.documentId, policy);
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;

    const revised = { ...document, revision: document.revision + 1 };
    const saved = upsertProjectDocument(
      stored.value,
      { document: revised },
      "project-policy-save",
      fixedClock(),
    );
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.value.documents[0]?.document.revision).toBe(revised.revision);
    expect(saved.value.documents[0]?.hybridization).toEqual(policy);
  });

  it("refuses a policy on a gel document", () => {
    const document = gelDocument();
    const created = createProjectFile(
      { projectId: "project-policy-gel", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const stored = setProjectDocumentHybridization(created.value, document.documentId, policy);
    expect(stored.ok).toBe(false);
    if (stored.ok) return;
    expect(stored.diagnostics).toEqual([
      expect.objectContaining({ code: "codec.project.gel-extra-entry" }),
    ]);
  });

  it("refuses a policy supplied while creating a gel record", () => {
    const document = gelDocument();
    const created = createProjectFile(
      {
        projectId: "project-policy-gel-create",
        documents: [{ document, hybridization: policy }],
      },
      fixedClock(),
    );
    expect(created.ok).toBe(false);
    if (created.ok) return;
    expect(created.diagnostics).toEqual([
      expect.objectContaining({ code: "codec.project.gel-extra-entry" }),
    ]);
  });

  it("stores an optional anchoring without touching the document", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-policy-anchoring", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const anchored = { ...policy, anchoring: "5-prime" as const };
    const stored = setProjectDocumentHybridization(created.value, document.documentId, anchored);
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    expect(stored.value.manifest.documents[0]?.hybridization).toEqual(anchored);
    const read = roundTrip(stored.value);
    expect(projectDocumentRecord(read, document.documentId)?.hybridization).toEqual(anchored);
    expect(read.documents[0]?.document).toEqual(document);
  });

  it("refuses an anchoring value the contract cannot express", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-policy-anchoring-bad", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const stored = setProjectDocumentHybridization(created.value, document.documentId, {
      ...policy,
      anchoring: "middle",
    } as unknown as typeof policy);
    expect(stored.ok).toBe(false);
    if (stored.ok) return;
    expect(stored.diagnostics[0]?.path).toContain("anchoring");
  });

  it("refuses a policy outside the shared bounds", () => {
    const document = dnaDocument();
    const created = createProjectFile(
      { projectId: "project-policy-bounds", documents: [{ document }] },
      fixedClock(),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const stored = setProjectDocumentHybridization(created.value, document.documentId, {
      ...policy,
      minimumAnnealedBases: 0,
    });
    expect(stored.ok).toBe(false);
    if (stored.ok) return;
    expect(stored.diagnostics[0]?.path).toContain("minimumAnnealedBases");
  });
});

describe("project fixture decoding helpers", () => {
  it("history helper produces a valid graph", () => {
    const document = dnaDocument();
    const history = rootHistory(document);
    expect(history.events).toHaveLength(1);
    expect(history.currentEventId).toBe(history.events[0]?.id);
    expect(historyClock().nextId("x")).toBe("x:1");
  });
});
