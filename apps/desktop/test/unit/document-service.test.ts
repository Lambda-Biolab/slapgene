import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  appendSnapshotEvent,
  createRootHistory,
  DocumentAuthority,
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  type DocumentRepository,
  type GelDocument,
  type GelLane,
  type HistoryGraph,
  type JsonObject,
  type LoadResult,
  type MoleculeDocument,
  type Primer,
  type Timestamp,
} from "@slapgene/core";
import {
  createDocumentRepository,
  createProjectFile,
  decodeRecoveryJournal,
  encodeRecoveryJournal,
  FORMAT_LIMITS,
  historyFingerprint,
  PROJECT_CAPABILITIES,
  PROJECT_LIMITS,
  SNAPGENE_CAPABILITIES,
  RECOVERY_JOURNAL_LIMITS,
  RECOVERY_JOURNAL_SUFFIX,
  RECOVERY_TEMPORARY_SUFFIX,
  parseSnapGeneDna,
  readProjectFile,
  writeProjectFile,
  writeSnapGeneDna,
  type FileBinding,
} from "@slapgene/formats";
import { describe, expect, it } from "vitest";

import {
  DOCUMENT_FORMAT_IDS,
  type CreateGelDocumentPayload,
  type DocumentOpenResponse,
  type DocumentSavePayload,
  type DocumentSaveResponse,
} from "../../src/shared/ipc";
import {
  createDocumentService,
  type DocumentDialogPort,
  type DocumentFilePort,
  type DocumentService,
  type DocumentServicePorts,
  type RecoveryIndexPort,
} from "../../src/main/document-service";
import { bindingForBytes } from "../../src/main/durable-export";
import { assertDefined, assertOk } from "./helpers/assertions";
import { parseSavePayload } from "../../src/main/document-payload";
import { writeSnapgeneNativeHistoryDna } from "../../../../packages/formats/test/history-snapgene-writer.js";

const NOW = "2026-01-02T03:04:05.000Z" as Timestamp;
const FIXTURE_URL = new URL(
  "../../../../tests/ove/fixtures/annotated_circular.dna",
  import.meta.url,
);
const FIXTURE_BYTES = new Uint8Array(readFileSync(FIXTURE_URL));
const OPAQUE_HISTORY_FIXTURE_URL = new URL(
  "../../../../packages/formats/test/fixtures/history_annotated.dna",
  import.meta.url,
);
const OPAQUE_HISTORY_FIXTURE_BYTES = new Uint8Array(readFileSync(OPAQUE_HISTORY_FIXTURE_URL));
const EMBL_FIXTURE_URL = new URL(
  "../../../../packages/formats/test/fixtures/joined_features.embl",
  import.meta.url,
);
const EMBL_FIXTURE_BYTES = new Uint8Array(readFileSync(EMBL_FIXTURE_URL));
const PUC19_FIXTURE_URL = new URL("../../../../tests/data/pUC19.gb", import.meta.url);
const PUC19_FIXTURE_BYTES = new Uint8Array(readFileSync(PUC19_FIXTURE_URL));
const TARGET = "/virtual/input/plasmid.dna";

class FakeFiles implements DocumentFilePort {
  readonly files = new Map<string, Uint8Array>();
  readonly sizeOverrides = new Map<string, number>();
  readonly writes: string[] = [];
  readonly renames: Array<readonly [string, string]> = [];
  readonly links: Array<readonly [string, string]> = [];
  readonly fsyncs: string[] = [];
  readonly identities = new Map<string, string>();
  readonly unreadablePaths = new Set<string>();
  private nextIdentity = 1;
  reads = 0;
  failWrites = false;
  failRename = false;
  failRemove = false;
  failStat = false;
  failFsyncFile = false;
  failLink = false;
  onFsyncDirectory: ((directory: string) => void) | null = null;

  private identityFor(path: string): string {
    const existing = this.identities.get(path);
    if (existing !== undefined) return existing;
    const created = `id:${String(this.nextIdentity++)}:${path}`;
    this.identities.set(path, created);
    return created;
  }

  readFile(path: string): Uint8Array {
    this.reads += 1;
    const bytes = this.files.get(path);
    if (bytes === undefined) throw new Error(`ENOENT: ${path}`);
    return new Uint8Array(bytes);
  }

  captureFile(path: string) {
    this.reads += 1;
    if (this.unreadablePaths.has(path)) {
      return { status: "unreadable" as const, message: "permission denied" };
    }
    const bytes = this.files.get(path);
    if (bytes === undefined) return { status: "missing" as const };
    return {
      status: "captured" as const,
      bytes: new Uint8Array(bytes),
      binding: bindingForBytes(path, this.identityFor(path), bytes),
    };
  }

  observeIdentity(path: string) {
    if (this.failStat) throw new Error(`EACCES: permission denied, stat '${path}'`);
    if (this.unreadablePaths.has(path)) {
      return { status: "unreadable" as const, message: "permission denied" };
    }
    const bytes = this.files.get(path);
    if (bytes === undefined) return { status: "absent" as const, canonicalPath: path };
    return {
      status: "present" as const,
      canonicalPath: path,
      fileId: this.identityFor(path),
    };
  }

  observeTarget(path: string) {
    this.reads += 1;
    if (this.failStat) throw new Error(`EACCES: permission denied, stat '${path}'`);
    if (this.unreadablePaths.has(path)) {
      return { status: "unreadable" as const, message: "permission denied" };
    }
    const bytes = this.files.get(path);
    if (bytes === undefined) return { status: "absent" as const, canonicalPath: path };
    return {
      status: "present" as const,
      binding: bindingForBytes(path, this.identityFor(path), bytes),
    };
  }

  link(from: string, to: string): void {
    if (this.failLink) {
      const error = new Error("link unsupported");
      (error as Error & { code?: string }).code = "EPERM";
      throw error;
    }
    if (this.files.has(to)) {
      const error = new Error(`EEXIST: ${to}`);
      (error as Error & { code?: string }).code = "EEXIST";
      throw error;
    }
    const bytes = this.files.get(from);
    if (bytes === undefined) throw new Error(`link source missing: ${from}`);
    this.links.push([from, to]);
    this.files.set(to, new Uint8Array(bytes));
    this.identities.set(to, this.identityFor(from));
  }

  statSize(path: string): number | null {
    if (this.failStat) throw new Error(`EACCES: permission denied, stat '${path}'`);
    const override = this.sizeOverrides.get(path);
    if (override !== undefined) return override;
    return this.files.get(path)?.byteLength ?? null;
  }

  writeFile(path: string, bytes: Uint8Array): void {
    if (this.failWrites) throw new Error(`EACCES: ${path}`);
    this.writes.push(path);
    this.files.set(path, new Uint8Array(bytes));
    this.identities.set(path, `written:${String(this.nextIdentity++)}:${path}`);
  }

  fsyncFile(path: string): void {
    if (this.failFsyncFile) throw new Error(`EIO: fsync '${path}'`);
    if (!this.files.has(path) && !this.sizeOverrides.has(path)) {
      throw new Error(`fsync of missing file: ${path}`);
    }
    this.fsyncs.push(path);
  }

  fsyncDirectory(directory: string): void {
    if (this.onFsyncDirectory !== null) this.onFsyncDirectory(directory);
    this.fsyncs.push(directory);
  }

  rename(from: string, to: string): void {
    if (this.failRename) throw new Error(`EXDEV: ${from}`);
    const bytes = this.files.get(from);
    if (bytes === undefined) throw new Error(`rename source missing: ${from}`);
    this.renames.push([from, to]);
    this.files.set(to, bytes);
    this.files.delete(from);
    const identity = this.identities.get(from);
    this.identities.delete(from);
    if (identity !== undefined) this.identities.set(to, identity);
  }

  remove(path: string): void {
    if (this.failRemove) throw new Error(`EACCES: permission denied, unlink '${path}'`);
    this.files.delete(path);
    this.identities.delete(path);
  }

  seed(path: string, bytes: Uint8Array): void {
    this.files.set(path, new Uint8Array(bytes));
  }
}

class FakeDialogs implements DocumentDialogPort {
  readonly openQueue: Array<string | null> = [];
  readonly saveQueue: Array<string | null> = [];
  readonly trackQueue: Array<string | null> = [];
  readonly suggestedNames: string[] = [];

  async pickOpenPath(): Promise<string | null> {
    return this.openQueue.shift() ?? null;
  }

  async pickSavePath(suggestedName: string): Promise<string | null> {
    this.suggestedNames.push(suggestedName);
    return this.saveQueue.shift() ?? null;
  }

  async pickTsvSavePath(suggestedName: string): Promise<string | null> {
    this.suggestedNames.push(suggestedName);
    return this.saveQueue.shift() ?? null;
  }

  async pickGelFragmentSavePath(suggestedName: string): Promise<string | null> {
    this.suggestedNames.push(suggestedName);
    return this.saveQueue.shift() ?? null;
  }

  async pickFeatureTrackPath(): Promise<string | null> {
    return this.trackQueue.shift() ?? null;
  }
}

class FakeIndex implements RecoveryIndexPort {
  text: string | null = null;
  reads = 0;
  writes = 0;
  failWrites = false;

  readRecoveryIndex(): string | null {
    this.reads += 1;
    return this.text;
  }

  writeRecoveryIndex(text: string): void {
    if (this.failWrites)
      throw new Error(`ENOSPC: no space left on device, write '${text.length} bytes'`);
    this.writes += 1;
    this.text = text;
  }
}

interface Harness {
  readonly service: DocumentService;
  readonly files: FakeFiles;
  readonly dialogs: FakeDialogs;
  readonly index: FakeIndex;
}

function harness(
  onOpened?: (info: {
    readonly path: string;
    readonly name: string;
    readonly formatId: string;
  }) => void,
  createRepository: DocumentServicePorts["createRepository"] = createDocumentRepository,
  clock: DocumentServicePorts["clock"] = { now: () => NOW },
): Harness {
  let counter = 0;
  const files = new FakeFiles();
  const dialogs = new FakeDialogs();
  const index = new FakeIndex();
  const ports: DocumentServicePorts = {
    files,
    dialogs,
    clock,
    userData: index,
    ids: {
      documentToken: () => `token-${String(++counter)}`,
      recoveryId: () => `recovery-${String(++counter)}`,
      writeToken: () => `write${String(++counter)}`,
      collectionId: () => `collection-${String(++counter)}`,
      recentId: () => `recent-${String(++counter)}`,
    },
    createRepository,
    ...(onOpened === undefined ? {} : { onOpened }),
  };
  return { service: createDocumentService(ports), files, dialogs, index };
}

function historyClock(): {
  readonly now: () => Timestamp;
  readonly nextId: (prefix: string) => string;
  readonly author: string;
} {
  let counter = 0;
  return {
    now: () => NOW,
    nextId: (prefix: string) => `${prefix}:${String(++counter)}`,
    author: "unit-test",
  };
}

async function openFixture(
  test: Harness,
  target = TARGET,
): Promise<{ documentId: string; document: MoleculeDocument }> {
  test.files.seed(target, FIXTURE_BYTES);
  test.dialogs.openQueue.push(target);
  const opened = await test.service.open();
  expect(opened.ok).toBe(true);
  if (!opened.ok) throw new Error(opened.message);
  return { documentId: opened.documentId, document: opened.document };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fileHashIn(files: FakeFiles, path: string): string {
  return sha256(files.files.get(path) ?? new Uint8Array());
}

function appendTlvBlock(bytes: Uint8Array, type: number, payload: Uint8Array): Uint8Array {
  const block = new Uint8Array(5 + payload.length);
  block[0] = type;
  new DataView(block.buffer).setUint32(1, payload.length, false);
  block.set(payload, 5);
  const out = new Uint8Array(bytes.length + block.length);
  out.set(bytes, 0);
  out.set(block, bytes.length);
  return out;
}

function expectOpened(response: DocumentOpenResponse): Extract<DocumentOpenResponse, { ok: true }> {
  assertOk(response);
  return response;
}

function expectSaveRefusal(result: DocumentSaveResponse, diagnosticCode: string): void {
  expect(result).toMatchObject({ ok: false, code: "save-failed" });
  if (result.ok) return;
  expect(result.message).toContain("no bytes were written");
  expect(result.diagnostics.map((entry) => entry.code)).toContain(diagnosticCode);
}

function copyHarnessState(source: Harness, target: Harness): void {
  for (const [filePath, bytes] of source.files.files) {
    target.files.seed(filePath, bytes);
  }
  for (const [filePath, identity] of source.files.identities) {
    target.files.identities.set(filePath, identity);
  }
  target.index.text = source.index.text;
}

const PRIMER_DRAFT_RESIDUES = "ACGTTGCAAGTCCTGATCGATGCTAGCTAGGCTAACGTTCGATAGCATCG";

function draftPrimer(name: string, length: number): Primer {
  return {
    id: `primer:${name}`,
    name,
    sequence: PRIMER_DRAFT_RESIDUES.slice(10, 10 + length),
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

function savedPayload(
  documentId: string,
  document: MoleculeDocument,
  history: HistoryGraph | null = null,
): DocumentSavePayload {
  return { documentId, document, history };
}

function editedDocument(document: MoleculeDocument): MoleculeDocument {
  return {
    ...document,
    revision: document.revision + 1,
    name: `${document.name} edited`,
    features: document.features.map((feature, index) =>
      index === 0 ? { ...feature, name: "edited feature" } : feature,
    ),
  };
}

function withHistory(document: MoleculeDocument): {
  readonly edited: MoleculeDocument;
  readonly history: HistoryGraph;
} {
  const clock = historyClock();
  const root = createRootHistory(document, clock);
  const edited = editedDocument(document);
  const history = appendSnapshotEvent(root, {
    inputDocument: document,
    outputDocument: edited,
    label: "Edit",
    parameters: {},
    clock,
  });
  return { edited, history };
}

function snapgeneBlockOrder(document: MoleculeDocument): readonly JsonObject[] {
  const snapgene = document.metadata["snapgene"];
  if (typeof snapgene !== "object" || snapgene === null || Array.isArray(snapgene)) {
    return [];
  }
  const order = (snapgene as JsonObject)["blockOrder"];
  return Array.isArray(order) ? (order as readonly JsonObject[]) : [];
}

function expectNoActiveNativeMetadata(document: MoleculeDocument): void {
  expect(document.metadata["historyNativePreservation"]).toBeUndefined();
  expect(
    snapgeneBlockOrder(document).some((entry) => {
      const type = entry["type"];
      return type === 0x07 || type === 0x0b;
    }),
  ).toBe(false);
}

function expectCurrentSnapshotDocument(
  history: HistoryGraph | null,
  document: MoleculeDocument,
): void {
  if (history === null) throw new Error("expected History");
  const current = history.states.find((state) => state.stateId === history.currentStateId);
  expect(current).toMatchObject({
    kind: "snapshot",
    availability: "available",
    document,
  });
}

function availableSnapshotDocuments(history: HistoryGraph): readonly MoleculeDocument[] {
  return history.states.flatMap((state) =>
    state.kind === "snapshot" && state.availability === "available" ? [state.document] : [],
  );
}

describe("document service dropped-file open", () => {
  const DROPPED = "/virtual/drop/source.dna";

  /**
   * A refused drop must leave no session behind. `onOpened` fires only after a
   * session is registered, and a successful open always mints token-1 first, so
   * both observations catch a session that was created before a late refusal.
   */
  function dropHarness(): { readonly test: Harness; readonly openedPaths: string[] } {
    const openedPaths: string[] = [];
    return { test: harness((info) => openedPaths.push(info.path)), openedPaths };
  }

  it("opens a dropped .dna fixture through the bounded path and registers a session", async () => {
    const test = harness();
    test.files.seed(DROPPED, FIXTURE_BYTES);
    // No dialog pick: the trusted path comes from the preload instead.
    const opened = await test.service.openDroppedFile({ path: DROPPED });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.message);
    if ("kind" in opened.document) throw new Error("expected a molecule document");
    expect(opened.document.residues.length).toBeGreaterThan(0);
    expect(JSON.stringify(opened)).not.toContain(DROPPED);
    expect(test.dialogs.openQueue).toEqual([]);
    expect(test.index.writes).toBe(1);
  });

  it("refuses the retired .opengene extension by name", async () => {
    const test = harness();
    const legacyPath = "/virtual/drop/legacy.opengene";
    test.files.seed(legacyPath, FIXTURE_BYTES);
    const refused = await test.service.openDroppedFile({ path: legacyPath });
    expect(refused).toMatchObject({ ok: false, code: "unsupported-format" });
    expect(test.service.sessionInfo("token-1")).toBeNull();
  });

  it("refuses a missing target by name", async () => {
    const test = harness();
    const refused = await test.service.openDroppedFile({ path: DROPPED });
    expect(refused).toMatchObject({ ok: false, code: "file-unreadable" });
  });

  it("opens a single-record GenBank drop without a record chooser", async () => {
    const { test, openedPaths } = dropHarness();
    const single = "/virtual/drop/single.gb";
    test.files.seed(single, PUC19_FIXTURE_BYTES);
    const opened = await test.service.openDroppedFile({ path: single });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.message);
    if ("kind" in opened.document) throw new Error("expected a molecule document");
    expect(opened.formatId).toBe(DOCUMENT_FORMAT_IDS.genbank);
    expect(opened.document.molecule).toBe("dna");
    expect(test.dialogs.openQueue).toEqual([]);
    expect(openedPaths).toEqual([single]);
  });

  it("refuses a dropped protein document by name without registering a session", async () => {
    const { test, openedPaths } = dropHarness();
    const protein = "/virtual/drop/protein.fasta";
    test.files.seed(protein, new TextEncoder().encode(">protein protein sequence\nMRGKPT\n"));
    const refused = await test.service.openDroppedFile({ path: protein });
    expect(refused).toMatchObject({ ok: false, code: "unsupported-molecule" });
    if (refused.ok) throw new Error("a protein drop must not open as a source");
    expect(refused.message).toContain("DNA");
    expect(refused.message).not.toContain(protein);
    expect(openedPaths).toEqual([]);
    expect(test.index.writes).toBe(0);
    expect(test.service.sessionInfo("token-1")).toBeNull();
  });

  it("refuses a drop of a path whose already-open session holds a protein", async () => {
    const { test, openedPaths } = dropHarness();
    const protein = "/virtual/drop/open-protein.fasta";
    test.files.seed(protein, new TextEncoder().encode(">protein open protein\nMRGKPT\n"));
    // A protein may be open in its own right; the drop must only refuse it as a source.
    test.dialogs.openQueue.push(protein);
    const ordinary = await test.service.open();
    assertOk(ordinary);
    if ("kind" in ordinary.document) throw new Error("expected a molecule document");
    expect(ordinary.document.molecule).toBe("protein");
    const openedBeforeDrop = openedPaths.length;
    const indexWritesBeforeDrop = test.index.writes;

    const refused = await test.service.openDroppedFile({ path: protein });

    expect(refused).toMatchObject({ ok: false, code: "unsupported-molecule" });
    if (refused.ok) throw new Error("an already-open protein must not be adopted as a source");
    expect(refused.message).toContain("DNA");
    expect(test.service.sessionInfo(ordinary.documentId)?.path).toBe(protein);
    expect(test.service.sessionInfo("token-2")).toBeNull();
    expect(openedPaths).toHaveLength(openedBeforeDrop);
    expect(test.index.writes).toBe(indexWritesBeforeDrop);
  });

  it("refuses a multi-record FASTA drop, advises Browse and registers no session", async () => {
    const { test, openedPaths } = dropHarness();
    const many = "/virtual/drop/many.fasta";
    test.files.seed(many, new TextEncoder().encode(">first\nACGT\n>second\nTTTT\n"));
    const refused = await test.service.openDroppedFile({ path: many });
    expect(refused).toMatchObject({ ok: false, code: "multiple-records" });
    if (refused.ok) throw new Error("a multi-record drop must not open one record");
    expect(refused.message).toMatch(/Browse/u);
    expect(refused.message).not.toContain(many);
    expect(openedPaths).toEqual([]);
    expect(test.index.writes).toBe(0);
    expect(test.service.sessionInfo("token-1")).toBeNull();
  });

  it("refuses a multi-record GenBank drop, advises Browse and registers no session", async () => {
    const { test, openedPaths } = dropHarness();
    const many = "/virtual/drop/many.gb";
    const record = [
      "LOCUS       first                        4 bp    DNA     linear  01-JAN-2000",
      "ORIGIN",
      "        1 gatc",
      "//",
      "",
    ].join("\n");
    test.files.seed(many, new TextEncoder().encode(record + record.replace("first", "second")));
    const refused = await test.service.openDroppedFile({ path: many });
    expect(refused).toMatchObject({ ok: false, code: "multiple-records" });
    if (refused.ok) throw new Error("a multi-record drop must not open one record");
    expect(refused.message).toMatch(/Browse/u);
    expect(openedPaths).toEqual([]);
    expect(test.index.writes).toBe(0);
    expect(test.service.sessionInfo("token-1")).toBeNull();
  });
});

function validProjectBytes(): Uint8Array {
  const parsed = parseSnapGeneDna(FIXTURE_BYTES, {
    documentId: "os-open-project",
    revision: 0,
    name: "os-open-project",
  });
  if (!parsed.ok) throw new Error("SnapGene test fixture did not parse");
  const clock = { now: () => NOW };
  const created = createProjectFile(
    {
      projectId: "os-open-project",
      documents: [{ document: parsed.value, history: null }],
    },
    clock,
  );
  if (!created.ok) throw new Error("project fixture did not build");
  const written = writeProjectFile(created.value, clock);
  if (!written.ok) throw new Error("project fixture did not write");
  return written.value;
}

describe("document service OS-open path", () => {
  it("opens a supported .sdna project through the existing open path without returning the path", async () => {
    const openedPaths: string[] = [];
    const test = harness((info) => openedPaths.push(info.path));
    const projectPath = "/virtual/os-open/plasmid.sdna";
    test.files.seed(projectPath, validProjectBytes());

    const opened = await test.service.openOsPath(projectPath);

    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.message);
    if ("kind" in opened) throw new Error("expected a molecule project");
    expect(opened.formatId).toBe(DOCUMENT_FORMAT_IDS.opengeneProject);
    expect(opened.document.residues.length).toBeGreaterThan(0);
    expect(JSON.stringify(opened)).not.toContain(projectPath);
    expect(test.dialogs.openQueue).toEqual([]);
    expect(openedPaths).toEqual([projectPath]);
    expect(test.index.writes).toBe(1);
  });

  it("refuses a legacy .opengene path even when it holds valid project bytes", async () => {
    const test = harness();
    const legacyPath = "/virtual/os-open/legacy.opengene";
    test.files.seed(legacyPath, validProjectBytes());

    const refused = await test.service.openOsPath(legacyPath);

    expect(refused).toMatchObject({ ok: false, code: "unsupported-format" });
    expect(test.service.sessionInfo("token-1")).toBeNull();
    expect(test.index.writes).toBe(0);
  });

  it("refuses renamed legacy content as an invalid .sdna container without writing", async () => {
    const test = harness();
    const renamedPath = "/virtual/os-open/renamed.sdna";
    // The historical annotated_primers.sdna fixture is an old SQLite project,
    // not the current v2 container; renaming it must not convert it.
    const legacyFixtureUrl = new URL(
      "../../../../tests/ove/fixtures/annotated_primers.sdna",
      import.meta.url,
    );
    test.files.seed(renamedPath, new Uint8Array(readFileSync(legacyFixtureUrl)));

    const refused = await test.service.openOsPath(renamedPath);

    expect(refused).toMatchObject({ ok: false, code: "invalid-file" });
    if (refused.ok) throw new Error("renamed legacy content must be refused");
    expect(refused.message).not.toContain(renamedPath);
    expect(test.service.sessionInfo("token-1")).toBeNull();
    expect(test.index.writes).toBe(0);
    expect(test.files.writes).toEqual([]);
  });

  it("focuses the existing session when the same OS path is delivered again", async () => {
    const test = harness();
    const projectPath = "/virtual/os-open/same.sdna";
    test.files.seed(projectPath, validProjectBytes());
    const first = await test.service.openOsPath(projectPath);
    expect(first.ok).toBe(true);
    if (!first.ok || "kind" in first) throw new Error("expected a molecule project");

    const second = await test.service.openOsPath(projectPath);

    expect(second.ok).toBe(true);
    if (!second.ok || "kind" in second) throw new Error("expected a molecule project");
    expect(second.documentId).toBe(first.documentId);
    expect(test.service.sessionInfo("token-2")).toBeNull();
  });
});

describe("document service open", () => {
  it("opens a real .dna fixture and never returns the path", async () => {
    const test = harness();
    const opened = await openFixture(test);
    expect(opened.document.residues.length).toBeGreaterThan(0);
    expect(opened.document.features.length).toBeGreaterThan(0);
    expect(JSON.stringify(opened)).not.toContain("/virtual/input");
    expect(test.index.writes).toBe(1);
    expect(JSON.parse(test.index.text ?? "{}")).toMatchObject({
      entries: [{ targetPath: TARGET, formatId: "snapgene-dna" }],
    });
  });

  it("opens a validated v2 History graph for a flat .dna and exposes it to the renderer", async () => {
    const parsed = parseSnapGeneDna(FIXTURE_BYTES, {
      documentId: "v2-history-document",
      revision: 0,
      name: "plasmid",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("SnapGene test fixture did not parse");

    const history: NonNullable<Extract<LoadResult, { readonly status: "loaded" }>["history"]> = {
      schemaVersion: 2,
      documentId: parsed.value.documentId,
      states: [
        {
          kind: "snapshot",
          availability: "available",
          stateId: "state-current",
          sourceId: "source-current",
          documentId: parsed.value.documentId,
          revision: parsed.value.revision,
          document: parsed.value,
        },
      ],
      events: [
        {
          id: "event-current",
          branchId: "branch-main",
          parents: [],
          children: [],
          operation: {
            operationId: "operation-root",
            label: "Initial",
            parameters: {},
            execution: { kind: "root" },
          },
          author: null,
          timestamp: null,
          revision: parsed.value.revision,
          inputs: [],
          outputStateIds: ["state-current"],
          legacyBlocks: [],
        },
      ],
      branches: [
        {
          id: "branch-main",
          name: "main",
          headEventId: "event-current",
          createdAt: NOW,
        },
      ],
      currentBranchId: "branch-main",
      currentEventId: "event-current",
      currentStateId: "state-current",
    };
    const repository: DocumentRepository = {
      capabilities: SNAPGENE_CAPABILITIES,
      save: async () => {
        throw new Error("save is not used by this open test");
      },
      load: async () => ({
        status: "loaded",
        schemaVersion: 1,
        document: parsed.value,
        history,
        savePoint: null,
        diagnostics: [],
      }),
    };
    let openedSessions = 0;
    const test = harness(
      () => {
        openedSessions += 1;
      },
      () => repository,
    );
    test.files.seed(TARGET, FIXTURE_BYTES);

    const opened = await test.service.openPath(TARGET);

    expect(opened).toMatchObject({ ok: true, formatId: DOCUMENT_FORMAT_IDS.snapgeneDna });
    if (!opened.ok || "kind" in opened) throw new Error("expected an opened molecule");
    expect(openedSessions).toBe(1);
    expect(opened.document.name).toBe("plasmid");
    expect(opened.history).not.toBeNull();
    const current = opened.history?.states.find(
      (state) => state.stateId === opened.history?.currentStateId,
    );
    expect(current).toMatchObject({
      kind: "snapshot",
      availability: "available",
      document: opened.document,
    });
    expect(opened.savedHistoryFingerprint).toBe(historyFingerprint(opened.history));
    expect(test.service.sessionInfo("token-1")?.path).toBe(TARGET);
  });

  it("refuses malformed project History before registering a session", async () => {
    const parsed = parseSnapGeneDna(FIXTURE_BYTES, {
      documentId: "malformed-project-history",
      revision: 0,
      name: "plasmid",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("SnapGene test fixture did not parse");
    const clock = { now: () => NOW };
    const created = createProjectFile(
      {
        projectId: "malformed-project-history",
        documents: [{ document: parsed.value, history: null }],
      },
      clock,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("project fixture did not build");
    const written = writeProjectFile(created.value, clock);
    expect(written.ok).toBe(true);
    if (!written.ok) throw new Error("project fixture did not write");

    const malformedHistory = {
      schemaVersion: 2,
      documentId: parsed.value.documentId,
      states: [],
      events: [],
      branches: [],
      currentBranchId: "missing-branch",
      currentEventId: "missing-event",
      currentStateId: "missing-state",
    } as unknown as HistoryGraph;
    const repository: DocumentRepository = {
      capabilities: PROJECT_CAPABILITIES,
      save: async () => {
        throw new Error("save is not used by this open test");
      },
      load: async () => ({
        status: "loaded",
        schemaVersion: 1,
        document: parsed.value,
        history: malformedHistory,
        savePoint: null,
        diagnostics: [],
      }),
    };
    let openedSessions = 0;
    const test = harness(
      () => {
        openedSessions += 1;
      },
      () => repository,
    );
    const projectTarget = "/virtual/input/malformed-history.sdna";
    test.files.seed(projectTarget, written.value);

    const opened = await test.service.openPath(projectTarget);

    expect(opened).toMatchObject({ ok: false, code: "invalid-file" });
    expect(openedSessions).toBe(0);
    expect(test.service.sessionInfo("token-1")).toBeNull();

    const corruptTarget = "/virtual/input/corrupt-project.sdna";
    test.files.seed(corruptTarget, written.value.slice(0, Math.max(1, written.value.length - 8)));
    const corrupt = await test.service.openPath(corruptTarget);
    expect(corrupt).toMatchObject({ ok: false, code: "invalid-file" });
    expect(openedSessions).toBe(0);
    expect(test.service.sessionInfo("token-1")).toBeNull();
  });

  it("returns the existing session when the same file is opened twice", async () => {
    const test = harness();
    const first = await openFixture(test);
    test.dialogs.openQueue.push(TARGET);
    const second = await test.service.open();
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.documentId).toBe(first.documentId);
    expect(second.document).toEqual(first.document);
    // The recent list recorded the open once, not once per pick.
    expect(JSON.parse(test.index.text ?? "{}")).toMatchObject({
      entries: [{ targetPath: TARGET, formatId: "snapgene-dna" }],
    });
  });

  it("focuses an already-open file without reading it again", async () => {
    const test = harness();
    const emblTarget = "/virtual/input/joined.embl";
    test.files.seed(emblTarget, EMBL_FIXTURE_BYTES);
    test.dialogs.openQueue.push(emblTarget);
    const first = await test.service.open();
    assertOk(first);
    const reads = test.files.reads;

    // File ▸ Open inspects first. The bytes on disk changed after the open, but
    // the file is still open, so the inspection must hand back that session
    // without reading the corrupted target.
    test.files.seed(emblTarget, new TextEncoder().encode("this is not an EMBL file"));
    test.dialogs.openQueue.push(emblTarget);
    const second = await test.service.inspectRecords();
    assertOk(second);
    if ("kind" in second) throw new Error("expected the already-open molecule");
    expect(second.documentId).toBe(first.documentId);
    expect(second.document).toEqual(first.document);
    expect(test.files.reads).toBe(reads);
  });

  it("focuses an already-open file reached through a hard-link alias without reading it", async () => {
    const test = harness();
    const first = await openFixture(test);
    const alias = "/virtual/input/alias.dna";
    const identity = test.files.identities.get(TARGET);
    if (identity === undefined) throw new Error("missing opened target identity");
    test.files.seed(alias, FIXTURE_BYTES);
    test.files.identities.set(alias, identity);
    test.files.reads = 0;

    const second = await test.service.openPath(alias);

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.documentId).toBe(first.documentId);
    expect(test.files.reads).toBe(0);
  });

  it("refuses corrupt bytes without creating a session", async () => {
    const test = harness();
    test.files.seed(TARGET, new TextEncoder().encode("this is not a dna file"));
    test.dialogs.openQueue.push(TARGET);
    const opened = await test.service.open();
    expect(opened.ok).toBe(false);
    if (opened.ok) return;
    expect(opened.code).toBe("invalid-file");
    expect(opened.diagnostics.length).toBeGreaterThan(0);
    const close = await test.service.close({ documentId: "token-1" });
    expect(close.ok).toBe(false);
  });

  it("refuses an oversized file before reading it", async () => {
    const test = harness();
    test.files.seed(TARGET, FIXTURE_BYTES);
    test.files.sizeOverrides.set(TARGET, FORMAT_LIMITS.maxFileBytes + 1);
    test.dialogs.openQueue.push(TARGET);
    const opened = await test.service.open();
    expect(opened.ok).toBe(false);
    if (opened.ok) return;
    expect(opened.code).toBe("file-too-large");
    expect(test.files.reads).toBe(0);
  });

  it("refuses an unsupported extension without touching the file", async () => {
    const test = harness();
    test.files.seed("/virtual/input/notes.xyz", new Uint8Array([1, 2, 3]));
    test.dialogs.openQueue.push("/virtual/input/notes.xyz");
    const opened = await test.service.open();
    expect(opened.ok).toBe(false);
    if (opened.ok) return;
    expect(opened.code).toBe("unsupported-format");
  });

  it("reports the opened session to the recent-file port without crossing IPC", async () => {
    const seen: Array<{ path: string; name: string; formatId: string }> = [];
    const test = harness((info) => seen.push(info));
    const opened = await openFixture(test);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ path: TARGET, formatId: "snapgene-dna" });
    expect(seen[0]?.name).toBe(opened.document.name);
    expect(JSON.stringify(opened)).not.toContain(TARGET);
  });

  it("returns a cancelled refusal when the dialog is dismissed", async () => {
    const test = harness();
    test.dialogs.openQueue.push(null);
    const opened = await test.service.open();
    expect(opened.ok).toBe(false);
    if (opened.ok) return;
    expect(opened.code).toBe("cancelled");
  });
});

describe("document service plain-text open", () => {
  const PLAIN_TARGET = "/virtual/input/pUC19.txt";

  it("opens bare residues named after the file as a pathless, unannotated session", async () => {
    const seen: Array<{ path: string; name: string; formatId: string }> = [];
    const test = harness((info) => seen.push(info));
    test.files.seed(
      PLAIN_TARGET,
      new TextEncoder().encode("MOLECULE: DNA\r\nacgt acgt\r\nacgtacgt\r\n"),
    );
    test.dialogs.openQueue.push(PLAIN_TARGET);
    const opened = await test.service.open();
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.formatId).toBe(DOCUMENT_FORMAT_IDS.plainText);
    expect(opened.document.name).toBe("pUC19.txt");
    expect(opened.document.residues).toBe("ACGTACGTACGTACGT");
    expect(opened.document.molecule).toBe("dna");
    expect(opened.document.features).toEqual([]);
    expect(opened.document.primers).toEqual([]);
    expect(opened.document.revision).toBe(0);
    expect(opened.savedRevision).toBeNull();
    expect(test.service.sessionInfo(opened.documentId)).toMatchObject({
      path: null,
      name: "pUC19.txt",
      formatId: DOCUMENT_FORMAT_IDS.plainText,
    });
    // The source path feeds Recent, but it is never a save target.
    expect(seen).toEqual([
      { path: PLAIN_TARGET, name: "pUC19.txt", formatId: DOCUMENT_FORMAT_IDS.plainText },
    ]);
    // No save target yet: nothing is registered for recovery, Save As owns it,
    // and autosave cannot write a sibling journal.
    const autosaved = await test.service.autosave(
      savedPayload(opened.documentId, { ...opened.document, revision: 1 }),
    );
    expect(autosaved).toMatchObject({ ok: false, code: "autosave-failed" });
    expect(test.files.writes).toEqual([]);
    expect(test.index.writes).toBe(0);
  });

  it("refuses residues whose molecule the file does not state", async () => {
    const test = harness();
    test.files.seed(PLAIN_TARGET, new TextEncoder().encode("ACGTACGT"));
    test.dialogs.openQueue.push(PLAIN_TARGET);
    const opened = await test.service.open();
    expect(opened.ok).toBe(false);
    if (opened.ok) return;
    expect(opened.code).toBe("invalid-file");
    expect(opened.diagnostics.map((entry) => entry.code)).toContain(
      "codec.plain-text.molecule-unknown",
    );
    expect(opened.message).not.toContain("/virtual/input");
  });

  it("refuses a plain-text save target by name and suggests a molecule format", async () => {
    const test = harness();
    test.files.seed(PLAIN_TARGET, new TextEncoder().encode("MOLECULE: DNA\nACGT"));
    test.dialogs.openQueue.push(PLAIN_TARGET);
    const opened = await test.service.open();
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    test.dialogs.saveQueue.push(PLAIN_TARGET);
    const saved = await test.service.save(savedPayload(opened.documentId, opened.document));
    expect(saved.ok).toBe(false);
    if (saved.ok) return;
    expect(saved.code).toBe("unsupported-format");
    expect(test.dialogs.suggestedNames).toEqual(["pUC19.dna"]);
    expect(test.files.writes).toEqual([]);
  });

  it("saves a DNA plain-text session to its suggested molecule format and reopens it", async () => {
    const test = harness();
    test.files.seed(PLAIN_TARGET, new TextEncoder().encode("MOLECULE: DNA\nACGTACGT\n"));
    test.dialogs.openQueue.push(PLAIN_TARGET);
    const opened = await test.service.open();
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const target = "/virtual/output/pUC19.dna";
    test.dialogs.saveQueue.push(target);
    const saved = await test.service.save(savedPayload(opened.documentId, opened.document));
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.formatId).toBe(DOCUMENT_FORMAT_IDS.snapgeneDna);
    expect(test.dialogs.suggestedNames).toEqual(["pUC19.dna"]);
    expect(test.files.files.has(target)).toBe(true);

    test.dialogs.openQueue.push(target);
    const reopened = await test.service.open();
    assertOk(reopened);
    expect(reopened.document.residues).toBe("ACGTACGT");
  });

  it("suggests a writer that supports the plain-text molecule", async () => {
    const rna = harness();
    rna.files.seed(PLAIN_TARGET, new TextEncoder().encode("MOLECULE: RNA\nACGUACGU\n"));
    rna.dialogs.openQueue.push(PLAIN_TARGET);
    const openedRna = await rna.service.open();
    expect(openedRna.ok).toBe(true);
    if (!openedRna.ok) return;
    rna.dialogs.saveQueue.push("/virtual/output/pUC19.embl");
    const savedRna = await rna.service.save(savedPayload(openedRna.documentId, openedRna.document));
    expect(savedRna.ok).toBe(true);
    expect(rna.dialogs.suggestedNames).toEqual(["pUC19.embl"]);

    const protein = harness();
    protein.files.seed(PLAIN_TARGET, new TextEncoder().encode("MOLECULE: PROTEIN\nMKVWAAAG\n"));
    protein.dialogs.openQueue.push(PLAIN_TARGET);
    const openedProtein = await protein.service.open();
    expect(openedProtein.ok).toBe(true);
    if (!openedProtein.ok) return;
    protein.dialogs.saveQueue.push("/virtual/output/pUC19.fasta");
    const savedProtein = await protein.service.save(
      savedPayload(openedProtein.documentId, openedProtein.document),
    );
    expect(savedProtein.ok).toBe(true);
    expect(protein.dialogs.suggestedNames).toEqual(["pUC19.fasta"]);
  });

  it("opens a single-record FASTA-looking .txt through the FASTA reader", async () => {
    const test = harness();
    test.files.seed(PLAIN_TARGET, new TextEncoder().encode(">pUC19 DNA\nACGTACGT\n"));
    test.dialogs.openQueue.push(PLAIN_TARGET);
    const opened = await test.service.open();
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.formatId).toBe(DOCUMENT_FORMAT_IDS.fasta);
    expect(opened.document.name).toBe("pUC19");
    expect(opened.document.residues).toBe("ACGTACGT");
  });

  it("reports FASTA diagnostics for a malformed FASTA-looking .txt file", async () => {
    const test = harness();
    test.files.seed(PLAIN_TARGET, new TextEncoder().encode(">one\nACGT1\n"));
    test.dialogs.openQueue.push(PLAIN_TARGET);
    const inspected = await test.service.inspectRecords();
    expect(inspected.ok).toBe(true);
    if (!inspected.ok || !("kind" in inspected)) return;
    expect(inspected.kind).toBe("records");
    if (inspected.kind !== "records") return;
    expect(inspected.formatId).toBe(DOCUMENT_FORMAT_IDS.fasta);
    expect(inspected.failures.map((failure) => failure.code)).toContain(
      "codec.fasta.invalid-residues",
    );
  });

  it("refuses a plain-text export without opening a save dialog", async () => {
    const test = harness();
    test.files.seed(PLAIN_TARGET, new TextEncoder().encode("MOLECULE: DNA\nACGT"));
    test.dialogs.openQueue.push(PLAIN_TARGET);
    const opened = await test.service.open();
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const exported = await test.service.export({
      documentId: opened.documentId,
      document: opened.document,
      history: null,
      formatId: DOCUMENT_FORMAT_IDS.plainText,
    });
    expect(exported).toMatchObject({ ok: false, code: "unsupported-format" });
    expect(test.dialogs.suggestedNames).toEqual([]);
    expect(test.files.writes).toEqual([]);
  });

  it("routes a FASTA-looking .txt file to the FASTA reader and its record chooser", async () => {
    const test = harness();
    test.files.seed(PLAIN_TARGET, new TextEncoder().encode(">one DNA\nACGT\n>two DNA\nTTTT\n"));
    test.dialogs.openQueue.push(PLAIN_TARGET);
    const inspected = await test.service.inspectRecords();
    expect(inspected.ok).toBe(true);
    if (!inspected.ok || !("kind" in inspected)) return;
    expect(inspected.kind).toBe("records");
    if (inspected.kind !== "records") return;
    expect(inspected.formatId).toBe(DOCUMENT_FORMAT_IDS.fasta);
    expect(inspected.records.map((record) => record.name)).toEqual(["one", "two"]);
  });
});

describe("document service opened-file names", () => {
  it("names a .dna record after the chosen file when the parser has no title", async () => {
    const test = harness();
    const opened = await openFixture(test);
    expect(opened.document.name).toBe("plasmid.dna");
    expect(test.service.sessionInfo(opened.documentId)?.name).toBe("plasmid.dna");
  });

  it("names an unnamed GenBank record after the file and keeps a real record name", async () => {
    const test = harness();
    const unnamedPath = "/virtual/input/untitled-plasmid.gb";
    const unnamed = new TextEncoder().encode(
      [
        "LOCUS       Untitled                  4 bp    DNA     linear  01-JAN-2000",
        "ORIGIN",
        "        1 gatc",
        "//",
        "",
      ].join("\n"),
    );
    test.files.seed(unnamedPath, unnamed);
    test.dialogs.openQueue.push(unnamedPath);
    const unnamedOpen = await test.service.open();
    expect(unnamedOpen.ok).toBe(true);
    if (!unnamedOpen.ok) return;
    expect(unnamedOpen.document.name).toBe("untitled-plasmid.gb");
    expect(test.service.sessionInfo(unnamedOpen.documentId)?.name).toBe("untitled-plasmid.gb");

    const namedPath = "/virtual/input/pUC19.gb";
    test.files.seed(namedPath, PUC19_FIXTURE_BYTES);
    test.dialogs.openQueue.push(namedPath);
    const namedOpen = await test.service.open();
    expect(namedOpen.ok).toBe(true);
    if (!namedOpen.ok) return;
    // The record's own LOCUS name wins over the file name.
    expect(namedOpen.document.name).toBe("SYNPUC19CV");
  });

  it("keeps the file-derived name and the residues across a save and reopen", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const edited = {
      ...document,
      revision: document.revision + 1,
      residues: `${document.residues.slice(0, -1)}A`,
    };
    const saved = await test.service.save(savedPayload(documentId, edited));
    expect(saved.ok).toBe(true);
    const closed = await test.service.close({ documentId });
    expect(closed.ok).toBe(true);

    test.dialogs.openQueue.push(TARGET);
    const reopened = await test.service.open();
    assertOk(reopened);
    expect(reopened.document.name).toBe("plasmid.dna");
    expect(reopened.document.residues).toBe(edited.residues);
  });
});

describe("document service save", () => {
  it("round-trips an edit through the atomic write and clears the journal", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const edited = editedDocument(document);
    const original = new Uint8Array(test.files.files.get(TARGET) ?? []);

    const saved = await test.service.save(savedPayload(documentId, edited));
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.revision).toBe(1);
    expect(saved.savedRevision).toBe(1);

    // Target bytes changed through a same-directory temp file and a rename.
    expect(test.files.files.get(TARGET)).not.toEqual(original);
    expect(test.files.renames).toHaveLength(1);
    expect(test.files.renames[0]?.[1]).toBe(TARGET);
    expect(test.files.renames[0]?.[0]).toContain(RECOVERY_TEMPORARY_SUFFIX);
    expect(test.files.files.has(`${TARGET}${RECOVERY_JOURNAL_SUFFIX}`)).toBe(false);

    // A reopen reads the target only once no session holds it; an open session
    // is focused instead (covered by the open tests).
    expect((await test.service.close({ documentId })).ok).toBe(true);
    test.dialogs.openQueue.push(TARGET);
    const reopened = await test.service.open();
    assertOk(reopened);
    // `.dna` carries no core revision field, so a reload parses at revision 0;
    // bytes, residues and features are the round-trip contract for this format.
    expect(reopened.document.revision).toBe(0);
    expect(reopened.document.residues).toBe(edited.residues);
    expect(reopened.document.features.map((feature) => feature.name)).toEqual(
      edited.features.map((feature) => feature.name),
    );
  });

  it("refuses a stale revision and leaves the saved bytes intact", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const edited = editedDocument(document);
    expect((await test.service.save(savedPayload(documentId, edited))).ok).toBe(true);
    const afterFirstSave = new Uint8Array(test.files.files.get(TARGET) ?? []);

    const stale = await test.service.save(savedPayload(documentId, edited));
    expect(stale.ok).toBe(false);
    if (stale.ok) return;
    expect(stale.code).toBe("stale-revision");
    expect(test.files.files.get(TARGET)).toEqual(afterFirstSave);
  });

  it("leaves the original intact when the directory is unwritable", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const original = new Uint8Array(test.files.files.get(TARGET) ?? []);
    test.files.failWrites = true;

    const saved = await test.service.save(savedPayload(documentId, editedDocument(document)));
    expect(saved.ok).toBe(false);
    if (saved.ok) return;
    expect(saved.code).toBe("save-failed");
    expect(saved.diagnostics.some((entry) => entry.code === "repository.write-failed")).toBe(true);
    expect(test.files.files.get(TARGET)).toEqual(original);
    expect(test.files.files.has(`${TARGET}${RECOVERY_JOURNAL_SUFFIX}`)).toBe(false);
  });

  it("leaves the original intact when the atomic rename fails", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const original = new Uint8Array(test.files.files.get(TARGET) ?? []);
    test.files.failRename = true;

    const saved = await test.service.save(savedPayload(documentId, editedDocument(document)));
    expect(saved.ok).toBe(false);
    if (saved.ok) return;
    expect(saved.code).toBe("save-failed");
    expect(test.files.files.get(TARGET)).toEqual(original);
    expect(
      [...test.files.files.keys()].filter((path) => path.endsWith(RECOVERY_TEMPORARY_SUFFIX)),
    ).toEqual([]);
  });

  it("rolls back the session path when a save-as target cannot be written", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    test.dialogs.saveQueue.push("/virtual/output/copy.dna");
    test.files.failWrites = true;
    const failed = await test.service.saveAs(savedPayload(documentId, editedDocument(document)));
    expect(failed.ok).toBe(false);

    test.files.failWrites = false;
    const saved = await test.service.save(savedPayload(documentId, editedDocument(document)));
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.formatId).toBe(DOCUMENT_FORMAT_IDS.snapgeneDna);
    expect(test.files.files.has("/virtual/output/copy.dna")).toBe(false);
  });

  it("saves as an .sdna container and round-trips History", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const { edited, history } = withHistory(document);
    const projectPath = "/virtual/output/plasmid.sdna";
    test.dialogs.saveQueue.push(projectPath);

    const saved = await test.service.saveAs(savedPayload(documentId, edited, history));
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.formatId).toBe(DOCUMENT_FORMAT_IDS.opengeneProject);
    expect(saved.savedHistoryFingerprint).toBe(historyFingerprint(history));

    expect((await test.service.close({ documentId })).ok).toBe(true);
    test.dialogs.openQueue.push(projectPath);
    const reopened = await test.service.open();
    assertOk(reopened);
    expect(reopened.document.residues).toBe(edited.residues);
    expect(reopened.document.features.map((feature) => feature.name)).toEqual(
      edited.features.map((feature) => feature.name),
    );
    expect(reopened.history).toEqual(history);
    expect(reopened.savedHistoryFingerprint).toBe(historyFingerprint(history));
  });

  it("saves as from a reopened project whose session token differs from the document id", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const { edited, history } = withHistory(document);
    const firstProject = "/virtual/output/first.sdna";
    test.dialogs.saveQueue.push(firstProject);
    expect((await test.service.saveAs(savedPayload(documentId, edited, history))).ok).toBe(true);

    expect((await test.service.close({ documentId })).ok).toBe(true);
    test.dialogs.openQueue.push(firstProject);
    const reopened = await test.service.open();
    assertOk(reopened);
    // A reopen always gets a fresh opaque session token; the canonical document
    // id comes from the container and must stay stable across the round trip.
    expect(reopened.documentId).not.toBe(documentId);
    expect(reopened.document.documentId).not.toBe(reopened.documentId);
    expect(reopened.document.documentId).toBe(edited.documentId);

    const secondProject = "/virtual/output/second.sdna";
    test.dialogs.saveQueue.push(secondProject);
    const resaved = await test.service.saveAs(
      savedPayload(reopened.documentId, reopened.document, reopened.history),
    );
    expect(resaved.ok).toBe(true);
    if (!resaved.ok) return;
    expect(resaved.formatId).toBe(DOCUMENT_FORMAT_IDS.opengeneProject);
    expect(test.files.files.has(secondProject)).toBe(true);

    expect((await test.service.close({ documentId: reopened.documentId })).ok).toBe(true);
    test.dialogs.openQueue.push(secondProject);
    const roundTripped = await test.service.open();
    expect(roundTripped.ok).toBe(true);
    if (!roundTripped.ok) return;
    expect(roundTripped.document.documentId).toBe(edited.documentId);
    expect(roundTripped.document.residues).toBe(edited.residues);
    expect(roundTripped.document.features.map((feature) => feature.name)).toEqual(
      edited.features.map((feature) => feature.name),
    );
    expect(roundTripped.history).toEqual(history);
  });

  it("refuses a canonical document id owned by another session", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const { edited, history } = withHistory(document);
    const firstProject = "/virtual/output/foreign-source.sdna";
    test.dialogs.saveQueue.push(firstProject);
    expect((await test.service.saveAs(savedPayload(documentId, edited, history))).ok).toBe(true);

    test.dialogs.openQueue.push(firstProject);
    const reopened = await test.service.open();
    assertOk(reopened);

    // A second open document really owns a different canonical document id.
    const other = await openFixture(test);
    expect(other.document.documentId).not.toBe(reopened.document.documentId);
    const before = new Uint8Array(test.files.files.get(firstProject) ?? []);

    const foreign: MoleculeDocument = {
      ...reopened.document,
      documentId: other.document.documentId,
      revision: reopened.document.revision + 1,
    };
    const refused = await test.service.save(savedPayload(reopened.documentId, foreign));
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code).toBe("document-id-mismatch");
    expect(refused.message).toContain("does not belong to this session");
    expect(test.files.files.get(firstProject)).toEqual(before);
  });
});

describe("document service hybridization policy", () => {
  it("writes a project override without a revision or History change and reopens it", async () => {
    const test = harness();
    const opened = await openFixture(test);
    const projectPath = "/virtual/output/policy.sdna";
    test.dialogs.saveQueue.push(projectPath);
    const saved = await test.service.saveAs(savedPayload(opened.documentId, opened.document));
    assertOk(saved);
    expect(saved.formatId).toBe(DOCUMENT_FORMAT_IDS.opengeneProject);

    const policy = {
      mismatchPolicy: "single-isolated" as const,
      minimumAnnealedBases: 14,
      minimumTmCelsius: null,
    };
    expect(await test.service.setHybridization({ documentId: opened.documentId, policy })).toEqual({
      ok: true,
    });

    const bytes = assertDefined(test.files.files.get(projectPath), "project bytes");
    const decoded = readProjectFile(new Uint8Array(bytes));
    assertOk(decoded);
    const record = decoded.value.documents[0];
    expect(record?.hybridization).toEqual(policy);
    expect(record?.document.revision).toBe(opened.document.revision);
    expect(record?.history ?? null).toBeNull();

    // Clearing the override is the same command-free write, not a new revision.
    expect(
      await test.service.setHybridization({ documentId: opened.documentId, policy: null }),
    ).toEqual({ ok: true });
    const clearedBytes = assertDefined(test.files.files.get(projectPath), "cleared project bytes");
    const cleared = readProjectFile(new Uint8Array(clearedBytes));
    assertOk(cleared);
    expect(cleared.value.documents[0]?.hybridization ?? null).toBeNull();
    expect(cleared.value.documents[0]?.document.revision).toBe(opened.document.revision);

    // Store it again, then reopen the container and prove the session sees it.
    expect(await test.service.setHybridization({ documentId: opened.documentId, policy })).toEqual({
      ok: true,
    });
    await test.service.close({ documentId: opened.documentId });
    test.dialogs.openQueue.push(projectPath);
    const reopened = await test.service.open();
    assertOk(reopened);
    expect(reopened.hybridizationPolicy).toEqual(policy);
    expect(reopened.document.revision).toBe(opened.document.revision);
    expect(reopened.history ?? null).toBeNull();
  });

  it("keeps an unsaved-edit recovery journal when only the policy is written", async () => {
    const test = harness();
    const opened = await openFixture(test);
    const projectPath = "/virtual/output/policy-journal.sdna";
    test.dialogs.saveQueue.push(projectPath);
    assertOk(await test.service.saveAs(savedPayload(opened.documentId, opened.document)));
    // Autosave journaled unsaved edits after the save. A manifest-only policy
    // write must not delete the only copy of that work.
    const journalPath = `${projectPath}${RECOVERY_JOURNAL_SUFFIX}`;
    const journalBytes = new Uint8Array([7, 7, 7]);
    test.files.seed(journalPath, journalBytes);

    expect(
      await test.service.setHybridization({
        documentId: opened.documentId,
        policy: { mismatchPolicy: "exact", minimumAnnealedBases: 8, minimumTmCelsius: 10 },
      }),
    ).toEqual({ ok: true });
    expect(test.files.files.get(journalPath)).toEqual(journalBytes);
  });

  it("rebinds a session-owned recovery journal when the policy write changes the target", async () => {
    const test = harness();
    const opened = await openFixture(test);
    const projectPath = "/virtual/output/policy-rebind.sdna";
    test.dialogs.saveQueue.push(projectPath);
    assertOk(await test.service.saveAs(savedPayload(opened.documentId, opened.document)));
    const edited = editedDocument(opened.document);
    assertOk(await test.service.autosave(savedPayload(opened.documentId, edited)));
    const journalPath = `${projectPath}${RECOVERY_JOURNAL_SUFFIX}`;
    const previousBinding = test.service.sourceBinding(opened.documentId);
    if (previousBinding === null) throw new Error("expected saved source binding");
    const before = decodeRecoveryJournal(
      assertDefined(test.files.files.get(journalPath), "bound journal"),
    );
    assertOk(before);
    expect(before.value.payload.targetBinding).toEqual(previousBinding);

    expect(
      await test.service.setHybridization({
        documentId: opened.documentId,
        policy: { mismatchPolicy: "exact", minimumAnnealedBases: 8, minimumTmCelsius: 10 },
      }),
    ).toEqual({ ok: true });

    const nextBinding = test.service.sourceBinding(opened.documentId);
    if (nextBinding === null) throw new Error("expected refreshed source binding");
    expect(nextBinding).not.toEqual(previousBinding);
    const after = decodeRecoveryJournal(
      assertDefined(test.files.files.get(journalPath), "rebound journal"),
    );
    assertOk(after);
    expect(after.value.payload.targetBinding).toEqual(nextBinding);
    expect(after.value.payload.document).toEqual(edited);

    const listed = await test.service.listRecoveryEntries();
    assertOk(listed);
    expect(listed.entries[0]).toMatchObject({
      action: "promote",
      reason: "newer-unsaved",
    });
    const restored = await test.service.restoreRecoveryEntry({
      recoveryId: listed.entries[0]?.recoveryId ?? "",
    });
    assertOk(restored);
    if (!restored.ok || !("document" in restored)) return;
    expect(restored.document).toEqual(edited);
  });

  it("refuses an override on a document that is not an OpenGene project", async () => {
    const test = harness();
    const opened = await openFixture(test);
    const refused = await test.service.setHybridization({
      documentId: opened.documentId,
      policy: { mismatchPolicy: "exact", minimumAnnealedBases: 8, minimumTmCelsius: 10 },
    });
    expect(refused).toMatchObject({ ok: false, code: "unsupported-format" });
    expect(test.files.files.get(TARGET)).toEqual(FIXTURE_BYTES);
  });
});

describe("document service export", () => {
  it("exports a .dna document to a new .dna path and reports the codec contract", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const target = "/virtual/output/exported.dna";
    test.dialogs.saveQueue.push(target);

    const exported = await test.service.export({
      documentId,
      document,
      history: null,
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.formatId).toBe(DOCUMENT_FORMAT_IDS.snapgeneDna);
    expect(exported.capabilities.preserves).toContain("primer-ids");
    expect(exported.capabilities.omissions.map((entry) => entry.feature)).toContain("history");
    expect(test.files.files.has(target)).toBe(true);
    expect(fileHashIn(test.files, target)).toBe(fileHashIn(test.files, TARGET));
    expect(fileHashIn(test.files, target)).toBe(sha256(FIXTURE_BYTES));
    expect(test.dialogs.suggestedNames[0]?.endsWith(".dna")).toBe(true);
  });

  it("refuses export over an existing .dna target carrying opaque History without changing either file", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const target = "/virtual/output/export-existing-history.dna";
    test.files.seed(target, OPAQUE_HISTORY_FIXTURE_BYTES);
    test.dialogs.saveQueue.push(target);
    const sourceHash = fileHashIn(test.files, TARGET);
    const targetHash = fileHashIn(test.files, target);
    const binding = test.service.sourceBinding(documentId);
    const writesBefore = test.files.writes.length;

    const exported = await test.service.export({
      documentId,
      document: editedDocument(document),
      history: null,
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });

    expect(exported).toMatchObject({ ok: false, code: "export-failed" });
    if (exported.ok) return;
    expect(exported.message).toContain("no bytes were written");
    expect(exported.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-target-unsupported",
    );
    expect(fileHashIn(test.files, TARGET)).toBe(sourceHash);
    expect(fileHashIn(test.files, target)).toBe(targetHash);
    expect(test.service.sourceBinding(documentId)).toEqual(binding);
    expect(test.service.sessionInfo(documentId)?.path).toBe(TARGET);
    expect(test.files.writes).toHaveLength(writesBefore);
    expect(
      [...test.files.files.keys()].filter((path) => path.endsWith(RECOVERY_TEMPORARY_SUFFIX)),
    ).toEqual([]);
  });

  it("exports to GenBank and lists primers and history as omitted", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const target = "/virtual/output/exported.gb";
    test.dialogs.saveQueue.push(target);

    const exported = await test.service.export({
      documentId,
      document,
      history: null,
      formatId: DOCUMENT_FORMAT_IDS.genbank,
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.capabilities.omissions.map((entry) => entry.feature)).toEqual(
      expect.arrayContaining(["primer-ids", "history", "methylation"]),
    );
    const text = new TextDecoder().decode(test.files.files.get(target) ?? new Uint8Array());
    expect(text.startsWith("LOCUS")).toBe(true);
  });

  it("exports a project container and round-trips it through open", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const target = "/virtual/output/exported.sdna";
    test.dialogs.saveQueue.push(target);

    const exported = await test.service.export({
      documentId,
      document,
      history: null,
      formatId: DOCUMENT_FORMAT_IDS.opengeneProject,
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.capabilities.omissions).toEqual([]);

    test.dialogs.openQueue.push(target);
    const reopened = await test.service.open();
    assertOk(reopened);
    expect(reopened.formatId).toBe(DOCUMENT_FORMAT_IDS.opengeneProject);
    expect(reopened.document.residues).toBe(document.residues);
    expect(reopened.document.features.map((feature) => feature.name)).toEqual(
      document.features.map((feature) => feature.name),
    );
  });

  it("refuses an export extension that does not match the requested format", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    test.dialogs.saveQueue.push("/virtual/output/exported.txt");

    const exported = await test.service.export({
      documentId,
      document,
      history: null,
      formatId: DOCUMENT_FORMAT_IDS.genbank,
    });
    expect(exported.ok).toBe(false);
    if (exported.ok) return;
    expect(exported.code).toBe("format-mismatch");
    expect(test.files.files.has("/virtual/output/exported.txt")).toBe(false);
  });

  it("returns a cancelled refusal when the export dialog is dismissed", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    test.dialogs.saveQueue.push(null);
    const exported = await test.service.export({
      documentId,
      document,
      history: null,
      formatId: DOCUMENT_FORMAT_IDS.genbank,
    });
    expect(exported).toMatchObject({ ok: false, code: "cancelled" });
  });
});

describe("document service autosave and recovery", () => {
  it("journals same-revision History-only changes against a project savepoint", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const savedHistory = createRootHistory(document, historyClock());
    const changedHistory = createRootHistory(document, {
      ...historyClock(),
      author: "another author",
    });
    expect(historyFingerprint(changedHistory)).not.toBe(historyFingerprint(savedHistory));

    const projectPath = "/virtual/output/history-only.sdna";
    test.dialogs.saveQueue.push(projectPath);
    const saved = await test.service.saveAs(savedPayload(documentId, document, savedHistory));
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.savedHistoryFingerprint).toBe(historyFingerprint(savedHistory));

    const autosave = await test.service.autosave(
      savedPayload(documentId, document, changedHistory),
    );
    expect(autosave).toMatchObject({
      ok: true,
      journaled: true,
      revision: document.revision,
      baseRevision: document.revision,
      reason: "journal-written",
    });

    const listed = await test.service.listRecoveryEntries();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries[0]).toMatchObject({ action: "promote", reason: "newer-unsaved" });
  });

  it("journals unsaved work without touching the saved target", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const original = new Uint8Array(test.files.files.get(TARGET) ?? []);
    const { edited, history } = withHistory(document);

    const autosave = await test.service.autosave(savedPayload(documentId, edited, history));
    expect(autosave.ok).toBe(true);
    if (!autosave.ok) return;
    expect(autosave.journaled).toBe(true);
    expect(autosave.baseRevision).toBe(0);
    expect(autosave.revision).toBe(1);
    expect(test.files.files.get(TARGET)).toEqual(original);
    expect(test.files.files.has(`${TARGET}${RECOVERY_JOURNAL_SUFFIX}`)).toBe(true);

    const list = await test.service.listRecoveryEntries();
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.entries).toHaveLength(1);
    expect(list.entries[0]).toMatchObject({
      documentName: edited.name,
      journalRevision: 1,
      savedRevision: 0,
      action: "promote",
      reason: "newer-unsaved",
    });
    expect(JSON.stringify(list)).not.toContain("/virtual/input");

    const restored = await test.service.restoreRecoveryEntry({
      recoveryId: list.entries[0]?.recoveryId ?? "",
    });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.recovered).toBe(true);
    expect(restored.document).toEqual(edited);
    expect(restored.history).toEqual(history);
    expect(restored.savedRevision).toBe(0);
    expect(test.files.files.get(TARGET)).toEqual(original);

    const discarded = await test.service.discardRecoveryEntry({
      recoveryId: list.entries[0]?.recoveryId ?? "",
    });
    expect(discarded.ok).toBe(true);
    expect(test.files.files.has(`${TARGET}${RECOVERY_JOURNAL_SUFFIX}`)).toBe(false);
    const after = await test.service.listRecoveryEntries();
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.entries).toEqual([]);
  });

  it("discards a journal whose revision is already saved", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const { edited, history } = withHistory(document);
    // A v2 project persists revisions, so it can prove the already-saved case.
    const projectPath = "/virtual/output/saved.sdna";
    test.dialogs.saveQueue.push(projectPath);
    expect((await test.service.saveAs(savedPayload(documentId, edited, history))).ok).toBe(true);

    // Simulate a journal that survived a crash after the save rename.
    const captured = test.files.captureFile(projectPath);
    if (captured.status !== "captured") throw new Error("saved target capture failed");
    test.files.seed(
      `${projectPath}${RECOVERY_JOURNAL_SUFFIX}`,
      encodeJournal(edited, history, 0, "opengene-project", captured.binding),
    );

    const list = await test.service.listRecoveryEntries();
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.entries[0]).toMatchObject({ action: "discard", reason: "already-saved" });

    const restored = await test.service.restoreRecoveryEntry({
      recoveryId: list.entries[0]?.recoveryId ?? "",
    });
    expect(restored.ok).toBe(false);
    if (restored.ok) return;
    expect(restored.code).toBe("recovery-not-promotable");
  });

  it("refuses journal creation when a present saved target changed externally with the same size", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const original = new Uint8Array(test.files.files.get(TARGET) ?? []);
    const external = new Uint8Array(original);
    if (external.length === 0) throw new Error("fixture is empty");
    external[external.length - 1] = (external[external.length - 1] ?? 0) ^ 0x01;
    expect(external.length).toBe(original.length);
    expect(external).not.toEqual(original);
    test.files.seed(TARGET, external);

    const autosave = await test.service.autosave(
      savedPayload(documentId, editedDocument(document), null),
    );

    expect(autosave).toMatchObject({ ok: false, code: "autosave-failed" });
    if (autosave.ok) return;
    expect(autosave.diagnostics.some((entry) => entry.code === "write.target-changed")).toBe(true);
    expect(test.files.files.get(TARGET)).toEqual(external);
    expect(test.files.files.has(`${TARGET}${RECOVERY_JOURNAL_SUFFIX}`)).toBe(false);
  });

  it("rechecks the saved target around the guarded journal write and removes an unconfirmed journal", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const original = new Uint8Array(test.files.files.get(TARGET) ?? []);
    const external = new Uint8Array(original);
    if (external.length === 0) throw new Error("fixture is empty");
    external[0] = (external[0] ?? 0) ^ 0x01;
    let mutated = false;
    test.files.onFsyncDirectory = () => {
      if (mutated) return;
      mutated = true;
      test.files.seed(TARGET, external);
    };

    const autosave = await test.service.autosave(
      savedPayload(documentId, editedDocument(document), null),
    );

    expect(mutated).toBe(true);
    expect(autosave).toMatchObject({ ok: false, code: "autosave-failed" });
    if (autosave.ok) return;
    expect(autosave.diagnostics.some((entry) => entry.code === "write.target-changed")).toBe(true);
    expect(test.files.files.get(TARGET)).toEqual(external);
    expect(test.files.files.has(`${TARGET}${RECOVERY_JOURNAL_SUFFIX}`)).toBe(false);
  });

  it("refuses journal creation when the saved target cannot be inspected", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    test.files.unreadablePaths.add(TARGET);

    const autosave = await test.service.autosave(
      savedPayload(documentId, editedDocument(document), null),
    );

    expect(autosave).toMatchObject({ ok: false, code: "autosave-failed" });
    if (autosave.ok) return;
    expect(autosave.diagnostics.some((entry) => entry.code === "write.target-unreadable")).toBe(
      true,
    );
    expect(test.files.files.get(TARGET)).toEqual(FIXTURE_BYTES);
    expect(test.files.files.has(`${TARGET}${RECOVERY_JOURNAL_SUFFIX}`)).toBe(false);
  });

  it("refuses to journal unchanged state", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const autosave = await test.service.autosave(savedPayload(documentId, document));
    expect(autosave.ok).toBe(true);
    if (!autosave.ok) return;
    expect(autosave.journaled).toBe(false);
    expect(autosave.reason).toBe("no-changes");
    expect(test.files.files.has(`${TARGET}${RECOVERY_JOURNAL_SUFFIX}`)).toBe(false);
  });

  it("refuses a journal whose document id does not belong to the session", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const foreign: MoleculeDocument = { ...document, documentId: "some-other-document" };
    const autosave = await test.service.autosave(
      savedPayload(documentId, { ...foreign, revision: 1 }),
    );
    expect(autosave.ok).toBe(false);
    if (autosave.ok) return;
    expect(autosave.code).toBe("document-id-mismatch");
  });
});

describe("document service path and id isolation", () => {
  it("checks whether a target is owned by an open session without exposing its path", async () => {
    const test = harness();
    const { documentId } = await openFixture(test);
    expect(test.service.isTargetOpen(TARGET)).toBe(true);
    expect(test.service.isTargetOpen("/virtual/other/project.sdna")).toBe(false);

    expect((await test.service.close({ documentId })).ok).toBe(true);
    expect(test.service.isTargetOpen(TARGET)).toBe(false);
  });

  it("checks whether a gel session's project target is open", async () => {
    const test = harness();
    const created = await test.service.createGel(createGelPayload());
    assertOk(created);
    const projectPath = "/virtual/output/open-gel.sdna";
    test.dialogs.saveQueue.push(projectPath);
    assertOk(
      await test.service.saveGel({
        documentId: created.documentId,
        document: created.document,
      }),
    );
    expect(test.service.isTargetOpen(projectPath)).toBe(true);
    expect((await test.service.close({ documentId: created.documentId })).ok).toBe(true);
    expect(test.service.isTargetOpen(projectPath)).toBe(false);
  });

  it("rejects unknown sessions and mismatched document ids", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);

    const unknown = await test.service.save(savedPayload("not-a-session", document));
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.code).toBe("unknown-document");

    const mismatched = await test.service.save(
      savedPayload(documentId, { ...document, documentId: "foreign" }),
    );
    expect(mismatched.ok).toBe(false);
    if (mismatched.ok) return;
    expect(mismatched.code).toBe("document-id-mismatch");
    expect(test.files.files.get(TARGET)).toEqual(FIXTURE_BYTES);
  });

  it("keeps the session token and the canonical document id as separate identities", async () => {
    const test = harness();
    const { document } = await openFixture(test);
    const parsed = parseSavePayload({
      documentId: "fresh-session-token",
      document,
      history: null,
    });
    expect(parsed.ok).toBe(true);

    // The service still owns the pairing: an unknown token names no session.
    const unknown = await test.service.save(savedPayload("fresh-session-token", document));
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.code).toBe("unknown-document");
  });

  it("ignores a path field smuggled into the session payload", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const smuggled = {
      ...savedPayload(documentId, editedDocument(document)),
      path: "/virtual/evil/overwrite.dna",
    };
    const parsed = parseSavePayload(smuggled);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.message).toContain("exactly");
    expect(test.files.files.has("/virtual/evil/overwrite.dna")).toBe(false);
  });

  it("does not let a closed document id address a file opened later", async () => {
    const test = harness();
    const first = await openFixture(test);
    const closed = await test.service.close({ documentId: first.documentId });
    expect(closed.ok).toBe(true);

    // Reopen the same target: it must receive a new token, and the closed token
    // must not be able to write to the new session's file.
    const second = await openFixture(test);
    expect(second.documentId).not.toBe(first.documentId);

    const stale = await test.service.save(
      savedPayload(first.documentId, editedDocument(first.document)),
    );
    expect(stale.ok).toBe(false);
    if (stale.ok) return;
    expect(stale.code).toBe("unknown-document");
    expect(test.files.files.get(TARGET)).toEqual(FIXTURE_BYTES);

    const saved = await test.service.save(
      savedPayload(second.documentId, editedDocument(second.document)),
    );
    expect(saved.ok).toBe(true);
  });
});

function encodeJournal(
  document: MoleculeDocument,
  history: HistoryGraph | null,
  baseRevision: number,
  formatId: "snapgene-dna" | "opengene-project",
  targetBinding: FileBinding,
): Uint8Array {
  const encoded = encodeRecoveryJournal({
    documentId: document.documentId,
    baseRevision,
    revision: document.revision,
    formatId,
    createdAt: NOW,
    document,
    history,
    targetBinding,
  });
  if (!encoded.ok) {
    throw new Error(encoded.diagnostics.map((entry) => entry.message).join("; "));
  }
  return encoded.value;
}

describe("document limits", () => {
  it("uses the project container budget for .sdna files", async () => {
    const test = harness();
    const projectPath = "/virtual/input/oversized.sdna";
    test.files.seed(projectPath, new Uint8Array([1]));
    test.files.sizeOverrides.set(projectPath, PROJECT_LIMITS.maxContainerBytes + 1);
    test.dialogs.openQueue.push(projectPath);
    const opened = await test.service.open();
    expect(opened.ok).toBe(false);
    if (opened.ok) return;
    expect(opened.code).toBe("file-too-large");
  });
});

describe("document service failure boundary", () => {
  it("returns a path-free refusal when the atomic write fails", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    test.files.failWrites = true;

    const saved = await test.service.save(savedPayload(documentId, editedDocument(document)));

    expect(saved.ok).toBe(false);
    expect(JSON.stringify(saved)).not.toContain("/virtual");
    expect(test.files.files.get(TARGET)).toEqual(FIXTURE_BYTES);
  });

  it("returns a path-free refusal when the journal write fails", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    test.files.failWrites = true;

    const autosave = await test.service.autosave(
      savedPayload(documentId, editedDocument(document)),
    );

    expect(autosave.ok).toBe(false);
    expect(JSON.stringify(autosave)).not.toContain("/virtual");
    expect(test.files.files.has(`${TARGET}${RECOVERY_JOURNAL_SUFFIX}`)).toBe(false);
  });

  it("returns a path-free refusal when the journal cannot be discarded", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const autosave = await test.service.autosave(
      savedPayload(documentId, editedDocument(document)),
    );
    expect(autosave.ok).toBe(true);
    const list = await test.service.listRecoveryEntries();
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.entries).toHaveLength(1);

    test.files.failRemove = true;
    const discarded = await test.service.discardRecoveryEntry({
      recoveryId: list.entries[0]?.recoveryId ?? "",
    });

    expect(discarded.ok).toBe(false);
    expect(JSON.stringify(discarded)).not.toContain("/virtual");
  });

  it("refuses autosave when the recovery index cannot be recorded", async () => {
    const test = harness();
    test.index.failWrites = true;
    const { documentId, document } = await openFixture(test);

    const autosave = await test.service.autosave(
      savedPayload(documentId, editedDocument(document)),
    );

    expect(autosave.ok).toBe(false);
    if (autosave.ok) return;
    expect(autosave.code).toBe("autosave-failed");
    expect(test.files.files.has(`${TARGET}${RECOVERY_JOURNAL_SUFFIX}`)).toBe(true);
  });

  it("refuses autosave when a reopened document's index entry cannot be updated", async () => {
    const test = harness();
    const first = await openFixture(test);
    expect((await test.service.close({ documentId: first.documentId })).ok).toBe(true);

    // Reopening mints a new session token for a `.dna` file, so the index must
    // be rewritten to name the new document id before the journal can rely on it.
    test.index.failWrites = true;
    const second = await openFixture(test);
    const autosave = await test.service.autosave(
      savedPayload(second.documentId, editedDocument(second.document)),
    );

    expect(autosave.ok).toBe(false);
    if (autosave.ok) return;
    expect(autosave.code).toBe("autosave-failed");
  });

  it("refuses open with a path-free typed error when the target cannot be inspected", async () => {
    const test = harness();
    test.files.seed(TARGET, FIXTURE_BYTES);
    test.files.failStat = true;
    test.dialogs.openQueue.push(TARGET);

    const opened = await test.service.open();

    expect(opened.ok).toBe(false);
    if (opened.ok) return;
    expect(opened.code).toBe("file-unreadable");
    expect(JSON.stringify(opened)).not.toContain("/virtual");
  });
});

describe("document service text sequence formats", () => {
  async function openSeed(
    test: Harness,
    target: string,
    text: string,
  ): Promise<Extract<Awaited<ReturnType<DocumentService["open"]>>, { ok: true }>> {
    test.files.seed(target, new TextEncoder().encode(text));
    test.dialogs.openQueue.push(target);
    const opened = await test.service.open();
    if (!opened.ok) throw new Error(opened.message);
    return opened;
  }

  it("imports a single-record FASTA, exports it and re-imports the written bytes", async () => {
    const test = harness();
    const source = await openSeed(
      test,
      "/virtual/input/sequence.fasta",
      ">seq1 example\nACGTACGTACGT\n",
    );
    expect(source.formatId).toBe(DOCUMENT_FORMAT_IDS.fasta);
    expect(source.document.residues).toBe("ACGTACGTACGT");

    test.dialogs.saveQueue.push("/virtual/output/sequence.fasta");
    const exported = await test.service.export({
      documentId: source.documentId,
      document: source.document,
      history: null,
      formatId: DOCUMENT_FORMAT_IDS.fasta,
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.capabilities.omissions.map((entry) => entry.feature)).toEqual(
      expect.arrayContaining(["history", "primer-ids", "methylation", "edit-markers"]),
    );
    const written = new TextDecoder().decode(
      test.files.files.get("/virtual/output/sequence.fasta") ?? new Uint8Array(),
    );
    expect(written).toContain(">");
    expect(written.replace(/[^A-Z]/gu, "")).toContain("ACGTACGTACGT");

    test.dialogs.openQueue.push("/virtual/output/sequence.fasta");
    const reopened = await test.service.open();
    assertOk(reopened);
    expect(reopened.document.residues).toBe(source.document.residues);
  });

  it("refuses a multi-record FASTA with the named diagnostic and an explanation", async () => {
    const test = harness();
    test.files.seed(
      "/virtual/input/many.fasta",
      new TextEncoder().encode(">first\nACGT\n>second\nTTTT\n"),
    );
    test.dialogs.openQueue.push("/virtual/input/many.fasta");

    const opened = await test.service.open();
    expect(opened.ok).toBe(false);
    if (opened.ok) return;
    expect(opened.code).toBe("multiple-records");
    expect(opened.message).toContain("one document per file");
    expect(opened.message).toContain("refused instead of being reduced");
    expect(opened.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "codec.fasta.multiple-records" })]),
    );
  });

  it("refuses a FASTQ quality block longer than its residues", async () => {
    const test = harness();
    test.files.seed("/virtual/input/bad.fastq", new TextEncoder().encode("@r1\nACGT\n+\n!!!!!\n"));
    test.dialogs.openQueue.push("/virtual/input/bad.fastq");

    const opened = await test.service.open();
    expect(opened.ok).toBe(false);
    if (opened.ok) return;
    expect(opened.code).toBe("invalid-file");
    expect(opened.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "codec.fastq.quality-length-mismatch" }),
      ]),
    );
  });

  it("refuses to save a FASTQ whose edited residue count no longer matches its quality", async () => {
    const test = harness();
    const opened = await openSeed(
      test,
      "/virtual/input/reads.fastq",
      "@r1\nACGTACGT\n+\nIIIIIIII\n",
    );
    const original = new Uint8Array(test.files.files.get("/virtual/input/reads.fastq") ?? []);
    const edited = {
      ...opened.document,
      revision: opened.document.revision + 1,
      residues: opened.document.residues.slice(0, 6),
    };

    const saved = await test.service.save({
      documentId: opened.documentId,
      document: edited,
      history: null,
    });
    expect(saved.ok).toBe(false);
    if (saved.ok) return;
    expect(saved.code).toBe("save-failed");
    expect(saved.message).toContain("Quality string has 8 characters for 6 residues");
    expect(saved.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "codec.fastq.quality-length-mismatch",
          severity: "error",
        }),
      ]),
    );
    expect(test.files.files.get("/virtual/input/reads.fastq")).toEqual(original);
  });

  it("imports EMBL joins and wraps, exports and re-imports the same locations", async () => {
    const test = harness();
    test.files.seed("/virtual/input/joined.embl", EMBL_FIXTURE_BYTES);
    test.dialogs.openQueue.push("/virtual/input/joined.embl");
    const opened = await test.service.open();
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.formatId).toBe(DOCUMENT_FORMAT_IDS.embl);
    const kinds = opened.document.features.map((feature) => feature.location.kind);
    expect(kinds).toEqual(expect.arrayContaining(["joined", "circular-wrap"]));

    test.dialogs.saveQueue.push("/virtual/output/joined.embl");
    const exported = await test.service.export({
      documentId: opened.documentId,
      document: opened.document,
      history: null,
      formatId: DOCUMENT_FORMAT_IDS.embl,
    });
    expect(exported.ok).toBe(true);

    test.dialogs.openQueue.push("/virtual/output/joined.embl");
    const reopened = await test.service.open();
    assertOk(reopened);
    expect(reopened.document.residues).toBe(opened.document.residues);
    expect(reopened.document.features.map((feature) => feature.name)).toEqual(
      opened.document.features.map((feature) => feature.name),
    );
    expect(reopened.document.features.map((feature) => feature.location.kind)).toEqual(kinds);
  });
});

describe("document service create", () => {
  it("creates a DNA document with a canonical id, an opaque token and revision 0", async () => {
    const test = harness();
    const created = await test.service.create({
      name: "Synthetic plasmid",
      molecule: "dna",
      topology: "circular",
      residues: "ACGTTGCA",
      features: [
        {
          id: "feature-1",
          name: "marker",
          type: "misc_feature",
          strand: "forward",
          location: { kind: "single", segments: [{ start: 1, end: 5 }] },
          color: null,
          qualifiers: [],
          originNodeId: null,
          metadata: {},
        },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.formatId).toBe(DOCUMENT_FORMAT_IDS.snapgeneDna);
    expect(created.savedRevision).toBeNull();
    expect(created.history).toBeNull();
    expect(created.recovered).toBe(false);
    expect(created.document.revision).toBe(0);
    expect(created.document.strandedness).toBe("double");
    expect(created.document.features.map((feature) => feature.name)).toEqual(["marker"]);
    // Two identities: the session token is opaque and fresh, the canonical
    // document id is stored in the document itself and survives a save.
    expect(created.documentId).not.toBe(created.document.documentId);
    expect(test.service.sessionInfo(created.documentId)).toMatchObject({
      path: null,
      name: "Synthetic plasmid",
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    // A new document is not a recovery target: nothing was written or indexed.
    expect(test.index.writes).toBe(0);
    expect(test.files.writes).toEqual([]);
  });

  it("seeds one History node when the provenance asks for one, and none otherwise", async () => {
    const test = harness();
    const withHistory = await test.service.create({
      name: "PCR product",
      molecule: "dna",
      topology: "linear",
      residues: "ACGTACGT",
      provenance: [
        {
          id: "pcr:pcr-amplification",
          source: "PCR amplification: T · F / R, Taq polymerase · 8 bp",
          timestamp: null,
          detail: {
            operation: "pcr-amplification",
            history: {
              label: "PCR amplification: T · F / R, Taq polymerase · 8 bp",
              parameters: { template: "T", forwardPrimer: "F", reversePrimer: "R" },
            },
          },
        },
      ],
    });
    expect(withHistory.ok).toBe(true);
    if (!withHistory.ok) return;
    expect(withHistory.history?.events.map((event) => event.operation.label)).toEqual([
      "Initial",
      "PCR amplification: T · F / R, Taq polymerase · 8 bp",
    ]);
    expect(withHistory.history?.events[1]?.operation.parameters).toEqual({
      template: "T",
      forwardPrimer: "F",
      reversePrimer: "R",
    });
    expect(withHistory.document.revision).toBe(0);

    // A provenance record that does not ask for a node (the digest and
    // selection products) keeps the current "no History yet" create answer.
    const plain = await test.service.create({
      name: "Digest fragment",
      molecule: "dna",
      topology: "linear",
      residues: "ACGT",
      provenance: [
        {
          id: "digest:1",
          source: "cloning-digest",
          timestamp: null,
          detail: { operation: "cloning-digest" },
        },
      ],
    });
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect(plain.history).toBeNull();
  });

  it("seeds a workflow creation node at revision 0 with a consistent branch and snapshot", async () => {
    const test = harness();
    const parameters = {
      operation: "delete-restriction-fragment",
      enzymes: ["MboI"],
      cuts: [1372, 1447],
      removedLength: 75,
    };
    const created = await test.service.create({
      name: "Delete product",
      molecule: "dna",
      topology: "circular",
      residues: "ACGTACGT",
      creation: { label: "Delete MboI fragment 1,373–1,447", parameters },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const history = created.history;
    if (history === null) throw new Error("the creation history is missing");
    expect(history.documentId).toBe(created.document.documentId);
    expect(history.events).toHaveLength(1);
    const event = history.events[0];
    if (event === undefined) throw new Error("the creation history has no event");
    expect(event.operation.label).toBe("Delete MboI fragment 1,373–1,447");
    expect(event.operation.parameters).toEqual(parameters);
    expect(event.operation.execution).toEqual({ kind: "root" });
    expect(event.revision).toBe(0);
    expect(event.parents).toEqual([]);
    expect(event.children).toEqual([]);
    expect(event.inputs).toEqual([]);
    const rootState = history.states.find((state) => state.stateId === event.outputStateIds[0]);
    expect(rootState).toMatchObject({
      kind: "snapshot",
      availability: "available",
      documentId: created.document.documentId,
      revision: created.document.revision,
      document: created.document,
    });
    expect(history.currentEventId).toBe(event.id);
    expect(history.currentStateId).toBe(event.outputStateIds[0]);
    expect(history.currentBranchId).toBe(event.branchId);
    expect(history.branches).toEqual([
      {
        id: event.branchId,
        name: "main",
        headEventId: event.id,
        createdAt: event.timestamp,
      },
    ]);
    // The response must satisfy the same contract the renderer seeds.
    expect(parseHistoryGraph(history).ok).toBe(true);
    expect(DocumentAuthority.create([{ document: created.document, history }]).ok).toBe(true);
  });

  it("keeps a creation-only graph when provenance asks for no History node", async () => {
    const test = harness();
    const creation = {
      label: "Delete MboI fragment 1,373–1,447",
      parameters: { operation: "delete-restriction-fragment" },
    };
    const created = await test.service.create({
      name: "Delete product",
      molecule: "dna",
      topology: "circular",
      residues: "ACGTACGT",
      creation,
      provenance: [
        {
          id: "cloning-ligation:1",
          source: "cloning-ligation",
          timestamp: null,
          detail: {
            operation: "cloning-ligation",
            sourceDocumentId: "doc-vector",
          },
        },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const history = created.history;
    if (history === null) throw new Error("the creation history is missing");
    // No history request was made, so the non-Gibson creation graph is not
    // extended with a fabricated child.
    expect(history.events).toHaveLength(1);
    expect(history.events[0]?.operation.label).toBe(creation.label);
    expect(history.events[0]?.operation.parameters).toEqual(creation.parameters);
    expect(history.currentEventId).toBe(history.events[0]?.id);
    expect(parseHistoryGraph(history).ok).toBe(true);
  });

  it("appends a provenance History node under the creation root", async () => {
    const test = harness();
    const pcr = {
      label: "PCR amplification: insert · F / R · 140 bp",
      parameters: { operation: "pcr-amplification", template: "insert" },
    };
    const gibson = {
      label: "GIBSON ASSEMBLY: Insert at SmaI (64), Overlap and insert 1..60 · 260 bp",
      parameters: {
        operation: "gibson-assembly",
        sources: [{ name: "vector", role: "vector", productSpan: { start: 0, end: 200 } }],
      },
    };
    const created = await test.service.create({
      name: "Gibson product",
      molecule: "dna",
      topology: "circular",
      residues: "ACGTACGTACGT",
      creation: pcr,
      provenance: [
        {
          id: "gibson-assembly:260",
          source: "gibson-assembly",
          timestamp: null,
          detail: { operation: "gibson-assembly", history: gibson },
        },
      ],
    });
    assertOk(created);
    const history = assertDefined(created.history, "the creation history");
    expect(history.events.map((event) => event.operation.label)).toEqual([pcr.label, gibson.label]);
    const root = assertDefined(history.events[0], "creation root");
    const child = assertDefined(history.events[1], "provenance child");
    expect(root.parents).toEqual([]);
    expect(root.children).toEqual([child.id]);
    expect(child.parents).toEqual([root.id]);
    expect(child.inputs.map((occurrence) => occurrence.stateId)).toEqual(root.outputStateIds);
    const childState = history.states.find((state) => state.stateId === child.outputStateIds[0]);
    expect(childState).toMatchObject({
      kind: "snapshot",
      availability: "available",
      documentId: created.document.documentId,
      revision: created.document.revision,
      document: created.document,
    });
    expect(history.currentEventId).toBe(child.id);
    expect(history.currentStateId).toBe(child.outputStateIds[0]);
    expect(assertDefined(history.branches[0], "main branch").headEventId).toBe(child.id);
    // The frozen core contract and the authority both accept the chain.
    expect(parseHistoryGraph(history).ok).toBe(true);
    expect(DocumentAuthority.create([{ document: created.document, history }]).ok).toBe(true);
  });

  it("saves a created document through Save, then reopens the bytes with equal residues and features", async () => {
    const test = harness();
    const target = "/virtual/output/created.dna";
    const created = await test.service.create({
      name: "Created DNA",
      molecule: "dna",
      topology: "linear",
      residues: "ACGTACGT",
      features: [
        {
          id: "feature-1",
          name: "created feature",
          type: "misc_feature",
          strand: "forward",
          location: { kind: "single", segments: [{ start: 0, end: 4 }] },
          color: null,
          qualifiers: [],
          originNodeId: null,
          metadata: {},
        },
      ],
    });
    if (!created.ok) throw new Error(created.message);

    test.dialogs.saveQueue.push(target);
    const saved = await test.service.save(savedPayload(created.documentId, created.document));
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.savedRevision).toBe(0);
    expect(saved.formatId).toBe(DOCUMENT_FORMAT_IDS.snapgeneDna);
    expect(test.dialogs.suggestedNames.at(-1)).toBe("Created_DNA.dna");
    expect(test.files.files.has(target)).toBe(true);
    // The session now owns a path and the recovery index names it.
    expect(test.service.sessionInfo(created.documentId)).toMatchObject({ path: target });
    expect(JSON.parse(test.index.text ?? "{}")).toMatchObject({
      entries: [{ targetPath: target, formatId: "snapgene-dna" }],
    });

    // Reopening an open target would focus it; close first so the save bytes
    // are read back through the parser.
    expect((await test.service.close({ documentId: created.documentId })).ok).toBe(true);
    test.dialogs.openQueue.push(target);
    const reopened = await test.service.open();
    assertOk(reopened);
    expect(reopened.document.residues).toBe(created.document.residues);
    expect(reopened.document.topology).toBe("linear");
    expect(reopened.document.features.map((feature) => feature.name)).toEqual(["created feature"]);
    expect(reopened.document.features.map((feature) => feature.location.kind)).toEqual(["single"]);
  });

  it("defaults an RNA document to EMBL and round-trips it", async () => {
    const test = harness();
    const target = "/virtual/output/created.embl";
    const created = await test.service.create({
      name: "Created RNA",
      molecule: "rna",
      topology: "linear",
      residues: "ACGUACGU",
    });
    if (!created.ok) throw new Error(created.message);
    expect(created.formatId).toBe(DOCUMENT_FORMAT_IDS.embl);
    expect(created.document.strandedness).toBe("single");
    expect(test.dialogs.suggestedNames).toEqual([]);

    test.dialogs.saveQueue.push(target);
    const saved = await test.service.save(savedPayload(created.documentId, created.document));
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.formatId).toBe(DOCUMENT_FORMAT_IDS.embl);
    expect(test.dialogs.suggestedNames.at(-1)).toBe("Created_RNA.embl");

    // Reopening an open target would focus it; close first so the save bytes
    // are read back through the parser.
    expect((await test.service.close({ documentId: created.documentId })).ok).toBe(true);
    test.dialogs.openQueue.push(target);
    const reopened = await test.service.open();
    assertOk(reopened);
    expect(reopened.document.molecule).toBe("rna");
    expect(reopened.document.residues).toBe(created.document.residues);
  });

  it("keeps the session pathless when Save As is cancelled and saves on the next attempt", async () => {
    const test = harness();
    const created = await test.service.create({
      name: "Pathless",
      molecule: "dna",
      topology: "linear",
      residues: "ACGT",
    });
    if (!created.ok) throw new Error(created.message);

    test.dialogs.saveQueue.push(null);
    const cancelled = await test.service.save(savedPayload(created.documentId, created.document));
    expect(cancelled).toMatchObject({ ok: false, code: "cancelled" });
    expect(test.service.sessionInfo(created.documentId)).toMatchObject({ path: null });
    expect(test.files.writes).toEqual([]);

    test.dialogs.saveQueue.push("/virtual/output/pathless.dna");
    const saved = await test.service.save(savedPayload(created.documentId, created.document));
    expect(saved.ok).toBe(true);
    expect(test.service.sessionInfo(created.documentId)).toMatchObject({
      path: "/virtual/output/pathless.dna",
    });
  });

  it("refuses autosave for a document that has no save location", async () => {
    const test = harness();
    const created = await test.service.create({
      name: "Unsaved",
      molecule: "dna",
      topology: "linear",
      residues: "ACGT",
    });
    if (!created.ok) throw new Error(created.message);
    const edited = { ...created.document, revision: 1 } as MoleculeDocument;
    const autosaved = await test.service.autosave({
      documentId: created.documentId,
      document: edited,
      history: null,
    });
    expect(autosaved).toMatchObject({ ok: false, code: "autosave-failed" });
    if (autosaved.ok) return;
    expect(autosaved.message).toContain("no save location");
    expect(test.index.writes).toBe(0);
  });

  it("refuses protein and invalid residues by name without registering a session", async () => {
    const test = harness();
    const protein = await test.service.create({
      name: "Protein",
      molecule: "protein",
      topology: "linear",
      residues: "MKT",
    });
    expect(protein).toMatchObject({ ok: false, code: "unsupported-molecule" });
    if (protein.ok) return;
    expect(protein.message).toContain("protein document");

    const invalid = await test.service.create({
      name: "Bad base",
      molecule: "dna",
      topology: "linear",
      residues: "ACGTX",
    });
    expect(invalid).toMatchObject({ ok: false, code: "invalid-document" });
    if (invalid.ok) return;
    expect(invalid.message).toContain('"X"');
    expect(invalid.message).toContain("index 4");
    expect(invalid.diagnostics.map((entry) => entry.code)).toContain("document.invalid-residues");

    const emptyCircular = await test.service.create({
      name: "Empty",
      molecule: "dna",
      topology: "circular",
      residues: "",
    });
    expect(emptyCircular).toMatchObject({ ok: false, code: "invalid-document" });
    if (emptyCircular.ok) return;
    expect(emptyCircular.message).toContain("empty circular molecule is invalid");
    expect(emptyCircular.diagnostics.map((entry) => entry.code)).toContain(
      "document.empty-circular",
    );

    // No id was consumed by a refused create, so the first session token is
    // still unknown: a refusal must not leave a half-registered session.
    for (const token of ["token-1", "token-2"]) {
      const closed = await test.service.close({ documentId: token });
      expect(closed).toMatchObject({ ok: false, code: "unknown-document" });
    }
  });

  it("does not leave a session when creation History construction fails", async () => {
    const test = harness(undefined, createDocumentRepository, {
      now: () => {
        throw new Error("simulated History clock failure");
      },
    });

    await expect(
      test.service.create({
        name: "History construction failure",
        molecule: "dna",
        topology: "linear",
        residues: "ACGT",
        creation: { label: "Import", parameters: {} },
      }),
    ).rejects.toThrow("simulated History clock failure");

    expect(test.service.sessionInfo("token-2")).toBeNull();
    expect(await test.service.close({ documentId: "token-2" })).toMatchObject({
      ok: false,
      code: "unknown-document",
    });
    expect(test.files.writes).toEqual([]);
    expect(test.index.writes).toBe(0);
  });

  it("never registers a session from a save payload", async () => {
    const test = harness();
    const opened = await openFixture(test);
    const refused = await test.service.save(savedPayload("not-a-session", opened.document));
    expect(refused).toMatchObject({ ok: false, code: "unknown-document" });
    const closed = await test.service.close({ documentId: "not-a-session" });
    expect(closed).toMatchObject({ ok: false, code: "unknown-document" });
    // The one real session is still the opened one, and no write happened.
    expect(test.service.sessionInfo(opened.documentId)).not.toBeNull();
    expect(test.files.writes).toEqual([]);
  });
});

describe("document service native primer compatibility preflight", () => {
  it("refuses a metadata-free draft Save As with a 7 or 11 nt primer binding site without writing", async () => {
    for (const length of [7, 11]) {
      const test = harness();
      const created = await test.service.create({
        name: `Short primer draft ${String(length)}`,
        molecule: "dna",
        topology: "linear",
        residues: PRIMER_DRAFT_RESIDUES,
        primers: [draftPrimer(`short-${String(length)}`, length)],
      });
      assertOk(created);
      const chosen = `/virtual/output/short-primer-${String(length)}.dna`;
      test.dialogs.saveQueue.push(chosen);

      const refused = await test.service.saveAs(
        savedPayload(created.documentId, created.document, created.history),
      );

      expectSaveRefusal(refused, "codec.dna.primer-binding-too-short");
      if (refused.ok) continue;
      expect(refused.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "codec.dna.primer-binding-too-short",
            path: "$.primers[0]",
            severity: "error",
          }),
        ]),
      );
      expect(test.files.files.has(chosen)).toBe(false);
      expect(test.files.writes).toEqual([]);
      expect(test.files.renames).toEqual([]);
      expect(test.service.sessionInfo(created.documentId)?.path).toBeNull();
    }
  });

  it("allows Save As for a metadata-free draft at the 12 nt primer boundary", async () => {
    const test = harness();
    const created = await test.service.create({
      name: "Boundary primer draft",
      molecule: "dna",
      topology: "linear",
      residues: PRIMER_DRAFT_RESIDUES,
      primers: [draftPrimer("boundary-12", 12)],
    });
    assertOk(created);
    const chosen = "/virtual/output/boundary-primer-12.dna";
    test.dialogs.saveQueue.push(chosen);

    const saved = await test.service.saveAs(
      savedPayload(created.documentId, created.document, created.history),
    );

    expect(saved.ok).toBe(true);
    expect(test.files.files.has(chosen)).toBe(true);
    expect(test.files.writes).not.toEqual([]);
  });
});

describe("document service opaque History safeguards", () => {
  it("characterizes clean unchanged no-History Save and Save As byte hashes", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const sourceHash = sha256(test.files.files.get(TARGET) ?? new Uint8Array());
    expect(document.revision).toBe(0);

    // The service rejects a clean same-revision Save as stale and writes nothing;
    // the renderer skips clean Save before calling Main.
    const cleanSave = await test.service.save(savedPayload(documentId, document));
    expect(cleanSave).toMatchObject({ ok: false, code: "stale-revision" });
    expect(sha256(test.files.files.get(TARGET) ?? new Uint8Array())).toBe(sourceHash);

    const copy = "/virtual/output/clean-copy.dna";
    test.dialogs.saveQueue.push(copy);
    const cleanSaveAs = await test.service.saveAs(savedPayload(documentId, document));
    expect(cleanSaveAs.ok).toBe(true);
    expect(sha256(test.files.files.get(copy) ?? new Uint8Array())).toBe(sourceHash);
    expect(sha256(test.files.files.get(TARGET) ?? new Uint8Array())).toBe(sourceHash);
  });

  it("characterizes clean unchanged opaque-History Save As as refused without writing", async () => {
    const test = harness();
    test.files.seed(TARGET, OPAQUE_HISTORY_FIXTURE_BYTES);
    test.dialogs.openQueue.push(TARGET);
    const opened = await test.service.open();
    assertOk(opened);
    if ("kind" in opened) throw new Error("expected a molecule document");
    expect(opened.history).toBeNull();
    expect(opened.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-not-imported",
    );
    const sourceHash = sha256(test.files.files.get(TARGET) ?? new Uint8Array());

    const chosen = "/virtual/output/clean-opaque-copy.dna";
    test.dialogs.saveQueue.push(chosen);
    const refused = await test.service.saveAs(
      savedPayload(opened.documentId, opened.document, opened.history),
    );

    expect(refused).toMatchObject({ ok: false, code: "save-failed" });
    if (refused.ok) return;
    expect(refused.message).toContain("no bytes were written");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-write-unsupported",
    );
    expect(test.files.files.has(chosen)).toBe(false);
    expect(sha256(test.files.files.get(TARGET) ?? new Uint8Array())).toBe(sourceHash);
    expect(test.service.sessionInfo(opened.documentId)?.path).toBe(TARGET);
  });

  it("journals changed History on a .dna with opaque History and refuses Save, Save As and export while preserving bytes, destination, binding and journal", async () => {
    const test = harness();
    test.files.seed(TARGET, OPAQUE_HISTORY_FIXTURE_BYTES);
    test.dialogs.openQueue.push(TARGET);
    const opened = expectOpened(await test.service.open());
    if ("kind" in opened) throw new Error("expected a molecule document");
    const { edited, history } = withHistory(opened.document);
    const autosave = await test.service.autosave(savedPayload(opened.documentId, edited, history));
    expect(autosave).toMatchObject({
      ok: true,
      journaled: true,
      revision: 1,
      baseRevision: 0,
    });

    const targetHash = fileHashIn(test.files, TARGET);
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    const journalHash = fileHashIn(test.files, journalPath);
    const decodedJournal = decodeRecoveryJournal(
      assertDefined(test.files.files.get(journalPath), "changed History journal"),
    );
    assertOk(decodedJournal);
    expect(decodedJournal.value.payload.history).toEqual(history);
    const binding = test.service.sourceBinding(opened.documentId);
    expect(decodedJournal.value.payload.targetBinding).toEqual(binding);
    const indexBefore = test.index.text;
    const writesBefore = test.files.writes.length;
    const renamesBefore = test.files.renames.length;
    const linksBefore = test.files.links.length;

    const refusedSave = await test.service.save(savedPayload(opened.documentId, edited, history));
    expectSaveRefusal(refusedSave, "repository.history-v2-unsupported");
    expect(fileHashIn(test.files, TARGET)).toBe(targetHash);
    expect(fileHashIn(test.files, journalPath)).toBe(journalHash);
    expect(test.service.sourceBinding(opened.documentId)).toEqual(binding);
    expect(test.service.sessionInfo(opened.documentId)?.path).toBe(TARGET);
    expect(test.index.text).toBe(indexBefore);
    expect(test.files.writes).toHaveLength(writesBefore);
    expect(test.files.renames).toHaveLength(renamesBefore);
    expect(test.files.links).toHaveLength(linksBefore);

    const destination = "/virtual/output/changed-history-existing.dna";
    test.files.seed(destination, FIXTURE_BYTES);
    const destinationHash = fileHashIn(test.files, destination);
    test.dialogs.saveQueue.push(destination);
    const refusedSaveAs = await test.service.saveAs(
      savedPayload(opened.documentId, edited, history),
    );
    expectSaveRefusal(refusedSaveAs, "repository.history-v2-unsupported");
    expect(fileHashIn(test.files, destination)).toBe(destinationHash);
    expect(fileHashIn(test.files, TARGET)).toBe(targetHash);
    expect(fileHashIn(test.files, journalPath)).toBe(journalHash);
    expect(test.service.sourceBinding(opened.documentId)).toEqual(binding);
    expect(test.service.sessionInfo(opened.documentId)?.path).toBe(TARGET);
    expect(test.index.text).toBe(indexBefore);
    expect(test.files.writes).toHaveLength(writesBefore);
    expect(test.files.renames).toHaveLength(renamesBefore);

    const exportDestination = "/virtual/output/changed-history-export.dna";
    test.files.seed(exportDestination, FIXTURE_BYTES);
    const exportHash = fileHashIn(test.files, exportDestination);
    test.dialogs.saveQueue.push(exportDestination);
    const refusedExport = await test.service.export({
      documentId: opened.documentId,
      document: edited,
      history,
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(refusedExport).toMatchObject({ ok: false, code: "export-failed" });
    if (refusedExport.ok) return;
    expect(refusedExport.message).toContain("no bytes were written");
    expect(refusedExport.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-v2-unsupported",
    );
    expect(fileHashIn(test.files, exportDestination)).toBe(exportHash);
    expect(fileHashIn(test.files, TARGET)).toBe(targetHash);
    expect(fileHashIn(test.files, journalPath)).toBe(journalHash);
    expect(test.service.sourceBinding(opened.documentId)).toEqual(binding);
    expect(test.service.sessionInfo(opened.documentId)?.path).toBe(TARGET);
    expect(test.index.text).toBe(indexBefore);
    expect(test.files.writes).toHaveLength(writesBefore);
    expect(test.files.renames).toHaveLength(renamesBefore);
    expect(
      [...test.files.files.keys()].filter((path) => path.endsWith(RECOVERY_TEMPORARY_SUFFIX)),
    ).toEqual([]);
  });

  it("refuses Save on an edited flat .dna with opaque History and preserves target, binding, work and journal", async () => {
    const test = harness();
    test.files.seed(TARGET, OPAQUE_HISTORY_FIXTURE_BYTES);
    test.dialogs.openQueue.push(TARGET);
    const opened = await test.service.open();
    assertOk(opened);
    if ("kind" in opened) throw new Error("expected a molecule document");
    expect(opened.history).toBeNull();
    expect(opened.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-not-imported",
    );

    const edited = editedDocument(opened.document);
    const autosave = await test.service.autosave(savedPayload(opened.documentId, edited, null));
    expect(autosave).toMatchObject({ ok: true, journaled: true });

    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    const targetHash = sha256(test.files.files.get(TARGET) ?? new Uint8Array());
    const journalHash = sha256(test.files.files.get(journalPath) ?? new Uint8Array());
    const binding = test.service.sourceBinding(opened.documentId);
    const indexBefore = test.index.text;
    const writesBefore = test.files.writes.length;
    const renamesBefore = test.files.renames.length;

    const refused = await test.service.save(savedPayload(opened.documentId, edited, null));

    expect(refused).toMatchObject({ ok: false, code: "save-failed" });
    if (refused.ok) return;
    expect(refused.message).toContain("no bytes were written");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-write-unsupported",
    );
    expect(sha256(test.files.files.get(TARGET) ?? new Uint8Array())).toBe(targetHash);
    expect(test.files.files.has(journalPath)).toBe(true);
    expect(sha256(test.files.files.get(journalPath) ?? new Uint8Array())).toBe(journalHash);
    expect(test.service.sourceBinding(opened.documentId)).toEqual(binding);
    expect(test.service.sessionInfo(opened.documentId)?.path).toBe(TARGET);
    expect(test.index.text).toBe(indexBefore);
    expect(test.files.writes).toHaveLength(writesBefore);
    expect(test.files.renames).toHaveLength(renamesBefore);
  });

  it("refuses Save As over a different existing .dna target carrying opaque History and preserves both sides", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const edited = editedDocument(document);
    const autosave = await test.service.autosave(savedPayload(documentId, edited, null));
    expect(autosave).toMatchObject({ ok: true, journaled: true });

    const chosen = "/virtual/output/existing-with-history.dna";
    test.files.seed(chosen, OPAQUE_HISTORY_FIXTURE_BYTES);
    const sourceHash = sha256(test.files.files.get(TARGET) ?? new Uint8Array());
    const targetHash = sha256(test.files.files.get(chosen) ?? new Uint8Array());
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    const journalHash = sha256(test.files.files.get(journalPath) ?? new Uint8Array());
    const binding = test.service.sourceBinding(documentId);
    const indexBefore = test.index.text;
    const writesBefore = test.files.writes.length;
    const renamesBefore = test.files.renames.length;
    test.dialogs.saveQueue.push(chosen);

    const refused = await test.service.saveAs(savedPayload(documentId, edited, null));

    expect(refused).toMatchObject({ ok: false, code: "save-failed" });
    if (refused.ok) return;
    expect(refused.message).toContain("no bytes were written");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-target-unsupported",
    );
    expect(sha256(test.files.files.get(chosen) ?? new Uint8Array())).toBe(targetHash);
    expect(sha256(test.files.files.get(TARGET) ?? new Uint8Array())).toBe(sourceHash);
    expect(sha256(test.files.files.get(journalPath) ?? new Uint8Array())).toBe(journalHash);
    expect(test.service.sourceBinding(documentId)).toEqual(binding);
    expect(test.service.sessionInfo(documentId)?.path).toBe(TARGET);
    expect(test.index.text).toBe(indexBefore);
    expect(test.files.writes).toHaveLength(writesBefore);
    expect(test.files.renames).toHaveLength(renamesBefore);
    expect(
      [...test.files.files.keys()].filter((path) => path.endsWith(RECOVERY_TEMPORARY_SUFFIX)),
    ).toEqual([]);
  });

  it("keeps the opaque History refusal across recovery restore and fresh reopen", async () => {
    const first = harness();
    first.files.seed(TARGET, OPAQUE_HISTORY_FIXTURE_BYTES);
    first.dialogs.openQueue.push(TARGET);
    const opened = expectOpened(await first.service.open());
    const edited = editedDocument(opened.document);
    const autosave = await first.service.autosave(savedPayload(opened.documentId, edited, null));
    expect(autosave).toMatchObject({ ok: true, journaled: true });
    const targetHash = fileHashIn(first.files, TARGET);
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    const journalHash = fileHashIn(first.files, journalPath);
    const binding = first.service.sourceBinding(opened.documentId);

    const restarted = harness();
    copyHarnessState(first, restarted);

    const listed = await restarted.service.listRecoveryEntries();
    assertOk(listed);
    expect(listed.entries).toHaveLength(1);
    const entry = assertDefined(listed.entries[0], "recovery entry");
    expect(entry).toMatchObject({ action: "promote", reason: "newer-unsaved" });
    const restored = expectOpened(
      await restarted.service.restoreRecoveryEntry({ recoveryId: entry.recoveryId }),
    );
    expect(restored.recovered).toBe(true);
    expect(restored.history).toBeNull();
    expect(restored.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "codec.dna.history-not-imported",
    );

    expectSaveRefusal(
      await restarted.service.save(
        savedPayload(restored.documentId, restored.document, restored.history),
      ),
      "codec.dna.history-write-unsupported",
    );
    expect(fileHashIn(restarted.files, TARGET)).toBe(targetHash);
    expect(fileHashIn(restarted.files, journalPath)).toBe(journalHash);
    expect(restarted.service.sourceBinding(restored.documentId)).toEqual(binding);

    expect((await restarted.service.close({ documentId: restored.documentId })).ok).toBe(true);
    restarted.dialogs.openQueue.push(TARGET);
    const reopened = expectOpened(await restarted.service.open());
    expect(reopened.history).toBeNull();
    expect(reopened.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "codec.dna.history-not-imported",
    );
    expectSaveRefusal(
      await restarted.service.save(
        savedPayload(reopened.documentId, editedDocument(reopened.document), null),
      ),
      "codec.dna.history-write-unsupported",
    );
    expect(fileHashIn(restarted.files, TARGET)).toBe(targetHash);
    expect(fileHashIn(restarted.files, journalPath)).toBe(journalHash);
  });

  it("keeps the opaque 0x07 History tree warning and refusal across recovery restore", async () => {
    const treeOnlyBytes = appendTlvBlock(
      FIXTURE_BYTES,
      0x07,
      new TextEncoder().encode("<HistoryTree/>"),
    );
    const first = harness();
    first.files.seed(TARGET, treeOnlyBytes);
    first.dialogs.openQueue.push(TARGET);
    const opened = expectOpened(await first.service.open());
    if ("kind" in opened) throw new Error("expected a molecule document");
    expect(opened.history).toBeNull();
    expect(opened.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-not-imported",
    );
    const edited = editedDocument(opened.document);
    const autosave = await first.service.autosave(savedPayload(opened.documentId, edited, null));
    expect(autosave).toMatchObject({ ok: true, journaled: true });
    const targetHash = fileHashIn(first.files, TARGET);
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    const journalHash = fileHashIn(first.files, journalPath);

    const restarted = harness();
    copyHarnessState(first, restarted);
    const listed = await restarted.service.listRecoveryEntries();
    assertOk(listed);
    expect(listed.entries).toHaveLength(1);
    const entry = assertDefined(listed.entries[0], "recovery entry");
    expect(entry).toMatchObject({ action: "promote", reason: "newer-unsaved" });
    const restored = expectOpened(
      await restarted.service.restoreRecoveryEntry({ recoveryId: entry.recoveryId }),
    );
    expect(restored.recovered).toBe(true);
    expect(restored.history).toBeNull();
    expect(restored.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "codec.dna.history-not-imported",
    );
    expectSaveRefusal(
      await restarted.service.save(
        savedPayload(restored.documentId, restored.document, restored.history),
      ),
      "codec.dna.history-write-unsupported",
    );
    expect(fileHashIn(restarted.files, TARGET)).toBe(targetHash);
    expect(fileHashIn(restarted.files, journalPath)).toBe(journalHash);
  });
});

describe("document service display-name rename context", () => {
  it("removes pending preservation context and updates the current snapshot on placeholder rename", async () => {
    const parsed = parseSnapGeneDna(FIXTURE_BYTES, {
      documentId: "rename-placeholder-doc",
      revision: 0,
    });
    if (!parsed.ok) throw new Error("fixture did not parse");
    const snapgene = parsed.value.metadata["snapgene"] as JsonObject;
    const blockOrder = Array.isArray(snapgene["blockOrder"])
      ? (snapgene["blockOrder"] as readonly JsonObject[])
      : [];
    const loadedDocument: MoleculeDocument = {
      ...parsed.value,
      metadata: {
        ...parsed.value.metadata,
        historyNativePreservation: { marker: "rename-context" },
        snapgene: {
          ...snapgene,
          blockOrder: [
            ...blockOrder,
            { role: "raw", type: 0x07, label: "history-tree", payloadBase64: "TREE_KEEP" },
            { role: "raw", type: 0x0b, label: "history-node", payloadBase64: "NODE_KEEP" },
          ],
        },
      },
    };
    const loadedHistory = createRootHistory(loadedDocument, historyClock());
    const target = "/virtual/input/renamed.dna";
    const test = harness(undefined, (options) => {
      const real = createDocumentRepository(options);
      const loaded = {
        status: "loaded" as const,
        schemaVersion: 1 as const,
        document: loadedDocument,
        history: loadedHistory,
        savePoint: null,
        diagnostics: [],
      };
      return {
        capabilities: real.capabilities,
        save: (request) => real.save(request),
        load: async () => loaded,
      };
    });
    test.files.seed(target, FIXTURE_BYTES);
    test.dialogs.openQueue.push(target);

    const opened = expectOpened(await test.service.open());
    if ("kind" in opened) throw new Error("expected a molecule document");
    expect(opened.document.name).toBe("renamed.dna");
    expect(opened.document.metadata["historyNativePreservation"]).toBeUndefined();
    expect(opened.history).not.toBeNull();
    if (opened.history === null) return;
    const current = opened.history.states.find(
      (state) => state.stateId === opened.history?.currentStateId,
    );
    if (current?.kind !== "snapshot" || current.availability !== "available") {
      throw new Error("expected current snapshot");
    }
    expect(current.document).toEqual(opened.document);
    expect(JSON.stringify(opened.history)).not.toContain("rename-context");
    expect(JSON.stringify(opened.document)).toContain("TREE_KEEP");
    expect(JSON.stringify(opened.document)).toContain("NODE_KEEP");
  });
});

describe("document service reconciled save response", () => {
  it("omits reconciled state on an ordinary project save response", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const projectPath = "/virtual/output/ordinary-response.sdna";
    test.dialogs.saveQueue.push(projectPath);

    const saved = await test.service.saveAs(savedPayload(documentId, document));

    assertOk(saved);
    expect(Object.hasOwn(saved, "reconciled")).toBe(false);
  });

  it("omits reconciled state on an ordinary project response with separate document objects", async () => {
    const test = harness();
    const created = await test.service.create({
      name: "Ordinary history project",
      molecule: "dna",
      topology: "circular",
      residues: "ACGTACGT",
    });
    assertOk(created);
    const authority = DocumentAuthority.create([
      {
        document: created.document,
        history: createRootHistory(created.document, historyClock()),
      },
    ]);
    assertOk(authority);
    const document = assertDefined(
      authority.value.getDocument(created.document.documentId),
      "authority document",
    );
    const history = assertDefined(
      authority.value.getHistory(created.document.documentId),
      "authority history",
    );
    const projectPath = "/virtual/output/ordinary-history-response.sdna";
    test.dialogs.saveQueue.push(projectPath);

    const saved = await test.service.saveAs(savedPayload(created.documentId, document, history));

    assertOk(saved);
    expect(saved.savedHistoryFingerprint).toBe(historyFingerprint(history));
    expect(Object.hasOwn(saved, "reconciled")).toBe(false);
  });

  it("returns sanitized native project state after a trim save and reopens it clean", async () => {
    const parent = moleculeDocumentFromDraft({
      documentId: "native-adopt-doc",
      name: "Parent source.dna",
      molecule: "dna",
      topology: "linear",
      residues: "GATCCGTA",
    });
    const current: MoleculeDocument = {
      ...moleculeDocumentFromDraft({
        documentId: "native-adopt-doc",
        name: "Current product.dna",
        molecule: "dna",
        topology: "linear",
        residues: "GATCTAGCGATCTGAC",
      }),
      revision: 1,
    };
    let historyCounter = 0;
    const nativeClock = {
      nextId: (prefix: string): string => {
        historyCounter += 1;
        return `${prefix}:native-adopt:${String(historyCounter)}`;
      },
    };
    const root = createRootHistory(parent, nativeClock);
    const relabeled: HistoryGraph = {
      ...root,
      events: root.events.map((event) => ({
        ...event,
        operation: { ...event.operation, label: parent.name },
      })),
    };
    const nativeHistory = appendSnapshotEvent(relabeled, {
      inputDocument: parent,
      outputDocument: current,
      label: "newFileFromSelection",
      parameters: {},
      clock: nativeClock,
    });
    const nativeBytes = writeSnapgeneNativeHistoryDna(current, nativeHistory);
    if (!nativeBytes.ok) {
      throw new Error(nativeBytes.diagnostics.map((entry) => entry.message).join("; "));
    }
    const sourcePath = "/virtual/input/native-adopt-source.dna";
    const projectPath = "/virtual/output/native-adopt-project.sdna";
    const test = harness();
    test.files.seed(sourcePath, nativeBytes.value);
    test.dialogs.openQueue.push(sourcePath);
    const opened = expectOpened(await test.service.open());
    if ("kind" in opened) throw new Error("expected a molecule document");
    expect(opened.document.metadata["historyNativePreservation"]).toBeDefined();
    expect(opened.history).not.toBeNull();
    if (opened.history === null) return;

    test.dialogs.saveQueue.push(projectPath);
    assertOk(
      await test.service.saveAs(savedPayload(opened.documentId, opened.document, opened.history)),
    );

    const editedDocument: MoleculeDocument = {
      ...opened.document,
      revision: opened.document.revision + 1,
      residues: `${opened.document.residues}A`,
    };
    const editedHistory = appendSnapshotEvent(opened.history, {
      inputDocument: opened.document,
      outputDocument: editedDocument,
      label: "Insert",
      parameters: {},
      operation: {
        kind: "set-methylation",
        flags: { dam: true, dcm: false, ecoki: false },
      },
      clock: nativeClock,
    });
    const authority = DocumentAuthority.create([
      { document: editedDocument, history: editedHistory },
    ]);
    assertOk(authority);
    const trimmed = authority.value.trimHistoryByDepth(opened.document.documentId, 0);
    assertOk(trimmed);
    expect(trimmed.value).not.toBeNull();
    const trimmedHistory = trimmed.value;
    if (trimmedHistory === null) return;

    const saved = await test.service.save(
      savedPayload(opened.documentId, editedDocument, trimmedHistory),
    );
    assertOk(saved);
    const reconciled = (
      saved as DocumentSaveResponse & {
        readonly reconciled?: {
          readonly document: MoleculeDocument;
          readonly history: HistoryGraph | null;
        };
      }
    ).reconciled;
    expect(reconciled).toBeDefined();
    if (reconciled === undefined) return;
    expectNoActiveNativeMetadata(reconciled.document);
    expectCurrentSnapshotDocument(reconciled.history, reconciled.document);
    for (const snapshot of availableSnapshotDocuments(
      assertDefined(reconciled.history, "reconciled History"),
    )) {
      expectNoActiveNativeMetadata(snapshot);
    }
    expect(saved.savedHistoryFingerprint).toBe(historyFingerprint(reconciled.history));

    const savedBytes = assertDefined(test.files.files.get(projectPath), "saved project bytes");
    const savedProject = readProjectFile(savedBytes);
    assertOk(savedProject);
    expectNoActiveNativeMetadata(savedProject.value.documents[0]?.document as MoleculeDocument);

    test.dialogs.openQueue.push(projectPath);
    const reopened = expectOpened(await test.service.open());
    if ("kind" in reopened) throw new Error("expected a molecule document");
    expect(reopened.document).toEqual(reconciled.document);
    expectNoActiveNativeMetadata(reopened.document);
  });
});

describe("document service recovered ancestor registration", () => {
  it("registers a separate pathless dirty session with its validated History", async () => {
    const openedPaths: string[] = [];
    const test = harness((info) => {
      openedPaths.push(info.path);
    });
    const source = await openFixture(test);
    const sourceSession = test.service.sessionInfo(source.documentId);
    const sourceWrites = test.files.writes.length;
    const sourceIndexWrites = test.index.writes;
    const freshBase: MoleculeDocument = {
      ...source.document,
      documentId: "doc-recovered-ancestor",
      revision: 0,
      name: "Recovered source",
    };
    const { edited, history } = withHistory(freshBase);

    const result = await test.service.registerRecoveredAncestor({
      document: edited,
      history,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.message);
    expect(result.documentId).not.toBe(source.documentId);
    expect(result.formatId).toBe(DOCUMENT_FORMAT_IDS.snapgeneDna);
    expect(result.document).toEqual(edited);
    expect(result.document.documentId).toBe("doc-recovered-ancestor");
    expect(result.history).toEqual(history);
    expect(result.savedRevision).toBeNull();
    expect(result.savedHistoryFingerprint).toBeNull();
    expect(result.recovered).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(test.service.sessionInfo(result.documentId)).toEqual({
      path: null,
      name: edited.name,
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(test.service.sessionInfo(source.documentId)).toEqual(sourceSession);
    expect(openedPaths).toEqual([TARGET]);
    expect(test.files.writes).toHaveLength(sourceWrites);
    expect(test.index.writes).toBe(sourceIndexWrites);
  });

  it("strips raw History packets and preservation context from registered recovered ancestors", async () => {
    const test = harness();
    const source = await openFixture(test);
    const sourceSnapgene = source.document.metadata["snapgene"] as JsonObject;
    const sourceOrder = snapgeneBlockOrder(source.document);
    const freshBase: MoleculeDocument = {
      ...source.document,
      documentId: "doc-recovered-native-strip",
      revision: 0,
      name: "Recovered native source",
      metadata: {
        ...source.document.metadata,
        snapshotLocal: { kept: true },
        historyNativePreservation: { marker: "recovered-context" },
        snapgene: {
          ...sourceSnapgene,
          blockOrder: [
            ...sourceOrder,
            { role: "raw", type: 0x07, label: "history-tree", payloadBase64: "TREE_RECOVERED" },
            { role: "raw", type: 0x0b, label: "history-node", payloadBase64: "NODE_RECOVERED" },
          ],
        },
      },
    };
    const { edited, history } = withHistory(freshBase);
    const result = await test.service.registerRecoveredAncestor({
      document: edited,
      history,
    });
    assertOk(result);
    expectNoActiveNativeMetadata(result.document);
    expect(result.document.metadata["snapshotLocal"]).toEqual({ kept: true });
    const recoveredHistory = assertDefined(result.history, "recovered History");
    for (const stateDocument of availableSnapshotDocuments(recoveredHistory)) {
      expectNoActiveNativeMetadata(stateDocument);
    }
    expectCurrentSnapshotDocument(recoveredHistory, result.document);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("TREE_RECOVERED");
    expect(serialized).not.toContain("NODE_RECOVERED");
    expect(serialized).not.toContain("recovered-context");
  });

  it("refuses inconsistent recovered History without registering a session", async () => {
    const test = harness();
    const source = await openFixture(test);
    const freshBase: MoleculeDocument = {
      ...source.document,
      documentId: "doc-recovered-invalid",
      revision: 0,
      name: "Recovered invalid",
    };
    const { edited, history } = withHistory(freshBase);

    const mismatched = await test.service.registerRecoveredAncestor({
      document: { ...edited, name: "Different current snapshot" },
      history,
    });
    expect(mismatched).toMatchObject({ ok: false, code: "invalid-document" });
    if (mismatched.ok) return;
    expect(mismatched.diagnostics.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(["repository.current-history-snapshot-mismatch"]),
    );
    expect(test.service.sessionInfo("token-2")).toBeNull();
    expect(test.files.writes).toEqual([]);

    const unvalidated = await test.service.registerRecoveredAncestor({
      document: edited,
      history: { ...history, documentId: "another-document" },
    });
    expect(unvalidated).toMatchObject({ ok: false, code: "invalid-document" });
    expect(test.service.sessionInfo("token-2")).toBeNull();
  });

  it("keeps the existing .dna v2 save refusal on a recovered pathless session", async () => {
    const test = harness();
    const source = await openFixture(test);
    const freshBase: MoleculeDocument = {
      ...source.document,
      documentId: "doc-recovered-save",
      revision: 0,
      name: "Recovered save",
    };
    const { edited, history } = withHistory(freshBase);
    const registered = await test.service.registerRecoveredAncestor({
      document: edited,
      history,
    });
    if (!registered.ok) throw new Error(registered.message);
    const writesBefore = test.files.writes.length;

    test.dialogs.saveQueue.push("/virtual/output/recovered.dna");
    const refused = await test.service.save(savedPayload(registered.documentId, edited, history));

    expect(refused).toMatchObject({ ok: false, code: "save-failed" });
    if (refused.ok) return;
    expect(refused.message).toContain("History schema v2");
    expect(refused.diagnostics.map((entry) => entry.code)).toContain(
      "repository.history-v2-unsupported",
    );
    expect(test.service.sessionInfo(registered.documentId)?.path).toBeNull();
    expect(test.files.writes).toHaveLength(writesBefore);
    expect(test.files.files.has("/virtual/output/recovered.dna")).toBe(false);
  });
});

const GEL_MARKER: GelLane = {
  id: "lane-marker",
  kind: "marker",
  label: "1 kb ladder",
  source: null,
  mode: "uncut",
  enzymes: [],
};

const GEL_SAMPLE: GelLane = {
  id: "lane-sample-1",
  kind: "sample",
  label: "pUC19",
  source: { name: "pUC19", residues: "GAATTCGGATCC", topology: "circular" },
  mode: "digest",
  enzymes: ["EcoRI"],
};

function createGelPayload(): CreateGelDocumentPayload {
  return {
    name: "Gel 1",
    lanes: [GEL_MARKER, GEL_SAMPLE],
    markerLadderId: "1 kb ladder",
    agarosePercent: 0.8,
    buffer: "TBE",
  };
}

describe("gel analysis documents", () => {
  it("creates, saves and reopens a gel through the .sdna container", async () => {
    const test = harness();
    const created = await test.service.createGel(createGelPayload());
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.document.kind).toBe("gel");
    expect(created.savedRevision).toBeNull();

    const target = "/virtual/output/gel.sdna";
    test.dialogs.saveQueue.push(target);
    const saved = await test.service.saveGel({
      documentId: created.documentId,
      document: created.document,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.formatId).toBe(DOCUMENT_FORMAT_IDS.opengeneProject);
    expect(test.files.statSize(target)).not.toBeNull();

    test.dialogs.openQueue.push(target);
    const reopened = await test.service.openAny();
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    if (!("kind" in reopened)) {
      throw new Error("expected a gel descriptor");
    }
    expect(reopened.kind).toBe("gel");
    expect(reopened.document).toEqual(created.document);
    expect(reopened.savedRevision).toBe(0);

    // The molecule-only open path refuses the same container by name instead of
    // handing a gel to a molecule consumer.
    test.dialogs.openQueue.push(target);
    const narrow = await test.service.open();
    expect(narrow).toMatchObject({ ok: false, code: "unsupported-format" });
  });

  it("re-saves an edited gel and refuses a stale revision", async () => {
    const test = harness();
    const created = await test.service.createGel(createGelPayload());
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const target = "/virtual/output/gel.sdna";
    test.dialogs.saveQueue.push(target);
    const first = await test.service.saveGel({
      documentId: created.documentId,
      document: created.document,
    });
    expect(first.ok).toBe(true);

    const edited: GelDocument = {
      ...created.document,
      revision: 1,
      agarosePercent: 1.2,
      lanes: created.document.lanes.map((lane) =>
        lane.kind === "sample" ? { ...lane, mode: "uncut", enzymes: [] } : lane,
      ),
    };
    const second = await test.service.saveGel({
      documentId: created.documentId,
      document: edited,
    });
    expect(second.ok).toBe(true);

    test.dialogs.openQueue.push(target);
    const reopened = await test.service.openAny();
    expect(reopened.ok).toBe(true);
    if (!reopened.ok || !("kind" in reopened)) return;
    expect(reopened.document).toEqual(edited);

    const stale = await test.service.saveGel({
      documentId: created.documentId,
      document: edited,
    });
    expect(stale).toMatchObject({ ok: false, code: "stale-revision" });
  });

  it("refuses a standalone .gel save by name and names the project format", async () => {
    const test = harness();
    const created = await test.service.createGel(createGelPayload());
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    test.dialogs.saveQueue.push("/virtual/output/gel.gel");
    const refused = await test.service.saveGelAs({
      documentId: created.documentId,
      document: created.document,
    });
    expect(refused).toMatchObject({ ok: false, code: "unsupported-format" });
    if (refused.ok) return;
    expect(refused.message).toContain("Standalone .gel");
    expect(refused.message).toContain(".sdna");
    expect(test.files.statSize("/virtual/output/gel.gel")).toBeNull();
  });

  it("refuses molecule save, export and autosave on a gel session", async () => {
    const test = harness();
    const opened = await openFixture(test);
    const created = await test.service.createGel(createGelPayload());
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const moleculeSave = await test.service.save({
      documentId: created.documentId,
      document: opened.document,
      history: null,
    });
    expect(moleculeSave).toMatchObject({ ok: false, code: "unsupported-format" });

    const exported = await test.service.export({
      documentId: created.documentId,
      document: opened.document,
      history: null,
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    });
    expect(exported).toMatchObject({ ok: false, code: "unsupported-format" });

    const autosaved = await test.service.autosave({
      documentId: created.documentId,
      document: opened.document,
      history: null,
    });
    expect(autosaved).toMatchObject({ ok: false, code: "autosave-failed" });
  });
});

/**
 * G12b: a file that holds several molecules is inspected, never reduced to its
 * first record. The service returns record summaries and opens exactly the
 * records the user ticked, one pathless session each, so writing one record
 * cannot truncate the source file.
 */
describe("document service multi-record inspection", () => {
  const MULTI_FASTA =
    ">first dna record\nACGTACGTACGT\n>bad dna record\nACGT????\n>third dna record\nTTTTGGGG\n";

  it("inspects a three-record file and reports the refused record by index", async () => {
    const test = harness();
    test.files.seed("/virtual/input/many.fasta", new TextEncoder().encode(MULTI_FASTA));
    test.dialogs.openQueue.push("/virtual/input/many.fasta");

    const inspected = await test.service.inspectRecords();
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    if (!("kind" in inspected) || inspected.kind !== "records") {
      throw new Error("expected a record inspection");
    }
    expect(inspected.formatId).toBe(DOCUMENT_FORMAT_IDS.fasta);
    expect(inspected.fileName).toBe("many.fasta");
    expect(inspected.records.map((record) => record.index)).toEqual([0, 2]);
    // A FASTA record is named by the first token of its header, like SnapGene.
    expect(inspected.records.map((record) => record.name)).toEqual(["first", "third"]);
    expect(inspected.records.map((record) => record.length)).toEqual([12, 8]);
    expect(inspected.failures).toHaveLength(1);
    expect(inspected.failures[0]).toMatchObject({ index: 1 });
    expect(inspected.failures[0]?.code).toMatch(/^codec\.fasta\./u);
    expect(JSON.stringify(inspected)).not.toContain("/virtual");
  });

  it("opens the ticked records as separate pathless sessions", async () => {
    const test = harness();
    test.files.seed("/virtual/input/many.fasta", new TextEncoder().encode(MULTI_FASTA));
    test.dialogs.openQueue.push("/virtual/input/many.fasta");
    const inspected = await test.service.inspectRecords();
    if (!inspected.ok || !("kind" in inspected) || inspected.kind !== "records") {
      throw new Error("expected a record inspection");
    }

    const opened = await test.service.openRecords({
      inspectionId: inspected.inspectionId,
      indices: [2, 0],
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.failures).toEqual([]);
    expect(opened.records).toHaveLength(2);
    expect(opened.records.map((record) => record.document.name)).toEqual(["third", "first"]);
    expect(new Set(opened.records.map((record) => record.documentId)).size).toBe(2);
    for (const record of opened.records) {
      expect(record.savedRevision).toBeNull();
      expect(record.history).toBeNull();
      expect(record.document.documentId).toContain(":");
      // A pathless record has no target until Save As chooses one.
      expect(record.document.revision).toBe(0);
    }

    // The inspection is one-shot: opening it again cannot mint more sessions.
    const again = await test.service.openRecords({
      inspectionId: inspected.inspectionId,
      indices: [0],
    });
    expect(again).toMatchObject({ ok: false, code: "unknown-document" });
  });

  it("reports a requested record that did not parse instead of skipping it", async () => {
    const test = harness();
    test.files.seed("/virtual/input/many.fasta", new TextEncoder().encode(MULTI_FASTA));
    test.dialogs.openQueue.push("/virtual/input/many.fasta");
    const inspected = await test.service.inspectRecords();
    if (!inspected.ok || !("kind" in inspected) || inspected.kind !== "records") {
      throw new Error("expected a record inspection");
    }

    const opened = await test.service.openRecords({
      inspectionId: inspected.inspectionId,
      indices: [1, 0],
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.records).toHaveLength(1);
    expect(opened.failures).toHaveLength(1);
    expect(opened.failures[0]).toMatchObject({ index: 1 });
  });

  it("keeps a single-record file on the ordinary open path", async () => {
    const test = harness();
    test.files.seed(
      "/virtual/input/one.fasta",
      new TextEncoder().encode(">only record\nACGTACGT\n"),
    );
    test.dialogs.openQueue.push("/virtual/input/one.fasta");

    const inspected = await test.service.inspectRecords();
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    expect("kind" in inspected).toBe(false);
    if ("kind" in inspected) return;
    // No record suffix: the ordinary open parsed with the session token.
    expect(inspected.document.documentId).toBe(inspected.documentId);
    expect(inspected.savedRevision).toBe(0);
  });

  it("refuses a file that holds more records than inspection may hold", async () => {
    const test = harness();
    const records = Array.from(
      { length: 257 },
      (_, index) => `>record_${String(index)} dna\nACGT\n`,
    ).join("");
    test.files.seed("/virtual/input/too-many.fasta", new TextEncoder().encode(records));
    test.dialogs.openQueue.push("/virtual/input/too-many.fasta");

    const inspected = await test.service.inspectRecords();
    expect(inspected).toMatchObject({ ok: false, code: "file-too-large" });
    if (inspected.ok) return;
    expect(inspected.message).toContain("257 records");
  });
});

/**
 * G12b: Features ▸ Import Features… reads the track in main and returns core
 * features for one target. Coordinates come from the reader; the service
 * applies nothing, so the renderer's one compound command stays authoritative.
 */
describe("document service feature import", () => {
  const TRACK =
    "##gff-version 3\nchrom1\tOpenGene\tCDS\t1\t4\t.\t+\t0\tID=cds1\nchrom1\tOpenGene\tmisc_feature\t5\t8\t.\t-\t.\tID=f2\n";

  async function openTarget(
    test: Harness,
    text = ">chrom1 target sequence\nACGTACGTACGTACGT\n",
  ): Promise<string> {
    test.files.seed("/virtual/input/target.fasta", new TextEncoder().encode(text));
    test.dialogs.openQueue.push("/virtual/input/target.fasta");
    const opened = await test.service.open();
    if (!opened.ok) throw new Error(opened.message);
    return opened.documentId;
  }

  it("returns one core-feature group for the target document", async () => {
    const test = harness();
    const documentId = await openTarget(test);
    test.files.seed("/virtual/input/track.gff3", new TextEncoder().encode(TRACK));
    test.dialogs.trackQueue.push("/virtual/input/track.gff3");

    const imported = await test.service.importFeatures({ documentId });
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.fileName).toBe("track.gff3");
    expect(imported.formatId).toBe("gff3");
    expect(imported.groups).toHaveLength(1);
    expect(imported.groups[0]?.sequenceId).toBe("chrom1");
    expect(imported.groups[0]?.features).toHaveLength(2);
    expect(imported.groups[0]?.features.map((feature) => feature.location)).toEqual([
      { kind: "single", segments: [{ start: 0, end: 4 }] },
      { kind: "single", segments: [{ start: 4, end: 8 }] },
    ]);
    expect(JSON.stringify(imported)).not.toContain("/virtual");
  });

  it("refuses a track whose sequence ids name no open document", async () => {
    const test = harness();
    const documentId = await openTarget(test);
    test.files.seed("/virtual/input/track.bed", new TextEncoder().encode("other\t0\t4\n"));
    test.dialogs.trackQueue.push("/virtual/input/track.bed");

    const imported = await test.service.importFeatures({ documentId });
    expect(imported.ok).toBe(false);
    if (imported.ok) return;
    expect(imported.code).toBe("invalid-file");
    expect(imported.message).toContain("other");
    expect(imported.message).toContain("chrom1");
  });

  it("refuses an unknown extension before reading the file", async () => {
    const test = harness();
    const documentId = await openTarget(test);
    test.files.seed("/virtual/input/track.txt", new TextEncoder().encode(TRACK));
    test.dialogs.trackQueue.push("/virtual/input/track.txt");

    const imported = await test.service.importFeatures({ documentId });
    expect(imported).toMatchObject({ ok: false, code: "unsupported-format" });
  });

  it("refuses a track larger than the format byte budget", async () => {
    const test = harness();
    const documentId = await openTarget(test);
    test.files.seed("/virtual/input/huge.bed", new TextEncoder().encode("chrom1\t0\t4\n"));
    test.files.sizeOverrides.set("/virtual/input/huge.bed", Number.MAX_SAFE_INTEGER);
    test.dialogs.trackQueue.push("/virtual/input/huge.bed");

    const imported = await test.service.importFeatures({ documentId });
    expect(imported).toMatchObject({ ok: false, code: "file-too-large" });
  });

  it("refuses an unknown target session and a protein target by name", async () => {
    const test = harness();
    const missing = await test.service.importFeatures({ documentId: "token-unknown" });
    expect(missing).toMatchObject({ ok: false, code: "unknown-document" });

    test.files.seed(
      "/virtual/input/protein.fasta",
      new TextEncoder().encode(">protein protein sequence\nMRGKPT\n"),
    );
    test.dialogs.openQueue.push("/virtual/input/protein.fasta");
    const opened = await test.service.open();
    if (!opened.ok) throw new Error(opened.message);
    const protein = await test.service.importFeatures({ documentId: opened.documentId });
    expect(protein).toMatchObject({ ok: false, code: "unsupported-molecule" });
  });
});

describe("document service guarded target safety", () => {
  function sameLengthEdit(bytes: Uint8Array): Uint8Array {
    const changed = new Uint8Array(bytes);
    changed[Math.floor(changed.length / 2)] = (changed[Math.floor(changed.length / 2)] ?? 0) ^ 0x01;
    return changed;
  }

  function changedValidDna(document: MoleculeDocument): Uint8Array {
    const written = writeSnapGeneDna(editedDocument(document));
    expect(written.ok).toBe(true);
    if (!written.ok) throw new Error("fixture write failed");
    return written.value;
  }

  it("creates a new Save As target through a no-replace link and refreshes its baseline", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const chosen = "/virtual/output/new-copy.dna";
    test.dialogs.saveQueue.push(chosen);

    const first = await test.service.saveAs(savedPayload(documentId, editedDocument(document)));
    expect(first.ok).toBe(true);
    expect(test.files.links).toHaveLength(1);
    expect(test.files.renames).toEqual([]);
    expect(test.files.files.has(chosen)).toBe(true);
    expect(test.files.files.get(TARGET)).toEqual(FIXTURE_BYTES);

    const secondEdit = editedDocument(editedDocument(document));
    const second = await test.service.save(savedPayload(documentId, secondEdit));
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.savedRevision).toBe(2);
    expect(test.files.renames).toHaveLength(1);
    const secondBytes = new Uint8Array(test.files.files.get(chosen) ?? []);
    expect(secondBytes).not.toEqual(FIXTURE_BYTES);

    // A normal Save replaces the target with a new file identity; the second
    // ordinary Save must authorize against that refreshed binding, not the
    // baseline captured when Save As created the target.
    const thirdEdit = {
      ...editedDocument(secondEdit),
      features: secondEdit.features.map((feature, index) =>
        index === 0 ? { ...feature, name: "third edit feature" } : feature,
      ),
    };
    const third = await test.service.save(savedPayload(documentId, thirdEdit));
    const thirdOutcome = third.ok
      ? { ok: true }
      : { ok: false, code: third.code, diagnostics: third.diagnostics.map((entry) => entry.code) };
    expect(thirdOutcome).toEqual({ ok: true });
    if (!third.ok) return;
    expect(third.savedRevision).toBe(3);
    expect(test.files.renames).toHaveLength(2);
    expect(test.files.files.get(chosen)).not.toEqual(secondBytes);
  });

  it("refuses a normal Save after a same-size external edit and retains the old baseline and journal", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const edited = editedDocument(document);
    const autosave = await test.service.autosave(savedPayload(documentId, edited, null));
    expect(autosave.ok).toBe(true);
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    const journalBefore = new Uint8Array(test.files.files.get(journalPath) ?? []);
    const externalBytes = sameLengthEdit(FIXTURE_BYTES);
    test.files.seed(TARGET, externalBytes);

    const refused = await test.service.save(savedPayload(documentId, editedDocument(edited), null));

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code).toBe("save-failed");
    expect(refused.diagnostics.some((entry) => entry.code === "write.target-changed")).toBe(true);
    expect(test.files.files.get(TARGET)).toEqual(externalBytes);
    expect(test.files.files.get(journalPath)).toEqual(journalBefore);
    expect(
      [...test.files.files.keys()].filter((path) => path.endsWith(RECOVERY_TEMPORARY_SUFFIX)),
    ).toEqual([]);

    // Restoring the original bytes revalidates the retained exact baseline;
    // the refused attempt never refreshed the session binding.
    test.files.seed(TARGET, FIXTURE_BYTES);
    const saved = await test.service.save(savedPayload(documentId, editedDocument(edited), null));
    expect(saved.ok).toBe(true);
    expect(test.files.files.has(journalPath)).toBe(false);
  });

  it("refuses a normal Save when the target was deleted", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    test.files.files.delete(TARGET);

    const refused = await test.service.save(savedPayload(documentId, editedDocument(document)));

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code).toBe("save-failed");
    expect(refused.diagnostics.some((entry) => entry.code === "write.target-missing")).toBe(true);
    expect(test.files.files.has(TARGET)).toBe(false);
    expect(
      [...test.files.files.keys()].filter((path) => path.endsWith(RECOVERY_TEMPORARY_SUFFIX)),
    ).toEqual([]);
  });

  it("refuses a new Save As target that appears between selection and commit", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const chosen = "/virtual/output/raced.dna";
    test.dialogs.saveQueue.push(chosen);
    let injected = false;
    test.files.onFsyncDirectory = () => {
      if (!injected && !test.files.files.has(chosen)) {
        injected = true;
        test.files.seed(chosen, new TextEncoder().encode("external file"));
      }
    };

    const refused = await test.service.saveAs(savedPayload(documentId, editedDocument(document)));

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.diagnostics.some((entry) => entry.code === "write.target-present")).toBe(true);
    expect(new TextDecoder().decode(test.files.files.get(chosen))).toBe("external file");
    expect(test.service.sessionInfo(documentId)?.path).toBe(TARGET);
    expect(
      [...test.files.files.keys()].filter((path) => path.endsWith(RECOVERY_TEMPORARY_SUFFIX)),
    ).toEqual([]);
  });

  it("replaces an existing Save As target selected through the dialog when it is unchanged", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const chosen = "/virtual/output/existing.dna";
    test.files.seed(chosen, new TextEncoder().encode("old chosen bytes"));
    test.dialogs.saveQueue.push(chosen);

    const saved = await test.service.saveAs(savedPayload(documentId, editedDocument(document)));

    expect(saved.ok).toBe(true);
    expect(test.files.renames).toHaveLength(1);
    expect(test.service.sessionInfo(documentId)?.path).toBe(chosen);
    expect(test.files.files.get(chosen)).not.toEqual(new TextEncoder().encode("old chosen bytes"));
  });

  it("refuses a selected existing Save As target changed before commit and rolls back the session path", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const chosen = "/virtual/output/existing-race.dna";
    test.files.seed(chosen, new TextEncoder().encode("previous content"));
    test.dialogs.saveQueue.push(chosen);
    let mutated = false;
    test.files.onFsyncDirectory = () => {
      if (!mutated) {
        mutated = true;
        test.files.seed(chosen, new TextEncoder().encode("external content"));
      }
    };

    const refused = await test.service.saveAs(savedPayload(documentId, editedDocument(document)));

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.diagnostics.some((entry) => entry.code === "write.target-changed")).toBe(true);
    expect(new TextDecoder().decode(test.files.files.get(chosen))).toBe("external content");
    expect(test.service.sessionInfo(documentId)?.path).toBe(TARGET);
    expect(
      [...test.files.files.keys()].filter((path) => path.endsWith(RECOVERY_TEMPORARY_SUFFIX)),
    ).toEqual([]);
  });

  it("serializes conflicting concurrent Save As writes to one canonical target", async () => {
    const firstPath = "/virtual/input/first.dna";
    const secondPath = "/virtual/input/second.dna";
    const test = harness();
    const first = await openFixture(test, firstPath);
    const second = await openFixture(test, secondPath);
    const shared = "/virtual/output/shared.dna";
    test.dialogs.saveQueue.push(shared, shared);

    const results = await Promise.all([
      test.service.saveAs(savedPayload(first.documentId, editedDocument(first.document))),
      test.service.saveAs(savedPayload(second.documentId, editedDocument(second.document))),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const refused = results.find((result) => !result.ok);
    expect(refused).toBeDefined();
    if (refused !== undefined && !refused.ok) {
      expect(refused.diagnostics.some((entry) => entry.code === "write.target-changed")).toBe(true);
    }
    expect(test.files.files.has(shared)).toBe(true);
    const firstWon = results[0]?.ok === true;
    expect(test.service.sessionInfo(first.documentId)?.path).toBe(firstWon ? shared : firstPath);
    expect(test.service.sessionInfo(second.documentId)?.path).toBe(firstWon ? secondPath : shared);
    expect(
      [...test.files.files.keys()].filter((path) => path.endsWith(RECOVERY_TEMPORARY_SUFFIX)),
    ).toEqual([]);
  });

  it("keeps a stale recovery journal un-promoted and un-discarded after the target changes", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const edited = editedDocument(document);
    const autosave = await test.service.autosave(savedPayload(documentId, edited, null));
    expect(autosave.ok).toBe(true);
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    const journalBefore = new Uint8Array(test.files.files.get(journalPath) ?? []);
    const changedBytes = changedValidDna(document);
    test.files.seed(TARGET, changedBytes);

    const list = await test.service.listRecoveryEntries();
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.entries).toHaveLength(1);
    expect(list.entries[0]).toMatchObject({ action: "refuse", reason: "target-changed" });

    const recoveryId = list.entries[0]?.recoveryId ?? "";
    const restore = await test.service.restoreRecoveryEntry({ recoveryId });
    expect(restore.ok).toBe(false);
    if (!restore.ok) expect(restore.code).toBe("recovery-not-promotable");
    const discard = await test.service.discardRecoveryEntry({ recoveryId });
    expect(discard.ok).toBe(false);
    expect(test.files.files.get(journalPath)).toEqual(journalBefore);
    expect(test.files.files.get(TARGET)).toEqual(changedBytes);

    const kept = await test.service.listRecoveryEntries();
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(kept.entries).toHaveLength(1);
  });

  it("keeps a stale pre-trim journal refused after a trim save replaces the target", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const marker = "REMOVED_PRE_TRIM_HISTORY_MARKER_5e1c";
    const removedOnlyDocument: MoleculeDocument = {
      ...document,
      revision: document.revision + 1,
      name: marker,
      features: document.features.map((feature, index) =>
        index === 0 ? { ...feature, name: `${marker}-feature` } : feature,
      ),
    };
    const currentDocument: MoleculeDocument = {
      ...document,
      revision: document.revision + 2,
      name: "trimmed current plasmid",
    };
    const operation = {
      kind: "set-methylation" as const,
      flags: { dam: true, dcm: false, ecoki: false },
    };
    const clock = historyClock();
    const root = createRootHistory(document, clock);
    const withRemovedEvent = appendSnapshotEvent(root, {
      inputDocument: document,
      outputDocument: removedOnlyDocument,
      label: `Removed operation ${marker}`,
      parameters: { marker },
      operation,
      clock,
    });
    const preTrimHistory = appendSnapshotEvent(withRemovedEvent, {
      inputDocument: removedOnlyDocument,
      outputDocument: currentDocument,
      label: "Current edit",
      parameters: {},
      operation,
      clock,
    });
    const projectPath = "/virtual/output/trim-stale-journal.sdna";
    test.dialogs.saveQueue.push(projectPath);
    assertOk(await test.service.saveAs(savedPayload(documentId, currentDocument, preTrimHistory)));
    const preBytes = new Uint8Array(
      assertDefined(test.files.files.get(projectPath), "pre-trim project bytes"),
    );
    const preRead = readProjectFile(preBytes);
    assertOk(preRead);
    expect(JSON.stringify(preRead.value)).toContain(marker);

    const unsavedDocument: MoleculeDocument = {
      ...currentDocument,
      revision: currentDocument.revision + 1,
      name: "unsaved pre-trim edit",
    };
    const journalHistory = appendSnapshotEvent(preTrimHistory, {
      inputDocument: currentDocument,
      outputDocument: unsavedDocument,
      label: "Unsaved pre-trim edit",
      parameters: {},
      operation,
      clock,
    });
    assertOk(
      await test.service.autosave(savedPayload(documentId, unsavedDocument, journalHistory)),
    );
    const journalPath = `${projectPath}${RECOVERY_JOURNAL_SUFFIX}`;
    const journalBefore = new Uint8Array(
      assertDefined(test.files.files.get(journalPath), "pre-trim recovery journal"),
    );
    const decodedJournal = decodeRecoveryJournal(journalBefore);
    assertOk(decodedJournal);
    expect(JSON.stringify(decodedJournal.value.payload.history)).toContain(marker);
    expect(decodedJournal.value.payload.targetBinding).toEqual(
      test.service.sourceBinding(documentId),
    );
    assertOk(await test.service.close({ documentId }));

    test.dialogs.openQueue.push(projectPath);
    const reopened = await test.service.open();
    assertOk(reopened);
    expect(reopened.history).toEqual(preTrimHistory);
    if (reopened.history === null) throw new Error("expected reopened pre-trim History");
    const authority = DocumentAuthority.create([
      { document: reopened.document, history: reopened.history },
    ]);
    assertOk(authority);
    const trimmed = authority.value.trimHistoryByDepth(reopened.document.documentId, 0);
    assertOk(trimmed);
    expect(trimmed.value).not.toBeNull();
    const trimmedHistory = trimmed.value;
    if (trimmedHistory === null) return;
    const saved = await test.service.save(
      savedPayload(reopened.documentId, reopened.document, trimmedHistory),
    );
    assertOk(saved);
    expect(saved.savedRevision).toBe(reopened.document.revision);
    expect(saved.savedHistoryFingerprint).toBe(historyFingerprint(trimmedHistory));

    const savedBytes = new Uint8Array(
      assertDefined(test.files.files.get(projectPath), "trimmed project bytes"),
    );
    expect(savedBytes).not.toEqual(preBytes);
    const savedRead = readProjectFile(savedBytes);
    assertOk(savedRead);
    expect(savedRead.value.documents[0]?.history).toEqual(trimmedHistory);
    expect(JSON.stringify(savedRead.value)).not.toContain(marker);
    expect(test.files.files.get(journalPath)).toEqual(journalBefore);

    const listed = await test.service.listRecoveryEntries();
    assertOk(listed);
    expect(listed.entries[0]).toMatchObject({ action: "refuse", reason: "target-changed" });
    const recoveryId = listed.entries[0]?.recoveryId ?? "";
    const restore = await test.service.restoreRecoveryEntry({ recoveryId });
    expect(restore.ok).toBe(false);
    if (!restore.ok) expect(restore.code).toBe("recovery-not-promotable");
    const discard = await test.service.discardRecoveryEntry({ recoveryId });
    expect(discard.ok).toBe(false);
    expect(test.files.files.get(journalPath)).toEqual(journalBefore);
    expect(test.files.files.get(projectPath)).toEqual(savedBytes);
  });

  it("distinguishes unreadable, invalid and missing recovery targets", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const autosave = await test.service.autosave(
      savedPayload(documentId, editedDocument(document), null),
    );
    expect(autosave.ok).toBe(true);
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    const journalBefore = new Uint8Array(test.files.files.get(journalPath) ?? []);

    test.files.unreadablePaths.add(TARGET);
    const unreadable = await test.service.listRecoveryEntries();
    expect(unreadable.ok).toBe(true);
    if (unreadable.ok) {
      expect(unreadable.entries[0]).toMatchObject({
        action: "refuse",
        reason: "target-unreadable",
      });
    }
    test.files.unreadablePaths.delete(TARGET);

    test.files.seed(TARGET, new TextEncoder().encode("not a dna file"));
    const invalid = await test.service.listRecoveryEntries();
    expect(invalid.ok).toBe(true);
    if (invalid.ok) {
      expect(invalid.entries[0]).toMatchObject({
        action: "refuse",
        reason: "target-invalid",
      });
    }

    test.files.files.delete(TARGET);
    const missing = await test.service.listRecoveryEntries();
    expect(missing.ok).toBe(true);
    if (missing.ok) {
      expect(missing.entries[0]).toMatchObject({ action: "promote", reason: "target-missing" });
    }
    expect(test.files.files.get(journalPath)).toEqual(journalBefore);
  });

  it("refuses to replace a recovery journal changed externally", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const edited = editedDocument(document);
    expect((await test.service.autosave(savedPayload(documentId, edited, null))).ok).toBe(true);
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    const external = new TextEncoder().encode("external journal bytes");
    test.files.seed(journalPath, external);
    const secondEdit = editedDocument(edited);

    const refused = await test.service.autosave(savedPayload(documentId, secondEdit, null));

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code).toBe("autosave-failed");
    expect(refused.diagnostics.some((entry) => entry.code === "write.target-changed")).toBe(true);
    expect(test.files.files.get(journalPath)).toEqual(external);
    expect(test.files.files.get(TARGET)).toEqual(FIXTURE_BYTES);
  });

  it("keeps the journal target binding when restoring a missing target", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const edited = editedDocument(document);
    expect((await test.service.autosave(savedPayload(documentId, edited, null))).ok).toBe(true);
    const captured = test.files.captureFile(TARGET);
    if (captured.status !== "captured") throw new Error("source capture failed");
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    test.files.files.delete(TARGET);

    const listed = await test.service.listRecoveryEntries();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries[0]).toMatchObject({ action: "promote", reason: "target-missing" });
    const restored = await test.service.restoreRecoveryEntry({
      recoveryId: listed.entries[0]?.recoveryId ?? "",
    });
    expect(restored.ok).toBe(true);
    if (!restored.ok || !("document" in restored)) return;
    expect(restored.recovered).toBe(true);
    expect(test.service.sourceBinding(restored.documentId)).toEqual(captured.binding);

    const nextDocument = { ...restored.document, revision: restored.document.revision + 1 };
    const saved = await test.service.save(savedPayload(restored.documentId, nextDocument, null));
    expect(saved.ok).toBe(false);
    if (!saved.ok) {
      expect(saved.diagnostics.some((entry) => entry.code === "write.target-missing")).toBe(true);
    }
    const autosaved = await test.service.autosave(
      savedPayload(restored.documentId, nextDocument, null),
    );
    expect(autosaved.ok).toBe(true);
    const journalBytes = test.files.files.get(journalPath);
    expect(journalBytes).toBeDefined();
    if (journalBytes === undefined) return;
    const decoded = decodeRecoveryJournal(journalBytes);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.value.payload.targetBinding).toEqual(captured.binding);
  });

  it("drops recovery index entries without a target binding", async () => {
    const test = harness();
    const { document } = await openFixture(test);
    const captured = test.files.captureFile(TARGET);
    if (captured.status !== "captured") throw new Error("target capture failed");
    const nextDocument = { ...document, revision: document.revision + 1 };
    test.files.seed(
      `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`,
      encodeJournal(nextDocument, null, 0, "snapgene-dna", captured.binding),
    );
    const currentSchemaVersion = (JSON.parse(test.index.text ?? "{}") as { schemaVersion?: number })
      .schemaVersion;
    expect(currentSchemaVersion).toBe(2);
    test.index.text = JSON.stringify({
      schemaVersion: currentSchemaVersion,
      entries: [
        {
          recoveryId: "legacy-recovery",
          targetPath: TARGET,
          formatId: "snapgene-dna",
          documentId: document.documentId,
        },
      ],
    });

    const listed = await test.service.listRecoveryEntries();

    expect(listed.ok).toBe(true);
    if (listed.ok) expect(listed.entries).toEqual([]);
  });

  it("rejects a v1 recovery index instead of accepting its bound entry", async () => {
    const test = harness();
    const { document } = await openFixture(test);
    const captured = test.files.captureFile(TARGET);
    if (captured.status !== "captured") throw new Error("target capture failed");
    const nextDocument = { ...document, revision: document.revision + 1 };
    test.files.seed(
      `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`,
      encodeJournal(nextDocument, null, 0, "snapgene-dna", captured.binding),
    );
    const current = JSON.parse(test.index.text ?? "{}") as {
      schemaVersion: number;
      entries: unknown[];
    };
    test.index.text = JSON.stringify({
      schemaVersion: 1,
      entries: current.entries,
    });

    const listed = await test.service.listRecoveryEntries();

    expect(listed.ok).toBe(true);
    if (listed.ok) expect(listed.entries).toEqual([]);
  });

  it("discards a corrupt recovery journal once its binding is unchanged", async () => {
    const test = harness();
    await openFixture(test);
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    test.files.seed(journalPath, new TextEncoder().encode("{not-json"));
    const listed = await test.service.listRecoveryEntries();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries[0]).toMatchObject({ action: "discard", reason: "invalid-journal" });
    const recoveryId = listed.entries[0]?.recoveryId ?? "";

    const discarded = await test.service.discardRecoveryEntry({ recoveryId });

    expect(discarded.ok).toBe(true);
    expect(test.files.files.has(journalPath)).toBe(false);
    const after = await test.service.listRecoveryEntries();
    expect(after.ok).toBe(true);
    if (after.ok) expect(after.entries).toEqual([]);
  });

  it("refuses an oversized recovery journal before reading it", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const edited = editedDocument(document);
    expect((await test.service.autosave(savedPayload(documentId, edited, null))).ok).toBe(true);
    const index = JSON.parse(test.index.text ?? "{}") as {
      entries: Array<{ recoveryId: string }>;
    };
    const recoveryId = index.entries[0]?.recoveryId ?? "";
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    test.files.sizeOverrides.set(journalPath, RECOVERY_JOURNAL_LIMITS.maxJournalBytes + 1);
    test.files.reads = 0;

    const restored = await test.service.restoreRecoveryEntry({ recoveryId });

    expect(restored.ok).toBe(false);
    if (!restored.ok) expect(restored.code).toBe("file-too-large");
    expect(test.files.reads).toBe(0);
  });

  it("retires the previous target's owned journal after a durable Save As", async () => {
    const test = harness();
    const { documentId, document } = await openFixture(test);
    const edited = editedDocument(document);
    expect((await test.service.autosave(savedPayload(documentId, edited, null))).ok).toBe(true);
    const journalPath = `${TARGET}${RECOVERY_JOURNAL_SUFFIX}`;
    const chosen = "/virtual/output/moved.dna";
    test.dialogs.saveQueue.push(chosen);

    const saved = await test.service.saveAs(savedPayload(documentId, edited));

    expect(saved.ok).toBe(true);
    expect(test.files.files.has(journalPath)).toBe(false);
    expect(JSON.parse(test.index.text ?? "{}")).toMatchObject({
      entries: [{ targetPath: chosen }],
    });
  });
});
